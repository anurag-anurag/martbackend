import { z } from 'zod';
import { reportFailure } from '../utils/operational-log.js';
import { Payment, Sale } from '../models.js';
import { SALES } from '../auth.js';
import { renderInvoice } from '../receipts.js';
import { afterStock } from '../services/stock-movements.js';
import { notify } from '../notifications.js';
import * as v from '../validation.js';
import { viewSale, readSale,saleContactPaths } from '../services/billing.js';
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

export const listSales = async (req,res) => {
  const { page, limit } = v.validate(z.object({ page: z.coerce.number().int().min(1).max(5000).default(1), limit: z.coerce.number().int().min(1).max(100).default(50) }), req.query);
  const filter = req.query.number ? { number: v.validate(v.required(100),req.query.number).toUpperCase() } : {};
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
