import { DeveloperAiDay } from './models.js';
import { ProductVideoCache, YouTubeDailyQuota } from '../models/product-video-cache.js';
import { quotaDate } from '../services/product-videos.js';
import { productAiUsage } from '../services/product-ai-storage.js';
import { cfLimit, cfModel, cfRate, nextQuotaReset, utcDay } from './quota.js';

const read = async query => { try { return await query.maxTimeMS(1200).lean(); } catch { return null; } };
const latency = row => row?.calls ? Math.round(row.latency/row.calls) : null;
const portal = {
  cloudflare:'https://dash.cloudflare.com/',youtube:'https://console.cloud.google.com/apis/api/youtube.googleapis.com/quotas',
  serpapi:'https://serpapi.com/dashboard',gemini:'https://aistudio.google.com/usage',
  render:'https://dashboard.render.com/',atlas:'https://cloud.mongodb.com/',github:'https://github.com/actions',
  meta:'https://developers.facebook.com/apps/',
};

function quota(metricName, quotaUnit, used, limit, measurementSource, {resetAt, resetPeriod, safetyThreshold, remaining}={}) {
  return {metricName,quotaUnit,used:used??null,limit:limit??null,
    remaining:remaining??(Number.isFinite(limit)&&Number.isFinite(used)?Math.max(0,limit-used):null),
    resetAt,resetPeriod,safetyThreshold,measurementSource};
}

function service(serviceId, serviceName, provider, dashboard, data={}) {
  return {serviceId,serviceName,provider,dashboard,status:'Provider dashboard only', plan:'Unavailable',
    measurementSource:'Provider account telemetry unavailable',quotas:[],...data};
}

