import { divider, hasSeparateBaseSize, isWholeUnit, requiresVariantSelection, variantTypeLabel } from '../../Shared/pricing.mjs';
import { InventoryBatch, InventoryMovement, Product } from '../models.js';
import { audit, transaction } from '../db.js';
import { reportFailure } from '../utils/operational-log.js';
import { lineCost, publicId, prorate, requireThat, sellableFilter } from '../domain.js';
import { stockAlerts } from '../notifications.js';
import { document } from '../utils/record.js';

export const afterStock = (req, ids) => stockAlerts(req.app.get('io'), ids).catch(reportFailure('stock notifications'));

export function validateUnit(product, quantity, variant, sellUnit = '') {
  const matched = variant ? product.variants.find(item => item.key === variant) : null;
  requireThat(!variant || (matched && !matched.archived && matched.active !== false), 422, 'Selected ' + variantTypeLabel(product).toLowerCase() + ' does not exist or is archived for ' + product.name + '.');
  if (sellUnit) {
    const unit = (product.sellingUnits || []).find(item => item.key === sellUnit && item.active !== false);
    requireThat(unit, 422, 'Selling unit does not exist for ' + product.name + '.');
    if (isWholeUnit(unit.name)) requireThat(quantity % 1000 === 0, 422, product.name + ' (' + unit.name + ') requires a whole quantity.');
    return unit;
  }
  if (isWholeUnit(product.unit)) requireThat(quantity % 1000 === 0, 422, product.name + ' requires a whole quantity.');
  return null;
}

export function resolveLineUnit(product, line) {
  const unit = validateUnit(product, line.quantity, line.variant, line.sellUnit || '');
  if (unit) {
    const sellQuantity = line.quantity;
    const baseQuantity = divider(sellQuantity, unit.conversion, 1000);
    requireThat(baseQuantity > 0, 422, product.name + ' requires a positive quantity.');
    const packs = product.sealedPackTracking && sellQuantity % 1000 === 0
      ? [{ unitKey: unit.key, count: sellQuantity / 1000 }]
      : [];
    return { unit, sellUnit: unit.key, sellQuantity, baseQuantity, packs };
  }
  if (Array.isArray(line.packs) && line.packs.length) {
    let packBase = 0;
    const packs = [];
    for (const entry of line.packs) {
      if (!entry.count) continue;
      const packUnit = (product.sellingUnits || []).find(item => item.key === entry.unitKey && item.active !== false);
      requireThat(packUnit, 422, 'Selling unit ' + entry.unitKey + ' does not exist for ' + product.name + '.');
      packBase += entry.count * packUnit.conversion;
      packs.push({ unitKey: packUnit.key, count: entry.count });
    }
    const baseQuantity = packBase + (line.quantity || 0);
    requireThat(baseQuantity > 0, 422, product.name + ' requires a positive quantity.');
    return { unit: null, sellUnit: '', sellQuantity: baseQuantity, baseQuantity, packs };
  }
  return { unit: null, sellUnit: '', sellQuantity: line.quantity, baseQuantity: line.quantity, packs: [] };
}

function sealedBaseInBatch(batch, product) {
  const convs = new Map((product.sellingUnits || []).map(item => [item.key, item.conversion]));
  let total = 0;
  for (const pack of batch.packs || []) {
    total += (pack.count || 0) * (convs.get(pack.unitKey) || 0);
  }
  return total;
}

