import { str, req, model } from './schema.js';

export const Supplier = model(
  "Supplier",
  {
    name: str(req),
    contact: str(),
    email: str(),
    phone: str(),
    address: str(),
    taxId: str(),
    active: { type: Boolean, default: true },
  },
  [[{ active: 1, name: 1 }]],
);
