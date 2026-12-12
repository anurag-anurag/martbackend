import {indianMobile,maskedMobile} from '../Shared/shopping.mjs';
import {priceLine, packMetrics, offerHint} from '../Shared/pricing.mjs';
import {feedbackOf,isQuiet} from '../Shared/feedback.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getConfig } from '../src/config.js';
import { internationalMobile,whatsappChatLink } from '../Shared/whatsapp.mjs';
import { dateKey,escapeRegex,invoiceCode,lineCost,lineTotals,localDayStart,prorate,share,summary,windowOf } from '../src/domain.js';
import { formatSku, parseSgsSequence } from '../src/services/sku.js';
import { splitSpeechChunks } from '../src/services/speech.js';
import { answerConversation } from '../src/services/sia-provider.js';
import { ProductAiUsage } from '../src/services/product-ai-storage.js';

test('line amounts round to integer paise and GST follows discounts',() => {
  assert.deepEqual(lineTotals(19999,1500,1250,500),{gross:29999,discount:3750,net:26249,tax:1312,total:27561});
  assert.equal(lineCost(8750,125),1094);
  assert.equal(prorate(35,10000,10000),35);
  assert.throws(() => prorate(100,1,0),/Invalid monetary calculation/);
});
test('partial refund shares reconstruct each historical amount to the paise',() => {
  assert.deepEqual([share(100,0,1000,3000),share(100,1000,1000,3000),share(100,2000,1000,3000)],[33,34,33]);
});
test('gross and operating profit subtract historical COGS and expenses',() => {
  const value = summary({gross:16000,discount:1000,returns:2500,net:12500,tax:625,cost:7000,expenses:1500});
  assert.equal(value.grossProfit,5500);
  assert.equal(value.netProfit,4000);
  assert.equal(value.net,value.gross-value.discount-value.returns);
});
test('store dates include the India midnight boundary and validate date ranges',() => {
  const zone = 'Asia/Kolkata';
  const start = localDayStart('2026-10-12',zone);
  assert.equal(start.toISOString(),'2026-10-11T18:30:00.000Z');
  assert.equal(dateKey(start,zone),'2026-10-12');
  assert.equal(windowOf({from:'2026-10-12',to:'2026-10-12'},zone).end.toISOString(),'2026-10-12T18:30:00.000Z');
  assert.throws(() => windowOf({from:'2026-02-31',to:'2026-03-01'},zone),/Invalid date/);
});
test('literal catalogue search escapes special characters',() => {
  assert.ok(new RegExp(escapeRegex('drink (1.0 L) [A+B]')).test('drink (1.0 L) [A+B]'));
});

test('retail prices keep checkout, MRP and dated offers consistent',()=>{
  const product={pricingMode:'selling',mrp:49900,price:39900,offerStart:'2026-10-01',offerEnd:'2026-10-10'};
  const active=priceLine(product,'',2000,500,0,'2026-10-10');
  assert.equal(active.percent,20);
  assert.equal(active.original,99800);
  assert.equal(active.savings,20000);
  assert.equal(active.total,83790);
  assert.equal(priceLine(product,'',1000,0,0,'2026-10-11').sellingPrice,49900);
  assert.equal(priceLine({price:39900,mrp:39900}).savings,0);
  assert.equal(priceLine({price:39900,mrp:-1}).percent,0);
  const legacy=priceLine({price:2500,mrp:2800,discount:1000},'',2000);
  assert.equal(legacy.gross,5000);
  assert.equal(legacy.discount,500);
  assert.equal(legacy.net,4500);
});
test('quiet hours wrap midnight and individual preferences keep Owner defaults',()=>{
  const prefs=feedbackOf({sound:true,quietStart:'22:00',quietEnd:'07:00',profiles:{warning:false}},{volume:15});
  assert.equal(prefs.sound,true);
  assert.equal(prefs.volume,15);
  assert.equal(prefs.profiles.warning,false);
  assert.ok(isQuiet(prefs,new Date(2026,11,3,23,5)));
  assert.ok(isQuiet(prefs,new Date(2026,11,4,6,59)));
  assert.equal(isQuiet(prefs,new Date(2026,11,4,7)),false);
});

test('guest contacts normalize Indian mobile numbers and keep an absent number optional',()=>{
  assert.equal(indianMobile('+91 98765-43210'),'9876543210');
  assert.equal(indianMobile('09876543210'),'9876543210');
  assert.equal(indianMobile('1122334455'),null);
  assert.equal(indianMobile(''), '');
  assert.equal(maskedMobile('9876543210'),'+91 ••••••3210');
});

