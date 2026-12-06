import { StoreSettings } from '../models.js';
import { audit,transaction } from '../db.js';

const social={instagram:'',facebook:'',github:'',linkedin:''};
export function brandingOf(row) {
  const settings=row?.branding || {};
  return {storeName:row?.name||'SmartMart 360',storeLogo:row?.logo||'',phone:row?.phone||'',address:row?.address||'',
    tagline:'Discover more. Shop smarter.',description:'Your everyday shopping, reimagined with technology.',favicon:'',brandColor:'',accentColor:'',
    whatsapp:'',email:'',maps:'',opens:'',closes:'',closedDay:'',showFooter:true,animateFooter:true,showDeveloper:true,
    developerName:"Anurag Code's",developerLogo:'',developerEmail:'',portfolio:'',...settings,
    storeSocial:{...social,...settings.storeSocial},developerSocial:{...social,...settings.developerSocial},
    policies:{faq:'',privacy:'',terms:'',returns:'',support:'',...settings.policies}};
}
export const readBranding=async()=>brandingOf(await StoreSettings.findOne({key:'store'}).lean());
export async function saveBranding(actor,settings) {
  return transaction(async session=>{
    const {storeName,storeLogo,phone,address,...branding}=settings;
    const row=await StoreSettings.findOneAndUpdate({key:'store'},{$set:{name:storeName,logo:storeLogo,phone,address,branding}},{session,new:true}).lean();
    await audit(actor,'update','store-branding','store',{},session);
    return brandingOf(row);
  });
}

