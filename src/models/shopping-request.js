import { oid, str, integer, req, embedded, model } from './schema.js';

export const ShoppingRequest = model(
  "ShoppingRequest",
  {
    code: str({ ...req, unique: true }),
    customer: oid("Customer"),
    billDevice: str({select:false}),
    contact:{name:str(),mobile:str(),kind:str({enum:['guest','registered']})},
    status: str({ enum: ["open","pending","retrieved","processing","completed","cancelled","expired"], default:"pending" }),
    items: [
      embedded({
        product: oid("Product", req),
        variant: str(),
        variantSku: str(),
        variantName: str(),
        variantImage: str(),
        sellUnit: str({ default: '' }),
        sellUnitName: str(),
        sellQuantity: integer({ default: undefined }),
        conversion: integer({ default: undefined }),
        appliedOffer: str(),
        quantity: integer(req),
        name: str(),
        quotedDiscount:integer({default:undefined}),quotedSavings:integer({default:undefined}),quotedMrp:integer({default:undefined}),
        quotedUnit:integer({default:undefined}),quotedTotal:integer({default:undefined}),
      }),
    ],
    expiresAt:Date,
    estimatedTotal:integer({default:undefined}),
    currency:str(),pricingFingerprint:str(),originalTotal:integer({default:undefined}),totalSavings:integer({default:undefined}),
    assignedTo:oid("User"),retrievedAt:Date,processedAt:Date,completedAt:Date,cancelledAt:Date,
    sale: oid("Sale"),
    accessDigest: str({select:false}),
    accessExpiresAt: Date,
    qrIssued: Boolean,
  },
  [[{ status:1,createdAt:-1 }],[{status:1,expiresAt:1}],[{'contact.mobile':1}]],
);