function clampBatchPacks(batch, product) {
  if (!batch.packs?.length) return;
  let sealed = sealedBaseInBatch(batch, product);
  if (sealed <= batch.quantity) return;
  const convs = new Map((product.sellingUnits || []).map(item => [item.key, item.conversion]));
  let excess = sealed - batch.quantity;
  for (const pack of batch.packs) {
    if (excess <= 0) break;
    const conv = convs.get(pack.unitKey) || 0;
    if (!conv || !pack.count) continue;
    const drop = Math.min(pack.count, Math.ceil(excess / conv));
    pack.count -= drop;
    excess -= drop * conv;
  }
  batch.packs = batch.packs.filter(pack => pack.count > 0);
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
  const resolved = resolveLineUnit(product, line);
  requireThat(!line.manufacturedAt || !line.expiresAt || line.manufacturedAt < line.expiresAt, 422, 'Expiry must be on or after manufacturing date.');
  const cost = line.unitCost !== undefined && resolved.sellUnit
    ? lineCost(line.unitCost, resolved.sellQuantity)
    : lineCost(line.unitCost ?? product.purchasePrice, resolved.baseQuantity);
  const variantKey = line.variant || '';
  const variantObj = variantKey ? product.variants?.find(v => v.key === variantKey) : null;
  const oldMrp = (variantObj?.mrp ?? product.mrp) || 0;
  const oldPrice = (variantObj?.price ?? product.price) || 0;
  const hasBatchMrpInput = Number.isSafeInteger(line.batchMrp) || Number.isSafeInteger(line.batchPrice);
  const mrpAction = line.mrpAction || 'fifo-new';
  let batchMrp = Number.isSafeInteger(line.batchMrp) && line.batchMrp > 0 ? line.batchMrp : undefined;
  let batchPrice = Number.isSafeInteger(line.batchPrice) && line.batchPrice >= 0 ? line.batchPrice : undefined;
  if (hasBatchMrpInput && mrpAction !== 'keep-old') {
    const rawMrp = batchMrp || oldMrp;
    const nextPrice = batchPrice !== undefined
      ? batchPrice
      : (rawMrp !== oldMrp && oldMrp > 0 && oldPrice > 0
        ? Math.min(rawMrp, divider(oldPrice, rawMrp, oldMrp))
        : (rawMrp || oldPrice));
    const nextMrp = Math.max(rawMrp || 0, nextPrice || 0);
    batchMrp = nextMrp > 0 ? nextMrp : undefined;
    batchPrice = nextPrice;
    const existingBatches = await InventoryBatch.find({
      product: product.id,
      variant: variantKey,
      quantity: { $gt: 0 },
      ...sellableFilter(),
    }).select('_id quantity mrp price').session(context.session).lean();
    const oldStockQty = existingBatches.reduce((sum, b) => sum + (b.quantity || 0), 0);
    const changed = (nextMrp > 0 && nextMrp !== oldMrp) || nextPrice !== oldPrice;
    if (changed) {
      if (mrpAction === 'fifo-new' && oldStockQty > 0) {
        const untaggedIds = existingBatches.filter(b => b.mrp == null && b.price == null).map(b => b._id);
        if (untaggedIds.length) {
          await InventoryBatch.updateMany(
            { _id: { $in: untaggedIds } },
            { $set: { ...(oldMrp > 0 ? { mrp: oldMrp } : {}), price: oldPrice } },
            { session: context.session },
          );
        }
        product.mrpUpdatedAt = new Date();
      } else {
        if (mrpAction === 'replace-all' && existingBatches.length) {
          await InventoryBatch.updateMany(
            { _id: { $in: existingBatches.map(b => b._id) } },
            { $set: { ...(batchMrp ? { mrp: batchMrp } : {}), price: batchPrice } },
            { session: context.session },
          );
        }
        if (variantObj) {
          if (batchMrp) variantObj.mrp = batchMrp;
          variantObj.price = batchPrice;
        } else {
          if (oldMrp > 0 && batchMrp && oldMrp !== batchMrp) product.previousMrp = oldMrp;
          if (batchMrp) product.mrp = batchMrp;
          product.price = batchPrice;
          if (product.pricingMode === 'selling') {
            product.discount = product.mrp > product.price && product.mrp > 0
              ? divider(product.mrp - product.price, 10000, product.mrp)
              : 0;
          }
          product.mrpUpdatedAt = new Date();
        }
      }
      context.mrpNotice = {
        mode: mrpAction === 'fifo-new' && oldStockQty > 0 ? 'fifo-new' : 'replace-all',
        productName: product.name,
        oldMrp: oldMrp || oldPrice,
        newMrp: batchMrp || batchPrice,
        newPrice: batchPrice,
        oldStockQty,
      };
    }
  } else if (mrpAction === 'keep-old' && (oldMrp > 0 || oldPrice > 0)) {
    batchMrp = oldMrp > 0 ? oldMrp : undefined;
    batchPrice = oldPrice;
  }
  const [batch] = await InventoryBatch.create([{
    product: product.id, variant: line.variant, code: line.batch || publicId(), manufacturedAt: line.manufacturedAt, expiresAt: line.expiresAt,
    quantity: resolved.baseQuantity,
    ...(batchMrp !== undefined ? { mrp: batchMrp } : {}),
    ...(batchPrice !== undefined ? { price: batchPrice } : {}),
    ...(resolved.packs.length && { packs: resolved.packs }),
    supplier: context.supplier, purchase: context.purchase,
  }], { session: context.session });
  product.quantity += resolved.baseQuantity;
  product.stockValue += cost;
  updateAverage(product);
  await product.save({ session: context.session });
  await movement(product, line, batch, resolved.baseQuantity, cost, context);
  return batch;
}

