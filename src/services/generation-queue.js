import { STOCK } from '../auth.js';
import { reportFailure } from '../utils/operational-log.js';
import { notify } from '../notifications.js';
import { randomUUID } from 'node:crypto';
import { mkdir,mkdtemp,readFile,rm,stat,unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GenerationJob } from '../models/generation-job.js';
import { Product } from '../models.js';
import { audit,transaction } from '../db.js';
import { fingerprint, requireThat } from '../domain.js';
import { originalPhotoKey,uploadedPhoto } from './photo-processing.js';
import { modelExtension } from './uploads.js';
import { createMediaStore,generatedModelKey } from './media-storage.js';

const active=['queued','processing','generated'];
export async function queueModel({product,photos,actor,engine,media,automatic=false}) {
  requireThat(engine,409,'No local image-to-3D engine is configured.');
  const row=await Product.findById(product).select('images spinImages').lean();
  requireThat(row,404,'Product not found.');
  const available=new Set([...(row.images||[]),...(row.spinImages||[])].filter(uploadedPhoto));
  requireThat(photos.length>0&&photos.length<=6&&photos.every(item=>available.has(item)),422,'Choose up to six uploaded photos from this product.');
  const valid=await Promise.all(photos.map(async photo=>{const key=await originalPhotoKey(photo);return key&&await media.find(key);}));
  requireThat(valid.every(Boolean),422,'One or more original photos are unavailable.');
  const photoKey=fingerprint(photos);
  return transaction(async session=>{
    // A product write serializes scheduling requests for the same item without touching its media.
    await Product.updateOne({_id:product},{$inc:{__v:1}},{session});
    const existing=await GenerationJob.findOne({product,...(automatic?{photoKey}:{status:{$in:active}})}).session(session);
    if(existing)return existing;
    const [result]=await GenerationJob.create([{product,photos,photoKey,requestedBy:actor}],{session});
    return result;
  });
}
export async function maybeQueueModel(req,product) {
  const engine=req.app.get('generation');
  if(!engine || !product.images?.[0] || !uploadedPhoto(product.images[0]))return;
  const {getExperience}=await import('./experience.js');
  if(!(await getExperience()).autoGenerate3D)return;
  await queueModel({product:product.id,photos:[product.images[0]],actor:req.user.id,engine,media:req.app.get('media'),automatic:true});
}

