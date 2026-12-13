import { Router } from 'express';
import multer from 'multer';
import { allow,STOCK } from '../auth.js';
import { limit } from '../middlewares/http.js';
import { originalPhotoKey,reprocessPhotograph,savePhotograph } from '../services/photo-processing.js';
import { requireThat } from '../domain.js';
import { persistUpload } from '../services/uploads.js';

export function uploadRoutes(media) {
  const router = Router();
  const upload = size => multer({storage:multer.memoryStorage(),limits:{fileSize:size*1024*1024,files:1,parts:4}});
  const store = kind => async (req,res) => res.status(201).json({path:await persistUpload({file:req.file,kind,media,actor:req.user.id})});
  const throttle = limit(60000,60,'Upload limit reached. Try again shortly.');
  router.post('/admin/uploads',allow(...STOCK),throttle,upload(12).single('image'),async(req,res)=>res.status(201).json(await savePhotograph({file:req.file,media,actor:req.user.id,adjust:req.body?.adjust})));
  router.post('/admin/uploads/reprocess',allow(...STOCK),throttle,async(req,res)=>{
    requireThat(typeof req.body?.path==='string',400,'Choose a product photograph.');
    res.status(201).json(await reprocessPhotograph({pathName:req.body.path,adjust:req.body.adjust,media,actor:req.user.id}));
  });
  router.post('/admin/uploads/model',allow(...STOCK),throttle,upload(12).single('model'),store('model'));
  router.get('/admin/uploads/original',allow(...STOCK),async(req,res)=>{
    requireThat(typeof req.query.path==='string',400,'Choose a product photograph.');
    const key=await originalPhotoKey(req.query.path);
    requireThat(key,404,'Original photograph not found.');
    await media.serve(res,key,{privateFile:true});
  });
  return router;
}
