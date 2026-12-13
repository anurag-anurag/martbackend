import { randomUUID } from 'node:crypto';
import { audit } from '../db.js';
import { requireThat } from '../domain.js';

export function imageExtension(bytes) {
  if (!bytes || bytes.length < 16) return null;
  if (bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'png';
  if (bytes.subarray(0,3).equals(Buffer.from([255,216,255]))) return 'jpg';
  if (bytes.toString('ascii',0,4) === 'RIFF' && bytes.toString('ascii',8,12) === 'WEBP') return 'webp';
  if (bytes.toString('ascii',4,8) === 'ftyp') {
    const brand = bytes.toString('ascii',8,12).toLowerCase();
    if (['heic','heix','hevc','hevx','mif1','msf1'].includes(brand)) return 'heic';
  }
  return null;
}

const embeddedURI = /^data:(?:application\/(?:octet-stream|gltf-buffer)|image\/(?:png|jpeg|webp));base64,[a-zA-Z0-9+/]+=*$/;
export function modelExtension(bytes) {
  if (!bytes || bytes.length < 20) return null;
  let json;
  let ext = 'gltf';
  try {
    if (bytes.toString('ascii',0,4) === 'glTF') {
      if (bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== bytes.length) return null;
      const size = bytes.readUInt32LE(12);
      if (size % 4 || size + 20 > bytes.length || bytes.readUInt32LE(16) !== 0x4e4f534a) return null;
      json = JSON.parse(bytes.toString('utf8',20,20+size));
      ext = 'glb';
    } else json = JSON.parse(bytes.toString('utf8'));
    if (json.asset?.version !== '2.0' || !Array.isArray(json.scenes) || !Array.isArray(json.meshes) || !json.meshes.length) return null;
    if ((json.nodes?.length || 0) > 1000 || (json.meshes?.length || 0) > 500 || (json.textures?.length || 0) > 40) return null;
    if ((json.accessors || []).some(accessor=>!Number.isInteger(accessor.count)||accessor.count<1||accessor.count>1000000)) return null;
    if ((json.accessors || []).reduce((sum,accessor)=>sum+accessor.count,0)>3000000) return null;
    const stack = [json];
    while (stack.length) {
      for (const [key,value] of Object.entries(stack.pop())) {
        if (key === 'uri' && (typeof value !== 'string' || !embeddedURI.test(value))) return null;
        if (value && typeof value === 'object') stack.push(value);
      }
    }
  } catch {return null;}
  return ext;
}
export async function persistUpload({ file,kind,media,actor }) {
  const ext = kind === 'model' ? modelExtension(file?.buffer) : imageExtension(file?.buffer);
  requireThat(ext,415,kind === 'model' ? 'Choose a valid GLB or self-contained GLTF 2.0 model.' : 'Choose a valid JPEG, PNG or WebP image.');
  const filename = randomUUID() + '.' + ext;
  await media.write(filename,file.buffer);
  try{await audit(actor,'upload',kind,filename,{size:file.size});}
  catch(error){await media.remove(filename).catch(()=>{});throw error;}
  return '/uploads/' + filename;
}
