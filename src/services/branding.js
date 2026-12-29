import { StoreSettings } from '../models.js';
import { audit,transaction } from '../db.js';

const social={instagram:'',facebook:'',github:'',linkedin:''};
export function storeDisplayName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  return !name || /^smart[\s-]*mart[\s-]*3600?$/i.test(name) ? 'Surya General Store' : name;
}

export function brandingOf(row) {
  const settings=row?.branding || {};
  return {storeLogo:row?.logo||'',phone:row?.phone||'',address:row?.address||'',
    tagline:'Discover more. Shop smarter.',description:'Your everyday shopping, reimagined with technology.',favicon:'',brandColor:'',accentColor:'',
    whatsapp:'',email:'',maps:'',opens:'',closes:'',closedDay:'',showFooter:true,animateFooter:true,showDeveloper:true,
    developerName:"Anurag Code's",developerLogo:'',developerEmail:'',portfolio:'',...settings,
    storeName:storeDisplayName(settings.storeName||row?.name),
    storeSocial:{...social,...settings.storeSocial},developerSocial:{...social,...settings.developerSocial},
    policies:{faq:'',privacy:'',terms:'',returns:'',support:'',...settings.policies}};
}
export const readBranding=async()=>brandingOf(await StoreSettings.findOne({key:'store'}).lean());
export async function saveBranding(actor,settings) {
  return transaction(async session=>{
    const {storeName,storeLogo,phone,address,...branding}=settings;
    const row=await StoreSettings.findOneAndUpdate({key:'store'},{$set:{name:storeDisplayName(storeName),logo:storeLogo,phone,address,branding}},{session,returnDocument:'after'}).lean();
    await audit(actor,'update','store-branding','store',{},session);
    return brandingOf(row);
  });
}

