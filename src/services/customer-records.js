import { z } from 'zod';
import mongoose from 'mongoose';
import { internationalMobile } from '../../Shared/whatsapp.mjs';
import { Customer, Payment, Sale, Session, ShoppingRequest, User } from '../models.js';
import { audit, transaction } from '../db.js';
import { escapeRegex, requireThat } from '../domain.js';
import * as v from '../validation.js';

const text = limit => z.string().trim().max(limit)
  .refine(value=>!/\p{Cc}/u.test(value.replace(/[\t\r\n]/g,'')),'Text contains unsupported control characters.');
const phone = text(45).refine(value=>!value||!!internationalMobile(value),'Enter a valid mobile number.');
const fields = {
  name: v.required(120),
  email: v.email.or(z.literal('')).optional(),
  phone,
  address: text(500).optional(),
  notes: text(2000).optional(),
};
export const customerShape=z.object({...fields,phone:phone.refine(Boolean,'Mobile number is required.')}).strict();
export const customerPatch=z.object(fields).partial().strict().refine(value=>Object.keys(value).length>0,'Provide at least one field.');
export const customerListQuery=z.object({
  q:v.string(120).default(''),status:z.enum(['active','archived','all']).default('active'),
  source:z.enum(['website','in-store','guest','legacy']).optional(),
  page:z.coerce.number().int().min(1).max(100000).default(1),
  limit:z.coerce.number().int().min(1).max(100).default(30),
}).strict();
export const customerHistoryQuery=z.object({
  page:z.coerce.number().int().min(1).max(100000).default(1),
  limit:z.coerce.number().int().min(1).max(100).default(100),
}).strict();
export const creditBalance = payments => payments.reduce((sum, payment) => sum + (payment.type === 'sale' ? payment.amount : -payment.amount), 0);

const summary='name email phone source status createdAt updatedAt archivedAt user mobileVerifiedAt';
const managers=['Owner','Admin'];
const duplicateMessage='A customer already uses this mobile number or email. Search for the existing customer.';

function identityPhone(canonical) {
  const sep='[\\s()-]*';
  const digits=canonical.slice(1);
  const number=value=>Array.from(value).join(sep);
  // Legacy records may spell the same Indian number with a trunk or country prefix.
  const prefix=digits.startsWith('91')&&digits.length===12
    ? '(?:(?:\\+?'+number('91')+'|0)'+sep+')?'+number(digits.slice(2))
    : '\\+'+sep+number(digits);
  return new RegExp('^'+sep+prefix+sep+'$');
}
export const samePhone = phoneKey => [{phoneKey},{phoneKey:{$exists:false},phone:identityPhone(phoneKey)}];
export function contactValues(data) {
  return {
    ...data,
    ...(Object.hasOwn(data,'email')&&{emailKey:data.email?.trim().toLowerCase()||undefined}),
    ...(Object.hasOwn(data,'phone')&&{phone:internationalMobile(data.phone)||data.phone,phoneKey:internationalMobile(data.phone)||undefined}),
  };
}
export async function ensureUniqueContact({emailKey,phoneKey}, session, except, message=duplicateMessage) {
  const aliases=[];
  if(emailKey)aliases.push({emailKey},{emailKey:{$exists:false},email:new RegExp('^'+escapeRegex(emailKey)+'$','i')});
  if(phoneKey)aliases.push(...samePhone(phoneKey));
  if(!aliases.length)return;
  const existing=await Customer.exists({...(except&&{_id:{$ne:except}}),$or:aliases}).session(session);
  requireThat(!existing,409,message);
}

export function publicCustomer(row, { privateDetails=false } = {}) {
  return {
    _id:row._id,name:row.name,email:row.email||'',phone:row.phone||'',
    source:row.source||'legacy',status:row.status||'active',registered:!!row.user,mobileVerified:!!row.mobileVerifiedAt,
    createdAt:row.createdAt,updatedAt:row.updatedAt,archivedAt:row.archivedAt,
    ...(privateDetails&&{address:row.address||'',notes:row.notes||''}),
  };
}

export async function listCustomerRecords(data,legacy) {
  const filter=data.status==='all'?{}:data.status==='archived'?{status:'archived'}:{status:{$ne:'archived'}};
  if(data.source)Object.assign(filter,data.source==='legacy'?{source:{$in:[null,'legacy']}}:{source:data.source});
  if(data.q){
    const search=new RegExp(escapeRegex(data.q),'i');
    filter.$or=['name','email','phone','phoneKey'].map(field=>({[field]:search}));
    const digits=data.q.replace(/[\s+()-]/g,'');
    if(/^\d{3,15}$/.test(digits))filter.$or.push({phone:new RegExp(Array.from(digits).join('[\\s()-]*'))});
  }
  const listing=Customer.find(filter).select(summary).sort({name:1,_id:1}).skip(legacy?0:(data.page-1)*data.limit).limit(legacy?500:data.limit).lean();
  if(legacy)return (await listing).map(row=>publicCustomer(row));
  const [rows,total]=await Promise.all([listing,Customer.countDocuments(filter)]);
  const counts=rows.length?await Sale.aggregate([
    {$match:{customer:{$in:rows.map(row=>row._id)}}},
    {$group:{_id:'$customer',count:{$sum:1}}},
  ]):[];
  const countByCustomer=new Map(counts.map(row=>[String(row._id),row.count]));
  return {items:rows.map(row=>({...publicCustomer(row),purchaseCount:countByCustomer.get(String(row._id))||0})),total,page:data.page};
}

