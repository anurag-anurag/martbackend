import { z } from 'zod';
import { Payment, Purchase } from '../models.js';
import * as v from '../validation.js';
import { afterStock } from '../services/stock-movements.js';
import { createPurchaseRecord,changePurchaseRecord,makeSupplierPayment } from '../services/purchases.js';

export const listPurchases = async (req,res) => {
  const filter = req.query.supplier ? { supplier: v.validate(v.id, req.query.supplier) } : {};
  const purchases = await Purchase.find(filter).sort({ createdAt: -1 }).limit(300).populate('supplier','name').populate('lines.product','name sku unit').lean();
  const total = await Payment.aggregate([
    { $match: { type: 'supplier', purchase: { $in: purchases.map(purchase => purchase._id) } } },
    { $group: { _id: '$purchase', total: { $sum: '$amount' } } },
  ]);
  const totals = new Map(total.map(row => [String(row._id), row.total]));
  res.json(purchases.map(row => ({ ...row, paid: totals.get(String(row._id)) || 0,
    outstanding: row.status === 'received' ? row.total - (totals.get(String(row._id)) || 0) : 0 })));
};

export const createPurchase = async (req,res) => {
  const { receive: receiveNow, ...data } = v.validate(v.purchase, req.body);
  const purchase = await createPurchaseRecord(data,receiveNow,req.user.id);
  if (receiveNow) await afterStock(req, purchase.lines.map(line => line.product));
  res.status(201).json(purchase);
};

export const changePurchaseStatus = async (req,res,next) => {
  if (!['receive','cancel'].includes(req.params.action)) return next();
  const id = v.validate(v.id, req.params.id);
  const item = await changePurchaseRecord(id,req.params.action,req.user.id);
  if (item.status === 'received') await afterStock(req, item.lines.map(line => line.product));
  res.json(item);
};

export const listPurchasePayments = async (req,res) => {
  res.json(await Payment.find({ purchase: v.validate(v.id, req.params.id), type: 'supplier' }).sort({ createdAt: -1 }));
};

export const recordPurchasePayment = async (req,res) => {
  const id = v.validate(v.id, req.params.id);
  const data = v.validate(v.tender.extend({ method: z.enum(['cash','upi','card']) }),req.body);
  const payment = await makeSupplierPayment(id,data,req.user.id);
  res.status(201).json(payment);
};
