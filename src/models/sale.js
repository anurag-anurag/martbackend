import { Schema, oid, str, integer, req, embedded, model } from './schema.js';

const allocation = embedded({
  batch: oid("InventoryBatch", req),
  quantity: integer(req),
  returned: integer(),
});

export const SaleItem = embedded({
  product: oid("Product", req),
  category: oid("Category", req),
  name: str(req),
  sku: str(req),
  variant: str(),
  unit: str(),
  quantity: integer(req),
  unitPrice: integer(req),
  originalUnit:integer({default:undefined}),customerSavings:integer({default:undefined}),sellingPrice:integer({default:undefined}),
  gross: integer(),
  discount: integer(),
  net: integer(),
  tax: integer(),
  taxRate: integer(),
  cost: integer(),
  returned: integer(),
  allocations: [allocation],
});

const refund = new Schema({
  key: str(req),
  reason: str(req),
  net: integer(),
  tax: integer(),
  cost: integer(),
  gross: integer(),
  discount: integer(),
  actor: oid("User"),
  method: str(),
  at: Date,
  items: [
    embedded({
      index: integer(),
      quantity: integer(),
      net: integer(),
      tax: integer(),
      cost: integer(),
      gross: integer(),
      discount: integer(),
    }),
  ],
});

export const Sale = model(
  "Sale",
  {
    number: str({ ...req, unique: true }),
    key: str({ ...req, unique: true }),
    fingerprint: str(req),
    actor: oid("User", req),
    customer: oid("Customer"),
    billDevice: str({select:false}),
    requestCode: str(),
    buyer: {type:embedded({name:String,mobile:String}),default:undefined},
    whatsapp: {type:embedded({
      consentAt:Date, consentBy:oid('User'), status:String, attempts:Number, nextAt:Date,
      attemptId:String, phase:String, leaseUntil:Date, lastAttemptAt:Date, messageId:String, failure:String,
    }),default:undefined},
    request: oid("ShoppingRequest", { unique: true, sparse: true }),
    items: [SaleItem],
    gross: integer(),
    discount: integer(),
    net: integer(),
    tax: integer(),
    total: integer(),
    cost: integer(),
    refunds: [refund],
    invoice: {
      name: String,
      address: String,
      phone: String,
      taxId: String,
      currency: String,
      taxEnabled: Boolean,
      footer: String,
      locale: String,
    },
  },
  [
    [{ createdAt: -1 }],
    [{ customer: 1, createdAt: -1, _id: -1 }],
    [{ 'buyer.mobile': 1, createdAt: -1, _id: -1 }],
    [{ billDevice:1,createdAt:-1,_id:-1 },{partialFilterExpression:{billDevice:{$exists:true}}}],
    [{ "refunds.at": 1 }],
    [{ 'whatsapp.status':1,'whatsapp.nextAt':1 }],
    [{ 'whatsapp.leaseUntil':1 },{partialFilterExpression:{'whatsapp.status':'sending'}}],
    [{ 'whatsapp.messageId':1 },{sparse:true}],
  ],
);
