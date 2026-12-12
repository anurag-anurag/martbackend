import os from 'node:os';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import mongoose from 'mongoose';
import { Category, Product, Sale } from '../models.js';
import { ProductVideoCache, YouTubeDailyQuota } from '../models/product-video-cache.js';
import { quotaDate } from '../services/product-videos.js';
import { whatsappAvailability } from '../services/whatsapp.js';
import { DeveloperAiDay, DeveloperMetric, DeveloperReport } from './models.js';
import { cfLimit, cfModel, cfRate, nextQuotaReset, utcDay } from './quota.js';
import { percentile, telemetryState } from './telemetry.js';
import { serviceRegistry } from './service-registry.js';
import { configurationManifest } from './configuration-manifest.js';

const day = 86_400_000;
const hour = 3_600_000;
const mongoOptions = { maxTimeMS: 1600, timeoutMS: 2200 };
const loop = monitorEventLoopDelay({ resolution: 40 });
loop.enable();
const card = (label, value, detail = '', tone = '') => ({ label, value, detail, tone });
const table = (title, columns, rows) => ({ title, columns, rows });
const report = ({ cards = [], tables = [], series = [], notices = [], links = [] } = {}) => ({ cards, tables, series, notices, links, updatedAt: new Date() });
const link = (label, href) => ({ label, href });
const fixed = value => Number.isFinite(value) ? +value.toFixed(1) : null;
const mb = value => Number.isFinite(value) ? fixed(value / 1048576) : null;
const envGroups = {
  Runtime: { NODE_ENV: 'Deployment mode', HOST: 'Listening interface', PORT: 'Listening port', STORE_TIMEZONE: 'Store timezone', APP_ORIGINS: 'Allowed browser origins', MEDIA_STORAGE: 'Disk or GridFS' },
  Security: { JWT_SECRET: 'Existing store signing key', COOKIE_SECURE: 'Require secure cookies', TRUST_PROXY: 'Trusted proxy hops', DEVELOPER_ENABLED: 'Enable private portal', DEVELOPER_ENCRYPTION_KEY: 'Separate MFA encryption key', DEVELOPER_TELEMETRY: 'Enable monitoring', DEVELOPER_RETENTION_DAYS: 'Telemetry retention window' },
  Database: { MONGODB_URI: 'Backend database connection', MONGODB_DNS_SERVERS: 'Optional resolver override' },
  'SIA AI': { AI_PROVIDER: 'Classifier provider', AI_MODEL: 'Classifier model', AI_API_KEY: 'Provider credential', AI_CLOUDFLARE_ACCOUNT_ID: 'Cloudflare account identifier', AI_FREE_ONLY: 'Existing remote classifier setting', AI_DAILY_NEURON_LIMIT: 'Internal daily neuron ceiling' },
  YouTube: { YOUTUBE_API_KEY: 'Data API credential', YOUTUBE_REGION: 'Catalogue region', YOUTUBE_SEARCH_DAILY_QUOTA: 'Project search quota override', YOUTUBE_DATA_DAILY_QUOTA: 'Project metadata quota override' },
  'Product AI': { PRODUCT_AI_ENABLED:'Enable staff creation lookup',PRODUCT_AI_FREE_ONLY:'Free providers only',PRODUCT_AI_ALLOW_PAID_FALLBACK:'Paid fallback stays disabled',
    PRODUCT_SERPAPI_KEY:'Google search credential',PRODUCT_GEMINI_API_KEY:'Gemini credential',PRODUCT_GEMINI_MODEL:'Text model',PRODUCT_GEMINI_UNBILLED:'Confirm unbilled Gemini project',
    PRODUCT_SERPAPI_MONTHLY_LIMIT:'Monthly app ceiling',PRODUCT_SERPAPI_SAFETY_LIMIT:'Safety threshold',PRODUCT_GEMINI_RPM:'Local minute cap',PRODUCT_GEMINI_RPD:'Local daily cap',
    PRODUCT_AI_REQUEST_TIMEOUT_MS:'Lookup timeout',PRODUCT_AI_CACHE_ENABLED:'Persist lookup results',PRODUCT_AI_CACHE_TTL_HOURS:'Cache lifetime in hours' },
  Hosting: { SERVER_MONITOR_URL:'Independent Cloudflare monitor endpoint',SERVER_MONITOR_BRIDGE_SECRET:'Private monitoring bridge credential', RENDER_GIT_BRANCH:'Render build branch',RENDER_GIT_COMMIT:'Render build revision',GITHUB_REPOSITORY:'Repository name supplied by CI' },
  WhatsApp: { WHATSAPP_ACCESS_TOKEN: 'Meta API credential', WHATSAPP_PHONE_NUMBER_ID: 'Sender identity', WHATSAPP_APP_SECRET: 'Webhook signing secret', WHATSAPP_VERIFY_TOKEN: 'Webhook verification token', WHATSAPP_GRAPH_VERSION: 'Meta Graph version' },
};
const secretNames = /SECRET|URL|URI|KEY|TOKEN|ACCOUNT_ID|NUMBER_ID/;
export const environment = config => Object.entries(envGroups).flatMap(([group, entries]) => Object.entries(entries).map(([name, purpose]) => ({
  group, name, purpose, present: (config[name] !== undefined || Boolean(process.env[name])) && config[name] !== '' && (!Array.isArray(config[name]) || config[name].length > 0),
  required: ['MONGODB_URI', 'JWT_SECRET', 'DEVELOPER_ENCRYPTION_KEY'].includes(name), secret: secretNames.test(name),
})));
export const envExample = config => Object.entries(envGroups).map(([group]) => `# ${group}\n` + environment(config).filter(item => item.group === group).map(item => `# ${item.purpose}\n${item.name}=`).join('\n')).join('\n\n') + '\n';

