import { Router } from 'express';
import { z } from 'zod';
import { allow, MANAGEMENT } from '../auth.js';
import { limit } from '../middlewares/http.js';
import { approveVerification, completeVerification, createVerification } from '../services/customer-verification.js';
import { id, string, validate } from '../validation.js';

const reference=z.string().trim().toUpperCase().regex(/^[A-F0-9]{12}$/);
const phone=string(30);
const start=z.object({purpose:z.enum(['register','login','change']),phone,name:string(120).default('')}).strict()
  .refine(value=>value.purpose!=='register'||value.name.length>=2&&/\p{L}/u.test(value.name),'Enter your full name.');
const confirm=z.object({reference,secret:z.string().regex(/^[\w-]{43}$/),pin:z.string().regex(/^\d{8}$/)}).strict();
const approval=z.object({reference,phone,customer:id.optional()}).strict();
const attempts=()=>limit(600000,40,'Too many verification attempts. Try again later.');

export function customerVerificationRoutes(config) {
  const router=Router();
  router.post('/customer/verification/start',attempts(),async(req,res)=>{
    res.set('Cache-Control','no-store').status(201).json(await createVerification(req,validate(start,req.body),config.JWT_SECRET));
  });
  router.post('/customer/verification/complete',attempts(),async(req,res)=>{
    res.set('Cache-Control','no-store').json(await completeVerification(req,res,validate(confirm,req.body),config));
  });
  router.post('/admin/customer-verification/approve',allow(...MANAGEMENT),attempts(),async(req,res)=>{
    res.set('Cache-Control','no-store').json(await approveVerification(validate(approval,req.body),req.user.id,config.JWT_SECRET));
  });
  return router;
}
