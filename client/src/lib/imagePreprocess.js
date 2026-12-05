/**
 * Client & Server Invoice Image Validation and Preprocessing Utilities
 */

export const MAX_INVOICE_FILE_BYTES = 15 * 1024 * 1024; // 15MB
export const ALLOWED_INVOICE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
]);

/**
 * Validate file type and size before upload or AI processing.
 */
export function validateInvoiceFileMeta(file) {
  if (!file) return { valid: false, error: 'Empty file' };
  const mime = (file.type || '').toLowerCase();
  if (!ALLOWED_INVOICE_MIME_TYPES.has(mime)) {
    return {
      valid: false,
      error: `Unsupported file type "${mime || 'unknown'}". Allowed: JPG, PNG, WEBP, GIF, PDF.`,
    };
  }
  if (typeof file.size === 'number' && file.size > MAX_INVOICE_FILE_BYTES) {
    return {
      valid: false,
      error: `File "${file.name || 'invoice'}" exceeds 15MB limit.`,
    };
  }
  return { valid: true };
}

/**
 * Server-side magic-byte signature validation (never trust Content-Type header alone).
 */
export function validateFileMagicBytes(buffer, declaredMime = '') {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) {
    return { valid: false, detectedMime: null, error: 'File buffer is empty or corrupted.' };
  }
  if (buffer.length > MAX_INVOICE_FILE_BYTES) {
    return { valid: false, detectedMime: null, error: 'File exceeds maximum allowed 15MB size.' };
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { valid: true, detectedMime: 'image/jpeg' };
  }
  // PNG: 89 50 4E 47
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { valid: true, detectedMime: 'image/png' };
  }
  // GIF: GIF8
  if (buffer.subarray(0, 4).toString('ascii') === 'GIF8') {
    return { valid: true, detectedMime: 'image/gif' };
  }
  // WEBP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { valid: true, detectedMime: 'image/webp' };
  }
  // PDF: %PDF-
  if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { valid: true, detectedMime: 'application/pdf' };
  }

  return {
    valid: false,
    detectedMime: declaredMime || null,
    error: 'Invalid or corrupted file signature. Only genuine JPG, PNG, WEBP, GIF, and PDF files are accepted.',
  };
}

/**
 * Client-side preprocessing:
 * - Preserves original unmodified File (caller keeps originalFile separately).
 * - Applies manual rotation (0/90/180/270), high-res cap (2048px for legible Urdu/handwriting),
 *   optional contrast stretch + sharpening for blurry/low-light photos.
 * - Computes lightweight brightness, sharpness, and resolution diagnostics.
 */