const read = (kind, days, window) => DeveloperMetric.find({ kind, hour: window
  ? { $gte:new Date(Math.floor(window.from/hour)*hour),$lt:new Date(window.to) }
  : { $gte: new Date(Date.now() - days * day) } })
  .sort({ hour: -1 }).limit(12_000).maxTimeMS(2500).lean();
const count = rows => rows.reduce((sum, row) => sum + row.count, 0);
function fold(rows, by) {
  const groups = new Map();
  for (const row of rows) {
    const key = by(row);
    let total = groups.get(key);
    if (!total) { total = { key, count: 0, sum: 0, bytes: 0, bins: {} }; groups.set(key, total); }
    total.count += row.count;
    total.sum += row.sum;
    total.bytes += row.bytes;
    for (const [limit, amount] of Object.entries(row.bins || {})) total.bins[limit] = (total.bins[limit] || 0) + amount;
  }
  return [...groups.values()];
}
const top = (rows, by) => fold(rows, by).sort((a, b) => b.count - a.count).slice(0, 25);
const seriesFor = rows => fold(rows, row => row.hour.toISOString().slice(0, 10)).sort((a, b) => a.key.localeCompare(b.key)).map(row => ({ label: row.key, value: row.count }));
const limitedRead = async job => { try { return await job(); } catch { return null; } };
const boundary = (bins, n, p, min = 1, scale = 1) => n >= min ? (percentile(bins, n, p) ?? 0) / scale : null;

async function traffic(days,window) {
  const [rows, browsers] = await Promise.all([read('traffic', days,window), read('browser', days,window)]);
  const pages = rows.filter(row => row.name === 'page');
  const active = rows.filter(row => row.name === 'active' && +row.hour >= Date.now() - hour);
  const today = utcDay();
  const unique = (items, field = 'slots') => {
    const size = new Set(items.flatMap(item => item[field] || [])).size;
    return size === 1024 ? null : Math.round(-1024 * Math.log(1 - size / 1024));
  };
  const entities = top(rows.filter(row => /^(product|category):[a-f0-9]{24}$/.test(row.name)), row => row.name);
  const matched = top(rows.filter(row => /^search-(product|category):[a-f0-9]{24}$/.test(row.name)), row => row.name);
  const ids = prefix => [...entities, ...matched].filter(item => [prefix, 'search-' + prefix].includes(item.key.split(':')[0])).map(item => item.key.split(':')[1]);
  const [products, categories] = await Promise.all([Product.find({ _id: { $in: ids('product') } }).select('name').lean(), Category.find({ _id: { $in: ids('category') } }).select('name').lean()]);
  const labels = new Map([...products, ...categories].map(row => [String(row._id), row.name]));
  const peakHour = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' });
  const todayPages = pages.filter(row => utcDay(row.hour) === today);
  return report({ cards: [card('Sampled page views', count(pages)), card('Visitor estimate today', unique(todayPages, 'visitors'), 'Sampled browsers, daily buckets'),
    card('Session estimate today', unique(todayPages)), card('Signed-in sessions today', unique(todayPages.filter(row => row.lane === 'authenticated'))),
    card('Active session estimate', unique(active.filter(row => utcDay(row.hour) === today)), 'Current or previous hourly bucket'), card('Search interactions', count(rows.filter(row => row.name === 'search'))), card('Bag additions', count(rows.filter(row => row.name === 'bag')))],
  tables: [table('Device and sign-in status', ['Device', 'Audience', 'Views'], top(pages, row => `${row.device}|${row.lane}`).map(row => [...row.key.split('|'), row.count])),
    table('Browsers', ['Browser', 'Views'], top(browsers, row => row.name).map(row => [row.key, row.count])),
    table('Top product and category views', ['Type', 'Catalogue item', 'Views'], entities.map(row => { const [type, id] = row.key.split(':'); return [type, labels.get(id) ?? 'Removed item', row.count]; })),
    table('Searches matched to catalogue names', ['Type', 'Catalogue item', 'Searches'], matched.map(row => { const [type, id] = row.key.split(':'); return [type.slice(7), labels.get(id) ?? 'Removed item', row.count]; })),
    table('Peak hours, IST', ['Hour', 'Sampled views'], top(pages, row => peakHour.format(row.hour)).map(row => [row.key, row.count]))],
  series: seriesFor(pages), notices: ['Measurements come from sampled first-party browser events. Session estimates use rotating anonymous buckets. Raw search queries, IP addresses and user IDs are excluded. Custom filters use IST calendar dates and hourly buckets.'] });
}

