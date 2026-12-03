import { z } from 'zod';
import { GenerationJob } from '../models/generation-job.js';
import { requireThat } from '../domain.js';
import { id,image,validate } from '../validation.js';
import { generatedModelKey } from '../services/media-storage.js';
import { cancelGeneration,queueModel,retryGeneration,reviewGeneration } from '../services/generation-queue.js';

const request=z.object({product:id,photos:z.array(image).min(1).max(6)}).strict();
const shared=row=>({id:String(row._id),product:row.product,photos:row.photos,status:row.status,progress:row.progress,
  error:row.error,createdAt:row.createdAt,updatedAt:row.updatedAt,attempts:row.attempts,cancelRequested:row.cancelRequested,
});
export const listJobs=async (req,res)=>{
  const product=req.query.product?validate(id,req.query.product):undefined;
  const jobs=await GenerationJob.find(product?{product}:{}).sort({createdAt:-1}).limit(100).populate('product','name sku images modelPath').lean();
  res.json({configured:!!req.app.get('generation'),jobs:jobs.map(shared)});
};
export const queueJob=async (req,res)=>{
  const job=await queueModel({
  ...validate(request,req.body),actor:req.user.id,engine:req.app.get('generation'),media:req.app.get('media'),
});
  req.app.get('io')?.of('/showroom').emit('catalogue:changed');
  res.status(202).json(shared(job));
};
export const cancelJob=async (req,res)=>res.json(shared(await cancelGeneration(validate(id,req.params.id))));
export const retryJob=async (req,res)=>res.json(shared(await retryGeneration(validate(id,req.params.id),req.app.get('generation'))));
export const reviewJob=async (req,res)=>{
  const action=validate(z.enum(['publish','reject','remove']),req.params.action);
  const job=await reviewGeneration({id:validate(id,req.params.id),action,actor:req.user.id,media:req.app.get('media')});
  req.app.get('io')?.of('/showroom').emit('catalogue:changed');
  res.json(shared(job));
};
export const previewJob=async (req,res)=>{
  const key=validate(id,req.params.id);
  const job=await GenerationJob.findOne({_id:key,status:{$in:['awaiting-approval','published','removed','rejected']}}).select('_id');
  requireThat(job,404,'A reviewable model is unavailable.');
  await req.app.get('media').serve(res,generatedModelKey(key),{privateFile:true});
}
