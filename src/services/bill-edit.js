import { Customer, Payment, Product, Sale } from '../models.js';
import { audit, transaction } from '../db.js';
import { equalId, requireThat, share } from '../domain.js';
import { restoreStock, validateUnit } from './stock-movements.js';
import { creditBalance } from './customer-records.js';
import { totalsOf } from './checkout.js';

export const BILL_EDIT_WINDOW_MS = 24 * 60 * 60 * 1000;

export function billEditDeadline(sale) {
  if (!sale?.createdAt) return null;
  const createdMs = new Date(sale.createdAt).getTime();
  return Number.isFinite(createdMs) ? new Date(createdMs + BILL_EDIT_WINDOW_MS) : null;
}

export function isBillEditable(sale, now = Date.now()) {
  if (!sale?.createdAt || !Array.isArray(sale.items) || !sale.items.length) return false;
  const createdMs = new Date(sale.createdAt).getTime();
  if (!Number.isFinite(createdMs) || now < createdMs || now - createdMs >= BILL_EDIT_WINDOW_MS) return false;
  return sale.items.some((item) => item.quantity > 0 && !(item.returned > 0));
}

function snapshotSaleItem(item) {
  const plain = typeof item.toObject === 'function' ? item.toObject() : item;
  return {
    product: plain.product,
    category: plain.category,
    name: plain.name,
    sku: plain.sku,
    variant: plain.variant || '',
    variantSku: plain.variantSku || '',
    variantName: plain.variantName || '',
    variantType: plain.variantType || '',
    variantShadeNumber: plain.variantShadeNumber || '',
    variantColor: plain.variantColor || '',
    variantFinish: plain.variantFinish || '',
    variantSize: plain.variantSize || '',
    variantAttributes: plain.variantAttributes || [],
    variantImage: plain.variantImage || '',
    unit: plain.unit || '',
    sellUnit: plain.sellUnit || '',
    sellUnitName: plain.sellUnitName || '',
    sellQuantity: plain.sellQuantity,
    conversion: plain.conversion,
    appliedOffer: plain.appliedOffer || '',
    sealedPack: plain.sealedPack,
    quantity: plain.quantity,
    unitPrice: plain.unitPrice,
    originalUnit: plain.originalUnit,
    customerSavings: plain.customerSavings,
    sellingPrice: plain.sellingPrice,
    gross: plain.gross,
    discount: plain.discount,
    net: plain.net,
    tax: plain.tax,
    taxRate: plain.taxRate,
    cost: plain.cost,
  };
}

/**
 * Edits a completed sale within 24 hours by removing/reducing unwanted items,
 * restoring stock batches, recording adjustment payments, and keeping both the
 * original completed bill snapshot and revision history intact.
 */
