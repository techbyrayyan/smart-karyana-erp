'use client';

import React, { useRef, useState, useEffect } from 'react';
import { useLanguage } from '../../context/LanguageContext';
import { Printer, Languages } from 'lucide-react';
import {
  getLocalizedProductName,
  getLocalizedUnitName,
  getLocalizedVariationName,
  toUrduText,
} from '../../lib/urduLocalization';

export default function ThermalReceipt({ sale, profile, onPrint }) {
  const { t, language } = useLanguage();
  const printRef = useRef(null);
  const [receiptLang, setReceiptLang] = useState(language === 'ur' ? 'ur' : 'en');

  useEffect(() => {
    setReceiptLang(language === 'ur' ? 'ur' : 'en');
  }, [language]);

  if (!sale) return null;

  const isUrduReceipt = receiptLang === 'ur';

  const handlePrint = () => {
    if (onPrint) {
      onPrint();
    } else {
      window.print();
    }
  };

  const paperSize = profile?.receiptSettings?.paperSize || '80mm';
  const footerNote = isUrduReceipt
    ? (profile?.receiptSettings?.footerMessageUrdu || 'آپ کی تشریف آوری کا شکریہ!')
    : language === 'roman_ur'
    ? (profile?.receiptSettings?.footerMessageRoman || 'Tashreef laane ka shukriya!')
    : (profile?.receiptSettings?.footerMessageEnglish || 'Thank you for your visit!');

  const displayStoreName = isUrduReceipt
    ? toUrduText(profile?.storeName || 'KIRYANA STORE')
    : (profile?.storeName || 'KIRYANA STORE');

  const displayCustomerName = (() => {
    const raw = String(sale.customerName || '').trim();
    if (!raw || /walk-?in/i.test(raw)) {
      return isUrduReceipt ? 'عام گاہک' : 'Walk-in Customer';
    }
    return isUrduReceipt ? toUrduText(raw) : raw;
  })();

  const paymentMethodLabel = isUrduReceipt
    ? {
        cash: 'نقد (کیش)',
        online: 'آن لائن / بینک',
        card: 'کارڈ',
        credit_khata: 'کھاتہ (ادھار)',
      }[sale.paymentMethod || 'cash'] || 'نقد (کیش)'
    : (sale.paymentMethod || 'CASH').toUpperCase();

  const paymentStatusLabel = isUrduReceipt
    ? {
        paid: 'ادا شدہ',
        partial: 'جزوی ادا',
        unpaid: 'ادھار',
      }[sale.paymentStatus || 'paid'] || sale.paymentStatus
    : String(sale.paymentStatus || '').toUpperCase();

  const currencyPrefix = isUrduReceipt ? 'روپے ' : 'Rs. ';

  return (
    <div className="w-full">
      {/* Print & Receipt Language Toggle Bar */}
      <div className="mb-4 flex items-center gap-2 no-print">
        <button
          type="button"
          onClick={handlePrint}
          className="flex-1 flex items-center justify-center gap-2 bg-kiryana-freshGreen text-white font-bold py-3 px-4 rounded-xl shadow-md hover:bg-kiryana-darkGreen active:scale-98 transition-all"
        >
          <Printer className="w-5 h-5" />
          <span>{isUrduReceipt ? `رسید پرنٹ کریں (${paperSize})` : `${t('print')} (${paperSize})`}</span>
        </button>

        <button
          type="button"
          onClick={() => setReceiptLang((prev) => (prev === 'ur' ? 'en' : 'ur'))}
          className="flex items-center gap-1.5 px-3 py-3 bg-white border border-gray-200 rounded-xl text-xs font-bold text-gray-800 shadow-sm hover:bg-gray-50 flex-shrink-0"
          title="Switch Receipt Language (اردو / English)"
        >
          <Languages className="w-4 h-4 text-kiryana-freshGreen" />
          <span>{isUrduReceipt ? 'ENG' : 'اردو'}</span>
        </button>
      </div>

      {/* Actual Thermal Receipt Paper Layout */}
      <div
        ref={printRef}
        id="thermal-receipt-print"
        dir={isUrduReceipt ? 'rtl' : 'ltr'}
        className={`bg-white text-black p-4 rounded-xl border border-gray-200 shadow-sm mx-auto text-xs leading-tight ${
          isUrduReceipt ? 'font-urdu' : 'font-mono'
        } ${paperSize === '58mm' ? 'max-w-[280px]' : 'max-w-[340px]'}`}
      >
        {/* Header */}
        <div className="text-center border-b border-dashed border-gray-400 pb-2 mb-2">
          <h2 className="text-base font-black uppercase tracking-wider">
            {displayStoreName}
          </h2>
          <p className="text-[11px] font-semibold text-gray-700">
            {profile?.ownerName
              ? isUrduReceipt
                ? `مالک: ${profile.ownerName}`
                : `Prop: ${profile.ownerName}`
              : isUrduReceipt
                ? 'نقد رسید (کیش میمو)'
                : 'Cash Memo'}
          </p>
          {profile?.shopPhone && (
            <p className="text-[10px] text-gray-600">
              {isUrduReceipt ? 'موبائل: ' : 'Mob: '}
              <span dir="ltr">{profile.shopPhone}</span>
            </p>
          )}
          {profile?.shopAddress && (
            <p className="text-[10px] text-gray-500 truncate">{profile.shopAddress}</p>
          )}
        </div>

        {/* Receipt Meta */}
        <div className="text-[10px] space-y-0.5 border-b border-dashed border-gray-400 pb-2 mb-2">
          <div className="flex justify-between">
            <span className="font-bold">{isUrduReceipt ? 'رسید نمبر:' : 'Memo #:'}</span>
            <span dir="ltr" className="font-mono">{sale.receiptNumber}</span>
          </div>
          <div className="flex justify-between">
            <span>{isUrduReceipt ? 'تاریخ:' : 'Date:'}</span>
            <span dir="ltr" className="font-mono">
              {new Date(sale.date || sale.createdAt).toLocaleDateString()}{' '}
              {new Date(sale.date || sale.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
          </div>
          <div className="flex justify-between">
            <span>{isUrduReceipt ? 'گاہک:' : 'Customer:'}</span>
            <span className="font-bold truncate max-w-[170px]">{displayCustomerName}</span>
          </div>
          {sale.customerPhone && (
            <div className="flex justify-between">
              <span>{isUrduReceipt ? 'فون:' : 'Phone:'}</span>
              <span dir="ltr" className="font-mono">{sale.customerPhone}</span>
            </div>
          )}
        </div>

        {/* Itemized Table */}
        <table className={`w-full text-[11px] mb-2 ${isUrduReceipt ? 'text-right' : 'text-left'}`}>
          <thead>
            <tr className="border-b border-gray-400 font-bold">
              <th className="py-1">{isUrduReceipt ? 'چیز / تفصیل' : 'Item'}</th>
              <th className="py-1 text-center">{isUrduReceipt ? 'مقدار' : 'Qty'}</th>
              <th className={`py-1 ${isUrduReceipt ? 'text-left' : 'text-right'}`}>{isUrduReceipt ? 'ریٹ' : 'Rate'}</th>
              <th className={`py-1 ${isUrduReceipt ? 'text-left' : 'text-right'}`}>{isUrduReceipt ? 'رقم' : 'Total'}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-dotted divide-gray-300">
            {sale.items.map((item, idx) => {
              const displayItemName = getLocalizedProductName(item, isUrduReceipt ? 'ur' : 'en');
              const displayVar = item.variationName
                ? getLocalizedVariationName(item.variationName, isUrduReceipt ? 'ur' : 'en')
                : '';
              const displayUnit = getLocalizedUnitName(item.unit, isUrduReceipt ? 'ur' : 'en');

              return (
                <tr key={idx} className="py-1">
                  <td className={`py-1 ${isUrduReceipt ? 'pl-1' : 'pr-1'}`}>
                    <div className="font-bold truncate max-w-[130px]">{displayItemName}</div>
                    {displayVar && (
                      <div className="text-[9px] text-gray-500">{displayVar}</div>
                    )}
                  </td>
                  <td className="py-1 text-center font-medium whitespace-nowrap">
                    {item.quantity} {displayUnit}
                  </td>
                  <td className={`py-1 font-mono ${isUrduReceipt ? 'text-left' : 'text-right'}`} dir="ltr">
                    {item.unitPrice}
                  </td>
                  <td className={`py-1 font-bold font-mono ${isUrduReceipt ? 'text-left' : 'text-right'}`} dir="ltr">
                    {item.lineTotal}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {/* Calculations / Totals */}
        <div className="border-t border-dashed border-gray-400 pt-2 space-y-1 text-xs">
          <div className="flex justify-between">
            <span>{isUrduReceipt ? 'میزان:' : 'Subtotal:'}</span>
            <span className="font-mono">{currencyPrefix}{sale.subtotal?.toFixed(2)}</span>
          </div>

          {sale.discount > 0 && (
            <div className="flex justify-between text-red-600 font-medium">
              <span>{isUrduReceipt ? 'رعایت / چھوٹ (-):' : 'Discount (-):'}</span>
              <span className="font-mono">{currencyPrefix}{sale.discount?.toFixed(2)}</span>
            </div>
          )}

          <div className="flex justify-between text-sm font-black border-t border-b border-gray-400 py-1 my-1">
            <span>{isUrduReceipt ? 'کل بل:' : 'GRAND TOTAL:'}</span>
            <span className="font-mono">{currencyPrefix}{sale.grandTotal?.toFixed(2)}</span>
          </div>

          <div className="flex justify-between font-medium">
            <span>{isUrduReceipt ? 'وصول شدہ رقم:' : 'Paid Amount:'}</span>
            <span className="font-mono">{currencyPrefix}{sale.paidAmount?.toFixed(2)}</span>
          </div>

          {sale.remainingBalance > 0 && (
            <div className="flex justify-between font-bold text-red-600">
              <span>{isUrduReceipt ? 'بقایا ادھار:' : 'Remaining (Udhaar):'}</span>
              <span className="font-mono">{currencyPrefix}{sale.remainingBalance?.toFixed(2)}</span>
            </div>
          )}

          <div className="flex justify-between text-[10px] text-gray-600 pt-1">
            <span>{isUrduReceipt ? 'ادائیگی کا طریقہ:' : 'Payment Mode:'}</span>
            <span className="font-bold">{paymentMethodLabel}</span>
          </div>
          <div className="flex justify-between text-[10px] text-gray-600">
            <span>{isUrduReceipt ? 'حالت:' : 'Status:'}</span>
            <span className={`font-bold ${sale.paymentStatus === 'paid' ? 'text-green-700' : 'text-red-600'}`}>
              {paymentStatusLabel}
            </span>
          </div>
        </div>

        {/* Footer Note */}
        <div className="text-center border-t border-dashed border-gray-400 mt-3 pt-2 text-[10px] text-gray-700">
          <p className="font-bold">{footerNote}</p>
          <p className="text-[8px] text-gray-400 mt-1">
            {isUrduReceipt ? 'اسمارٹ کھاتہ – کریانہ پی او ایس' : 'Smart Khata – Kiryana POS'}
          </p>
        </div>
      </div>
    </div>
  );
}