async function apiReport(days,window) {
  const rows = await read('http', days,window);
  const publicRows = rows.filter(row => row.lane !== 'developer');
  const totals = fold(publicRows, () => 'total')[0];
  const status = row => row.name.split(' ').at(-1);
  const failures = count(publicRows.filter(row => Number(status(row)) >= 400));
  const endpoints = top(publicRows, row => row.name.slice(0, -4));
  const hourly = fold(publicRows, row => row.hour.toISOString()).sort((a, b) => b.key.localeCompare(a.key)).slice(0, 48);
  const minutes = telemetryState().minutes;
  return report({ cards: [card('Backend HTTP requests', totals?.count || 0), card('Requests today', count(publicRows.filter(row => utcDay(row.hour) === utcDay())), 'UTC'),
    card('HTTP error rate', totals ? fixed(100 * failures / totals.count) + '%' : null), card('Mean latency', totals ? fixed(totals.sum / totals.count) + ' ms' : null),
    card('P95 latency band', totals ? boundary(totals.bins, totals.count, .95, 20) : null, 'ms upper bound, 20 samples minimum')],
  series: minutes.map(item => ({ label: item.at.toISOString().slice(11, 16), value: item.requests })),
  tables: [table('Endpoint latency', ['Endpoint', 'Requests', 'Mean ms', 'P50 ≤ ms', 'P95 ≤ ms', 'P99 ≤ ms', 'Known bytes'], endpoints.map(row => [row.key, row.count,
    fixed(row.sum / row.count), boundary(row.bins, row.count, .5), boundary(row.bins, row.count, .95, 20), boundary(row.bins, row.count, .99, 100), row.bytes])),
    table('Response status', ['Status', 'Requests'], top(rows, status).map(row => [row.key, row.count])),
    table('Hourly totals', ['Hour', 'Requests', 'Average ms'], hourly.map(row => [row.key, row.count, fixed(row.sum / row.count)])),
    table('Traffic sources', ['Lane', 'Type', 'Requests'], top(rows, row => `${row.lane}:${row.device}`).map(row => [...row.key.split(':'), row.count]))],
  notices: ['Counts cover requests that reached Express. CDN cache hits are available from Cloudflare. Private dashboard polling is excluded from customer and storefront totals.', 'Minute series is from this process. Hourly buckets persist in MongoDB.'] });
}

export const providerLinks = {
  atlas: link('MongoDB Atlas', 'https://cloud.mongodb.com/'), cf: link('Cloudflare dashboard', 'https://dash.cloudflare.com/'),
  ai: link('Workers AI pricing and reset', 'https://developers.cloudflare.com/workers-ai/platform/pricing/'),
  yt: link('Google Cloud quotas', 'https://console.cloud.google.com/apis/api/youtube.googleapis.com/quotas'),
  render: link('Render dashboard', 'https://dashboard.render.com/'), github: link('GitHub Actions', 'https://github.com/actions'),
  meta: link('Meta app dashboard', 'https://developers.facebook.com/apps/'),
};

