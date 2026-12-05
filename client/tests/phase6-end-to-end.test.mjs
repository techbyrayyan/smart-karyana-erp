import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import mongoose from 'mongoose';

// Allow Next.js App Router files importing 'next/server' and extensionless relative modules under Node ESM
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') {
      return nextResolve('next/server.js', context);
    }
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[a-z0-9]+$/i.test(specifier)) {
      try {
        return nextResolve(`${specifier}.js`, context);
      } catch {
        try {
          return nextResolve(`${specifier}/index.js`, context);
        } catch {
          return nextResolve(specifier, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

// Initialize global.mongoose cache BEFORE importing route files (db.js captures this object reference)
if (!global.mongoose) {
  global.mongoose = { conn: null, promise: null };
}
process.env.MONGO_URI = process.env.MONGO_URI || 'mongodb://isolated-test-placeholder';

import Product, { computeStockStatus } from '../src/models/Product.js';
import Purchase from '../src/models/Purchase.js';
import Supplier from '../src/models/Supplier.js';
import Sale from '../src/models/Sale.js';
import Customer from '../src/models/Customer.js';
import StockMovement from '../src/models/StockMovement.js';
import Counter from '../src/models/Counter.js';
import Category from '../src/models/Category.js';
import Expense from '../src/models/Expense.js';
import RateListUpload from '../src/models/RateListUpload.js';
import AuditLog from '../src/models/AuditLog.js';
import ShopProfile from '../src/models/ShopProfile.js';
import User from '../src/models/User.js';
import ExtractionFeedback from '../src/models/ExtractionFeedback.js';

import { matchProductToCatalog } from '../src/lib/productMatcher.js';
import { calculateLinePrice, convertToMilliliters } from '../src/lib/pricingCalculator.js';
import { normalizeUnitName, resolveUnitConversion } from '../src/lib/unitConverter.js';
import {
  toUrduText,
  getLocalizedProductName,
  getLocalizedCategoryName,
  getLocalizedUnitName,
  getLocalizedVariationName,
} from '../src/lib/urduLocalization.js';
import { validateFileMagicBytes } from '../src/lib/imagePreprocess.js';
import {
  confirmPurchaseTransaction,
  PurchaseValidationError,
} from '../src/services/purchaseService.js';
import { createSaleTransaction, voidSaleTransaction } from '../src/services/saleService.js';
import { cancelPurchaseStock, revertSaleStock } from '../src/services/stockService.js';
import { auditDuplicateProducts, reconcileDuplicateProducts } from '../src/services/reconciliationService.js';
import {
  getCandidateModels,
  enrichParsedInvoiceItems,
  validateExtractedInvoiceMath,
} from '../src/services/aiOcrService.js';
import { authenticateOrBootstrap } from '../src/services/authService.js';
import { verifyAuth } from '../src/lib/authHelper.js';
import { signJwtToken, ServerConfigError } from '../src/lib/jwt.js';
import { planShopIsolationMigration } from '../src/services/shopMigrationService.js';
const { GET: getProductsRoute, POST: postProductsRoute } = await import('../src/app/api/products/route.js');
const { PUT: putProductByIdRoute } = await import('../src/app/api/products/[id]/route.js');
const { POST: postRateListConfirmRoute } = await import('../src/app/api/ratelist/confirm/route.js');
const { GET: getCategoriesRoute } = await import('../src/app/api/categories/route.js');
const { POST: postManualPurchaseRoute } = await import('../src/app/api/purchases/manual/route.js');
const { GET: getPurchaseByIdRoute } = await import('../src/app/api/purchases/[id]/route.js');

/**
 * Full isolated transactional Mongoose test harness (zero live DB writes).
 */
function createFullHarness() {
  const db = {
    products: [],
    purchases: [],
    suppliers: [],
    sales: [],
    customers: [],
    stockmovements: [],
    counters: [],
    categories: [],
    expenses: [],
    ratelistuploads: [],
    auditlogs: [],
    shopprofiles: [],
    users: [],
    extractionfeedbacks: [],
  };

  const clone = (v) => {
    if (v === null || v === undefined) return v;
    if (v instanceof mongoose.Types.ObjectId) return new mongoose.Types.ObjectId(v.toString());
    if (v instanceof Date) return new Date(v.getTime());
    if (Array.isArray(v)) return v.map(clone);
    if (typeof v === 'object') {
      const out = {};
      for (const [k, val] of Object.entries(v)) out[k] = clone(val);
      return out;
    }
    return v;
  };

  const cloneDb = (src) => {
    const out = {};
    for (const k of Object.keys(src)) out[k] = clone(src[k]);
    return out;
  };

  const store = (s) => (s && s._staged ? s._staged : db);

  function matches(doc, filter = {}) {
    for (const [key, cond] of Object.entries(filter)) {
      if (key === '$or') {
        if (!Array.isArray(cond) || !cond.some((sub) => matches(doc, sub))) return false;
        continue;
      }
      if (key === '$expr') continue;
      const val = doc[key];
      if (cond instanceof RegExp) {
        if (!cond.test(String(val ?? ''))) return false;
        continue;
      }
      if (cond && typeof cond === 'object' && !(cond instanceof mongoose.Types.ObjectId) && !(cond instanceof Date)) {
        if ('$regex' in cond) {
          const rx = cond.$regex instanceof RegExp ? cond.$regex : new RegExp(cond.$regex, cond.$options || '');
          if (!rx.test(String(val ?? ''))) return false;
        }
        if ('$ne' in cond && val === cond.$ne) return false;
        if ('$gt' in cond && !(Number(val) > Number(cond.$gt))) return false;
        if ('$lte' in cond && !(Number(val) <= Number(cond.$lte))) return false;
        if ('$in' in cond && !cond.$in.map(String).includes(String(val))) return false;
        if ('$nin' in cond && cond.$nin.map(String).includes(String(val))) return false;
        if ('$gte' in cond) {
          const l = val instanceof Date ? val.getTime() : Number(val);
          const r = cond.$gte instanceof Date ? cond.$gte.getTime() : Number(cond.$gte);
          if (!(l >= r)) return false;
        }
        if ('$exists' in cond && (val !== undefined) !== cond.$exists) return false;
        if ('$type' in cond && cond.$type === 'number' && typeof val !== 'number') return false;
        continue;
      }
      if (cond === null) {
        if (val !== null && val !== undefined) return false;
      } else if (String(val) !== String(cond)) {
        return false;
      }
    }
    return true;
  }

  function makeQuery(fn) {
    const opts = { session: null, lean: false, sort: null, select: null, limit: null };
    const q = {
      session(s) { opts.session = s; return q; },
      lean() { opts.lean = true; return q; },
      sort(s) { opts.sort = s; return q; },
      select(s) { opts.select = s; return q; },
      limit(n) { opts.limit = n; return q; },
      populate() { return q; },
      then(res, rej) { return Promise.resolve().then(() => fn(opts)).then(res, rej); },
    };
    return q;
  }

  function wrapDoc(Model, raw, col, session) {
    const doc = new Model(clone(raw));
    doc.isNew = false;
    doc.save = async function (saveOpts = {}) {
      const s = saveOpts?.session || session || null;
      const targetDb = store(s);
      if (Model === Product) {
        const p = this.sellingPrice || this.pricePerUnit || 0;
        if (!this.sellingPrice && p > 0) this.sellingPrice = p;
        if (!this.pricePerUnit && p > 0) this.pricePerUnit = p;
        this.stockStatus = computeStockStatus(this);
      }
      await this.validate();
      const obj = this.toObject({ depopulate: true });
      obj.updatedAt = new Date();
      const idx = targetDb[col].findIndex((x) => String(x._id) === String(obj._id));
      if (idx >= 0) targetDb[col][idx] = clone(obj);
      else targetDb[col].push(clone(obj));
      return this;
    };
    return doc;
  }

  function bindCollection(Model, col) {
    Model.findById = (id) =>
      makeQuery(({ session, lean }) => {
        const found = store(session)[col].find((d) => String(d._id) === String(id));
        if (!found) return null;
        return lean ? clone(found) : wrapDoc(Model, found, col, session);
      });

    Model.findOne = (filter = {}) =>
      makeQuery(({ session, lean, sort }) => {
        let list = store(session)[col].filter((d) => matches(d, filter));
        if (sort?.productId === -1) list = [...list].sort((a, b) => (b.productId || 0) - (a.productId || 0));
        if (sort?.receiptNumber === -1) list = [...list].sort((a, b) => String(b.receiptNumber).localeCompare(String(a.receiptNumber)));
        const found = list[0];
        if (!found) return null;
        return lean ? clone(found) : wrapDoc(Model, found, col, session);
      });

    Model.find = (filter = {}) =>
      makeQuery(({ session, lean, sort, limit }) => {
        let list = store(session)[col].filter((d) => matches(d, filter));
        if (sort?.productId === 1) list = [...list].sort((a, b) => (a.productId || 0) - (b.productId || 0));
        if (limit) list = list.slice(0, limit);
        return list.map((d) => (lean ? clone(d) : wrapDoc(Model, d, col, session)));
      });

    Model.countDocuments = (filter = {}) =>
      makeQuery(({ session }) => store(session)[col].filter((d) => matches(d, filter)).length);

    Model.distinct = (field, filter = {}) =>
      makeQuery(({ session }) => {
        const vals = store(session)[col].filter((d) => matches(d, filter)).map((d) => d[field]).filter(Boolean);
        return [...new Set(vals)];
      });

    Model.create = async (docs, opts = {}) => {
      const arr = Array.isArray(docs) ? docs : [docs];
      const targetDb = store(opts?.session);
      const out = [];
      for (const input of arr) {
        const inst = new Model({ _id: input._id || new mongoose.Types.ObjectId(), ...input });
        if (Model === Product) {
          const p = inst.sellingPrice || inst.pricePerUnit || 0;
          if (!inst.sellingPrice && p > 0) inst.sellingPrice = p;
          if (!inst.pricePerUnit && p > 0) inst.pricePerUnit = p;
          inst.stockStatus = computeStockStatus(inst);
        }
        await inst.validate();
        const obj = inst.toObject({ depopulate: true });
        obj.createdAt = obj.createdAt || new Date();
        obj.updatedAt = new Date();
        if (col === 'purchases' && obj.idempotencyKey && targetDb.purchases.some((x) => x.idempotencyKey === obj.idempotencyKey)) {
          const err = new Error('E11000 duplicate idempotencyKey');
          err.code = 11000;
          throw err;
        }
        targetDb[col].push(clone(obj));
        out.push(wrapDoc(Model, obj, col, opts?.session));
      }
      return Array.isArray(docs) ? out : out[0];
    };

    Model.insertMany = async (docs, opts = {}) => Model.create(docs, opts);

    Model.bulkWrite = async (ops = [], opts = {}) => {
      const targetDb = store(opts?.session);
      let modified = 0;
      for (const op of ops) {
        if (op?.updateOne) {
          const { filter = {}, update = {} } = op.updateOne;
          const d = targetDb[col].find((item) => matches(item, filter));
          if (d) {
            if (update.$set) {
              for (const [k, v] of Object.entries(update.$set)) d[k] = clone(v);
            }
            if (update.$inc) {
              for (const [k, v] of Object.entries(update.$inc)) d[k] = (Number(d[k]) || 0) + Number(v);
            }
            if (update.$push) {
              for (const [k, v] of Object.entries(update.$push)) {
                if (!Array.isArray(d[k])) d[k] = [];
                d[k].push(clone(v));
              }
            }
            d.updatedAt = new Date();
            modified++;
          }
        }
      }
      return { modifiedCount: modified };
    };

    Model.updateMany = async (filter, update, opts = {}) => {
      const targetDb = store(opts?.session);
      let modified = 0;
      for (const d of targetDb[col]) {
        if (matches(d, filter)) {
          if (update.$set) {
            for (const [k, v] of Object.entries(update.$set)) {
              if (!k.includes('$[')) d[k] = clone(v);
              else if (k === 'items.$[elem].product' && Array.isArray(d.items)) {
                const targetPid = opts.arrayFilters?.[0]?.['elem.product'];
                d.items.forEach((it) => { if (String(it.product) === String(targetPid)) it.product = clone(v); });
              } else if (k === 'items.$[elem].productId' && Array.isArray(d.items)) {
                const targetPid = opts.arrayFilters?.[0]?.['elem.product'];
                d.items.forEach((it) => { if (String(it.product) === String(targetPid)) it.productId = clone(v); });
              }
            }
          }
          modified++;
        }
      }
      return { modifiedCount: modified };
    };
  }

  bindCollection(Product, 'products');
  bindCollection(Purchase, 'purchases');
  bindCollection(Supplier, 'suppliers');
  bindCollection(Sale, 'sales');
  bindCollection(Customer, 'customers');
  bindCollection(StockMovement, 'stockmovements');
  bindCollection(Category, 'categories');
  bindCollection(Expense, 'expenses');
  bindCollection(RateListUpload, 'ratelistuploads');
  bindCollection(AuditLog, 'auditlogs');
  bindCollection(ShopProfile, 'shopprofiles');
  bindCollection(User, 'users');
  bindCollection(ExtractionFeedback, 'extractionfeedbacks');

  // Aggregation mock for duplicate audit reference counts
  const aggCount = (col, fieldPath, unwind) => ({
    then(res) {
      const counts = new Map();
      for (const doc of db[col]) {
        const list = unwind ? doc.items || [] : [doc];
        for (const entry of list) {
          const val = unwind ? entry.product : entry[fieldPath];
          if (val) counts.set(String(val), (counts.get(String(val)) || 0) + 1);
        }
      }
      res([...counts.entries()].map(([_id, count]) => ({ _id: new mongoose.Types.ObjectId(_id), count })));
    },
  });
  Purchase.aggregate = () => aggCount('purchases', 'items.product', true);
  Sale.aggregate = () => aggCount('sales', 'items.product', true);
  StockMovement.aggregate = () => aggCount('stockmovements', 'product', false);

  Category.findOneAndUpdate = async (filter, update, opts = {}) => {
    const targetDb = store(opts?.session);
    let idx = targetDb.categories.findIndex((c) => matches(c, filter));
    if (idx < 0 && opts?.upsert) {
      targetDb.categories.push({
        _id: new mongoose.Types.ObjectId(),
        name: update?.$setOnInsert?.name || 'General Kiryana',
        shopId: update?.$setOnInsert?.shopId || null,
      });
      idx = targetDb.categories.length - 1;
    }
    return idx >= 0 ? clone(targetDb.categories[idx]) : null;
  };

  Supplier.findOneAndUpdate = async (filter, update, opts = {}) => {
    const targetDb = store(opts?.session);
    let idx = targetDb.suppliers.findIndex((s) => matches(s, filter));
    if (idx < 0) {
      if (!opts?.upsert) return null;
      targetDb.suppliers.push({
        _id: new mongoose.Types.ObjectId(),
        shopId: update?.$setOnInsert?.shopId || null,
        name: update?.$setOnInsert?.name || 'General Supplier',
        totalPurchases: 0,
        totalAmount: 0,
        balance: 0,
      });
      idx = targetDb.suppliers.length - 1;
    }
    const target = targetDb.suppliers[idx];
    if (update.$inc) {
      for (const [k, v] of Object.entries(update.$inc)) target[k] = (Number(target[k]) || 0) + Number(v);
    }
    return clone(target);
  };

  Counter.findById = (id) => makeQuery(({ session }) => clone(store(session).counters.find((c) => c._id === id) || null));
  Counter.findOneAndUpdate = async (filter, update, opts = {}) => {
    const targetDb = store(opts?.session);
    let doc = targetDb.counters.find((c) => matches(c, filter));
    if (!doc && opts?.upsert) {
      doc = { _id: filter._id, seq: update?.$setOnInsert?.seq ?? 0 };
      targetDb.counters.push(doc);
    }
    return clone(doc);
  };
  Counter.findByIdAndUpdate = async (id, update, opts = {}) => {
    const targetDb = store(opts?.session);
    let doc = targetDb.counters.find((c) => c._id === id);
    if (!doc && opts?.upsert) {
      doc = { _id: id, seq: 0 };
      targetDb.counters.push(doc);
    }
    if (update?.$inc?.seq) doc.seq = (Number(doc.seq) || 0) + Number(update.$inc.seq);
    return clone(doc);
  };

  // Wire mongoose.connection directly for API route handlers that import mongoose default connection
  mongoose.connection._readyState = 1;
  Object.defineProperty(mongoose.connection, 'readyState', { value: 1, writable: true, configurable: true });
  mongoose.connection.getClient = () => ({ topology: { description: { type: 'ReplicaSetWithPrimary' } } });
  mongoose.connection.startSession = async () => {
    const session = {
      _staged: null,
      async withTransaction(fn) {
        session._staged = cloneDb(db);
        try {
          await fn();
          for (const k of Object.keys(db)) db[k] = session._staged[k];
        } catch (err) {
          session._staged = null;
          throw err;
        } finally {
          session._staged = null;
        }
      },
      async endSession() { session._staged = null; },
    };
    return session;
  };
  // Mutate cached global.mongoose in-place so db.js cached reference immediately sees conn
  if (!global.mongoose) {
    global.mongoose = { conn: mongoose, promise: Promise.resolve(mongoose) };
  } else {
    global.mongoose.conn = mongoose;
    global.mongoose.promise = Promise.resolve(mongoose);
  }

  return {
    db,
    connection: mongoose.connection,
    reset() {
      for (const k of Object.keys(db)) db[k] = [];
    },
  };
}

const harness = createFullHarness();

test.beforeEach(() => {
  harness.reset();
  process.env.JWT_SECRET = 'test_super_secure_jwt_secret_key_for_phase6_12345';
  process.env.BOOTSTRAP_ADMIN_SECRET = 'test_bootstrap_secret_98765';
});

test('FINAL ACCEPTANCE TEST: Sabun 10pc -> purchase 20pc (30pc same _id/productId) -> sell 30pc (Out of Stock, hidden in POS, preserved in DB) -> restock 5pc (In Stock same _id/productId)', async () => {
  const shopId = new mongoose.Types.ObjectId();
  const authOwner = { _id: new mongoose.Types.ObjectId(), username: 'shop1_owner', role: 'owner', shopId };

  harness.db.shopprofiles.push({ _id: shopId, storeName: 'Test Kiryana', ownerName: 'shop1_owner', allowNegativeStock: false });
  harness.db.users.push({ _id: authOwner._id, username: authOwner.username, role: 'owner', isActive: true, tokenVersion: 0, shopId });

  const sabunId = new mongoose.Types.ObjectId();
  harness.db.products.push({
    _id: sabunId,
    productId: 77,
    shopId,
    name: 'Sabun',
    nameUrdu: 'صابن',
    category: 'Soaps & Detergents',
    purchasePrice: 80,
    sellingPrice: 100,
    pricePerUnit: 100,
    currentStock: 10,
    stockStatus: 'in_stock',
    unit: 'Piece',
    unitType: 'piece',
    minStockAlert: 3,
    variations: [{ name: '1 Piece', unit: 'Piece', multiplier: 1, price: 100, isActive: true }],
    isArchived: false,
    isMerged: false,
  });

  // 1. Purchase another 20 Piece of Sabun
  const pur1 = await confirmPurchaseTransaction({
    payload: {
      idempotencyKey: 'accept-sabun-pur-1',
      supplierName: 'Soap Distributors',
      items: [{ productName: 'Sabun', quantity: 20, unit: 'Piece', unitPrice: 82 }],
    },
    authUser: authOwner,
    source: 'ai_scan',
    connection: harness.connection,
  });

  assert.equal(pur1.status, 201);
  assert.equal(harness.db.products.length, 1, 'Product collection must still contain only the single Sabun record');
  assert.equal(String(harness.db.products[0]._id), String(sabunId));
  assert.equal(harness.db.products[0].productId, 77);
  assert.equal(harness.db.products[0].currentStock, 30);
  assert.equal(harness.db.products[0].stockStatus, 'in_stock');
  assert.equal(harness.db.purchases.length, 1);
  assert.equal(String(harness.db.purchases[0].items[0].product), String(sabunId));

  // 2. Sell all 30 Piece
  const saleRes = await createSaleTransaction({
    payload: {
      isWalkIn: true,
      items: [{ product: sabunId, productName: 'Sabun', quantity: 30, unit: 'Piece', multiplier: 1, unitPrice: 100 }],
    },
    authUser: authOwner,
    connection: harness.connection,
  });

  assert.ok(saleRes.sale._id);
  assert.equal(harness.db.products.length, 1, 'Out of Stock product must NOT be deleted');
  assert.equal(harness.db.products[0].currentStock, 0);
  assert.equal(harness.db.products[0].stockStatus, 'out_of_stock');

  // Verify hidden from default POS product GET, visible with stockStatus=out_of_stock / includeOutOfStock=true
  const token = signJwtToken({ userId: authOwner._id, tokenVersion: 0 });
  const defaultRes = await (await getProductsRoute(new Request('http://localhost/api/products', { headers: { authorization: `Bearer ${token}` } }))).json();
  assert.equal(defaultRes.products.length, 0, 'Out of Stock Sabun must be hidden from default POS/active listing');

  const outRes = await (await getProductsRoute(new Request('http://localhost/api/products?stockStatus=out_of_stock', { headers: { authorization: `Bearer ${token}` } }))).json();
  assert.equal(outRes.products.length, 1, 'Admin Out-of-Stock filter must display Sabun');
  assert.equal(String(outRes.products[0]._id), String(sabunId));

  // 3. Re-purchase 5 Piece of Sabun
  const pur2 = await confirmPurchaseTransaction({
    payload: {
      idempotencyKey: 'accept-sabun-pur-2',
      supplierName: 'Soap Distributors',
      items: [{ productName: 'Sabun', quantity: 5, unit: 'Piece', unitPrice: 85 }],
    },
    authUser: authOwner,
    source: 'ai_scan',
    connection: harness.connection,
  });

  assert.equal(pur2.status, 201);
  assert.equal(harness.db.products.length, 1);
  assert.equal(String(harness.db.products[0]._id), String(sabunId));
  assert.equal(harness.db.products[0].productId, 77);
  assert.equal(harness.db.products[0].currentStock, 5);
  assert.equal(harness.db.products[0].stockStatus, 'in_stock');
  assert.equal(String(pur2.purchase.items[0].product), String(sabunId));
});

test('Product matching rules (1-10): bilingual Sabun/Soap & Cheeni/Sugar, variant/brand/size separation, batch aggregation, ambiguity, and reconciliation', async () => {
  const shopId = new mongoose.Types.ObjectId();
  const authOwner = { _id: new mongoose.Types.ObjectId(), username: 'owner1', role: 'owner', shopId };

  const soapId = new mongoose.Types.ObjectId();
  const cheeniId = new mongoose.Types.ObjectId();
  const lux100Id = new mongoose.Types.ObjectId();
  const lux125Id = new mongoose.Types.ObjectId();
  const dettol100Id = new mongoose.Types.ObjectId();

  const catalog = [
    { _id: soapId, productId: 1, shopId, name: 'Soap', unit: 'Piece', currentStock: 10, isArchived: false, isMerged: false },
    { _id: cheeniId, productId: 2, shopId, name: 'Cheeni', unit: 'KG', currentStock: 50, isArchived: false, isMerged: false },
    { _id: lux100Id, productId: 3, shopId, name: 'Lux Sabun 100g', brand: 'lux', packSize: '100g', unit: 'Piece', currentStock: 15, isArchived: false, isMerged: false },
    { _id: lux125Id, productId: 4, shopId, name: 'Lux Sabun 125g', brand: 'lux', packSize: '125g', unit: 'Piece', currentStock: 8, isArchived: false, isMerged: false },
    { _id: dettol100Id, productId: 5, shopId, name: 'Dettol Sabun 100g', brand: 'dettol', packSize: '100g', unit: 'Piece', currentStock: 12, isArchived: false, isMerged: false },
  ];

  // 2 & 3: Soap <-> Sabun, Cheeni <-> Sugar
  assert.equal(String(matchProductToCatalog({ productName: 'Sabun' }, catalog).product?._id), String(soapId));
  assert.equal(String(matchProductToCatalog({ productName: 'Sugar' }, catalog).product?._id), String(cheeniId));

  // 4 & 5: Different pack size & different brand stay separate
  const match125 = matchProductToCatalog({ productName: 'Lux Sabun 125g' }, catalog);
  assert.equal(match125.status, 'matched');
  assert.equal(String(match125.product._id), String(lux125Id));

  const newBrand = matchProductToCatalog({ productName: 'Lifebuoy Sabun 100g' }, catalog);
  assert.equal(newBrand.status, 'new', 'Different brand must NOT merge with Lux or Dettol');

  const newSize = matchProductToCatalog({ productName: 'Lux Sabun 175g' }, catalog);
  assert.equal(newSize.status, 'new', 'Different pack size 175g must NOT merge with 100g or 125g');

  // 10: Ambiguous candidates across distinct sizes require manual selection (never mix 100g into 125g)
  const ambig = matchProductToCatalog({ productName: 'Lux Sabun' }, catalog);
  assert.equal(ambig.status, 'ambiguous');
  assert.equal(ambig.candidates.length, 2);

  // If duplicate same-SKU rows ever exist (e.g. two Sabun rows), auto-select lowest productId instead of erroring
  const autoMergeDup = matchProductToCatalog({ productName: 'Sabun' }, [
    { _id: new mongoose.Types.ObjectId(), productId: 9, name: 'Sabun', unit: 'Piece', isArchived: false, isMerged: false },
    { _id: new mongoose.Types.ObjectId(), productId: 1, name: 'Sabun', unit: 'Piece', isArchived: false, isMerged: false },
    ...catalog.slice(1),
  ]);
  assert.equal(autoMergeDup.status, 'matched');
  assert.equal(autoMergeDup.product.productId, 1, 'Deterministic canonical lowest productId auto-selected');

  // 7: Two identical lines in same invoice aggregate onto single product
  harness.db.products.push(...catalog);
  await confirmPurchaseTransaction({
    payload: {
      idempotencyKey: 'idem-two-lines',
      supplierName: 'Bulk Trader',
      items: [
        { productName: 'Cheeni', quantity: 5, unit: 'KG', unitPrice: 140 },
        { productName: 'Sugar', quantity: 5, unit: 'KG', unitPrice: 140 },
      ],
    },
    authUser: authOwner,
    source: 'ai_scan',
    connection: harness.connection,
  });
  const cheeniDoc = harness.db.products.find((p) => String(p._id) === String(cheeniId));
  assert.equal(cheeniDoc.currentStock, 60, '50 + 5 + 5 = 60 KG on same Cheeni SKU');
  assert.equal(harness.db.products.length, 5);

  // Duplicate Audit & Safe Reconciliation (dry-run vs apply)
  const dupId = new mongoose.Types.ObjectId();
  harness.db.products.push({
    _id: dupId,
    productId: 99,
    shopId,
    name: 'Cheeni',
    unit: 'KG',
    currentStock: 10,
    isArchived: false,
    isMerged: false,
  });
  const auditReport = await auditDuplicateProducts({ shopId });
  assert.equal(auditReport.exactDuplicateGroupCount, 1);

  const dryPreview = await reconcileDuplicateProducts({
    canonicalProductId: cheeniId,
    duplicateProductIds: [dupId],
    dryRun: true,
    authUser: authOwner,
    connection: harness.connection,
  });
  assert.equal(dryPreview.applied, false);
  assert.equal(dryPreview.stockAfter, 70);

  const applied = await reconcileDuplicateProducts({
    canonicalProductId: cheeniId,
    duplicateProductIds: [dupId],
    dryRun: false,
    authUser: authOwner,
    connection: harness.connection,
  });
  assert.equal(applied.applied, true);
  assert.equal(harness.db.products.find((p) => String(p._id) === String(cheeniId)).currentStock, 70);
  const oldDup = harness.db.products.find((p) => String(p._id) === String(dupId));
  assert.equal(oldDup.isMerged, true);
  assert.equal(oldDup.isArchived, true);
  assert.equal(String(oldDup.mergedInto), String(cheeniId));
});

test('Inventory lifecycle: negative stock enforcement, sale void, purchase cancellation, and manual adjustment status sync', async () => {
  const shopId = new mongoose.Types.ObjectId();
  const authOwner = { _id: new mongoose.Types.ObjectId(), username: 'owner2', role: 'owner', shopId };
  harness.db.shopprofiles.push({ _id: shopId, storeName: 'Shop 2', ownerName: 'owner2', allowNegativeStock: false });

  const prodId = new mongoose.Types.ObjectId();
  harness.db.products.push({
    _id: prodId,
    productId: 10,
    shopId,
    name: 'Cooking Oil',
    purchasePrice: 450,
    sellingPrice: 520,
    currentStock: 2,
    stockStatus: 'low_stock',
    unit: 'Liter',
    unitType: 'weight',
    minStockAlert: 5,
    isArchived: false,
    isMerged: false,
  });

  // Selling 5 Liters when only 2 available must throw (no silent negative stock!)
  await assert.rejects(
    () =>
      createSaleTransaction({
        payload: {
          isWalkIn: true,
          items: [{ product: prodId, productName: 'Cooking Oil', quantity: 5, unit: 'Liter', multiplier: 1, unitPrice: 520 }],
        },
        authUser: authOwner,
        connection: harness.connection,
      }),
    (err) => err instanceof PurchaseValidationError && err.details?.reason === 'INSUFFICIENT_STOCK'
  );
  assert.equal(harness.db.products[0].currentStock, 2);

  // Selling 2 Liters drops to 0 -> out_of_stock; voiding restores to 2 -> low_stock
  const sale = await createSaleTransaction({
    payload: {
      isWalkIn: true,
      items: [{ product: prodId, productName: 'Cooking Oil', quantity: 2, unit: 'Liter', multiplier: 1, unitPrice: 520 }],
    },
    authUser: authOwner,
    connection: harness.connection,
  });
  assert.equal(harness.db.products[0].stockStatus, 'out_of_stock');

  await voidSaleTransaction({ saleId: sale.sale._id, authUser: authOwner, connection: harness.connection });
  assert.equal(harness.db.products[0].currentStock, 2);
  assert.equal(harness.db.products[0].stockStatus, 'low_stock');

  // Purchase + purchase cancellation
  const pur = await confirmPurchaseTransaction({
    payload: {
      idempotencyKey: 'idem-cancel-oil',
      supplierName: 'Oil Co',
      items: [{ matchedProductId: prodId, productName: 'Cooking Oil', quantity: 10, unit: 'Liter', unitPrice: 460 }],
    },
    authUser: authOwner,
    source: 'manual',
    connection: harness.connection,
  });
  assert.equal(harness.db.products[0].currentStock, 12);
  assert.equal(harness.db.products[0].stockStatus, 'in_stock');

  await cancelPurchaseStock(pur.purchase, { authUser: authOwner });
  assert.equal(harness.db.products[0].currentStock, 2);
  assert.equal(harness.db.products[0].stockStatus, 'low_stock');

  // revertSaleStock sanity check
  await revertSaleStock([{ product: prodId, quantity: 4, multiplier: 1 }], 'test-adj', 'Adjustment', { authUser: authOwner });
  assert.equal(harness.db.products[0].currentStock, 6);
  assert.equal(harness.db.products[0].stockStatus, 'in_stock');
});

test('Unit & POS pricing: ML/Liter separated from Weight, 500g POS calculation, and Manual Piece/Packet purchase', async () => {
  // Volume pricing (NEVER converted via grams!)
  const vol500 = calculateLinePrice({ pricePerUnit: 500, quantity: 500, unit: 'ML', baseUnit: 'Liter' });
  assert.equal(vol500.dimension, 'volume');
  assert.equal(vol500.ml, 500);
  assert.equal(vol500.grams, null);
  assert.equal(vol500.lineTotal, 250);
  assert.equal(convertToMilliliters(1, 'Liter'), 1000);
  assert.equal(convertToMilliliters(500, 'ML'), 500);

  // Weight pricing
  const wt500 = calculateLinePrice({ pricePerUnit: 300, quantity: 500, unit: 'Gram', baseUnit: 'KG' });
  assert.equal(wt500.dimension, 'mass');
  assert.equal(wt500.grams, 500);
  assert.equal(wt500.lineTotal, 150);

  assert.equal(resolveUnitConversion({ quantity: 1, invoiceUnit: 'Dozen', targetBaseUnit: 'Piece' }).baseQuantity, 12);
  assert.equal(resolveUnitConversion({ quantity: 2, invoiceUnit: 'Pao', targetBaseUnit: 'KG' }).baseQuantity, 0.5);
  assert.equal(resolveUnitConversion({ quantity: 1, invoiceUnit: 'Half KG', targetBaseUnit: 'KG' }).baseQuantity, 0.5);
  assert.equal(resolveUnitConversion({ quantity: 1, invoiceUnit: 'Maund', targetBaseUnit: 'KG' }).baseQuantity, 40);

  // Manual purchase for brand-new Piece & Packet products (verifying baseUnit is NOT forced to KG)
  const shopId = new mongoose.Types.ObjectId();
  const authOwner = { _id: new mongoose.Types.ObjectId(), username: 'owner3', role: 'owner', shopId };
  const manualRes = await confirmPurchaseTransaction({
    payload: {
      idempotencyKey: 'idem-manual-piece-pkt',
      supplierName: 'FMCG Co',
      items: [
        { productName: 'Lifebuoy Soap 100g', quantity: 12, unit: 'Piece', unitPrice: 90, baseUnit: null },
        { productName: 'Shan Biryani Masala', quantity: 10, unit: 'Packet', unitPrice: 110, baseUnit: null },
      ],
    },
    authUser: authOwner,
    source: 'manual',
    connection: harness.connection,
  });
  assert.equal(manualRes.status, 201);
  const p1 = harness.db.products.find((p) => p.name === 'Lifebuoy Soap 100g');
  const p2 = harness.db.products.find((p) => p.name === 'Shan Biryani Masala');
  assert.equal(p1.unit, 'Piece');
  assert.equal(p1.unitType, 'piece');
  assert.equal(p2.unit, 'Packet');
  assert.equal(p2.unitType, 'piece');
});

test('AI invoice intelligence (synthetic fixtures): model config, multilingual items, missing fields, 50+ items, math discrepancy, magic bytes, and feedback logging', async () => {
  // Configured AI model respected without override
  const prevModel = process.env.AI_OCR_MODEL;
  process.env.AI_OCR_MODEL = 'gemini-2.5-flash';
  assert.equal(getCandidateModels()[0], 'gemini-2.5-flash');
  process.env.AI_OCR_MODEL = 'gemini-3.8-flash';
  assert.equal(getCandidateModels()[0], 'gemini-3.8-flash');
  if (prevModel === undefined) delete process.env.AI_OCR_MODEL;
  else process.env.AI_OCR_MODEL = prevModel;

  // Magic-byte validation rejects spoofed non-image/non-PDF
  assert.equal(validateFileMagicBytes(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), 'image/jpeg').valid, true);
  assert.equal(validateFileMagicBytes(Buffer.from('%PDF-1.7\n...'), 'application/pdf').valid, true);
  assert.equal(validateFileMagicBytes(Buffer.from('<html>evil</html>'), 'image/jpeg').valid, false);

  // Synthetic multilingual + missing qty/price + 55-item invoice test
  const catalog = [
    { _id: new mongoose.Types.ObjectId(), productId: 1, name: 'Sugar', nameUrdu: 'چینی', unit: 'KG', sellingPrice: 150, isArchived: false, isMerged: false },
    { _id: new mongoose.Types.ObjectId(), productId: 2, name: 'Sabun', nameUrdu: 'صابن', unit: 'Piece', sellingPrice: 100, isArchived: false, isMerged: false },
  ];

  const syntheticItems = [
    { originalText: 'چینی 500 گرام', normalizedName: 'Cheeni', productNameUrdu: 'چینی', quantity: 500, unit: 'Gram', unitPrice: 0.14, lineTotal: 70 },
    { originalText: 'Sabun 2 pcs', normalizedName: 'Sabun', quantity: 2, unit: 'Piece', unitPrice: null, lineTotal: null },
    { originalText: 'Atta', normalizedName: 'Aata', quantity: null, unit: 'KG', unitPrice: 120, lineTotal: 120 },
  ];
  for (let i = 0; i < 52; i++) {
    syntheticItems.push({
      originalText: `Printed Item ${i + 1}`,
      normalizedName: `Printed Item ${i + 1}`,
      quantity: 1,
      unit: 'Piece',
      unitPrice: 50,
      lineTotal: 50,
    });
  }

  const enriched = enrichParsedInvoiceItems(syntheticItems, catalog, { mode: 'purchase' });
  assert.equal(enriched.length, 55, '50+ line invoice must not be truncated');
  assert.equal(String(enriched[0].matchedProductId), String(catalog[0]._id), 'Cheeni matched to Sugar');
  assert.equal(enriched[1].isPriceUnresolved, true, 'Missing price must remain unresolved');
  assert.equal(enriched[1].unitPrice, null, 'Must never substitute sellingPrice 100 as purchase cost');
  assert.equal(enriched[2].isQuantityMissing, true, 'Missing quantity flagged for review');

  const mathCheck = validateExtractedInvoiceMath({ subtotal: 3000, grandTotal: 5000, discount: 0, tax: 0 }, enriched);
  assert.equal(mathCheck.hasDiscrepancy, true, 'Discrepancy between extracted 5000 and calculated total must be flagged');
  assert.equal(mathCheck.extractedGrandTotal, 5000, 'Extracted value preserved, never overwritten');

  // ExtractionFeedback logged on confirm
  const shopId = new mongoose.Types.ObjectId();
  const authOwner = { _id: new mongoose.Types.ObjectId(), username: 'owner_fb', role: 'owner', shopId };
  await confirmPurchaseTransaction({
    payload: {
      idempotencyKey: 'idem-fb-001',
      supplierName: 'Urdu Mandi',
      items: [{ productName: 'Sabun', quantity: 5, unit: 'Piece', unitPrice: 80 }],
      aiExtractionSnapshot: {
        supplierName: 'Urdu Mandi',
        language: 'mixed',
        documentType: 'handwritten_parchi',
        modelUsed: 'gemini-2.5-flash',
        items: [{ originalText: 'صابن 5', productName: 'Sabun', quantity: 5, unit: 'Piece', unitPrice: 75 }],
      },
    },
    authUser: authOwner,
    source: 'ai_scan',
    connection: harness.connection,
  });
  assert.equal(harness.db.extractionfeedbacks.length, 1);
  assert.equal(harness.db.extractionfeedbacks[0].modelVersion, 'gemini-2.5-flash');
});

test('Security: missing JWT_SECRET, invalid/revoked user, unauth routes, cross-shop isolation, bootstrap guard, and safe migration dry-run', async () => {
  // 1. Missing JWT_SECRET fails securely
  const savedSecret = process.env.JWT_SECRET;
  delete process.env.JWT_SECRET;
  assert.throws(() => signJwtToken({ userId: '123' }), ServerConfigError);
  const missingSecretAuth = await verifyAuth(
    new Request('http://localhost/api/products', { headers: { authorization: 'Bearer abc.def.ghi' } })
  );
  assert.equal(missingSecretAuth.status, 500);
  process.env.JWT_SECRET = savedSecret;

  // 2. First-owner bootstrap protection
  const deniedBootstrap = await authenticateOrBootstrap({
    username: 'attacker',
    password: 'password123',
    bootstrapSecret: 'wrong_secret',
  });
  assert.equal(deniedBootstrap.status, 403);
  assert.equal(harness.db.users.length, 0);

  const validBootstrap = await authenticateOrBootstrap({
    username: 'real_owner',
    password: 'StrongPassword!1',
    bootstrapSecret: process.env.BOOTSTRAP_ADMIN_SECRET,
  });
  assert.equal(validBootstrap.status, 201);
  assert.equal(harness.db.users.length, 1);

  // 3. Invalid JWT & revoked user
  const badJwtRes = await verifyAuth(
    new Request('http://localhost/api/categories', { headers: { authorization: 'Bearer invalid.jwt.token' } })
  );
  assert.equal(badJwtRes.status, 401);

  const shopA = harness.db.shopprofiles[0]._id;
  const userA = harness.db.users[0];
  const tokenA = signJwtToken({ userId: userA._id, tokenVersion: 0 });

  // Revoke userA
  userA.isActive = false;
  const revokedRes = await verifyAuth(
    new Request('http://localhost/api/categories', { headers: { authorization: `Bearer ${tokenA}` } })
  );
  assert.equal(revokedRes.status, 403);
  userA.isActive = true;

  // 4. Unauthenticated categories & purchases access rejected
  assert.equal((await getCategoriesRoute(new Request('http://localhost/api/categories'))).status, 401);
  assert.equal(
    (await postManualPurchaseRoute(new Request('http://localhost/api/purchases/manual', { method: 'POST', body: '{}' }))).status,
    401
  );

  // 5. Cross-shop isolation: Shop B purchase cannot be read by Shop A user
  const shopB = new mongoose.Types.ObjectId();
  const purBId = new mongoose.Types.ObjectId();
  harness.db.purchases.push({
    _id: purBId,
    shopId: shopB,
    supplierName: 'Secret Shop B Supplier',
    invoiceNumber: 'B-1',
    items: [{ productName: 'Sugar', quantity: 1, unit: 'KG', unitPrice: 100, lineTotal: 100 }],
    subtotal: 100,
    total: 100,
  });
  const crossShopRes = await getPurchaseByIdRoute(
    new Request(`http://localhost/api/purchases/${purBId}`, { headers: { authorization: `Bearer ${tokenA}` } }),
    { params: { id: String(purBId) } }
  );
  assert.equal(crossShopRes.status, 403);

  // 6. Safe shop migration dry-run stops when multiple shops exist (ambiguous ownership)
  harness.db.shopprofiles.push({ _id: shopB, storeName: 'Shop B', ownerName: 'owner_b' });
  const migrationDryRun = await planShopIsolationMigration({ dryRun: true });
  assert.equal(migrationDryRun.canSafelyMigrate, false);
  assert.ok(migrationDryRun.blocker.includes('ShopProfile'));
});

test('Add Product & Rate List Confirm prevent duplicates while keeping distinct product names separate, and merge existing duplicates safely', async () => {
  const shopId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();
  harness.db.shopprofiles.push({ _id: shopId, storeName: 'Kirana Mart', ownerName: 'owner1' });
  harness.db.users.push({ _id: userId, username: 'owner1', role: 'owner', isActive: true, tokenVersion: 0, shopId });
  const token = signJwtToken({ userId, tokenVersion: 0 });
  const authHeaders = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

  // 1. Seed initial Rate List items (note "1 Piece" & "1 Packet" normalized to clean units)
  const rl1 = await postRateListConfirmRoute(
    new Request('http://localhost/api/ratelist/confirm', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        items: [
          { productName: 'Lux Sabun', productNameUrdu: 'لکس صابن', unit: '1 Piece', unitType: 'piece', price: 130 },
          { productName: 'Ghee', productNameUrdu: 'گھی', unit: '1 Packet', unitType: 'piece', price: 570 },
        ],
      }),
    })
  );
  assert.equal(rl1.status, 200);
  assert.equal(harness.db.products.length, 2);
  assert.equal(harness.db.products[0].unit, 'Piece');
  assert.equal(harness.db.products[0].stockStatus, 'out_of_stock');

  // 2. Re-uploading same Rate List WITHOUT matchedProductId must update existing instead of creating duplicates
  const rl2 = await postRateListConfirmRoute(
    new Request('http://localhost/api/ratelist/confirm', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        items: [
          { productName: 'Lux Sabun', unit: '1 Piece', unitType: 'piece', price: 135 },
          { productName: 'Lux Sabun', unit: '1 Piece', unitType: 'piece', price: 135 },
          { productName: 'Ghee', unit: '1 Packet', unitType: 'piece', price: 580 },
          { productName: 'Dove Sabun', unit: 'Piece', unitType: 'piece', price: 180 },
        ],
      }),
    })
  );
  assert.equal(rl2.status, 200);
  assert.equal(harness.db.products.length, 3, 'Lux Sabun & Ghee updated without duplicating; Dove Sabun created separately');
  const luxAfterRl2 = harness.db.products.find((p) => p.name === 'Lux Sabun');
  assert.equal(luxAfterRl2.sellingPrice, 135);

  // 3. Adding existing product via POST /api/products adds stock instead of creating a duplicate
  const addSame = await postProductsRoute(
    new Request('http://localhost/api/products', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Lux Sabun',
        category: 'Soaps & Detergents',
        purchasePrice: 110,
        sellingPrice: 135,
        currentStock: 10,
        unit: 'Piece',
      }),
    })
  );
  assert.equal(addSame.status, 200);
  const addSameBody = await addSame.json();
  assert.equal(addSameBody.mergedIntoExisting, true);
  assert.equal(harness.db.products.length, 3);
  assert.equal(harness.db.products.find((p) => p.name === 'Lux Sabun').currentStock, 10);
  assert.equal(harness.db.products.find((p) => p.name === 'Lux Sabun').stockStatus, 'in_stock');

  // 4. Adding a DIFFERENT brand/name via POST /api/products creates a distinct SKU
  const addDifferent = await postProductsRoute(
    new Request('http://localhost/api/products', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Lifebuoy Sabun',
        category: 'Soaps & Detergents',
        purchasePrice: 95,
        sellingPrice: 115,
        currentStock: 12,
        unit: 'Piece',
      }),
    })
  );
  assert.equal(addDifferent.status, 201);
  assert.equal(harness.db.products.length, 4);

  // 5. Historical duplicate Lux Sabun ('1 Piece') & Ghee ('1 Packet') audit & safe merge
  const dupLuxId = new mongoose.Types.ObjectId();
  harness.db.products.push({
    _id: dupLuxId,
    productId: 999,
    shopId,
    name: 'Lux Sabun',
    nameUrdu: 'لکس صابن',
    unit: '1 Piece',
    currentStock: 0,
    isArchived: false,
    isMerged: false,
  });
  const audit = await auditDuplicateProducts({ shopId });
  assert.equal(audit.exactDuplicateGroupCount, 1);
  const mergeRes = await reconcileDuplicateProducts({
    canonicalProductId: luxAfterRl2._id,
    duplicateProductIds: [dupLuxId],
    dryRun: false,
    authUser: { _id: userId, username: 'owner1', role: 'owner', shopId },
    connection: harness.connection,
  });
  assert.equal(mergeRes.applied, true);
  assert.equal(harness.db.products.find((p) => String(p._id) === String(dupLuxId)).isMerged, true);

  // 6. Mongoose 9 middleware regression check: Product & User pre('save') hooks must run without `next()` error
  const testProdDoc = new Product({
    name: 'Hook Check Product',
    unit: 'Piece',
    sellingPrice: 50,
    currentStock: 0,
  });
  await Product.schema.s.hooks.execPre('save', testProdDoc, []);
  assert.equal(testProdDoc.stockStatus, 'out_of_stock');

  const testUserDoc = new User({
    username: 'hookcheck',
    password: 'SecretPassword123',
    role: 'owner',
  });
  await User.schema.s.hooks.execPre('save', testUserDoc, []);
  assert.ok(testUserDoc.password.startsWith('$2'));
});

