import { z } from 'zod';
import { Customer, Payment, Sale } from '../models.js';
import { audit, transaction } from '../db.js';
import { requireThat } from '../domain.js';
import * as v from '../validation.js';
import { viewSale } from '../services/billing.js';
import { customerShape, creditBalance } from '../services/customer-records.js';

export const listCustomers = async (_req,res) => res.json(await Customer.find().select('name email phone').sort({ name: 1 }).limit(500));

export const addCustomer = async (req,res) => {
  const data = v.validate(customerShape,req.body);
  const [row] = await transaction(async session => {
    const rows = await Customer.create([data], { session });
    await audit(req.user.id, 'create', 'customer', rows[0].id, {}, session);
    return rows;
  });
  res.status(201).json(row);
};

export const getCustomerLedger = async (req,res) => {
  const customer = v.validate(v.id, req.params.id);
  requireThat(await Customer.exists({ _id: customer }), 404, 'Customer not found.');
  const [history, payments] = await Promise.all([
    Sale.find({ customer }).sort({ createdAt: -1 }).limit(100).lean(),
    Payment.find({ customer, $or: [{ method: 'credit' }, { type: 'credit-collection' }] }).sort({ createdAt: -1 }).lean(),
  ]);
  res.json({ sales: history.map(sale => viewSale(sale, req.user)), payments, balance: creditBalance(payments) });
};

export const collectCustomerCredit = async (req,res) => {
  const id = v.validate(v.id, req.params.id);
  const data = v.validate(v.tender.extend({ method: z.enum(['cash','upi','card']) }), req.body);
  const row = await transaction(async session => {
    const customer = await Customer.findById(id).session(session);
    requireThat(customer, 404, 'Customer not found.');
    await Customer.updateOne({ _id: id }, { $inc: { __v: 1 } }, { session });
    const payments = await Payment.find({ customer: id, $or: [{ method: 'credit' }, { type: 'credit-collection' }] }).session(session);
    requireThat(data.amount <= creditBalance(payments), 409, 'Collection exceeds the credit balance.');
    const [payment] = await Payment.create([{ ...data, type: 'credit-collection', customer: id, actor: req.user.id }], { session });
    await audit(req.user.id, 'credit-collection', 'customer', id, { amount: data.amount }, session);
    return payment;
  });
  res.status(201).json(row);
};