test('production requires secure origins and durable media on Render',()=>{
  const env={NODE_ENV:'production',MONGODB_URI:'mongodb://127.0.0.1:27017/test?replicaSet=rs0',JWT_SECRET:'s'.repeat(40),APP_ORIGINS:'https://store.example.invalid',COOKIE_SECURE:'true'};
  assert.throws(()=>getConfig({...env,APP_ORIGINS:'http://store.example.invalid'}),/HTTPS/);
  assert.throws(()=>getConfig({...env,APP_ORIGINS:'https://store.example.invalid/path'}),/without credentials or paths/);
  assert.throws(()=>getConfig({...env,COOKIE_SECURE:'false'}),/COOKIE_SECURE/);
  assert.throws(()=>getConfig({...env,RENDER:'true'}),/durable|persistent/);
  const hosted={...env,RENDER:'true',MEDIA_STORAGE:'gridfs'};
  const atlas='mongodb+srv://shop:synthetic%40pass@cluster.example.mongodb.net/smartmart360_staging';
  assert.equal(getConfig({...hosted,MONGODB_URI:atlas}).MEDIA_STORAGE,'gridfs');
  for (const uri of [env.MONGODB_URI, atlas.replace('cluster.example.mongodb.net','04'),
    atlas.replace('/smartmart360_staging','/'), atlas.replace('%40','@'), atlas+'?tls=false']) {
    assert.throws(()=>getConfig({...hosted,MONGODB_URI:uri}),error=>{
      assert.match(error.message,/Render MONGODB_URI/);
      assert.doesNotMatch(error.message,/synthetic/);
      return true;
    });
  }
});

test('WhatsApp conversation links validate the recipient and preserve encoded invoice text',()=>{
  assert.equal(internationalMobile('09876543210'),'+919876543210');
  assert.equal(internationalMobile('+44 7700 900123'),'+447700900123');
  assert.equal(whatsappChatLink('1122334455','Invoice'),'');
  assert.equal(whatsappChatLink('9876543210?to=other','Invoice'),'');
  const draft='Hello Customer\nInvoice: A&B #12 · ₹150';
  const target=new URL(whatsappChatLink('+91 98765-43210',draft));
  assert.equal(target.origin,'https://wa.me');
  assert.equal(target.pathname,'/919876543210');
  assert.equal(target.searchParams.get('text'),draft);
});

test('SKU formatter uses minimum three-digit padding and expands naturally past 999',()=>{
  assert.equal(formatSku(1),'SGS-001');
  assert.equal(formatSku(2),'SGS-002');
  assert.equal(formatSku(10),'SGS-010');
  assert.equal(formatSku(100),'SGS-100');
  assert.equal(formatSku(999),'SGS-999');
  assert.equal(formatSku(1000),'SGS-1000');
  assert.equal(formatSku(12345),'SGS-12345');
  assert.throws(()=>formatSku(0),/positive integer/);
  assert.throws(()=>formatSku(-5),/positive integer/);
  assert.equal(parseSgsSequence('SGS-001'),1);
  assert.equal(parseSgsSequence('sgs-1000'),1000);
  assert.equal(parseSgsSequence('DEMO-001'),0);
  assert.equal(parseSgsSequence('SGS-001-A'),0);
});

