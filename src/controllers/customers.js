import { z } from 'zod';
import { Customer, Payment } from '../models.js';
import { audit, transaction } from '../db.js';
import { requireThat } from '../domain.js';
import * as v from '../validation.js';
import { viewSale } from '../services/billing.js';
import {
  customerShape, customerPatch, customerListQuery, customerHistoryQuery, creditBalance,
  customerHistory, listCustomerRecords, readCustomerRecord, saveCustomerRecord, setCustomerArchived,
} from '../services/customer-records.js';

export const listCustomers = async (req,res) => {
  const data=v.validate(customerListQuery,req.query);
  res.json(await listCustomerRecords(data,Object.keys(req.query).length===0));
};

export const addCustomer = async (req,res) => {
  const data = v.validate(customerShape,req.body);
  res.status(201).json(await saveCustomerRecord(null,data,req.user));
};

export const getCustomer = async (req,res) => res.json(await readCustomerRecord(v.validate(v.id,req.params.id),req.user.role));
export const updateCustomer = async (req,res) =>
  res.json(await saveCustomerRecord(v.validate(v.id,req.params.id),v.validate(customerPatch,req.body),req.user));
export const changeCustomerStatus = async (req,res) => {
  const {status}=v.validate(z.object({status:z.enum(['active','archived'])}).strict(),req.body);
  res.json(await setCustomerArchived(v.validate(v.id,req.params.id),status==='archived',req.user.id));
};

export const getCustomerLedger = async (req,res) => {
  const customer = v.validate(v.id, req.params.id);
  const ledger=await customerHistory(customer,v.validate(customerHistoryQuery,req.query));
  res.json({...ledger,sales:ledger.sales.map(sale=>viewSale(sale,req.user))});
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
