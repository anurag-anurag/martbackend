import { model,str,integer,oid,req } from './schema.js';

export const generationStates=['queued','processing','generated','awaiting-approval','published','failed','cancelled','rejected','removed'];
export const GenerationJob=model('GenerationJob',{
  product:oid('Product',req),photos:[String],photoKey:str(req),
  status:str({enum:generationStates,default:'queued'}),progress:integer({max:100}),
  requestedBy:oid('User'),reviewedBy:oid('User'),leaseToken:str(),leaseUntil:Date,
  cancelRequested:{type:Boolean,default:false},error:str(),attempts:integer(),generatedAt:Date,publishedPath:str(),
},[[{status:1,createdAt:1}],[{product:1,createdAt:-1}],[{status:1,leaseUntil:1}],[{publishedPath:1,status:1}]]);

