import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import Product from '../src/models/Product.js';
import Purchase from '../src/models/Purchase.js';
import Supplier from '../src/models/Supplier.js';
import StockMovement from '../src/models/StockMovement.js';
import Counter from '../src/models/Counter.js';
import Category from '../src/models/Category.js';
import AuditLog from '../src/models/AuditLog.js';

import {
  normalizeUnitName,
  resolveUnitConversion,
  resolveNewProductConversion,
  calculateTransactionLineTotal,
  reconcileExtractedTransactionRate,
} from '../src/lib/unitConverter.js';
import { checkTransactionSupport, runInTransaction, TransactionUnsupportedError } from '../src/lib/dbTransaction.js';
import { confirmPurchaseTransaction, PurchaseValidationError } from '../src/services/purchaseService.js';
import { enrichParsedInvoiceItems } from '../src/services/aiOcrService.js';

/**
 * Isolated, transactional in-memory Mongoose test harness.
 * Never touches live MongoDB Atlas or .env credentials.
 */
function createInMemoryMongoHarness() {
  const committed = {
    products: [],
    purchases: [],
    suppliers: [],
    stockmovements: [],
    counters: [],
    categories: [],
    auditlogs: [],
  };

  let topologyType = 'ReplicaSetWithPrimary';
  let injectWriteFailureOnStockMovementCount = null;
  let stockMovementWriteAttempts = 0;

  function cloneValue(v) {
    if (v === null || v === undefined) return v;
    if (v instanceof mongoose.Types.ObjectId) return new mongoose.Types.ObjectId(v.toString());
    if (v instanceof Date) return new Date(v.getTime());
    if (Array.isArray(v)) return v.map(cloneValue);
    if (typeof v === 'object') {
      const out = {};
      for (const [k, val] of Object.entries(v)) {
        out[k] = cloneValue(val);
      }
      return out;
    }
    return v;
  }

  function cloneState(src) {
    const out = {};
    for (const key of Object.keys(src)) {
      out[key] = cloneValue(src[key]);
    }
    return out;
  }

  function getDb(session) {
    return session && session._staged ? session._staged : committed;
  }

  function matchesFilter(doc, filter = {}) {
    for (const [key, cond] of Object.entries(filter)) {
      if (key === '$or') {
        if (!Array.isArray(cond) || !cond.some((sub) => matchesFilter(doc, sub))) {
          return false;
        }
        continue;
      }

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
        if ('$ne' in cond) {
          if (val === cond.$ne) return false;
        }
        if ('$gte' in cond) {
          const left = val instanceof Date ? val.getTime() : Number(val);
          const right = cond.$gte instanceof Date ? cond.$gte.getTime() : Number(cond.$gte);
          if (!(left >= right)) return false;
        }
        if ('$exists' in cond) {
          const exists = val !== undefined;
          if (exists !== cond.$exists) return false;
        }
        if ('$type' in cond) {
          if (cond.$type === 'number' && typeof val !== 'number') return false;
        }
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

  function makeQuery(resolveFn) {
    const state = {
      session: null,
      leanMode: false,
      sortSpec: null,
      selectSpec: null,
    };
    const q = {
      session(s) {
        state.session = s;
        return q;
      },
      lean() {
        state.leanMode = true;
        return q;
      },
      sort(s) {
        state.sortSpec = s;
        return q;
      },
      select(s) {
        state.selectSpec = s;
        return q;
      },
      then(onFulfilled, onRejected) {
        return Promise.resolve().then(() => resolveFn(state)).then(onFulfilled, onRejected);
      },
    };
    return q;
  }

  function wrapProductDoc(rawDoc, session) {
    const plain = cloneValue(rawDoc);
    const doc = new Product(plain);
    doc.isNew = false;
    doc.save = async function (opts = {}) {
      const activeSession = opts?.session || session || null;
      const db = getDb(activeSession);
      // Run Mongoose pre-save price sync semantics and validation
      const p = this.sellingPrice || this.pricePerUnit || 0;
      if (!this.sellingPrice && p > 0) this.sellingPrice = p;
      if (!this.pricePerUnit && p > 0) this.pricePerUnit = p;
      await this.validate();

      const obj = this.toObject({ depopulate: true });
      obj.updatedAt = new Date();
      const idx = db.products.findIndex((item) => String(item._id) === String(obj._id));
      if (idx >= 0) {
        db.products[idx] = cloneValue(obj);
      } else {
        db.products.push(cloneValue(obj));
      }
      return this;
    };
    return doc;
  }

  // Install clean query/write stubs onto Mongoose Models
  Product.findById = (id) =>
    makeQuery(({ session, leanMode }) => {
      const db = getDb(session);
      const found = db.products.find((p) => String(p._id) === String(id));
      if (!found) return null;
      return leanMode ? cloneValue(found) : wrapProductDoc(found, session);
    });

  Product.findOne = (filter = {}) =>
    makeQuery(({ session, leanMode, sortSpec }) => {
      const db = getDb(session);
      let list = db.products.filter((p) => matchesFilter(p, filter));
      if (sortSpec && sortSpec.productId === -1) {
        list = [...list].sort((a, b) => (b.productId || 0) - (a.productId || 0));
      }
      const found = list[0];
      if (!found) return null;
      return leanMode ? cloneValue(found) : wrapProductDoc(found, session);
    });

  Product.find = (filter = {}) =>
    makeQuery(({ session, leanMode, sortSpec }) => {
      const db = getDb(session);
      let list = db.products.filter((p) => matchesFilter(p, filter));
      if (sortSpec && sortSpec.productId === -1) {
        list = [...list].sort((a, b) => (b.productId || 0) - (a.productId || 0));
      }
      return leanMode ? list.map(cloneValue) : list.map((p) => wrapProductDoc(p, session));
    });

  Product.create = async (docs, opts = {}) => {
    const arr = Array.isArray(docs) ? docs : [docs];
    const db = getDb(opts?.session);
    const created = [];
    for (const input of arr) {
      const modelDoc = new Product({ _id: input._id || new mongoose.Types.ObjectId(), ...input });
      const p = modelDoc.sellingPrice || modelDoc.pricePerUnit || 0;
      if (!modelDoc.sellingPrice && p > 0) modelDoc.sellingPrice = p;
      if (!modelDoc.pricePerUnit && p > 0) modelDoc.pricePerUnit = p;
      await modelDoc.validate();
      const obj = modelDoc.toObject({ depopulate: true });
      obj.createdAt = obj.createdAt || new Date();
      obj.updatedAt = new Date();
      if (obj.productId !== undefined && obj.productId !== null) {
        const dup = db.products.some((x) => x.productId === obj.productId);
        if (dup) {
          const err = new Error(`E11000 duplicate key error productId: ${obj.productId}`);
          err.code = 11000;
          throw err;
        }
      }
      db.products.push(cloneValue(obj));
      created.push(wrapProductDoc(obj, opts?.session));
    }
    return Array.isArray(docs) ? created : created[0];
  };

  Purchase.findOne = (filter = {}) =>
    makeQuery(({ session, leanMode }) => {
      const db = getDb(session);
      const found = db.purchases.find((p) => matchesFilter(p, filter));
      if (!found) return null;
      return leanMode ? cloneValue(found) : new Purchase(cloneValue(found));
    });

  Purchase.find = (filter = {}) =>
    makeQuery(({ session }) => {
      const db = getDb(session);
      return db.purchases.filter((p) => matchesFilter(p, filter)).map(cloneValue);
    });

  Purchase.create = async (docs, opts = {}) => {
    const arr = Array.isArray(docs) ? docs : [docs];
    const db = getDb(opts?.session);
    const created = [];
    for (const input of arr) {
      const modelDoc = new Purchase({ _id: input._id || new mongoose.Types.ObjectId(), ...input });
      await modelDoc.validate();
      const obj = modelDoc.toObject({ depopulate: true });
      obj.createdAt = obj.createdAt || new Date();
      obj.updatedAt = new Date();
      if (obj.idempotencyKey) {
        const dup = db.purchases.some((x) => x.idempotencyKey === obj.idempotencyKey);
        if (dup) {
          const err = new Error(`E11000 duplicate key error idempotencyKey: ${obj.idempotencyKey}`);
          err.code = 11000;
          throw err;
        }
      }
      db.purchases.push(cloneValue(obj));
      created.push(cloneValue(obj));
    }
    return Array.isArray(docs) ? created : created[0];
  };

  Supplier.findOneAndUpdate = async (filter, update, opts = {}) => {
    const db = getDb(opts?.session);
    let idx = db.suppliers.findIndex((s) => matchesFilter(s, filter));
    if (idx < 0) {
      if (!opts?.upsert) return null;
      const base = {
        _id: new mongoose.Types.ObjectId(),
        name: update?.$setOnInsert?.name || update?.$set?.name || 'General Supplier',
        totalPurchases: 0,
        totalAmount: 0,
        balance: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      db.suppliers.push(base);
      idx = db.suppliers.length - 1;
    }
    const target = db.suppliers[idx];
    if (update?.$set) {
      Object.assign(target, update.$set);
    }
    if (update?.$inc) {
      for (const [k, v] of Object.entries(update.$inc)) {
        target[k] = (Number(target[k]) || 0) + (Number(v) || 0);
      }
    }
    target.updatedAt = new Date();
    return cloneValue(target);
  };

  Counter.findById = (id, _proj, opts = {}) =>
    makeQuery(({ session }) => {
      const db = getDb(session || opts?.session);
      const found = db.counters.find((c) => c._id === id);
      return found ? cloneValue(found) : null;
    });

  Counter.findOneAndUpdate = async (filter, update, opts = {}) => {
    const db = getDb(opts?.session);
    let doc = db.counters.find((c) => matchesFilter(c, filter));
    if (!doc && opts?.upsert) {
      doc = { _id: filter._id, seq: update?.$setOnInsert?.seq ?? 0 };
      db.counters.push(doc);
    }
    return doc ? cloneValue(doc) : null;
  };

  Counter.findByIdAndUpdate = async (id, update, opts = {}) => {
    const db = getDb(opts?.session);
    let doc = db.counters.find((c) => c._id === id);
    if (!doc) {
      if (!opts?.upsert) return null;
      doc = { _id: id, seq: 0 };
      db.counters.push(doc);
    }
    if (update?.$inc?.seq) {
      doc.seq = (Number(doc.seq) || 0) + Number(update.$inc.seq);
    }
    return cloneValue(doc);
  };

  Category.findOne = (filter = {}) =>
    makeQuery(({ session }) => {
      const db = getDb(session);
      const found = db.categories.find((c) => matchesFilter(c, filter));
      return found ? cloneValue(found) : null;
    });

  Category.create = async (docs, opts = {}) => {
    const arr = Array.isArray(docs) ? docs : [docs];
    const db = getDb(opts?.session);
    const created = [];
    for (const input of arr) {
      const dup = db.categories.some((c) => c.name.toLowerCase() === String(input.name).toLowerCase());
      if (dup) {
        const err = new Error(`E11000 duplicate key error category: ${input.name}`);
        err.code = 11000;
        throw err;
      }
      const obj = { _id: new mongoose.Types.ObjectId(), ...input };
      db.categories.push(cloneValue(obj));
      created.push(cloneValue(obj));
    }
    return Array.isArray(docs) ? created : created[0];
  };

  StockMovement.create = async (docs, opts = {}) => {
    const arr = Array.isArray(docs) ? docs : [docs];
    const db = getDb(opts?.session);
    const created = [];
    for (const input of arr) {
      stockMovementWriteAttempts++;
      if (
        injectWriteFailureOnStockMovementCount !== null &&
        stockMovementWriteAttempts >= injectWriteFailureOnStockMovementCount
      ) {
        throw new Error('Simulated mid-transaction database write failure');
      }
      const modelDoc = new StockMovement({ _id: new mongoose.Types.ObjectId(), ...input });
      await modelDoc.validate();
      const obj = modelDoc.toObject({ depopulate: true });
      db.stockmovements.push(cloneValue(obj));
      created.push(cloneValue(obj));
    }
    return Array.isArray(docs) ? created : created[0];
  };

  AuditLog.create = async (docs, opts = {}) => {
    const arr = Array.isArray(docs) ? docs : [docs];
    const db = getDb(opts?.session);
    const created = [];
    for (const input of arr) {
      const obj = { _id: new mongoose.Types.ObjectId(), ...input };
      db.auditlogs.push(cloneValue(obj));
      created.push(cloneValue(obj));
    }
    return Array.isArray(docs) ? created : created[0];
  };

  const mockConnection = {
    readyState: 1,
    getClient() {
      return {
        topology: {
          description: { type: topologyType },
        },
      };
    },
    db: {
      admin() {
        return {
          async command() {
            if (topologyType === 'Single') {
              return { isWritablePrimary: true, maxWireVersion: 21 };
            }
            return { setName: 'atlas-rs0', maxWireVersion: 21 };
          },
        };
      },
    },
    async startSession() {
      const session = {
        _staged: null,
        inTransaction: false,
        async withTransaction(fn) {
          session._staged = cloneState(committed);
          session.inTransaction = true;
          try {
            await fn();
            // Atomic commit: replace committed state with staged state
            for (const key of Object.keys(committed)) {
              committed[key] = session._staged[key];
            }
          } catch (err) {
            // Atomic rollback: discard staged state completely
            session._staged = null;
            throw err;
          } finally {
            session.inTransaction = false;
            session._staged = null;
          }
        },
        async endSession() {
          session._staged = null;
        },
      };
      return session;
    },
  };

  return {
    state: committed,
    connection: mockConnection,
    setTopology(type) {
      topologyType = type;
    },
    failOnStockMovementAttempt(n) {
      stockMovementWriteAttempts = 0;
      injectWriteFailureOnStockMovementCount = n;
    },
    reset() {
      for (const k of Object.keys(committed)) committed[k] = [];
      topologyType = 'ReplicaSetWithPrimary';
      injectWriteFailureOnStockMovementCount = null;
      stockMovementWriteAttempts = 0;
    },
  };
}

const harness = createInMemoryMongoHarness();
const authOwner = { _id: new mongoose.Types.ObjectId(), username: 'zain_owner', role: 'owner' };

test.beforeEach(() => {
  harness.reset();
});

test('1-4. Purchase with 2 existing + 1 new product: updates stock, assigns sequential productId, saves Purchase.items[].product', async () => {
  const existingSugarId = new mongoose.Types.ObjectId();
  const existingTeaId = new mongoose.Types.ObjectId();

  harness.state.products.push(
    {
      _id: existingSugarId,
      productId: 101,
      name: 'White Sugar',
      category: 'General Kiryana',
      purchasePrice: 130,
      sellingPrice: 150,
      pricePerUnit: 150,
      currentStock: 10,
      unit: 'KG',
      unitType: 'weight',
      variations: [{ name: '1 KG', unit: 'KG', multiplier: 1, price: 150, isActive: true }],
      priceHistory: [],
      isArchived: false,
    },
    {
      _id: existingTeaId,
      productId: 102,
      name: 'Tapal Danedar 190g',
      category: 'Beverages',
      purchasePrice: 380,
      sellingPrice: 430,
      pricePerUnit: 430,
      currentStock: 20,
      unit: 'Packet',
      unitType: 'piece',
      variations: [{ name: '1 Packet', unit: 'Packet', multiplier: 1, price: 430, isActive: true }],
      priceHistory: [],
      isArchived: false,
    }
  );

  const res = await confirmPurchaseTransaction({
    payload: {
      idempotencyKey: 'idem-mixed-001',
      supplierName: 'Akbari Mandi Traders',
      invoiceNumber: 'INV-9001',
      purchaseDate: '2026-12-01',
      items: [
        {
          matchedProductId: existingSugarId,
          productName: 'White Sugar',
          quantity: 5,
          unit: 'KG',
          unitPrice: 135,
          lineTotal: 675,
        },
        {
          matchedProductId: existingTeaId,
          productName: 'Tapal Danedar 190g',
          quantity: 4,
          unit: 'Packet',
          unitPrice: 390,
          lineTotal: 1560,
        },
        {
          matchedProductId: null,
          productName: 'Super Basmati Rice',
          productNameUrdu: 'سپر باسمتی چاول',
          quantity: 10,
          unit: 'KG',
          unitPrice: 280,
          lineTotal: 2800,
          category: 'Atta / Grains',
        },
      ],
      paymentStatus: 'paid',
      paidAmount: 5035,
    },
    authUser: authOwner,
    source: 'ai_scan',
    connection: harness.connection,
  });

  assert.equal(res.status, 201);
  assert.equal(res.transactionUsed, true);
  assert.equal(harness.state.products.length, 3, 'Should NOT create duplicates for matched products');

  // Stock increments
  const sugar = harness.state.products.find((p) => String(p._id) === String(existingSugarId));
  const tea = harness.state.products.find((p) => String(p._id) === String(existingTeaId));
  assert.equal(sugar.currentStock, 15);
  assert.equal(sugar.purchasePrice, 135);
  assert.equal(sugar.sellingPrice, 150, 'Existing retail sellingPrice must not be overwritten');
  assert.equal(tea.currentStock, 24);
  assert.equal(tea.purchasePrice, 390);

  // New product sequential productId & fields
  const rice = harness.state.products.find((p) => p.name === 'Super Basmati Rice');
  assert.ok(rice);
  assert.equal(rice.productId, 103, 'Counter should seed from max existing productId 102 -> 103');
  assert.equal(rice.unitType, 'weight');
  assert.equal(rice.unit, 'KG');
  assert.equal(rice.purchasePrice, 280);
  assert.equal(rice.currentStock, 10);
  assert.ok(rice.priceHistory.length === 1);
  assert.equal(rice.priceHistory[0].source, 'purchase_creation');

  // Purchase.items[].product saved for ALL items including new product
  assert.equal(res.purchase.items.length, 3);
  assert.equal(String(res.purchase.items[0].product), String(existingSugarId));
  assert.equal(res.purchase.items[0].isNewProduct, false);
  assert.equal(String(res.purchase.items[1].product), String(existingTeaId));
  assert.equal(res.purchase.items[1].isNewProduct, false);
  assert.equal(String(res.purchase.items[2].product), String(rice._id));
  assert.equal(res.purchase.items[2].isNewProduct, true);
});

test('5. Unit conversions: 500 Gram -> 0.5 KG, 1 KG -> 1000 Gram, MG, Pao, Half KG, Maund, Dozen, configured Bori', async () => {
  // Pure converter checks
  const gramToKg = resolveUnitConversion({
    quantity: 500,
    invoiceUnit: 'Gram',
    targetBaseUnit: 'KG',
  });
  assert.equal(gramToKg.ok, true);
  assert.equal(gramToKg.baseQuantity, 0.5);
  assert.equal(gramToKg.multiplier, 0.001);

  const kgToGram = resolveUnitConversion({
    quantity: 1,
    invoiceUnit: 'KG',
    targetBaseUnit: 'Gram',
  });
  assert.equal(kgToGram.ok, true);
  assert.equal(kgToGram.baseQuantity, 1000);
  assert.equal(kgToGram.multiplier, 1000);

  const mgToGram = resolveUnitConversion({ quantity: 2500, invoiceUnit: 'MG', targetBaseUnit: 'Gram' });
  assert.equal(mgToGram.ok, true);
  assert.equal(mgToGram.baseQuantity, 2.5);

  const paoToKg = resolveUnitConversion({ quantity: 2, invoiceUnit: 'Pao', targetBaseUnit: 'KG' });
  assert.equal(paoToKg.ok, true);
  assert.equal(paoToKg.baseQuantity, 0.5);

  const halfKgToKg = resolveUnitConversion({ quantity: 1, invoiceUnit: 'Half KG', targetBaseUnit: 'KG' });
  assert.equal(halfKgToKg.ok, true);
  assert.equal(halfKgToKg.baseQuantity, 0.5);

  const maundToKg = resolveUnitConversion({ quantity: 2, invoiceUnit: 'Maund', targetBaseUnit: 'KG' });
  assert.equal(maundToKg.ok, true);
  assert.equal(maundToKg.baseQuantity, 80);

  const dozenToPiece = resolveUnitConversion({ quantity: 2, invoiceUnit: 'Dozen', targetBaseUnit: 'Piece' });
  assert.equal(dozenToPiece.ok, true);
  assert.equal(dozenToPiece.baseQuantity, 24);

  // End-to-end purchase with 500 Gram into a KG product + 2 Bori using configured 50 KG variation
  const spiceId = new mongoose.Types.ObjectId();
  const flourId = new mongoose.Types.ObjectId();
  harness.state.products.push(
    {
      _id: spiceId,
      productId: 1,
      name: 'Black Pepper',
      purchasePrice: 1200,
      sellingPrice: 1500,
      currentStock: 2,
      unit: 'KG',
      unitType: 'weight',
      variations: [{ name: '1 KG', unit: 'KG', multiplier: 1, price: 1500, isActive: true }],
      isArchived: false,
    },
    {
      _id: flourId,
      productId: 2,
      name: 'Fine Atta',
      purchasePrice: 110,
      sellingPrice: 130,
      currentStock: 20,
      unit: 'KG',
      unitType: 'weight',
      variations: [
        { name: '1 KG', unit: 'KG', multiplier: 1, price: 130, isActive: true },
        { name: '1 Bori (50 KG)', unit: 'Bori', multiplier: 50, price: 6400, isActive: true },
      ],
      isArchived: false,
    }
  );

  const res = await confirmPurchaseTransaction({
    payload: {
      idempotencyKey: 'idem-conv-500g',
      supplierName: 'Spice Depot',
      items: [
        {
          matchedProductId: spiceId,
          productName: 'Black Pepper',
          quantity: 500,
          unit: 'Gram',
          unitPrice: 1.4, // Rs. 1.40 per Gram -> transaction lineTotal = Rs. 700 -> Rs. 1400/KG
        },
        {
          matchedProductId: flourId,
          productName: 'Fine Atta',
          quantity: 2,
          unit: 'Bori',
          unitPrice: 6000, // 2 Bori * 6000 = 12000; 2 * 50KG = 100KG -> Rs. 120/KG
        },
      ],
    },
    authUser: authOwner,
    source: 'ai_scan',
    connection: harness.connection,
  });

  assert.equal(res.status, 201);
  const spice = harness.state.products.find((p) => String(p._id) === String(spiceId));
  const flour = harness.state.products.find((p) => String(p._id) === String(flourId));

  assert.equal(spice.currentStock, 2.5, '500 Gram should increment KG product by 0.5 KG');
  assert.equal(spice.purchasePrice, 1400, 'Per-KG purchase cost should be 700 / 0.5 = 1400');
  assert.equal(res.purchase.items[0].originalQuantity, 500);
  assert.equal(res.purchase.items[0].originalUnit, 'Gram');
  assert.equal(res.purchase.items[0].baseQuantity, 0.5);
  assert.equal(res.purchase.items[0].lineTotal, 700);

  assert.equal(flour.currentStock, 120, '2 Bori (50KG variation) should increment stock by 100 KG');
  assert.equal(flour.purchasePrice, 120);
  assert.equal(res.purchase.items[1].lineTotal, 12000);
  assert.equal(res.purchase.total, 12700);
});

test('6. Unknown Bori/Peti conversion and unresolved purchase price require manual confirmation (never retail sellingPrice fallback)', async () => {
  const existingId = new mongoose.Types.ObjectId();
  harness.state.products.push({
    _id: existingId,
    productId: 10,
    name: 'Cooking Oil',
    purchasePrice: 480,
    sellingPrice: 540,
    pricePerUnit: 540,
    currentStock: 12,
    unit: 'Liter',
    unitType: 'weight',
    variations: [{ name: '1 Liter', unit: 'Liter', multiplier: 1, price: 540, isActive: true }],
    isArchived: false,
  });

  // 6a. AI enrichment in purchase mode must NOT fill retail sellingPrice (540) when invoice unitPrice is 0
  const enriched = enrichParsedInvoiceItems(
    [{ productName: 'Cooking Oil', quantity: 2, unit: 'Peti', unitPrice: 0, lineTotal: 0 }],
    harness.state.products,
    { mode: 'purchase' }
  );
  assert.equal(enriched[0].isPriceUnresolved, true);
  assert.equal(enriched[0].unitPrice, null, 'Must never fill retail sellingPrice as purchase cost');
  assert.equal(enriched[0].isRateListPriceApplied, false);
  assert.equal(enriched[0].needsConversionConfirmation, true, 'Peti into Liter product without variation needs confirmation');

  // 6b. Unknown Bori on existing KG product without Bori variation must reject
  const sugarId = new mongoose.Types.ObjectId();
  harness.state.products.push({
    _id: sugarId,
    productId: 11,
    name: 'Brown Sugar',
    purchasePrice: 140,
    sellingPrice: 170,
    currentStock: 5,
    unit: 'KG',
    unitType: 'weight',
    variations: [{ name: '1 KG', unit: 'KG', multiplier: 1, price: 170, isActive: true }],
    isArchived: false,
  });

  await assert.rejects(
    () =>
      confirmPurchaseTransaction({
        payload: {
          idempotencyKey: 'idem-unknown-bori',
          supplierName: 'Mandi Dealer',
          items: [
            {
              matchedProductId: sugarId,
              productName: 'Brown Sugar',
              quantity: 2,
              unit: 'Bori',
              unitPrice: 7000,
            },
          ],
        },
        authUser: authOwner,
        source: 'ai_scan',
        connection: harness.connection,
      }),
    (err) => err instanceof PurchaseValidationError && err.requiresConfirmation === true && err.statusCode === 400
  );

  // 6c. Unknown Bori on genuinely new product without factor/confirmation must also reject
  await assert.rejects(
    () =>
      confirmPurchaseTransaction({
        payload: {
          idempotencyKey: 'idem-unknown-new-bori',
          supplierName: 'Mandi Dealer',
          items: [
            {
              productName: 'Daal Moong',
              quantity: 1,
              unit: 'Bori',
              unitPrice: 12000,
            },
          ],
        },
        authUser: authOwner,
        source: 'ai_scan',
        connection: harness.connection,
      }),
    (err) => err instanceof PurchaseValidationError && err.requiresConfirmation === true
  );

  // 6d. Unresolved purchase rate (null or unconfirmed 0) must reject
  await assert.rejects(
    () =>
      confirmPurchaseTransaction({
        payload: {
          idempotencyKey: 'idem-missing-rate',
          supplierName: 'Mandi Dealer',
          items: [
            {
              matchedProductId: sugarId,
              productName: 'Brown Sugar',
              quantity: 5,
              unit: 'KG',
              unitPrice: null,
            },
          ],
        },
        authUser: authOwner,
        source: 'ai_scan',
        connection: harness.connection,
      }),
    (err) => err instanceof PurchaseValidationError && err.requiresConfirmation === true
  );

  // Also test reconciling per-KG rate on a Gram line from OCR
  const reconciled = reconcileExtractedTransactionRate({
    quantity: 500,
    unit: 'Gram',
    extractedUnitPrice: 300,
    extractedLineTotal: 150,
  });
  assert.equal(reconciled.unitPrice, 0.3);
  assert.equal(reconciled.lineTotal, 150);
  assert.equal(reconciled.rateNormalizedFromBaseUnit, true);
  assert.equal(calculateTransactionLineTotal(500, 0.3), 150);
  assert.equal(normalizeUnitName('bori'), 'Bori');
  assert.equal(resolveNewProductConversion({ quantity: 2, invoiceUnit: 'Bori', requestedBaseUnit: 'KG', conversionFactor: 50, conversionConfirmed: true }).baseQuantity, 100);
});

test('7-9. purchaseDate, paidAmount (including 0), invoiceImageUrl, and Supplier count/monetary totals with escaped regex', async () => {
  const res1 = await confirmPurchaseTransaction({
    payload: {
      idempotencyKey: 'idem-sup-1',
      supplierName: 'Ali & Sons (Pvt) Ltd.',
      invoiceNumber: 'M-101',
      purchaseDate: '2026-11-15T00:00:00.000Z',
      items: [{ productName: 'Chana Daal', quantity: 10, unit: 'KG', unitPrice: 250 }],
      paidAmount: 0, // Explicitly unpaid! Must remain 0, not fallback to grandTotal
      paymentStatus: 'unpaid',
      invoiceImageUrl: 'https://cdn.example.com/inv-101.jpg',
    },
    authUser: authOwner,
    source: 'ai_scan',
    connection: harness.connection,
  });

  assert.equal(res1.status, 201);
  assert.equal(res1.purchase.purchaseDate.toISOString(), '2026-11-15T00:00:00.000Z');
  assert.equal(res1.purchase.paidAmount, 0);
  assert.equal(res1.purchase.paymentStatus, 'unpaid');
  assert.equal(res1.purchase.total, 2500);
  assert.equal(res1.purchase.grandTotal, 2500);
  assert.equal(res1.purchase.invoiceImageUrl, 'https://cdn.example.com/inv-101.jpg');

  // Second purchase from same regex-special-char supplier with partial payment via invoiceDate alias
  const res2 = await confirmPurchaseTransaction({
    payload: {
      idempotencyKey: 'idem-sup-2',
      supplierName: 'ali & sons (pvt) ltd.',
      invoiceNumber: 'M-102',
      invoiceDate: '2026-11-20',
      items: [{ productName: 'Chana Daal', quantity: 4, unit: 'KG', unitPrice: 250 }],
      paidAmount: 400,
    },
    authUser: authOwner,
    source: 'ai_scan',
    connection: harness.connection,
  });

  assert.equal(res2.status, 201);
  assert.equal(res2.purchase.purchaseDate.toISOString().slice(0, 10), '2026-11-20');
  assert.equal(res2.purchase.paidAmount, 400);
  assert.equal(res2.purchase.paymentStatus, 'partial');

  assert.equal(harness.state.suppliers.length, 1, 'Case-insensitive regex-escaped match should reuse single Supplier');
  const sup = harness.state.suppliers[0];
  assert.equal(sup.totalPurchases, 2, 'Supplier totalPurchases must be bill count (2)');
  assert.equal(sup.totalAmount, 3500, 'Supplier totalAmount must be monetary sum (2500 + 1000)');
  assert.equal(sup.balance, 3100, 'Supplier unpaid balance must be 2500 + 600 = 3100');
});

test('10. Idempotency prevents duplicate purchases/stock on replay & concurrency while allowing separate invoices', async () => {
  const flourId = new mongoose.Types.ObjectId();
  harness.state.products.push({
    _id: flourId,
    productId: 50,
    name: 'Chakki Atta',
    purchasePrice: 120,
    sellingPrice: 140,
    currentStock: 10,
    unit: 'KG',
    unitType: 'weight',
    variations: [{ name: '1 KG', unit: 'KG', multiplier: 1, price: 140, isActive: true }],
    isArchived: false,
  });

  const payload = {
    idempotencyKey: 'idem-double-click-key',
    supplierName: 'Millers Corp',
    invoiceNumber: '', // Supplier omitted invoice number
    items: [{ matchedProductId: flourId, productName: 'Chakki Atta', quantity: 5, unit: 'KG', unitPrice: 125 }],
  };

  // Simultaneous concurrent requests with same idempotencyKey
  const [r1, r2] = await Promise.all([
    confirmPurchaseTransaction({ payload, authUser: authOwner, source: 'ai_scan', connection: harness.connection }),
    confirmPurchaseTransaction({ payload, authUser: authOwner, source: 'ai_scan', connection: harness.connection }),
  ]);

  // Replay after completion
  const r3 = await confirmPurchaseTransaction({
    payload,
    authUser: authOwner,
    source: 'ai_scan',
    connection: harness.connection,
  });

  assert.equal(harness.state.purchases.length, 1);
  assert.equal(harness.state.products[0].currentStock, 15, 'Stock must only be incremented once');
  assert.equal(harness.state.suppliers[0].totalPurchases, 1);
  assert.ok([r1, r2].some((r) => r.status === 201 && !r.deduplicated));
  assert.equal(r3.status, 200);
  assert.equal(r3.deduplicated, true);

  // Separate legitimate invoice with NEW idempotencyKey even if supplier reused/omitted invoiceNumber
  const r4 = await confirmPurchaseTransaction({
    payload: { ...payload, idempotencyKey: 'idem-legit-second-invoice' },
    authUser: authOwner,
    source: 'ai_scan',
    connection: harness.connection,
  });
  assert.equal(r4.status, 201);
  assert.equal(r4.deduplicated, false);
  assert.equal(harness.state.purchases.length, 2);
  assert.equal(harness.state.products[0].currentStock, 20);
});

test('11. Failure midway rolls back completely and standalone DB rejects without simulating transaction', async () => {
  const p1Id = new mongoose.Types.ObjectId();
  const p2Id = new mongoose.Types.ObjectId();
  harness.state.products.push(
    {
      _id: p1Id,
      productId: 201,
      name: 'Item One',
      purchasePrice: 100,
      sellingPrice: 120,
      currentStock: 10,
      unit: 'KG',
      unitType: 'weight',
      variations: [{ name: '1 KG', unit: 'KG', multiplier: 1, price: 120, isActive: true }],
      isArchived: false,
    },
    {
      _id: p2Id,
      productId: 202,
      name: 'Item Two',
      purchasePrice: 200,
      sellingPrice: 240,
      currentStock: 5,
      unit: 'KG',
      unitType: 'weight',
      variations: [{ name: '1 KG', unit: 'KG', multiplier: 1, price: 240, isActive: true }],
      isArchived: false,
    }
  );

  // Force failure on 2nd StockMovement write (after Supplier upsert + Item One stock update)
  harness.failOnStockMovementAttempt(2);

  await assert.rejects(
    () =>
      confirmPurchaseTransaction({
        payload: {
          idempotencyKey: 'idem-rollback-test',
          supplierName: 'Rollback Supplier',
          items: [
            { matchedProductId: p1Id, productName: 'Item One', quantity: 5, unit: 'KG', unitPrice: 110 },
            { matchedProductId: p2Id, productName: 'Item Two', quantity: 3, unit: 'KG', unitPrice: 210 },
          ],
        },
        authUser: authOwner,
        source: 'ai_scan',
        connection: harness.connection,
      }),
    /Simulated mid-transaction database write failure/
  );

  // Verify 100% rollback across all collections
  assert.equal(harness.state.products[0].currentStock, 10, 'Item One stock must roll back to 10');
  assert.equal(harness.state.products[0].purchasePrice, 100, 'Item One price must roll back to 100');
  assert.equal(harness.state.products[1].currentStock, 5, 'Item Two stock must remain 5');
  assert.equal(harness.state.suppliers.length, 0, 'Supplier insert must roll back');
  assert.equal(harness.state.stockmovements.length, 0, 'StockMovements must roll back');
  assert.equal(harness.state.purchases.length, 0, 'Purchase must not be persisted');
  assert.equal(harness.state.auditlogs.length, 0, 'AuditLog must roll back');

  // Verify standalone DB refuses transaction instead of simulating success
  harness.setTopology('Single');
  const support = await checkTransactionSupport(harness.connection);
  assert.equal(support.supported, false);

  await assert.rejects(
    () => runInTransaction(async () => 'should-not-run', { connection: harness.connection }),
    (err) => err instanceof TransactionUnsupportedError && err.statusCode === 503
  );
});

test('12. Manual purchases continue working (reusing exact existing product without duplicates + creating new product)', async () => {
  const existingSoapId = new mongoose.Types.ObjectId();
  harness.state.products.push({
    _id: existingSoapId,
    productId: 300,
    name: 'Lux Soap',
    category: 'Soaps & Detergents',
    purchasePrice: 80,
    sellingPrice: 100,
    currentStock: 12,
    unit: 'Piece',
    unitType: 'piece',
    variations: [{ name: '1 Piece', unit: 'Piece', multiplier: 1, price: 100, isActive: true }],
    isArchived: false,
  });

  // Manual purchase UI submits productName without matchedProductId
  const res = await confirmPurchaseTransaction({
    payload: {
      idempotencyKey: 'idem-manual-001',
      supplierName: 'Haji Traders',
      invoiceNumber: 'MAN-404',
      purchaseDate: '2026-12-02',
      items: [
        {
          productName: 'lux soap', // case-insensitive match to existing product
          quantity: 2,
          unit: 'Dozen', // 2 Dozen = 24 Pieces
          unitPrice: 960, // 960/Dozen = 80/Piece
          lineTotal: 1920,
        },
        {
          productName: 'National Haldi 50g',
          quantity: 10,
          unit: 'Packet',
          unitPrice: 45,
          lineTotal: 450,
        },
      ],
      subtotal: 2370,
      total: 2370,
    },
    authUser: authOwner,
    source: 'manual',
    connection: harness.connection,
  });

  assert.equal(res.status, 201);
  assert.equal(res.purchase.source, 'manual');
  assert.equal(harness.state.products.length, 2, 'Manual purchase must reuse existing Lux Soap without duplicating');

  const soap = harness.state.products.find((p) => String(p._id) === String(existingSoapId));
  assert.equal(soap.currentStock, 36, '12 + 2 Dozen (24 Pieces) = 36 Pieces');

  const haldi = harness.state.products.find((p) => p.name === 'National Haldi 50g');
  assert.ok(haldi);
  assert.equal(haldi.productId, 301);
  assert.equal(haldi.unitType, 'piece');
  assert.equal(haldi.currentStock, 10);
  assert.equal(haldi.purchasePrice, 45);
  assert.equal(String(res.purchase.items[0].product), String(existingSoapId));
  assert.equal(String(res.purchase.items[1].product), String(haldi._id));
});
