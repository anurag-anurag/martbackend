import path from 'node:path';
import { createReadStream,createWriteStream } from 'node:fs';
import { mkdir,stat,unlink,writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import mongoose from 'mongoose';

const uploadName='[a-f0-9-]{36}(?:-(?:display|small|320|480|800))?\\.(?:jpg|png|webp|glb|gltf)';
const publicPattern=new RegExp('^'+uploadName+'$');
const storedPattern=new RegExp('^(?:'+uploadName+'|\\.original-photos/[a-f0-9-]{36}\\.(?:jpg|png|webp|heic)|\\.generation/[a-f0-9]{24}/model\\.glb)$');
const creativePattern = /^\.creative\/[a-f0-9-]{36}(?:\.(?:jpg|png|webp)|-(?:display|small)\.webp|-fallback\.png)$/;
const types={'.jpg':'image/jpeg','.png':'image/png','.webp':'image/webp','.heic':'image/heic','.glb':'model/gltf-binary','.gltf':'model/gltf+json'};
export const isPublicUpload=name=>publicPattern.test(name);
export const isStoredMedia=name=>storedPattern.test(name)||creativePattern.test(name);
export const generatedModelKey=id=>'.generation/'+id+'/model.glb';

function checkedPath(directory,key) {
  if(!isStoredMedia(key))throw new TypeError('Invalid media key.');
  return path.join(directory,key);
}
function diskStorage(directory) {
  const locate=key=>checkedPath(directory,key);
  return {
    kind:'disk',
    async find(key) {
      const location=locate(key);
      const file=await stat(location).catch(error=>{if(error.code!=='ENOENT')throw error;return null;});
      return file?.isFile()?{location,length:file.size}:null;
    },
    async write(key,buffer) {
      const file=locate(key);
      await mkdir(path.dirname(file),{recursive:true});
      await writeFile(file,buffer,{flag:'wx'});
    },
    async remove(key) {await unlink(locate(key)).catch(error=>{if(error.code!=='ENOENT')throw error;});},
    stream(file) {return createReadStream(file.location);},
  };
}
function mongoStorage(directory) {
  const bucket=()=>new mongoose.mongo.GridFSBucket(mongoose.connection.db,{bucketName:'retailMedia'});
  return {
    kind:'gridfs',
    async find(key) {
      checkedPath(directory,key);
      return bucket().find({filename:key}).sort({uploadDate:-1}).limit(1).next();
    },
    async write(key,buffer) {
      checkedPath(directory,key);
      const output=bucket().openUploadStream(key);
      try{await pipeline(Readable.from([buffer]),output);}
      catch(error){await bucket().delete(output.id).catch(()=>{});throw error;}
    },
    async remove(key) {
      const file=await this.find(key);
      if(file)await bucket().delete(file._id);
    },
    stream(file) {return bucket().openDownloadStream(file._id);},
  };
}
export function createMediaStore(directory,mode='disk') {
  const storage=mode==='gridfs'?mongoStorage(directory):diskStorage(directory);
  async function serveIfPresent(res,key,{privateFile=false,revocable=false,maxAgeSeconds=604800}={}) {
    const file=await storage.find(key);
    if(!file)return false;
    res.set({
      'Content-Type':types[path.extname(key)],'Content-Length':String(file.length),
      'Cache-Control':privateFile?'private, no-store':revocable?'no-store':`public, max-age=${maxAgeSeconds}`,
    });
    if(res.req.method==='HEAD')res.end();
    else await pipeline(storage.stream(file),res);
    return true;
  }
  return {
    ...storage,
    serveIfPresent,
    async materialize(key,destination) {
      const file=await storage.find(key);
      if(!file)return null;
      if(file.location)return file.location;
      await pipeline(storage.stream(file),createWriteStream(destination,{flags:'wx'}));
      return destination;
    },
    async serve(res,key,options) {
      if(!await serveIfPresent(res,key,options))res.sendStatus(404);
    },
  };
}
