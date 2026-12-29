import { applyBatchMrpToProduct, normalizeVariantSnapshot, priceLine, productActiveSellingUnits, requiresVariantSelection, retailDay, variantTypeLabel } from '../../Shared/pricing.mjs';
import { Customer, InventoryBatch, Payment, Product, Sale, ShoppingRequest, StoreSettings } from '../models.js';
import { audit, transaction } from '../db.js';
import { dateKey, fingerprint, invoiceCode, requireThat, sellableFilter } from '../domain.js';
import { liveRequestStates } from '../constants/experience.js';
import { liveWindow,quoteItems,quoteSignature } from './shopping-requests.js';
import { removeStock } from './stock-movements.js';
import { internationalMobile } from '../../Shared/whatsapp.mjs';
import { initialDelivery,whatsappSettings } from './whatsapp.js';
import { unitPolicyOf } from './settings.js';

export const totalsOf = items => Object.fromEntries(['gross','discount','net','tax','cost'].map(key => [key, items.reduce((total,item) => total + item[key], 0)]));

export async function checkout(data, user, zone, whatsappReady=false) {
  const signature = fingerprint({ ...data, actor: user });
  const run = () => transaction(async session => {
    const existing = await Sale.findOne({ key: data.key }).session(session);
    if (existing) {
      requireThat(existing.fingerprint === signature, 409, 'This checkout key was already used with different data.');
      return { document: existing, created: false };
    }
    const settings = await StoreSettings.findOne({ key: 'store' }).session(session);
    const unitPolicy = unitPolicyOf(settings);
    const request = data.request && await ShoppingRequest.findOne({ _id: data.request, status:{$in:liveRequestStates},...liveWindow() }).select('+billDevice').session(session);
    requireThat(!data.request || request, 409, 'Shopping request has expired, been cancelled, or already billed.');
    if(request?.pricingFingerprint){
      const current=quoteSignature(await quoteItems(request.items.map(item=>item.toObject()),settings.taxEnabled,{session,zone,policy:unitPolicy}));
      requireThat((data.quote??request.pricingFingerprint)===current,409,'Request prices changed. Review the current quote before completing the sale.');
    }
    requireThat(!request?.customer||!data.customer||String(request.customer)===data.customer,409,'This request belongs to a different customer.');
    const customer = request?.customer || data.customer;
    const account=customer?await Customer.findOneAndUpdate(
      {_id:customer,...(!request?.customer&&{status:{$ne:'archived'}})},
      {$inc:{__v:1}},
      {session,timestamps:false},
    ).select('name phone').lean():null;
    requireThat(!customer||account,422,'Customer is unavailable or archived.');
    const buyer={name:data.buyer?.name||account?.name||request?.contact?.name||(request?'Guest Customer':'Walk-in Customer'),
      mobile:internationalMobile(data.buyer?.mobile||request?.contact?.mobile||account?.phone)};
    const billing=whatsappSettings(settings);
    requireThat(billing.mode!=='cloud'||!data.whatsappConsent||buyer.mobile,422,'Enter a valid WhatsApp mobile number to record consent.');
    if (data.payments.some(payment => payment.method === 'credit')) requireThat(customer, 422, 'Customer credit requires a selected customer.');
    const number = invoiceCode(settings.invoicePrefix, dateKey(new Date(), zone));
    const items = [];
    const day=retailDay(new Date(),zone);
    for (const line of data.items) {
      const product = await Product.findOne({ _id: line.product, status: 'active' }).session(session);
      requireThat(product, 422, 'A selected product is no longer active.');
      const batches = await InventoryBatch.find({ product: product._id, quantity: { $gt: 0 }, ...sellableFilter() })
        .select('variant quantity mrp price expiresAt createdAt')
        .session(session)
        .lean();
      if (!line.variant && product.variants?.some(v => !v.archived && v.active !== false)) {
        const stockMap = Object.create(null);
        for (const b of batches) stockMap[b.variant || 'base'] = (stockMap[b.variant || 'base'] || 0) + b.quantity;
        if (requiresVariantSelection({ ...product.toObject(), stock: stockMap })) {
          requireThat(false, 422, 'Please select your preferred ' + variantTypeLabel(product).toLowerCase() + ' for ' + product.name + '.');
        }
      }
      const pricedProduct = applyBatchMrpToProduct(product.toObject(), batches);
      const matchedVariant = line.variant ? pricedProduct.variants?.find(v => v.key === line.variant) : null;
      const variantSnap = normalizeVariantSnapshot(matchedVariant, pricedProduct);
      const taxRate = settings.taxEnabled ? pricedProduct.tax : 0;
      const sellUnit = line.sellUnit || '';
      requireThat(!sellUnit || productActiveSellingUnits(pricedProduct, line.variant, unitPolicy).some(unit => unit.key === sellUnit),
        422, 'This pack is unavailable for the selected size or variant of ' + product.name + '.');
      const totals=priceLine(pricedProduct,line.variant,line.quantity,taxRate,line.discount,day,{sellUnit,unitQuantity:line.quantity,policy:unitPolicy});
      const { cost, allocations, sealedPack } = await removeStock(product, { ...line, sellUnit: totals.sellUnit, quantity: totals.sellQuantity }, { session, type: 'sale', actor: user, reference: number });
      items.push({
        product: product.id, category: product.category, name: product.name, sku: product.sku,
        variant: line.variant,
        variantSku: variantSnap?.variantSku || '',
        variantName: variantSnap?.variantName || '',
        variantType: variantSnap?.variantType || '',
        variantShadeNumber: variantSnap?.variantShadeNumber || '',
        variantColor: variantSnap?.variantColor || '',
        variantFinish: variantSnap?.variantFinish || '',
        variantSize: variantSnap?.variantSize || '',
        variantAttributes: variantSnap?.variantAttributes || [],
        variantImage: variantSnap?.variantImage || product.images?.[0] || '', unit: product.unit,
        sellUnit: totals.sellUnit, sellUnitName: totals.sellUnitName, sellQuantity: totals.sellQuantity, conversion: totals.conversion, appliedOffer: totals.appliedOffer, sealedPack,
        quantity: totals.baseQuantity, unitPrice:totals.unitPrice, sellingPrice:totals.sellingPrice, originalUnit:totals.originalUnit, customerSavings:totals.savings, taxRate, gross: totals.gross, discount: totals.discount, net: totals.net, tax: totals.tax, cost, allocations
      });
    }
    const totals = totalsOf(items);
    const total = totals.net + totals.tax;
    requireThat(total === data.payments.reduce((sum,payment) => sum + payment.amount,0), 422, 'Recorded payments must equal the invoice total of ' + total / 100 + '.');
    const invoice = { name: settings.name, address: settings.address, phone: settings.phone, taxId: settings.taxId, currency: settings.currency,
      taxEnabled: settings.taxEnabled, footer: settings.invoiceFooter, locale: settings.customerExperience?.language||settings.locale };
    const whatsapp=initialDelivery(data,buyer,billing,invoice.locale,user,total,whatsappReady);
    const [document] = await Sale.create([{ number, key: data.key, fingerprint: signature, actor: user, customer,buyer,whatsapp,request: request?._id,requestCode:request?.code,
      billDevice:request?.billDevice,items, ...totals, total, invoice }], { session });
    await Payment.insertMany(data.payments.map(payment => ({ ...payment, type: 'sale', sale: document.id, actor: user, customer })), { session });
    if (request) {
      request.sale = document.id;
      request.status = 'completed';
      request.completedAt=new Date();
      request.assignedTo=user;
      await request.save({ session });
    }
    await audit(user, 'checkout', 'sale', document.id, { total }, session);
    return { document, created: true };
  });
  try {
    return await run();
  } catch (error) {
    if (error.code === 11000 && error.keyPattern?.key) return run();
    throw error;
  }
}
