import { requireThat } from '../domain.js';
import { getExperience } from '../services/experience.js';

export const customerExperience=async (req,_res,next)=>{
  req.experience=await getExperience();
  next();
};
export const browsing=(req,_res,next)=>{
  requireThat(req.experience.guestBrowsing || req.user?.role==='Customer',401,'Please sign in to browse the showroom.');
  next();
};
export const allowRegistration=(req,_res,next)=>{
  requireThat(req.experience.registration,403,'Customer registration is currently closed.');
  next();
};