test('Product PUT /api/products/[id] updates daal masoor without 500 error & handwritten Urdu parchi matches Sada Chawal, Ghee, Daal Chana, Atta accurately', async () => {
  const shopId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();
  harness.db.shopprofiles.push({ _id: shopId, storeName: 'Qamar Kiryana', ownerName: 'owner_ur' });
  harness.db.users.push({ _id: userId, username: 'owner_ur', role: 'owner', isActive: true, tokenVersion: 0, shopId });
  const token = signJwtToken({ userId, tokenVersion: 0 });
  const authHeaders = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

  // 1. Seed Daal Masoor & edit with blank variation name / stock correction (must succeed 200 without 500)
  const masoorId = new mongoose.Types.ObjectId();
  harness.db.products.push({
    _id: masoorId,
    productId: 101,
    shopId,
    name: 'daal masoor',
    nameUrdu: 'دال مسور',
    category: 'daal',
    unit: 'KG',
    unitType: 'weight',
    purchasePrice: 280,
    sellingPrice: 340,
    currentStock: 10,
    stockStatus: 'in_stock',
    isArchived: false,
    isMerged: false,
  });

  const putRes = await putProductByIdRoute(
    new Request(`http://localhost/api/products/${masoorId}`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'daal masoor',
        nameUrdu: 'دال مسور',
        category: 'daal',
        purchasePrice: 290,
        sellingPrice: 350,
        currentStock: 15,
        unit: 'KG',
        minStockAlert: 3,
        variations: [{ name: '', unit: 'KG', multiplier: 1, price: '' }],
      }),
    }),
    { params: { id: String(masoorId) } }
  );
  assert.equal(putRes.status, 200, 'PUT /api/products/[id] must cleanly sanitize variations & return 200');
  const putBody = await putRes.json();
  assert.equal(putBody.product.currentStock, 15);
  assert.equal(putBody.product.sellingPrice, 350);
  assert.equal(putBody.product.variations[0].name, '1 KG');

  // 2. Handwritten Urdu Parchi test matching real customer parchi:
  // "چاول 2 کلو", "گھی ایک", "دال چنا آدھا کلو", "آٹا 2 کلو"
  const sadaChawalId = new mongoose.Types.ObjectId();
  const gheeId = new mongoose.Types.ObjectId();
  const daalChanaId = new mongoose.Types.ObjectId();
  const attaId = new mongoose.Types.ObjectId();

  const urCatalog = [
    ...harness.db.products,
    { _id: sadaChawalId, productId: 102, shopId, name: 'Sada Chawal', nameUrdu: 'سادہ چاول', unit: 'KG', sellingPrice: 300, currentStock: 50, isArchived: false, isMerged: false },
    { _id: gheeId, productId: 103, shopId, name: 'Ghee', nameUrdu: 'گھی', unit: 'Packet', sellingPrice: 570, currentStock: 20, isArchived: false, isMerged: false },
    { _id: daalChanaId, productId: 104, shopId, name: 'Daal Chana', nameUrdu: 'دال چنا', variant: 'chana', unit: 'KG', sellingPrice: 320, currentStock: 30, isArchived: false, isMerged: false },
    { _id: attaId, productId: 105, shopId, name: 'Atta', nameUrdu: 'آٹا', unit: 'KG', sellingPrice: 150, currentStock: 40, isArchived: false, isMerged: false },
  ];

  const parchiItems = [
    { originalText: 'چاول 2 کلو', normalizedName: 'Chawal', productNameUrdu: 'چاول', quantity: 2, unit: 'KG', unitPrice: null },
    { originalText: 'گھی ایک', normalizedName: 'Ghee', productNameUrdu: 'گھی', quantity: 1, unit: 'Packet', unitPrice: null },
    { originalText: 'دال چنا آدھا کلو', normalizedName: 'Daal Chana', productNameUrdu: 'دال چنے', variant: 'چنا', quantity: 0.5, unit: 'KG', unitPrice: null },
    { originalText: 'آٹا 2 کلو', normalizedName: 'Atta', productNameUrdu: 'آٹا', quantity: 2, unit: 'KG', unitPrice: null },
  ];

  const enrichedParchi = enrichParsedInvoiceItems(parchiItems, urCatalog, { mode: 'sale_parchi' });
  assert.equal(String(enrichedParchi[0].matchedProductId), String(sadaChawalId), 'Chawal must auto-match Sada Chawal');
  assert.equal(enrichedParchi[0].lineTotal, 600);
  assert.equal(String(enrichedParchi[1].matchedProductId), String(gheeId), 'Ghee matched');
  assert.equal(enrichedParchi[1].lineTotal, 570);
  assert.equal(String(enrichedParchi[2].matchedProductId), String(daalChanaId), 'دال چنا must match Daal Chana and NEVER Daal Masoor');
  assert.equal(enrichedParchi[2].lineTotal, 160);
  assert.equal(String(enrichedParchi[3].matchedProductId), String(attaId), 'Atta matched');
  assert.equal(enrichedParchi[3].lineTotal, 300);
});

