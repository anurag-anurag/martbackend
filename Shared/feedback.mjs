export const profiles=['success','information','warning','error','critical','product-added','favourite-added','qr-created','qr-scan','shopping-request','payment','low-stock','out-of-stock','billing'];
export const noticeKinds=['low-stock','out-of-stock','expiring','expired','new-sale','shopping-request','stock-adjustment','mrp-updated','supplier-due','daily-summary','refund','product-added','product-updated','offer-expiring','generation-ready','generation-failed','whatsapp-delivery','system'];
export const feedbackDefaults={enabled:true,sound:false,vibration:false,volume:45,desktop:false,desktopAllowed:false,quietStart:'',quietEnd:'',critical:true,profiles:{},muted:[]};
export const feedbackOf=(defaults,personal)=>({...feedbackDefaults,...defaults,...personal,profiles:{...defaults?.profiles,...personal?.profiles},desktopAllowed:!!defaults?.desktopAllowed});
export function isQuiet({quietStart,quietEnd},date=new Date()) {
  if(!quietStart||!quietEnd||quietStart===quietEnd)return false;
  const current=String(date.getHours()).padStart(2,'0')+':'+String(date.getMinutes()).padStart(2,'0');
  return quietStart<quietEnd?current>=quietStart&&current<quietEnd:current>=quietStart||current<quietEnd;
}