async function aiReport(config, days) {
  const [history, local] = await Promise.all([DeveloperAiDay.find({ _id: { $gte: utcDay(new Date(Date.now() - days * day)) } }).sort({ _id: 1 }).limit(35).lean(), read('sia', days)]);
  const today = history.find(row => row._id === utcDay());
  const spent = today?.used || 0;
  const available = Math.max(0, cfLimit(config) - spent);
  const known = config.AI_PROVIDER === 'cloudflare' && !!cfRate(config);
  const reset = nextQuotaReset('UTC');
  return report({ cards: [card('Configured provider', config.AI_PROVIDER), card('Model', config.AI_PROVIDER === 'cloudflare' ? cfModel(config) : config.AI_MODEL || 'Provider default'),
    card('Estimated neurons today', known ? spent : null), card('Remaining internal budget', known ? available : null), card('Next reset', reset.toISOString(), 'UTC midnight · 05:30 IST'),
    card('Estimated requests remaining', known && today?.requests && spent ? Math.floor(available / (spent / today.requests)) : null),
    card('Fallback responses', count(local.filter(row => row.name === 'store')))],
  series: history.map(row => ({ label: row._id, value: row.used })),
  tables: [table('Workers AI daily usage', ['UTC date', 'Calls', 'Successful', 'Failed', 'Input tokens', 'Output tokens', 'Reported usage calls', 'Estimated neurons', 'Limited', 'Timeouts', 'Mean ms'],
    history.map(row => [row._id, row.requests, row.succeeded, row.failed, row.input, row.output, row.measured, row.used, row.limited, row.timeouts, row.requests ? fixed(row.duration / row.requests) : null])),
    table('Classifier telemetry', ['Event', 'Count'], top(local, row => row.name).map(row => [row.key, row.count]))],
  notices: ['Cloudflare documents 10,000 free neurons daily. This app budgets only its own measured or conservatively reserved usage. Account-wide usage and plan require verification in Cloudflare.', 'The catalogue fallback remains available when the internal budget is exhausted or a model has no verified rate. No provider probes consume quota.'], links: [providerLinks.ai, providerLinks.cf] });
}

async function youtubeReport(config, days) {
  const now = new Date();
  const reset = nextQuotaReset('America/Los_Angeles', now);
  const [history, cache, telemetry, playback] = await Promise.all([
    YouTubeDailyQuota.find({ _id: { $gte: quotaDate(new Date(+now - days * day)) } }).sort({ _id: 1 }).limit(35).lean(),
    limitedRead(() => ProductVideoCache.aggregate([{ $group: { _id: null, playable: { $sum: { $cond: [{ $gt: [{ $size: '$items' }, 0] }, 1, 0] } },
      empty: { $sum: { $cond: [{ $and: [{ $eq: [{ $size: '$items' }, 0] }, { $not: ['$lease'] }] }, 1, 0] } },
      pending: { $sum: { $cond: ['$lease', 1, 0] } }, expired: { $sum: { $cond: [{ $lte: ['$nextLookupAt', now] }, 1, 0] } } } }]).option({ maxTimeMS: 1500 })),
    read('youtube', days), read('traffic', days),
  ]);
  const today = history.find(row => row._id === quotaDate(now));
  const limit = Math.min(90, config.YOUTUBE_SEARCH_DAILY_QUOTA ?? 100);
  const detail = Math.min(10000, config.YOUTUBE_DATA_DAILY_QUOTA ?? 10000);
  const cached = cache?.[0];
  const hits = count(telemetry.filter(row => row.name === 'cache-hit'));
  const misses = count(telemetry.filter(row => row.name === 'cache-miss'));
  return report({ cards: [card('Integration', !config.YOUTUBE_API_KEY ? 'Not configured' : today?.blocked ? 'Quota exhausted' : 'Configured'),
    card('Search reservations today', today?.searches || 0, `Of ${limit} allowed by this app`), card('Remaining discovery requests', today?.blocked ? 0 : Math.max(0, Math.min(limit - (today?.searches || 0), detail - (today?.detailLookups || 0)))),
    card('Metadata reservations today', today?.detailLookups || 0), card('Reset', reset.toISOString(), 'Pacific midnight · see local countdown'),
    card('Playable cache entries', cache ? cached?.playable || 0 : null), card('Cache hit rate', hits + misses ? fixed(hits * 100 / (hits + misses)) + '%' : null),
    card('Sampled starts', count(playback.filter(row => row.name === 'video-start'))), card('Sampled playback errors', count(playback.filter(row => row.name === 'video-error')))],
  series: history.map(row => ({ label: row._id, value: row.searches })),
  tables: [table('Pacific day quota reservations', ['Date', 'Search', 'Metadata reserved', 'Provider block'], history.map(row => [row._id, row.searches, row.detailLookups, row.blocked])),
    table('Discovery operations', ['Operation', 'Count', 'Mean ms'], top(telemetry, row => row.name).map(row => [row.key, row.count, fixed(row.sum / row.count)])),
    table('Cache status', ['State', 'Entries'], [['No match', cached?.empty ?? (cache ? 0 : null)], ['Pending', cached?.pending ?? (cache ? 0 : null)], ['Eligible for refresh', cached?.expired ?? (cache ? 0 : null)]])],
  notices: ['Reservations protect both endpoint budgets before discovery. Actual endpoint calls can be lower. Embedded playback uses no Data API search quota.', 'Google Cloud Console is the source for the actual project-specific allocation.'], links: [providerLinks.yt] });
}

