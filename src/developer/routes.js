import express from 'express';
import cookieParser from 'cookie-parser';
import { z } from 'zod';
import { limit } from '../middlewares/http.js';
import { developerEnabled, mountDeveloperAuth, noStore } from './auth.js';
import { DeveloperEvent, DeveloperNote } from './models.js';
import { envExample, reportFor } from './reports.js';
import { recordEvent,writeEvent } from './telemetry.js';
import { serviceRegistry } from './service-registry.js';
import { configurationManifest } from './configuration-manifest.js';
import { databaseReady } from '../config/database.js';
import { monitorBridge } from './server-monitor.js';
import { mountLoginAccounts } from './login-accounts.js';
import { creativeMetrics } from '../routes/creative.js';
import { mountAdminApplication } from '../routes/admin-application.js';

const note = z.object({ title: z.string().trim().min(1).max(100), content: z.string().trim().max(12000) }).strict();
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const idPattern = /^[a-f\d]{24}$/i;
const sensitive = /(?:-----BEGIN [\w ]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|AIza[\w-])[\w-]{14,}|mongodb(?:\+srv)?:\/\/|\bBearer\s+\S+|(?:password|token|secret|api[_-]?key|recovery[_-]?code)\s*[:=]\s*[^\s<>]{8,})/i;
export const containsSensitive = value => sensitive.test(value);
export const reportKinds = new Set(['optimization', 'backups', 'restore', 'deployments', 'dependencies', 'media', 'testing', 'source']);

function csv(value) {
  const content = String(value ?? '');
  const safe = typeof value === 'string' && /^[\s]*[=+@-]|^[\t\r\n]/.test(content) ? "'" + content : content;
  return '"' + safe.replaceAll('"', '""') + '"';
}
function attachment(res, filename, type, body) {
  res.set('Content-Disposition', `attachment; filename="${filename}"`).type(type).send(body);
}
const logRows = rows => rows.map(({ _id, updatedAt, source, category, severity, count, requestId, resolved }) => ({ id: _id, updatedAt, source, category, severity, count, requestId, resolved }));
const bad = res => res.status(400).json({ message: 'Invalid input.' });
const missing = res => res.status(404).json({ message: 'Not found.' });

