import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { resolve, dirname, basename } from 'node:path';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { existsSync } from 'node:fs';
import http from 'node:http';
import { gzipSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import sharp from 'sharp';
const source = resolve(fileURLToPath(new URL('../', import.meta.url)));
const flags = new Set(process.argv.slice(2));
const baselineRef=[...flags].find(flag=>flag.startsWith('--baseline='))?.slice('--baseline='.length);
if(baselineRef!==undefined&&!/^[a-f\d]{7,40}$/i.test(baselineRef))throw new Error('An explicit baseline must be a Git commit SHA.');
const baseline=flags.has('--baseline')||baselineRef!==undefined;
const mongoBinary = process.env.SURYA_PERF_MONGOD || resolve(source, '.mongodb-binaries', 'mongod-x64-win32-7.0.24.exe');
if (!existsSync(mongoBinary)) throw new Error('Set SURYA_PERF_MONGOD to an installed MongoDB 7.0.24 binary.');
let scratch;
let checkout=source;
function run(cmd,args) {
  const result=spawnSync(cmd,args,{encoding:'utf8',windowsHide:true});
  if(result.status!==0)throw new Error(cmd+' failed: '+result.stderr);
}
const load=name=>import(pathToFileURL(resolve(checkout,'src',name)));
let db, server;
const id = n => new mongoose.Types.ObjectId(n.toString(16).padStart(24,'0'));
const timestamp = new Date('2026-06-20T01:00:00.000Z');
const requestedSize = [...flags].find(flag=>flag.startsWith('--products='))?.split('=')[1];
const nProducts = requestedSize === undefined ? 2400 : Number(requestedSize);
if (!Number.isSafeInteger(nProducts) || nProducts < 50 || nProducts > 2400) throw new Error('Use a fixture size of 50 to 2400 products.');
const timed = new Map();
let requestSequence = 0;
const quantile = (values,p) => Number([...values].sort((a,b)=>a-b)[Math.ceil(values.length*p)-1].toFixed(2));
const hash = value => createHash('sha256').update(value).digest('hex').slice(0,16);
function canon(v) {
  if (Array.isArray(v)) return v.map(canon);
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k=>[k,canon(v[k])]));
  return v;
}
function measuredLookups(stages) {
  return stages.flatMap(stage => {
    if (stage.$facet) return Object.values(stage.$facet).flatMap(measuredLookups);
    const lookup=stage.$lookup;
    return lookup?[{as:lookup.as,docs:stage.totalDocsExamined,keys:stage.totalKeysExamined,indexes:stage.indexesUsed,returned:stage.nReturned}]:[];
  });
}
async function profile(pipeline, Product) {
  const plan=await Product.aggregate(pipeline).explain('executionStats');
  const stages=plan.stages??[];
  const cursor=stages.find(stage=>stage.$cursor)?.$cursor??plan;
  return {productDocs:cursor.executionStats?.totalDocsExamined,productKeys:cursor.executionStats?.totalKeysExamined,lookups:measuredLookups(stages)};
}
try {
  if(baseline) {
    scratch=await mkdtemp(resolve(source,'.performance-baseline-'));
    checkout=resolve(scratch,'baseline');
    await mkdir(checkout);
    const archive=resolve(scratch,'baseline.zip');
    run('git',['-c','safe.directory='+source.replaceAll('\\','/'),'-C',source,'archive','--format=zip','--output='+archive,baselineRef??'HEAD']);
    run('tar.exe',['-xf',archive,'-C',checkout]);
  }
  const [{createApp},{getConfig},{connect},{Category,Product,InventoryBatch,User},{hashPassword}]=
    await Promise.all(['app.js','config.js','db.js','models.js','auth.js'].map(load));
  db=await MongoMemoryReplSet.create({
    binary:{systemBinary:mongoBinary,version:'7.0.24'},
    replSet:{count:1,storageEngine:'wiredTiger'},
  });
  const config=getConfig({NODE_ENV:'test',MEDIA_STORAGE:'gridfs',MONGODB_URI:db.getUri('surya_performance'),JWT_SECRET:randomBytes(36).toString('base64url')});
  await connect(config);
  const categories = Array.from({length:8},(_,i)=>({_id:id(10+i),name:'Catalogue '+i,slug:'bench-cat-'+i,active:true,parent:null,sort:i}));
  await Category.collection.insertMany(categories);
  const products=Array.from({length:nProducts},(_,i)=>({
    _id:id(100+i),sku:'BENCH-'+String(i).padStart(4,'0'),name:i%19===0?'Jasmine Herbal Shampoo '+i:'Retail Product '+i,
    nameHi:i%19===0?'चमेली शैम्पू':'उत्पाद',category:categories[i%8]._id,status:'active',
    brand:'Retail Benchmark',description:'Synthetic catalogue data with realistic variant descriptions. '.repeat(5),images:['/uploads/photo.webp'],
    price:9900+i,mrp:12500+i,discount:0,pricingMode:'selling',unit:'piece',featured:i%4===0,
    tags:['retail','sample'],searchKeywords:['benchmark'],createdAt:timestamp,
    variants:[{key:'red',name:'Red',active:true,color:'#ff0000'},{key:'old',name:'Archive',archived:true}],
    sellingUnits:[{key:'pack',name:'Pack',conversion:4000,active:true}],multiUnitEnabled:true,sealedPackTracking:true,sold:i%30,
  }));
  await Product.collection.insertMany(products);
  const batches=products.flatMap((p,i)=>Array.from({length:8},(_,b)=>({
    _id:id(3000+i*8+b),product:p._id,variant:b%4===0?'old':b%3===0?'red':'',code:'FIX-'+b,
    quantity:i%6===0?0:5000+b*1000,createdAt:timestamp,...(b===0&&{expiresAt:new Date('2022-01-01T00:00:00Z')}),
    ...(b%2===0&&{packs:[{unitKey:'pack',count:1}]}),
  })));
  await InventoryBatch.collection.insertMany(batches);
  const password=randomBytes(14).toString('hex');
  await User.create({name:'Test Cashier',email:'bench-cashier@example.test',passwordHash:await hashPassword(password),role:'Cashier'});
  const app = createApp(config);
  const mediaKey='00000000-0000-4000-8000-000000000001-320.webp';
  let seed=1;
  const pixels=Buffer.alloc(320*320*3);
  for (let i=0;i<pixels.length;i++) {
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    pixels[i]=seed>>>24;
  }
  const image=await sharp(pixels,{raw:{width:320,height:320,channels:3}}).webp().toBuffer();
  await app.get('media').write(mediaKey,image);
  server = http.createServer((req, res) => {
    const start = performance.now();
    res.once('finish', () => {
      const key = req.headers['x-bench-request'];
      if (key) timed.set(key, performance.now() - start);
    });
    app(req, res);
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port+'/api/v1';
  const auth=await fetch(base+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'bench-cashier@example.test',password,portal:'staff'})});
  assert.equal(auth.status,200);
  const cookie=auth.headers.getSetCookie().findLast(c=>c.startsWith('smartmart_staff_session=')).split(';')[0];
  await auth.text();
  const routes=[
    {name:'Catalogue (stock last)',path:'/catalog/products?limit=24'},
    {name:'Catalogue (in stock)',path:'/catalog/products?limit=24&availability=in'},
    {name:'Ranked search',path:'/catalog/products?limit=24&q=Jasmine%20Herbal&sort=name'},
    {name:'Product detail',path:'/catalog/products/'+products[1]._id},
    {name:'Staff availability',path:'/admin/products?limit=24&availability=in',staff:true},
  ];
  async function request(route) {
    const before=performance.now();
    const key=String(++requestSequence);
    const headers={'x-bench-request':key,...(route.staff && {cookie,'X-Store-Portal':'staff'})};
    const response=await fetch(base+route.path,{headers,signal:AbortSignal.timeout(60_000)});
    const body=await response.text();
    const serverMs=timed.get(key);
    timed.delete(key);
    return {status:response.status,ms:performance.now()-before,body,serverMs};
  }
  const rows=[];
  for (const route of flags.has('--media-only')?[]:routes) {
    for(let i=0;i<3;i++) assert.equal((await request(route)).status,200,route.name);
    const commands=[];
    mongoose.set('debug',(collection,op,query)=>commands.push({collection,op,query}));
    const sample=await request(route);
    mongoose.set('debug',false);
    assert.equal(sample.status,200);
    const plans=[];
    const stockPipeline=commands.filter(c=>c.op==='aggregate'&&c.collection===Product.collection.name);
    for(const command of stockPipeline) plans.push(await profile(command.query,Product));
    const batchGroups=[];
    for(const command of commands.filter(c=>c.op==='aggregate'&&c.collection===InventoryBatch.collection.name)){
      const plan=await InventoryBatch.aggregate(command.query).explain('executionStats');
      const stats=(plan.stages?.find(stage=>stage.$cursor)?.$cursor??plan).executionStats;
      batchGroups.push({docs:stats?.totalDocsExamined,keys:stats?.totalKeysExamined});
    }
    const times=[], serverTimes=[];
    for(let i=0;i<12;i++){const res=await request(route);assert.equal(res.status,200,route.name);times.push(res.ms);serverTimes.push(res.serverMs);}
    rows.push({
      name:route.name,
      p50:quantile(times,.5),p95:quantile(times,.95),
      serverP50:quantile(serverTimes,.5),serverP95:quantile(serverTimes,.95),
      bytes:Buffer.byteLength(sample.body),gzipBytes:gzipSync(sample.body).length,
      hash:hash(JSON.stringify(canon(JSON.parse(sample.body)))),
      queries:commands.map(x=>x.collection+'.'+x.op),plans,...(batchGroups.length&&{batchGroups}),
    });
  }
  const payload={dataset:{products:nProducts,batches:batches.length,categories:categories.length},rows};
  let metadataLookups=0;
  const bucket=mongoose.mongo.GridFSBucket.prototype;
  const findMedia=bucket.find;
  async function readImage() {
    const start=performance.now();
    const response=await fetch(base.replace(/\/api\/v1$/,'')+'/uploads/'+mediaKey,{signal:AbortSignal.timeout(15_000)});
    assert.equal(response.status,200);
    const body=Buffer.from(await response.arrayBuffer());
    assert.equal(hash(body),hash(image));
    return performance.now()-start;
  }
  for(let i=0;i<3;i++) await readImage();
  bucket.find=function (...args) {
    metadataLookups++;
    return findMedia.apply(this,args);
  };
  try { await readImage(); } finally {
    bucket.find=findMedia;
  }
  const imageTimes=[];
  for(let i=0;i<12;i++) imageTimes.push(await readImage());
  payload.media={bytes:image.length,hash:hash(image),metadataLookups,p50:quantile(imageTimes,.5),p95:quantile(imageTimes,.95)};
  if(flags.has('--load')){
    const target=routes[0];
    const load=[];
    for(const clients of [10,25,50]){
      const before=performance.now(),cpu=process.cpuUsage(),rss=process.memoryUsage().rss;
      const responses=await Promise.all(Array.from({length:clients},async()=>{const samples=[];for(let i=0;i<3;i++)samples.push(await request(target));return samples;}));
      const elapsed=(performance.now()-before)/1000;
      const spent=process.cpuUsage(cpu);
      const all=responses.flat();
      const latency=all.map(response=>response.ms);
      const serverLatency=all.map(response=>response.serverMs);
      load.push({
        clients,n:all.length,errors:all.filter(x=>x.status!==200).length,rps:Number((all.length/elapsed).toFixed(1)),
        p50:quantile(latency,.5),p95:quantile(latency,.95),p99:quantile(latency,.99),
        serverP50:quantile(serverLatency,.5),serverP95:quantile(serverLatency,.95),
        nodeCpuMs:Math.round((spent.user+spent.system)/1000),
        rssBeforeMB:Number((rss/1048576).toFixed(1)),rssAfterMB:Number((process.memoryUsage().rss/1048576).toFixed(1)),
      });
    }
    payload.load=load;
  }
  if (flags.has('--candidate-index') && rows.length) {
    const route={path:'/catalog/products?page=2&limit=24'};
    let indexPipeline;
    mongoose.set('debug',(collection,op,query)=>{
      if(collection===Product.collection.name&&op==='aggregate')indexPipeline=query;
    });
    let before;
    try { before=await request(route); } finally { mongoose.set('debug',false); }
    assert.equal(before.status,200);
    const beforePlan=await profile(indexPipeline,Product);
    const keys={product:1,expiresAt:1};
    const name='perf_sellable_product_expiry';
    await InventoryBatch.collection.createIndex(keys,{name,partialFilterExpression:{quantity:{$gt:0}}});
    const indexed=await request(route);
    assert.equal(indexed.status,200);
    const digest=body=>hash(JSON.stringify(canon(JSON.parse(body))));
    assert.equal(digest(indexed.body),digest(before.body));
    payload.candidateIndex={name,beforePlan,afterPlan:await profile(indexPipeline,Product),hash:digest(indexed.body)};
  }
  console.log(JSON.stringify(payload));
}finally{
  if(server) await new Promise(resolve=>server.close(resolve));
  await mongoose.disconnect();
  await db?.stop();
  if(scratch && dirname(scratch)===source && basename(scratch).startsWith('.performance-baseline-')) await rm(scratch,{recursive:true});
}