let dbCache;
async function databaseSummary() {
  const client = mongoose.connection.db;
  if (!client || mongoose.connection.readyState !== 1) return { status: 'Offline', rows: [] };
  if (dbCache?.client === client && dbCache.until > Date.now()) return dbCache.value;
  const start = performance.now();
  const ping = await limitedRead(() => client.command({ ping: 1 }, mongoOptions));
  const latency = ping ? fixed(performance.now() - start) : null;
  const [stats, names] = await Promise.all([limitedRead(() => client.command({ dbStats: 1 }, mongoOptions)),
    limitedRead(async () => (await client.listCollections({}, { nameOnly: true, ...mongoOptions }).toArray()).slice(0, 60))]);
  const rows = [];
  // Bound concurrency and scan budget even on small Atlas instances.
  for (const batch of Array.from({ length: Math.ceil((names?.length || 0) / 8) }, (_, index) => (names || []).slice(index * 8, index * 8 + 8))) {
    rows.push(...await Promise.all(batch.map(async ({ name }) => {
      const collection = client.collection(name);
      const [documents, indexes] = await Promise.all([limitedRead(() => collection.estimatedDocumentCount(mongoOptions)),
        limitedRead(() => collection.indexes(mongoOptions))]);
      const schema = Object.values(mongoose.models).find(model => model.collection.name === name)?.schema;
      return [name, documents, indexes?.slice(0, 18).map(index => Object.entries(index.key).map(([field, order]) => `${field} ${order}`).join(', ')).join(' · '),
        schema && Object.values(schema.paths).slice(0, 45).map(field => `${field.path} (${field.instance})`).join(', ')];
    })));
  }
  const value = { status: ping ? 'Healthy' : 'Degraded', database: client.databaseName, latency, stats, rows };
  dbCache = { client, until: Date.now() + 90_000, value };
  return value;
}

let lastPing;
async function overviewTraffic(config) {
  if(config.DEVELOPER_TELEMETRY!=='true')return null;
  const now=new Date();
  const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const today=new Date(Math.floor(Date.parse(date+'T00:00:00+05:30')/hour)*hour);
  const month=new Date(Math.floor(Date.parse(date.slice(0,7)+'-01T00:00:00+05:30')/hour)*hour);
  const rows=await limitedRead(()=>DeveloperMetric.aggregate([
    {$match:{hour:{$gte:month},$or:[{kind:'traffic',name:'page'},{kind:'http',lane:{$nin:['developer','monitor']}}]}},
    {$group:{_id:'$kind',month:{$sum:'$count'},today:{$sum:{$cond:[{$gte:['$hour',today]},'$count',0]}},
      sum:{$sum:'$sum'},errors:{$sum:{$cond:[{$and:[{$eq:['$kind','http']},{$regexMatch:{input:'$name',regex:' [45][0-9]{2}$'}}]},'$count',0]}}}},
  ]).option({maxTimeMS:1100}));
  if(!rows)return null;
  return {page:rows.find(row=>row._id==='traffic'),http:rows.find(row=>row._id==='http')};
}