export async function editCompletedSale(id, data, user) {
  return transaction(async (session) => {
    const row = await Sale.findById(id).session(session);
    requireThat(row, 404, 'Sale not found.');

    const existing = (row.revisions || []).find((rev) => rev.key === data.key);
    if (existing) {
      return { sale: row, revision: existing, products: [] };
    }

    const now = new Date();
    const createdMs = new Date(row.createdAt).getTime();
    requireThat(
      Number.isFinite(createdMs) && now.getTime() - createdMs < BILL_EDIT_WINDOW_MS,
      403,
      'This bill can only be edited within 24 hours of completion.',
    );
    requireThat(row.items.length > 0, 409, 'This bill has no active items remaining.');
    requireThat(new Set(data.items.map((entry) => entry.index)).size === data.items.length, 422, 'Select each bill line once.');

    const salePayments = await Payment.find({ sale: row.id, type: 'sale' }).session(session).lean();
    if (!row.originalBill?.capturedAt) {
      row.originalBill = {
        capturedAt: row.createdAt,
        gross: row.gross,
        discount: row.discount,
        net: row.net,
        tax: row.tax,
        total: row.total,
        cost: row.cost,
        items: row.items.map(snapshotSaleItem),
        payments: salePayments.map((payment) => ({
          method: payment.method,
          amount: payment.amount,
          reference: payment.reference || '',
        })),
      };
    }

    const removedItems = [];
    const products = [];
    const amountKeys = ['gross', 'discount', 'net', 'tax', 'cost'];

    for (const { index, quantity: newBaseQty } of data.items) {
      const item = row.items[index];
      requireThat(item, 404, 'Bill item not found.');
      if (newBaseQty === item.quantity) continue;
      requireThat(!(item.returned > 0), 409, `${item.name} already has a recorded return and cannot be edited here.`);
      requireThat(newBaseQty >= 0 && newBaseQty < item.quantity, 422, `Only removing or reducing quantity is allowed while editing ${item.name}.`);

      const removedBaseQty = item.quantity - newBaseQty;
      const product = await Product.findById(item.product).session(session);
      requireThat(product, 409, `Original product ${item.name} is unavailable.`);

      const hasConversion = item.sellUnit && item.conversion > 0;
      if (hasConversion && item.conversion !== 1000) {
        requireThat(
          removedBaseQty % item.conversion === 0 || (!item.sealedPack && newBaseQty === 0),
          422,
          `Removed quantity for ${item.name} must match whole ${item.sellUnitName || item.sellUnit} units.`,
        );
      }

      const validateSellQty = hasConversion && item.conversion > 0
        ? Math.max(1, Math.round((removedBaseQty * 1000) / item.conversion))
        : removedBaseQty;
      validateUnit(product, validateSellQty, item.variant || '', hasConversion ? item.sellUnit : '');

      const removedAmounts = Object.fromEntries(
        amountKeys.map((key) => [key, share(item[key], 0, removedBaseQty, item.quantity)]),
      );
      const removedSavings = share(item.customerSavings || 0, 0, removedBaseQty, item.quantity);

      await restoreStock(product, item, removedBaseQty, removedAmounts.cost, {
        type: 'customer-return',
        reference: row.number,
        actor: user.id,
        reason: `Bill edit: ${data.reason}`,
        session,
      });

      const prevSellQty = item.sellQuantity ?? item.quantity;
      const nextSellQty = hasConversion && item.conversion > 0
        ? Math.round((newBaseQty * 1000) / item.conversion)
        : newBaseQty;
      const previousLineTotal = item.net + item.tax;
      const nextLineNet = Math.max(0, item.net - removedAmounts.net);
      const nextLineTax = Math.max(0, item.tax - removedAmounts.tax);

      removedItems.push({
        product: item.product,
        name: item.name,
        sku: item.sku,
        variant: item.variant || '',
        variantName: item.variantName || '',
        variantSku: item.variantSku || '',
        unit: item.unit || '',
        sellUnit: item.sellUnit || '',
        sellUnitName: item.sellUnitName || '',
        conversion: item.conversion,
        previousQuantity: item.quantity,
        newQuantity: newBaseQty,
        removedQuantity: removedBaseQty,
        previousSellQuantity: prevSellQty,
        newSellQuantity: nextSellQty,
        removedSellQuantity: Math.max(0, prevSellQty - nextSellQty),
        unitPrice: item.sellingPrice ?? item.unitPrice,
        originalUnit: item.originalUnit,
        previousTotal: previousLineTotal,
        newTotal: nextLineNet + nextLineTax,
        removedAmount: removedAmounts.net + removedAmounts.tax,
        discountDelta: removedAmounts.discount,
      });

      item.quantity = newBaseQty;
      if (item.sellQuantity !== undefined || hasConversion) {
        item.sellQuantity = nextSellQty;
      }
      for (const key of amountKeys) {
        item[key] = Math.max(0, item[key] - removedAmounts[key]);
      }
      if (item.customerSavings !== undefined) {
        item.customerSavings = Math.max(0, (item.customerSavings || 0) - removedSavings);
      }
      products.push(product.id);
    }

    requireThat(removedItems.length > 0, 422, 'Reduce or remove at least one item before updating this bill.');

    // Keep any historical refund line indices aligned if 0-quantity rows are filtered out.
    const indexMap = new Map();
    const keptItems = [];
    for (let i = 0; i < row.items.length; i++) {
      if (row.items[i].quantity > 0) {
        indexMap.set(i, keptItems.length);
        keptItems.push(row.items[i]);
      }
    }
    for (const refundEntry of row.refunds || []) {
      for (const line of refundEntry.items || []) {
        if (indexMap.has(line.index)) {
          line.index = indexMap.get(line.index);
        }
      }
    }
    row.items = keptItems;

    const previousTotal = row.total;
    const nextTotals = totalsOf(row.items);
    row.gross = nextTotals.gross;
    row.discount = nextTotals.discount;
    row.net = nextTotals.net;
    row.tax = nextTotals.tax;
    row.cost = nextTotals.cost;
    row.total = nextTotals.net + nextTotals.tax;
    const adjustmentAmount = Math.max(0, previousTotal - row.total);

    if (adjustmentAmount > 0 && data.refundMethod === 'credit') {
      requireThat(row.customer, 422, 'This sale has no customer credit account.');
      await Customer.updateOne({ _id: row.customer }, { $inc: { __v: 1 } }, { session });
      const payments = await Payment.find({
        customer: row.customer,
        $or: [{ method: 'credit' }, { type: 'credit-collection' }],
      }).session(session);
      const saleCredit = creditBalance(payments.filter((payment) => equalId(payment.sale, row.id)));
      requireThat(adjustmentAmount <= Math.min(creditBalance(payments), saleCredit), 422, 'Adjustment exceeds unpaid credit for this sale.');
    }

    const revisionEntry = {
      key: data.key,
      editedAt: now,
      editedBy: user.id,
      editedByName: user.name || '',
      reason: data.reason,
      refundMethod: adjustmentAmount > 0 ? data.refundMethod : 'adjustment',
      previousTotal,
      newTotal: row.total,
      adjustmentAmount,
      removedItems,
    };
    row.revisions = row.revisions || [];
    row.revisions.push(revisionEntry);
    row.lastEditedAt = now;

    await row.save({ session });

    if (adjustmentAmount > 0) {
      await Payment.create(
        [
          {
            type: 'refund',
            amount: adjustmentAmount,
            method: data.refundMethod,
            sale: row.id,
            refund: row.id,
            customer: row.customer,
            actor: user.id,
            reference: 'Bill edit ' + row.number,
          },
        ],
        { session },
      );
    }

    await audit(
      user.id,
      'bill-edit',
      'sale',
      row.id,
      {
        previousTotal,
        newTotal: row.total,
        adjustmentAmount,
        removedCount: removedItems.length,
        refundMethod: revisionEntry.refundMethod,
      },
      session,
    );

    return { sale: row, revision: row.revisions[row.revisions.length - 1], products };
  });
}
