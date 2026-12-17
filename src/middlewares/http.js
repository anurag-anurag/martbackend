import { randomUUID } from 'node:crypto';
import { rateLimit } from 'express-rate-limit';
import multer from 'multer';
import { requireThat } from '../domain.js';
import { validate } from '../validation.js';
import { isAdminAppRequest } from '../services/admin-native-session.js';

export const limit = (windowMs,count,message,options={}) => rateLimit({windowMs,limit:count,standardHeaders:'draft-8',legacyHeaders:false,message:{message},...options});
export const csvAndJsonPolicy = config => (req,res,next) => {
  res.set('Cache-Control','private, no-store');
  if (!['GET','HEAD','OPTIONS'].includes(req.method)) {
    const origin = req.get('origin');
    const isNativeCustomerApp = Boolean(
      origin &&
      config.nativeOrigins?.includes(origin) &&
      req.get('x-store-client') === 'capacitor-android' &&
      !req.path.startsWith('/admin/') &&
      !req.path.startsWith('/developer'),
    );
    const nativeStaff = isAdminAppRequest(req) && (req.path.startsWith('/admin/') || ['/auth/login','/auth/logout'].includes(req.path));
    requireThat(!origin || config.origins.includes(origin) || isNativeCustomerApp || nativeStaff,403,'This request origin is not allowed.');
    if (!isNativeCustomerApp && !nativeStaff) requireThat(req.get('sec-fetch-site') !== 'cross-site',403,'Cross-site requests are blocked.');
    requireThat(req.is('application/json','multipart/form-data'),415,'Use JSON or multipart form data.');
  }
  next();
};
export const validateBody = schema => (req,_res,next) => {
  req.validatedBody = validate(schema,req.body);
  next();
};
export const requestLog = config => (req,res,next) => {
  const id = randomUUID();
  const start = process.hrtime.bigint();
  res.set('X-Request-Id',id);
  if (config.REQUEST_LOG === 'true') res.on('finish',() => {
    console.log(JSON.stringify({requestId:id,method:req.method,status:res.statusCode,durationMs:Number(process.hrtime.bigint()-start)/1e6}));
  });
  next();
};
export function handleError(error,_req,res,_next) {
  if (res.headersSent) return res.end();
  if(error.type==='entity.parse.failed')return res.status(400).json({message:'The request contains invalid JSON.'});
  if (error.code === 11000) return res.status(409).json({message:'An entry with that unique value already exists.'});
  if (error instanceof multer.MulterError) {
    return res.status(error.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({message:'Choose one file within the upload size limit.'});
  }
  if (['ValidationError','CastError'].includes(error.name)) return res.status(422).json({message:'Stored data failed validation.'});
  const status = error.status || 500;
  if (status >= 500) console.error(JSON.stringify({requestId:res.get('X-Request-Id'),error:error.name}));
  res.status(status).json({message:status < 500 ? error.message : 'Something went wrong. Please retry.'});
}
