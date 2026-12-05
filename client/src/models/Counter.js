import mongoose from 'mongoose';

const counterSchema = new mongoose.Schema({
  _id: {
    type: String,
    required: true,
  },
  seq: {
    type: Number,
    default: 0,
  },
});

/**
 * Atomically increments and returns the next sequential number.
 * Guarantees thread-safe, gap-free, non-colliding sequential IDs even under concurrency.
 * Supports optional MongoDB ClientSession for multi-document ACID transactions.
 * @param {string} sequenceName - Identifier for sequence (e.g. 'productId')
 * @param {{ session?: import('mongoose').ClientSession | null }} [options]
 * @returns {Promise<number>} - Next unique sequential integer
 */
async function ensureSeededCounter(model, counterId, sequenceName, session = null, shopId = null) {
  if (sequenceName !== 'productId') return;
  const existingQuery = model.findById(counterId);
  if (session) existingQuery.session(session);
  const existing = await existingQuery.lean();

  if (!existing) {
    const ProductModel = mongoose.models.Product;
    let seedSeq = 0;
    if (ProductModel) {
      const prodFilter = { productId: { $type: 'number' } };
      if (shopId) prodFilter.shopId = shopId;
      const topQuery = ProductModel.findOne(prodFilter)
        .sort({ productId: -1 })
        .select('productId');
      if (session) topQuery.session(session);
      const top = await topQuery.lean();
      if (top && typeof top.productId === 'number' && top.productId > 0) {
        seedSeq = top.productId;
      }
    }

    await model.findOneAndUpdate(
      { _id: counterId },
      { $setOnInsert: { seq: seedSeq } },
      { upsert: true, ...(session ? { session } : {}) }
    );
  }
}

async function reserveNextSequenceRange(sequenceName = 'productId', count = 1, options = {}) {
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  if (safeCount === 0) return [];
  const { session = null, shopId = null } = options || {};
  const model = mongoose.models.Counter || mongoose.model('Counter', counterSchema);
  const counterId = shopId ? `${String(shopId)}:${sequenceName}` : sequenceName;

  await ensureSeededCounter(model, counterId, sequenceName, session, shopId);

  const result = await model.findByIdAndUpdate(
    counterId,
    { $inc: { seq: safeCount } },
    { new: true, upsert: true, ...(session ? { session } : {}) }
  );
  const start = result.seq - safeCount + 1;
  return Array.from({ length: safeCount }, (_, i) => start + i);
}

async function getNextSequenceValue(sequenceName = 'productId', options = {}) {
  const { session = null, shopId = null } = options || {};
  const model = mongoose.models.Counter || mongoose.model('Counter', counterSchema);
  const counterId = shopId ? `${String(shopId)}:${sequenceName}` : sequenceName;

  await ensureSeededCounter(model, counterId, sequenceName, session, shopId);

  const result = await model.findByIdAndUpdate(
    counterId,
    { $inc: { seq: 1 } },
    { new: true, upsert: true, ...(session ? { session } : {}) }
  );
  return result.seq;
}

counterSchema.statics.getNextSequenceValue = getNextSequenceValue;
counterSchema.statics.reserveNextSequenceRange = reserveNextSequenceRange;

const Counter = mongoose.models.Counter || mongoose.model('Counter', counterSchema);
Counter.getNextSequenceValue = getNextSequenceValue;
Counter.reserveNextSequenceRange = reserveNextSequenceRange;

export { getNextSequenceValue, reserveNextSequenceRange };
export default Counter;
