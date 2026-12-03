import { shoppingControls } from '../../Shared/shopping.mjs';
import { Router } from 'express';
import { allow,MANAGEMENT } from '../auth.js';
import { experienceDefaults } from '../constants/experience.js';
import { getExperience,updateExperience,updateShoppingControls } from '../services/experience.js';
import { experienceSchema,shoppingControlsSchema } from '../validators/experience.js';
import { validateBody } from '../middlewares/http.js';

export const experienceRoutes=Router();
experienceRoutes.get('/admin/customer-experience',allow('Owner'),async (req,res)=>{
  res.json({settings:await getExperience(),defaults:experienceDefaults,generationConfigured:!!req.app.get('generation')});
});
experienceRoutes.put('/admin/customer-experience',allow('Owner'),validateBody(experienceSchema),async (req,res)=>{
  const settings=await updateExperience(req.user.id,req.validatedBody);
  req.app.get('io')?.of('/showroom').emit('experience:changed');
  res.json({settings,defaults:experienceDefaults,generationConfigured:!!req.app.get('generation')});
});

experienceRoutes.get('/admin/customer-shopping-controls',allow(...MANAGEMENT),async(_req,res)=>res.json(shoppingControls(await getExperience())));
experienceRoutes.put('/admin/customer-shopping-controls',allow(...MANAGEMENT),validateBody(shoppingControlsSchema),async(req,res)=>{
  const result=await updateShoppingControls(req.user.id,req.validatedBody);
  req.app.get('io')?.of('/showroom').emit('experience:changed');
  res.json(result);
});
