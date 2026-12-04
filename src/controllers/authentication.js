import { z } from 'zod';
import { endSession,publicUser } from '../auth.js';
import { registerCustomer,renewKioskSession,signIn } from '../services/auth-accounts.js';
import { account,login,validate } from '../validation.js';

const loginForm = login.extend({portal:z.enum(['staff','kiosk']).optional()});
export const authHandlers = config => ({
  login:async (req,res) => res.json(await signIn(validate(loginForm,req.body),[req,res,config])),
  register:async (req,res) => res.status(201).json(await registerCustomer(validate(account,req.body),[req,res,config])),
  session:(req,res) => res.json(req.user ? publicUser(req.user,req.session.verifiedMobile) : null),
  activity:async (req,res) => {
    await renewKioskSession(req,res,config);
    res.status(204).end();
  },
  logout:async (req,res) => {
    await endSession(req,res,config);
    res.status(204).end();
  },
});
