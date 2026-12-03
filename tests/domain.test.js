import {indianMobile,maskedMobile} from '../Shared/shopping.mjs';
import {priceLine} from '../Shared/pricing.mjs';
import {feedbackOf,isQuiet} from '../Shared/feedback.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getConfig } from '../src/config.js';
import { internationalMobile,whatsappChatLink } from '../Shared/whatsapp.mjs';
import { dateKey,escapeRegex,lineCost,lineTotals,localDayStart,prorate,share,summary,windowOf } from '../src/domain.js';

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
