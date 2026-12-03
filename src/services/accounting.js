export function paymentLedger(payments, expenses) {
  const breakdown = {};
  const cash = { sales: 0, refunds: 0, supplier: 0, expenses: 0, collections: 0, net: 0 };
  for (const payment of payments) {
    if (['sale','refund'].includes(payment.type)) breakdown[payment.method] = (breakdown[payment.method] || 0) + (payment.type === 'sale' ? payment.amount : -payment.amount);
    if (payment.method !== 'cash') continue;
    const key = { sale: 'sales', refund: 'refunds', supplier: 'supplier', 'credit-collection': 'collections' }[payment.type];
    cash[key] += payment.amount;
  }
  cash.expenses = expenses.filter(expense => expense.method === 'cash').reduce((sum,expense) => sum + expense.amount,0);
  cash.net = cash.sales + cash.collections - cash.refunds - cash.expenses - cash.supplier;
  const cashEntries = [
    ...payments.filter(payment => payment.method === 'cash').map(payment => ({ _id: payment._id, at: payment.createdAt, type: payment.type, amount: ['sale','credit-collection'].includes(payment.type) ? payment.amount : -payment.amount, reference: payment.reference })),
    ...expenses.filter(expense => expense.method === 'cash').map(expense => ({ _id: expense._id, at: expense.date, type: 'expense', amount: -expense.amount, reference: expense.description })),
  ].sort((a,b) => b.at - a.at);
  return { breakdown, cash, cashEntries };
}
