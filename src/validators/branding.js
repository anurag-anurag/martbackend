import { z } from 'zod';
import { email,image,required,string } from './retail.js';

const optionalEmail=email.or(z.literal('')).default('');
const phone=string(45).regex(/^[+0-9 ()-]*$/).default('');
const clock=z.string().regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/).or(z.literal('')).default('');
const url=string(400).refine(value=>{
  if(!value)return true;
  try{const parsed=new URL(value);return parsed.protocol==='https:'&&!parsed.username&&!parsed.password&&!!parsed.hostname;}
  catch{return false;}
},'Enter a secure HTTPS address.').default('');
const logo=image.or(z.literal('')).default('');
const color=z.string().regex(/^#[a-fA-F0-9]{6}$/).or(z.literal('')).default('');
const social=z.object({instagram:url,facebook:url,github:url,linkedin:url}).strict();
export const brandingSchema=z.object({
  storeName:required(),storeLogo:logo,tagline:string(120),description:string(380),favicon:logo,brandColor:color,accentColor:color,phone,whatsapp:phone,email:optionalEmail,address:string(600),
  maps:url,opens:clock,closes:clock,closedDay:z.enum(['','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday']).default(''),
  showFooter:z.boolean(),animateFooter:z.boolean(),showDeveloper:z.boolean(),developerName:required(60),developerLogo:logo,
  developerEmail:optionalEmail,portfolio:url,storeSocial:social,developerSocial:social,
  policies:z.object({faq:string(6000),privacy:string(6000),terms:string(6000),returns:string(6000),support:string(6000)}).strict(),
}).strict().superRefine((value,ctx)=>{
  if(value.whatsapp&&value.whatsapp.replace(/\D/g,'').length<8)ctx.addIssue({code:'custom',path:['whatsapp'],message:'Enter the number with its country code.'});
});

