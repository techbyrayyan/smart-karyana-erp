/**
 * Safe Shop-Isolation Migration Script (Dry-Run by Default)
 *
 * Usage:
 *   node client/scripts/migrate-shop-isolation.mjs           # Dry-run inspection only
 *   node client/scripts/migrate-shop-isolation.mjs --apply   # Apply only when unambiguous single shop exists
 */
import connectDB from '../src/lib/db.js';
import { planShopIsolationMigration } from '../src/services/shopMigrationService.js';
import mongoose from 'mongoose';

async function main() {
  const apply = process.argv.includes('--apply');
  await connectDB();
  const report = await planShopIsolationMigration({ dryRun: !apply });
  console.log(JSON.stringify(report, null, 2));
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error('Migration failed:', err.message);
  process.exit(1);
});
