import { requireThat } from '../domain.js';
import { experienceOf, readExperienceSettings } from '../services/experience.js';
import { unitPolicyOf } from '../services/settings.js';

export const customerExperience=async (req,_res,next)=>{
  const settings=await readExperienceSettings();
  req.experience=experienceOf(settings);
  req.unitPolicy=unitPolicyOf(settings);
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
