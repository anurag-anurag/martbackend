import { z } from 'zod';
import { Category, Customer, Expense, InventoryBatch, Payment, Product, Sale, StoreSettings } from '../models.js';
import { dateKey, lineCost, localDayStart, sellableFilter, summary, windowOf } from '../domain.js';
import * as v from '../validation.js';
import { paymentLedger } from './accounting.js';

const included = (time, start, end) => time >= start && time < end;

const empty = () => ({ gross: 0, discount: 0, net: 0, tax: 0, cost: 0, expenses: 0, returns: 0 });

function periodKey(date, zone, period) {
  const key = dateKey(date, zone);
  if (period === 'month') return key.slice(0,7);
  if (period === 'year') return key.slice(0,4);
  if (period === 'week') {
    const monday = new Date(key + 'T00:00:00Z');
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
    return monday.toISOString().slice(0,10);
  }
  return key;
}

export async function reportData({ start, end }, zone, period) {
  const date = { $gte: start, $lt: end };
  const basis = ['gross','discount','net','tax','cost'];
  const [sales, expenses, payments, categories, products, settings] = await Promise.all([
    Sale.find({ $or: [{ createdAt: date }, { 'refunds.at': date }] }).lean(),
    Expense.find({ date }).lean(),
    Payment.find({ createdAt: date }).lean(),
    Category.find().select('name').lean(),
    Product.find().select('name sku quantity stockValue price unit variants sold threshold status').lean(),
    StoreSettings.findOne({ key: 'store' }).lean(),
  ]);
  const totals = empty();
  const series = new Map();
  for (let day = dateKey(start,zone); localDayStart(day, zone) < end; ) {
    const at = localDayStart(day, zone);
    series.set(periodKey(at,zone,period), empty());
    day = new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString().slice(0,10);
  }
  const group = at => series.get(periodKey(at,zone,period));
  const names = new Map(categories.map(category => [String(category._id), category.name]));
  const categorySales = new Map();
  const productSales = new Map(products.map(product => [String(product._id), { name: product.name, sku: product.sku, quantity: 0, revenue: 0 }]));
  function apply(row, at, sign) {
    const current = group(at);
    for (const target of [totals,current]) {
      for (const key of basis) {
        if (['gross','discount'].includes(key) && sign < 0) continue;
        target[key] += sign * row[key];
      }
      if (sign < 0) target.returns += row.net;
    }
  }
  function position(item, count, net) {
    const name = names.get(String(item.category)) || 'Uncategorized';
    categorySales.set(name,(categorySales.get(name) || 0) + net);
    const key = String(item.product);
    const row = productSales.get(key) || { name: item.name, sku: item.sku, quantity: 0, revenue: 0 };
    row.quantity += count;
    row.revenue += net;
    productSales.set(key,row);
  }
  for (const sale of sales) {
    if (included(sale.createdAt,start,end)) {
      apply(sale,sale.createdAt,1);
      for (const item of sale.items) position(item,item.quantity,item.net);
    }
    for (const refund of sale.refunds) if (included(refund.at,start,end)) {
      apply(refund,refund.at,-1);
      for (const item of refund.items) position(sale.items[item.index],-item.quantity,-item.net);
    }
  }
  for (const expense of expenses) {
    totals.expenses += expense.amount;
    group(expense.date).expenses += expense.amount;
  }
  const ledger = paymentLedger(payments, expenses);
  const active = products.filter(product => product.status === 'active');
  const batches = await InventoryBatch.aggregate([
    { $match: { quantity: { $gt: 0 }, ...sellableFilter() } },
    { $group: { _id: { product: '$product', variant: '$variant' }, quantity: { $sum: '$quantity' } } },
  ]);
  let retailValue = 0;
  const byProduct = new Map(products.map(product => [String(product._id),product]));
  const byStock = new Map();
  for (const batch of batches) {
    const key = String(batch._id.product);
    const product = byProduct.get(key);
    if (!product) continue;
    byStock.set(key,(byStock.get(key) || 0) + batch.quantity);
    retailValue += lineCost(product.variants.find(variant => variant.key === batch._id.variant)?.price ?? product.price,batch.quantity);
  }
  const lowStock = active.filter(product => (byStock.get(String(product._id)) || 0) > 0 && byStock.get(String(product._id)) <= product.threshold);
  const outOfStock = active.filter(product => !byStock.get(String(product._id)));
  const expiring = await InventoryBatch.find({ quantity: { $gt: 0 }, expiresAt: { $gt: new Date(), $lte: new Date(Date.now() + settings.expiryDays * 86400000) } }).populate('product','name sku unit').sort({ expiresAt: 1 }).limit(100).lean();
  const performance = [...productSales.values()].sort((a,b) => b.revenue - a.revenue);
  const recent = await Sale.find().sort({ createdAt: -1 }).limit(8).select('number total createdAt').lean();
  const day = dateKey(new Date(),zone);
  const today = localDayStart(day,zone);
  const [customers, todaySales] = await Promise.all([Customer.countDocuments(), Sale.find({ createdAt: { $gte: today } }).select('total').lean()]);
  return {
    from: dateKey(start,zone), to: dateKey(new Date(+end - 1),zone), totals: summary(totals),
    trend: [...series].map(([period,row]) => ({ period, ...summary(row) })),
    categories: [...categorySales].map(([name,revenue]) => ({ name,revenue })).sort((a,b) => b.revenue - a.revenue),
    best: performance.filter(row => row.quantity > 0).slice(0,10), slow: [...performance].reverse().slice(0,10),
    stock: { purchaseValue: products.reduce((sum,product) => sum + product.stockValue,0), retailValue, lowStock: lowStock.map(product => ({ ...product, available: byStock.get(String(product._id)) })), outOfStock, expiring },
    counts: { sales:sales.filter(sale => included(sale.createdAt,start,end)).length, products: active.length, categories: categories.length, customers, todaySales: todaySales.length, todayTotal: todaySales.reduce((sum,sale) => sum + sale.total,0) },
    recent, ...ledger,
  };
}

export const report = async req => {
  const zone = req.app.get('zone');
  const { period } = v.validate(z.object({ period: z.enum(['day','week','month','year']).default('day') }), req.query);
  return reportData(windowOf(req.query,zone),zone,period);
};
