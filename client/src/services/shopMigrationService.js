import ShopProfile from '../models/ShopProfile.js';
import User from '../models/User.js';
import Product from '../models/Product.js';
import Purchase from '../models/Purchase.js';
import Supplier from '../models/Supplier.js';
import Sale from '../models/Sale.js';
import Customer from '../models/Customer.js';
import StockMovement from '../models/StockMovement.js';
import Expense from '../models/Expense.js';
import Category from '../models/Category.js';
import RateListUpload from '../models/RateListUpload.js';
import AuditLog from '../models/AuditLog.js';
import { runInTransaction } from '../lib/dbTransaction.js';

const BUSINESS_MODELS = [
  ['products', Product],
  ['purchases', Purchase],
  ['suppliers', Supplier],
  ['sales', Sale],
  ['customers', Customer],
  ['stockmovements', StockMovement],
  ['expenses', Expense],
  ['categories', Category],
  ['ratelistuploads', RateListUpload],
  ['auditlogs', AuditLog],
];

/**
 * Inspect existing shop profiles, owner users, and unscoped records.
 * Stops safely and reports a precise blocker if historical ownership cannot be determined unambiguously.
 */
export async function planShopIsolationMigration({ dryRun = true } = {}) {
  const [shops, owners, usersWithoutShop] = await Promise.all([
    ShopProfile.find().lean(),
    User.find({ role: 'owner' }).select('_id username shopId').lean(),
    User.countDocuments({ $or: [{ shopId: null }, { shopId: { $exists: false } }] }),
  ]);

  const missingFilter = { $or: [{ shopId: null }, { shopId: { $exists: false } }] };
  const unscopedCounts = {};
  let totalUnscoped = 0;

  for (const [name, Model] of BUSINESS_MODELS) {
    const count = await Model.countDocuments(missingFilter);
    unscopedCounts[name] = count;
    totalUnscoped += count;
  }

  let canSafelyMigrate = true;
  let blocker = null;

  if (shops.length === 0) {
    canSafelyMigrate = false;
    blocker = 'No ShopProfile record exists; cannot infer shopId for historical records.';
  } else if (shops.length > 1) {
    canSafelyMigrate = false;
    blocker = `Found ${shops.length} ShopProfile records; historical ownership of unscoped records is ambiguous. Manual mapping required.`;
  } else if (owners.length > 1) {
    const distinctShops = new Set(owners.map((o) => String(o.shopId || 'none')));
    if (distinctShops.size > 1) {
      canSafelyMigrate = false;
      blocker = `Found ${owners.length} owner users pointing to multiple shops; refusing to guess historical record ownership.`;
    }
  }

  const targetShop = canSafelyMigrate ? shops[0] : null;

  const plan = {
    dryRun,
    canSafelyMigrate,
    blocker,
    shopCount: shops.length,
    ownerCount: owners.length,
    targetShopId: targetShop ? String(targetShop._id) : null,
    usersWithoutShop,
    unscopedCounts,
    totalUnscopedRecords: totalUnscoped,
    applied: false,
  };

  if (dryRun || !canSafelyMigrate || !targetShop) {
    return plan;
  }

  // Apply inside MongoDB transaction when unambiguous single shop is verified
  const { result, transactionUsed } = await runInTransaction(async (session) => {
    const modifiedCounts = {};
    const userUpdate = await User.updateMany(
      missingFilter,
      { $set: { shopId: targetShop._id } },
      { session }
    );
    modifiedCounts.users = userUpdate.modifiedCount || 0;

    for (const [name, Model] of BUSINESS_MODELS) {
      const upd = await Model.updateMany(
        missingFilter,
        { $set: { shopId: targetShop._id } },
        { session }
      );
      modifiedCounts[name] = upd.modifiedCount || 0;
    }

    await AuditLog.create(
      [
        {
          action: 'SHOP_ISOLATION_MIGRATION',
          entityType: 'Profile',
          entityId: String(targetShop._id),
          shopId: targetShop._id,
          changes: { modifiedCounts },
          performedBy: 'system-migration',
        },
      ],
      { session }
    );

    return { modifiedCounts };
  });

  return {
    ...plan,
    applied: true,
    transactionUsed,
    modifiedCounts: result.modifiedCounts,
  };
}
