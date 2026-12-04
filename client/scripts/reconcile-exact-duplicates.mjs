/**
 * Transactional automatic reconciliation for strictly identical duplicate products
 * (same normalized concept/name, brand, variant, packSize, and base unit).
 * Preserves all historical Purchase, Sale, and StockMovement links without deleting data.
 *
 * Usage:
 *   node client/scripts/reconcile-exact-duplicates.mjs           # Dry-run report only
 *   node client/scripts/reconcile-exact-duplicates.mjs --apply   # Reconcile exact duplicate groups cleanly
 */
import path from 'node:path';
import fs from 'node:fs';
import mongoose from 'mongoose';
import connectDB from '../src/lib/db.js';
import { auditDuplicateProducts, reconcileDuplicateProducts } from '../src/services/reconciliationService.js';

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

  const apply = process.argv.includes('--apply');
  await connectDB();

  const audit = await auditDuplicateProducts();
  const exactGroups = audit.exactDuplicateGroups || [];

  if (!apply) {
    console.log(
      JSON.stringify({
        dryRun: true,
        scannedCount: audit.scannedCount,
        exactDuplicateGroupCount: audit.exactDuplicateGroupCount,
        ambiguousGroupCount: audit.ambiguousGroupCount,
        groups: exactGroups.map((g) => ({
          name: g.candidates?.[0]?.name,
          count: g.candidates?.length || 0,
          totalCombinedStock: g.totalCombinedStock,
        })),
      })
    );
    await mongoose.disconnect();
    return;
  }

  let groupsMerged = 0;
  let duplicatesConsolidated = 0;

  for (const grp of exactGroups) {
    const canonicalId = grp.suggestedCanonicalId;
    const dupIds = (grp.candidates || [])
      .filter((c) => String(c._id) !== String(canonicalId))
      .map((c) => c._id);
    if (!canonicalId || dupIds.length === 0) continue;

    await reconcileDuplicateProducts({
      canonicalProductId: canonicalId,
      duplicateProductIds: dupIds,
      dryRun: false,
      authUser: { username: 'auto-reconcile' },
    });
    groupsMerged += 1;
    duplicatesConsolidated += dupIds.length;
  }

  const postAudit = await auditDuplicateProducts();
  console.log(
    JSON.stringify({
      dryRun: false,
      groupsMerged,
      duplicatesConsolidated,
      remainingExactDuplicateGroups: postAudit.exactDuplicateGroupCount,
      remainingActiveProducts: postAudit.scannedCount,
    })
  );

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error('Reconcile exact duplicates failed:', err.message);
  process.exit(1);
});
