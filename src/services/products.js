import { applyBatchMrpToProduct, divider } from '../../Shared/pricing.mjs';
import { z } from 'zod';
import { Category, InventoryBatch, Notification, Product, Purchase, Sale, StoreSettings, Supplier } from '../models.js';
import { STOCK } from '../auth.js';
import { audit, transaction } from '../db.js';
import { requireThat, sellableFilter } from '../domain.js';
import * as v from '../validation.js';
import { allocateNextSku, assignVariantSkus, ensureSkuCounter, syncSkuCounterFor } from './sku.js';
import { addStock, removeStock } from './stock-movements.js';

export const activeProductFields = 'sku barcode scanCodes name nameHi category subcategory brand description tags searchKeywords images modelPath modelSource modelIllustrative spinImages unit netQuantity netUnit price mrp previousMrp mrpUpdatedAt discount pricingMode offerTitle offerStart offerEnd inOffer tax variantsEnabled variantType sameVariantPrice variantSpecificUnits baseAllowedUnitKeys variantAttributes variantSelectionRequired variantSeq variants multiUnitEnabled autoPackPricing quantityOffersEnabled sealedPackTracking sellingUnits quantityRules unitSettings status featured newArrival sold createdAt';

export const fields = ['sku','barcode','name','nameHi','category','subcategory','brand','description','tags','searchKeywords','unit','netQuantity','netUnit','purchasePrice','price','mrp','discount','pricingMode','offerTitle','offerStart','offerEnd','inOffer','tax','threshold','supplier','status','featured','newArrival','images','variantsEnabled','variantType','sameVariantPrice','variantSpecificUnits','baseAllowedUnitKeys','variantAttributes','variantSelectionRequired','variants','multiUnitEnabled','autoPackPricing','quantityOffersEnabled','sealedPackTracking','sellingUnits','quantityRules','unitSettings','modelPath','modelIllustrative','spinImages'];

export const querySchema = z.object({
  photos:z.enum(['only']).optional(),
  availability:z.enum(['all','in','out']).default('all'),
  q: v.string(140).default(''), category: v.id.optional(), subcategory: v.id.optional(),
  min: z.coerce.number().int().min(0).optional(), max: z.coerce.number().int().min(0).optional(),
  sort: z.enum(['featured','trending','new','price-asc','price-desc','discount-desc','name']).default('featured'),
  mode: z.enum(['all','offers','featured','new','trending']).default('all'),
  page: z.coerce.number().int().min(1).max(200).default(1), limit: z.coerce.number().int().min(1).max(100).default(24),
});

export const sorts = { featured: { featured: -1, createdAt: -1 }, trending: { sold: -1, createdAt: -1 }, new: { createdAt: -1 }, 'price-asc': { price: 1 }, 'price-desc': { price: -1 }, name: { name: 1 } };

export async function recordProductAddition(product, session, count = 1) {
  const [notice] = await Notification.create([{ key: 'product-added:' + product.id, kind: 'product-added',
    title: count === 1 ? 'Product added' : 'Products imported',
    message: count === 1 ? product.name : `${count} products added to the catalogue`,
    ...(count === 1 && { productId: product._id }), roles: STOCK }], { session });
  return notice;
}

export async function ensureProductFields(data, session) {
  requireThat(await Category.exists({ _id: data.category, parent: null }).session(session), 422, 'Choose a top-level category.');
  if (data.subcategory) requireThat(await Category.exists({ _id: data.subcategory, parent: data.category }).session(session), 422, 'Subcategory does not belong to this category.');
  if (data.supplier) requireThat(await Supplier.exists({ _id: data.supplier }).session(session), 422, 'Supplier does not exist.');
  const clean = {
    ...data,
    variantsEnabled: data.variantsEnabled ?? ((data.variants?.length || 0) > 0),
    scanCodes: [...new Set([
      data.barcode,
      ...(data.variants || []).flatMap(variant => [variant.barcode, variant.sku]),
      ...(data.sellingUnits || []).map(unit => unit.barcode),
    ].filter(Boolean))],
  };
  if(clean.pricingMode==='selling')clean.discount=clean.mrp>clean.price?divider(clean.mrp-clean.price,10000,clean.mrp):0;
  if (clean.netQuantity == null || !clean.netUnit) {
    clean.netQuantity = undefined;
    clean.netUnit = '';
  }
  delete clean.barcode;
  if (data.barcode) clean.barcode = data.barcode;
  return clean;
}

