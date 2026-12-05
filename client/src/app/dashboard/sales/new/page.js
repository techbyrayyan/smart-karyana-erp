'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import MobileAppShell from '../../../../components/layout/MobileAppShell';
import { useLanguage } from '../../../../context/LanguageContext';
import { useAuth } from '../../../../context/AuthContext';
import { productApi, customerApi, saleApi, categoryApi, aiInvoiceApi } from '../../../../lib/api';
import ThermalReceipt from '../../../../components/receipt/ThermalReceipt';
import { calculateLinePrice, WEIGHT_PRESETS, getProductUnitType } from '../../../../lib/pricingCalculator';
import { getUnitDimension, normalizeUnitName, resolveUnitConversion } from '../../../../lib/unitConverter';
import { preprocessInvoiceImage } from '../../../../lib/imagePreprocess';
import {
  getLocalizedProductName,
  getLocalizedCategoryName,
  getLocalizedUnitName,
  getLocalizedVariationName,
  hasUrduScript,
  toUrduText,
} from '../../../../lib/urduLocalization';
import {
  Search,
  Plus,
  Minus,
  Trash2,
  ShoppingCart,
  User,
  CheckCircle2,
  AlertCircle,
  Receipt,
  Layers,
  ChevronDown,
  Printer,
  X,
  Package,
  Scale,
  Calculator,
  Camera,
  Upload,
  Sparkles,
  Check,
  Loader2,
} from 'lucide-react';

