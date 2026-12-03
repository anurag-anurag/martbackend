import { Expense } from '../models.js';
import { audit, transaction } from '../db.js';
import { localDayStart, windowOf } from '../domain.js';
import * as v from '../validation.js';

export const listExpenses = async (req,res) => {
  const { start,end } = windowOf(req.query,req.app.get('zone'));
  res.json(await Expense.find({ date: { $gte: start,$lt: end } }).sort({ date: -1 }).limit(1000));
};

export const recordExpense = async (req,res) => {
  const data = v.validate(v.expense,req.body);
  const result = await transaction(async session => {
    const date = data.date ? localDayStart(data.date.toISOString().slice(0,10),req.app.get('zone')) : new Date();
    const [row] = await Expense.create([{ ...data, date, actor: req.user.id }],{ session });
    await audit(req.user.id,'create','expense',row.id,{ amount: data.amount },session);
    return row;
  });
  res.status(201).json(result);
};