export async function augment(products) {
  if (!products.length) return [];
  const ids = products.map(product => product._id);
  const batches = await InventoryBatch.find({
    product: { $in: ids },
    quantity: { $gt: 0 },
    ...sellableFilter(),
  }).select('product variant quantity packs mrp price expiresAt createdAt').lean();
  const batchesByProduct = new Map();
  const stockMap = new Map();
  const packMap = new Map();
  const unitConvByProduct = new Map(
    products.map(product => [
      String(product._id),
      new Map((product.sellingUnits || []).map(unit => [unit.key, unit.conversion])),
    ]),
  );
  for (const batch of batches) {
    const key = String(batch.product);
    if (!batchesByProduct.has(key)) batchesByProduct.set(key, []);
    batchesByProduct.get(key).push(batch);
    const variantKey = batch.variant || 'base';
    const stock = stockMap.get(key) || Object.create(null);
    stock[variantKey] = (stock[variantKey] || 0) + batch.quantity;
    stockMap.set(key, stock);

    const byVariant = packMap.get(key) || Object.create(null);
    const entry = byVariant[variantKey] || { loose: 0, packs: Object.create(null) };
    const convs = unitConvByProduct.get(key);
    let sealedBase = 0;
    for (const pack of batch.packs || []) {
      const conv = convs?.get(pack.unitKey) || 0;
      if (conv > 0 && pack.count > 0) {
        sealedBase += pack.count * conv;
        entry.packs[pack.unitKey] = (entry.packs[pack.unitKey] || 0) + pack.count;
      }
    }
    entry.loose += Math.max(0, batch.quantity - sealedBase);
    byVariant[variantKey] = entry;
    packMap.set(key, byVariant);
  }
  return products.map(product => {
    const key = String(product._id);
    const stock = stockMap.get(key) || {};
    const packStock = packMap.get(key) || {};
    const archivedKeys = new Set((product.variants || []).filter(v => v.archived).map(v => v.key));
    const available = Object.entries(stock)
      .filter(([vk]) => !archivedKeys.has(vk))
      .reduce((total, [, quantity]) => total + quantity, 0);
    return applyBatchMrpToProduct({ ...product, available, stock, packStock }, batchesByProduct.get(key) || []);
  });
}

export function closeEnough(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length > b.length) [a, b] = [b, a];
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (a.length !== b.length) return a.slice(i) === b.slice(i + 1);
    return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  }
  return true;
}

