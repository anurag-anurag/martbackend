import { InventoryBatch, Notification, Payment, Product, Purchase, Sale, StoreSettings } from '../models.js';
import { MANAGEMENT, SALES, STAFF, STOCK } from '../auth.js';
import { dateKey, localDayStart } from '../domain.js';

export async function notify(io, data) {
  try {
    const row = await Notification.findOneAndUpdate({ key: data.key }, { $setOnInsert: data }, {
      upsert: true, new: true, includeResultMetadata: true,
    });
    if (!row.lastErrorObject.updatedExisting) {
      const {kind,title,message,severity,productId,requestCode,productCount,estimatedTotal,customerName,customerKind,maskedMobile,invoiceNumber}=row.value;
      io?.to(data.roles.map(role=>'role:'+role)).emit('notification',{id:String(row.value._id),kind,title,message,severity,productId,requestCode,productCount,estimatedTotal,
        customerName,customerKind,maskedMobile,invoiceNumber,createdAt:row.value.createdAt});
    }
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
}
export async function stockAlerts(io, ids) {
  io?.of('/showroom').emit('catalogue:changed');
  const settings = await StoreSettings.findOne({ key: 'store' }).lean();
  if (!settings?.alerts.stock) return;
  const products = await Product.find({ _id: { $in: ids }, status: 'active' }).lean();
  const stocks = await InventoryBatch.aggregate([
    { $match: { product: { $in: products.map(product => product._id) }, quantity: { $gt: 0 }, $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] } },
    { $group: { _id: '$product', quantity: { $sum: '$quantity' } } },
  ]);
  const available = new Map(stocks.map(stock => [String(stock._id), stock.quantity]));
  for (const product of products) {
    const quantity = available.get(String(product._id)) || 0;
    const kind = quantity === 0 ? 'out-of-stock' : quantity <= product.threshold ? 'low-stock' : null;
    const prefix = 'stock:' + product._id + ':';
    await Notification.updateMany({ key: { $regex: '^' + prefix }, resolvedAt: null, kind: { $ne: kind } }, { resolvedAt: new Date() });
    if (!kind || await Notification.exists({ key: { $regex: '^' + prefix }, kind, resolvedAt: null })) continue;
    const episode = await Notification.countDocuments({ key: { $regex: '^' + prefix } });
    await notify(io, { key: prefix + episode, kind, title: quantity ? 'Low stock' : 'Out of stock', productId:product.id || String(product._id), message: product.name + ' · ' + quantity / 1000 + ' ' + product.unit, roles: STOCK, severity: quantity ? 'warning' : 'critical' });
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