export async function readCustomerRecord(id, role) {
  const privateDetails=managers.includes(role);
  const query=Customer.findById(id).select(summary);
  if(privateDetails)query.select('+address +notes');
  const row=await query.lean();
  requireThat(row,404,'Customer not found.');
  return publicCustomer(row,{privateDetails});
}

export async function saveCustomerRecord(id, data, actor) {
  const privateDetails=managers.includes(actor.role);
  requireThat(privateDetails||!Object.hasOwn(data,'address')&&!Object.hasOwn(data,'notes'),403,'Customer address and notes require manager access.');
  try{
    return await transaction(async session=>{
      const values=contactValues(data);
      const row=id?await Customer.findById(id).select('+address +notes +phoneKey +emailKey +verifiedMobile').session(session):new Customer({source:'in-store',createdBy:actor.id});
      requireThat(row,404,'Customer not found.');
      requireThat(row.status!=='archived',409,'Restore the customer before editing their profile.');
      if(id){
        // Keep unchanged legacy contacts editable even if duplicates already exist.
        if(data.email!==undefined&&(row.email||'').toLowerCase()===(values.email||'')){delete values.email;delete values.emailKey;}
        if(data.phone!==undefined&&(row.phone||'')===data.phone){delete values.phone;delete values.phoneKey;}
      }
      await ensureUniqueContact(values,session,id);
      if(row.verifiedMobile&&values.phone!==undefined&&values.phone!==row.verifiedMobile){
        row.set({verifiedMobile:undefined,mobileVerifiedAt:undefined});
        if(row.user)await Session.deleteMany({user:row.user,verifiedMobile:{$exists:true}},{session});
      }
      row.set(values);
      await row.save({session});
      if(row.user&&data.name!==undefined)await User.updateOne({_id:row.user,role:'Customer'},{$set:{name:row.name}},{session});
      await audit(actor.id,id?'update':'create','customer',row.id,{fields:Object.keys(data)},session);
      return publicCustomer(row,{privateDetails});
    });
  }catch(error){
    if(error.code===11000&&(error.keyPattern?.phoneKey||error.keyPattern?.emailKey))requireThat(false,409,duplicateMessage);
    throw error;
  }
}

export async function setCustomerArchived(id, archive, actor) {
  return transaction(async session=>{
    const row=await Customer.findById(id).select('+address +notes').session(session);
    requireThat(row,404,'Customer not found.');
    if((row.status==='archived')===archive)return publicCustomer(row,{privateDetails:true});
    row.status=archive?'archived':'active';
    row.archivedAt=archive?new Date():undefined;
    await row.save({session});
    await audit(actor,archive?'archive':'restore','customer',row.id,{},session);
    return publicCustomer(row,{privateDetails:true});
  });
}

export async function customerHistory(id, {page,limit}) {
  requireThat(await Customer.exists({_id:id}),404,'Customer not found.');
  const match={customer:new mongoose.Types.ObjectId(id)};
  const refundTotal={$sum:{$map:{input:{$ifNull:['$refunds',[]]},as:'refund',in:{$add:['$$refund.net','$$refund.tax']}}}};
  const [sales,payments,groups]=await Promise.all([
    Sale.find({customer:id}).sort({createdAt:-1,_id:-1}).skip((page-1)*limit).limit(limit).lean(),
    Payment.find({customer:id,$or:[{method:'credit'},{type:'credit-collection'}]}).sort({createdAt:-1,_id:-1}).lean(),
    Sale.aggregate([{$match:match},{$group:{
      _id:{$ifNull:['$invoice.currency','INR']},count:{$sum:1},last:{$max:'$createdAt'},
      gross:{$sum:'$total'},refunded:{$sum:refundTotal},
    }}]),
  ]);
  const references=sales.filter(row=>row.request&&!row.requestCode).map(row=>row.request);
  if(references.length){
    const codes=new Map((await ShoppingRequest.find({_id:{$in:references}}).select('code').lean()).map(row=>[String(row._id),row.code]));
    for(const row of sales)if(row.request&&!row.requestCode)row.requestCode=codes.get(String(row.request));
  }
  const total=groups.reduce((sum,row)=>sum+row.count,0);
  const statistics={
    purchaseCount:total,
    latestPurchase:groups.reduce((latest,row)=>!latest||row.last>latest?row.last:latest,null),
    currencies:groups.map(row=>({currency:row._id,gross:row.gross,refunded:row.refunded,net:row.gross-row.refunded})),
  };
  return {sales,payments,balance:creditBalance(payments),statistics,total,page};
}
