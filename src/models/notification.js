import { integer,oid, str, req, model } from './schema.js';

export const Notification = model(
  "Notification",
  {
    key: str({ ...req, unique: true }),
    kind: str(req),
    title: str(req),
    productId:oid('Product'),requestCode:str(),productCount:integer({default:undefined}),estimatedTotal:integer({default:undefined}),
    customerName:str(),maskedMobile:str(),customerKind:str(),invoiceNumber:str(),
    message: str(req),
    severity: str({ default: "info", enum: ["info", "warning", "critical"] }),
    roles: [String],
    readBy: [oid("User")],
    resolvedAt: Date,
  },
  [[{ createdAt: -1 }]],
);