async function overview(app, config) {
  const client = mongoose.connection.db;
  const start = performance.now();
  const online = client && mongoose.connection.readyState === 1 && await limitedRead(() => client.command({ ping: 1 }, mongoOptions));
  if (online) lastPing = new Date();
  const memory = process.memoryUsage();
  const cpu = process.cpuUsage();
  const samples = telemetryState();
  const traffic=await overviewTraffic(config);
  return report({ cards: [card('Backend', 'Healthy', 'This request reached Express', 'good'), card('Database', online ? 'Healthy' : 'Offline', online ? fixed(performance.now() - start) + ' ms ping' : '', online ? 'good' : 'bad'),
    card('Storefront page views today',traffic?traffic.page?.today??0:null,'Sampled page views, IST hourly buckets'),
    card('Storefront page views this month',traffic?traffic.page?.month??0:null,'Browser telemetry; CDN hits unavailable'),
    card('Backend requests today',traffic?traffic.http?.today??0:null,'Express requests'),
    card('Backend failed requests this month',traffic?traffic.http?.errors??0:null,'Observed HTTP 4xx and 5xx'),
    card('Mean backend latency this month',traffic?.http?.month?fixed(traffic.http.sum/traffic.http.month)+' ms':null),
    card('Product search',config.PRODUCT_SERPAPI_KEY?'Configured':'Not configured'),
    card('Gemini product AI',config.PRODUCT_GEMINI_API_KEY&&config.PRODUCT_GEMINI_UNBILLED==='true'?'Configured':'Unavailable or unconfirmed'),
    card('Deployed revision',/^[\da-f]{7,40}$/i.test(process.env.RENDER_GIT_COMMIT||'')?process.env.RENDER_GIT_COMMIT:null,'Render metadata when available'),
    card('Backend uptime', Math.round(process.uptime()) + ' s'), card('RSS memory', mb(memory.rss) + ' MiB'), card('Event loop P95', fixed(loop.percentile(95) / 1e6) + ' ms'),
    card('Process CPU consumed', fixed((cpu.user + cpu.system) / 1e6) + ' s', 'Since process start'), card('Socket.IO', app.get('io') ? 'Attached' : 'Unavailable', 'Server attachment, not client reachability'),
    card('SIA classifier', config.AI_PROVIDER || 'store', 'Catalogue fallback is local'), card('YouTube', config.YOUTUBE_API_KEY ? 'Configured' : 'Not configured'),
    card('Last database success', lastPing?.toISOString() ?? null), card('Telemetry drops', samples.dropped, 'Unwritten samples since process start', samples.dropped ? 'warn' : '')],
  series: samples.minutes.map(row => ({ label: row.at.toISOString().slice(11, 16), value: row.requests })),
  notices: ['Metrics reflect this running instance and available database records. Hosted instance and CDN analytics require their provider dashboards.'] });
}

async function perf(days,window) {
  const rows = await read('performance', days,window);
  const grouped = top(rows, row => `${row.name}:${row.device}`);
  return report({ cards: [card('Raw performance samples', count(rows)), card('Sampling', '10%', 'Random per browsing tab')],
    tables: [table('Frontend performance distributions', ['Metric', 'Device', 'Samples', 'Mean', 'Median band', 'P95 band'], grouped.map(row => {
      const [metric, device] = row.key.split(':');
      const scale = metric === 'cls' ? 1000 : 1;
      return [metric, device, row.count, fixed(row.sum / row.count / scale), boundary(row.bins, row.count, .5, 1, scale), boundary(row.bins, row.count, .95, 20, scale)];
    }))], series: seriesFor(rows), notices: ['Time measurements use milliseconds. CLS is unitless. INP is an approximation from supported interaction timing entries aggregated per page.', 'Sampled 3D previews record scene initialization, first-frame draw calls, triangles, geometry and texture counts. FPS observes an initial animation window. Values are browser measurements rather than GPU memory estimates. Unsupported APIs and detailed GPU profiles require local tools.'] });
}

async function artifacts(kind) {
  const docs = await DeveloperReport.find({ kind, expiresAt: { $gt: new Date() } }).select('title rows createdAt -_id').sort({ createdAt: -1 }).limit(8).lean();
  return docs.map(doc => table(doc.title, ['Item', 'Status or value', 'Evidence'], doc.rows.slice(0, 150).map(row => [row.name, row.value, row.evidence])));
}