export async function preprocessInvoiceImage(
  file,
  { maxWidth = 1440, quality = 0.8, rotationDeg = 0, enhanceContrast = true } = {}
) {
  if (!file || !file.type || file.type === 'application/pdf' || !file.type.startsWith('image/') || file.type === 'image/svg+xml') {
    return {
      processedFile: file,
      diagnostics: { isPdf: file?.type === 'application/pdf', warnings: [] },
    };
  }

  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new window.Image();
      img.onload = () => {
        const origW = img.width;
        const origH = img.height;
        const normalizedRot = ((rotationDeg % 360) + 360) % 360;
        const swapped = normalizedRot === 90 || normalizedRot === 270;

        let targetW = origW;
        let targetH = origH;
        const maxLongSide = origH / Math.max(1, origW) > 1.6 ? Math.max(maxWidth, 2400) : maxWidth;

        // Upscale narrow parchi photos moderately so small Urdu ink strokes & fractions stay crisp without bloating file size
        const minDim = Math.min(targetW, targetH);
        if (minDim < 760 && Math.max(targetW, targetH) < maxLongSide) {
          const upScale = Math.min(2.0, 760 / Math.max(1, minDim), maxLongSide / Math.max(1, Math.max(targetW, targetH)));
          if (upScale > 1.05) {
            targetW = Math.round(targetW * upScale);
            targetH = Math.round(targetH * upScale);
          }
        }

        if (targetW > maxWidth || targetH > maxLongSide) {
          const downScale = Math.min(maxWidth / targetW, maxLongSide / targetH);
          targetW = Math.round(targetW * downScale);
          targetH = Math.round(targetH * downScale);
        }

        const canvas = document.createElement('canvas');
        canvas.width = swapped ? targetH : targetW;
        canvas.height = swapped ? targetW : targetH;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';

        ctx.save();
        ctx.translate(canvas.width / 2, canvas.height / 2);
        ctx.rotate((normalizedRot * Math.PI) / 180);
        ctx.drawImage(img, -targetW / 2, -targetH / 2, targetW, targetH);
        ctx.restore();

        const warnings = [];
        let avgBrightness = 128;
        let edgeScore = 100;

        try {
          const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const data = imgData.data;

          // Sample brightness & gradient variance for low-light / blur detection
          let sumLum = 0;
          let minLum = 255;
          let maxLum = 0;
          let gradSum = 0;
          let samples = 0;
          const stride = 4 * 4; // sample every 4th pixel for speed

          for (let i = 0; i < data.length - stride; i += stride) {
            const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
            const lumNext = 0.299 * data[i + stride] + 0.587 * data[i + stride + 1] + 0.114 * data[i + stride + 2];
            sumLum += lum;
            if (lum < minLum) minLum = lum;
            if (lum > maxLum) maxLum = lum;
            gradSum += Math.abs(lum - lumNext);
            samples++;
          }

          if (samples > 0) {
            avgBrightness = Math.round(sumLum / samples);
            edgeScore = Math.round((gradSum / samples) * 10) / 10;
          }

          if (origW < 600 || origH < 600) {
            warnings.push('Low-resolution image: small text or numbers may need review.');
          }
          if (avgBrightness < 75) {
            warnings.push('Low-light photo detected: contrast was enhanced automatically.');
          }
          if (edgeScore < 4.5) {
            warnings.push('Image appears slightly blurry: verify extracted rates and quantities.');
          }

          // Adaptive contrast stretch & targeted faint-ink sharpening only when needed (avoids slow pixel loops on clear photos)
          if (enhanceContrast && maxLum - minLum > 15) {
            const stretchNeeded = avgBrightness < 115 || maxLum - minLum < 165;
            const sharpenNeeded = edgeScore < 6.5 && canvas.width * canvas.height <= 1_800_000;
            let pixelsChanged = false;

            if (stretchNeeded) {
              const lo = Math.min(minLum + 10, 95);
              const hi = Math.max(maxLum - 8, 175);
              const scale = 255 / Math.max(1, hi - lo);
              for (let i = 0; i < data.length; i += 4) {
                data[i] = Math.min(255, Math.max(0, (data[i] - lo) * scale));
                data[i + 1] = Math.min(255, Math.max(0, (data[i + 1] - lo) * scale));
                data[i + 2] = Math.min(255, Math.max(0, (data[i + 2] - lo) * scale));
              }
              pixelsChanged = true;
            }

            // Light 3x3 unsharp kernel only on genuinely blurry/faint moderate-size captures
            if (sharpenNeeded) {
              const src = new Uint8ClampedArray(data);
              const w = canvas.width;
              const h = canvas.height;
              const strength = 0.45;
              for (let y = 1; y < h - 1; y++) {
                const rowOffset = y * w * 4;
                for (let x = 1; x < w - 1; x++) {
                  const idx = rowOffset + x * 4;
                  const top = idx - w * 4;
                  const bot = idx + w * 4;
                  for (let c = 0; c < 3; c++) {
                    const avgNeighbor =
                      (src[top + c] + src[bot + c] + src[idx - 4 + c] + src[idx + 4 + c]) * 0.25;
                    const sharpened = src[idx + c] + (src[idx + c] - avgNeighbor) * strength;
                    data[idx + c] = sharpened < 0 ? 0 : sharpened > 255 ? 255 : sharpened;
                  }
                }
              }
              pixelsChanged = true;
            }

            if (pixelsChanged) {
              ctx.putImageData(imgData, 0, 0);
            }
          }
        } catch {
          // Canvas pixel inspection fallback if tainted
        }

        canvas.toBlob(
          (blob) => {
            if (blob) {
              const optimized = new File(
                [blob],
                file.name ? file.name.replace(/\.[^.]+$/, '.jpg') : 'invoice.jpg',
                { type: 'image/jpeg', lastModified: Date.now() }
              );
              resolve({
                processedFile: optimized,
                diagnostics: {
                  originalWidth: origW,
                  originalHeight: origH,
                  processedWidth: canvas.width,
                  processedHeight: canvas.height,
                  avgBrightness,
                  edgeScore,
                  warnings,
                },
              });
            } else {
              resolve({ processedFile: file, diagnostics: { warnings } });
            }
          },
          'image/jpeg',
          quality
        );
      };
      img.onerror = () => resolve({ processedFile: file, diagnostics: { warnings: [] } });
      img.src = e.target.result;
    };
    reader.onerror = () => resolve({ processedFile: file, diagnostics: { warnings: [] } });
    reader.readAsDataURL(file);
  });
}
