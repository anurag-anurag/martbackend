import { indianMobile } from './shopping.mjs';

export const whatsappModes=['free','cloud','disabled'];

export function internationalMobile(value) {
  const compact=(value||'').trim().replace(/[\s()-]/g,'');
  const indian=indianMobile(compact);
  if(indian)return '+91'+indian;
  return /^\+(?!91)[1-9]\d{7,14}$/.test(compact)?compact:'';
}

export function whatsappChatLink(phone,text) {
  const number=internationalMobile(phone);
  return number?'https://wa.me/'+number.slice(1)+'?text='+encodeURIComponent(text):'';
}
