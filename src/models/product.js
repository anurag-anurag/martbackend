import { oid, str, integer, req, embedded, model } from './schema.js';

export const ProductVariant = embedded({
  key: str(req),
  name: str(req),
  barcode: str(),
  price: integer({ default: undefined }),
});

export const SellingUnit = embedded({
  key: str(req),
  name: str(req),
  nameHi: str(),
  conversion: integer({ ...req, min: 1 }),
  price: integer(req),
  mrp: integer({ default: undefined }),
  purchasePrice: integer({ default: undefined }),
  barcode: str(),
  autoConvert: { type: Boolean, default: true },
  active: { type: Boolean, default: true },
});

export const QuantityRule = embedded({
  key: str(req),
  unitKey: str({ default: "" }),
  minQuantity: integer({ ...req, min: 1 }),
  offerType: str({ enum: ["bundle-total", "per-unit", "percent"], default: "bundle-total" }),
  value: integer(req),
  repeatable: { type: Boolean, default: true },
  title: str(),
  startDate: str(),
  endDate: str(),
  active: { type: Boolean, default: true },
});

export const Product = model(
  "Product",
  {
    sku: str({ ...req, uppercase: true, unique: true }),
    barcode: str({ unique: true, sparse: true }),
    scanCodes: [String],
    name: str(req),
    nameHi: str(),
    category: oid("Category", req),
    subcategory: oid("Category"),
    brand: str(),
    description: str(),
    tags: { type: [String], default: undefined },
    searchKeywords: { type: [String], default: undefined },
    images: [String],
    modelSource:str({enum:['manual','generated']}),
    modelPath: str(),
    modelIllustrative: { type:Boolean,default:false },
    spinImages: [String],
    unit: str(req),
    multiUnitEnabled: { type: Boolean, default: false },
    autoPackPricing: { type: Boolean, default: false },
    quantityOffersEnabled: { type: Boolean, default: false },
    sealedPackTracking: { type: Boolean, default: false },
    sellingUnits: [SellingUnit],
    quantityRules: [QuantityRule],
    unitSettings: { type: embedded({ showPackSavings: Boolean, showOfferSuggestions: Boolean, customerUnitSelection: Boolean }), default: undefined },
    purchasePrice: integer(),
    price: integer(req),
    mrp: integer(),
    pricingMode:str({enum:['selling']}),offerTitle:str(),offerStart:str(),offerEnd:str(),
    discount: integer({ max: 10000 }),
    tax: integer({ max: 10000 }),
    quantity: integer(),
    stockValue: integer(),
    threshold: integer({ default: 5000 }),
    sold: integer(),
    supplier: oid("Supplier"),
    variants: [ProductVariant],
    status: str({ enum: ["active", "draft", "archived"], default: "active" }),
    featured: { type: Boolean, default: false },
    demo: { type: Boolean, default: false },
  },
  [
    [{ status: 1, category: 1, createdAt: -1 }],
    [
      { scanCodes: 1 },
      {
        unique: true,
        partialFilterExpression: { "scanCodes.0": { $exists: true } },
      },
    ],
  ],
);
