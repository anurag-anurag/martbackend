import { InventoryBatch, InventoryMovement } from '../models.js';
import { reportFailure } from '../utils/operational-log.js';
import { lineCost, publicId, prorate, requireThat, sellableFilter } from '../domain.js';
import { stockAlerts } from '../notifications.js';

export const afterStock = (req, ids) => stockAlerts(req.app.get('io'), ids).catch(reportFailure('stock notifications'));

export function validateUnit(product, quantity, variant) {
  requireThat(!variant || product.variants.some(item => item.key === variant), 422, 'Variant does not exist for ' + product.name + '.');
  if (['piece','box','packet','dozen'].includes(product.unit)) requireThat(quantity % 1000 === 0, 422, product.name + ' requires a whole quantity.');
}

async function movement(product, line, batch, delta, cost, context) {
  await InventoryMovement.create([{
    product: product.id, batch: batch.id, variant: line.variant, type: context.type, delta, quantityAfter: product.quantity,
    cost, actor: context.actor, reference: context.reference, reason: context.reason,
  }], { session: context.session });
}

function updateAverage(product) {
  if (product.quantity) product.purchasePrice = prorate(product.stockValue, 1000, product.quantity);
}

export async function addStock(product, line, context) {
  validateUnit(product, line.quantity, line.variant);
  requireThat(!line.manufacturedAt || !line.expiresAt || line.manufacturedAt < line.expiresAt, 422, 'Expiry must be on or after manufacturing date.');
  const cost = lineCost(line.unitCost ?? product.purchasePrice, line.quantity);
  const [batch] = await InventoryBatch.create([{
    product: product.id, variant: line.variant, code: line.batch || publicId(), manufacturedAt: line.manufacturedAt, expiresAt: line.expiresAt,
    quantity: line.quantity, supplier: context.supplier, purchase: context.purchase,
  }], { session: context.session });
  product.quantity += line.quantity;
  product.stockValue += cost;
  updateAverage(product);
  await product.save({ session: context.session });
  await movement(product, line, batch, line.quantity, cost, context);
  return batch;
}

export async function removeStock(product, line, context) {
  validateUnit(product, line.quantity, line.variant);
  requireThat(product.quantity >= line.quantity, 409, 'Insufficient inventory for ' + product.name + '.');
  const eligible = { product: product.id, variant: line.variant, quantity: { $gt: 0 } };
  if (context.type === 'sale') Object.assign(eligible, sellableFilter());
  if (context.type === 'expiry') eligible.expiresAt = { $ne: null, $lte: new Date() };
  if (line.batchId) eligible._id = line.batchId;
  const batches = await InventoryBatch.find(eligible).sort({ expiresAt: 1, createdAt: 1 }).session(context.session);
  batches.sort((a, b) => (a.expiresAt ? +a.expiresAt : Infinity) - (b.expiresAt ? +b.expiresAt : Infinity));
  requireThat(batches.reduce((sum, batch) => sum + batch.quantity, 0) >= line.quantity, 409, 'Insufficient eligible stock for ' + product.name + '.');
  let remaining = line.quantity;
  let cost = 0;
  const allocations = [];
  for (const batch of batches) {
    if (!remaining) break;
    const count = Math.min(remaining, batch.quantity);
    const usedCost = prorate(product.stockValue, count, product.quantity);
    batch.quantity -= count;
    product.quantity -= count;
    product.stockValue -= usedCost;
    remaining -= count;
    cost += usedCost;
    await batch.save({ session: context.session });
    await movement(product, line, batch, -count, usedCost, context);
    allocations.push({ batch: batch.id, quantity: count });
  }
  updateAverage(product);
  if (context.type === 'sale') product.sold += line.quantity;
  await product.save({ session: context.session });
  return { cost, allocations };
}

export async function restoreStock(product, item, count, cost, context) {
  let remaining = count;
  let restored = 0;
  let priorCost = 0;
  for (const allocation of item.allocations) {
    if (!remaining) break;
    const quantity = Math.min(remaining, allocation.quantity - allocation.returned);
    if (!quantity) continue;
    const batch = await InventoryBatch.findById(allocation.batch).session(context.session);
    requireThat(batch, 409, 'Original stock batch is unavailable.');
    batch.quantity += quantity;
    allocation.returned += quantity;
    remaining -= quantity;
    restored += quantity;
    const nextCost = prorate(cost, restored, count);
    product.quantity += quantity;
    product.stockValue += nextCost - priorCost;
    await batch.save({ session: context.session });
    await movement(product, item, batch, quantity, nextCost - priorCost, context);
    priorCost = nextCost;
  }
  requireThat(remaining === 0, 409, 'Return does not match the original stock allocations.');
  product.sold -= count;
  updateAverage(product);
  await product.save({ session: context.session });
}
