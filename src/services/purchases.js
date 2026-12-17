import { Payment,Product,Purchase,Supplier } from '../models.js';
import { audit,transaction } from '../db.js';
import { lineCost,requireThat } from '../domain.js';
import { addStock,resolveLineUnit } from './stock-movements.js';
import { document } from '../utils/record.js';

export async function receive(purchase, user, session) {
  requireThat(purchase.status === 'ordered', 409, 'Only open orders can be received.');
  for (const line of purchase.lines) {
    const product = await document(Product, line.product, session, 'Product');
    requireThat(!product.deletedAt,409,'Restore the product from Trash before receiving stock.');
    await addStock(product, line, { session, type: 'purchase', actor: user, reference: purchase.id, supplier: purchase.supplier, purchase: purchase.id });
  }
  purchase.status = 'received';
  purchase.receivedAt = new Date();
  await purchase.save({ session });
  await audit(user, 'receive', 'purchase', purchase.id, {}, session);
}

export async function createPurchaseRecord(data,receiveNow,actor) {
  return transaction(async session => {
    const supplier = await document(Supplier, data.supplier, session, 'Supplier');
    requireThat(supplier.active, 422, 'Supplier is inactive.');
    for (const line of data.lines) {
      const product = await document(Product, line.product, session, 'Product');
      requireThat(!product.deletedAt,409,'Restore the product from Trash before ordering stock.');
      resolveLineUnit(product, line);
      // Serialize creation of a purchase reference with concurrent product trash and purge operations.
      await Product.updateOne({ _id: product._id }, { $inc: { __v: 1 } }, { session, timestamps: false });
    }
    const total = data.lines.reduce((sum,line) => sum + lineCost(line.unitCost, line.quantity), 0);
    const [purchase] = await Purchase.create([{ ...data, total, actor: actor }], { session });
    await audit(actor, 'create', 'purchase', purchase.id, {}, session);
    if (receiveNow) await receive(purchase, actor, session);
    return purchase;
  });
}

export async function changePurchaseRecord(id,action,actor) {
  return transaction(async session => {
    const purchase = await document(Purchase, id, session, 'Purchase');
    if (action === 'receive') await receive(purchase, actor, session);
    else {
      requireThat(purchase.status === 'ordered', 409, 'Only open orders can be cancelled.');
      purchase.status = 'cancelled';
      await purchase.save({ session });
      await audit(actor, 'cancel', 'purchase', purchase.id, {}, session);
    }
    return purchase;
  });
}

export async function makeSupplierPayment(id,data,actor) {
  return transaction(async session => {
    const item = await document(Purchase, id, session, 'Purchase');
    requireThat(item.status === 'received', 409, 'Receive this order before recording payment.');
    const payments = await Payment.find({ purchase: id, type: 'supplier' }).session(session);
    requireThat(data.amount + payments.reduce((sum,payment) => sum + payment.amount,0) <= item.total, 409, 'Payment exceeds the outstanding balance.');
    // Writing to the purchase serializes payments against the same outstanding balance.
    await Purchase.updateOne({ _id: id }, { $inc: { __v: 1 } }, { session });
    const [row] = await Payment.create([{ ...data, type: 'supplier', purchase: id, supplier: item.supplier, actor: actor }], { session });
    await audit(actor, 'payment', 'purchase', id, { amount: data.amount }, session);
    return row;
  });
}