test('Phase 16: Half Pao, Three Pao, Dozen single-piece rate derivation, rupee-amount orders & zero-hallucination blank slot', async () => {
  // 1. All Urdu / Kiryana units normalize & calculate exact weights/counts
  assert.equal(normalizeUnitName('آدھا پاؤ'), 'Half Pao');
  assert.equal(normalizeUnitName('1/2 پاؤ'), 'Half Pao');
  assert.equal(normalizeUnitName('تین پاؤ'), 'Three Pao');
  assert.equal(normalizeUnitName('3/4 کلو'), 'Three Pao');
  assert.equal(normalizeUnitName('آدھا درجن'), 'Half Dozen');
  assert.equal(normalizeUnitName('روپے'), 'Rs. Amount');

  const halfPaoCalc = calculateLinePrice({ pricePerUnit: 800, quantity: 1, unit: 'Half Pao', baseUnit: 'KG' });
  assert.equal(halfPaoCalc.grams, 125);
  assert.equal(halfPaoCalc.lineTotal, 100); // 125g / 1000 * 800

  const threePaoCalc = calculateLinePrice({ pricePerUnit: 400, quantity: 1, unit: 'Three Pao', baseUnit: 'KG' });
  assert.equal(threePaoCalc.grams, 750);
  assert.equal(threePaoCalc.lineTotal, 300); // 750g / 1000 * 400

  // 2. Dozen math: derive 1-piece rate from Dozen rate, multiply by actual pieces
  // Rs. 360 / Dozen => 1 Piece = Rs. 30
  const halfDozenFromDozenRate = calculateLinePrice({
    pricePerUnit: 360,
    quantity: 1,
    unit: 'Half Dozen',
    rateUnit: 'Dozen',
  });
  assert.equal(halfDozenFromDozenRate.perPieceRate, 30);
  assert.equal(halfDozenFromDozenRate.totalPieces, 6);
  assert.equal(halfDozenFromDozenRate.lineTotal, 180);

  const sixPiecesFromDozenRate = calculateLinePrice({
    pricePerUnit: 360,
    quantity: 6,
    unit: 'Piece',
    rateUnit: 'Dozen',
  });
  assert.equal(sixPiecesFromDozenRate.perPieceRate, 30);
  assert.equal(sixPiecesFromDozenRate.lineTotal, 180);

  const twoDozenFromDozenRate = calculateLinePrice({
    pricePerUnit: 360,
    quantity: 2,
    unit: 'Dozen',
    rateUnit: 'Dozen',
  });
  assert.equal(twoDozenFromDozenRate.totalPieces, 24);
  assert.equal(twoDozenFromDozenRate.perPieceRate, 30);
  assert.equal(twoDozenFromDozenRate.lineTotal, 720);

  // When shop stocks by Piece (Rs. 120 / Piece) and customer orders 2 Dozen => 24 pcs * 120 = 2880
  const twoDozenFromPieceRate = calculateLinePrice({
    pricePerUnit: 120,
    quantity: 2,
    unit: 'Dozen',
    rateUnit: 'Piece',
  });
  assert.equal(twoDozenFromPieceRate.totalPieces, 24);
  assert.equal(twoDozenFromPieceRate.perPieceRate, 120);
  assert.equal(twoDozenFromPieceRate.lineTotal, 2880);

  // 3. Pakistani rupee-amount Kiryana order ("150 ثابت گرم مصالحہ", "200 روپے کالی مرچیں")
  const amountOrderCalc = calculateLinePrice({
    pricePerUnit: 150,
    quantity: 1,
    unit: 'Rs. Amount',
  });
  assert.equal(amountOrderCalc.lineTotal, 150);
  assert.equal(amountOrderCalc.dimension, 'amount');

  // 4. AI Parchi Enrichment:
  // - Keeps exact lineIndex blank slot when handwriting is unreadable (no hallucinated English substitute)
  // - Blocks ungrounded hallucinated lineTotal (e.g., 1752 when unitPrice === null)
  // - Resolves rupee-amount orders & Dozen rates cleanly
  const luxId = new mongoose.Types.ObjectId();
  const eggsId = new mongoose.Types.ObjectId();
  const shopId = new mongoose.Types.ObjectId();
  const catalog = [
    { _id: luxId, productId: 201, shopId, name: 'Lux Sabun', nameUrdu: 'لکس صابن', unit: 'Piece', sellingPrice: 0, currentStock: 24, isArchived: false, isMerged: false },
    { _id: eggsId, productId: 202, shopId, name: 'Anda', nameUrdu: 'انڈے', unit: 'Dozen', sellingPrice: 360, currentStock: 10, isArchived: false, isMerged: false },
  ];

  const enriched = enrichParsedInvoiceItems(
    [
      {
        lineNumber: 1,
        rawUrduTranscript: '150 ثابت گرم مصالحہ',
        isLineReadable: true,
        normalizedName: 'Sabit Garam Masala',
        productNameUrdu: 'ثابت گرم مصالحہ',
        isAmountOrder: true,
        requestedAmount: 150,
        quantity: 1,
        unit: 'Rs. Amount',
        unitPrice: 150,
      },
      {
        lineNumber: 2,
        rawUrduTranscript: '',
        isLineReadable: false,
        unreadableReason: 'Line #2 handwriting smudged / illegible',
        normalizedName: null,
        productName: null,
        productNameUrdu: null,
        quantity: null,
        unit: null,
        unitPrice: null,
        lineTotal: 999,
      },
      {
        lineNumber: 3,
        rawUrduTranscript: '12 پیس لکس صابن',
        isLineReadable: true,
        normalizedName: 'Lux Sabun',
        productNameUrdu: 'لکس صابن',
        quantity: 12,
        unit: 'Piece',
        unitPrice: null,
        lineTotal: 1752, // Must NEVER leak into result when unitPrice is 0/null!
      },
      {
        lineNumber: 4,
        rawUrduTranscript: 'آدھا درجن انڈے',
        isLineReadable: true,
        normalizedName: 'Anda',
        productNameUrdu: 'انڈے',
        quantity: 1,
        unit: 'Half Dozen',
        unitPrice: null,
      },
    ],
    catalog,
    { mode: 'sale_parchi' }
  );

  // Line 1: Rupee amount order
  assert.equal(enriched[0].lineIndex, 1);
  assert.equal(enriched[0].unit, 'Rs. Amount');
  assert.equal(enriched[0].lineTotal, 150);

  // Line 2: Empty unreadable slot preserved at lineIndex 2 without hallucination
  assert.equal(enriched[1].lineIndex, 2);
  assert.equal(enriched[1].isUnreadable, true);
  assert.equal(enriched[1].productName, '');
  assert.equal(enriched[1].unitPrice, 0);
  assert.equal(enriched[1].lineTotal, 0);
  assert.equal(enriched[1].matchStatus, 'unreadable');

  // Line 3: No price => lineTotal MUST be 0 (never hallucinated 1752)
  assert.equal(enriched[2].lineIndex, 3);
  assert.equal(enriched[2].unitPrice, 0);
  assert.equal(enriched[2].lineTotal, 0);

  // Line 4: Half Dozen eggs priced via Dozen rate 360 (1 pc = 30 => 6 pcs = 180)
  assert.equal(enriched[3].lineIndex, 4);
  assert.equal(enriched[3].perPieceRate, 30);
  assert.equal(enriched[3].totalPieces, 6);
  assert.equal(enriched[3].lineTotal, 180);
});

