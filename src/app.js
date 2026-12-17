import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { developerRoutes } from './developer/routes.js';
import { developerEnabled, noStore } from './developer/auth.js';
import { acceptBrowserTelemetry, monitorRequests } from './developer/telemetry.js';
import { databaseReady } from './config/database.js';
import { sessionMiddleware } from './auth.js';
import { catalog } from './catalog.js';
import { inventory } from './inventory.js';
import { sales } from './sales.js';
import { reports } from './reports.js';
import { staffRoutes } from './routes/staff.js';
import { customerRoutes } from './routes/customer-profile.js';
import { siaRoutes } from './routes/sia.js';
import { productVideoRoutes } from './routes/product-video.js';
import { authRoutes } from './routes/authentication.js';
import { experienceRoutes } from './routes/experience.js';
import { settingsRoutes } from './routes/settings.js';
import { notificationsRoutes } from './routes/notifications.js';
import { generationRoutes } from './routes/generation.js';
import { Product } from './models.js';
import { GenerationJob } from './models/generation-job.js';
import { createMediaStore,generatedModelKey,isPublicUpload } from './services/media-storage.js';
import { configuredEngine } from './services/image-to-3d.js';
import { uploadRoutes } from './routes/uploads.js';
import { creativeRoutes } from './routes/creative.js';
import { registerWhatsappWebhook,whatsappRoutes } from './routes/whatsapp.js';
import { csvAndJsonPolicy,handleError,limit,requestLog } from './middlewares/http.js';
import { ADMIN_APP_ORIGIN } from './services/admin-native-session.js';
import { adminApplicationRoutes } from './routes/admin-application.js';

