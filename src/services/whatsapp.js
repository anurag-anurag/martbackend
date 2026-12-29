import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { internationalMobile,whatsappModes } from '../../Shared/whatsapp.mjs';
import { SALES } from '../auth.js';
import { audit,transaction } from '../db.js';
import { requireThat } from '../domain.js';
import { Notification,Payment,Sale,StoreSettings } from '../models.js';
import { notify } from '../notifications.js';
import { writeInvoiceTo } from './invoices.js';

const defaults={mode:'free',pdf:true,retry:true,english:'',hindi:''};
export function whatsappSettings(row) {
  const saved=row?.whatsappBilling;
  return {...defaults,...Object.fromEntries(Object.keys(defaults).filter(key=>saved?.[key]!==undefined).map(key=>[key,saved[key]])),
    mode:whatsappModes.includes(saved?.mode)?saved.mode:defaults.mode};
}
const currentSettings=async()=>whatsappSettings(await StoreSettings.findOne({key:'store'}).select('whatsappBilling').lean());
const announce=(io)=>io?.to(SALES.map(role=>'role:'+role)).emit('invoice:delivery');
export const whatsappConfigured=config=>Boolean(config?.WHATSAPP_GRAPH_VERSION&&config.WHATSAPP_PHONE_NUMBER_ID&&config.WHATSAPP_ACCESS_TOKEN&&config.WHATSAPP_APP_SECRET&&config.WHATSAPP_VERIFY_TOKEN);
export async function readWhatsappConfiguration(config) {
  return {settings:await currentSettings(),configured:whatsappConfigured(config),testRecipientConfigured:!!config.WHATSAPP_TEST_RECIPIENT};
}
export async function whatsappAvailability(config) {
  return {mode:(await currentSettings()).mode,configured:whatsappConfigured(config)};
}
export async function requireCloudMode() {
  const settings=await currentSettings();
  requireThat(settings.mode==='cloud',409,'Select Official Automatic Cloud API to use the Cloud API.');
  return settings;
}
export async function saveWhatsappConfiguration(actor,value) {
  await transaction(async session=>{
    await StoreSettings.updateOne({key:'store'},{$set:{whatsappBilling:value}},{session});
    await audit(actor,'update','whatsapp-billing','store',{mode:value.mode},session);
  });
}
const templateFor=(settings,locale)=>locale==='hi'&&settings.hindi?{name:settings.hindi,code:'hi'}:{name:settings.english,code:'en_IN'};
const acceptedPayments=(payments,total)=>total>0&&payments.filter(row=>row.method!=='credit'&&row.type!=='refund').reduce((sum,row)=>sum+row.amount,0)===total;
export function initialDelivery(data,buyer,settings,locale,actor,total,configured) {
  if(settings.mode!=='cloud'||!data.whatsappConsent||!buyer?.mobile)return undefined;
  return {consentAt:new Date(),consentBy:actor,status:configured&&templateFor(settings,locale).name&&acceptedPayments(data.payments,total)?'pending':'not-requested',nextAt:new Date(),attempts:0};
}
const money=(amount,currency)=>new Intl.NumberFormat('en-IN',{style:'currency',currency:currency||'INR'}).format(amount/100);
const methodLabel={cash:'Cash',card:'Card',upi:'UPI',credit:'Customer credit'};
export const paymentMethods=payments=>[...new Set(payments.map(row=>methodLabel[row.method]||row.method))].join(' + ');

