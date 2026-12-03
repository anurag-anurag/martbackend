import { AuditLog, Expense, Payment } from '../models.js';
import { dateKey, windowOf } from '../domain.js';
import { paymentLedger } from '../services/accounting.js';

export const getCashLedger = async (req,res) => {
  const zone = req.app.get('zone');
  const day = dateKey(new Date(),zone);
  const { start,end } = windowOf({ from: req.query.from || day, to: req.query.to || day }, zone);
  const [payments, expenses] = await Promise.all([
    Payment.find({ createdAt: { $gte: start,$lt: end } }).lean(), Expense.find({ date: { $gte: start,$lt: end } }).lean(),
  ]);
  const result = paymentLedger(payments,expenses);
  res.json(req.user.role === 'Cashier' ? { sales: result.cash.sales, refunds: result.cash.refunds, collections: result.cash.collections, net: result.cash.sales + result.cash.collections - result.cash.refunds } : result.cash);
};

export const getAuditLog = async (_req,res) => res.json(await AuditLog.find().sort({ createdAt: -1 }).limit(200).populate('actor','name role'));
