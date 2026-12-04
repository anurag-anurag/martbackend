import { z } from 'zod';
import { endSession,forgetBillDevice,publicUser } from '../auth.js';
import { registerCustomer,renewKioskSession,signIn } from '../services/auth-accounts.js';
import { account,login,required,string,validate } from '../validation.js';
import { startMobileSession } from '../services/customer-mobile.js';

const loginForm = login.extend({portal:z.enum(['staff','kiosk']).optional()});
const mobileForm = z.object({name:required(120).refine(name=>name.length>=2&&/\p{L}/u.test(name)&&/^[\p{L}\p{M} .’'-]+$/u.test(name),'Enter a valid full name.'),phone:string(30)}).strict();
export const authHandlers = config => ({
  login:async (req,res) => res.json(await signIn(validate(loginForm,req.body),[req,res,config])),
  register:async (req,res) => res.status(201).json(await registerCustomer(validate(account,req.body),[req,res,config])),
  mobile:async (req,res) => res.set('Cache-Control','private, no-store').json(await startMobileSession(req,res,validate(mobileForm,req.body),config)),
  registerMobile:async (req,res) => res.set('Cache-Control','private, no-store').status(201)
    .json(await startMobileSession(req,res,validate(mobileForm,req.body),config,{registration:true})),
  session:(req,res) => res.json(req.user ? publicUser(req.user,req.session) : null),
  activity:async (req,res) => {
    await renewKioskSession(req,res,config);
    res.status(204).end();
  },
  logout:async (req,res) => {
    if(req.authLane==='customer'||req.user?.role==='Customer')forgetBillDevice(res,config);
    await endSession(req,res,config);
    res.status(204).end();
  },
});
