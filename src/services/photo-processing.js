import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { ProductPhoto } from '../models/product-photo.js';
import { audit,transaction } from '../db.js';
import { requireThat } from '../domain.js';
import { imageExtension } from './uploads.js';

const displayPattern=/^\/uploads\/([a-f0-9-]{36})-display\.webp$/;
const legacyPattern=/^\/uploads\/([a-f0-9-]{36}\.(?:jpg|png|webp))$/;
export async function savePhotograph({file,media,actor}) {
  const extension=imageExtension(file?.buffer);
  requireThat(extension,415,'Choose a JPEG, PNG or WebP photograph.');
  let metadata,display,thumb;
  try {
    const source=sharp(file.buffer,{limitInputPixels:64000000,failOn:'truncated'});
    metadata=await source.metadata();
    if(!metadata.width||!metadata.height||metadata.pages>1)throw new Error('Invalid photo');
    display=await source.clone().autoOrient().resize(1600,1600,{fit:'inside',withoutEnlargement:true}).webp({quality:88}).toBuffer();
    thumb=await source.clone().autoOrient().resize(640,640,{fit:'inside',withoutEnlargement:true}).webp({quality:82}).toBuffer();
  }catch{
    requireThat(false,415,'Choose a readable static image under 64 megapixels.');
  }
  const token=randomUUID();
  const original=token+'.'+extension,pathName=token+'-display.webp',thumbName=token+'-small.webp';
  const assets=[['.original-photos/'+original,file.buffer],[pathName,display],[thumbName,thumb]];
  const stored=[];
  try{
    for(const [key,buffer] of assets){await media.write(key,buffer);stored.push(key);}
    const result=await transaction(async session=>{
      const [photo]=await ProductPhoto.create([{path:'/uploads/'+pathName,thumb:'/uploads/'+thumbName,original,width:metadata.width,height:metadata.height,actor}],{session});
      await audit(actor,'upload','image',pathName,{size:file.size,width:metadata.width,height:metadata.height},session);
      return photo;
    });
    return {path:result.path,thumbnail:result.thumb,width:result.width,height:result.height};
  }catch(error){
    // An unconfirmed commit may already reference these files.
    if(!error.hasErrorLabel?.('UnknownTransactionCommitResult'))await Promise.allSettled(stored.map(key=>media.remove(key)));
    throw error;
  }
}
export function uploadedPhoto(pathName) {
  return displayPattern.test(pathName)||legacyPattern.test(pathName);
}
export async function originalPhotoKey(pathName) {
  const display=pathName.match(displayPattern),legacy=pathName.match(legacyPattern);
  if(!display&&!legacy)return null;
  const row=display?await ProductPhoto.findOne({path:pathName}).select('original').lean():null;
  if(legacy)return legacy[1];
  return row&&/^[a-f0-9-]{36}\.(?:jpg|png|webp)$/.test(row.original)?'.original-photos/'+row.original:null;
}
