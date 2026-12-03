import { oid, str, integer, req, model } from './schema.js';
import { PAYMENT_METHODS } from '../constants/retail.js';

export const Payment = model(
  "Payment",
  {
    type: str({
      ...req,
      enum: ["sale", "refund", "supplier", "credit-collection"],
    }),
    method: str({ ...req, enum: PAYMENT_METHODS }),
    amount: integer(req),
    reference: str(),
    sale: oid("Sale"),
    purchase: oid("Purchase"),
    customer: oid("Customer"),
    supplier: oid("Supplier"),
    actor: oid("User"),
    refund: oid("Sale"),
    state: str({ default: "recorded", enum: ["recorded"] }),
  },
  [
    [{ createdAt: -1 }],
    [{ sale: 1 }],
    [{ purchase: 1 }],
    [{ customer: 1, createdAt: -1 }],
  ],
);
