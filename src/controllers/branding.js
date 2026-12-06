import { readBranding,saveBranding } from '../services/branding.js';

export const getBranding=async(_req,res)=>res.json(await readBranding());
export const putBranding=async(req,res)=>{
  const result=await saveBranding(req.user.id,req.validatedBody);
  req.app.get('io')?.of('/showroom').emit('experience:changed');
  res.json(result);
};