export async function serviceRegistry(config, now = new Date()) {
  const [ai,video,products,videos] = await Promise.all([
    read(DeveloperAiDay.findById(utcDay(now))),read(YouTubeDailyQuota.findById(quotaDate(now))),
    productAiUsage(config,now).catch(()=>null),read(ProductVideoCache.findOne({}).sort({updatedAt:-1}).select('updatedAt')),
  ]);
  const knownAi = config.AI_PROVIDER==='cloudflare'&&config.AI_FREE_ONLY==='false'&&config.AI_API_KEY&&config.AI_CLOUDFLARE_ACCOUNT_ID&&cfRate(config);
  const yt = Boolean(config.YOUTUBE_API_KEY);
  const active = products?.active;
  const serp = products?.serp;
  const account = active?serp?.provider:null;
  const gem = products?.gemini;
  const gemConfigured = Boolean(config.PRODUCT_GEMINI_API_KEY);
  const data = [
    service('sia','SIA classifier','Cloudflare Workers AI',portal.cloudflare,{
      status:knownAi?'Configured':config.AI_PROVIDER==='store'?'Local catalogue fallback':'Local fallback or provider usage unavailable',
      plan:'Published free allowance; account not independently verified',model:cfModel(config),
      today:ai?.requests,successful:ai?.succeeded,failed:ai?.failed,input:ai?.input,output:ai?.output,
      rateLimits:ai?.limited,timeouts:ai?.timeouts,meanMs:ai?.requests?Math.round(ai.duration/ai.requests):null,
      quotas:knownAi?[quota('Internal neuron budget','neurons',ai?.used??0,cfLimit(config),'Local reservations / token-based estimates',
        {resetAt:nextQuotaReset('UTC',now),resetPeriod:'Daily, UTC',safetyThreshold:cfLimit(config)})]:[]}),
    service('youtube','Product videos','YouTube Data API',portal.youtube,{
      status:yt?(video?.blocked?'Provider blocked':'Configured'):'Not configured',
      lastSuccess:videos?.updatedAt,measurementSource:'Local endpoint reservations; playback is separate',
      quotas:yt?[
        quota('Search reservations','searches',video?.searches??0,Math.min(90,config.YOUTUBE_SEARCH_DAILY_QUOTA??100),'Local cap',
          {resetAt:nextQuotaReset('America/Los_Angeles',now),resetPeriod:'Daily, Pacific'}),
        quota('Metadata reservations','metadata requests',video?.detailLookups??0,config.YOUTUBE_DATA_DAILY_QUOTA,'Local configured cap',
          {resetAt:nextQuotaReset('America/Los_Angeles',now),resetPeriod:'Daily, Pacific'}),
      ]:[]}),
    service('serp','Product search','SerpApi',portal.serpapi,{
      status:config.PRODUCT_AI_ENABLED!=='true'?'Disabled':!config.PRODUCT_SERPAPI_KEY?'Not configured':products?.remaining===0?'Safety limit reached':account?'Verified free account':'Configured; account not measured yet',
      plan:account?.plan, today:products?.serpToday?.calls, month:serp?.calls, successful:serp?.succeeded,failed:serp?.failed,
      cacheHits:products?.cacheHits,cacheMisses:products?.cacheMisses,localCachePeriod:'Current UTC month',
      rateLimits:serp?.limited,timeouts:serp?.timeouts,meanMs:latency(serp),
      lastSuccess:serp?.lastSuccess,lastFailure:serp?.lastFailure,lastMeasured:account?.observedAt,
      measurementSource:'Provider account snapshot plus persistent local requests',
      hourlyLimit:account?.hourlyLimit,providerCached:serp?.providerCached,billable:serp?.calls&&serp.billableMeasured===serp.calls?serp.billable:null,
      quotas:account?[
        quota('Account billing period','searches',account.used,account.allowance,'Provider account snapshot',{resetAt:account.resetAt,resetPeriod:'Billing renewal date',remaining:account.remaining}),
        quota('Internal safety limit','reservations',serp.reserved,products.limit,'Persistent local reservations and provider usage floor',
          {resetAt:account.resetAt,resetPeriod:'Provider billing renewal',safetyThreshold:products.limit}),
      ]:[]}),
    service('gemini','Product descriptions','Google Gemini',portal.gemini,{
      status:config.PRODUCT_AI_ENABLED!=='true'?'Disabled':!gemConfigured?'Not configured':config.PRODUCT_GEMINI_UNBILLED!=='true'?'Unbilled project confirmation needed':'Configured',
      model:config.PRODUCT_GEMINI_MODEL,plan:config.PRODUCT_GEMINI_UNBILLED==='true'?'Unbilled project, operator confirmed':'Account plan unavailable',
      today:gem?.calls,month:products?.geminiMonth?.calls,successful:gem?.succeeded,failed:gem?.failed,
      input:gem?.measuredTokens?gem.input:null,output:gem?.measuredTokens?gem.output:null,rateLimits:gem?.limited,timeouts:gem?.timeouts,
      meanMs:latency(gem),lastSuccess:gem?.lastSuccess,lastFailure:gem?.lastFailure,
      measurementSource:'Persistent local requests, provider token metadata when returned',
      quotas:gemConfigured?[
        quota('Internal daily budget','requests',gem?.reserved??0,config.PRODUCT_GEMINI_RPD,'Local safety limit; provider quota unavailable',
          {resetAt:products?.reset,resetPeriod:'Daily, Pacific'}),
        quota('Internal minute budget','requests',products?.geminiMinute?.reserved??0,config.PRODUCT_GEMINI_RPM,'Local safety limit; provider quota unavailable',
          {resetAt:new Date((Math.floor(+now/60_000)+1)*60_000),resetPeriod:'Fixed UTC minute window'}),
        quota('Project model token quota','tokens/min',null,null,'Check AI Studio rate limits'),
      ]:[]}),
    service('pages','Storefront hosting','Cloudflare Pages',portal.cloudflare),
    service('workers','Worker execution','Cloudflare Workers',portal.cloudflare),
    service('render','Backend hosting','Render',portal.render,{quotas:[
      quota('Instance hours','hours',null,null,'Render workspace usage unavailable'),
      quota('Outbound bandwidth','GB',null,null,'Render workspace usage unavailable'),
      quota('Build pipeline','minutes',null,null,'Render workspace usage unavailable'),
      quota('Services and custom domains','resources',null,null,'Render workspace usage unavailable'),
    ]}),
    service('atlas','Database hosting','MongoDB Atlas',portal.atlas,{status:config.MONGODB_URI?'Driver configured':'Not configured',measurementSource:'Driver diagnostics; account allowance unavailable'}),
    service('github','Repository and CI','GitHub',portal.github),
    service('meta','WhatsApp','Meta',portal.meta,{status:config.WHATSAPP_ACCESS_TOKEN?'Configured':'Not configured'}),
  ];
  return {services:data,updatedAt:now};
}