export async function removeStock(product, line, context) {
  const resolved = resolveLineUnit(product, line);
  requireThat(product.quantity >= resolved.baseQuantity, 409, 'Insufficient inventory for ' + product.name + '.');
  const eligible = { product: product.id, variant: line.variant, quantity: { $gt: 0 } };
  if (context.type === 'sale') Object.assign(eligible, sellableFilter());
  if (context.type === 'expiry') eligible.expiresAt = { $ne: null, $lte: new Date() };
  if (line.batchId) eligible._id = line.batchId;
  let stockVariant = line.variant || '';
  let batches = await InventoryBatch.find(eligible).sort({ expiresAt: 1, createdAt: 1 }).session(context.session);
  const matchedVariant = line.variant ? product.variants?.find(v => v.key === line.variant) : null;
  const productType = String(product.variantType || '').toLowerCase();
  const shadeFallbackAllowed = (!productType || productType === 'shade') && Boolean(matchedVariant?.color) && !(matchedVariant?.images?.length);
  if (
    context.type === 'sale' &&
    !line.batchId &&
    line.variant &&
    batches.length === 0 &&
    shadeFallbackAllowed &&
    !await InventoryBatch.exists({ product: product.id, variant: { $ne: '' }, quantity: { $gt: 0 }, ...sellableFilter() }).session(context.session)
  ) {
    stockVariant = '';
    batches = await InventoryBatch.find({ ...eligible, variant: '' }).sort({ expiresAt: 1, createdAt: 1 }).session(context.session);
  }
  if (
    context.type === 'sale' &&
    !line.batchId &&
    !line.variant &&
    batches.length === 0 &&
    !requiresVariantSelection(product) &&
    !hasSeparateBaseSize(product)
  ) {
    const activeVars = (product.variants || []).filter(v => !v.archived && v.active !== false);
    const activeKeys = activeVars.map(v => v.key);
    if (activeKeys.length) {
      const priority = new Map();
      activeVars.forEach((v, idx) => priority.set(v.key, v.isDefault ? -1 : idx));
      batches = await InventoryBatch.find({ ...eligible, variant: { $in: activeKeys } })
        .sort({ expiresAt: 1, createdAt: 1 })
        .session(context.session);
      batches.sort((a, b) =>
        ((a.expiresAt ? +a.expiresAt : Infinity) - (b.expiresAt ? +b.expiresAt : Infinity))
        || ((priority.get(a.variant) ?? 999) - (priority.get(b.variant) ?? 999))
        || (+a.createdAt - +b.createdAt),
      );
      if (batches.length) stockVariant = batches[0].variant || '';
    }
  }
  const stockLine = stockVariant === (line.variant || '') ? line : { ...line, variant: stockVariant };
  const movementLineFor = batch => (!line.variant && batch?.variant ? { ...line, variant: batch.variant } : stockLine);

  const sealedPackSale = product.sealedPackTracking === true && context.type === 'sale';
  let remaining = resolved.baseQuantity;
  let cost = 0;
  const allocations = [];

  if (sealedPackSale && resolved.sellUnit) {
    const packsNeeded = resolved.sellQuantity / 1000;
    const packCountOf = batch => batch.packs?.find(p => p.unitKey === resolved.sellUnit)?.count || 0;
    const availablePacks = batches.reduce((sum, batch) => sum + packCountOf(batch), 0);
    requireThat(availablePacks >= packsNeeded, 409, 'Insufficient sealed ' + resolved.unit.name + ' packs for ' + product.name + '.');
    let remainingPacks = packsNeeded;
    for (const batch of batches) {
      if (!remainingPacks) break;
      const availableInBatch = packCountOf(batch);
      if (!availableInBatch) continue;
      const takePacks = Math.min(remainingPacks, availableInBatch);
      const count = takePacks * resolved.unit.conversion;
      const usedCost = prorate(product.stockValue, count, product.quantity);
      const entry = batch.packs.find(p => p.unitKey === resolved.sellUnit);
      entry.count -= takePacks;
      batch.packs = batch.packs.filter(p => p.count > 0);
      batch.quantity -= count;
      product.quantity -= count;
      product.stockValue -= usedCost;
      remainingPacks -= takePacks;
      remaining -= count;
      cost += usedCost;
      await batch.save({ session: context.session });
      await movement(product, movementLineFor(batch), batch, -count, usedCost, context);
      allocations.push({ batch: batch.id, quantity: count });
    }
  } else if (sealedPackSale) {
    const looseInBatch = batch => Math.max(0, batch.quantity - sealedBaseInBatch(batch, product));
    const availableLoose = batches.reduce((sum, batch) => sum + looseInBatch(batch), 0);
    requireThat(availableLoose >= resolved.baseQuantity, 409, 'Insufficient loose stock for ' + product.name + '. Open a sealed pack first.');
    for (const batch of batches) {
      if (!remaining) break;
      const count = Math.min(remaining, looseInBatch(batch));
      if (!count) continue;
      const usedCost = prorate(product.stockValue, count, product.quantity);
      batch.quantity -= count;
      product.quantity -= count;
      product.stockValue -= usedCost;
      remaining -= count;
      cost += usedCost;
      await batch.save({ session: context.session });
      await movement(product, movementLineFor(batch), batch, -count, usedCost, context);
      allocations.push({ batch: batch.id, quantity: count });
    }
  } else {
    requireThat(batches.reduce((sum, batch) => sum + batch.quantity, 0) >= resolved.baseQuantity, 409, 'Insufficient eligible stock for ' + product.name + '.');
    for (const batch of batches) {
      if (!remaining) break;
      const count = Math.min(remaining, batch.quantity);
      const usedCost = prorate(product.stockValue, count, product.quantity);
      batch.quantity -= count;
      clampBatchPacks(batch, product);
      product.quantity -= count;
      product.stockValue -= usedCost;
      remaining -= count;
      cost += usedCost;
      await batch.save({ session: context.session });
      await movement(product, movementLineFor(batch), batch, -count, usedCost, context);
      allocations.push({ batch: batch.id, quantity: count });
    }
  }

  updateAverage(product);
  if (context.type === 'sale') product.sold += resolved.baseQuantity;
  const nextActiveBatch = await InventoryBatch.findOne({
    product: product.id,
    variant: stockVariant,
    quantity: { $gt: 0 },
    ...sellableFilter(),
  }).sort({ expiresAt: 1, createdAt: 1 }).session(context.session).lean();
  if (nextActiveBatch && (nextActiveBatch.mrp != null || nextActiveBatch.price != null)) {
    const activeVar = stockVariant ? product.variants?.find(v => v.key === stockVariant) : null;
    if (activeVar) {
      if (nextActiveBatch.mrp > 0) activeVar.mrp = nextActiveBatch.mrp;
      if (nextActiveBatch.price != null) activeVar.price = nextActiveBatch.price;
    } else {
      const priorMrp = product.mrp || product.price || 0;
      const promotedMrp = nextActiveBatch.mrp > 0 ? nextActiveBatch.mrp : priorMrp;
      const promotedPrice = nextActiveBatch.price != null ? nextActiveBatch.price : product.price;
      if (promotedMrp !== priorMrp || promotedPrice !== product.price) {
        if (priorMrp > 0 && promotedMrp !== priorMrp) product.previousMrp = priorMrp;
        if (promotedMrp > 0) product.mrp = promotedMrp;
        product.price = promotedPrice;
        if (product.pricingMode === 'selling') {
          product.discount = product.mrp > product.price && product.mrp > 0
            ? divider(product.mrp - product.price, 10000, product.mrp)
            : 0;
        }
        product.mrpUpdatedAt = new Date();
      }
    }
  }
  await product.save({ session: context.session });
  return {
    cost,
    allocations,
    sellUnit: resolved.sellUnit,
    sellQuantity: resolved.sellQuantity,
    baseQuantity: resolved.baseQuantity,
    sealedPack: Boolean(sealedPackSale && resolved.sellUnit),
  };
}

