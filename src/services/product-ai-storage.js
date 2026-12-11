import { createHash, randomUUID } from 'node:crypto';
import { model, Schema } from '../models/schema.js';
import { nextQuotaReset } from '../developer/quota.js';

const day = 86_400_000;
const pacific = new Intl.DateTimeFormat('en-CA', {timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit'});
const ttl = [{expiresAt:1},{expireAfterSeconds:0}];

export const ProductAiUsage = model('ProductAiUsage', {
  _id:String, reserved:Number, calls:Number, succeeded:Number, failed:Number, limited:Number,
  timeouts:Number, providerCached:Number, latency:Number, input:Number, output:Number,
  measuredTokens:Number, cacheHits:Number, cacheMisses:Number, planUses:Number, billable:Number,
  billableMeasured:Number, provider:Schema.Types.Mixed, lastSuccess:Date, lastFailure:Date,
  cooldownUntil:Date, expiresAt:Date,
}, [ttl]);
export const ProductAiCache = model('ProductAiCache', {
  _id:String, lease:String, leaseUntil:Date, result:Schema.Types.Mixed, validUntil:Date, expiresAt:Date,
}, [ttl]);
export const productAiModels = [ProductAiUsage,ProductAiCache];

async function initialize(id, expiresAt) {
  await ProductAiUsage.updateOne({_id:id}, {$setOnInsert:{reserved:0,expiresAt}}, {upsert:true})
    .catch(error => { if (error.code !== 11000) throw error; });
}

export async function reserveProductQuota(id, limit, expiresAt, observed = 0) {
  await initialize(id,expiresAt);
  if (observed) await ProductAiUsage.updateOne({_id:id},{$max:{planUses:observed,reserved:observed}});
  return Boolean(await ProductAiUsage.findOneAndUpdate({_id:id,reserved:{$lt:limit},
    $or:[{cooldownUntil:{$exists:false}},{cooldownUntil:{$lte:new Date()}}]},{$inc:{reserved:1}},{new:true,projection:{_id:1}}).lean());
}

export async function reserveGemini(config, now = new Date()) {
  const id = 'gemini:' + pacific.format(now);
  const reset = nextQuotaReset('America/Los_Angeles', now);
  const minute = Math.floor(+now / 60_000);
  const minuteAllowed = await reserveProductQuota('gemini-minute:'+minute,config.PRODUCT_GEMINI_RPM, new Date((minute+5)*60_000));
  if (!minuteAllowed) return null;
  return await reserveProductQuota(id,config.PRODUCT_GEMINI_RPD,new Date(+reset+65*day)) ? id : null;
}

export async function recordProductAiCall(id, {ok, code, duration, input, output, providerCached, billable}) {
  const now = new Date();
  const limited = code === 'quota';
  const measured = Number.isSafeInteger(input) && input >= 0 && Number.isSafeInteger(output) && output >= 0;
  const increments={calls:1,succeeded:ok?1:0,failed:ok?0:1,limited:limited?1:0,timeouts:code==='timeout'?1:0,latency:duration,
      input:measured?input:0,output:measured?output:0,measuredTokens:measured?1:0,providerCached:providerCached?1:0,
      billable:billable===true?1:0,billableMeasured:typeof billable==='boolean'?1:0};
  await ProductAiUsage.updateOne({_id:id},{
    $inc:increments,$set:{[ok?'lastSuccess':'lastFailure']:now,...(limited&&{cooldownUntil:new Date(+now+60_000)})},
  });
  if(id.startsWith('serp:')) {
    const localDay='serp-day:'+now.toISOString().slice(0,10);
    await initialize(localDay,new Date(+now+65*day));
    await ProductAiUsage.updateOne({_id:localDay},{$inc:increments});
  }
}

export async function storeSerpAccount(account) {
  const id = 'serp:' + account.resetAt;
  const expiresAt = new Date(Date.parse(account.resetAt + 'T00:00:00Z') + 65*day);
  await initialize(id,expiresAt);
  await ProductAiUsage.updateOne({_id:id},{$set:{provider:account},$max:{planUses:account.used,reserved:account.used}});
  return id;
}

async function cacheMetric(field) {
  const id = 'cache:'+new Date().toISOString().slice(0,10);
  await ProductAiUsage.updateOne({_id:id},{$inc:{[field]:1},$setOnInsert:{expiresAt:new Date(Date.now()+65*day)}},{upsert:true})
    .catch(error => { if (error.code !== 11000) throw error; return ProductAiUsage.updateOne({_id:id},{$inc:{[field]:1}}); });
}

export async function cachedProductResearch(product, config, run) {
  if (config.PRODUCT_AI_CACHE_ENABLED !== 'true') return run();
  const identity = Object.entries(product).map(([key,value])=>[key,value.toLowerCase().normalize('NFKC').replace(/\s+/g,' ').replace(/(\d)\s+(ml|kg|g|l|pcs)\b/g,'$1$2').trim()]);
  const id = createHash('sha256').update(JSON.stringify([2,config.PRODUCT_GEMINI_MODEL,identity])).digest('hex');
  const now = new Date();
  const cached = await ProductAiCache.findById(id).lean();
  if (cached?.validUntil > now) {
    await cacheMetric('cacheHits');
    return {...cached.result,cached:true};
  }
  const lease = randomUUID();
  const leaseUntil = new Date(+now+config.PRODUCT_AI_REQUEST_TIMEOUT_MS+10_000);
  await ProductAiCache.updateOne({_id:id},{$setOnInsert:{expiresAt:new Date(+leaseUntil+day)}},{upsert:true})
    .catch(error => { if (error.code!==11000) throw error; });
  const claimed = await ProductAiCache.findOneAndUpdate({_id:id,
    $and:[{$or:[{leaseUntil:{$exists:false}},{leaseUntil:{$lte:now}}]},{$or:[{validUntil:{$exists:false}},{validUntil:{$lte:now}}]}]},
    {$set:{lease,leaseUntil,expiresAt:new Date(+leaseUntil+day)}},{new:true}).lean();
  if (!claimed) {
    const current = await ProductAiCache.findById(id).lean();
    if (current?.validUntil > now) {
      await cacheMetric('cacheHits');
      return {...current.result,cached:true};
    }
    return {status:'busy'};
  }
  try {
    await cacheMetric('cacheMisses');
    const result = await run();
    if (['matched','no-match','ambiguous'].includes(result.status) &&
      !['unavailable','quota','cancelled','free-plan-required','setup-required','disabled'].includes(result.aiStatus)) {
      const validUntil = new Date(Date.now()+(result.status==='matched'?config.PRODUCT_AI_CACHE_TTL_HOURS:1)*3_600_000);
      await ProductAiCache.updateOne({_id:id,lease},{$set:{result,validUntil,expiresAt:validUntil}});
    }
    return result;
  } finally {
    await ProductAiCache.updateOne({_id:id,lease},{$unset:{lease:1,leaseUntil:1}});
  }
}

export async function productAiUsage(config, now = new Date()) {
  const month = now.toISOString().slice(0,7);
  const [serp,gemini,history,serpToday,geminiRows,geminiMinute] = await Promise.all([
    ProductAiUsage.findOne({_id:/^serp:/}).sort({_id:-1}).lean(),
    ProductAiUsage.findById('gemini:'+pacific.format(now)).lean(),
    ProductAiUsage.find({_id:{$gte:'cache:'+month,$lt:'cache:'+month+'~'}}).limit(32).lean(),
    ProductAiUsage.findById('serp-day:'+now.toISOString().slice(0,10)).lean(),
    ProductAiUsage.find({_id:{$gte:'gemini:'+pacific.format(now).slice(0,7),$lt:'gemini:'+pacific.format(now).slice(0,7)+'~'}}).limit(32).lean(),
    ProductAiUsage.findById('gemini-minute:'+Math.floor(+now/60_000)).lean(),
  ]);
  const account = serp?.provider;
  const active = account && Date.parse(account.resetAt+'T23:59:59Z') >= +now;
  const limit = active ? Math.min(config.PRODUCT_SERPAPI_MONTHLY_LIMIT,config.PRODUCT_SERPAPI_SAFETY_LIMIT,account.allowance) : null;
  return {serp,serpToday,active:Boolean(active),gemini,geminiMinute,geminiMonth:{calls:geminiRows.reduce((sum,row)=>sum+(row.calls||0),0)},limit,remaining:active?Math.max(0,limit-(serp.reserved||0)):null,
    reset:nextQuotaReset('America/Los_Angeles',now),
    cacheHits:history.reduce((sum,row)=>sum+(row.cacheHits||0),0),cacheMisses:history.reduce((sum,row)=>sum+(row.cacheMisses||0),0)};
}
