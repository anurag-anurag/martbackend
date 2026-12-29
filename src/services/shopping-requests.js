import { indianMobile } from '../../Shared/shopping.mjs';
import { effectiveStockVariant, hasSeparateBaseSize, normalizeVariantSnapshot, priceLine, productActiveSellingUnits, requiresVariantSelection, retailDay, variantTypeLabel } from '../../Shared/pricing.mjs';
import { createHash, randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import { Customer,Product, ShoppingRequest,StoreSettings } from '../models.js';
import { customerFor, verifiedCustomer } from '../auth.js';
import { audit,transaction } from '../db.js';
import { escapeRegex,fingerprint,requireThat } from '../domain.js';
import { liveRequestStates,requestedState } from '../constants/experience.js';
import { publicCategories } from './categories.js';
import { experienceOf } from './experience.js';
import { augment } from './products.js';
import { unitPolicyOf } from './settings.js';
import { validateUnit } from './stock-movements.js';

const legacyAge=24*60*60000;
export const requestDeadline=row=>row.expiresAt || new Date(+row.createdAt+legacyAge);
export const liveWindow=(now=new Date())=>({$or:[
  {expiresAt:{$gt:now}},{expiresAt:null,createdAt:{$gt:new Date(+now-legacyAge)}},
]});
const pastWindow=(now=new Date())=>({$or:[
  {expiresAt:{$lte:now,$ne:null}},{expiresAt:null,createdAt:{$lte:new Date(+now-legacyAge)}},
]});
export async function expireRequests() {
  await ShoppingRequest.updateMany({status:{$in:liveRequestStates},...pastWindow()},{$set:{status:'expired'}});
}
function groupItems(items) {
  const grouped=new Map();
  for(const item of items) {
    const key=item.product+':'+(item.variant||'')+':'+(item.sellUnit||'');
    const previous=grouped.get(key);
    grouped.set(key,{...item,sellUnit:item.sellUnit||'',quantity:item.quantity+(previous?.quantity || 0)});
  }
  return [...grouped.values()];
}
export function quoteSignature(items) {
  return fingerprint(items.map(item=>[String(item.product),item.variant||'',item.sellUnit||'',item.sellQuantity??item.quantity,item.quantity,item.unitPrice,item.sellingPrice,item.originalUnit,item.total,item.tax]).sort((a,b)=>String(a[0]+a[1]+a[2]).localeCompare(String(b[0]+b[1]+b[2]))));
}
export async function quoteItems(items,taxEnabled,{session,zone,policy}={}) {
  const rows=await Product.find({_id:{$in:items.map(item=>item.product)},status:'active'}).select('name price tax mrp previousMrp mrpUpdatedAt discount pricingMode offerTitle offerStart offerEnd unit netQuantity netUnit variants variantsEnabled variantType variantSelectionRequired variantSpecificUnits baseAllowedUnitKeys images multiUnitEnabled autoPackPricing quantityOffersEnabled sealedPackTracking sellingUnits quantityRules unitSettings category subcategory').session(session||null).lean();
  const byId=new Map((await augment(rows)).map(row=>[String(row._id),row]));
  const unitPolicy=policy||unitPolicyOf(await StoreSettings.findOne({key:'store'}).session(session||null).lean());
  const day=retailDay(new Date(),zone);
  return items.map(item=>{
    const product=byId.get(String(item.product));
    const variant=product?.variants?.find(row=>row.key===item.variant);
    const variantActive=!item.variant || (!!variant && !variant.archived && variant.active!==false);
    const missingSelection=!!product && !item.variant && requiresVariantSelection(product);
    const sellUnit=item.sellUnit||'';
    const sellQuantity=item.sellQuantity??item.quantity;
    const validSellUnit=!sellUnit||productActiveSellingUnits(product,item.variant,unitPolicy).some(unit=>unit.key===sellUnit);
    const valid=!!product && variantActive && !missingSelection && validSellUnit;
    const quoted=valid?priceLine(product,item.variant,sellQuantity,taxEnabled?product.tax:0,0,day,{sellUnit,unitQuantity:sellQuantity,policy:unitPolicy}):null;
    const variantKey=effectiveStockVariant(product,item.variant)||'base';
    let baseAvailable=product?.stock?.[variantKey]||0;
    const useTotalVariantFallback=!!product && !item.variant && !requiresVariantSelection(product) && !hasSeparateBaseSize(product) && baseAvailable<=0 && (product?.available||0)>0;
    if(useTotalVariantFallback && !product.sealedPackTracking){
      baseAvailable=product.available;
    }
    let available=baseAvailable;
    if(valid&&product.sealedPackTracking){
      if(useTotalVariantFallback){
        const activeKeys=(product.variants||[]).filter(v=>!v.archived&&v.active!==false).map(v=>v.key);
        const totalPacks=activeKeys.reduce((sum,vk)=>sum+(product.packStock?.[vk]?.packs?.[sellUnit]||0),0);
        const totalLoose=activeKeys.reduce((sum,vk)=>sum+(product.packStock?.[vk]?.loose||0),0);
        baseAvailable=product.available;
        available=sellUnit?totalPacks*1000:totalLoose;
      }else{
        const packInfo=product.packStock?.[variantKey];
        available=sellUnit?(packInfo?.packs?.[sellUnit]||0)*1000:(packInfo?.loose||0);
      }
    }else if(valid&&quoted?.conversion&&quoted.conversion!==1000){
      available=Math.floor((baseAvailable*1000)/quoted.conversion);
    }
    const variantSnap=normalizeVariantSnapshot(variant,product);
    return {...item,...quoted,sellUnit:quoted?.sellUnit??sellUnit,sellUnitName:quoted?.sellUnitName,sellQuantity:quoted?.sellQuantity??sellQuantity,
      quantity:quoted?.baseQuantity??item.quantity,product:String(item.product),name:product?.name || item.name || 'Unavailable product',
      variantSku:variantSnap?.variantSku||item.variantSku||'',
      variantName:variantSnap?.variantName||item.variantName||'',
      variantType:variantSnap?.variantType||item.variantType||'',
      variantShadeNumber:variantSnap?.variantShadeNumber||item.variantShadeNumber||'',
      variantColor:variantSnap?.variantColor||item.variantColor||'',
      variantFinish:variantSnap?.variantFinish||item.variantFinish||'',
      variantSize:variantSnap?.variantSize||item.variantSize||'',
      variantAttributes:variantSnap?.variantAttributes?.length?variantSnap.variantAttributes:(item.variantAttributes||[]),
      variantImage:variantSnap?.variantImage||product?.images?.[0]||item.variantImage||'',
      available,baseAvailable,unitPrice:quoted?.unitPrice??null,total:quoted?.total??null,active:valid,missingSelection,itemProduct:product,
    };
  });
}
function allowShopping(policy,user) {
  requireThat(policy.mode==='shopping',403,'Shopping requests are disabled in Showroom Mode.');
  requireThat(policy.shoppingBag,403,'The shopping bag is disabled.');
  requireThat(user?.role==='Customer'||policy.guestBrowsing&&policy.guestShopping,401,'Sign in to shop.');
}
function requestContact(contact,customer,policy) {
  const name=customer?.name||contact?.name||'';
  requireThat((!name&&!policy.requireCustomerName)||(name.length>=2 && /\p{L}/u.test(name) && /^[\p{L}\p{M} .’'-]+$/u.test(name)),422,'Enter a valid customer full name.');
  const mobile=contact ? indianMobile(contact.mobile) : indianMobile(customer?.phone)||'';
  requireThat(mobile!==null,422,'Enter a valid Indian mobile number.');
  requireThat(customer||!policy.requireGuestMobile||mobile,422,'A guest mobile number is required.');
  return {name,mobile,kind:customer?'registered':'guest'};
}
async function checkedQuote(grouped,store,session,zone) {
  const categories=new Set((await publicCategories()).map(row=>String(row._id)));
  const quote=await quoteItems(grouped,store.taxEnabled,{session,zone,policy:unitPolicyOf(store)});
  const baseRequested=new Map();
  const totalRequested=new Map();
  for(const item of quote) {
    const product=item.itemProduct;
    if(item.missingSelection)requireThat(false,422,'Please select your preferred '+variantTypeLabel(product).toLowerCase()+' for '+product.name+'.');
    requireThat(item.active && categories.has(String(product.category)) && (!product.subcategory || categories.has(String(product.subcategory))),404,'An item is no longer in the catalogue.');
    validateUnit(product,item.sellQuantity,item.variant,item.sellUnit||'');
    requireThat(item.available>=item.sellQuantity,409,item.name+' no longer has enough stock.');
    const pid=String(item.product);
    totalRequested.set(pid,(totalRequested.get(pid)||0)+item.quantity);
    requireThat((product?.available||0)>=totalRequested.get(pid),409,item.name+' no longer has enough stock.');
    const key=item.product+':'+effectiveStockVariant(product,item.variant||'');
    baseRequested.set(key,(baseRequested.get(key)||0)+item.quantity);
    requireThat(item.baseAvailable>=baseRequested.get(key),409,item.name+' no longer has enough stock.');
  }
  return quote;
}
export async function validateBag(items,user,zone) {
  const store=await StoreSettings.findOne({key:'store'}).lean();
  allowShopping(experienceOf(store),user);
  await checkedQuote(groupItems(items),store,null,zone);
}
function assignRequestQuote(quote) {
  return {
    items: quote.map(({product,variant,variantSku,variantName,variantType,variantShadeNumber,variantColor,variantFinish,variantSize,variantAttributes,variantImage,sellUnit,sellUnitName,sellQuantity,conversion,appliedOffer,quantity,name,sellingPrice,total,discount,savings,originalUnit})=>({
      product,variant,variantSku,variantName,variantType,variantShadeNumber,variantColor,variantFinish,variantSize,variantAttributes,variantImage,sellUnit,sellUnitName,sellQuantity,conversion,appliedOffer,quantity,name,quotedUnit:sellingPrice,quotedTotal:total,quotedDiscount:discount,quotedSavings:savings,quotedMrp:originalUnit,
    })),
    estimatedTotal: quote.reduce((sum,item)=>sum+item.total,0),
    pricingFingerprint: quoteSignature(quote),
    originalTotal: quote.reduce((sum,item)=>sum+item.original,0),
    totalSavings: quote.reduce((sum,item)=>sum+item.savings,0),
  };
}
export async function ownedRequestScope(req) {
  const account=await verifiedCustomer(req);
  const access=req.get('x-shopping-access');
  const scope=[];
  if(account)scope.push({customer:account.id});
  if(req.session?.billDevice)scope.push({billDevice:req.session.billDevice});
  if(typeof access==='string'&&/^[\w-]{43}$/.test(access))scope.push({
    accessDigest:requestAccessDigest(access),accessExpiresAt:{$gt:new Date()},
  });
  return scope;
}
export async function createShoppingRequest({items,contact},user,zone,shoppingContact) {
  const grouped=groupItems(items);
  const access=randomBytes(32).toString('base64url');
  const row=await transaction(async session=>{
    // Serialize issuance with an Owner mode change on the same settings document.
    const store=await StoreSettings.findOneAndUpdate({key:'store','customerExperience.mode':'shopping'},{$inc:{requestRevision:1}},{returnDocument:'after',session});
    requireThat(store,403,'Shopping requests are disabled in Showroom Mode.');
    const policy=experienceOf(store);
    allowShopping(policy,user);
    const customer=shoppingContact?null:await customerFor(user);
    const identity=requestContact(shoppingContact?undefined:contact,customer||shoppingContact,policy);
    const quote=await checkedQuote(grouped,store,session,zone);
    const [request]=await ShoppingRequest.create([{code:randomBytes(5).toString('hex').toUpperCase(),status:'pending',customer:customer?._id,contact:identity,
      billDevice:shoppingContact?.billDevice,
      accessDigest:requestAccessDigest(access),accessExpiresAt:new Date(Date.now()+24*60*60000),qrIssued:policy.qrCheckout,
      expiresAt:new Date(Date.now()+policy.requestExpirationMinutes*60000),currency:store.currency,
      ...assignRequestQuote(quote),
    }],{session});
    return {request,policy};
  });
  return {ticket:{...publicRequest(row.request,row.policy),access,qr:row.policy.qrCheckout?await QRCode.toDataURL(row.request.code,{margin:4,width:384,errorCorrectionLevel:'M'}):undefined},
    staffEstimate:row.request.estimatedTotal,contact:row.request.contact};
}
export async function appendCustomerRequestItems(req,code,items,zone) {
  await expireRequests();
  const scope=await ownedRequestScope(req);
  requireThat(scope.length,404,'Shopping request not found.');
  const row=await transaction(async session=>{
    const store=await StoreSettings.findOneAndUpdate({key:'store','customerExperience.mode':'shopping'},{$inc:{requestRevision:1}},{returnDocument:'after',session});
    requireThat(store,403,'Shopping requests are disabled in Showroom Mode.');
    const policy=experienceOf(store);
    allowShopping(policy,req.user);
    const request=await ShoppingRequest.findOne({code,$or:scope,status:{$in:liveRequestStates},...liveWindow()}).session(session);
    requireThat(request,409,'This billing pass has already been billed, cancelled, or expired. Generate a new one.');
    const existingItems=request.items.map(item=>({
      product:String(item.product),variant:item.variant||'',sellUnit:item.sellUnit||'',quantity:item.sellQuantity??item.quantity,
    }));
    const merged=groupItems([...existingItems,...items]);
    requireThat(merged.length<=80,422,'Shopping pass cannot exceed 80 items.');
    const quote=await checkedQuote(merged,store,session,zone);
    Object.assign(request,assignRequestQuote(quote));
    const extended=new Date(Date.now()+policy.requestExpirationMinutes*60000);
    if(!request.expiresAt||extended>request.expiresAt)request.expiresAt=extended;
    await request.save({session});
    return {request,policy};
  });
  return {ticket:publicRequest(row.request,row.policy),staffEstimate:row.request.estimatedTotal,contact:row.request.contact};
}
export async function updateAdminRequestItems(id,items,actor,zone) {
  await expireRequests();
  const grouped=groupItems(items);
  const {request,quote}=await transaction(async session=>{
    const store=await StoreSettings.findOne({key:'store'}).lean();
    const request=await ShoppingRequest.findOne({_id:id,status:{$in:liveRequestStates},...liveWindow()}).session(session);
    requireThat(request,409,'This shopping request is unavailable, expired, or already billed.');
    const quote=await checkedQuote(grouped,store,session,zone);
    Object.assign(request,assignRequestQuote(quote));
    request.assignedTo=actor;
    await request.save({session});
    await audit(actor,'update-items','shopping-request',request.id,{count:request.items.length},session);
    return {request,quote};
  });
  const quoteKey=quoteSignature(quote);
  const customer=request.customer?await Customer.findById(request.customer).select('name phone').lean():null;
  return {...staffRecord({...request.toObject(),customer}),quote:quoteKey,priceChanged:false,
    items:quote.map(({itemProduct,...item})=>({...item,productDetails:itemProduct||null}))};
}
export const requestAccessDigest=value=>createHash('sha256').update(value).digest('hex');
export function publicRequest(row,policy) {
  return {code:row.code,status:requestedState(row.status),createdAt:row.createdAt,expiresAt:requestDeadline(row),productCount:row.items.length,
    quantity:row.items.reduce((sum,item)=>sum+item.quantity,0),estimatedTotal:policy.prices?row.estimatedTotal:undefined,
    originalTotal:policy.prices?row.originalTotal:undefined,totalSavings:policy.prices?row.totalSavings:undefined,currency:row.currency || 'INR'};
}
export async function getPublicRequest(code,policy) {
  const now=new Date();
  await ShoppingRequest.updateOne({code,status:{$in:liveRequestStates},...pastWindow(now)},{$set:{status:'expired'}});
  const row=await ShoppingRequest.findOne({code}).lean();
  requireThat(row,404,'Shopping request not found.');
  return publicRequest(row,policy);
}
const staffContact=row=>({
  name:row.contact?.name||row.customer?.name||'',
  mobile:row.contact?.mobile||row.customer?.phone||'',
  kind:row.contact?.kind||(row.customer?'registered':'guest'),
});
const staffRecord=row=>({...row,contact:staffContact(row),status:requestedState(row.status),expiresAt:requestDeadline(row)});
async function searchRequests(q) {
  if(!q)return {};
  const pattern={$regex:escapeRegex(q),$options:'i'};
  const mobile=indianMobile(q);
  const match=[{code:{$regex:'^'+escapeRegex(q.toUpperCase())}},{'contact.name':pattern}];
  if(mobile)match.push({'contact.mobile':mobile});
  const matches=await Customer.find({$or:[{name:pattern},...(mobile?[{phone:{$regex:mobile.split('').join('[ -]*')+'$'}}]:[])]}).select('_id').limit(200).lean();
  if(matches.length)match.push({customer:{$in:matches.map(row=>row._id)},'contact.name':{$in:[null,'']}});
  return {$or:match};
}
export async function staffRequests({code,q}) {
  await expireRequests();
  const filter=code?{code}:{status:{$in:liveRequestStates},...await searchRequests(q)};
  const rows=await ShoppingRequest.find(filter).sort({createdAt:-1}).limit(100).populate('customer','name phone').lean();
  return rows.map(staffRecord);
}
export async function retrieveRequest({code,id,processing,actor,zone}) {
  await expireRequests();
  const row=await transaction(async session=>{
    const item=await ShoppingRequest.findOne(code?{code}:{_id:id}).session(session);
    requireThat(item,404,'Shopping request not found.');
    requireThat(item.status!=='completed',409,'This shopping request has already been billed.');
    requireThat(item.status!=='cancelled',409,'This shopping request was cancelled.');
    requireThat(item.status!=='expired'&&requestDeadline(item)>new Date(),410,'This shopping request has expired.');
    requireThat(liveRequestStates.includes(item.status),409,'This shopping request is unavailable.');
    const desired=processing?'processing':'retrieved';
    if(item.status!==desired && item.status!=='processing') {
      item.status=desired;
      item.assignedTo=actor;
      if(processing)item.processedAt=new Date();else item.retrievedAt=new Date();
      await item.save({session});
      await audit(actor,desired,'shopping-request',item.id,{},session);
    }
    return item;
  });
  const store=await StoreSettings.findOne({key:'store'}).lean();
  const quote=await quoteItems(row.items.map(item=>item.toObject()),store.taxEnabled,{zone});
  const quoteKey=quoteSignature(quote);
  const customer=row.customer?await Customer.findById(row.customer).select('name phone').lean():null;
  return {...staffRecord({...row.toObject(),customer}),quote:quoteKey,priceChanged:!!row.pricingFingerprint&&row.pricingFingerprint!==quoteKey,
    items:quote.map(({itemProduct,...item})=>({...item,productDetails:itemProduct||null}))};
}
export async function cancelShoppingRequest(id,actor) {
  await expireRequests();
  await transaction(async session=>{
    const result=await ShoppingRequest.updateOne({_id:id,status:{$in:liveRequestStates},...liveWindow()},{$set:{status:'cancelled',cancelledAt:new Date()}},{session});
    requireThat(result.modifiedCount,409,'This request is no longer active.');
    await audit(actor,'cancel','shopping-request',id,{},session);
  });
}

export async function requestHistory({q,status,page,limit}) {
  await expireRequests();
  const filter={...await searchRequests(q),...(status&&{status:status==='pending'?{$in:['pending','open']}:status})};
  const [rows,total]=await Promise.all([
    ShoppingRequest.find(filter).sort({createdAt:-1,_id:-1}).skip((page-1)*limit).limit(limit).populate('customer','name phone').populate('assignedTo','name').lean(),
    ShoppingRequest.countDocuments(filter),
  ]);
  return {items:rows.map(staffRecord),total};
}
export async function requestRecord(id) {
  await expireRequests();
  const row=await ShoppingRequest.findById(id).populate('customer','name phone').populate('assignedTo','name').lean();
  requireThat(row,404,'Shopping request not found.');
  return staffRecord(row);
}
