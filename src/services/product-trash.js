import { audit, transaction } from '../db.js';
import { requireThat } from '../domain.js';
import { Customer, InventoryBatch, Notification, Product, Purchase, Sale } from '../models.js';
import { GenerationJob } from '../models/generation-job.js';

const retentionMs = 30 * 86400000;

async function hasBillingHistory(id, session) {
  return Boolean(await Sale.exists({ 'items.product': id }).session(session) ||
    await Purchase.exists({ 'lines.product': id }).session(session));
}

export async function trashProduct(id, actor, now = new Date()) {
  await transaction(async session => {
    const row = await Product.findById(id).session(session);
    requireThat(row, 404, 'Product not found.');
    if (row.deletedAt) return;
    requireThat(!await hasBillingHistory(row._id, session), 409,
      'This product has sales or purchase history. Archive it to keep invoices, returns and stock records available.');
    row.statusBeforeDelete = row.status;
    row.status = 'archived';
    row.deletedAt = now;
    row.deletedBy = actor;
    row.purgeAt = new Date(+now + retentionMs);
    await row.save({ session });
    await audit(actor, 'trash', 'product', row.id, { name: row.name, sku: row.sku, purgeAt: row.purgeAt }, session);
  });
}

export async function restoreProduct(id, actor) {
  await transaction(async session => {
    const row = await Product.findById(id).session(session);
    requireThat(row, 404, 'Product not found.');
    if (!row.deletedAt) return;
    row.status = row.statusBeforeDelete || 'archived';
    row.deletedAt = row.deletedBy = row.purgeAt = row.statusBeforeDelete = undefined;
    await row.save({ session });
    await audit(actor, 'restore', 'product', row.id, { name: row.name, sku: row.sku }, session);
  });
}

export async function purgeExpiredProducts(now = new Date()) {
  const due = { status: 'archived', deletedAt: { $type: 'date', $lte: new Date(+now - retentionMs) },
    purgeAt: { $type: 'date', $lte: now }, deletedBy: { $type: 'objectId' } };
  const expired = await Product.find(due).sort({ purgeAt: 1 }).select('_id').limit(25).lean();
  for (const { _id } of expired) {
    await transaction(async session => {
      const row = await Product.findOne({ ...due, _id }).session(session);
      if (!row) return;
      if (await hasBillingHistory(row._id, session)) {
        row.purgeAt = undefined;
        await row.save({ session });
        await audit(row.deletedBy, 'retain-billing-history', 'product', row.id, { sku: row.sku, name: row.name }, session);
        return;
      }
      await InventoryBatch.deleteMany({ product: row._id }).session(session);
      await GenerationJob.deleteMany({ product: row._id }).session(session);
      await Notification.updateMany({ productId: row._id }, { $unset: { productId: '' } }, { session });
      await Customer.updateMany({ $or: [ { favourites: row._id }, { shoppingList: row._id }, { recentlyViewed: row._id },
        { 'shoppingItems.product': row._id } ] }, { $pull: { favourites: row._id, shoppingList: row._id,
        recentlyViewed: row._id, shoppingItems: { product: row._id } } }, { session });
      await Product.deleteOne({ _id: row._id }).session(session);
      await audit(row.deletedBy, 'purge', 'product', row.id, { sku: row.sku, name: row.name }, session);
    });
  }
}
