import { divider } from '../../Shared/pricing.mjs';
import { Expense, InventoryBatch, InventoryMovement, Product, StoreSettings } from '../models.js';
import { audit, transaction } from '../db.js';
import { requireThat, sellableFilter } from '../domain.js';
import { addStock, removeStock } from './stock-movements.js';
import { document } from '../utils/record.js';

export async function readInventory(product) {
  const filter = product ? { product } : {};
  const [batches, movements, settings, products] = await Promise.all([
    InventoryBatch.find(filter).sort({ createdAt: -1 }).limit(100).populate('product','name sku unit mrp price previousMrp mrpUpdatedAt').lean(),
    InventoryMovement.find(filter).sort({ createdAt: -1 }).limit(100).populate('product','name sku unit').lean(),
    StoreSettings.findOne({ key: 'store' }).lean(),
    Product.find({ status: 'active', ...(product && { _id: product }) }).select('name sku quantity threshold unit mrp price previousMrp mrpUpdatedAt multiUnitEnabled sealedPackTracking sellingUnits').lean(),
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
    requireThat(!product.deletedAt,409,'Restore the product from Trash before changing stock.');
    const inbound = ['stock-in','opening'].includes(line.type) || (line.type === 'adjustment' && line.direction === 'in');
    requireThat(line.type !== 'opening' || product.quantity === 0, 409, 'Opening stock is only available for empty inventory.');
    const reason = (line.reason || '').trim() || line.type.replace(/-/g, ' ');
    const context = { type: line.type, reason, actor, session };
    const result = await (inbound ? addStock : removeStock)(product, { ...line, reason }, context);
    if (['damage','expiry'].includes(line.type) && result.cost > 0) {
      await Expense.create([{ description:product.name + ' · ' + reason,category:'Inventory write-off',amount:result.cost,date:new Date(),actor:actor }],{session});
    }
    await audit(actor, line.type, 'inventory', product.id, {
      quantity: line.quantity,
      sellUnit: line.sellUnit || '',
      variant: line.variant,
      reason,
      ...(line.batchMrp !== undefined ? { batchMrp: line.batchMrp } : {}),
    }, session);
    return { ...(result?.toObject ? result.toObject() : result), mrpNotice: context.mrpNotice || null };
  });
}

export async function syncBatchMrp(data, actor) {
  return transaction(async session => {
    const product = await document(Product, data.product, session, 'Product');
    requireThat(!product.deletedAt,409,'Restore the product from Trash before changing stock.');
    const variantKey = data.variant || '';
    const variantObj = variantKey ? product.variants?.find(v => v.key === variantKey) : null;
    requireThat(!variantKey || variantObj, 404, 'Selected variant not found.');
    const priorMrp = (variantObj?.mrp ?? product.mrp) || 0;
    const priorPrice = (variantObj?.price ?? product.price) || 0;
    const nextPrice = data.price !== undefined
      ? data.price
      : (priorMrp > 0 && priorPrice > 0 && data.mrp !== priorMrp
        ? Math.min(data.mrp, divider(priorPrice, data.mrp, priorMrp))
        : (data.mrp || priorPrice));
    await InventoryBatch.updateMany(
      { product: product.id, variant: variantKey, quantity: { $gt: 0 }, ...sellableFilter() },
      { $set: { mrp: data.mrp, price: nextPrice } },
      { session },
    );
    if (variantObj) {
      variantObj.mrp = data.mrp;
      variantObj.price = nextPrice;
    } else {
      if (priorMrp > 0 && priorMrp !== data.mrp) product.previousMrp = priorMrp;
      product.mrp = data.mrp;
      product.price = nextPrice;
      if (product.pricingMode === 'selling') {
        product.discount = product.mrp > product.price && product.mrp > 0
          ? divider(product.mrp - product.price, 10000, product.mrp)
          : 0;
      }
      product.mrpUpdatedAt = new Date();
    }
    await product.save({ session });
    await audit(actor, 'mrp-sync', 'inventory', product.id, {
      variant: variantKey,
      oldMrp: priorMrp,
      newMrp: data.mrp,
      newPrice: nextPrice,
    }, session);
    return { productId: product.id, productName: product.name, oldMrp: priorMrp || priorPrice, newMrp: data.mrp, newPrice: nextPrice };
  });
}

export async function bulkUpdateVariantStock(data, actor) {
  return transaction(async session => {
    const product = await document(Product, data.product, session, 'Product');
    requireThat(!product.deletedAt,409,'Restore the product from Trash before changing stock.');
    const sellable = await InventoryBatch.find({
      product: product.id,
      quantity: { $gt: 0 },
      ...sellableFilter(),
    }).select('variant quantity').session(session).lean();
    const currentByVariant = new Map();
    for (const batch of sellable) {
      const vk = batch.variant || '';
      currentByVariant.set(vk, (currentByVariant.get(vk) || 0) + (batch.quantity || 0));
    }
    const baseQty = currentByVariant.get('') || 0;
    const hasBaseEntry = data.entries.some(e => (e.variant || '') === '');
    if (data.convertBase && baseQty > 0 && !hasBaseEntry) {
      await removeStock(
        product,
        { quantity: baseQty, variant: '' },
        { type: 'adjustment', reason: 'Moved unallocated base stock into variants', actor, session },
      );
      currentByVariant.set('', 0);
    }
    const mrpNotices = [];
    for (const entry of data.entries) {
      const vk = entry.variant || '';
      const currentQty = currentByVariant.get(vk) || 0;
      const delta = data.mode === 'set' ? entry.quantity - currentQty : entry.quantity;
      if (!delta) continue;
      if (delta > 0) {
        const context = { type: 'adjustment', reason: 'Updated variant stock', actor, session };
        await addStock(
          product,
          {
            variant: vk,
            quantity: delta,
            batch: data.batch,
            manufacturedAt: data.manufacturedAt,
            expiresAt: data.expiresAt,
            batchMrp: entry.batchMrp,
            batchPrice: entry.batchPrice,
            mrpAction: data.mrpAction,
          },
          context,
        );
        if (context.mrpNotice) mrpNotices.push(context.mrpNotice);
      } else {
        await removeStock(
          product,
          { variant: vk, quantity: -delta },
          { type: 'adjustment', reason: 'Updated variant stock', actor, session },
        );
      }
      currentByVariant.set(vk, currentQty + delta);
    }
    await audit(actor, 'bulk-variant-stock', 'inventory', product.id, {
      mode: data.mode,
      convertBase: data.convertBase,
      entries: data.entries.length,
    }, session);
    return {
      productId: product.id,
      productName: product.name,
      totalQuantity: product.quantity,
      mrpNotices,
    };
  });
}