export async function workGeneration(engine,dir,shutdown,io,media=createMediaStore(dir)) {
  const now=new Date();
  await GenerationJob.updateMany({status:{$in:['processing','generated']},leaseUntil:{$lte:now}},{$set:{status:'failed',error:'Generation was interrupted. Retry to run it again.'}});
  const leaseToken=randomUUID();
  const job=await GenerationJob.findOneAndUpdate({status:'queued',cancelRequested:false},{$set:{status:'processing',progress:12,leaseToken,leaseUntil:new Date(+now+(engine.timeout||900000)+15000)},$inc:{attempts:1}},{sort:{createdAt:1},returnDocument:'after'});
  if(!job)return false;
  const controller=new AbortController();
  const abort=()=>controller.abort();
  shutdown?.addEventListener('abort',abort,{once:true});
  if(shutdown?.aborted)abort();
  const check={_id:job.id,leaseToken};
  let polling=false;
  const timer=setInterval(async()=>{
    if(polling)return;
    polling=true;
    try{
      const state=await GenerationJob.findOne(check).select('cancelRequested status').lean();
      if(!state||state.cancelRequested||state.status!=='processing')abort();
    } catch {abort();}
    finally{polling=false;}
  },750);
  timer.unref();
  const key=generatedModelKey(job.id);
  let scratch;
  try {
    let cwd=path.dirname(path.join(dir,key));
    if(media.kind==='gridfs')cwd=scratch=await mkdtemp(path.join(tmpdir(),'smartmart-model-'));
    await mkdir(cwd,{recursive:true});
    const output=path.join(cwd,'model.glb');
    if(!scratch)await unlink(output).catch(error=>{if(error.code!=='ENOENT')throw error;});
    const inputs=[];
    for(const photo of job.photos){
      const source=await originalPhotoKey(photo);
      const input=source&&await media.materialize(source,path.join(cwd,'input-'+inputs.length+path.extname(source)));
      requireThat(input,422,'The original photo is missing.');
      inputs.push(input);
    }
    await GenerationJob.updateOne(check,{$set:{progress:25}});
    await engine.generate({inputs,output,cwd,signal:controller.signal});
    if(controller.signal.aborted)throw new Error('Generation stopped.');
    const info=await stat(output);
    requireThat(info.isFile()&&info.size<=12*1024*1024,422,'Model output must be a GLB under 12 MB.');
    const bytes=await readFile(output);
    requireThat(modelExtension(bytes)==='glb',422,'The engine did not produce a valid self-contained GLB.');
    if(scratch)await media.write(key,bytes);
    clearInterval(timer);
    await GenerationJob.updateOne({...check,status:'processing',cancelRequested:false},{$set:{status:'generated',progress:92,generatedAt:new Date()}});
    await GenerationJob.updateOne({...check,status:'generated',cancelRequested:false},{$set:{status:'awaiting-approval',progress:100},$unset:{leaseToken:1,leaseUntil:1}});
    await GenerationJob.updateOne({...check,cancelRequested:true},{$set:{status:'cancelled',progress:0},$unset:{leaseToken:1,leaseUntil:1}});
  }catch(error){
    const state=await GenerationJob.findOne(check).select('cancelRequested').lean();
    const cancelled=!!state?.cancelRequested;
    const message=error.status?error.message:shutdown?.aborted?'Generation was interrupted. Retry to run it again.':'The local engine did not return a usable model. Check the engine installation or retry.';
    await GenerationJob.updateOne(check,{$set:{status:cancelled?'cancelled':'failed',progress:0,error:cancelled?'':message},$unset:{leaseToken:1,leaseUntil:1}});
  }finally{
    clearInterval(timer);
    shutdown?.removeEventListener('abort',abort);
    if(scratch)await rm(scratch,{recursive:true,force:true}).catch(error=>console.error('Generation workspace cleanup:',error.name));
  }
  const final=await GenerationJob.findById(job.id).select('status').lean();
  io?.of('/showroom').emit('catalogue:changed');
  if(['awaiting-approval','failed'].includes(final?.status)){
    const success=final.status==='awaiting-approval';
    await notify(io,{key:'generation:'+job.id+':'+job.attempts,kind:success?'generation-ready':'generation-failed',
      title:success?'3D model ready for review':'3D generation failed',message:success?'Review the draft to approve publication.':'Open the job history to retry.',productId:job.product,roles:STOCK,severity:success?'info':'warning'}).catch(reportFailure('3D generation notification'));
  }
  return true;
}
export async function reviewGeneration({id,action,actor,media}) {
  if(action==='publish'){
    const name='generated-'+randomUUID()+'.glb';
    const awaiting=await GenerationJob.exists({_id:id,status:'awaiting-approval'});
    requireThat(awaiting,409,'This model is not awaiting approval.');
    requireThat(await media.find(generatedModelKey(id)),409,'The draft model file is unavailable.');
    return transaction(async session=>{
      const job=await GenerationJob.findOne({_id:id,status:'awaiting-approval'}).session(session);
      requireThat(job,409,'This model is not awaiting approval.');
      const product=await Product.findById(job.product).session(session);
      requireThat(product&&job.photos.every(photo=>[...(product.images||[]),...(product.spinImages||[])].includes(photo)),409,'The source photos are no longer attached to this product.');
      await GenerationJob.updateMany({product:product.id,status:'published'},{$set:{status:'removed'}},{session});
      product.modelPath='/uploads/'+name;
      product.modelIllustrative=true;
      product.modelSource='generated';
      await product.save({session});
      job.status='published';job.publishedPath=product.modelPath;job.reviewedBy=actor;
      await job.save({session});
      await audit(actor,'publish','generation-job',job.id,{product:product.id},session);
      return job;
    });
  }
  return transaction(async session=>{
    const job=await GenerationJob.findById(id).session(session);
    requireThat(job,404,'Generation job not found.');
    if(action==='remove'){
      requireThat(job.status==='published',409,'Only a published model can be removed.');
      await Product.updateOne({_id:job.product,modelPath:job.publishedPath},{$set:{modelPath:'',modelIllustrative:false,modelSource:'manual'}},{session});
      job.status='removed';
    }else if(action==='reject'){
      requireThat(job.status==='awaiting-approval',409,'This model is not awaiting approval.');
      job.status='rejected';
    }
    job.reviewedBy=actor;
    await job.save({session});
    await audit(actor,action,'generation-job',job.id,{},session);
    return job;
  });
}
export async function cancelGeneration(id) {
  const queued=await GenerationJob.findOneAndUpdate({_id:id,status:'queued'},{$set:{status:'cancelled',cancelRequested:true}},{returnDocument:'after'});
  if(queued)return queued;
  const running=await GenerationJob.findOneAndUpdate({_id:id,status:'processing'},{$set:{cancelRequested:true}},{returnDocument:'after'});
  requireThat(running,409,'This generation job cannot be cancelled.');
  return running;
}
export async function retryGeneration(id,engine) {
  requireThat(engine,409,'No local image-to-3D engine is configured.');
  const row=await GenerationJob.findOneAndUpdate({_id:id,status:{$in:['failed','cancelled']}},{$set:{status:'queued',progress:0,cancelRequested:false,error:''}},{returnDocument:'after'});
  requireThat(row,409,'Only a failed or cancelled job can be retried.');
  return row;
}
