import { publicStoreSettings,storeSettings,updateSettings } from '../services/settings.js';

export const getPublicSettings=async (req,res)=>res.json({...await publicStoreSettings(),timezone:req.app.get('zone')});
export const getStoreSettings=async (_req,res)=>res.json(await storeSettings());
export const putStoreSettings=async (req,res)=>{
  const settings=await updateSettings(req.user.id,req.validatedBody);
  req.app.get('io')?.of('/showroom').emit('experience:changed');
  res.json(settings);
};
