import { Expense, InventoryBatch, InventoryMovement, Product, StoreSettings } from '../models.js';
import { audit, transaction } from '../db.js';
import { requireThat, sellableFilter } from '../domain.js';
import { addStock, removeStock } from './stock-movements.js';
import { document } from '../utils/record.js';

export async function readInventory(product) {
  const filter = product ? { product } : {};
  const [batches, movements, settings, products] = await Promise.all([
    InventoryBatch.find(filter).sort({ createdAt: -1 }).limit(100).populate('product','name sku unit').lean(),
    InventoryMovement.find(filter).sort({ createdAt: -1 }).limit(100).populate('product','name sku unit').lean(),
    StoreSettings.findOne({ key: 'store' }).lean(),
    Product.find({ status: 'active', ...(product && { _id: product }) }).select('name sku quantity threshold unit multiUnitEnabled sealedPackTracking sellingUnits').lean(),
  ]);
  const available = await InventoryBatch.aggregate([
    { $match: { product: { $in: products.map(product => product._id) }, ...sellableFilter() } },
    { $group: { _id: '$product', quantity: { $sum: '$quantity' } } },
  ]);
  const stock = new Map(available.map(batch => [String(batch._id), batch.quantity]));
  const reorder = products.flatMap(product => {
    const available = stock.get(String(product._id)) || 0;
    return available <= product.threshold ? [{ ...product, available, suggested: Math.max(1000, product.threshold * settings.reorderMultiplier - available) }] : [];
  });
  return { batches, movements, reorder };
}

export async function recordMovement(line,actor) {
  return transaction(async session => {
    const product = await document(Product, line.product, session, 'Product');
    const inbound = ['stock-in','opening'].includes(line.type) || (line.type === 'adjustment' && line.direction === 'in');
    requireThat(line.type !== 'opening' || product.quantity === 0, 409, 'Opening stock is only available for empty inventory.');
    const context = { type: line.type, reason: line.reason, actor: actor, session };
    const result = await (inbound ? addStock : removeStock)(product, line, context);
    if (['damage','expiry'].includes(line.type) && result.cost > 0) {
      await Expense.create([{ description:product.name + ' · ' + line.reason,category:'Inventory write-off',amount:result.cost,date:new Date(),actor:actor }],{session});
    }
    await audit(actor, line.type, 'inventory', product.id, { quantity: line.quantity, sellUnit: line.sellUnit || '', variant: line.variant, reason: line.reason }, session);
    return result;
  });
}
