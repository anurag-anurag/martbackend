import { Customer, Payment, Product, Sale } from '../models.js';
import { audit, transaction } from '../db.js';
import { equalId, requireThat, share } from '../domain.js';
import { restoreStock, validateUnit } from '../services/stock-movements.js';
import { creditBalance } from '../services/customer-records.js';
import { totalsOf } from '../services/checkout.js';

export async function refundSale(id,data,actor) {
  return transaction(async session => {
    const row = await Sale.findById(id).session(session);
    requireThat(row,404,'Sale not found.');
    const existing = row.refunds.find(refund => refund.key === data.key);
    if (existing) {
      requireThat(existing.method === data.method && existing.reason === data.reason && JSON.stringify(existing.items.map(({ index, quantity }) => ({ index, quantity }))) === JSON.stringify(data.items),409,'This refund key was already used with different data.');
      return { refund: existing, products: [] };
    }
    requireThat(new Set(data.items.map(item => item.index)).size === data.items.length, 422, 'Choose each sale line once.');
    const returned = [];
    const products = [];
    for (const { index, quantity } of data.items) {
      const item = row.items[index];
      requireThat(item && quantity <= item.quantity - item.returned, 409, 'Return exceeds the remaining quantity.');
      const product = await Product.findById(item.product).session(session);
      requireThat(product,409,'Original product is unavailable.');
      validateUnit(product, quantity, item.variant);
      if (item.sealedPack && item.conversion > 0) {
        requireThat(quantity % item.conversion === 0, 422, 'Sealed-pack returns must be whole pack quantities.');
      }
      const amounts = Object.fromEntries(['net','tax','cost','gross','discount'].map(key => [key, share(item[key],item.returned,quantity,item.quantity)]));
      await restoreStock(product, item, quantity, amounts.cost, { type: 'customer-return', reference: row.number, actor: actor, reason: data.reason, session });
      item.returned += quantity;
      returned.push({ index, quantity, ...amounts });
      products.push(product.id);
    }
    const totals = totalsOf(returned);
    const amount = totals.net + totals.tax;
    if (data.method === 'credit') {
      requireThat(row.customer,422,'This sale has no customer credit account.');
      await Customer.updateOne({ _id: row.customer }, { $inc: { __v: 1 } }, { session });
      const payments = await Payment.find({ customer: row.customer, $or: [{ method: 'credit' }, { type: 'credit-collection' }] }).session(session);
      const saleCredit = creditBalance(payments.filter(payment => equalId(payment.sale, row.id)));
      requireThat(amount <= Math.min(creditBalance(payments), saleCredit), 422, 'Refund exceeds unpaid credit for this sale.');
    }
    const refund = row.refunds.create({ key: data.key, reason: data.reason, method: data.method, at: new Date(), actor: actor, ...totals, items: returned });
    row.refunds.push(refund);
    await row.save({ session });
    if (amount) await Payment.create([{ type: 'refund', amount, method: data.method, sale: row.id, refund: refund.id, customer: row.customer, actor: actor }], { session });
    await audit(actor, 'refund', 'sale', row.id, { amount, refund: refund.id }, session);
    return { refund, products };
  });
}