export function developerRoutes(config) {
  const router = express.Router();
  router.use(noStore);
  router.use((req, res, next) => developerEnabled(config) ? next() : missing(res));
  router.use(express.json({ limit: '32kb' }), cookieParser(), limit(60_000, 150, 'Try again later.'));
  mountDeveloperAuth(router, config);
  router.use('/admin-application', mountAdminApplication(express.Router(), true));
  mountLoginAccounts(router);
  router.get('/media/creative', async (_req, res) => res.json(await creativeMetrics()));

  const monitor=monitorBridge(config);
  router.get('/server/monitor',async(_req,res)=>{
    const stored=monitor?await monitor('/state').catch(()=>null):null;
    if(stored)return res.json(stored.data);
    const items=await DeveloperEvent.find({source:'server',category:{$in:['manual-check-ok','manual-check-failed']}}).sort({updatedAt:-1}).limit(30).maxTimeMS(1000).lean().catch(()=>[]);
    const totals=await DeveloperEvent.aggregate([{$match:{source:'server',category:{$in:['manual-check-ok','manual-check-failed']}}},{$group:{_id:null,count:{$sum:'$count'}}}]).option({maxTimeMS:1000}).catch(()=>[]);
    res.json({connected:false,enabled:null,manual:totals[0]?.count??null,lastAt:items[0]?.updatedAt,
      history:items.map(item=>({kind:'manual',ok:item.category==='manual-check-ok',at:item.updatedAt,status:item.category==='manual-check-ok'?'Ready':'Unavailable',count:item.count}))});
  });
  const monitorAction=(path,schema)=>async(req,res)=>{
    if(!monitor)return res.status(503).json({message:'Independent Cloudflare monitoring storage is not configured.'});
    const input=schema.safeParse(req.body);
    if(!input.success)return bad(res);
    try {const result=await monitor(path,input.data);res.status(result.status).json(result.data);}
    catch {res.status(503).json({message:'Independent Cloudflare monitoring storage is unavailable.'});}
  };
  const usageValue=z.object({used:z.number().min(0),limit:z.number().positive().max(1_000_000)}).strict();
  router.post('/server/monitor',limit(60_000,8,'Try again shortly.'),monitorAction('/state',z.object({enabled:z.boolean()}).strict()));
  router.post('/server/usage',limit(60_000,8,'Try again shortly.'),monitorAction('/usage',z.object({
    observedAt:z.iso.datetime(),instanceHours:usageValue,bandwidthGB:usageValue,pipelineMinutes:usageValue,
  }).strict()));

  let registry;
  router.get('/services', async (_req,res) => {
    const now=Date.now();
    if(!registry||registry.expires<=now) registry={expires:now+20_000,value:serviceRegistry(config)};
    res.json(await registry.value);
  });
  router.post('/server/check',limit(60_000,4,'Try a manual health check later.'),async(_req,res)=>{
    const started=performance.now();
    const ready=await databaseReady();
    await writeEvent('server',ready?'manual-check-ok':'manual-check-failed',ready?'info':'warning').catch(()=>{});
    if(monitor)await monitor('/manual',{ok:ready}).catch(()=>{});
    res.json({status:ready?'Healthy':'Database unavailable',latencyMs:Math.round(performance.now()-started),checkedAt:new Date()});
  });
  router.get('/configuration/manifest',async(_req,res)=>attachment(res,'sgs-configuration.json','application/json',JSON.stringify(await configurationManifest(),null,2)));
  router.get('/environment/example', (_req, res) => attachment(res, 'sgs.env.example', 'text/plain', envExample(config)));
  router.get('/logs', async (req, res) => {
    const page = z.coerce.number().int().min(1).max(100).safeParse(req.query.page ?? 1);
    const query = z.string().max(50).safeParse(req.query.q ?? '');
    const severity = z.enum(['info', 'warning', 'error', '']).safeParse(req.query.severity ?? '');
    const days = z.coerce.number().int().min(1).max(90).safeParse(req.query.days ?? 7);
    if (!page.success || !query.success || !severity.success || !days.success) return bad(res);
    const filter = { updatedAt: { $gte: new Date(Date.now() - days.data * 86_400_000) }, ...(severity.data && { severity: severity.data }) };
    if (query.data.trim()) filter.$or = ['source', 'category', 'requestId'].map(field => ({ [field]: new RegExp(escapeRegex(query.data.trim()), 'i') }));
    const exporting = req.query.format === 'csv' || req.query.format === 'json';
    const ceiling = exporting ? 500 : 25;
    const hits = await DeveloperEvent.find(filter).sort({ updatedAt: -1 }).skip(exporting ? 0 : (page.data - 1) * 25).limit(ceiling + 1).maxTimeMS(2000).lean();
    const items = logRows(hits.slice(0, ceiling));
    if (req.query.format === 'json') return attachment(res, 'sgs-logs.json', 'application/json', JSON.stringify(items));
    if (req.query.format === 'csv') return attachment(res, 'sgs-logs.csv', 'text/csv', ['time,source,event,severity,count,request_id,resolved',
      ...items.map(item => [item.updatedAt.toISOString(), item.source, item.category, item.severity, item.count, item.requestId, item.resolved].map(csv).join(','))].join('\r\n'));
    res.json({ items, page: page.data, more: hits.length > ceiling });
  });
  router.post('/logs/resolve', async (req, res) => {
    const id = req.body?.id;
    if (typeof id !== 'string' || !/^\d+\|[a-z-]+\|[a-z\d-]+\|(?:info|warning|error)$/.test(id)) return bad(res);
    const result = await DeveloperEvent.updateOne({ _id: id }, { $set: { resolved: true } }, { timestamps: false });
    if (!result.matchedCount) return missing(res);
    res.sendStatus(204);
  });
  router.get('/notes', async (_req, res) => res.json(await DeveloperNote.find().select('title content updatedAt').sort({ updatedAt: -1 }).limit(100).lean()));
  const saveNote = async (req, res) => {
    const data = note.safeParse(req.body);
    const id = req.params.id;
    if (!data.success || (id && !idPattern.test(id))) return bad(res);
    if (Object.values(data.data).some(containsSensitive)) return res.status(422).json({ message: 'Remove credentials from this note.' });
    if (!id && await DeveloperNote.countDocuments() >= 100) return res.status(409).json({ message: 'The note limit has been reached.' });
    const saved = id ? await DeveloperNote.findByIdAndUpdate(id, data.data, { returnDocument: 'after' }).select('title content updatedAt').lean() : await DeveloperNote.create(data.data);
    if (!saved) return missing(res);
    recordEvent('security', 'developer-note-saved', 'info');
    res.json({ _id: saved._id, title: saved.title, content: saved.content, updatedAt: saved.updatedAt });
  };
  router.post('/notes', saveNote);
  router.put('/notes/:id', saveNote);
  router.get('/notes/:id/export', async (req, res) => {
    if (!idPattern.test(req.params.id)) return missing(res);
    const item = await DeveloperNote.findById(req.params.id).select('title content').lean();
    if (!item) return missing(res);
    attachment(res, 'sgs-note.md', 'text/markdown', `# ${item.title}\n\n${item.content}\n`);
  });

  const cached = new Map();
  const day=86_400_000;
  const dateInput=z.iso.date();
  const istDate=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit'});
  function timeWindow(query) {
    const today=istDate.format(new Date());
    const start=Date.parse(today+'T00:00:00+05:30');
    if(query.range==='today')return {from:start,to:start+day};
    if(query.range==='yesterday')return {from:start-day,to:start};
    if(query.range==='month')return {from:Date.parse(today.slice(0,7)+'-01T00:00:00+05:30'),to:start+day};
    if(!query.from&&!query.to&&!query.range)return null;
    if(query.range||!dateInput.safeParse(query.from).success||!dateInput.safeParse(query.to).success)return false;
    const from=Date.parse(query.from+'T00:00:00+05:30'),to=Date.parse(query.to+'T00:00:00+05:30')+day;
    return to>from&&to-from<=90*day?{from,to}:false;
  }
  router.get('/report/:section', async (req, res) => {
    const { section } = req.params;
    const range = z.enum(['1', '7', '30']).safeParse(req.query.days ?? '7');
    const format = z.enum(['json', 'csv']).optional().safeParse(req.query.format);
    const window=timeWindow(req.query);
    if (!range.success || !format.success || window===false) return bad(res);
    const cacheKey = [section,range.data,window?.from,window?.to].join('/');
    let entry = cached.get(cacheKey);
    if (!entry || entry.expires < Date.now()) {
      const value = reportFor(section, { days: Number(range.data), window, config, app: req.app });
      if (!value) return missing(res);
      entry = { expires: Date.now() + 12_000, value: Promise.resolve(value) };
      if(cached.size>=100)cached.delete(cached.keys().next().value);
      cached.set(cacheKey, entry);
    }
    let data;
    try { data = await entry.value; } catch (error) { cached.delete(cacheKey); throw error; }
    if (format.data === 'json') return attachment(res, `sgs-${section}.json`, 'application/json', JSON.stringify(data));
    if (format.data === 'csv') {
      const parts = data.tables.map(group => [[group.title], group.columns, ...group.rows.slice(0, 500)].map(row => row.map(csv).join(',')).join('\r\n'));
      return attachment(res, `sgs-${section}.csv`, 'text/csv', parts.join('\r\n\r\n'));
    }
    res.json(data);
  });
  router.use((_req, res) => missing(res));
  return router;
}