export async function saveProduct(data, key, opening, actor, variantStocks, migrateParentStock) {
  if (!key) await ensureSkuCounter();
  return transaction(async session => {
    const row = key ? await Product.findById(key).session(session) : new Product();
    requireThat(row, 404, 'Product not found.');
    requireThat(!row.deletedAt, 409, 'Restore the product from Trash before editing.');
    const clean = await ensureProductFields(key ? {
      ...data,
      variants: data.variants ?? row.variants.toObject(),
      sellingUnits: data.sellingUnits ?? row.sellingUnits.toObject(),
      variantsEnabled: data.variantsEnabled ?? (data.variants === undefined ? row.variantsEnabled : undefined),
    } : data, session);
    if (!key && data.threshold === undefined) clean.threshold = (await StoreSettings.findOne({ key: 'store' }).session(session)).lowStockDefault;
    if (key) {
      requireThat(!clean.sku || clean.sku === row.sku, 409, 'SKU cannot be changed once assigned.');
      delete clean.sku;
      const keys = new Set(clean.variants.map(variant => variant.key));
      const removed = row.variants.filter(variant => !keys.has(variant.key)).map(variant => variant.key);
      if (removed.length) {
        const [hasSales, hasPurchases] = await Promise.all([
          Sale.exists({ 'items.product': row._id, 'items.variant': { $in: removed } }).session(session),
          Purchase.exists({ 'lines.product': row._id, 'lines.variant': { $in: removed } }).session(session),
        ]);
        requireThat(!hasSales && !hasPurchases, 409, 'Variants that already appear on sales or purchase bills cannot be deleted.');
        const leftoverBatches = await InventoryBatch.find({ product: row.id, variant: { $in: removed }, quantity: { $gt: 0 } })
          .select('variant quantity')
          .session(session)
          .lean();
        const qtyByRemovedVariant = new Map();
        for (const batch of leftoverBatches) {
          qtyByRemovedVariant.set(batch.variant, (qtyByRemovedVariant.get(batch.variant) || 0) + batch.quantity);
        }
        for (const [removedVariant, removedQty] of qtyByRemovedVariant.entries()) {
          if (removedQty > 0) {
            await removeStock(row, { quantity: removedQty, variant: removedVariant }, { session, actor, type: 'adjustment', reason: 'Deleted product variant' });
          }
        }
        await InventoryBatch.deleteMany({ product: row.id, variant: { $in: removed } }).session(session);
      }
      requireThat(!row.quantity || row.unit === clean.unit,409,'Remove stock before changing the unit of measure.');
      if (row.quantity) delete clean.purchasePrice;
      if (!clean.barcode) row.barcode = undefined;
    } else {
      if (!clean.sku) clean.sku = await allocateNextSku(session);
      else await syncSkuCounterFor(clean.sku, session);
    }
    const parentSku = key ? row.sku : clean.sku;
    if (clean.variants?.length) {
      const normalizedIncoming = clean.sameVariantPrice
        ? clean.variants.map(v => {
          const rest = { ...v };
          delete rest.price;
          delete rest.mrp;
          return rest;
        })
        : clean.variants;
      const assigned = assignVariantSkus(parentSku, clean.variantType ?? row.variantType, row, normalizedIncoming);
      clean.variants = assigned.variants;
      clean.variantSeq = assigned.variantSeq;
      clean.scanCodes = [...new Set([
        clean.barcode,
        ...clean.variants.flatMap(variant => [variant.barcode, variant.sku]),
        ...(clean.sellingUnits || []).map(unit => unit.barcode),
      ].filter(Boolean))];
    }
    if(Object.hasOwn(clean,'modelPath') && clean.modelPath!==row.modelPath)row.modelSource='manual';
    if (clean.netQuantity === undefined) {
      row.netQuantity = undefined;
      row.netUnit = '';
    }
    row.set(clean);
    await row.save({ session });
    if (opening && (opening.quantity > 0 || opening.packs?.some(p => p.count > 0))) {
      await addStock(row, { ...opening, variant: '' }, { session, actor, type: 'opening', reason: 'Initial product stock' });
    }
    if (opening?.variantStocks?.length) {
      for (const vs of opening.variantStocks) {
        await addStock(
          row,
          { quantity: vs.quantity, variant: vs.variant, batch: opening.batch, manufacturedAt: opening.manufacturedAt, expiresAt: opening.expiresAt },
          { session, actor, type: 'opening', reason: 'Initial variant stock' },
        );
      }
    }
    if (key && migrateParentStock?.length) {
      const totalAllocated = migrateParentStock.reduce((sum, entry) => sum + entry.quantity, 0);
      const baseBatches = await InventoryBatch.find({ product: row.id, variant: '', quantity: { $gt: 0 }, ...sellableFilter() }).select('quantity').session(session).lean();
      const baseAvailable = baseBatches.reduce((sum, batch) => sum + batch.quantity, 0);
      requireThat(totalAllocated > 0 && totalAllocated <= baseAvailable, 422, 'Allocated variant stock cannot exceed existing unallocated stock (' + baseAvailable / 1000 + ' ' + row.unit + ').');
      for (const entry of migrateParentStock) {
        requireThat(clean.variants?.some(v => v.key === entry.variant && !v.archived), 422, 'Allocation target variant is missing or archived.');
      }
      const { cost } = await removeStock(row, { quantity: totalAllocated, variant: '' }, { session, actor, type: 'adjustment', reason: 'Converted parent stock into product variants' });
      let remainingCost = cost;
      for (let i = 0; i < migrateParentStock.length; i++) {
        const entry = migrateParentStock[i];
        const sliceCost = i === migrateParentStock.length - 1 ? remainingCost : Math.round((cost * entry.quantity) / totalAllocated);
        remainingCost -= sliceCost;
        const unitCost = Math.round((sliceCost * 1000) / entry.quantity);
        await addStock(row, { quantity: entry.quantity, variant: entry.variant, unitCost }, { session, actor, type: 'adjustment', reason: 'Allocated from existing product stock' });
      }
    } else if (key && variantStocks?.length) {
      for (const vs of variantStocks) {
        const currentBatches = await InventoryBatch.find({ product: row.id, variant: vs.variant, quantity: { $gt: 0 }, ...sellableFilter() }).select('quantity').session(session).lean();
        const currentQty = currentBatches.reduce((sum, batch) => sum + batch.quantity, 0);
        const delta = vs.quantity - currentQty;
        if (delta > 0) {
          await addStock(row, { quantity: delta, variant: vs.variant }, { session, actor, type: 'adjustment', reason: 'Updated variant stock' });
        } else if (delta < 0) {
          await removeStock(row, { quantity: -delta, variant: vs.variant }, { session, actor, type: 'adjustment', reason: 'Updated variant stock' });
        }
      }
    }
    await audit(actor, key ? 'update' : 'create', 'product', row.id, {}, session);
    const notice = key ? null : await recordProductAddition(row, session);
    return { product:row, notice };
  });
}