export async function openPackStock(data, actor) {
  return transaction(async session => {
    const product = await document(Product, data.product, session, 'Product');
    requireThat(!product.deletedAt,409,'Restore the product from Trash before changing stock.');
    const unit = validateUnit(product, data.count * 1000, data.variant, data.unitKey);
    const eligible = { product: product.id, variant: data.variant || '', quantity: { $gt: 0 }, ...sellableFilter() };
    if (data.batchId) eligible._id = data.batchId;
    const batches = await InventoryBatch.find(eligible).sort({ expiresAt: 1, createdAt: 1 }).session(session);
    const packCountOf = batch => batch.packs?.find(p => p.unitKey === unit.key)?.count || 0;
    const totalPacks = batches.reduce((sum, batch) => sum + packCountOf(batch), 0);
    requireThat(totalPacks >= data.count, 409, 'Insufficient sealed ' + unit.name + ' packs to open.');
    let remaining = data.count;
    let firstBatch = null;
    for (const batch of batches) {
      if (!remaining) break;
      const available = packCountOf(batch);
      if (!available) continue;
      const take = Math.min(remaining, available);
      const entry = batch.packs.find(p => p.unitKey === unit.key);
      entry.count -= take;
      batch.packs = batch.packs.filter(p => p.count > 0);
      remaining -= take;
      if (!firstBatch) firstBatch = batch;
      await batch.save({ session });
    }
    const reason = data.reason || `Opened ${data.count} ${unit.name} into ${(data.count * unit.conversion) / 1000} ${product.unit}`;
    await movement(product, { variant: data.variant || '' }, firstBatch, 0, 0, {
      type: 'pack-open',
      reason,
      actor,
      session,
    });
    await audit(actor, 'pack-open', 'inventory', product.id, { unitKey: unit.key, count: data.count, reason }, session);
    return { opened: data.count, unit: unit.name, baseQuantity: data.count * unit.conversion, totalQuantity: product.quantity };
  });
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
    if (item.sealedPack && item.sellUnit && item.conversion > 0) {
      const packsToRestore = Math.floor(quantity / item.conversion);
      if (packsToRestore > 0) {
        batch.packs = batch.packs || [];
        const existing = batch.packs.find(p => p.unitKey === item.sellUnit);
        if (existing) existing.count += packsToRestore;
        else batch.packs.push({ unitKey: item.sellUnit, count: packsToRestore });
      }
    }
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
