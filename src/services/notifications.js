import { activeProductVariants, isSharedShadeProduct } from '../../Shared/pricing.mjs';
import { InventoryBatch, Notification, Payment, Product, Purchase, Sale, StoreSettings } from '../models.js';
import { MANAGEMENT, SALES, STAFF, STOCK } from '../auth.js';
import { dateKey, localDayStart } from '../domain.js';

export function broadcastNotice(io, notice) {
  if (!io) return;
  const { _id, kind, title, message, severity, roles, productId, requestCode, productCount, estimatedTotal,
    customerName, customerKind, maskedMobile, invoiceNumber, createdAt } = notice;
  io.to(roles.map(role=>'role:'+role)).emit('notification',{id:String(_id),kind,title,message,severity,productId,
    requestCode,productCount,estimatedTotal,customerName,customerKind,maskedMobile,invoiceNumber,createdAt});
}

export async function notify(io, data) {
  try {
    const row = await Notification.findOneAndUpdate({ key: data.key }, { $setOnInsert: data }, {
      upsert: true, returnDocument: 'after', includeResultMetadata: true,
    });
    if (!row.lastErrorObject.updatedExisting) broadcastNotice(io, row.value);
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
}
export async function stockAlerts(io, ids) {
  io?.of('/showroom').emit('catalogue:changed');
  if (ids.length) io?.to(STOCK.map(role => 'role:' + role)).emit('inventory:changed');
  const settings = await StoreSettings.findOne({ key: 'store' }).lean();
  if (!settings?.alerts.stock) return;
  const products = await Product.find({ _id: { $in: ids }, status: 'active' }).lean();
  const stocks = await InventoryBatch.aggregate([
    { $match: { product: { $in: products.map(product => product._id) }, quantity: { $gt: 0 }, $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] } },
    { $group: { _id: { product: '$product', variant: { $ifNull: ['$variant', ''] } }, quantity: { $sum: '$quantity' } } },
  ]);
  const byProduct = new Map();
  for (const row of stocks) {
    const pid = String(row._id.product);
    const map = byProduct.get(pid) || Object.create(null);
    const vk = row._id.variant || 'base';
    map[vk] = (map[vk] || 0) + row.quantity;
    byProduct.set(pid, map);
  }
  for (const product of products) {
    const pid = String(product._id);
    const stockMap = byProduct.get(pid) || Object.create(null);
    const activeVariants = activeProductVariants(product);
    const variantTrack = activeVariants.length > 0 && !isSharedShadeProduct({ ...product, stock: stockMap });
    if (variantTrack) {
      for (const variant of activeVariants) {
        const quantity = stockMap[variant.key] || 0;
        const kind = quantity === 0 ? 'out-of-stock' : quantity <= product.threshold ? 'low-stock' : null;
        const prefix = 'stock:' + pid + ':v:' + variant.key + ':';
        await Notification.updateMany({ key: { $regex: '^' + prefix }, resolvedAt: null, kind: { $ne: kind } }, { resolvedAt: new Date() });
        if (!kind || await Notification.exists({ key: { $regex: '^' + prefix }, kind, resolvedAt: null })) continue;
        const episode = await Notification.countDocuments({ key: { $regex: '^' + prefix } });
        const skuNote = variant.sku ? ' · ' + variant.sku : '';
        await notify(io, {
          key: prefix + episode,
          kind,
          title: quantity ? 'Low variant stock' : 'Variant out of stock',
          productId: product.id || pid,
          message: `${product.name} (${variant.name})${skuNote} · ${quantity / 1000} ${product.unit}`,
          roles: STOCK,
          severity: quantity ? 'warning' : 'critical',
        });
      }
      continue;
    }
    const quantity = Object.values(stockMap).reduce((sum, q) => sum + q, 0);
    const kind = quantity === 0 ? 'out-of-stock' : quantity <= product.threshold ? 'low-stock' : null;
    const prefix = 'stock:' + pid + ':';
    await Notification.updateMany({ key: { $regex: '^' + prefix }, resolvedAt: null, kind: { $ne: kind } }, { resolvedAt: new Date() });
    if (!kind || await Notification.exists({ key: { $regex: '^' + prefix }, kind, resolvedAt: null })) continue;
    const episode = await Notification.countDocuments({ key: { $regex: '^' + prefix } });
    await notify(io, { key: prefix + episode, kind, title: quantity ? 'Low stock' : 'Out of stock', productId:product.id || pid, message: product.name + ' · ' + quantity / 1000 + ' ' + product.unit, roles: STOCK, severity: quantity ? 'warning' : 'critical' });
  }
}
export async function scanAlerts(io, zone, now = new Date()) {
  const settings = await StoreSettings.findOne({ key: 'store' }).lean();
  if (!settings) return;
  const day = dateKey(now, zone);
  const soon=dateKey(new Date(+now+2*86400000),zone);
  const offers=await Product.find({status:'active',pricingMode:'selling',offerEnd:{$gte:day,$lte:soon},$or:[{offerStart:{$in:[null,'']}},{offerStart:{$lte:day}}]}).select('name offerEnd').limit(200).lean();
  for(const offer of offers) await notify(io,{key:'offer-expiry:'+offer._id+':'+offer.offerEnd,kind:'offer-expiring',title:'Offer ending soon',message:offer.name+' · '+offer.offerEnd,roles:MANAGEMENT,productId:offer._id,severity:'warning'});
  const yesterday = new Date(+localDayStart(day, zone) - 86400000);
  if (settings.alerts.expiry) {
    const batches = await InventoryBatch.find({ quantity: { $gt: 0 }, expiresAt: { $ne: null, $lte: new Date(+now + settings.expiryDays * 86400000) } }).populate('product', 'name status').limit(1000).lean();
    for (const batch of batches) {
      if (batch.product?.status !== 'active') continue;
      const expired = batch.expiresAt <= now;
      await notify(io, { key: 'expiry:' + batch._id + ':' + expired, kind: expired ? 'expired' : 'expiring', title: expired ? 'Expired batch' : 'Batch expiring soon', message: batch.product.name + ' · ' + batch.code, roles: STOCK, severity: expired ? 'critical' : 'warning' });
    }
    if (batches.length) await stockAlerts(io, batches.filter(batch => batch.expiresAt <= now && batch.product).map(batch => batch.product._id));
  }
  if (settings.alerts.supplier) {
    const due = await Purchase.find({ status: 'received', dueAt: { $ne: null, $lte: now } }).populate('supplier', 'name').limit(500).lean();
    for (const item of due) {
      const paid = await Payment.aggregate([{ $match: { purchase: item._id, type: 'supplier' } }, { $group: { _id: null, amount: { $sum: '$amount' } } }]);
      if ((paid[0]?.amount || 0) < item.total) await notify(io, { key: 'supplier:' + item._id, kind: 'supplier-due', title: 'Supplier payment due', message: (item.supplier?.name || 'Supplier') + ' · ' + (item.invoice || item._id), roles: MANAGEMENT, severity: 'warning' });
    }
  }
  if (settings.alerts.daily) {
    const since = dateKey(yesterday, zone);
    const count = await Sale.countDocuments({ createdAt: { $gte: yesterday, $lt: localDayStart(day, zone) } });
    await notify(io, { key: 'daily:' + since, kind: 'daily-summary', title: 'Daily sales summary', message: since + ' · ' + count + ' completed sale(s)', roles: SALES });
  }
}
export const notificationRoles = STAFF;
