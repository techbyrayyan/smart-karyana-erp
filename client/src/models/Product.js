import mongoose from 'mongoose';

const priceHistorySchema = new mongoose.Schema(
  {
    price: {
      type: Number,
      default: 0,
    },
    newPrice: {
      type: Number,
      default: 0,
    },
    previousPrice: {
      type: Number,
      default: 0,
    },
    purchasePrice: {
      type: Number,
      default: 0,
    },
    unit: {
      type: String,
      default: 'KG',
    },
    changedAt: {
      type: Date,
      default: Date.now,
    },
    source: {
      type: String,
      default: 'rate_list_update', // 'rate_list_upload' | 'manual_edit' | 'initial_creation'
    },
    notes: {
      type: String,
      default: '',
    },
    note: {
      type: String,
      default: '',
    },
  },
  { _id: true }
);

const variationSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    unit: {
      type: String,
      required: true,
      trim: true,
    },
    multiplier: {
      type: Number,
      required: true,
      default: 1, // Quantity of baseUnit this variation consumes. e.g., 500g = 0.5 of 1kg base unit.
    },
    price: {
      type: Number,
      required: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  { _id: true }
);

const productSchema = new mongoose.Schema(
  {
    productId: {
      type: Number,
      unique: true,
      sparse: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    nameUrdu: {
      type: String,
      trim: true,
      default: '',
    },
    variant: {
      type: String,
      trim: true,
      default: '',
    },
    brand: {
      type: String,
      trim: true,
      default: '',
    },
    packSize: {
      type: String,
      trim: true,
      default: '',
    },
    aliases: [
      {
        type: String,
        trim: true,
      },
    ],
    category: {
      type: String,
      default: 'General Kiryana',
      trim: true,
    },
    purchasePrice: {
      type: Number,
      required: true,
      default: 0,
    },
    sellingPrice: {
      type: Number,
      required: true,
      default: 0,
    },
    pricePerUnit: {
      type: Number,
      default: 0,
    },
    currentStock: {
      type: Number,
      required: true,
      default: 0,
    },
    unit: {
      type: String,
      required: true,
      default: 'KG', // Base unit: KG, Liter, Piece, Packet, Dozen, etc.
      trim: true,
    },
    unitType: {
      type: String,
      enum: ['weight', 'piece'],
      default: 'weight', // 'weight' for KG/Gram/Liter/ML, 'piece' for Piece/Packet/Dozen/Box
    },
    minStockAlert: {
      type: Number,
      default: 5,
    },
    variations: [variationSchema],
    priceHistory: [priceHistorySchema],
    stockStatus: {
      type: String,
      enum: ['in_stock', 'low_stock', 'out_of_stock', 'archived'],
      default: 'in_stock',
      index: true,
    },
    lastRateListUpdate: {
      type: Date,
      default: null,
    },
    isArchived: {
      type: Boolean,
      default: false,
    },
    isMerged: {
      type: Boolean,
      default: false,
    },
    mergedInto: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Product',
      default: null,
    },
    shopId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ShopProfile',
      default: null,
      index: true,
    },
  },
  { timestamps: true }
);

export function computeStockStatus({ currentStock = 0, minStockAlert = 5, isArchived = false, isMerged = false } = {}) {
  if (isArchived || isMerged) return 'archived';
  const stock = Number(currentStock) || 0;
  const minAlert = Number(minStockAlert);
  const threshold = Number.isFinite(minAlert) ? minAlert : 5;
  if (stock <= 0) return 'out_of_stock';
  if (stock <= threshold) return 'low_stock';
  return 'in_stock';
}

productSchema.index({ name: 'text', nameUrdu: 'text', category: 'text', variant: 'text', brand: 'text' });
productSchema.index({ currentStock: 1, minStockAlert: 1 });
productSchema.index({ isArchived: 1, isMerged: 1, stockStatus: 1 });
productSchema.index({ shopId: 1, isArchived: 1, isMerged: 1, currentStock: 1, updatedAt: -1 });
productSchema.index({ shopId: 1, isArchived: 1, isMerged: 1, productId: 1 });

// Ensure sellingPrice, pricePerUnit, variations, and stockStatus are always synchronized
productSchema.pre('save', async function () {
  const p = this.sellingPrice || this.pricePerUnit || this.salePrice || 0;
  if (!this.sellingPrice && p > 0) this.sellingPrice = p;
  if (!this.pricePerUnit && p > 0) this.pricePerUnit = p;
  if (!this.salePrice && p > 0) this.salePrice = p;

  if (!this.variations || this.variations.length === 0) {
    this.variations = [
      {
        name: `1 ${this.unit || 'KG'}`,
        unit: this.unit || 'KG',
        multiplier: 1,
        price: p,
        isActive: true,
      },
    ];
  } else if (p > 0 && (!this.variations[0].price || this.variations[0].price === 0)) {
    this.variations[0].price = p;
  }

  this.stockStatus = computeStockStatus({
    currentStock: this.currentStock,
    minStockAlert: this.minStockAlert,
    isArchived: this.isArchived,
    isMerged: this.isMerged,
  });
});

const Product = mongoose.models.Product || mongoose.model('Product', productSchema);
export default Product;
