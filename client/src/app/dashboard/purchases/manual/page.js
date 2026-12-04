'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import MobileAppShell from '../../../../components/layout/MobileAppShell';
import { useLanguage } from '../../../../context/LanguageContext';
import { purchaseApi, productApi } from '../../../../lib/api';
import { SUPPORTED_PURCHASE_UNITS, isVariableUnit, normalizeUnitName } from '../../../../lib/unitConverter';
import { matchProductToCatalog } from '../../../../lib/productMatcher';
import { Plus, Trash2, Check, CheckCircle2, Sparkles } from 'lucide-react';

const createEmptyRow = () => ({
  productName: '',
  matchedProductId: null,
  matchedProductName: null,
  forceCreateNew: false,
  candidates: [],
  quantity: '1',
  unit: 'KG',
  unitPrice: '',
  lineTotal: 0,
  conversionFactor: '',
  baseUnit: '', // Must NOT default to 'KG' — resolved dynamically from selected unit or variable-unit prompt
  conversionConfirmed: false,
});

export default function ManualPurchasePage() {
  const router = useRouter();
  const { t } = useLanguage();

  const [supplierName, setSupplierName] = useState('');
  const [invoiceNumber, setInvoiceNumber] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(new Date().toISOString().split('T')[0]);
  const [catalog, setCatalog] = useState([]);
  const [items, setItems] = useState([createEmptyRow()]);
  const [notes, setNotes] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const submittingRef = useRef(false);
  const [idempotencyKey] = useState(() =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `man-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  );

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

  const updateItem = (idx, field, val) => {
    setItems((prev) => {
      const copy = [...prev];
      const next = { ...copy[idx], [field]: val };

      if (field === 'quantity' || field === 'unitPrice') {
        const q = Number(field === 'quantity' ? val : next.quantity) || 0;
        const p = Number(field === 'unitPrice' ? val : next.unitPrice) || 0;
        next.lineTotal = parseFloat((q * p).toFixed(2));
      }

      if (field === 'unit') {
        // Clear any stale conversion state when unit changes
        next.conversionFactor = '';
        next.baseUnit = '';
        next.conversionConfirmed = false;
      }

      if (field === 'productName') {
        next.matchedProductId = null;
        next.matchedProductName = null;
        next.forceCreateNew = false;
        next.candidates = [];

        if (String(val).trim() && catalog.length > 0) {
          const match = matchProductToCatalog({ productName: val }, catalog);
          if (match.status === 'matched' && match.product) {
            next.matchedProductId = match.product._id;
            next.matchedProductName = match.product.name;
            if (!next.unit || next.unit === 'KG') {
              next.unit = normalizeUnitName(match.product.unit) || match.product.unit || next.unit;
            }
          } else if (match.status === 'ambiguous') {
            next.candidates = match.candidates.map((c) => c.product);
          }
        }
      }

      copy[idx] = next;
      return copy;
    });
  };

  const selectMatchedProduct = (idx, prod) => {
    setItems((prev) => {
      const copy = [...prev];
      if (!prod) {
        copy[idx] = {
          ...copy[idx],
          matchedProductId: null,
          matchedProductName: null,
          forceCreateNew: true,
          candidates: [],
        };
      } else {
        copy[idx] = {
          ...copy[idx],
          productName: prod.name,
          matchedProductId: prod._id,
          matchedProductName: prod.name,
          unit: normalizeUnitName(prod.unit) || prod.unit || copy[idx].unit,
          forceCreateNew: false,
          candidates: [],
          conversionFactor: '',
          baseUnit: '',
          conversionConfirmed: false,
        };
      }
      return copy;
    });
  };

  const addItemRow = () => {
    setItems((prev) => [...prev, createEmptyRow()]);
  };

  const removeItemRow = (idx) => {
    if (items.length === 1) return;
    setItems((prev) => prev.filter((_, i) => i !== idx));
  };

  const subtotal = items.reduce((sum, it) => sum + (Number(it.lineTotal) || 0), 0);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submittingRef.current || loading) return;

    if (!supplierName.trim()) {
      setError('Supplier name is required');
      return;
    }

    if (items.some((it) => !it.productName.trim() || it.unitPrice === '' || Number(it.unitPrice) <= 0)) {
      setError('Please provide product names and valid prices for all items');
      return;
    }

    submittingRef.current = true;
    setLoading(true);
    setError('');

    try {
      const preparedItems = items.map((it) => {
        const variable = isVariableUnit(it.unit);
        const factor = Number(it.conversionFactor);
        const hasFactor = Number.isFinite(factor) && factor > 0;
        const chosenBaseUnit = variable ? it.baseUnit || '' : '';

        return {
          product: it.matchedProductId || null,
          matchedProductId: it.matchedProductId || null,
          forceCreateNew: Boolean(it.forceCreateNew),
          productName: it.productName.trim(),
          quantity: Number(it.quantity),
          unit: it.unit,
          unitPrice: Number(it.unitPrice),
          lineTotal: Number(it.lineTotal),
          baseUnit: chosenBaseUnit || null,
          conversionFactor: hasFactor ? factor : null,
          conversionConfirmed: hasFactor || (variable && chosenBaseUnit === it.unit) || Boolean(it.conversionConfirmed),
        };
      });

      const payload = {
        idempotencyKey,
        supplierName: supplierName.trim(),
        invoiceNumber: invoiceNumber.trim() || `MAN-${Date.now().toString().slice(-6)}`,
        purchaseDate,
        items: preparedItems,
        subtotal,
        total: subtotal,
        grandTotal: subtotal,
        paidAmount: subtotal,
        notes,
      };

      const res = await purchaseApi.createManual(payload);
      if (res.success) {
        router.push('/dashboard/purchases');
      }
    } catch (err) {
      setError(err.message || 'Error saving purchase');
    } finally {
      submittingRef.current = false;
      setLoading(false);
    }
  };

  return (
    <MobileAppShell title="Manual Purchase" showBack={true}>
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-xl">
            {error}
          </div>
        )}

        <div className="bg-white p-4 rounded-2xl border border-gray-100 shadow-card-soft space-y-3">
          <h3 className="text-xs font-bold text-gray-800 uppercase tracking-wider">
            Supplier & Memo Details
          </h3>

          <div>
            <label className="text-[10px] text-gray-500 block mb-1">Supplier / Mandi Name *</label>
            <input
              type="text"
              required
              value={supplierName}
              onChange={(e) => setSupplierName(e.target.value)}
              placeholder="e.g. Haji Yousaf Mandi Dealer"
              className="w-full bg-kiryana-softBg border border-gray-200 rounded-xl p-2.5 text-xs font-bold"
            />
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <div>
              <label className="text-[10px] text-gray-500 block mb-1">Invoice / Memo #</label>
              <input
                type="text"
                value={invoiceNumber}
                onChange={(e) => setInvoiceNumber(e.target.value)}
                placeholder="Optional"
                className="w-full bg-kiryana-softBg border border-gray-200 rounded-xl p-2.5 text-xs font-mono"
              />
            </div>

            <div>
              <label className="text-[10px] text-gray-500 block mb-1">Date</label>
              <input
                type="date"
                value={purchaseDate}
                onChange={(e) => setPurchaseDate(e.target.value)}
                className="w-full bg-kiryana-softBg border border-gray-200 rounded-xl p-2.5 text-xs"
              />
            </div>
          </div>
        </div>

        {/* Items List */}
        <div className="bg-white p-4 rounded-2xl border border-gray-100 shadow-card-soft space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-bold text-gray-800 uppercase tracking-wider">
              Purchase Items ({items.length})
            </h3>
            <button
              type="button"
              onClick={addItemRow}
              className="text-[10px] font-bold text-kiryana-freshGreen bg-kiryana-lightGreen px-2.5 py-1 rounded-lg flex items-center gap-1"
            >
              <Plus className="w-3 h-3" /> Add Item
            </button>
          </div>

          <div className="space-y-2.5">
            {items.map((it, idx) => (
              <div key={idx} className="p-3 bg-kiryana-softBg rounded-xl border border-gray-200 space-y-2">
                <div className="flex items-center justify-between text-[10px]">
                  {it.matchedProductId ? (
                    <span className="bg-emerald-100 text-emerald-800 font-bold px-2 py-0.5 rounded-full flex items-center gap-1">
                      <CheckCircle2 className="w-3 h-3" /> Existing: {it.matchedProductName}
                    </span>
                  ) : (
                    <span className="bg-amber-100 text-amber-800 font-bold px-2 py-0.5 rounded-full flex items-center gap-1">
                      <Sparkles className="w-3 h-3" /> New SKU
                    </span>
                  )}
                  {catalog.length > 0 && (
                    <select
                      value={it.matchedProductId || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (!val) {
                          selectMatchedProduct(idx, null);
                        } else {
                          const found = catalog.find((p) => String(p._id) === val);
                          if (found) selectMatchedProduct(idx, found);
                        }
                      }}
                      className="max-w-[160px] bg-white border border-gray-200 rounded-lg px-2 py-0.5 text-[10px] font-semibold"
                    >
                      <option value="">Link existing product...</option>
                      {catalog.map((p) => (
                        <option key={p._id} value={p._id}>
                          {p.name} ({p.currentStock} {p.unit})
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    required
                    placeholder="Product Name"
                    value={it.productName}
                    onChange={(e) => updateItem(idx, 'productName', e.target.value)}
                    className="flex-1 bg-white border border-gray-200 rounded-lg p-2 text-xs font-bold"
                  />
                  {items.length > 1 && (
                    <button
                      type="button"
                      onClick={() => removeItemRow(idx)}
                      className="p-1.5 text-gray-400 hover:text-red-500"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>

                {it.candidates && it.candidates.length > 0 && !it.matchedProductId && (
                  <div className="bg-amber-50 border border-amber-200 rounded-lg p-2 space-y-1 text-[10px]">
                    <span className="font-bold text-amber-900 block">Possible existing products:</span>
                    <div className="flex flex-wrap gap-1">
                      {it.candidates.map((cand) => (
                        <button
                          key={cand._id}
                          type="button"
                          onClick={() => selectMatchedProduct(idx, cand)}
                          className="px-2 py-0.5 bg-white border border-amber-300 rounded-md font-bold text-gray-800 hover:bg-emerald-50"
                        >
                          {cand.name} ({cand.currentStock} {cand.unit})
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => selectMatchedProduct(idx, null)}
                        className="px-2 py-0.5 bg-amber-200 text-amber-950 rounded-md font-bold"
                      >
                        Create New SKU
                      </button>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-4 gap-1.5 text-center">
                  <div>
                    <label className="text-[9px] text-gray-400 block">Qty</label>
                    <input
                      type="number"
                      step="any"
                      required
                      value={it.quantity}
                      onChange={(e) => updateItem(idx, 'quantity', e.target.value)}
                      className="w-full bg-white border border-gray-200 rounded-lg p-1.5 text-xs font-mono text-center"
                    />
                  </div>

                  <div>
                    <label className="text-[9px] text-gray-400 block">Unit</label>
                    <input
                      type="text"
                      list="manual-purchase-units"
                      value={it.unit}
                      onChange={(e) => updateItem(idx, 'unit', e.target.value)}
                      className="w-full bg-white border border-gray-200 rounded-lg p-1.5 text-xs text-center"
                    />
                  </div>

                  <div>
                    <label className="text-[9px] text-gray-400 block">Cost Rate</label>
                    <input
                      type="number"
                      step="any"
                      required
                      value={it.unitPrice}
                      onChange={(e) => updateItem(idx, 'unitPrice', e.target.value)}
                      className="w-full bg-white border border-gray-200 rounded-lg p-1.5 text-xs font-mono text-center font-bold"
                    />
                  </div>

                  <div>
                    <label className="text-[9px] text-gray-400 block">Total</label>
                    <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-1.5 text-xs font-mono font-bold text-emerald-800">
                      {it.lineTotal}
                    </div>
                  </div>
                </div>

                {isVariableUnit(it.unit) && (
                  <div className="bg-amber-50 border border-amber-200 rounded-lg p-2 text-[10px] text-amber-900 flex flex-wrap items-center gap-2">
                    <span className="font-bold">1 {it.unit} =</span>
                    <input
                      type="number"
                      step="any"
                      min="0"
                      placeholder="Factor (e.g. 50)"
                      value={it.conversionFactor ?? ''}
                      onChange={(e) => updateItem(idx, 'conversionFactor', e.target.value)}
                      className="w-24 bg-white border border-amber-300 rounded px-2 py-1 text-xs font-mono text-center"
                    />
                    <select
                      value={it.baseUnit || (it.unit === 'Bori' ? 'KG' : 'Piece')}
                      onChange={(e) => updateItem(idx, 'baseUnit', e.target.value)}
                      className="bg-white border border-amber-300 rounded px-2 py-1 text-xs font-bold"
                    >
                      <option value="KG">KG</option>
                      <option value="Piece">Piece</option>
                      <option value="Packet">Packet</option>
                      <option value="Liter">Liter</option>
                      <option value={it.unit}>{it.unit} (1:1)</option>
                    </select>
                  </div>
                )}
              </div>
            ))}
            <datalist id="manual-purchase-units">
              {SUPPORTED_PURCHASE_UNITS.map((u) => (
                <option key={u} value={u} />
              ))}
            </datalist>
          </div>

          <div className="p-3 bg-kiryana-darkGreen text-white rounded-xl flex justify-between items-center text-xs font-bold">
            <span>Total Purchase Amount:</span>
            <span className="text-sm font-mono font-black">Rs. {subtotal.toFixed(2)}</span>
          </div>
        </div>

        <button
          type="submit"
          disabled={loading}
          className="w-full py-3.5 bg-kiryana-freshGreen text-white font-bold rounded-xl shadow-md text-xs flex items-center justify-center gap-1.5"
        >
          {loading ? (
            'Saving to Database...'
          ) : (
            <>
              <Check className="w-4 h-4" />
              <span>Confirm Purchase & Update Stock</span>
            </>
          )}
        </button>
      </form>
    </MobileAppShell>
  );
}