export default function NewSalePage() {
  const router = useRouter();
  const { t, language } = useLanguage();
  const { profile } = useAuth();

  // Search & Products (loaded once cleanly and filtered instantaneously in memory)
  const [productSearch, setProductSearch] = useState('');
  const [allCatalogProducts, setAllCatalogProducts] = useState([]);
  const [showOutOfStock, setShowOutOfStock] = useState(false);
  const [finishedAlertItems, setFinishedAlertItems] = useState([]);
  const [categories, setCategories] = useState([]);
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [selectedProduct, setSelectedProduct] = useState(null); // for variation selection modal
  const [cart, setCart] = useState([]);

  // Customers (loaded once cleanly and filtered instantaneously in memory)
  const [allCustomers, setAllCustomers] = useState([]);
  const [selectedCustomer, setSelectedCustomer] = useState(null);
  const [isWalkIn, setIsWalkIn] = useState(true);
  const [customerSearch, setCustomerSearch] = useState('');
  const [showCustomerModal, setShowCustomerModal] = useState(false);
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerPhone, setNewCustomerPhone] = useState('');

  // Weight & Quantity Calculator State
  const [weightCalcProduct, setWeightCalcProduct] = useState(null);
  const [weightCalcCustomGrams, setWeightCalcCustomGrams] = useState('1000');
  const [weightCalcUnitMode, setWeightCalcUnitMode] = useState('gram'); // 'gram' | 'kg'
  const [weightCalcEditingIndex, setWeightCalcEditingIndex] = useState(null);

  const openWeightCalculator = (product, editingIndex = null, initialAmount = 1000) => {
    const isVol = getUnitDimension(product?.unit || '') === 'volume';
    setWeightCalcProduct(product);
    setWeightCalcEditingIndex(editingIndex);
    setWeightCalcCustomGrams(String(initialAmount));
    setWeightCalcUnitMode(isVol ? 'ml' : 'gram');
  };

  const handleApplyWeightCalculator = () => {
    if (!weightCalcProduct) return;
    const rawVal = Number(weightCalcCustomGrams) || 0;
    const isSmallUnit = weightCalcUnitMode === 'gram' || weightCalcUnitMode === 'ml';
    const smallAmount = isSmallUnit ? rawVal : rawVal * 1000;
    if (smallAmount <= 0) return;

    const prodBaseUnit = normalizeUnitName(weightCalcProduct.unit || 'KG') || 'KG';
    const isVol = getUnitDimension(prodBaseUnit) === 'volume';
    const inputUnit = isVol ? (weightCalcUnitMode === 'liter' ? 'Liter' : 'ML') : (weightCalcUnitMode === 'kg' ? 'KG' : 'Gram');

    const conv = resolveUnitConversion({
      quantity: rawVal,
      invoiceUnit: inputUnit,
      targetBaseUnit: prodBaseUnit,
      productVariations: weightCalcProduct.variations || [],
    });
    const baseQty = conv.ok ? conv.baseQuantity : smallAmount / 1000;

    const basePrice = Number(weightCalcProduct.pricePerUnit || weightCalcProduct.sellingPrice || 0);
    const calc = calculateLinePrice({
      pricePerUnit: basePrice,
      quantity: rawVal,
      unit: inputUnit,
      unitType: 'weight',
      baseUnit: prodBaseUnit,
    });

    const displayName = isVol
      ? smallAmount >= 1000 && smallAmount % 1000 === 0
        ? `${smallAmount / 1000} Liter`
        : `${smallAmount} ML`
      : smallAmount >= 1000 && smallAmount % 1000 === 0
        ? `${smallAmount / 1000} KG`
        : `${smallAmount} Gram`;

    if (weightCalcEditingIndex !== null) {
      setCart((prev) => {
        const copy = [...prev];
        copy[weightCalcEditingIndex] = {
          ...copy[weightCalcEditingIndex],
          variationName: displayName,
          quantity: baseQty,
          grams: isVol ? undefined : smallAmount,
          ml: isVol ? smallAmount : undefined,
          unit: prodBaseUnit,
          multiplier: 1, // quantity is already normalized to product baseUnit!
          unitPrice: basePrice,
          lineTotal: calc.lineTotal,
        };
        return copy;
      });
    } else {
      setCart((prev) => [
        ...prev,
        {
          product: weightCalcProduct._id,
          productId: weightCalcProduct.productId || null,
          productName: weightCalcProduct.name,
          productNameUrdu: getLocalizedProductName(weightCalcProduct, 'ur'),
          variationName: displayName,
          quantity: baseQty,
          grams: isVol ? undefined : smallAmount,
          ml: isVol ? smallAmount : undefined,
          unit: prodBaseUnit,
          multiplier: 1, // quantity is already normalized to product baseUnit (500g => 0.5 * 1 = 0.5 KG)
          unitPrice: basePrice,
          lineTotal: calc.lineTotal,
        },
      ]);
    }

    setWeightCalcProduct(null);
    setWeightCalcEditingIndex(null);
  };

  // Bill Calculations
  const [discount, setDiscount] = useState('');
  const [paidAmount, setPaidAmount] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('cash'); // 'cash' | 'online' | 'credit_khata'
  const [notes, setNotes] = useState('');

  // Receipt Scanning States
  const [receiptMode, setReceiptMode] = useState(true); // Default to AI Parchi Scanner mode
  const [receiptImages, setReceiptImages] = useState([]);
  const [receiptScanning, setReceiptScanning] = useState(false);
  const [receiptScannedItems, setReceiptScannedItems] = useState([]); // AI-extracted items
  const [receiptError, setReceiptError] = useState('');
  const receiptFileRef = React.useRef(null);
  const receiptCameraRef = React.useRef(null);

  const PARCHI_UNIT_OPTIONS = [
    'KG',
    'Half KG',
    'Pao',
    'Half Pao',
    'Three Pao',
    'Gram',
    'MG',
    'Maund',
    'Liter',
    'ML',
    'Piece',
    'Packet',
    'Dozen',
    'Half Dozen',
    'Box',
    'Peti',
    'Bori',
    'Rs. Amount',
  ];

  // Recompute a single scanned row consistently using live unit & Dozen/Piece conversion math
  const recalcScannedRow = (current, overrides = {}) => {
    const merged = { ...current, ...overrides };
    const rawPrice = Number(merged.unitPrice);
    const price = Number.isFinite(rawPrice) && rawPrice > 0 ? rawPrice : 0;
    const rawQty = Number(merged.quantity);
    const quantity = Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 1;
    const rawUnitStr = String(merged.unit || merged.matchedProductUnit || 'KG').trim();
    const unit = normalizeUnitName(rawUnitStr) || rawUnitStr || 'KG';
    const matchedUnit = merged.matchedProductUnit
      ? normalizeUnitName(merged.matchedProductUnit) || merged.matchedProductUnit
      : null;
    const isCountUnit = ['Dozen', 'Half Dozen', 'Piece'].includes(unit);
    const rateUnit = merged.rateUnit
      ? normalizeUnitName(merged.rateUnit) || merged.rateUnit
      : matchedUnit || (isCountUnit ? unit : null);

    const calc = calculateLinePrice({
      pricePerUnit: price,
      quantity,
      unit,
      baseUnit: matchedUnit,
      rateUnit,
    });

    return {
      ...merged,
      quantity,
      unit,
      unitPrice: price,
      rateUnit: calc.rateUnit || rateUnit || unit,
      perPieceRate: calc.perPieceRate ?? null,
      totalPieces: calc.totalPieces ?? null,
      formulaText: price > 0 ? calc.formulaText : '',
      lineTotal: price > 0 ? calc.lineTotal : 0,
    };
  };

  // Helper to convert scanned items to cart items (supports mass, volume, Dozen/Piece, and Rs. Amount orders)
  const buildCartFromScannedItems = (items) => {
    return items
      .filter((item) => {
        if (item._selected === false) return false;
        const hasName = Boolean((item.matchedProductName || item.productName || '').trim());
        return !(item.isUnreadable && !hasName);
      })
      .map((item) => {
        const unitPrice = Number(item.unitPrice) || Number(item.rateListPrice) || 0;
        const quantity = Number(item.quantity) || 1;
        const rawUnit = normalizeUnitName(item.unit || 'KG') || item.unit || 'KG';
        const dim = getUnitDimension(rawUnit);
        const matchedUnit = item.matchedProductUnit
          ? normalizeUnitName(item.matchedProductUnit) || item.matchedProductUnit
          : null;
        const isCountUnit = ['Dozen', 'Half Dozen', 'Piece'].includes(rawUnit);
        const effectiveRateUnit = item.rateUnit
          ? normalizeUnitName(item.rateUnit) || item.rateUnit
          : matchedUnit || (isCountUnit ? rawUnit : null);

        const targetBaseUnit =
          dim === 'amount'
            ? 'Rs. Amount'
            : dim === 'volume'
              ? matchedUnit && getUnitDimension(matchedUnit) === 'volume'
                ? matchedUnit
                : 'Liter'
              : dim === 'mass'
                ? matchedUnit && getUnitDimension(matchedUnit) === 'mass'
                  ? matchedUnit
                  : 'KG'
                : effectiveRateUnit || matchedUnit || rawUnit;

        const conv =
          dim === 'amount'
            ? { ok: true, baseQuantity: quantity }
            : resolveUnitConversion({
                quantity,
                invoiceUnit: rawUnit,
                targetBaseUnit,
                productVariations: item.matchedProductVariations || [],
              });

        const baseQty = conv.ok ? conv.baseQuantity : quantity;
        const calc = calculateLinePrice({
          pricePerUnit: unitPrice,
          quantity,
          unit: rawUnit,
          baseUnit: matchedUnit,
          rateUnit: effectiveRateUnit,
        });

        const lineTotal = unitPrice > 0 ? calc.lineTotal : 0;
        const displayName =
          dim === 'amount'
            ? `Rs. ${unitPrice > 0 ? lineTotal : quantity} worth`
            : calc.totalPieces && (rawUnit === 'Dozen' || rawUnit === 'Half Dozen' || effectiveRateUnit === 'Dozen')
              ? `${quantity} ${rawUnit} (${calc.totalPieces} pcs @ Rs. ${calc.perPieceRate ?? unitPrice}/pc)`
              : `${quantity} ${rawUnit}`;

        return {
          product: item.matchedProductId || null,
          productId: item.matchedDisplayId || null,
          productName: item.matchedProductName || item.productName || 'Unknown Item',
          productNameUrdu:
            getLocalizedProductName(item, 'ur') || toUrduText(item.matchedProductName || item.productName || ''),
          variationName: displayName,
          quantity: baseQty,
          grams: dim === 'mass' ? calc.grams : undefined,
          ml: dim === 'volume' ? calc.ml : undefined,
          unit: targetBaseUnit,
          multiplier: 1, // quantity is already expressed in targetBaseUnit
          unitPrice,
          lineTotal,
          isFromReceipt: true,
        };
      });
  };

  // Fast crisp preprocessing (~1440px, quality 0.80) for handwritten Urdu parchis on notebook paper
  const compressImageFast = async (file) => {
    if (!file || !file.type || !file.type.startsWith('image/')) return file;
    const processed = await preprocessInvoiceImage(file, {
      maxWidth: 1440,
      quality: 0.8,
      enhanceContrast: true,
    });
    return processed?.processedFile || file;
  };

  // Handle receipt image selection (camera or gallery) with instant compression
  const handleReceiptImageSelect = async (e) => {
    const rawFiles = Array.from(e.target.files || []);
    if (rawFiles.length === 0) return;
    const processed = await Promise.all(
      rawFiles.map(async (f) => {
        const compressed = await compressImageFast(f);
        return {
          file: compressed,
          preview: URL.createObjectURL(compressed),
        };
      })
    );
    setReceiptImages((prev) => [...prev, ...processed]);
    setReceiptError('');
    setReceiptScannedItems([]);
  };

  // Clear receipt images
  const clearReceiptImages = () => {
    receiptImages.forEach((img) => URL.revokeObjectURL(img.preview));
    setReceiptImages([]);
    setReceiptScannedItems([]);
    setReceiptError('');
  };

  // Scan receipt with AI
  const handleScanReceipt = async () => {
    if (receiptImages.length === 0) return;
    setReceiptScanning(true);
    setReceiptError('');
    setReceiptScannedItems([]);

    try {
      const formData = new FormData();
      formData.append('mode', 'sale_parchi');
      receiptImages.forEach((img) => {
        formData.append('invoiceImages', img.file);
      });

      const res = await aiInvoiceApi.scanInvoice(formData);
      if (res.success && res.data && res.data.items) {
        const items = res.data.items.map((item, idx) => {
          const isBlankUnreadable = Boolean(item.isUnreadable) && !(item.productName || '').trim();
          return {
            ...item,
            lineIndex: item.lineIndex || idx + 1,
            _selected: !isBlankUnreadable,
            _editingPrice: false,
          };
        });
        setReceiptScannedItems(items);

        // Auto populate cart immediately with readable items so bill is ready on scan!
        const autoCartItems = buildCartFromScannedItems(items);
        setCart(autoCartItems);
      } else {
        setReceiptError(res.message || 'Failed to scan receipt');
      }
    } catch (err) {
      setReceiptError(err.message || 'AI scanning failed. Try again with a clearer image.');
    } finally {
      setReceiptScanning(false);
    }
  };

  // Add scanned items to cart
  const handleAddScannedItemsToCart = () => {
    const newCartItems = buildCartFromScannedItems(receiptScannedItems);
    if (newCartItems.length === 0) return;
    setCart(newCartItems);
  };

  // Toggle item selection in scanned list
  const toggleScannedItemSelection = (idx) => {
    setReceiptScannedItems((prev) => {
      const copy = [...prev];
      copy[idx] = { ...copy[idx], _selected: !copy[idx]._selected };
      const updatedCart = buildCartFromScannedItems(copy);
      setCart(updatedCart);
      return copy;
    });
  };

  // Shared immutable updater for scanned parchi rows
  const updateScannedRow = (idx, updater) => {
    setReceiptScannedItems((prev) => {
      const copy = [...prev];
      copy[idx] = updater(copy[idx]);
      const updatedCart = buildCartFromScannedItems(copy);
      setCart(updatedCart);
      return copy;
    });
  };

  const updateScannedItemName = (idx, newName) => {
    updateScannedRow(idx, (current) => {
      const cleaned = newName;
      const hasText = Boolean(cleaned.trim());
      return recalcScannedRow(current, {
        productName: cleaned,
        normalizedName: cleaned,
        isUnreadable: !hasText && !current.matchedProductId,
        _selected: hasText || Boolean(current.matchedProductId),
      });
    });
  };

  const updateScannedItemPrice = (idx, newPrice) => {
    updateScannedRow(idx, (current) =>
      recalcScannedRow(current, { unitPrice: Number(newPrice) || 0, isRateListPriceApplied: false })
    );
  };

  const updateScannedItemQty = (idx, newQty) => {
    updateScannedRow(idx, (current) => {
      const parsedQty = Number(newQty);
      const safeQty = Number.isFinite(parsedQty) && parsedQty > 0 ? parsedQty : 0.01;
      return recalcScannedRow(current, { quantity: safeQty });
    });
  };

  const updateScannedItemUnit = (idx, newUnit) => {
    updateScannedRow(idx, (current) => {
      const norm = normalizeUnitName(newUnit) || newUnit;
      const nextRateUnit =
        current.matchedProductUnit
          ? normalizeUnitName(current.matchedProductUnit) || current.matchedProductUnit
          : ['Dozen', 'Half Dozen', 'Piece'].includes(norm)
            ? norm
            : null;
      return recalcScannedRow(current, {
        unit: norm,
        rateUnit: nextRateUnit,
        isAmountOrder: norm === 'Rs. Amount',
      });
    });
  };

  const updateScannedItemRateUnit = (idx, newRateUnit) => {
    updateScannedRow(idx, (current) =>
      recalcScannedRow(current, { rateUnit: normalizeUnitName(newRateUnit) || newRateUnit })
    );
  };

  // Link unmatched or ambiguous scanned parchi row to a store product
  const linkScannedItemToProduct = (idx, prodId) => {
    const prod = allCatalogProducts.find((p) => String(p._id) === String(prodId));
    updateScannedRow(idx, (current) => {
      if (!prod) {
        return recalcScannedRow(current, {
          matchedProductId: null,
          matchedDisplayId: null,
          matchedProductName: null,
          matchedProductUrdu: '',
          matchedProductUnit: null,
          matchedProductVariations: [],
          matchedProductStock: null,
          isMatch: false,
          matchStatus: current.isUnreadable ? 'unreadable' : 'new',
        });
      }
      const sellPrice = Number(prod.sellingPrice || prod.pricePerUnit || prod.salePrice || prod.variations?.[0]?.price || 0);
      const matchedUnit = normalizeUnitName(prod.unit || 'KG') || prod.unit || 'KG';
      const fallbackOrderUnit = current.unit || matchedUnit;
      return recalcScannedRow(current, {
        productName: current.productName?.trim() ? current.productName : prod.name,
        normalizedName: current.normalizedName?.trim() ? current.normalizedName : prod.name,
        productNameUrdu: current.productNameUrdu || prod.nameUrdu || '',
        isUnreadable: false,
        _selected: true,
        unit: fallbackOrderUnit,
        matchedProductId: prod._id,
        matchedDisplayId: prod.productId || null,
        matchedProductName: prod.name,
        matchedProductUrdu: prod.nameUrdu || '',
        matchedProductUnit: prod.unit,
        matchedProductVariations: prod.variations || [],
        matchedProductStock: prod.currentStock,
        unitPrice: sellPrice,
        rateListPrice: sellPrice,
        rateUnit: matchedUnit,
        isRateListPriceApplied: true,
        isMatch: true,
        matchStatus: 'matched',
      });
    });
  };

  // UI Flow States
  const [submitting, setSubmitting] = useState(false);
  const [completedSale, setCompletedSale] = useState(null);
  const [error, setError] = useState('');

  const refreshCatalog = useCallback(async () => {
    try {
      const res = await productApi.getAll({ includeOutOfStock: 'true' });
      if (res.success && Array.isArray(res.products)) {
        setAllCatalogProducts(res.products);
        return res.products;
      }
    } catch (e) {}
    return null;
  }, []);

  // Load categories, full product catalog, and customers in ONE parallel burst (eliminates redundant fetches)
  useEffect(() => {
    let mounted = true;
    Promise.allSettled([
      categoryApi.getAll(),
      productApi.getAll({ includeOutOfStock: 'true' }),
      customerApi.getAll(),
    ]).then(([catRes, prodRes, custRes]) => {
      if (!mounted) return;
      if (catRes.status === 'fulfilled' && catRes.value?.success) {
        setCategories(catRes.value.categories || []);
      }
      if (prodRes.status === 'fulfilled' && prodRes.value?.success) {
        setAllCatalogProducts(prodRes.value.products || []);
      }
      if (custRes.status === 'fulfilled' && custRes.value?.success) {
        setAllCustomers(custRes.value.customers || []);
      }
    });
    return () => {
      mounted = false;
    };
  }, []);

  // Instant 0ms local filtering for POS products & out-of-stock shelf (no DB roundtrip on keystrokes/tabs)
  const { products, outOfStockProducts } = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    const catFilter = selectedCategory && selectedCategory !== 'All' ? selectedCategory : null;

    const matching = allCatalogProducts.filter((p) => {
      if (catFilter && p.category !== catFilter) return false;
      if (!q) return true;
      return (
        (p.name && p.name.toLowerCase().includes(q)) ||
        (p.nameUrdu && p.nameUrdu.toLowerCase().includes(q)) ||
        (p.category && p.category.toLowerCase().includes(q)) ||
        (p.brand && p.brand.toLowerCase().includes(q)) ||
        (p.variant && p.variant.toLowerCase().includes(q))
      );
    });

    const inStock = [];
    const outStock = [];
    for (const p of matching) {
      if ((Number(p.currentStock) || 0) > 0) inStock.push(p);
      else outStock.push(p);
    }

    return {
      products: inStock,
      outOfStockProducts: inStock.length === 0 || showOutOfStock ? outStock : [],
    };
  }, [allCatalogProducts, productSearch, selectedCategory, showOutOfStock]);

  // Instant 0ms local filtering for customer search
  const customers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    if (!q) return allCustomers;
    return allCustomers.filter(
      (c) =>
        (c.name && c.name.toLowerCase().includes(q)) ||
        (c.phone && c.phone.toLowerCase().includes(q)) ||
        (c.address && c.address.toLowerCase().includes(q))
    );
  }, [allCustomers, customerSearch]);

  // Add Item to Cart with chosen variation
  const addItemToCart = (product, variation) => {
    const existingIndex = cart.findIndex(
      (c) => c.product === product._id && c.variationName === variation.name
    );

    if (existingIndex >= 0) {
      // Increase qty
      const copy = [...cart];
      copy[existingIndex].quantity += 1;
      copy[existingIndex].lineTotal = parseFloat(
        (copy[existingIndex].quantity * copy[existingIndex].unitPrice).toFixed(2)
      );
      setCart(copy);
    } else {
      // Add new cart line
      setCart([
        ...cart,
        {
          product: product._id,
          productName: product.name,
          productNameUrdu: getLocalizedProductName(product, 'ur'),
          variationName: variation.name,
          quantity: 1,
          unit: variation.unit || product.unit,
          multiplier: variation.multiplier || 1,
          unitPrice: variation.price,
          lineTotal: variation.price,
        },
      ]);
    }
    setSelectedProduct(null);
  };

  const updateCartQty = (index, delta) => {
    setCart((prev) => {
      const copy = [...prev];
      const newQty = Math.max(0.1, parseFloat((copy[index].quantity + delta).toFixed(2)));
      copy[index].quantity = newQty;
      copy[index].lineTotal = parseFloat((newQty * copy[index].unitPrice).toFixed(2));
      return copy;
    });
  };

  const removeCartItem = (index) => {
    setCart((prev) => prev.filter((_, i) => i !== index));
  };

  // Math Calculations
  const subtotal = cart.reduce((sum, item) => sum + (item.lineTotal || 0), 0);
  const discountVal = parseFloat(discount) || 0;
  const grandTotal = Math.max(0, parseFloat((subtotal - discountVal).toFixed(2)));

  // Auto sync paid amount if cash
  useEffect(() => {
    if (paymentMethod === 'cash') {
      setPaidAmount(grandTotal > 0 ? String(grandTotal) : '');
    } else if (paymentMethod === 'credit_khata') {
      setPaidAmount('0');
    }
  }, [grandTotal, paymentMethod]);

  const paidAmountVal = parseFloat(paidAmount) || 0;
  const remainingBalance = Math.max(0, parseFloat((grandTotal - paidAmountVal).toFixed(2)));

  // Fast Add Quick Customer
  const handleCreateQuickCustomer = async (e) => {
    e.preventDefault();
    if (!newCustomerName.trim()) return;

    try {
      const res = await customerApi.create({
        name: newCustomerName.trim(),
        phone: newCustomerPhone.trim(),
      });
      if (res.success && res.customer) {
        setAllCustomers((prev) => [res.customer, ...prev]);
        setSelectedCustomer(res.customer);
        setIsWalkIn(false);
        setShowCustomerModal(false);
        setNewCustomerName('');
        setNewCustomerPhone('');
      }
    } catch (err) {
      alert(err.message || 'Error creating customer');
    }
  };

  // Submit Sale to Backend
  const handleCompleteSale = async () => {
    if (cart.length === 0) {
      setError('Please add items to cart before completing sale');
      return;
    }

    setSubmitting(true);
    setError('');

    try {
      const payload = {
        customerId: isWalkIn ? null : selectedCustomer?._id,
        customerName: isWalkIn
          ? 'Walk-in Customer (عام گاہک)'
          : selectedCustomer?.name || 'Customer',
        customerPhone: isWalkIn ? '' : selectedCustomer?.phone || '',
        isWalkIn,
        items: cart,
        discount: discountVal,
        paidAmount: paidAmountVal,
        paymentMethod,
        notes,
      };

      const res = await saleApi.create(payload);
      if (res.success && res.sale) {
        setCompletedSale(res.sale);
        setFinishedAlertItems([]);
        // Refresh full catalog once in background (no second request!) to sync stock & out-of-stock banner
        refreshCatalog().then((latestCatalog) => {
          if (Array.isArray(latestCatalog)) {
            const soldIds = new Set((res.sale.items || []).map((it) => String(it.product || '')));
            setFinishedAlertItems(
              latestCatalog.filter((p) => (Number(p.currentStock) || 0) <= 0 && soldIds.has(String(p._id)))
            );
          }
        });
      } else {
        throw new Error(res.message || 'Failed to complete sale');
      }
    } catch (err) {
      setError(err.message || 'Transaction failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <MobileAppShell title={t('newSaleTitle')} showBack={true}>
      {error && (
        <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl flex items-start gap-2 mb-3">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {/* SUCCESS / RECEIPT MODAL */}
      {completedSale ? (
        <div className="space-y-4">
          <div className="bg-emerald-50 border border-emerald-200 p-3 rounded-2xl flex items-center justify-between">
            <div className="flex items-center gap-2 text-emerald-800">
              <CheckCircle2 className="w-5 h-5 text-emerald-600" />
              <div>
                <span className="text-xs font-bold block">{t('saleCompleted')}</span>
                <span className="text-[10px] text-emerald-700">Stock updated atomically</span>
              </div>
            </div>

            <button
              onClick={() => {
                setCompletedSale(null);
                setFinishedAlertItems([]);
                setCart([]);
                setDiscount('');
                setPaidAmount('');
                setNotes('');
                setSelectedCustomer(null);
                setIsWalkIn(true);
                clearReceiptImages();
                setReceiptScannedItems([]);
                setReceiptMode(true);
                refreshCatalog();
              }}
              className="text-xs bg-kiryana-freshGreen text-white font-bold py-1.5 px-3 rounded-xl shadow-sm"
            >
              + Next Bill
            </button>
          </div>

          {finishedAlertItems.length > 0 && (
            <div className="bg-red-50 border border-red-200 p-3 rounded-2xl text-xs text-red-800 space-y-1">
              <p className="font-extrabold flex items-center gap-1.5">
                <AlertCircle className="w-4 h-4 text-red-600 flex-shrink-0" />
                <span>Stock Finished / Out of Stock (ختم ہو گیا):</span>
              </p>
              <p className="text-[11px]">
                {finishedAlertItems.map((p) => getLocalizedProductName(p, language)).join(', ')} —{' '}
                {language === 'ur' ? 'دوبارہ سٹاک آنے تک POS سے ہٹا دیا گیا۔' : 'removed from active POS until restocked.'}
              </p>
            </div>
          )}

          {/* Thermal Receipt Print Preview */}
          <ThermalReceipt sale={completedSale} profile={profile} />
        </div>
      ) : (
        <div className="space-y-3.5">
          {/* Customer Selection Bar */}
          <div className="bg-white p-3 rounded-2xl border border-gray-100 shadow-card-soft">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-full bg-kiryana-lightGreen text-kiryana-darkGreen flex items-center justify-center">
                  <User className="w-4 h-4" />
                </div>
                <div>
                  <span className="text-xs font-bold text-gray-900 block truncate max-w-[150px]">
                    {isWalkIn ? t('walkInCustomer') : selectedCustomer?.name}
                  </span>
                  {!isWalkIn && selectedCustomer?.balance > 0 && (
                    <span className="text-[10px] font-bold text-red-600">
                      Udhaar Khata: Rs. {selectedCustomer.balance}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowCustomerModal(true)}
                  className="text-[11px] font-bold text-kiryana-freshGreen bg-kiryana-lightGreen px-2.5 py-1.5 rounded-xl"
                >
                  Change / Khata
                </button>
              </div>
            </div>
          </div>

          {/* Dynamic Category Selector Bar (Pehle Category Select Karein: e.g. Rice, Atta) */}
          {/* === MODE SELECTOR: Parchi Scan (Primary) vs Manual Catalog === */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setReceiptMode(true)}
              className={`flex-1 py-3 rounded-2xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
                receiptMode
                  ? 'bg-kiryana-darkGreen text-white shadow-md ring-2 ring-emerald-500/20'
                  : 'bg-white border border-gray-200 text-gray-700 hover:bg-gray-50'
              }`}
            >
              <Camera className="w-4 h-4 text-emerald-400" />
              <span>📷 Scan Customer Parchi</span>
            </button>
            <button
              type="button"
              onClick={() => { setReceiptMode(false); setReceiptError(''); }}
              className={`flex-1 py-3 rounded-2xl text-xs font-bold transition-all flex items-center justify-center gap-1.5 ${
                !receiptMode
                  ? 'bg-kiryana-darkGreen text-white shadow-md ring-2 ring-emerald-500/20'
                  : 'bg-white border border-gray-200 text-gray-700 hover:bg-gray-50'
              }`}
            >
              <ShoppingCart className="w-4 h-4 text-emerald-400" />
              <span>🛒 Manual Catalog Sale</span>
            </button>
          </div>

          {/* === RECEIPT SCAN MODE === */}
          {receiptMode && (
            <div className="bg-white rounded-2xl border border-gray-100 shadow-card-soft p-3.5 space-y-3">
              {/* Header */}
              <div className="bg-gradient-to-r from-kiryana-darkGreen to-emerald-800 text-white p-3 rounded-xl">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-5 h-5 text-emerald-200" />
                  <div>
                    <h3 className="text-xs font-bold">AI Receipt / Parchi Scanner</h3>
                    <p className="text-[10px] text-emerald-200">Customer ki parchi ki photo lo, AI items nikaal ke prices lagayega</p>
                  </div>
                </div>
              </div>

              {receiptError && (
                <div className="p-2.5 bg-red-50 border border-red-200 text-red-700 text-[11px] rounded-xl flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
                  <span>{receiptError}</span>
                  <button type="button" onClick={() => setReceiptError('')} className="ml-auto">
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Upload Buttons */}
              {receiptScannedItems.length === 0 && (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => receiptCameraRef.current?.click()}
                      className="p-4 bg-kiryana-softBg hover:bg-emerald-50 border border-gray-200 hover:border-emerald-300 rounded-xl flex flex-col items-center gap-2 transition-all"
                    >
                      <Camera className="w-7 h-7 text-kiryana-darkGreen" />
                      <span className="text-[11px] font-bold text-gray-800">Take Photo</span>
                      <span className="text-[9px] text-gray-500">Camera se parchi ki photo</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => receiptFileRef.current?.click()}
                      className="p-4 bg-kiryana-softBg hover:bg-emerald-50 border border-gray-200 hover:border-emerald-300 rounded-xl flex flex-col items-center gap-2 transition-all"
                    >
                      <Upload className="w-7 h-7 text-kiryana-darkGreen" />
                      <span className="text-[11px] font-bold text-gray-800">Upload Photo</span>
                      <span className="text-[9px] text-gray-500">Gallery se image upload</span>
                    </button>
                  </div>

                  {/* Hidden file inputs */}
                  <input
                    ref={receiptCameraRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    onChange={handleReceiptImageSelect}
                    className="hidden"
                  />
                  <input
                    ref={receiptFileRef}
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={handleReceiptImageSelect}
                    className="hidden"
                  />

                  {/* Preview Selected Images */}
                  {receiptImages.length > 0 && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-bold text-gray-700">
                          Selected Parchi ({receiptImages.length})
                        </span>
                        <button
                          type="button"
                          onClick={clearReceiptImages}
                          className="text-[10px] text-red-500 font-bold"
                        >
                          Clear All
                        </button>
                      </div>
                      <div className="flex gap-2 overflow-x-auto pb-1">
                        {receiptImages.map((img, idx) => (
                          <div key={idx} className="relative flex-shrink-0">
                            <img
                              src={img.preview}
                              alt={`Receipt ${idx + 1}`}
                              className="w-20 h-20 object-cover rounded-lg border-2 border-emerald-200"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                URL.revokeObjectURL(img.preview);
                                setReceiptImages((prev) => prev.filter((_, i) => i !== idx));
                              }}
                              className="absolute -top-1.5 -right-1.5 w-5 h-5 bg-red-500 text-white rounded-full flex items-center justify-center text-[10px]"
                            >
                              ✕
                            </button>
                          </div>
                        ))}
                      </div>

                      {/* Scan Button */}
                      <button
                        type="button"
                        onClick={handleScanReceipt}
                        disabled={receiptScanning}
                        className="w-full py-3 bg-gradient-to-r from-kiryana-freshGreen to-emerald-600 hover:from-kiryana-darkGreen hover:to-emerald-700 text-white font-bold text-xs rounded-xl shadow-lg flex items-center justify-center gap-2 transition-all active:scale-98 disabled:opacity-50"
                      >
                        {receiptScanning ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            <span>AI Reading Parchi... Please Wait</span>
                          </>
                        ) : (
                          <>
                            <Sparkles className="w-4 h-4" />
                            <span>🔍 Scan with AI & Extract Items</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </>
              )}

              {/* === SCANNED ITEMS REVIEW TABLE === */}
              {receiptScannedItems.length > 0 && (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between border-b border-gray-100 pb-2">
                    <h4 className="text-xs font-bold text-gray-800 flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                      <span>Extracted Items ({receiptScannedItems.length})</span>
                    </h4>
                    <button
                      type="button"
                      onClick={() => { setReceiptScannedItems([]); setReceiptImages([]); }}
                      className="text-[10px] text-red-500 font-bold"
                    >
                      Re-scan
                    </button>
                  </div>

                  <div className="space-y-2 max-h-80 overflow-y-auto">
                    {receiptScannedItems.map((item, idx) => {
                      const hasMatch = item.isMatch && item.matchedProductName;
                      const isBlankSlot = Boolean(item.isUnreadable) && !(item.productName || '').trim() && !hasMatch;
                      const price = Number(item.unitPrice) || Number(item.rateListPrice) || 0;
                      const quantity = Number(item.quantity) || 1;
                      const total = price > 0 ? Number(item.lineTotal) || 0 : 0;
                      const normUnit = normalizeUnitName(item.unit || 'KG') || item.unit || 'KG';
                      const isCountItem = ['Dozen', 'Half Dozen', 'Piece'].includes(normUnit) || ['Dozen', 'Half Dozen', 'Piece'].includes(normalizeUnitName(item.rateUnit || ''));
                      const isAmountItem = normUnit === 'Rs. Amount' || Boolean(item.isAmountOrder);

                      return (
                        <div
                          key={item.tempId || idx}
                          className={`p-2.5 rounded-xl border transition-all ${
                            isBlankSlot
                              ? 'bg-red-50/70 border-dashed border-red-300'
                              : item._selected
                                ? hasMatch
                                  ? 'bg-emerald-50 border-emerald-200'
                                  : 'bg-amber-50 border-amber-200'
                                : 'bg-gray-50 border-gray-200 opacity-60'
                          }`}
                        >
                          <div className="flex items-start gap-2">
                            {/* Selection checkbox */}
                            <button
                              type="button"
                              disabled={isBlankSlot}
                              onClick={() => toggleScannedItemSelection(idx)}
                              className={`w-5 h-5 rounded-md border-2 flex items-center justify-center flex-shrink-0 mt-0.5 ${
                                item._selected && !isBlankSlot
                                  ? 'bg-kiryana-freshGreen border-kiryana-darkGreen text-white'
                                  : 'bg-white border-gray-300'
                              }`}
                            >
                              {item._selected && !isBlankSlot && <Check className="w-3 h-3" />}
                            </button>

                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between gap-1">
                                <div className="flex items-center gap-1.5 min-w-0 flex-1">
                                  <span className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded bg-gray-200/80 text-gray-700 flex-shrink-0">
                                    #{item.lineIndex || idx + 1}
                                  </span>
                                  {isBlankSlot ? (
                                    <input
                                      type="text"
                                      value={item.productName || ''}
                                      onChange={(e) => updateScannedItemName(idx, e.target.value)}
                                      placeholder="سمجھ نہیں آیا — خود نام لکھیں یا نیچے سے منتخب کریں"
                                      className="flex-1 min-w-0 px-2 py-0.5 text-[11px] font-semibold border border-red-300 rounded bg-white text-gray-900 placeholder:text-red-400"
                                    />
                                  ) : (
                                    <span className="text-xs font-bold text-gray-900 truncate">
                                      {getLocalizedProductName(item, language)}
                                      {language !== 'ur' && (item.productNameUrdu || item.matchedProductUrdu) ? (
                                        <span className="font-urdu text-[11px] text-gray-600 ml-1.5">
                                          ({item.matchedProductUrdu || item.productNameUrdu})
                                        </span>
                                      ) : null}
                                    </span>
                                  )}
                                </div>

                                {isBlankSlot ? (
                                  <span className="text-[8px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded-full font-bold flex-shrink-0 ml-1">
                                    ✗ Unclear • Khali Jaga
                                  </span>
                                ) : hasMatch ? (
                                  <span className="text-[8px] bg-emerald-100 text-emerald-700 px-1.5 py-0.5 rounded-full font-bold flex-shrink-0 ml-1">
                                    ✓ Matched
                                  </span>
                                ) : isAmountItem ? (
                                  <span className="text-[8px] bg-indigo-100 text-indigo-700 px-1.5 py-0.5 rounded-full font-bold flex-shrink-0 ml-1">
                                    Rs. Amount Order
                                  </span>
                                ) : (
                                  <span className="text-[8px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded-full font-bold flex-shrink-0 ml-1">
                                    ⚠ Select / Set Price
                                  </span>
                                )}
                              </div>

                              {isBlankSlot && item.unreadableReason && (
                                <span className="text-[10px] text-red-600 block mt-0.5">
                                  {item.unreadableReason}
                                </span>
                              )}

                              {!isBlankSlot && item.originalText && item.originalText !== item.productName && (
                                <span className="text-[10px] text-gray-500 font-urdu block truncate">
                                  Parchi: {item.originalText}
                                </span>
                              )}

                              {hasMatch && item.matchedProductName !== item.productName && (
                                <span className="text-[10px] text-emerald-600 block truncate">
                                  → {getLocalizedProductName(item, language)}{' '}
                                  {item.matchedProductStock !== null && item.matchedProductStock <= 0
                                    ? language === 'ur' ? '(ختم)' : '(Out of Stock • ختم)'
                                    : ''}
                                </span>
                              )}

                              {allCatalogProducts.length > 0 && (
                                <select
                                  value={item.matchedProductId || ''}
                                  onChange={(e) => linkScannedItemToProduct(idx, e.target.value)}
                                  className="mt-1 w-full bg-white border border-gray-200 rounded-lg px-2 py-1 text-[10px] font-semibold text-gray-700"
                                >
                                  <option value="">
                                    {hasMatch
                                      ? `${language === 'ur' ? 'منتخب:' : 'Linked:'} ${getLocalizedProductName(item, language)}`
                                      : '-- پراڈکٹ منتخب کریں / Select Store Item --'}
                                  </option>
                                  {allCatalogProducts.map((prod) => (
                                    <option key={prod._id} value={prod._id}>
                                      {getLocalizedProductName(prod, language)}
                                      {language !== 'ur' && prod.nameUrdu && hasUrduScript(prod.nameUrdu) ? ` (${prod.nameUrdu})` : ''} —{' '}
                                      {language === 'ur' ? 'روپے ' : 'Rs. '}
                                      {prod.sellingPrice || prod.pricePerUnit || 0}/{getLocalizedUnitName(prod.unit, language)} (
                                      {prod.currentStock > 0
                                        ? language === 'ur' ? `${prod.currentStock} باقی` : `${prod.currentStock} left`
                                        : language === 'ur' ? 'ختم' : 'Out of Stock'}
                                      )
                                    </option>
                                  ))}
                                </select>
                              )}

                              {!isBlankSlot && (
                                <div className="flex items-center flex-wrap gap-1.5 mt-1.5 text-[10px] text-gray-600">
                                  <label className="flex items-center gap-1 font-bold">
                                    <span>{isAmountItem ? 'Count:' : 'Qty:'}</span>
                                    <input
                                      type="number"
                                      step="any"
                                      value={quantity}
                                      onChange={(e) => updateScannedItemQty(idx, e.target.value)}
                                      className="w-14 px-1.5 py-0.5 text-[11px] border border-gray-300 rounded-md font-mono font-bold bg-white"
                                    />
                                  </label>

                                  <select
                                    value={PARCHI_UNIT_OPTIONS.includes(normUnit) ? normUnit : 'KG'}
                                    onChange={(e) => updateScannedItemUnit(idx, e.target.value)}
                                    className="px-1.5 py-0.5 text-[10px] border border-gray-300 rounded-md font-bold bg-white text-gray-800"
                                  >
                                    {PARCHI_UNIT_OPTIONS.map((u) => (
                                      <option key={u} value={u}>
                                        {getLocalizedUnitName(u, language)}
                                      </option>
                                    ))}
                                  </select>

                                  <span>×</span>
                                  <label className="flex items-center gap-1 font-bold text-kiryana-darkGreen">
                                    <span>Rs.</span>
                                    <input
                                      type="number"
                                      step="any"
                                      value={price > 0 ? price : ''}
                                      placeholder={isAmountItem ? 'Amount' : 'Rate'}
                                      onChange={(e) => updateScannedItemPrice(idx, e.target.value)}
                                      className={`w-20 px-1.5 py-0.5 text-[11px] border rounded-md font-mono font-bold bg-white ${
                                        price <= 0 ? 'border-amber-400 ring-1 ring-amber-200' : 'border-gray-300'
                                      }`}
                                    />
                                  </label>

                                  {isCountItem && !isAmountItem && (
                                    <select
                                      value={normalizeUnitName(item.rateUnit || 'Piece') || 'Piece'}
                                      onChange={(e) => updateScannedItemRateUnit(idx, e.target.value)}
                                      className="px-1.5 py-0.5 text-[10px] border border-indigo-200 rounded-md font-bold bg-indigo-50 text-indigo-700"
                                      title="Rate Basis (Per Dozen or Per Piece)"
                                    >
                                      <option value="Piece">/ Piece</option>
                                      <option value="Half Dozen">/ Half Dozen (6 pcs)</option>
                                      <option value="Dozen">/ Dozen (12 pcs)</option>
                                    </select>
                                  )}

                                  {item.isRateListPriceApplied && (
                                    <span className="text-[8px] bg-blue-50 text-blue-600 px-1 py-0.5 rounded font-bold">
                                      Rate List
                                    </span>
                                  )}
                                </div>
                              )}

                              {!isBlankSlot && item.perPieceRate && isCountItem && !isAmountItem && (
                                <p className="text-[10px] text-indigo-700 font-semibold mt-1">
                                  1 Piece = Rs. {item.perPieceRate.toFixed(2)} • {item.totalPieces} pcs
                                  {price > 0 ? ` = Rs. ${total.toFixed(2)}` : ''}
                                </p>
                              )}
                            </div>

                            {/* Line Total */}
                            <div className="text-right flex-shrink-0">
                              <span className="text-xs font-black font-mono text-kiryana-darkGreen">
                                {isBlankSlot ? '—' : `Rs. ${total > 0 ? total.toFixed(2) : '0.00'}`}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Summary Bar */}
                  <div className="bg-kiryana-softBg border border-emerald-200 p-3 rounded-xl">
                    <div className="flex items-center justify-between text-xs">
                      <div>
                        <span className="text-gray-600">Selected: </span>
                        <span className="font-bold text-gray-900">
                          {receiptScannedItems.filter((i) => i._selected && !(i.isUnreadable && !(i.productName || '').trim())).length} / {receiptScannedItems.length} lines
                        </span>
                      </div>
                      <div>
                        <span className="text-gray-600">Total: </span>
                        <span className="font-black font-mono text-kiryana-darkGreen text-sm">
                          Rs.{' '}
                          {receiptScannedItems
                            .filter((i) => i._selected && !(i.isUnreadable && !(i.productName || '').trim()))
                            .reduce((sum, i) => sum + ((Number(i.unitPrice) || 0) > 0 ? (Number(i.lineTotal) || 0) : 0), 0)
                            .toFixed(2)}
                        </span>
                      </div>
                    </div>
                    {receiptScannedItems.some((i) => i.isUnreadable && !(i.productName || '').trim()) && (
                      <p className="text-[10px] text-red-700 mt-1">
                        ✗ Kuch lines par handwriting samajh nahi aayi — unki khali jaga (# number ke sath) chhor di gayi hai taake koi ghalat item shamil na ho.
                      </p>
                    )}
                    {receiptScannedItems.some((i) => !i.isMatch && !i.isUnreadable && i._selected) && (
                      <p className="text-[10px] text-amber-700 mt-1">
                        ⚠ Kuch items database mein match nahi hue. Unki price manually set karen ya unselect karen.
                      </p>
                    )}
                  </div>

                  {/* Add to Cart Button */}
                  <button
                    type="button"
                    onClick={handleAddScannedItemsToCart}
                    disabled={receiptScannedItems.filter((i) => i._selected && !(i.isUnreadable && !(i.productName || '').trim())).length === 0}
                    className="w-full py-3 bg-kiryana-freshGreen hover:bg-kiryana-darkGreen text-white font-black text-xs rounded-xl shadow-lg flex items-center justify-center gap-2 transition-all active:scale-98 disabled:opacity-50"
                  >
                    <ShoppingCart className="w-4 h-4" />
                    <span>
                      ✅ Add {receiptScannedItems.filter((i) => i._selected && !(i.isUnreadable && !(i.productName || '').trim())).length} Items to Cart
                    </span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* === MANUAL SALE MODE: Category + Products === */}
          {!receiptMode && (
            <>
          {/* Dynamic Category Selector */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between px-1">
              <span className="text-[11px] font-bold text-gray-700">1. Select Category (کیٹیگری چنیں)</span>
              {selectedCategory !== 'All' && (
                <button
                  type="button"
                  onClick={() => setSelectedCategory('All')}
                  className="text-[10px] text-kiryana-freshGreen font-bold hover:underline"
                >
                  View All
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
              <button
                type="button"
                onClick={() => setSelectedCategory('All')}
                className={`px-3 py-1.5 rounded-full text-[11px] font-bold whitespace-nowrap flex-shrink-0 transition-colors ${
                  selectedCategory === 'All'
                    ? 'bg-kiryana-darkGreen text-white shadow-sm'
                    : 'bg-white border border-gray-200 text-gray-700 hover:bg-gray-100'
                }`}
              >
                {language === 'ur' ? 'تمام اشیاء' : 'All Items'}
              </button>

              {categories.map((cat) => (
                <button
                  key={cat._id || cat.name}
                  type="button"
                  onClick={() => setSelectedCategory(cat.name)}
                  className={`px-3 py-1.5 rounded-full text-[11px] font-semibold whitespace-nowrap flex-shrink-0 transition-colors ${
                    selectedCategory === cat.name
                      ? 'bg-kiryana-freshGreen text-white shadow-sm font-bold'
                      : 'bg-white border border-gray-200 text-gray-700 hover:bg-gray-100'
                  }`}
                >
                  {language === 'ur'
                    ? getLocalizedCategoryName(cat, 'ur')
                    : `${cat.name}${cat.nameUrdu && hasUrduScript(cat.nameUrdu) ? ` (${cat.nameUrdu})` : ''}`}
                </button>
              ))}
            </div>
          </div>

          {/* Product Fast Search Input */}
          <div className="relative">
            <div className="absolute inset-y-0 left-0 rtl:left-auto rtl:right-0 pl-3.5 rtl:pr-3.5 flex items-center pointer-events-none text-gray-400">
              <Search className="w-4 h-4" />
            </div>
            <input
              type="text"
              value={productSearch}
              onChange={(e) => setProductSearch(e.target.value)}
              placeholder={selectedCategory === 'All' ? t('searchProducts') : `Search inside "${selectedCategory}"...`}
              className="w-full bg-white border border-gray-200 rounded-xl py-2.5 pl-10 pr-3 rtl:pr-10 rtl:pl-3 text-xs focus:outline-none focus:border-kiryana-freshGreen shadow-sm"
            />
            {productSearch && (
              <button
                type="button"
                onClick={() => setProductSearch('')}
                className="absolute inset-y-0 right-0 pr-3 flex items-center text-gray-400 hover:text-gray-600 text-xs"
              >
                Clear
              </button>
            )}
          </div>

          {/* Fast Category Item Grid / Quick Tapper */}
          <div className="bg-white rounded-2xl border border-gray-100 shadow-card-soft p-3 space-y-2">
            <div className="flex items-center justify-between border-b border-gray-100 pb-1.5">
              <span className="text-[11px] font-bold text-gray-800">
                {language === 'ur'
                  ? `2. چیز پر ٹیپ کریں (${selectedCategory === 'All' ? 'تمام اشیاء' : getLocalizedCategoryName(selectedCategory, 'ur')})`
                  : `2. Tap Item to Add (${selectedCategory === 'All' ? 'All Products' : `${selectedCategory} کی آئٹمز`})`}
              </span>
              <div className="flex items-center gap-2">
                <span className="text-[10px] text-gray-400 font-medium">
                  {products.length} {language === 'ur' ? 'اشیاء' : products.length === 1 ? 'item' : 'items'}
                </span>
                <button
                  type="button"
                  onClick={() => setShowOutOfStock((prev) => !prev)}
                  className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                    showOutOfStock
                      ? 'bg-red-50 border-red-300 text-red-700'
                      : 'bg-gray-50 border-gray-200 text-gray-500 hover:bg-gray-100'
                  }`}
                >
                  {showOutOfStock
                    ? language === 'ur' ? 'ختم چھپائیں' : 'Hide Khatam'
                    : language === 'ur' ? 'ختم سٹاک' : 'Khatam Stock'}
                </button>
              </div>
            </div>

            {products.length === 0 ? (
              <div className="py-4 text-center text-gray-400 text-xs space-y-1">
                <p>No active in-stock products found {selectedCategory !== 'All' ? `under "${selectedCategory}"` : ''}</p>
                {outOfStockProducts.length > 0 && (
                  <p className="text-[11px] text-red-600 font-semibold">
                    {outOfStockProducts.length} matching {outOfStockProducts.length === 1 ? 'item is' : 'items are'} Out of Stock (ختم ہو گیا) below.
                  </p>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2 max-h-56 overflow-y-auto pr-0.5">
                {products.map((p) => (
                  <div
                    key={p._id}
                    onClick={() => {
                      const isWeight = getProductUnitType(p) === 'weight';
                      if (isWeight) {
                        openWeightCalculator(p);
                      } else if (p.variations && p.variations.length > 1) {
                        setSelectedProduct(p);
                      } else {
                        const defaultVar = p.variations?.[0] || {
                          name: `1 ${p.unit}`,
                          unit: p.unit,
                          multiplier: 1,
                          price: p.sellingPrice || p.pricePerUnit || p.salePrice || 0,
                        };
                        addItemToCart(p, defaultVar);
                      }
                    }}
                    className="p-2 bg-kiryana-softBg hover:bg-emerald-50 border border-gray-200 hover:border-emerald-300 rounded-xl cursor-pointer transition-all active:scale-98 flex items-center gap-2"
                  >
                    <div className="flex-1 min-w-0">
                      <span className="text-xs font-bold text-gray-900 block truncate leading-tight">
                        {getLocalizedProductName(p, language)}
                      </span>
                      <div className="flex items-center justify-between mt-0.5">
                        <span className="text-[11px] font-extrabold text-kiryana-darkGreen font-mono">
                          {language === 'ur' ? 'روپے ' : 'Rs. '}
                          {p.sellingPrice || p.pricePerUnit || p.salePrice || 0}
                        </span>
                        <span className="text-[9px] text-gray-500 font-medium">
                          {p.currentStock} {getLocalizedUnitName(p.unit, language)}
                        </span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Read-only Out-of-Stock / Khatam visibility (never clickable to sell) */}
            {(showOutOfStock || products.length === 0) && outOfStockProducts.length > 0 && (
              <div className="pt-2 border-t border-red-100 space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold text-red-700">
                    Out of Stock • ختم ہو گیا ({outOfStockProducts.length})
                  </span>
                  <Link href="/dashboard/purchases/manual" className="text-[10px] font-bold text-kiryana-freshGreen hover:underline">
                    + Restock Items
                  </Link>
                </div>
                <div className="grid grid-cols-2 gap-1.5 max-h-32 overflow-y-auto">
                  {outOfStockProducts.map((p) => (
                    <div
                      key={p._id}
                      aria-disabled="true"
                      className="p-2 bg-red-50/70 border border-red-200 rounded-xl opacity-75 flex items-center justify-between gap-1.5"
                    >
                      <span className="text-[11px] font-bold text-gray-700 truncate">
                        {getLocalizedProductName(p, language)}
                      </span>
                      <span className="text-[9px] font-extrabold text-red-700 bg-red-100 px-1.5 py-0.5 rounded-full flex-shrink-0">
                        {language === 'ur' ? 'ختم (0)' : 'Khatam (0)'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          </>
          )}

          {/* Cart Table / Items */}
          <div className="bg-white rounded-2xl border border-gray-100 shadow-card-soft p-3.5 space-y-3">
            <div className="flex items-center justify-between border-b border-gray-100 pb-2">
              <h3 className="text-xs font-bold text-gray-800 uppercase tracking-wider flex items-center gap-1.5">
                <ShoppingCart className="w-4 h-4 text-kiryana-freshGreen" />
                <span>{t('cart')} ({cart.length})</span>
              </h3>
              {cart.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCart([])}
                  className="text-[10px] text-red-500 font-semibold hover:underline"
                >
                  Clear All
                </button>
              )}
            </div>

            {cart.length === 0 ? (
              <div className="py-6 text-center text-gray-400 text-xs">
                {t('emptyCart')}
              </div>
            ) : (
              <div className="space-y-2.5">
                {cart.map((item, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between p-2.5 bg-kiryana-softBg rounded-xl border border-gray-200 gap-2"
                  >
                    <div className="flex-1 min-w-0 pr-1">
                      <div className="text-xs font-bold text-gray-900 truncate">
                        {getLocalizedProductName(item, language)}
                      </div>
                      <div className="text-[10px] text-gray-500 flex items-center gap-1.5 flex-wrap">
                        <span>
                          {getLocalizedVariationName(item.variationName, language)} @{' '}
                          {language === 'ur' ? `روپے ${item.unitPrice}` : `Rs. ${item.unitPrice}`}
                        </span>
                        {(item.unit === 'KG' || item.grams || item.unitType === 'weight') && (
                          <button
                            type="button"
                            onClick={() => {
                              const matchingProd = products.find((p) => p._id === item.product) || {
                                _id: item.product,
                                name: item.productName,
                                pricePerUnit: item.unitPrice,
                                sellingPrice: item.unitPrice,
                                unitType: 'weight',
                              };
                              openWeightCalculator(
                                matchingProd,
                                idx,
                                item.grams || Math.round((item.quantity || 1) * 1000)
                              );
                            }}
                            className="p-0.5 px-1.5 bg-emerald-100 hover:bg-emerald-200 text-emerald-800 rounded font-bold text-[9px] flex items-center gap-1"
                            title="Open Weight Calculator"
                          >
                            <Scale className="w-2.5 h-2.5" />
                            <span>Weight Calc</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Qty Controls */}
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => updateCartQty(idx, -1)}
                        className="w-6 h-6 rounded-lg bg-white border border-gray-300 flex items-center justify-center text-gray-700 active:scale-95"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <span className="w-8 text-center text-xs font-mono font-bold">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => updateCartQty(idx, 1)}
                        className="w-6 h-6 rounded-lg bg-white border border-gray-300 flex items-center justify-center text-gray-700 active:scale-95"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>

                    {/* Line Total & Remove */}
                    <div className="text-right pl-3 flex items-center gap-2">
                      <span className="text-xs font-mono font-black text-kiryana-darkGreen">
                        Rs. {item.lineTotal?.toFixed(2)}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeCartItem(idx)}
                        className="text-gray-400 hover:text-red-500"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Bill Summary & Payment Details */}
          <div className="bg-white rounded-2xl border border-gray-100 shadow-card-soft p-4 space-y-3">
            <div className="flex justify-between text-xs text-gray-600">
              <span>{t('subtotal')}:</span>
              <span className="font-mono font-bold">Rs. {subtotal.toFixed(2)}</span>
            </div>

            <div className="flex items-center justify-between gap-4">
              <span className="text-xs text-gray-600">{t('discount')} (Rs):</span>
              <input
                type="number"
                step="any"
                value={discount}
                onChange={(e) => setDiscount(e.target.value)}
                placeholder="0"
                className="w-24 bg-kiryana-softBg border border-gray-200 rounded-lg p-1.5 text-xs text-right font-mono font-bold"
              />
            </div>

            <div className="flex justify-between items-center text-sm font-black text-kiryana-darkGreen border-t border-b border-gray-100 py-2">
              <span>{t('grandTotal')}:</span>
              <span className="font-mono text-base">Rs. {grandTotal.toFixed(2)}</span>
            </div>

            {/* Payment Method Selector */}
            <div>
              <label className="text-[10px] font-bold text-gray-500 block mb-1">Payment Method</label>
              <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  onClick={() => setPaymentMethod('cash')}
                  className={`py-2 rounded-xl text-xs font-bold transition-all ${
                    paymentMethod === 'cash'
                      ? 'bg-kiryana-darkGreen text-white shadow-sm'
                      : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                  }`}
                >
                  {t('cash')}
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentMethod('online')}
                  className={`py-2 rounded-xl text-xs font-bold transition-all ${
                    paymentMethod === 'online'
                      ? 'bg-kiryana-darkGreen text-white shadow-sm'
                      : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                  }`}
                >
                  {t('online')}
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentMethod('credit_khata')}
                  className={`py-2 rounded-xl text-xs font-bold transition-all ${
                    paymentMethod === 'credit_khata'
                      ? 'bg-red-600 text-white shadow-sm'
                      : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                  }`}
                >
                  {t('creditKhata')}
                </button>
              </div>
            </div>

            {/* Paid Amount & Remaining Balance */}
            <div className="grid grid-cols-2 gap-2 text-xs pt-1">
              <div>
                <label className="text-[10px] text-gray-500 block">{t('paidAmount')}</label>
                <input
                  type="number"
                  step="any"
                  value={paidAmount}
                  onChange={(e) => setPaidAmount(e.target.value)}
                  placeholder="Rs. 0"
                  className="w-full bg-kiryana-softBg border border-gray-200 rounded-lg p-2 text-xs font-mono font-bold"
                />
              </div>

              <div>
                <label className="text-[10px] text-gray-500 block">{t('remainingBalance')}</label>
                <div className={`p-2 rounded-lg font-mono font-bold text-xs ${remainingBalance > 0 ? 'bg-red-50 text-red-600' : 'bg-gray-100 text-gray-800'}`}>
                  Rs. {remainingBalance.toFixed(2)}
                </div>
              </div>
            </div>
          </div>

          {/* Confirm Button */}
          <button
            type="button"
            disabled={submitting || cart.length === 0}
            onClick={handleCompleteSale}
            className="w-full py-4 bg-kiryana-freshGreen hover:bg-kiryana-darkGreen active:scale-98 text-white font-black text-sm rounded-2xl shadow-lg transition-all flex items-center justify-center gap-2"
          >
            {submitting ? (
              <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
            ) : (
              <>
                <Receipt className="w-5 h-5" />
                <span>{t('completeSale')} • Rs. {grandTotal.toFixed(2)}</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* MODAL 1: VARIATION SELECTION MODAL */}
      {selectedProduct && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center p-3">
          <div className="bg-white w-full max-w-sm rounded-3xl p-4 shadow-2xl space-y-3">
            <div className="flex items-center justify-between border-b border-gray-100 pb-2">
              <div>
                <h4 className="text-sm font-bold text-gray-900">
                  {getLocalizedProductName(selectedProduct, language)}
                </h4>
                <p className="text-[10px] text-gray-500">{t('selectVariation')}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedProduct(null)}
                className="p-1 rounded-full text-gray-400 hover:text-gray-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2 max-h-60 overflow-y-auto">
              {(selectedProduct.variations || []).map((v, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => {
                    addItemToCart(selectedProduct, v);
                    setProductSearch('');
                  }}
                  className="w-full flex items-center justify-between p-3 bg-kiryana-softBg hover:bg-kiryana-lightGreen/50 rounded-xl border border-gray-200 transition-colors text-left"
                >
                  <span className="text-xs font-bold text-gray-900">{v.name}</span>
                  <span className="text-xs font-black text-kiryana-darkGreen font-mono">
                    Rs. {v.price}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* MODAL 2: CUSTOMER SELECTOR / ADD MODAL */}
      {showCustomerModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center p-3">
          <div className="bg-white w-full max-w-sm rounded-3xl p-4 shadow-2xl space-y-3">
            <div className="flex items-center justify-between border-b border-gray-100 pb-2">
              <h4 className="text-xs font-bold text-gray-900 uppercase tracking-wider">
                {t('selectCustomer')}
              </h4>
              <button
                type="button"
                onClick={() => setShowCustomerModal(false)}
                className="p-1 rounded-full text-gray-400 hover:text-gray-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Quick Walk-in Button */}
            <button
              type="button"
              onClick={() => {
                setIsWalkIn(true);
                setSelectedCustomer(null);
                setShowCustomerModal(false);
              }}
              className="w-full py-2.5 px-3 bg-gray-100 hover:bg-gray-200 rounded-xl text-xs font-bold text-gray-800 text-left flex items-center justify-between"
            >
              <span>{t('walkInCustomer')}</span>
              {isWalkIn && <span className="text-xs text-kiryana-freshGreen">✓</span>}
            </button>

            {/* Customer Search & List */}
            <input
              type="text"
              value={customerSearch}
              onChange={(e) => setCustomerSearch(e.target.value)}
              placeholder="Search customer name or phone..."
              className="w-full bg-kiryana-softBg border border-gray-200 rounded-xl p-2 text-xs"
            />

            <div className="max-h-44 overflow-y-auto divide-y divide-gray-100 space-y-1">
              {customers.map((c) => (
                <div
                  key={c._id}
                  onClick={() => {
                    setSelectedCustomer(c);
                    setIsWalkIn(false);
                    setShowCustomerModal(false);
                  }}
                  className="p-2 flex items-center justify-between hover:bg-kiryana-lightGreen/30 rounded-lg cursor-pointer"
                >
                  <div>
                    <span className="text-xs font-bold text-gray-900 block">{c.name}</span>
                    <span className="text-[10px] text-gray-500">{c.phone || 'No phone'}</span>
                  </div>
                  {c.balance > 0 && (
                    <span className="text-[10px] font-bold text-red-600">
                      Rs. {c.balance} (Udhaar)
                    </span>
                  )}
                </div>
              ))}
            </div>

            {/* Quick Add Customer Sub-form */}
            <div className="border-t border-gray-100 pt-2 space-y-2">
              <span className="text-[10px] font-bold text-gray-500 block uppercase">
                + Quick Add Customer
              </span>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  placeholder="Customer Name"
                  value={newCustomerName}
                  onChange={(e) => setNewCustomerName(e.target.value)}
                  className="bg-kiryana-softBg border border-gray-200 rounded-lg p-2 text-xs"
                />
                <input
                  type="text"
                  placeholder="Phone"
                  value={newCustomerPhone}
                  onChange={(e) => setNewCustomerPhone(e.target.value)}
                  className="bg-kiryana-softBg border border-gray-200 rounded-lg p-2 text-xs"
                />
              </div>
              <button
                type="button"
                onClick={handleCreateQuickCustomer}
                className="w-full py-2 bg-kiryana-freshGreen text-white text-xs font-bold rounded-xl"
              >
                Save & Select Customer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: INTEGRATED WEIGHT & QUANTITY CALCULATOR */}
      {weightCalcProduct && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-end sm:items-center justify-center p-3 animate-fade-in">
          <div className="bg-white w-full max-w-sm rounded-3xl overflow-hidden shadow-2xl border border-gray-100">
            {/* Header */}
            <div className="bg-kiryana-darkGreen text-white p-4 flex items-center justify-between">
              <div>
                <span className="text-[10px] text-emerald-200 font-bold uppercase block">
                  Weight & Quantity Calculator (وزن اور قیمت)
                </span>
                <h4 className="text-sm font-bold truncate">{weightCalcProduct.name}</h4>
                {weightCalcProduct.nameUrdu && (
                  <p className="text-xs text-emerald-100 font-urdu">{weightCalcProduct.nameUrdu}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setWeightCalcProduct(null);
                  setWeightCalcEditingIndex(null);
                }}
                className="p-1 rounded-full text-white/80 hover:text-white hover:bg-white/10"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 space-y-3.5">
              {/* Rate List Base Price Display */}
              <div className="bg-emerald-50 border border-emerald-100 p-2.5 rounded-xl flex items-center justify-between text-xs">
                <span className="font-bold text-emerald-900">Rate List Price:</span>
                <span className="font-black font-mono text-emerald-950 text-sm">
                  Rs. {(weightCalcProduct.pricePerUnit || weightCalcProduct.sellingPrice || 0).toFixed(2)} / KG
                </span>
              </div>

              {/* Quick Preset Buttons */}
              <div>
                {(() => {
                  const isVol = getUnitDimension(weightCalcProduct?.unit || '') === 'volume';
                  const smallMode = isVol ? 'ml' : 'gram';
                  const activePresets = isVol
                    ? [
                        { label: '1 Liter', grams: 1000 },
                        { label: '500 ML', grams: 500 },
                        { label: '250 ML', grams: 250 },
                        { label: '750 ML', grams: 750 },
                        { label: '100 ML', grams: 100 },
                        { label: '2 Liter', grams: 2000 },
                      ]
                    : WEIGHT_PRESETS;
                  return (
                    <>
                      <label className="text-[10px] font-bold text-gray-500 uppercase tracking-wider block mb-1.5">
                        {isVol ? 'Quick Volume Presets' : 'Quick Weight Presets (چٹکی ریٹ)'}
                      </label>
                      <div className="grid grid-cols-3 gap-1.5">
                        {activePresets.map((preset, idx) => {
                          const isSelected =
                            (weightCalcUnitMode === smallMode
                              ? Number(weightCalcCustomGrams)
                              : Number(weightCalcCustomGrams) * 1000) === preset.grams;
                          const price =
                            Math.round(
                              ((preset.grams / 1000) *
                                (weightCalcProduct.pricePerUnit || weightCalcProduct.sellingPrice || 0) +
                                Number.EPSILON) *
                                100
                            ) / 100;
                          return (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => {
                                setWeightCalcUnitMode(smallMode);
                                setWeightCalcCustomGrams(String(preset.grams));
                              }}
                              className={`p-2 rounded-xl border text-center transition-all ${
                                isSelected
                                  ? 'bg-kiryana-freshGreen text-white border-kiryana-darkGreen shadow-sm scale-102'
                                  : 'bg-kiryana-softBg border-gray-200 hover:border-emerald-300 text-gray-800'
                              }`}
                            >
                              <span className="text-xs font-bold block">{preset.label}</span>
                              <span
                                className={`text-[10px] font-mono block ${
                                  isSelected ? 'text-white' : 'text-kiryana-darkGreen font-extrabold'
                                }`}
                              >
                                Rs. {price}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </>
                  );
                })()}
              </div>

              {/* Custom Weight / Volume Input */}
              <div className="bg-gray-50 p-3 rounded-2xl border border-gray-200 space-y-2">
                {(() => {
                  const isVol = getUnitDimension(weightCalcProduct?.unit || '') === 'volume';
                  const smallLabel = isVol ? 'ML' : 'Gram (گرام)';
                  const largeLabel = isVol ? 'Liter (لیٹر)' : 'KG (کلو)';
                  const smallMode = isVol ? 'ml' : 'gram';
                  const largeMode = isVol ? 'liter' : 'kg';
                  const rawVal = Number(weightCalcCustomGrams) || 0;
                  const inputUnit = isVol
                    ? (weightCalcUnitMode === 'liter' ? 'Liter' : 'ML')
                    : (weightCalcUnitMode === 'kg' ? 'KG' : 'Gram');
                  const baseP = Number(
                    weightCalcProduct.pricePerUnit || weightCalcProduct.sellingPrice || 0
                  );
                  const calc = calculateLinePrice({
                    pricePerUnit: baseP,
                    quantity: rawVal,
                    unit: inputUnit,
                    unitType: 'weight',
                    baseUnit: weightCalcProduct?.unit || (isVol ? 'Liter' : 'KG'),
                  });

                  return (
                    <>
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-gray-700">
                          {isVol ? 'Custom Volume:' : 'Custom Weight:'}
                        </span>
                        <div className="flex bg-gray-200 rounded-lg p-0.5 text-[10px]">
                          <button
                            type="button"
                            onClick={() => {
                              if (weightCalcUnitMode === largeMode) {
                                setWeightCalcCustomGrams(String((Number(weightCalcCustomGrams) || 0) * 1000));
                              }
                              setWeightCalcUnitMode(smallMode);
                            }}
                            className={`px-2 py-0.5 rounded-md font-bold ${
                              weightCalcUnitMode === smallMode
                                ? 'bg-white text-gray-900 shadow-sm'
                                : 'text-gray-600'
                            }`}
                          >
                            {smallLabel}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (weightCalcUnitMode === smallMode) {
                                setWeightCalcCustomGrams(String((Number(weightCalcCustomGrams) || 0) / 1000));
                              }
                              setWeightCalcUnitMode(largeMode);
                            }}
                            className={`px-2 py-0.5 rounded-md font-bold ${
                              weightCalcUnitMode === largeMode
                                ? 'bg-white text-gray-900 shadow-sm'
                                : 'text-gray-600'
                            }`}
                          >
                            {largeLabel}
                          </button>
                        </div>
                      </div>

                      <div className="relative">
                        <input
                          type="number"
                          step="any"
                          value={weightCalcCustomGrams}
                          onChange={(e) => setWeightCalcCustomGrams(e.target.value)}
                          placeholder={weightCalcUnitMode === smallMode ? 'e.g. 500' : 'e.g. 0.5'}
                          className="w-full px-3 py-2 text-sm font-black font-mono bg-white border border-gray-300 rounded-xl outline-none focus:border-kiryana-freshGreen"
                          autoFocus
                        />
                        <span className="absolute right-3 top-2.5 text-xs text-gray-400 font-bold uppercase">
                          {weightCalcUnitMode}
                        </span>
                      </div>

                      <div className="pt-1 border-t border-gray-200 flex items-center justify-between">
                        <span className="text-[10px] text-gray-500 font-mono">{calc.formulaText}</span>
                        <span className="text-base font-black font-mono text-kiryana-darkGreen">
                          Rs. {calc.lineTotal.toFixed(2)}
                        </span>
                      </div>
                    </>
                  );
                })()}
              </div>

              {/* Action Button */}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setWeightCalcProduct(null);
                    setWeightCalcEditingIndex(null);
                  }}
                  className="py-2.5 px-4 bg-gray-100 hover:bg-gray-200 text-gray-700 font-bold text-xs rounded-xl"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleApplyWeightCalculator}
                  className="flex-1 py-2.5 px-4 bg-kiryana-freshGreen hover:bg-kiryana-darkGreen text-white font-bold text-xs rounded-xl flex items-center justify-center gap-1.5 shadow-md active:scale-98 transition-all"
                >
                  <Check className="w-4 h-4" />
                  <span>{weightCalcEditingIndex !== null ? 'Update Cart Item' : 'Add to Cart'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </MobileAppShell>
  );
}