test('Phase 17: Urdu localization for products, categories, units & Urdu Sale Receipt persistence', async () => {
  const shopId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();
  harness.db.shopprofiles.push({ _id: shopId, storeName: 'Qamar Kiryana', ownerName: 'Qamar' });
  harness.db.users.push({ _id: userId, username: 'owner_ur_rec', role: 'owner', isActive: true, tokenVersion: 0, shopId });
  const token = signJwtToken({ userId, tokenVersion: 0 });
  const authHeaders = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

  // 1. Even if a legacy product had Roman ASCII typed in nameUrdu ("daal masoor"), Urdu mode returns genuine Urdu script
  assert.equal(getLocalizedProductName({ name: 'daal masoor', nameUrdu: 'daal masoor' }, 'ur'), 'دال مسور');
  assert.equal(getLocalizedProductName({ name: 'Sada Chawal', nameUrdu: 'سادہ چاول' }, 'ur'), 'سادہ چاول');
  assert.equal(getLocalizedProductName({ name: 'daal masoor', nameUrdu: 'دال مسور' }, 'en'), 'daal masoor');

  // 2. Categories, Units, and Variations localize into Urdu cleanly
  assert.equal(getLocalizedCategoryName('daal', 'ur'), 'دال');
  assert.equal(getLocalizedCategoryName('General Kiryana', 'ur'), 'جنرل کریانہ');
  assert.equal(getLocalizedUnitName('KG', 'ur'), 'کلو');
  assert.equal(getLocalizedUnitName('Half Pao', 'ur'), 'آدھا پاؤ');
  assert.equal(getLocalizedUnitName('Dozen', 'ur'), 'درجن');
  assert.equal(getLocalizedUnitName('500 Gram', 'ur'), 'آدھا کلو');
  assert.equal(getLocalizedUnitName('200 Gram', 'ur'), '200 گرام');
  assert.equal(getLocalizedVariationName('Rs. 150 worth', 'ur'), '150 روپے کا سامان');

  // Verify default Gemini fallbacks prioritize live Gemini 3.5+ models instead of retired 2.0-flash
  const prevEnvModel = process.env.AI_OCR_MODEL;
  delete process.env.AI_OCR_MODEL;
  assert.equal(getCandidateModels()[0], 'gemini-3.5-flash');
  if (prevEnvModel !== undefined) process.env.AI_OCR_MODEL = prevEnvModel;

  // 3. Creating a product without Urdu fills Urdu automatically when known
  const postRes = await postProductsRoute(
    new Request('http://localhost/api/products', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        name: 'Cheeni',
        category: 'General Kiryana',
        purchasePrice: 130,
        sellingPrice: 150,
        currentStock: 25,
        unit: 'KG',
      }),
    })
  );
  assert.equal(postRes.status, 201);
  const createdBody = await postRes.json();
  assert.equal(createdBody.product.nameUrdu, 'چینی');

  // 4. Completing a sale saves productNameUrdu onto sale.items[] so Urdu receipts work natively
  const saleRes = await createSaleTransaction({
    payload: {
      isWalkIn: true,
      items: [
        {
          product: createdBody.product._id,
          productName: 'Cheeni',
          variationName: '2 KG',
          quantity: 2,
          unit: 'KG',
          multiplier: 1,
          unitPrice: 150,
          lineTotal: 300,
        },
      ],
      paymentMethod: 'cash',
    },
    authUser: { _id: userId, username: 'owner_ur_rec', role: 'owner', shopId },
    connection: harness.connection,
  });
  assert.equal(saleRes.sale.items[0].productNameUrdu, 'چینی');
});
