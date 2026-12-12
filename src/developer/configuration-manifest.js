import { readFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const backend = fileURLToPath(new URL('../../',import.meta.url));
const candidates = [
  ['package.json','Root package manifest'],['package-lock.json','Dependency lockfile'],
  ['Frontend/package.json','Frontend package manifest'],['Frontend/vite.config.js','Vite build configuration'],
  ['Frontend/src/styles/index.css','Tailwind styles'],['Backend/package.json','Backend package manifest'],
  ['Backend/package-lock.json','Backend dependency lockfile'],['Backend/.env.example','Environment template'],
  ['.env.example','Standalone environment template'],['wrangler.toml','Pages configuration'],['render.yaml','Render configuration'],
  ['deployment/cloudflare/_worker.js','Cloudflare backend proxy'],['Frontend/dist/_routes.json','Generated Cloudflare routes'],
  ['Shared/pricing.mjs','Shared pricing'],['Shared/catalogue-search.mjs','Shared catalogue search'],
  ['API.md','API documentation'],['ARCHITECTURE.md','Project architecture'],['DEPLOYMENT.md','Deployment documentation'],
  ['DEVELOPER_CENTER.md','Developer operations guide'],['Backend/tests/developer.test.js','Developer test suite'],
  ['tests/developer.test.js','Standalone developer test suite'],
];

async function metadata(root,path,purpose) {
  try {
    const absolute=join(root,path);
    const file=await stat(absolute);
    if(!file.isFile())return {path,purpose,available:false};
    let manifest;
    if(path.endsWith('package.json')&&file.size<100_000) {
      const json=JSON.parse(await readFile(absolute,'utf8'));
      const safe=value=>typeof value==='string'&&/^[a-zA-Z0-9@./_-]{1,100}$/.test(value)?value:null;
      manifest={name:safe(json.name),version:safe(json.version),
        dependencies:Object.keys(json.dependencies||{}).filter(safe).length,devDependencies:Object.keys(json.devDependencies||{}).filter(safe).length};
    }
    return {path,purpose,available:true,bytes:file.size,...(manifest&&{manifest})};
  }catch{return {path,purpose,available:false};}
}
let cached;
export function configurationManifest() {
  const now=Date.now();
  if(!cached||cached.until<=now) {
    cached={until:now+5*60_000,value:(async()=>{
      const parent=dirname(backend.replace(/[\\/]$/,''));
      const combined=(await metadata(parent,'Frontend/package.json','Frontend manifest')).available;
      return {scope:combined?'Full workspace':'Standalone backend',updatedAt:new Date(),files:
        await Promise.all(candidates.map(([path,purpose])=>metadata(combined?parent:backend,path,purpose)))};
    })()};
  }
  return cached.value;
}