const defaultUploadDir = fileURLToPath(new URL('../uploads/', import.meta.url));
const frontend = fileURLToPath(new URL('../../Frontend/dist/', import.meta.url));
export function createApp(config) {
  const app = express();
  const uploadDir = config.UPLOAD_DIR ? path.resolve(config.UPLOAD_DIR) : defaultUploadDir;
  const media=createMediaStore(uploadDir,config.MEDIA_STORAGE);
  app.disable('x-powered-by');
  app.set('trust proxy',config.TRUST_PROXY);
  app.set('zone',config.STORE_TIMEZONE);
  app.set('storeOrigins',config.origins);
  app.set('uploads',uploadDir);
  app.set('media',media);
  app.set('generation',configuredEngine(config));
  app.set('whatsappConfig',config);
  app.set('productAiConfig', Object.fromEntries(Object.entries(config).filter(([name]) => /^PRODUCT_(?:AI|SERPAPI|GEMINI)_/.test(name))));
  app.use(requestLog(config));
  app.use(monitorRequests({ ...config, DEVELOPER_ENABLED: developerEnabled(config) ? "true" : "false" }));
  app.use(helmet({
    crossOriginResourcePolicy: { policy: 'same-origin' },
    strictTransportSecurity: config.production ? undefined : false,
    contentSecurityPolicy: { directives: {
      'script-src': ["'self'", "'sha256-PdKdACty43fbyuqg+aYOwov1icA4YL2CBctNVs4VxpA='", 'https://www.youtube.com', 'https://s.ytimg.com'],
      'frame-src': ["'self'", 'https://www.youtube-nocookie.com'],
      'img-src': ["'self'",'data:','blob:'], 'connect-src': ["'self'", 'blob:', 'data:'], 'style-src': ["'self'","'unsafe-inline'"],
      'upgrade-insecure-requests': config.production ? [] : null,
    } },
  }));
  app.get('/uploads/:file',async(req,res,next)=>{
    const requestOrigin = req.get('origin');
    const allowedUploadOrigin = requestOrigin && (config.origins.includes(requestOrigin) || config.nativeOrigins?.includes(requestOrigin) || requestOrigin === ADMIN_APP_ORIGIN);
    if (allowedUploadOrigin) {
      res.setHeader('Access-Control-Allow-Origin', requestOrigin);
      res.setHeader('Vary', 'Origin');
    }
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    const file=req.params.file;
    if(!file.startsWith('generated-')){
      if(!isPublicUpload(file))return res.sendStatus(404);
      const variantMatch=file.match(/^([a-f0-9-]{36})-(320|800)\.webp$/);
      if(media.kind==='disk'){
        if(!variantMatch||await media.find(file))return next();
      }else{
        if(await media.serveIfPresent(res,file))return;
        if(!variantMatch)return res.sendStatus(404);
      }
      const candidates=variantMatch[2]==='320'?[`${variantMatch[1]}-small.webp`,`${variantMatch[1]}-display.webp`]:[`${variantMatch[1]}-display.webp`];
      for(const fallbackKey of candidates){
        if(await media.serveIfPresent(res,fallbackKey,{maxAgeSeconds:300}))return;
      }
      return res.sendStatus(404);
    }
    if(file.length!==50||!file.endsWith('.glb'))return res.sendStatus(404);
    const publishedPath='/uploads/'+file;
    const job=await GenerationJob.findOne({publishedPath,status:'published'}).select('product').lean();
    if(!job||!await Product.exists({_id:job.product,status:'active',modelPath:publishedPath}))return res.sendStatus(404);
    await media.serve(res,generatedModelKey(job._id),{revocable:true});
  });
  if(media.kind==='disk')app.use('/uploads',express.static(uploadDir,{dotfiles:'deny',maxAge:'7d',index:false,redirect:false}));
  app.use('/uploads',(_req,res)=>res.sendStatus(404));
  registerWhatsappWebhook(app);
  app.use('/api/developer', developerRoutes(config));
  const api = express.Router();
  const allowedCorsOrigin = (origin, callback) => callback(null, !!origin && (config.origins.includes(origin) || config.nativeOrigins?.includes(origin) || origin === ADMIN_APP_ORIGIN));
  api.use(cors({
    origin: allowedCorsOrigin,
    credentials: true,
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Store-Portal', 'X-Store-Client', 'X-Shopping-Access', 'X-Bill-Device'],
    exposedHeaders: ['X-Session-Token'],
  }));
  api.use(csvAndJsonPolicy(config));
  api.use(express.json({ limit: '1mb' }), cookieParser());
  api.use(limit(60000,500,'Too many requests. Try again shortly.'));
  api.get('/health',(_req,res) => res.json({ status: 'ok' }));
  api.get('/ready',async(_req,res)=>{
    const ready=await databaseReady();
    res.status(ready?200:503).json({status:ready?'ok':'unavailable'});
  });
  api.use(sessionMiddleware(config));
  if (developerEnabled(config) && config.DEVELOPER_TELEMETRY === 'true') {
    api.post('/telemetry/browser', limit(60_000, 40, 'Telemetry limit reached.'), acceptBrowserTelemetry);
  }
  api.use(authRoutes(config),settingsRoutes,experienceRoutes,notificationsRoutes);
  api.use('/admin/application', adminApplicationRoutes());
  api.use(uploadRoutes(media),generationRoutes,whatsappRoutes());
  api.use(creativeRoutes(media));
  api.use(siaRoutes(config), productVideoRoutes(config));
  api.use(customerRoutes,staffRoutes,catalog,inventory,sales,reports);
  api.use((_req,res) => res.status(404).json({ message:'API route not found.' }));
  app.use('/api/v1',api);
  app.use('/api',api);
  app.get(['/developer', '/developer/{*page}'], noStore, (_req, res) => {
    const shell = path.join(frontend, 'developer', 'index.html');
    if (!existsSync(shell)) return res.sendStatus(404);
    res.sendFile(shell, { cacheControl: false });
  });
  app.use('/assets',express.static(path.join(frontend,'assets'),{dotfiles:'deny',index:false,redirect:false,maxAge:'1y',immutable:true}));
  app.use(express.static(frontend,{dotfiles:'deny',index:false,redirect:false,setHeaders:(res,file)=>{
    if(path.basename(file)==='index.html')res.setHeader('Cache-Control','no-cache');
  }}));
  app.get('/{*path}',(req,res) => {
    if (!existsSync(path.join(frontend,'index.html')) || path.extname(req.path)) return res.status(404).send('Not found.');
    res.set('Cache-Control','no-cache').sendFile(path.join(frontend,'index.html'));
  });
  app.use(handleError);
  return app;
}