test('multi-unit pack metrics, automatic pack conversion, and exact DP quantity offer pricing',()=>{
  const shampoo={
    unit:'piece',
    pricingMode:'selling',
    price:200,
    purchasePrice:120,
    multiUnitEnabled:true,
    autoPackPricing:true,
    sellingUnits:[
      {key:'mala',name:'Mala',conversion:16000,price:2500,purchasePrice:1600,autoConvert:true,active:true},
    ],
  };
  const metrics=packMetrics(200,120,shampoo.sellingUnits[0]);
  assert.equal(metrics.normalValue,3200);
  assert.equal(metrics.packPrice,2500);
  assert.equal(metrics.savings,700);
  assert.equal(metrics.effectiveUnitPrice,156.25);
  assert.equal(metrics.discountPercent,21.88);
  assert.equal(metrics.grossProfit,900);

  const malaQuote=priceLine(shampoo,'',1000,0,0,'2026-12-06',{sellUnit:'mala',unitQuantity:1000});
  assert.equal(malaQuote.net,2500);
  assert.equal(malaQuote.original,3200);
  assert.equal(malaQuote.savings,700);
  assert.equal(malaQuote.baseQuantity,16000);

  for(const [pieces,expected] of [[1,200],[5,1000],[16,2500],[17,2700],[32,5000],[33,5200]]){
    assert.equal(priceLine(shampoo,'',pieces*1000,0,0,'2026-12-06').net,expected);
  }
  const withoutAuto={...shampoo,autoPackPricing:false};
  assert.equal(priceLine(withoutAuto,'',16000,0,0,'2026-12-06').net,3200);

  const bundleProduct={
    unit:'piece',
    pricingMode:'selling',
    price:1000,
    quantityOffersEnabled:true,
    quantityRules:[
      {key:'buy2',unitKey:'',minQuantity:2000,offerType:'bundle-total',value:1600,repeatable:true,active:true},
    ],
  };
  for(const [q,expected] of [[1,1000],[2,1600],[3,2600],[4,3200],[5,4200],[6,4800]]){
    assert.equal(priceLine(bundleProduct,'',q*1000,0,0,'2026-12-06').net,expected);
  }

  const nonGreedyProduct={
    unit:'piece',
    pricingMode:'selling',
    price:1000,
    quantityOffersEnabled:true,
    quantityRules:[
      {key:'r3',unitKey:'',minQuantity:3000,offerType:'bundle-total',value:2400,repeatable:true,active:true},
      {key:'r4',unitKey:'',minQuantity:4000,offerType:'bundle-total',value:3000,repeatable:true,active:true},
      {key:'off',unitKey:'',minQuantity:2000,offerType:'bundle-total',value:500,repeatable:true,active:false},
      {key:'expired',unitKey:'',minQuantity:2000,offerType:'bundle-total',value:500,repeatable:true,startDate:'2020-01-01',endDate:'2020-01-10',active:true},
    ],
  };
  assert.equal(priceLine(nonGreedyProduct,'',6000,0,0,'2026-12-06').net,4800);
  const hint=offerHint(bundleProduct,'',1000,5000,'2026-12-06');
  assert.equal(hint.targetQty,2);
  assert.equal(hint.savings,400);
  assert.equal(offerHint(bundleProduct,'',1000,1000,'2026-12-06'),null);
});

test('speech chunking splits bilingual Hindi and English text cleanly within TTS bounds',() => {
  const sample = 'Cetaphil oily skin cleanser 125ml। श्रेणी: चेहरे की देखभाल। बिक्री मूल्य: ₹600। '.repeat(6);
  const chunks = splitSpeechChunks(sample, 175);
  assert.ok(chunks.length >= 2);
  assert.ok(chunks.every((chunk) => chunk.length > 0 && chunk.length <= 175));
});

test('SIA falls back after a rejected provider key and keeps the question language and safe history', async t => {
  const config = {
    AI_PROVIDER: 'openai', AI_API_KEY: 'rejected-key', AI_FREE_ONLY: 'false',
    PRODUCT_GEMINI_UNBILLED: 'true', PRODUCT_GEMINI_API_KEY: 'unbilled-key',
    PRODUCT_GEMINI_MODEL: 'gemini-3.1-flash-lite', PRODUCT_GEMINI_RPM: 3, PRODUCT_GEMINI_RPD: 20,
  };
  t.mock.method(ProductAiUsage, 'updateOne', async () => ({}));
  const quota = t.mock.method(ProductAiUsage, 'findOneAndUpdate', () => ({ lean: async () => ({}) }));
  const providers = t.mock.method(globalThis, 'fetch', async url => new URL(url).hostname === 'api.openai.com'
    ? new Response(null, { status: 401 })
    : Response.json({ candidates: [{ content: { parts: [{ thought: true, text: 'Internal reasoning' }, { text: 'LANG: es\nPor la luz del Sol.' }] } }] }));

  const answer = await answerConversation(config, {
    message: '¿Y por qué brillan?', language: 'en', autoLanguage: true,
    history: [{ role: 'user', text: 'Hablemos de los planetas.' }, { role: 'user', text: 'Test email: shopper@example.com' }],
  });

  const calls = providers.mock.calls.map(call => call.arguments);
  assert.equal(calls.length, 2);
  assert.equal(calls[0][1].headers.Authorization, 'Bearer rejected-key');
  assert.match(calls[1][0], /^https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-3\.1-flash-lite:generateContent$/);
  assert.equal(calls[1][1].headers['x-goog-api-key'], 'unbilled-key');
  assert.doesNotMatch(calls[1][1].body, /shopper@example\.com|rejected-key/);
  assert.match(calls[1][1].body, /Hablemos de los planetas/);
  assert.equal(quota.mock.callCount(), 2);
  assert.deepEqual(answer?.parts, [{ locale: 'es', text: 'Por la luz del Sol.' }]);
});

test('invoice code stays concise at 12 characters with prefix and month tag', () => {
  const code = invoiceCode('SM', '2026-12-07');
  assert.equal(code.length, 12);
  assert.match(code, /^SM-2612[0-9A-Z]{5}$/);
});
