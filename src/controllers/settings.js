import QRCode from 'qrcode';
import { requireThat } from '../domain.js';
import { publicStoreSettings,storeSettings,updateSettings } from '../services/settings.js';

export const getPublicSettings=async (req,res)=>res.json({...await publicStoreSettings(),timezone:req.app.get('zone'),billHistory:'browser'});
export const getStoreSettings=async (_req,res)=>res.json(await storeSettings());
export async function getAccessCodes(req,res) {
  const {origin}=req.body||{};
  requireThat(typeof origin==='string'&&req.app.get('storeOrigins').includes(origin),422,'QR codes require an approved store website address.');
  const options={width:400,margin:4,errorCorrectionLevel:'Q',color:{dark:'#292139',light:'#FFFFFF'}};
  const codes=await Promise.all([['customer','/'],['admin','/admin/login']].map(async ([key,path])=>{
    const url=new URL(path,origin).href;
    return [key,{url,image:await QRCode.toDataURL(url,options)}];
  }));
  res.set('Cache-Control','private, no-store').json(Object.fromEntries(codes));
}
export const putStoreSettings=async (req,res)=>{
  const settings=await updateSettings(req.user.id,req.validatedBody);
  req.app.get('io')?.of('/showroom').emit('experience:changed');
  res.json(settings);
};
