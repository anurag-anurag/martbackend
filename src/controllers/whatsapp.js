import { createHmac,timingSafeEqual } from 'node:crypto';
import { requireThat } from '../domain.js';
import { Sale } from '../models.js';
import { readSale } from '../services/billing.js';
import { applyDeliveryEvent,metaClient,queueInvoice,readWhatsappConfiguration,saveWhatsappConfiguration,whatsappConfigured,whatsappAvailability,requireCloudMode } from '../services/whatsapp.js';

const configOf=req=>req.app.get('whatsappConfig');
const same=(given,expected)=>{
  if(typeof given!=='string'||!expected)return false;
  const a=Buffer.from(given),b=Buffer.from(expected);
  return a.length===b.length&&timingSafeEqual(a,b);
};
export function verifyWebhook(req,res) {
  const config=configOf(req);
  requireThat(req.query['hub.mode']==='subscribe'&&same(req.query['hub.verify_token'],config.WHATSAPP_VERIFY_TOKEN)&&
    typeof req.query['hub.challenge']==='string'&&/^\d{1,30}$/.test(req.query['hub.challenge']),403,'Verification failed.');
  res.type('text/plain').send(req.query['hub.challenge']);
}
export async function acceptWebhook(req,res) {
  const config=configOf(req);
  requireThat(config.WHATSAPP_APP_SECRET&&config.WHATSAPP_PHONE_NUMBER_ID&&Buffer.isBuffer(req.body),403,'Webhook unavailable.');
  const expected='sha256='+createHmac('sha256',config.WHATSAPP_APP_SECRET).update(req.body).digest('hex');
  requireThat(same(req.get('x-hub-signature-256'),expected),403,'Invalid webhook signature.');
  let payload;
  try{payload=JSON.parse(req.body);}catch{return res.sendStatus(400);}
  if(payload?.object==='whatsapp_business_account'){
    for(const entry of payload.entry||[]){
      for(const change of entry.changes||[]){
        if(change.field!=='messages'||String(change.value?.metadata?.phone_number_id)!==config.WHATSAPP_PHONE_NUMBER_ID)continue;
        for(const status of change.value.statuses||[])await applyDeliveryEvent(req.app.get('io'),status);
      }
    }
  }
  res.sendStatus(200);
}
export const getBillingSettings=async(req,res)=>res.json(await readWhatsappConfiguration(configOf(req)));
export const getBillingAvailability=async(req,res)=>res.json(await whatsappAvailability(configOf(req)));
export async function saveBillingSettings(req,res) {
  await saveWhatsappConfiguration(req.user.id,req.validatedBody);
  req.app.get('io')?.emit('invoice:delivery');
  return getBillingSettings(req,res);
}
export async function connectionTest(req,res) {
  await requireCloudMode();
  const config=configOf(req);
  requireThat(whatsappConfigured(config),409,'Complete the backend WhatsApp configuration first.');
  let data;
  try{data=await metaClient(config)('?fields=id,display_phone_number');}
  catch(error){requireThat(false,422,error.safe?error.message:'Could not verify the Meta connection.');}
  requireThat(data.id===config.WHATSAPP_PHONE_NUMBER_ID,422,'Meta returned a different sender.');
  res.json({connected:true,displayNumber:data.display_phone_number});
}
export async function sendTestInvoice(req,res) {
  const row=await Sale.findOne({number:req.validatedBody.number.toUpperCase()}).lean();
  requireThat(row,404,'Invoice not found.');
  res.status(202).json(await queueInvoice(row,configOf(req),{actor:req.user.id,test:true}));
}
export async function sendInvoice(req,res) {
  res.status(202).json(await queueInvoice(await readSale(req),configOf(req),{actor:req.user.id,...req.validatedBody}));
}
