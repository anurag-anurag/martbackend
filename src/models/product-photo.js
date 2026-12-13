import { model,str,integer,oid,req } from './schema.js';

export const ProductPhoto=model('ProductPhoto',{
  path:str({...req,unique:true}),thumb:str(req),original:str(req),width:integer(),height:integer(),
  sourceHash:str(),adjustKey:str(),occupancy:integer(),actor:oid('User'),
},[[{sourceHash:1,adjustKey:1},{sparse:true}]]);
