import { z } from 'zod';
import { PAYMENT_METHODS, ROLES } from '../models.js';
import { HttpError } from '../domain.js';

export const id = z.string().regex(/^[a-fA-F0-9]{24}$/);
export const string = (max = 180) => z.string().trim().max(max);
export const required = (max = 180) => string(max).min(1);
export const money = z.number().int().min(0).max(100_000_000_00);
export const quantity = z.number().int().min(1).max(100_000_000);
export const rate = z.number().int().min(0).max(10000);
export const isoDate = z.iso.date().transform(date => new Date(date + 'T00:00:00.000Z'));
const expiry = z.iso.date().transform(date => new Date(date + 'T18:30:00.000Z'));
export const image = z.string().max(250).regex(/^\/(?:media|uploads)\/[a-zA-Z0-9._-]+$/);
export const email = z.email().trim().toLowerCase().max(254);
export const password = z.string().min(12).max(72).refine(v => Buffer.byteLength(v, 'utf8') <= 72, 'Password must be at most 72 bytes');
export const account = z.object({ name: required(), email, password, phone: string(30).optional() }).strict();
export const staff = account.omit({ phone: true }).extend({ role: z.enum(ROLES.filter(role => role !== 'Customer')) });
export const login = z.object({ email, password: z.string().min(1).max(72).refine(v => Buffer.byteLength(v, 'utf8') <= 72) }).strict();
export const category = z.object({
  name: required(), nameHi: string().optional(), slug: required(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  description: string(2000).optional(), icon: z.enum(['jewellery','plastic','grocery','kitchen','cleaning','personal','daily','misc']).optional(),
  image: image.or(z.literal('')).optional(), parent: id.nullable().optional(), sort: z.number().int().min(0).max(10000).optional(), active: z.boolean().optional(),
}).strict();
const sellingUnitSchema = z.object({
  key: required(36).regex(/^[a-zA-Z0-9_-]+$/).refine(key => key !== 'base', 'The selling unit key base is reserved.'),
  name: required(60),
  nameHi: string(60).optional(),
  conversion: z.number().int().min(1).max(100_000_000),
  price: money,
  mrp: money.optional(),
  purchasePrice: money.optional(),
  barcode: string(60).optional(),
  autoConvert: z.boolean().optional(),
  active: z.boolean().optional(),
}).strict();
const quantityRuleSchema = z.object({
  key: required(40).regex(/^[a-zA-Z0-9_-]+$/),
  unitKey: string(36).default(''),
  variantKey: string(40).optional(),
  sizeGroup: required(40).optional(),
  minQuantity: z.number().int().min(1000).max(100_000_000),
  offerType: z.enum(['bundle-total', 'per-unit', 'percent']).default('bundle-total'),
  value: money,
  repeatable: z.boolean().optional(),
  title: string(80).optional(),
  startDate: z.iso.date().or(z.literal('')).optional(),
  endDate: z.iso.date().or(z.literal('')).optional(),
  active: z.boolean().optional(),
}).strict().superRefine((rule, ctx) => {
  if (rule.sizeGroup && rule.variantKey !== undefined) {
    ctx.addIssue({ code: 'custom', path: ['sizeGroup'], message: 'Choose a size group or one variant for this offer.' });
  }
  if (rule.offerType === 'percent' && rule.value > 10000) {
    ctx.addIssue({ code: 'custom', path: ['value'], message: 'Percentage discount cannot exceed 100%.' });
  }
  if (rule.startDate && rule.endDate && rule.startDate > rule.endDate) {
    ctx.addIssue({ code: 'custom', path: ['endDate'], message: 'Offer end date must be on or after start date.' });
  }
});
export const packCountSchema = z.array(z.object({ unitKey: required(36), count: z.number().int().min(0).max(100_000) }).strict()).max(30).optional();
export const product = z.object({
  sku: string(60).transform(value => value ? value.toUpperCase() : undefined).optional(), barcode: string(60).optional(), name: required(), nameHi: string().optional(),
  category: id, subcategory: id.nullable().optional(), brand: string().optional(), description: string(5000).optional(),
  tags: z.array(required(50)).max(16).optional(), searchKeywords: z.array(required(65)).max(16).optional(),
  images: z.array(image).max(10).optional(), spinImages:z.array(image).max(36).optional(),
  modelPath:z.string().max(250).regex(/^\/((media\/models)|uploads)\/[A-Za-z0-9._-]+\.(glb|gltf)$/).or(z.literal('')).optional(), modelIllustrative:z.boolean().optional(), unit: required(40), netQuantity: z.number().positive().max(1_000_000).nullable().optional(), netUnit: z.enum(['ml','L','g','kg','pcs','']).optional(), purchasePrice: money.optional(),
  pricingMode:z.literal('selling').optional(),offerTitle:string(80).optional(),offerStart:z.iso.date().or(z.literal('')).optional(),offerEnd:z.iso.date().or(z.literal('')).optional(),inOffer:z.boolean().optional(),
  price: money, mrp: money.optional(), discount: rate.optional(), tax: rate.optional(),
  threshold: z.number().int().min(0).max(1_000_000).optional(), supplier: id.nullable().optional(),
  variantsEnabled: z.boolean().optional(),
  variantType: string(40).optional(),
  sameVariantPrice: z.boolean().optional(),
  variantSpecificUnits: z.boolean().optional(),
  baseAllowedUnitKeys: z.array(required(36)).max(20).optional(),
  variantAttributes: z.array(z.object({
    name: required(40),
    displayType: z.enum(['image', 'color', 'size', 'text', 'dropdown']).default('text'),
  }).strict()).max(4).optional(),
  variantSelectionRequired: z.boolean().nullable().optional(),
  variants: z.array(z.object({
    key: required(40).regex(/^[a-zA-Z0-9_-]+$/).refine(key => key !== 'base','The variant key base is reserved.'),
    sku: string(60).transform(value => value ? value.toUpperCase() : '').optional(),
    name: required(120),
    variantType: string(40).optional(),
    sizeGroup: string(40).optional(),
    images: z.array(image).max(10).optional(),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).or(z.literal('')).optional(),
    size: string(40).optional(),
    shadeNumber: string(28).optional(), finish: string(40).optional(),
    barcode: string(60).optional(), unit: string(40).optional(),
    price: money.optional(), mrp: money.optional(),
    sortOrder: z.number().int().min(0).max(1000).optional(),
    attributes: z.array(z.object({ name: required(40), value: required(60) }).strict()).max(4).optional(),
    allowedUnitKeys: z.array(required(36)).max(20).optional(),
    isDefault: z.boolean().optional(),
    active: z.boolean().optional(),
    archived: z.boolean().optional(),
  }).strict()).max(50).optional(),
  multiUnitEnabled: z.boolean().optional(),
  autoPackPricing: z.boolean().optional(),
  quantityOffersEnabled: z.boolean().optional(),
  sealedPackTracking: z.boolean().optional(),
  sellingUnits: z.array(sellingUnitSchema).max(20).optional(),
  quantityRules: z.array(quantityRuleSchema).max(40).optional(),
  unitSettings: z.object({ showPackSavings: z.boolean().optional(), showOfferSuggestions: z.boolean().optional(), customerUnitSelection: z.boolean().optional() }).strict().optional(),
  status: z.enum(['active','draft','archived']).optional(), featured: z.boolean().optional(), newArrival: z.boolean().optional(),
}).strict().superRefine((value, ctx) => {
  if (value.mrp && value.mrp < value.price) ctx.addIssue({ code: 'custom', message: 'MRP cannot be below selling price.', path: ['mrp'] });
  if (value.netQuantity != null && !value.netUnit) ctx.addIssue({ code: 'custom', message: 'Select size unit (ml, L, g, kg, pcs).', path: ['netUnit'] });
  if (value.netUnit && (value.netQuantity === undefined || value.netQuantity === null)) ctx.addIssue({ code: 'custom', message: 'Enter pack size / net quantity.', path: ['netQuantity'] });
  if((value.offerStart||value.offerEnd||value.offerTitle) && (value.pricingMode!=='selling'||!(value.mrp>value.price)))ctx.addIssue({code:'custom',path:['offerStart'],message:'An offer needs a selling price below MRP.'});
  if(value.inOffer && !(value.mrp>value.price) && !(value.quantityOffersEnabled && value.quantityRules?.length))ctx.addIssue({code:'custom',path:['mrp'],message:'An offer needs a selling price below MRP or an active quantity offer.'});
  if(value.offerStart&&value.offerEnd&&value.offerStart>value.offerEnd)ctx.addIssue({code:'custom',path:['offerEnd'],message:'Offer end must be on or after the start date.'});
  const variants = value.variants || [];
  const units = value.sellingUnits || [];
  const rules = value.quantityRules || [];
  const barcodes = [value.barcode, ...variants.map(v => v.barcode), ...units.map(u => u.barcode)].filter(Boolean);
  const variantSkus = variants.map(v => v.sku).filter(Boolean);
  if (new Set(variants.map(v => v.key)).size !== variants.length) ctx.addIssue({ code: 'custom', path: ['variants'], message: 'Variant keys must be unique.' });
  if (new Set(variantSkus).size !== variantSkus.length) ctx.addIssue({ code: 'custom', path: ['variants'], message: 'Variant SKUs must be unique.' });
  if (value.sku && variantSkus.includes(value.sku)) ctx.addIssue({ code: 'custom', path: ['variants'], message: 'Variant SKU cannot match the parent SKU.' });
  if (variants.some(v => v.mrp !== undefined && v.mrp > 0 && (v.price ?? value.price) !== undefined && v.mrp < (v.price ?? value.price))) ctx.addIssue({ code: 'custom', path: ['variants'], message: 'Variant MRP cannot be below its selling price.' });
  if (new Set(units.map(u => u.key)).size !== units.length) ctx.addIssue({ code: 'custom', path: ['sellingUnits'], message: 'Selling unit keys must be unique.' });
  if (new Set(rules.map(r => r.key)).size !== rules.length) ctx.addIssue({ code: 'custom', path: ['quantityRules'], message: 'Quantity rule keys must be unique.' });
  if (new Set(barcodes).size !== barcodes.length) ctx.addIssue({ code: 'custom', path: ['variants'], message: 'Barcodes must be unique.' });
  const unitKeys = new Set(units.map(u => u.key));
  for (const rule of rules) {
    if (rule.unitKey && !unitKeys.has(rule.unitKey)) {
      ctx.addIssue({ code: 'custom', path: ['quantityRules'], message: 'Quantity rule references an unknown selling unit.' });
    }
    if (rule.variantKey && !variants.some(variant => variant.key === rule.variantKey)) {
      ctx.addIssue({ code: 'custom', path: ['quantityRules'], message: 'Quantity rule references an unknown variant.' });
    }
    if (rule.sizeGroup && !variants.some(variant => variant.sizeGroup?.toLowerCase() === rule.sizeGroup.toLowerCase())) {
      ctx.addIssue({ code: 'custom', path: ['quantityRules'], message: 'Quantity rule references an unknown size group.' });
    }
  }
  const attrList = value.variantAttributes || [];
  if (new Set(attrList.map(a => a.name.toLowerCase())).size !== attrList.length) {
    ctx.addIssue({ code: 'custom', path: ['variantAttributes'], message: 'Variant attribute names must be unique.' });
  }
  const activeComboSigs = variants
    .filter(v => !v.archived && v.active !== false && v.attributes?.length)
    .map(v => v.attributes.map(a => `${a.name.toLowerCase()}=${a.value.toLowerCase()}`).sort().join('|'));
  if (new Set(activeComboSigs).size !== activeComboSigs.length) {
    ctx.addIssue({ code: 'custom', path: ['variants'], message: 'Duplicate attribute combination found among active variants.' });
  }
  for (const v of variants) {
    if (v.allowedUnitKeys?.some(uk => !unitKeys.has(uk))) {
      ctx.addIssue({ code: 'custom', path: ['variants'], message: 'Variant references an unknown selling unit.' });
    }
  }
  if (value.baseAllowedUnitKeys?.some(key => !unitKeys.has(key))) {
    ctx.addIssue({ code: 'custom', path: ['baseAllowedUnitKeys'], message: 'Base size references an unknown selling unit.' });
  }
});
const item = z.object({ product: id, variant: string(40).default(''), sellUnit: string(36).default(''), quantity });
export const shopping = z.object({contact:z.object({name:string(120).optional(),mobile:string(40).optional()}).strict().optional(), items: z.array(item.strict()).min(1).max(80) }).strict();
export const shoppingItems = z.object({ items: z.array(item.strict()).min(1).max(80) }).strict();
export const tender = z.object({ method: z.enum(PAYMENT_METHODS), amount: money.positive(), reference: string(150).optional() }).strict();
export const sale = z.object({
  key: z.uuid(), customer: id.optional(), request: id.optional(), quote:z.string().regex(/^[a-f0-9]{64}$/).optional(),
  buyer:z.object({name:string(120).optional(),mobile:string(30).optional()}).strict().optional(),whatsappConsent:z.boolean().optional(),
  items: z.array(item.extend({ discount: rate.default(0) }).strict()).min(1).max(80), payments: z.array(tender).max(8),
}).strict();
export const refund = z.object({
  key: z.uuid(), reason: required(400), method: z.enum(PAYMENT_METHODS),
  items: z.array(z.object({ index: z.number().int().min(0).max(79), quantity }).strict()).min(1).max(80),
}).strict();
export const billEdit = z.object({
  key: z.uuid(),
  reason: required(400),
  refundMethod: z.enum(PAYMENT_METHODS).default('cash'),
  items: z.array(z.object({
    index: z.number().int().min(0).max(79),
    quantity: z.number().int().min(0).max(100_000_000),
  }).strict()).min(1).max(80),
}).strict();
export const batchFields = {
  batch: string(80).optional(), manufacturedAt: isoDate.optional(), expiresAt: expiry.optional(),
};
export const stock = item.extend({
  type: z.enum(['stock-in','stock-out','adjustment','damage','expiry','supplier-return','opening']),
  direction: z.enum(['in','out']).default('in'), reason: string(400).optional().default(''), unitCost: money.optional(), batchId: id.optional(),
  batchMrp: money.optional(), batchPrice: money.optional(),
  mrpAction: z.enum(['keep-old', 'fifo-new', 'replace-all']).optional(),
  packs: packCountSchema, ...batchFields,
}).strict();
export const openPack = z.object({
  product: id,
  variant: string(40).default(''),
  unitKey: required(36),
  count: z.number().int().min(1).max(100_000),
  batchId: id.optional(),
  reason: string(400).optional(),
}).strict();
export const applyBatchMrp = z.object({
  product: id,
  variant: string(40).default(''),
  mrp: money.positive(),
  price: money.optional(),
  scope: z.enum(['all-batches', 'pending-batches']).default('all-batches'),
}).strict();
export const bulkVariantStock = z.object({
  product: id,
  mode: z.enum(['set', 'delta']).default('set'),
  convertBase: z.boolean().default(false),
  entries: z.array(z.object({
    variant: string(40).default(''),
    quantity: z.number().int().min(-100_000_000).max(100_000_000),
    batchMrp: money.optional(),
    batchPrice: money.optional(),
  }).strict()).min(1).max(60),
  mrpAction: z.enum(['keep-old', 'fifo-new', 'replace-all']).optional(),
  ...batchFields,
}).strict();
export const supplier = z.object({ name: required(), contact: string().optional(), email: email.or(z.literal('')).optional(),
  phone: string(45).optional(), address: string(600).optional(), taxId: string(30).optional(), active: z.boolean().optional(),
}).strict();
export const purchase = z.object({
  supplier: id, invoice: string(100).optional(), dueAt: isoDate.optional(),
  lines: z.array(item.extend({ unitCost: money, ...batchFields }).strict()).min(1).max(80),
  receive: z.boolean().default(false),
}).strict();
export const expense = z.object({
  description: required(400), category: required(), amount: money.positive(),
  method: z.enum(['cash','upi','card']), date: isoDate.optional(),
}).strict();
export const settings = z.object({
  name: required(), logo: image.or(z.literal('')), address: string(600), phone: string(45), currency: z.enum(['INR','USD','EUR','GBP']),
  taxEnabled: z.boolean(), taxId: string(30), invoicePrefix: required(12).regex(/^[A-Za-z0-9-]+$/), invoiceFooter: string(300),
  locale: z.enum(['en','hi']), theme: z.enum(['system','light','dark']), kioskMinutes: z.number().int().min(0).max(30),
  lowStockDefault: z.number().int().min(0).max(1_000_000), expiryDays: z.number().int().min(0).max(365), reorderMultiplier: z.number().int().min(1).max(10),
  alerts: z.object({ stock: z.boolean(), expiry: z.boolean(), supplier: z.boolean(), daily: z.boolean() }).strict(),
  unitPricing: z.object({
    multiUnitSelling: z.boolean(),
    autoPackConversion: z.boolean(),
    autoQuantityOffers: z.boolean(),
    showPackSavings: z.boolean(),
    showOfferSuggestions: z.boolean(),
    customerUnitSelection: z.boolean(),
  }).partial().strict(),
}).partial().strict();
export function validate(schema, input) {
  const value = schema.safeParse(input);
  if (value.success) return value.data;
  throw new HttpError(400, value.error.issues.map(issue => [issue.path.join('.'), issue.message].filter(Boolean).join(' — ')).join('; '));
}