const sectionReports = {
  overview: ({ app, config }) => overview(app, config),
  async server({ app,config }) {
    const system=await overview(app,config);
    return {...system,notices:[...system.notices,'Manual readiness checks measure this process and its database. Optional scheduled checks use Render’s management API and leave the web service idle. Workspace billing figures come from the operator’s Render Billing snapshot.'],links:[providerLinks.render]};
  },
  async quotas({config}) {
    const {services}=await serviceRegistry(config);
    return report({tables:[table('Unified API usage',['Service','Provider','Status','Plan','Today','Period calls','Successes','Failures','Metric','Used','Limit','Remaining','Unit','Reset','Source'],
      services.flatMap(service=>(service.quotas.length?service.quotas:[{}]).map(metric=>[service.serviceName,service.provider,service.status,service.plan,service.today,service.month,service.successful,service.failed,metric.metricName,metric.used,metric.limit,metric.remaining,metric.quotaUnit,metric.resetAt,metric.measurementSource||service.measurementSource])))]});
  },
  analytics: ({ days,window }) => traffic(days,window),
  'api-monitor': ({ days,window }) => apiReport(days,window),
  ai: ({ config, days }) => aiReport(config, days),
  youtube: ({ config, days }) => youtubeReport(config, days),
  async database() {
    const db = await databaseSummary();
    return report({ cards: [card('Connectivity', db.status), card('Database', db.database), card('Ping ms', db.latency), card('Collections', db.stats?.collections),
      card('Data MiB', mb(db.stats?.dataSize)), card('Storage MiB', mb(db.stats?.storageSize)), card('Index MiB', mb(db.stats?.indexSize)), card('Documents',db.stats?.objects),
      card('Products',db.rows.find(row=>row[0]==='products')?.[1]),card('Customer records',db.rows.find(row=>row[0]==='customers')?.[1]),
      card('Invoice collection records',db.rows.find(row=>row[0]==='sales')?.[1])],
    tables: [table('Collections and registered schemas', ['Collection', 'Estimated documents', 'Indexes', 'Schema fields'], db.rows)],
    notices: ['No documents or credentials are returned. Pool, slow query profiler, uptime, plan limits and snapshot availability require Atlas permissions or verification.'], links: [providerLinks.atlas] });
  },
  performance: ({ days,window }) => perf(days,window),
  async optimization({ days }) {
    const [rows, builds] = await Promise.all([read('http', days), artifacts('optimization')]);
    const slow = fold(rows.filter(row => row.device === 'api' && row.lane !== 'developer'), row => row.name.slice(0, -4)).filter(row => row.count >= 20)
      .sort((a, b) => b.sum / b.count - a.sum / a.count).slice(0, 12);
    return report({ tables: [table('API review candidates', ['Priority', 'Endpoint', 'Evidence', 'Recommendation'], slow.map(row => [row.sum / row.count > 500 ? 'High' : 'Informational',
      row.key, `${row.count} calls · ${fixed(row.sum / row.count)} ms mean`, 'Profile the request and check cache and index eligibility'])), ...builds],
    notices: ['Local inventory imports add bundle and asset sizes. Improvements and unused code need profiling before changes.'] });
  },
  async backups() {
    return report({ tables: await artifacts('backups'), notices: ['Create encrypted archives using the local backup CLI. Imported manifests record checksums and verification. The portal never serves backup files.'] });
  },
  async restore() {
    return report({ tables: await artifacts('restore'), notices: ['Use the local verify and sandbox-restore workflows with an authenticated owner. The restore target is an isolated loopback database. Production restoration is an infrastructure-owner procedure.'] });
  },
  configuration: ({ config }) => report({ tables: [table('Supported integrations', ['Integration', 'Status', 'Usage source'], [
    ['Workers AI', config.AI_API_KEY && config.AI_CLOUDFLARE_ACCOUNT_ID ? 'Configured' : 'Not configured', 'Internal counters and Cloudflare account dashboard'],
    ['YouTube', config.YOUTUBE_API_KEY ? 'Configured' : 'Not configured', 'Internal counters and Google Cloud Console'],
    ['MongoDB', config.MONGODB_URI ? 'Configured' : 'Not configured', 'Driver diagnostics and Atlas'],
    ['WhatsApp', config.WHATSAPP_ACCESS_TOKEN ? 'Credential configured' : 'Not configured', 'Local delivery status and Meta dashboard'],
    ['Storage', config.MEDIA_STORAGE, 'Database or local media inventory'], ['Render / Cloudflare / GitHub', 'Manual verification required', 'Provider dashboards and approved reports'],
  ])], links: Object.values(providerLinks) }),
  environment: ({ config }) => report({ tables: [table('Environment checklist', ['Group', 'Variable', 'Status', 'Required', 'Secret', 'Purpose'], environment(config)
    .map(row => [row.group, row.name, row.present ? 'Configured' : 'Missing', row.required, row.secret, row.purpose]))],
  notices: ['Values are omitted. Configured means present and accepted by the runtime schema. Provider permissions and expiration depend on the provider.'] }),
  security: ({ config }) => report({ cards: [card('Developer sign-in', 'Email and password'), card('Session lifetime', '30 minutes'), card('Secure cookie', config.secure ? 'Enabled' : 'Local HTTP'),
    card('Allowed browser origins', config.origins.length), card('Audit retention', `${config.DEVELOPER_RETENTION_DAYS ?? 30} days`)],
  notices: ['Use the local recovery command if you lose your developer password. Recent password verification is required to revoke other sessions. Login failures and denied API requests appear in Logs.'] }),
  async deployments() {
    const commit = process.env.RENDER_GIT_COMMIT;
    const branch = process.env.RENDER_GIT_BRANCH;
    return report({ cards: [card('Runtime', process.env.RENDER === 'true' ? 'Render' : 'Local or self-hosted'), card('Deployed commit', /^[\da-f]{7,40}$/i.test(commit || '') ? commit : null),
      card('Render branch', /^[\w./-]{1,64}$/.test(branch || '') ? branch : null), card('Node.js', process.version), card('Operating system', os.platform())],
    tables: await artifacts('deployments'), notices: ['Production branch, deployment dates, CI status, bandwidth and edge cache metrics are unavailable unless verified through provider dashboards or imported reports.'], links: [providerLinks.render, providerLinks.cf, providerLinks.github] });
  },
  async dependencies() { return report({ tables: await artifacts('dependencies'), notices: ['Generate a package-lock inventory locally. Import CI or npm audit findings as reviewed summaries. The portal does not install or mutate dependencies.'] }); },
  async source() {
    const [manifest,imported]=await Promise.all([configurationManifest(),artifacts('source')]);
    return report({cards:[card('Deployment layout',manifest.scope)],tables:[table('Allowlisted configuration manifest',['Relative path','Purpose','Available','Bytes','Package version'],
      manifest.files.map(file=>[file.path,file.purpose,file.available,file.bytes,file.manifest?.version])),...imported],
      notices:['Only allowlisted relative paths and safe package metadata are returned. Environment values and file contents stay private.']});
  },
  async media({ config }) {
    const db = mongoose.connection.db;
    const fields = await limitedRead(() => Product.aggregate([{ $group: { _id: null, images: { $sum: { $size: { $ifNull: ['$images', []] } } },
      models: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$modelPath', ''] }, ''] }, 0, 1] } },
      noImages: { $sum: { $cond: [{ $eq: [{ $size: { $ifNull: ['$images', []] } }, 0] }, 1, 0] } } } }]).option({ maxTimeMS: 1600 }));
    const grid = config.MEDIA_STORAGE === 'gridfs' && await limitedRead(() => db.collection('retailMedia.files').aggregate([{ $group: { _id: null, bytes: { $sum: '$length' }, count: { $sum: 1 } } }], mongoOptions).toArray());
    return report({ cards: [card('Storage', config.MEDIA_STORAGE), card('Product image references', fields?.[0]?.images ?? (fields ? 0 : null)), card('Products without images', fields?.[0]?.noImages ?? (fields ? 0 : null)),
      card('Model references', fields?.[0]?.models ?? (fields ? 0 : null)), card('GridFS files', grid ? grid[0]?.count || 0 : null), card('GridFS MiB', grid ? mb(grid[0]?.bytes || 0) : null)],
    tables: await artifacts('media'), notices: ['Reference counts include repeated paths. Review a local size inventory and confirm references before cleanup.'] });
  },
  async testing() { return report({ tables: await artifacts('testing'), notices: ['Reports are imported from operator-run tests or CI. Use a separate replica set for integration and browser runs.'] }); },
  async whatsapp({ config }) {
    const [availability, rows] = await Promise.all([whatsappAvailability(config), limitedRead(() => Sale.aggregate([
      { $match: { 'whatsapp.status': { $in: ['pending', 'sending', 'sent', 'delivered', 'read', 'failed'] } } },
      { $group: { _id: '$whatsapp.status', count: { $sum: 1 }, attempts: { $sum: '$whatsapp.attempts' }, last: { $max: '$whatsapp.lastAttemptAt' } } },
    ]).option({ maxTimeMS: 1600 }))]);
    return report({ cards: [card('Delivery mode', availability.mode), card('Provider credential', availability.configured ? 'Configured' : 'Not configured')],
      tables: [table('Invoice delivery', ['Status', 'Invoices', 'Attempts', 'Last recorded attempt'], (rows || []).map(row => [row._id, row.count, row.attempts, row.last]))],
      notices: ['Only aggregate invoice statuses are returned. WhatsApp opens no messages and sends no provider requests from this page.'], links: [providerLinks.meta] });
  },
  async notifications({ config }) {
    const [ai, video, requests] = await Promise.all([DeveloperAiDay.findById(utcDay()).lean(), YouTubeDailyQuota.findById(quotaDate(new Date())).lean(), read('http', 1)]);
    const all = count(requests);
    const rate = all ? count(requests.filter(row => / 5\d\d$/.test(row.name))) / all : 0;
    const alerts = [
      ['Workers AI', cfLimit(config) ? (ai?.used || 0) / cfLimit(config) : 0],
      ['YouTube discovery', video?.blocked ? 1 : (video?.searches || 0) / Math.max(1, Math.min(90, config.YOUTUBE_SEARCH_DAILY_QUOTA ?? 100))],
      ['Backend errors (24h)', rate],
    ];
    return report({ tables: [table('Measured thresholds', ['Metric', 'Percent', 'Status'], alerts.map(([name, fraction]) => [name, fixed(fraction * 100), fraction >= .9 ? 'Critical' : fraction >= .75 ? 'Warning' : fraction >= .5 ? 'Watch' : 'Healthy']))],
      notices: ['Alerts are calculated when this page refreshes. They do not provide external uptime monitoring. Optional browser notifications require permission.'] });
  },
};

export const reportFor = (section, context) => Object.hasOwn(sectionReports, section) ? sectionReports[section](context) : null;
