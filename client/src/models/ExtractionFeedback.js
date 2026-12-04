import mongoose from 'mongoose';

/**
 * Stores shopkeeper corrections to AI-extracted invoices for offline prompt evaluation
 * and benchmarking. Note: saving examples does NOT automatically train the AI model.
 */
const extractionFeedbackSchema = new mongoose.Schema(
  {
    shopId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'ShopProfile',
      default: null,
      index: true,
    },
    purchaseId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Purchase',
      default: null,
    },
    originalText: {
      type: String,
      default: '',
    },
    aiResult: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    correctedResult: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    language: {
      type: String,
      default: 'mixed',
    },
    documentType: {
      type: String,
      default: 'invoice',
    },
    modelVersion: {
      type: String,
      default: '',
    },
    recordedBy: {
      type: String,
      default: '',
    },
  },
  { timestamps: true }
);

extractionFeedbackSchema.index({ createdAt: -1 });

const ExtractionFeedback =
  mongoose.models.ExtractionFeedback ||
  mongoose.model('ExtractionFeedback', extractionFeedbackSchema);

export default ExtractionFeedback;
