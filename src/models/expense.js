import { oid, str, integer, req, model } from './schema.js';
import { PAYMENT_METHODS } from '../constants/retail.js';

export const Expense = model(
  "Expense",
  {
    description: str(req),
    category: str(req),
    amount: integer(req),
    method: str({ enum: PAYMENT_METHODS }),
    date: { type: Date, ...req },
    actor: oid("User"),
  },
  [[{ date: -1 }]],
);
