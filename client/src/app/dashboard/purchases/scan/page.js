'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import MobileAppShell from '../../../../components/layout/MobileAppShell';
import { useLanguage } from '../../../../context/LanguageContext';
import { aiInvoiceApi, productApi } from '../../../../lib/api';
import LiveCameraCapture from '../../../../components/camera/LiveCameraCapture';
import {
  SUPPORTED_PURCHASE_UNITS,
  normalizeUnitName,
  resolveUnitConversion,
  resolveNewProductConversion,
  calculateTransactionLineTotal,
} from '../../../../lib/unitConverter';
import { matchProductToCatalog, normalizeProductText } from '../../../../lib/productMatcher';
import { validateInvoiceFileMeta, preprocessInvoiceImage } from '../../../../lib/imagePreprocess';
import {
  Camera,
  Upload,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Trash2,
  Plus,
  RefreshCw,
  RotateCw,
  Sparkles,
  PackageCheck,
  FileText,
  Eye,
  X,
} from 'lucide-react';

export default function AiScanPage() {
  const router = useRouter();
  const { t } = useLanguage();

  const cameraInputRef = useRef(null);
  const galleryInputRef = useRef(null);

  const [isCameraOpen, setIsCameraOpen] = useState(false);
  // Each entry: { originalFile, previewUrl, rotationDeg, isPdf, name }
  const [selectedPages, setSelectedPages] = useState([]);
  const [showOriginalModal, setShowOriginalModal] = useState(false);
  const [imageWarnings, setImageWarnings] = useState([]);
  const [scanning, setScanning] = useState(false);
  const [scanStep, setScanStep] = useState('upload'); // 'upload' | 'review' | 'success'
  const [error, setError] = useState('');

  // Inventory catalog for client-side re-matching & manual picker
  const [catalog, setCatalog] = useState([]);

  // AI Extracted Review State
  const [invoiceData, setInvoiceData] = useState(null);
  const [items, setItems] = useState([]);
  const [supplierName, setSupplierName] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [invoiceDate, setInvoiceDate] = useState('');
  const [notes, setNotes] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const confirmingRef = useRef(false);

  useEffect(() => {
    productApi
      .getAll({ includeOutOfStock: 'true' })
      .then((res) => {
        if (res.success && Array.isArray(res.products)) {
          setCatalog(res.products);
        }
      })
      .catch(() => {});
  }, []);

  const createIdempotencyKey = () =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `pur-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  const recomputeItemDerivedState = (item) => {
    const qty = Number(item.quantity);
    const rate =
      item.unitPrice === null || item.unitPrice === undefined || item.unitPrice === ''
        ? null
        : Number(item.unitPrice);
    const lineTotal =
      rate !== null && Number.isFinite(qty) && qty > 0 && Number.isFinite(rate) && rate >= 0
        ? calculateTransactionLineTotal(qty, rate)
        : 0;

    const unit = (item.unit || 'KG').trim();
    const conv = item.matchedProductId
      ? resolveUnitConversion({
          quantity: Number.isFinite(qty) ? qty : 0,
          invoiceUnit: unit,
          targetBaseUnit: item.matchedProductUnit || item.baseUnit || 'KG',
          productVariations: item.matchedProductVariations || [],
          conversionFactor: item.conversionFactor,
          multiplier: item.multiplier,
          conversionConfirmed: Boolean(item.conversionConfirmed),
        })
      : resolveNewProductConversion({
          quantity: Number.isFinite(qty) ? qty : 0,
          invoiceUnit: unit,
          requestedBaseUnit: item.baseUnit || null,
          conversionFactor: item.conversionFactor,
          multiplier: item.multiplier,
          conversionConfirmed: Boolean(item.conversionConfirmed),
        });

    const isPriceUnresolved =
      rate === null || !Number.isFinite(rate) || rate < 0 || (rate === 0 && !item.priceConfirmed);

    return {
      ...item,
      lineTotal,
      isPriceUnresolved,
      multiplier: conv.ok ? conv.multiplier : null,
      baseUnit: conv.baseUnit || item.baseUnit || '',
      baseQuantity: conv.ok ? conv.baseQuantity : null,
      needsConversionConfirmation: !conv.ok,
      conversionMessage: conv.ok ? '' : conv.message,
    };
  };

  const appendFiles = (incomingFiles) => {
    const validEntries = [];
    for (const file of incomingFiles) {
      const check = validateInvoiceFileMeta(file);
      if (!check.valid) {
        setError(check.error);
        return;
      }
      const isPdf = file.type === 'application/pdf';
      validEntries.push({
        originalFile: file,
        previewUrl: isPdf ? null : URL.createObjectURL(file),
        rotationDeg: 0,
        isPdf,
        name: file.name || 'invoice',
      });
    }

    setSelectedPages((prev) => [...prev, ...validEntries].slice(0, 5));
    setError('');
  };

  const handleFileChange = (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    appendFiles(files);
    e.target.value = '';
  };

  const handleLiveCapture = (file) => {
    appendFiles([file]);
  };

  const rotatePage = (idx) => {
    setSelectedPages((prev) =>
      prev.map((pg, i) => (i === idx ? { ...pg, rotationDeg: (pg.rotationDeg + 90) % 360 } : pg))
    );
  };

  const removePage = (idx) => {
    setSelectedPages((prev) => {
      const target = prev[idx];
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((_, i) => i !== idx);
    });
  };

  // Perform AI Scan (preserving originalFile untouched while sending preprocessed copy)
  const handleStartScan = async () => {
    if (selectedPages.length === 0) {
      setError('Please take a photo or select an invoice image/PDF first');
      return;
    }

    setScanning(true);
    setError('');
    setImageWarnings([]);

    try {
      const formData = new FormData();
      formData.append('mode', 'purchase');
      const collectedWarnings = [];

      const processedPages = await Promise.all(
        selectedPages.map(async (page) => {
          if (page.isPdf) {
            return { file: page.originalFile, warnings: [] };
          }
          const { processedFile, diagnostics } = await preprocessInvoiceImage(page.originalFile, {
            maxWidth: 1440,
            quality: 0.8,
            rotationDeg: page.rotationDeg,
            enhanceContrast: true,
          });
          return { file: processedFile, warnings: diagnostics?.warnings || [] };
        })
      );

      for (const entry of processedPages) {
        if (entry.warnings.length) collectedWarnings.push(...entry.warnings);
        formData.append('invoiceImages', entry.file);
      }

      setImageWarnings([...new Set(collectedWarnings)]);

      const res = await aiInvoiceApi.scanInvoice(formData);
      const invoiceResult = res.data || res.invoice;

      if (res.success && invoiceResult) {
        setInvoiceData(invoiceResult);
        setIdempotencyKey(createIdempotencyKey());
        setSupplierName(invoiceResult.supplierName || 'General Supplier');
        setInvoiceNumber(invoiceResult.invoiceNumber || `INV-${Date.now().toString().slice(-6)}`);
        setInvoiceDate(invoiceResult.invoiceDate || new Date().toISOString().split('T')[0]);
        setNotes(invoiceResult.notes || '');

        const enrichedItems = (invoiceResult.items || []).map((item) =>
          recomputeItemDerivedState({
            ...item,
          })
        );
        setItems(enrichedItems);
        setScanStep('review');
      } else {
        throw new Error(res.message || 'Failed to parse invoice');
      }
    } catch (err) {
      console.error('Scan error:', err);
      setError(err.message || 'AI OCR could not process file. Please try again with clearer lighting.');
    } finally {
      setScanning(false);
    }
  };

  // Link/unlink existing product manually
  const selectProductForRow = (index, prod) => {
    setItems((prev) => {
      const copy = [...prev];
      const current = copy[index];
      if (!prod) {
        copy[index] = recomputeItemDerivedState({
          ...current,
          matchedProductId: null,
          matchedDisplayId: null,
          matchedProductName: null,
          matchedProductUnit: null,
          matchedProductVariations: [],
          matchedProductStock: null,
          isMatch: false,
          matchStatus: 'new',
          needsProductSelection: false,
          forceCreateNew: true,
          conversionFactor: null,
          conversionConfirmed: false,
        });
      } else {
        copy[index] = recomputeItemDerivedState({
          ...current,
          productName: prod.name,
          productNameUrdu: prod.nameUrdu || current.productNameUrdu || '',
          matchedProductId: prod._id,
          matchedDisplayId: prod.productId || null,
          matchedProductName: prod.name,
          matchedProductUnit: prod.unit,
          matchedProductVariations: prod.variations || [],
          matchedProductStock: prod.currentStock,
          isMatch: true,
          matchStatus: 'matched',
          needsProductSelection: false,
          forceCreateNew: false,
          conversionFactor: null,
          conversionConfirmed: false,
        });
      }
      return copy;
    });
  };

  // Item Editing Helpers in Review Table (clears stale match if shopkeeper renames item!)
  const updateItem = (index, field, value) => {
    setItems((prev) => {
      const copy = [...prev];
      const nextItem = { ...copy[index], [field]: value };

      if (field === 'productName') {
        // Clear stale matchedProductId if edited name differs from matched product name
        if (
          nextItem.matchedProductId &&
          normalizeProductText(value) !== normalizeProductText(nextItem.matchedProductName || '')
        ) {
          nextItem.matchedProductId = null;
          nextItem.matchedDisplayId = null;
          nextItem.matchedProductName = null;
          nextItem.matchedProductUnit = null;
          nextItem.matchedProductVariations = [];
          nextItem.isMatch = false;
          nextItem.forceCreateNew = false;

          if (String(value).trim() && catalog.length > 0) {
            const reMatch = matchProductToCatalog({ productName: value }, catalog);
            if (reMatch.status === 'matched' && reMatch.product) {
              nextItem.matchedProductId = reMatch.product._id;
              nextItem.matchedDisplayId = reMatch.product.productId || null;
              nextItem.matchedProductName = reMatch.product.name;
              nextItem.matchedProductUnit = reMatch.product.unit;
              nextItem.matchedProductVariations = reMatch.product.variations || [];
              nextItem.isMatch = true;
              nextItem.matchStatus = 'matched';
              nextItem.needsProductSelection = false;
              nextItem.candidateMatches = [];
            } else if (reMatch.status === 'ambiguous') {
              nextItem.matchStatus = 'ambiguous';
              nextItem.needsProductSelection = true;
              nextItem.candidateMatches = reMatch.candidates.map((c) => c.product);
            } else {
              nextItem.matchStatus = 'new';
              nextItem.needsProductSelection = false;
              nextItem.candidateMatches = [];
            }
          }
        }
      }

      if (field === 'unitPrice') {
        const num = value === '' ? null : Number(value);
        if (num !== null && Number.isFinite(num) && num > 0) {
          nextItem.priceConfirmed = true;
        }
      }
      if (field === 'unit') {
        nextItem.conversionFactor = null;
        nextItem.conversionConfirmed = false;
      }
      if (field === 'conversionFactor') {
        const factor = Number(value);
        nextItem.conversionConfirmed = Number.isFinite(factor) && factor > 0;
      }

      copy[index] = recomputeItemDerivedState(nextItem);
      return copy;
    });
  };

  const removeItem = (index) => {
    setItems((prev) => prev.filter((_, i) => i !== index));
  };

  const addNewItem = () => {
    setItems((prev) => [
      ...prev,
      recomputeItemDerivedState({
        tempId: `custom-${Date.now()}`,
        productName: 'New Item',
        quantity: 1,
        unit: 'KG',
        unitPrice: '',
        lineTotal: 0,
        priceConfirmed: false,
        multiplier: 1,
        baseUnit: 'KG',
        conversionConfirmed: true,
        isMatch: false,
        matchStatus: 'new',
        needsReview: true,
      }),
    ]);
  };

  const subtotal = items.reduce((sum, item) => sum + (Number(item.lineTotal) || 0), 0);
  const grandTotal = subtotal;

  const extractedTotal = invoiceData?.extractedGrandTotal;
  const hasGrandTotalDiscrepancy =
    extractedTotal !== null &&
    extractedTotal !== undefined &&
    extractedTotal > 0 &&
    Math.abs(grandTotal - extractedTotal) > Math.max(1, extractedTotal * 0.01);

  const handleConfirmPurchase = async () => {
    if (confirmingRef.current || confirming) return;

    if (items.length === 0) {
      setError('Please add at least one line item');
      return;
    }

    const ambiguousItem = items.find((it) => it.needsProductSelection && !it.matchedProductId && !it.forceCreateNew);
    if (ambiguousItem) {
      setError(
        `Multiple inventory matches exist for "${ambiguousItem.productName}". Please select the existing SKU or choose "Create New SKU".`
      );
      return;
    }

    const unresolvedPriceItem = items.find((it) => it.isPriceUnresolved);
    if (unresolvedPriceItem) {
      setError(
        `Purchase rate is unresolved for "${unresolvedPriceItem.productName}". Please enter the purchase rate or confirm zero cost.`
      );
      return;
    }

    const unresolvedUnitItem = items.find((it) => it.needsConversionConfirmation);
    if (unresolvedUnitItem) {
      setError(
        unresolvedUnitItem.conversionMessage ||
          `Please confirm unit conversion factor for "${unresolvedUnitItem.productName}" (${unresolvedUnitItem.unit}).`
      );
      return;
    }

    confirmingRef.current = true;
    setConfirming(true);
    setError('');

    try {
      const activeKey = idempotencyKey || createIdempotencyKey();
      if (!idempotencyKey) setIdempotencyKey(activeKey);

      const preparedItems = items.map((it) => ({
        ...it,
        product: it.matchedProductId || it.product || null,
        originalQuantity: Number(it.quantity),
        originalUnit: it.unit,
        unitPrice: Number(it.unitPrice),
      }));

      const payload = {
        idempotencyKey: activeKey,
        supplierName,
        invoiceNumber,
        purchaseDate: invoiceDate,
        items: preparedItems,
        subtotal,
        total: grandTotal,
        grandTotal,
        paymentStatus: 'paid',
        paidAmount: grandTotal,
        invoiceImageUrl: invoiceData?.primaryImageUrl || '',
        notes,
        aiExtractionSnapshot: invoiceData
          ? {
              supplierName: invoiceData.supplierName,
              invoiceNumber: invoiceData.invoiceNumber,
              invoiceDate: invoiceData.invoiceDate,
              extractedGrandTotal: invoiceData.extractedGrandTotal,
              language: invoiceData.language,
              documentType: invoiceData.documentType,
              modelUsed: invoiceData.modelUsed,
              items: (invoiceData.items || []).map((orig) => ({
                originalText: orig.originalText,
                productName: orig.productName,
                quantity: orig.quantity,
                unit: orig.unit,
                unitPrice: orig.extractedUnitPrice ?? orig.unitPrice,
                lineTotal: orig.extractedLineTotal ?? orig.lineTotal,
              })),
            }
          : null,
      };

      const res = await aiInvoiceApi.confirmPurchase(payload);

      if (res.success) {
        setScanStep('success');
      } else {
        throw new Error(res.message || 'Failed to confirm purchase');
      }
    } catch (err) {
      setError(err.message || 'Error confirming purchase');
    } finally {
      confirmingRef.current = false;
      setConfirming(false);
    }
  };

  return (
    <MobileAppShell title={t('scanTitle')} showBack={true}>
      {error && (
        <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl flex items-start gap-2 mb-3">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* STEP 1: UPLOAD / CAMERA CAPTURE */}
      {scanStep === 'upload' && (
        <div className="space-y-4">
          <div className="bg-white p-5 rounded-2xl border border-gray-100 shadow-card-soft text-center">
            <div className="w-14 h-14 rounded-2xl bg-kiryana-lightGreen text-kiryana-darkGreen mx-auto flex items-center justify-center mb-3">
              <Camera className="w-7 h-7" />
            </div>
            <h3 className="text-sm font-bold text-gray-900">{t('scanTitle')}</h3>
            <p className="text-xs text-gray-500 mt-1">{t('scanSubtitle')}</p>

            <input
              type="file"
              ref={cameraInputRef}
              accept="image/*"
              capture="environment"
              onChange={handleFileChange}
              className="hidden"
            />
            <input
              type="file"
              ref={galleryInputRef}
              accept="image/*,application/pdf"
              multiple
              onChange={handleFileChange}
              className="hidden"
            />

            <div className="grid grid-cols-2 gap-2.5 mt-5">
              <button
                type="button"
                onClick={() => {
                  if (navigator?.mediaDevices?.getUserMedia) {
                    setIsCameraOpen(true);
                  } else {
                    cameraInputRef.current?.click();
                  }
                }}
                className="flex items-center justify-center gap-1.5 bg-kiryana-darkGreen hover:bg-neutral-800 active:scale-98 text-white font-bold py-3.5 px-3 rounded-xl text-xs transition-all shadow-md group"
              >
                <div className="w-6 h-6 rounded-lg bg-emerald-500/20 flex items-center justify-center group-hover:scale-110 transition-transform">
                  <Camera className="w-4 h-4 text-emerald-400" />
                </div>
                <span>{t('takePicture')}</span>
              </button>

              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                className="flex items-center justify-center gap-1.5 bg-white border border-gray-300 hover:bg-gray-50 active:scale-98 text-gray-800 font-bold py-3.5 px-3 rounded-xl text-xs transition-all shadow-sm"
              >
                <Upload className="w-4 h-4 text-gray-600" />
                <span>{t('uploadImage')}</span>
              </button>
            </div>

            <LiveCameraCapture
              isOpen={isCameraOpen}
              onClose={() => setIsCameraOpen(false)}
              onCapture={handleLiveCapture}
            />
          </div>

          {selectedPages.length > 0 && (
            <div className="bg-white p-4 rounded-2xl border border-gray-100 shadow-card-soft space-y-3">
              <div className="flex items-center justify-between text-xs font-bold text-gray-700">
                <span>Selected Invoice Pages ({selectedPages.length})</span>
                <span className="text-[10px] text-gray-400">Max 5 pages • Tap rotate if sideways</span>
              </div>

              <div className="grid grid-cols-3 gap-2">
                {selectedPages.map((pg, idx) => (
                  <div key={idx} className="relative aspect-square rounded-xl overflow-hidden border border-gray-200 bg-gray-50 flex items-center justify-center">
                    {pg.isPdf ? (
                      <div className="text-center p-2">
                        <FileText className="w-7 h-7 mx-auto text-rose-500" />
                        <span className="text-[9px] font-bold text-gray-700 block truncate max-w-[80px] mt-1">
                          {pg.name}
                        </span>
                      </div>
                    ) : (
                      <img
                        src={pg.previewUrl}
                        alt={`Page ${idx + 1}`}
                        style={{ transform: `rotate(${pg.rotationDeg}deg)` }}
                        className="w-full h-full object-cover transition-transform"
                      />
                    )}
                    {!pg.isPdf && (
                      <button
                        type="button"
                        onClick={() => rotatePage(idx)}
                        className="absolute bottom-1 left-1 bg-black/65 text-white rounded-full p-1"
                        title="Rotate 90°"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => removePage(idx)}
                      className="absolute top-1 right-1 bg-black/65 text-white rounded-full p-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>

              <button
                type="button"
                disabled={scanning}
                onClick={handleStartScan}
                className="w-full py-3.5 bg-kiryana-freshGreen hover:bg-kiryana-darkGreen active:scale-98 text-white font-bold rounded-xl shadow-md transition-all flex items-center justify-center gap-2 text-xs"
              >
                {scanning ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>{t('scanningInProgress')}</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>Scan with AI & Extract Products</span>
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      )}

      {/* STEP 2: AI REVIEW SCREEN */}
      {scanStep === 'review' && (
        <div className="space-y-4">
          {/* Original Image Preview Toggle & Image Quality Warnings */}
          {selectedPages.length > 0 && (
            <div className="bg-white p-3 rounded-2xl border border-gray-100 shadow-card-soft space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold text-gray-700">
                  Original Invoice ({selectedPages.length} {selectedPages.length === 1 ? 'page' : 'pages'})
                  {invoiceData?.modelUsed && (
                    <span className="text-[9px] text-gray-400 font-normal ml-1.5">• {invoiceData.modelUsed}</span>
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => setShowOriginalModal(true)}
                  className="text-[11px] font-bold text-kiryana-freshGreen flex items-center gap-1 bg-kiryana-lightGreen px-2.5 py-1 rounded-lg"
                >
                  <Eye className="w-3.5 h-3.5" /> View Original
                </button>
              </div>
              {imageWarnings.length > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-2 text-[10px] text-amber-900 space-y-0.5">
                  {imageWarnings.map((w, i) => (
                    <div key={i} className="flex items-center gap-1">
                      <AlertTriangle className="w-3 h-3 flex-shrink-0" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Math Discrepancy Alert */}
          {hasGrandTotalDiscrepancy && (
            <div className="p-3 bg-amber-50 border border-amber-300 text-amber-900 text-[11px] rounded-2xl flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5 text-amber-600" />
              <div>
                <span className="font-bold block">Invoice Total Discrepancy Detected</span>
                <span>
                  Calculated lines total Rs. {grandTotal.toFixed(2)}, while printed invoice total read Rs.{' '}
                  {Number(extractedTotal).toFixed(2)}. Please verify rates/quantities below.
                </span>
              </div>
            </div>
          )}

          {/* Invoice Meta Card */}
          <div className="bg-white p-4 rounded-2xl border border-gray-100 shadow-card-soft space-y-2.5">
            <div className="flex items-center justify-between border-b border-gray-100 pb-2">
              <h3 className="text-xs font-bold text-gray-800 uppercase tracking-wider flex items-center gap-1.5">
                <FileText className="w-4 h-4 text-kiryana-freshGreen" />
                <span>Invoice Details</span>
              </h3>
              <span className="text-[10px] bg-emerald-50 text-emerald-700 font-bold px-2 py-0.5 rounded-full">
                AI Parsed
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <div>
                <label className="text-[10px] text-gray-500 block">{t('supplierName')}</label>
                <input
                  type="text"
                  value={supplierName}
                  onChange={(e) => setSupplierName(e.target.value)}
                  className="w-full bg-kiryana-softBg border border-gray-200 rounded-lg p-2 text-xs font-bold"
                />
              </div>

              <div>
                <label className="text-[10px] text-gray-500 block">{t('invoiceNumber')}</label>
                <input
                  type="text"
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                  className="w-full bg-kiryana-softBg border border-gray-200 rounded-lg p-2 text-xs font-mono font-bold"
                />
              </div>
            </div>

            <div>
              <label className="text-[10px] text-gray-500 block">{t('invoiceDate')}</label>
              <input
                type="date"
                value={invoiceDate}
                onChange={(e) => setInvoiceDate(e.target.value)}
                className="w-full bg-kiryana-softBg border border-gray-200 rounded-lg p-2 text-xs"
              />
            </div>
          </div>

          {/* Extracted Line Items Header */}
          <div className="flex items-center justify-between px-1">
            <h3 className="text-xs font-bold text-gray-800 uppercase tracking-wider flex items-center gap-1.5">
              <PackageCheck className="w-4 h-4 text-kiryana-freshGreen" />
              <span>{t('reviewExtractedItems')} ({items.length})</span>
            </h3>

            <button
              type="button"
              onClick={addNewItem}
              className="text-[11px] font-bold text-kiryana-freshGreen bg-kiryana-lightGreen px-2.5 py-1 rounded-lg flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" /> Add Missing
            </button>
          </div>

          {/* Editable Items Cards */}
          <div className="space-y-2.5">
            {items.map((item, idx) => (
              <div
                key={item.tempId || idx}
                className={`bg-white p-3 rounded-2xl border shadow-card-soft space-y-2 relative ${
                  item.needsReview ? 'border-amber-300' : 'border-gray-100'
                }`}
              >
                {/* Match & Confidence Header */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {item.isMatch && item.matchedProductId ? (
                      <span className="text-[9px] bg-emerald-100 text-emerald-800 font-bold px-2 py-0.5 rounded-full flex items-center gap-0.5">
                        <CheckCircle2 className="w-3 h-3" /> Matched: {item.matchedProductName}
                      </span>
                    ) : item.needsProductSelection ? (
                      <span className="text-[9px] bg-rose-100 text-rose-800 font-bold px-2 py-0.5 rounded-full flex items-center gap-0.5">
                        <AlertTriangle className="w-3 h-3" /> Select Existing or New
                      </span>
                    ) : (
                      <span className="text-[9px] bg-amber-100 text-amber-800 font-bold px-2 py-0.5 rounded-full flex items-center gap-0.5">
                        <Sparkles className="w-3 h-3" /> {t('createNew')}
                      </span>
                    )}
                    {typeof item.confidence === 'number' && (
                      <span
                        className={`text-[9px] font-mono px-1.5 py-0.5 rounded ${
                          item.confidence >= 0.85
                            ? 'bg-gray-100 text-gray-600'
                            : 'bg-amber-100 text-amber-800 font-bold'
                        }`}
                      >
                        {Math.round(item.confidence * 100)}%
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => removeItem(idx)}
                    className="text-gray-400 hover:text-red-600 p-1 rounded-lg"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Original Extracted Text (when different) */}
                {item.originalText && item.originalText !== item.productName && (
                  <div className="text-[10px] text-gray-500 bg-gray-50 px-2 py-1 rounded-lg truncate">
                    Raw OCR: <span className="font-semibold text-gray-700">{item.originalText}</span>
                  </div>
                )}

                {/* Product Name Input & Manual Match Selector */}
                <div className="flex items-center gap-2.5">
                  <div className="flex-1 space-y-1">
                    <input
                      type="text"
                      value={item.productName}
                      onChange={(e) => updateItem(idx, 'productName', e.target.value)}
                      placeholder="Product Name"
                      className="w-full bg-kiryana-softBg border border-gray-200 rounded-lg p-2 text-xs font-bold text-gray-900 focus:bg-white focus:border-kiryana-freshGreen transition-colors"
                    />
                    {catalog.length > 0 && (
                      <select
                        value={item.matchedProductId || ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          if (!val) {
                            selectProductForRow(idx, null);
                          } else {
                            const found = catalog.find((p) => String(p._id) === val);
                            if (found) selectProductForRow(idx, found);
                          }
                        }}
                        className="w-full bg-white border border-gray-200 rounded-lg px-2 py-1 text-[10px] text-gray-700 font-semibold"
                      >
                        <option value="">Create as new inventory SKU...</option>
                        {catalog.map((p) => (
                          <option key={p._id} value={p._id}>
                            Link existing: {p.name} ({p.currentStock} {p.unit})
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>

                {/* Ambiguous Candidate Picker */}
                {item.needsProductSelection && item.candidateMatches?.length > 0 && (
                  <div className="bg-rose-50 border border-rose-200 rounded-xl p-2 text-[10px] space-y-1.5">
                    <span className="font-bold text-rose-900 block">
                      Ambiguous SKU — select matching product or create new:
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {item.candidateMatches.map((cand) => (
                        <button
                          key={cand._id}
                          type="button"
                          onClick={() => {
                            const full = catalog.find((p) => String(p._id) === String(cand._id)) || cand;
                            selectProductForRow(idx, full);
                          }}
                          className="px-2 py-1 bg-white border border-rose-300 rounded-lg font-bold text-gray-800 hover:bg-emerald-50"
                        >
                          {cand.name} ({cand.currentStock} {cand.unit})
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => selectProductForRow(idx, null)}
                        className="px-2 py-1 bg-amber-200 text-amber-950 rounded-lg font-bold"
                      >
                        Create New SKU
                      </button>
                    </div>
                  </div>
                )}

                {/* Warnings / Alternatives */}
                {item.warnings?.length > 0 && (
                  <div className="bg-amber-50 border border-amber-200 rounded-lg px-2 py-1 text-[10px] text-amber-900">
                    {item.warnings.join(' • ')}
                  </div>
                )}

                {/* Grid for Qty, Unit, Unit Price, Line Total */}
                <div className="grid grid-cols-4 gap-1.5 text-center">
                  <div>
                    <label className="text-[9px] text-gray-400 block">Qty</label>
                    <input
                      type="number"
                      step="any"
                      value={item.quantity}
                      onChange={(e) => updateItem(idx, 'quantity', e.target.value)}
                      className="w-full bg-kiryana-softBg border border-gray-200 rounded-lg p-1.5 text-xs font-mono font-bold text-center"
                    />
                  </div>

                  <div>
                    <label className="text-[9px] text-gray-400 block">Unit</label>
                    <input
                      type="text"
                      list="kiryana-purchase-units"
                      value={item.unit}
                      onChange={(e) => updateItem(idx, 'unit', e.target.value)}
                      className="w-full bg-kiryana-softBg border border-gray-200 rounded-lg p-1.5 text-xs text-center font-bold"
                    />
                  </div>

                  <div>
                    <label className="text-[9px] text-gray-400 block">Rate (Rs)</label>
                    <input
                      type="number"
                      step="any"
                      placeholder="Enter rate"
                      value={item.unitPrice ?? ''}
                      onChange={(e) => updateItem(idx, 'unitPrice', e.target.value)}
                      className={`w-full rounded-lg p-1.5 text-xs font-mono font-bold text-center border ${
                        item.isPriceUnresolved
                          ? 'bg-amber-50 border-amber-400 text-amber-900'
                          : 'bg-kiryana-softBg border-gray-200'
                      }`}
                    />
                  </div>

                  <div>
                    <label className="text-[9px] text-gray-400 block">Total (Rs)</label>
                    <div className="bg-kiryana-lightGreen/50 border border-emerald-200 rounded-lg p-1.5 text-xs font-mono font-black text-emerald-800">
                      {item.lineTotal}
                    </div>
                  </div>
                </div>

                {!item.needsConversionConfirmation && item.baseQuantity !== null && (
                  <div className="text-[10px] text-emerald-700 bg-emerald-50/70 px-2.5 py-1 rounded-lg flex items-center justify-between">
                    <span>
                      Stock update: +{item.baseQuantity} {item.baseUnit || item.unit}
                    </span>
                    {item.rateNormalizedFromBaseUnit && (
                      <span className="text-amber-700 font-semibold">Rate converted to per-{item.unit}</span>
                    )}
                  </div>
                )}

                {item.isPriceUnresolved && (
                  <div className="bg-amber-50 border border-amber-200 rounded-lg p-2 text-[10px] text-amber-900 flex items-center justify-between gap-2">
                    <span>Purchase rate missing on invoice. Enter rate above or confirm Rs. 0.</span>
                    <label className="flex items-center gap-1 font-bold whitespace-nowrap cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(item.priceConfirmed && Number(item.unitPrice) === 0)}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setItems((prev) => {
                              const copy = [...prev];
                              copy[idx] = recomputeItemDerivedState({
                                ...copy[idx],
                                unitPrice: 0,
                                priceConfirmed: true,
                              });
                              return copy;
                            });
                          } else {
                            updateItem(idx, 'priceConfirmed', false);
                          }
                        }}
                      />
                      Confirm Rs. 0
                    </label>
                  </div>
                )}

                {item.needsConversionConfirmation && (
                  <div className="bg-amber-50 border border-amber-300 rounded-xl p-2.5 space-y-2 text-[10px] text-amber-900">
                    <div className="font-bold">
                      {item.conversionMessage || `Confirm conversion for ${item.unit}`}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {!item.matchedProductId && (
                        <select
                          value={item.baseUnit || (normalizeUnitName(item.unit) === 'Bori' ? 'KG' : 'Piece')}
                          onChange={(e) => updateItem(idx, 'baseUnit', e.target.value)}
                          className="bg-white border border-amber-300 rounded-lg px-2 py-1 text-[11px] font-bold"
                        >
                          <option value="KG">KG</option>
                          <option value="Gram">Gram</option>
                          <option value="Piece">Piece</option>
                          <option value="Packet">Packet</option>
                          <option value="Liter">Liter</option>
                          <option value={normalizeUnitName(item.unit) || item.unit}>
                            {normalizeUnitName(item.unit) || item.unit} (1:1)
                          </option>
                        </select>
                      )}
                      <div className="flex items-center gap-1 flex-1 min-w-[140px]">
                        <span className="font-semibold whitespace-nowrap">1 {item.unit} =</span>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          placeholder="e.g. 50"
                          value={item.conversionFactor ?? ''}
                          onChange={(e) => updateItem(idx, 'conversionFactor', e.target.value)}
                          className="w-20 bg-white border border-amber-300 rounded-lg px-2 py-1 text-[11px] font-mono font-bold text-center"
                        />
                        <span className="font-semibold">
                          {item.baseUnit || item.matchedProductUnit || 'Base Unit'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setItems((prev) => {
                            const copy = [...prev];
                            const targetUnit =
                              copy[idx].matchedProductUnit ||
                              copy[idx].baseUnit ||
                              normalizeUnitName(copy[idx].unit) ||
                              copy[idx].unit;
                            copy[idx] = recomputeItemDerivedState({
                              ...copy[idx],
                              baseUnit: targetUnit,
                              conversionFactor: 1,
                              conversionConfirmed: true,
                            });
                            return copy;
                          });
                        }}
                        className="px-2 py-1 bg-amber-200 hover:bg-amber-300 text-amber-950 font-bold rounded-lg"
                      >
                        Use 1:1
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}
            <datalist id="kiryana-purchase-units">
              {SUPPORTED_PURCHASE_UNITS.map((u) => (
                <option key={u} value={u} />
              ))}
            </datalist>
          </div>

          <div className="bg-kiryana-darkGreen text-white p-4 rounded-2xl shadow-md">
            <div className="flex justify-between items-center text-xs text-kiryana-lightGreen">
              <span>Total Items:</span>
              <span>{items.length} Products</span>
            </div>
            <div className="flex justify-between items-center text-base font-black mt-1">
              <span>Invoice Grand Total:</span>
              <span>Rs. {grandTotal.toFixed(2)}</span>
            </div>
          </div>

          <button
            type="button"
            disabled={confirming}
            onClick={handleConfirmPurchase}
            className="w-full py-3.5 bg-kiryana-freshGreen hover:bg-emerald-600 active:scale-98 text-white font-bold rounded-xl shadow-lg transition-all flex items-center justify-center gap-2 text-xs"
          >
            {confirming ? (
              <>
                <RefreshCw className="w-4 h-4 animate-spin" />
                <span>Saving to MongoDB & Updating Stock...</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="w-4 h-4" />
                <span>{t('confirmPurchaseBtn')}</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* Original Preview Modal */}
      {showOriginalModal && (
        <div className="fixed inset-0 z-50 bg-black/80 flex flex-col p-4">
          <div className="flex items-center justify-between text-white mb-2">
            <span className="text-xs font-bold">Original Invoice Pages</span>
            <button
              type="button"
              onClick={() => setShowOriginalModal(false)}
              className="p-1.5 rounded-full bg-white/20"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto space-y-3">
            {selectedPages.map((pg, i) =>
              pg.isPdf ? (
                <div key={i} className="bg-white rounded-xl p-4 text-center text-xs font-bold">
                  PDF Document: {pg.name}
                </div>
              ) : (
                <img
                  key={i}
                  src={pg.previewUrl}
                  alt={`Original ${i + 1}`}
                  style={{ transform: `rotate(${pg.rotationDeg}deg)` }}
                  className="w-full rounded-xl bg-white"
                />
              )
            )}
          </div>
        </div>
      )}

      {/* STEP 3: SUCCESS STATE */}
      {scanStep === 'success' && (
        <div className="bg-white p-6 rounded-2xl border border-gray-100 shadow-card-soft text-center space-y-4">
          <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-600 mx-auto flex items-center justify-center">
            <CheckCircle2 className="w-10 h-10" />
          </div>
          <div>
            <h3 className="text-base font-black text-gray-900">Purchase Confirmed!</h3>
            <p className="text-xs text-gray-500 mt-1">
              All {items.length} products have been saved to MongoDB Atlas, and stock quantities have been updated.
            </p>
          </div>

          <div className="p-3 bg-kiryana-softBg rounded-xl text-xs space-y-1 text-left font-mono">
            <div className="flex justify-between">
              <span className="text-gray-500">Invoice:</span>
              <span className="font-bold">{invoiceNumber}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-500">Supplier:</span>
              <span className="font-bold">{supplierName}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-500">Grand Total:</span>
              <span className="font-bold text-emerald-700">Rs. {grandTotal.toFixed(2)}</span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 pt-2">
            <button
              onClick={() => {
                selectedPages.forEach((p) => p.previewUrl && URL.revokeObjectURL(p.previewUrl));
                setScanStep('upload');
                setSelectedPages([]);
                setItems([]);
                setInvoiceData(null);
                setImageWarnings([]);
                setIdempotencyKey('');
                setError('');
              }}
              className="py-3 px-3 bg-gray-100 hover:bg-gray-200 text-gray-800 font-bold rounded-xl text-xs"
            >
              Scan Another
            </button>
            <button
              onClick={() => router.push('/dashboard/products')}
              className="py-3 px-3 bg-kiryana-freshGreen text-white font-bold rounded-xl text-xs"
            >
              View Inventory →
            </button>
          </div>
        </div>
      )}
    </MobileAppShell>
  );
}
