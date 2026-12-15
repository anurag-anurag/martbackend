import { z } from 'zod';
import { reportFailure } from '../utils/operational-log.js';
import { escapeRegex } from '../utils/domain.js';
import { Customer, Payment, Sale, ShoppingRequest } from '../models.js';
import { SALES } from '../auth.js';
import { renderInvoice } from '../receipts.js';
import { afterStock } from '../services/stock-movements.js';
import { notify } from '../notifications.js';
import * as v from '../validation.js';
import { viewSale, readSale,saleContactPaths } from '../services/billing.js';
import { editCompletedSale } from '../services/bill-edit.js';
import { checkout } from '../services/checkout.js';
import { paymentMethods,whatsappAvailability,whatsappConfigured } from '../services/whatsapp.js';

export const createSale = async (req,res) => {
  const data = v.validate(v.sale, req.body);
  const config=req.app.get('whatsappConfig');
  const { document, created } = await checkout(data, req.user.id, req.app.get('zone'),whatsappConfigured(config));
  if (created) {
    await afterStock(req, data.items.map(item => item.product));
    const amount=new Intl.NumberFormat('en-IN',{style:'currency',currency:document.invoice.currency}).format(document.total/100);
    await notify(req.app.get('io'), {key:'sale:'+document.id,kind:'new-sale',title:data.payments.some(row=>row.method==='credit')?'Sale recorded':'Payment recorded',
      message:[document.buyer?.name||'Walk-in Customer',amount,paymentMethods(data.payments),document.number].filter(Boolean).join(' · '),invoiceNumber:document.number,roles:SALES}).catch(reportFailure('sale notification'));
  }
  res.status(created ? 201 : 200).json(viewSale(document.toObject(),req.user,await whatsappAvailability(config)));
};

async function buildSalesFilter(rawQuery) {
  if (!rawQuery) return {};
  const text = v.validate(v.required(100), rawQuery);
  const upper = text.toUpperCase();
  if (upper.startsWith('SM-')) {
    return { number: new RegExp('^' + escapeRegex(upper), 'i') };
  }
  const textRegex = new RegExp(escapeRegex(text), 'i');
  const clauses = [{ number: new RegExp(escapeRegex(upper), 'i') }, { 'buyer.name': textRegex }];

  const digits = text.replace(/\D/g, '');
  const tail = digits.length > 10 ? digits.slice(-10) : digits;
  const mobileTerms = [...new Set([tail, digits].filter((d) => d && d.length >= 4))];
  const customerQuery = mobileTerms.length
    ? { $or: [{ phone: new RegExp(mobileTerms.map(escapeRegex).join('|')) }, { verifiedMobile: new RegExp(mobileTerms.map(escapeRegex).join('|')) }, { name: textRegex }] }
    : { name: textRegex };
  const requestQuery = mobileTerms.length
    ? { $or: [{ 'contact.mobile': new RegExp(mobileTerms.map(escapeRegex).join('|')) }, { 'contact.name': textRegex }] }
    : { 'contact.name': textRegex };

  if (mobileTerms.length) {
    clauses.push({ 'buyer.mobile': new RegExp(mobileTerms.map(escapeRegex).join('|')) });
  }
  const [customerIds, requestIds] = await Promise.all([
    Customer.find(customerQuery).distinct('_id'),
    ShoppingRequest.find(requestQuery).distinct('_id'),
  ]);
  if (customerIds.length) clauses.push({ customer: { $in: customerIds } });
  if (requestIds.length) clauses.push({ request: { $in: requestIds } });
  return { $or: clauses };
}

export const listSales = async (req,res) => {
  const { page, limit } = v.validate(z.object({ page: z.coerce.number().int().min(1).max(5000).default(1), limit: z.coerce.number().int().min(1).max(100).default(50) }), req.query);
  const filter = await buildSalesFilter(req.query.number);
  const rows = await Sale.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).populate(saleContactPaths).lean();
  const availability=await whatsappAvailability(req.app.get('whatsappConfig'));
  res.json({ items: rows.map(row => viewSale(row,req.user,availability)), total: await Sale.countDocuments(filter) });
};

export const getSale = async (req,res) => {
  const row = await readSale(req,true);
  const payments = await Payment.find({ sale: row._id }).lean();
  res.json({ ...viewSale(row,req.user,await whatsappAvailability(req.app.get('whatsappConfig'))), payments });
};

export const downloadInvoice = async (req,res) => {
  const row = await readSale(req);
  renderInvoice(res, row, await Payment.find({ sale: row._id }).lean(), req.app.get('zone'));
};

export const editSale = async (req, res) => {
  const id = v.validate(v.id, req.params.id);
  const data = v.validate(v.billEdit, req.body);
  const result = await editCompletedSale(id, data, req.user);
  if (result.products.length) {
    await afterStock(req, result.products);
    const amount = new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: result.sale.invoice?.currency || 'INR',
    }).format((result.revision?.adjustmentAmount || 0) / 100);
    await notify(req.app.get('io'), {
      key: 'bill-edit:' + data.key,
      kind: 'bill-edit',
      title: 'Bill updated',
      message: [result.sale.number, `Adjusted ${amount}`].join(' · '),
      invoiceNumber: result.sale.number,
      roles: SALES,
    }).catch(reportFailure('bill edit notification'));
  }
  const fresh = await Sale.findById(id).populate(saleContactPaths).lean();
  const payments = await Payment.find({ sale: id }).lean();
  res.status(result.products.length ? 200 : 200).json({
    ...viewSale(fresh, req.user, await whatsappAvailability(req.app.get('whatsappConfig'))),
    payments,
  });
};
