import { Router } from 'express';
import { allow } from '../auth.js';
import { authHandlers } from '../controllers/authentication.js';
import { customerExperience,allowRegistration } from '../middlewares/experience.js';
import { limit } from '../middlewares/http.js';

export function authRoutes(config) {
  const router = Router();
  const handlers = authHandlers(config);
  router.post('/auth/login',limit(15*60000,20,'Too many sign-in attempts. Try again in 15 minutes.',{skipSuccessfulRequests:true}),handlers.login);
  router.post('/auth/register',limit(3600000,15,'Registration limit reached. Try again later.'),customerExperience,allowRegistration,handlers.register);
  router.post('/customer/sign-in',limit(15*60000,40,'Too many sign-in requests. Try again later.'),handlers.mobile);
  router.post('/customer/register',limit(3600000,15,'Registration limit reached. Try again later.'),customerExperience,allowRegistration,handlers.registerMobile);
  router.get('/auth/session',handlers.session);
  router.post('/auth/activity',allow('Customer'),handlers.activity);
  router.post('/auth/logout',handlers.logout);
  return router;
}