function safeFailure(message,{retry=false,uncertain=false}={}) {
  return Object.assign(new Error(message),{safe:true,retry,uncertain});
}
export function metaClient(config,fetcher=fetch) {
  const url='https://graph.facebook.com/'+config.WHATSAPP_GRAPH_VERSION+'/'+config.WHATSAPP_PHONE_NUMBER_ID;
  return async (edge='',body)=>{
    const sending=edge==='/messages';
    let response;
    try{
      response=await fetcher(url+edge,{method:body?'POST':'GET',redirect:'error',headers:{
        Authorization:'Bearer '+config.WHATSAPP_ACCESS_TOKEN,
        ...(typeof body==='string'&&{'Content-Type':'application/json'}),
      },body,signal:AbortSignal.timeout(15000)});
    }catch{throw safeFailure(sending?'Meta did not confirm acceptance. Check delivery before resending.':'Could not reach Meta.',{retry:!sending,uncertain:sending});}
    const payload=await response.json().catch(()=>null);
    if(response.ok&&payload)return payload;
    const retry=response.status===429||(!sending&&response.status>=500);
    const uncertain=sending&&(response.status>=500||response.ok);
    if(uncertain)throw safeFailure('Meta did not confirm acceptance. Check delivery before resending.',{uncertain});
    const code=Number(payload?.error?.code);
    throw safeFailure('Meta rejected the request (HTTP '+response.status+(code>0?', code '+code:'')+').',{retry});
  };
}
async function invoicePdf(sale,payments,zone) {
  const chunks=[];
  const stream=new Writable({write(chunk,_encoding,done){chunks.push(chunk);done();}});
  const completion=finished(stream);
  writeInvoiceTo(stream,sale,payments,zone,{customerView:true});
  await completion;
  return Buffer.concat(chunks);
}
export function deliveryView(sale,{mode='free',configured=false}={}) {
  const row=sale.whatsapp;
  const status=row?.status||'not-requested';
  return {mode,status:mode==='cloud'&&!configured&&['not-requested','pending','sending'].includes(status)?'not-configured':status,
    consent:!!row?.consentAt,lastAttemptAt:row?.lastAttemptAt,failure:row?.failure,messageId:row?.messageId,configured};
}
export async function queueInvoice(sale,config,{actor,test=false,consent=false,name,mobile}={}) {
  const settings=await requireCloudMode();
  requireThat(whatsappConfigured(config),409,'WhatsApp is not configured.');
  requireThat(templateFor(settings,sale.invoice.locale).name,409,'Configure an approved WhatsApp invoice template first.');
  const prior=sale.whatsapp;
  const recipient=prior?.consentAt?sale.buyer?.mobile:internationalMobile(mobile||sale.buyer?.mobile);
  requireThat(recipient&&(prior?.consentAt||consent),422,'Confirm WhatsApp consent and enter a valid mobile number.');
  if(test)requireThat(recipient===internationalMobile(config.WHATSAPP_TEST_RECIPIENT),422,'Use a consented invoice for the configured Meta test recipient.');
  const paid=await Payment.find({sale:sale._id,type:'sale'}).lean();
  requireThat(acceptedPayments(paid,sale.total),409,'The invoice needs a confirmed payment in full before sending.');
  const statuses=['not-requested','failed','sent','delivered','read'];
  const filter={_id:sale._id,$and:[{$or:[{'whatsapp.status':{$in:statuses}},{'whatsapp.status':{$exists:false}}]},
    {'whatsapp.attemptId':prior?.attemptId||null},{'whatsapp.status':prior?.status||null}]};
  const result=await Sale.findOneAndUpdate(filter,{$set:{
    buyer:{name:(!prior?.consentAt&&name)||sale.buyer?.name||'Walk-in Customer',mobile:recipient},
    whatsapp:{status:'pending',consentAt:prior?.consentAt||new Date(),consentBy:prior?.consentBy||actor,nextAt:new Date(),attempts:0},
  }},{returnDocument:'after'}).lean();
  requireThat(result,409,'This invoice already has a delivery in progress or its status changed. Refresh before resending.');
  return deliveryView(result,{mode:'cloud',configured:true});
}
async function deliveryNotice(io,sale,status) {
  await notify(io,{key:'whatsapp:'+sale._id+':'+sale.whatsapp.attemptId+':'+status,kind:'whatsapp-delivery',title:'WhatsApp invoice '+status,
    message:(sale.buyer?.name||'Walk-in Customer')+' · '+sale.number+' · '+status,invoiceNumber:sale.number,roles:SALES,severity:status==='failed'?'warning':'info'}).catch(()=>{});
}
const active=(sale,phase)=>({_id:sale._id,'whatsapp.attemptId':sale.whatsapp.attemptId,'whatsapp.status':'sending',...(phase&&{'whatsapp.phase':phase})});
const setValues=values=>Object.fromEntries(Object.entries(values).map(([key,value])=>['whatsapp.'+key,value]));
async function cloudPaused(sale) {
  if((await currentSettings()).mode==='cloud')return false;
  await Sale.updateOne(active(sale),{$set:setValues({status:'pending',nextAt:new Date()}),$inc:{'whatsapp.attempts':-1}});
  return true;
}
export async function processInvoiceDelivery(config,io,call=metaClient(config),now=new Date()) {
  if(!whatsappConfigured(config))return false;
  const settings=await currentSettings();
  if(settings.mode!=='cloud')return false;
  const abandoned=await Sale.findOneAndUpdate({'whatsapp.status':'sending','whatsapp.leaseUntil':{$lte:now},$or:[{'whatsapp.phase':'dispatch'},{'whatsapp.attempts':{$gte:4}}]},
    {$set:setValues({status:'failed',failure:'Meta acceptance is unknown. Check delivery before resending.'})},{returnDocument:'after'}).lean();
  if(abandoned){announce(io);await deliveryNotice(io,abandoned,'failed');}
  const leaseUntil=new Date(+now+120000);
  const sale=await Sale.findOneAndUpdate({'whatsapp.consentAt':{$exists:true},'whatsapp.attempts':{$lt:4},$or:[
    {'whatsapp.status':'pending','whatsapp.nextAt':{$lte:now}},
    {'whatsapp.status':'sending','whatsapp.phase':'prepare','whatsapp.leaseUntil':{$lte:now}},
  ]},{$set:setValues({status:'sending',phase:'prepare',leaseUntil,attemptId:randomUUID(),lastAttemptAt:now,failure:''}),
    $inc:{'whatsapp.attempts':1}},{sort:{'whatsapp.nextAt':1},returnDocument:'after'}).lean();
  if(!sale)return Boolean(abandoned);
  try{
    const template=templateFor(settings,sale.invoice.locale);
    if(!template.name||!sale.buyer?.mobile)throw safeFailure('Approved template or consented mobile is missing.');
    const payments=await Payment.find({sale:sale._id,type:'sale'}).lean();
    if(!acceptedPayments(payments,sale.total))throw safeFailure('Payment in full could not be verified.');
    const filename=sale.number+'.pdf';
    const components=[];
    if(settings.pdf){
      const form=new FormData();
      form.set('messaging_product','whatsapp');
      form.set('type','application/pdf');
      form.set('file',new Blob([await invoicePdf(sale,payments,config.STORE_TIMEZONE)],{type:'application/pdf'}),filename);
      if(await cloudPaused(sale))return false;
      const media=await call('/media',form);
      if(!media.id)throw safeFailure('Meta did not return a PDF media ID.',{retry:true});
      components.push({type:'header',parameters:[{type:'document',document:{id:media.id,filename}}]});
    }
    const name=sale.buyer.name||'Walk-in Customer';
    components.push({type:'body',parameters:[name,sale.invoice.name,sale.number,money(sale.total,sale.invoice.currency),paymentMethods(payments)]
      .map(text=>({type:'text',text:String(text).replace(/\s+/g,' ').trim()}))});
    const claimed=await Sale.updateOne(active(sale,'prepare'),{$set:setValues({phase:'dispatch',leaseUntil:new Date(Date.now()+120000)})});
    if(!claimed.modifiedCount)return true;
    const payload=JSON.stringify({messaging_product:'whatsapp',to:sale.buyer.mobile.slice(1),type:'template',biz_opaque_callback_data:sale.whatsapp.attemptId,
      template:{name:template.name,language:{code:template.code},components}});
    if(await cloudPaused(sale))return false;
    const accepted=await call('/messages',payload);
    const messageId=accepted.messages?.[0]?.id;
    if(!messageId)throw safeFailure('Meta did not confirm acceptance. Check delivery before resending.',{uncertain:true});
    await Sale.updateOne(active(sale,'dispatch'),{$set:setValues({status:'sent',messageId,failure:''})});
    announce(io);
  }catch(error){
    const retry=settings.retry&&error.retry&&sale.whatsapp.attempts<4;
    const status=retry?'pending':'failed';
    const failure=error.safe?error.message:'Invoice delivery could not be completed.';
    const update=await Sale.updateOne(active(sale),{$set:setValues({status,failure,nextAt:new Date(+now+30000*2**(sale.whatsapp.attempts-1))})});
    if(update.modifiedCount){announce(io);if(!retry)await deliveryNotice(io,sale,'failed');}
  }
  return true;
}
const notifiedDelivered=sale=>Notification.exists({key:'whatsapp:'+sale._id+':'+sale.whatsapp.attemptId+':delivered'});
const fromStatus={
  sent:['sending'],delivered:['sending','sent','failed'],read:['sending','sent','delivered','failed'],failed:['sending','sent'],
};
export async function applyDeliveryEvent(io,event) {
  const allowed=fromStatus[event.status];
  if(!allowed||typeof event.id!=='string'||!event.id)return;
  const candidate=[{'whatsapp.messageId':event.id}];
  if(typeof event.biz_opaque_callback_data==='string'&&event.biz_opaque_callback_data){
    candidate.push({'whatsapp.attemptId':event.biz_opaque_callback_data,'whatsapp.messageId':null,'whatsapp.phase':'dispatch'});
  }
  const failure=event.status==='failed'?'Meta reported delivery failure'+(Number(event.errors?.[0]?.code)>0?' (code '+Number(event.errors[0].code)+').':'.'):'';
  const row=await Sale.findOneAndUpdate({$or:candidate,'whatsapp.status':{$in:allowed}},{$set:setValues({status:event.status,messageId:event.id,failure})},{returnDocument:'after'}).lean();
  if(row){announce(io);if(['delivered','failed'].includes(event.status)||(event.status==='read'&&!await notifiedDelivered(row)))await deliveryNotice(io,row,event.status);}
}
