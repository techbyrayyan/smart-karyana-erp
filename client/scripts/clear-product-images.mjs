/**
 * Non-destructive cleanup script: removes `productImage` field/paths
 * from existing Product documents without modifying or deleting any product,
 * stock, pricing, purchase, or sale records.
 *
 * Usage:
 *   node --env-file=client/.env.local client/scripts/clear-product-images.mjs
 */
import path from 'node:path';
import fs from 'node:fs';
import mongoose from 'mongoose';
import connectDB from '../src/lib/db.js';
import Product from '../src/models/Product.js';

async function main() {
  if (!process.env.MONGO_URI) {
    const envPath = path.resolve(process.cwd(), 'client/.env.local');
    if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
      process.loadEnvFile(envPath);
    } else {
      const localPath = path.resolve(process.cwd(), '.env.local');
      if (fs.existsSync(localPath) && typeof process.loadEnvFile === 'function') {
        process.loadEnvFile(localPath);
      }
    }
  }

  await connectDB();

  const res = await Product.collection.updateMany(
    { productImage: { $exists: true } },
    { $unset: { productImage: '' } }
  );

  console.log(
    JSON.stringify({
      success: true,
      matchedCount: res.matchedCount || 0,
      modifiedCount: res.modifiedCount || 0,
    })
  );

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error('Clear product images failed:', err.message);
  process.exit(1);
});
