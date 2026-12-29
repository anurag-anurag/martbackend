import {indianMobile,maskedMobile} from '../Shared/shopping.mjs';
import {applyBatchMrpToProduct, priceLine, productForRemainingCart, packMetrics, offerHint, VARIANT_TYPES, variantTypeSlug, variantTypeLabel, variantSkuPrefix, activeProductVariants, defaultSelectableVariantKey, effectiveStockVariant, hasIndividualVariantStock, hasMultiAttributes, isPhotoVariantProduct, productActiveSellingUnits, requiresVariantSelection, normalizeVariantSnapshot, formatVariantDetails} from '../Shared/pricing.mjs';
import { PassThrough } from 'node:stream';
import { writeInvoiceTo, renderShoppingSummary } from '../src/services/invoices.js';
import {feedbackOf,isQuiet} from '../Shared/feedback.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getConfig } from '../src/config.js';
import { internationalMobile,whatsappChatLink } from '../Shared/whatsapp.mjs';
import { dateKey,escapeRegex,invoiceCode,lineCost,lineTotals,localDayStart,prorate,share,summary,windowOf } from '../src/domain.js';
import { formatSku, parseSgsSequence, assignVariantSkus } from '../src/services/sku.js';
import { product as productSchema, stock as stockMovementSchema, bulkVariantStock as bulkVariantSchema } from '../src/validators/retail.js';
import { BILL_EDIT_WINDOW_MS, isBillEditable } from '../src/services/bill-edit.js';
import { customerBill } from '../src/services/customer-bills.js';
import { splitSpeechChunks } from '../src/services/speech.js';
import { answerConversation } from '../src/services/sia-provider.js';
import { ProductAiUsage } from '../src/services/product-ai-storage.js';
import sharp from 'sharp';
import { processProductPhotograph } from '../src/services/image-processor.js';
import { imageExtension } from '../src/services/uploads.js';
import { isNativeAppRequest } from '../src/services/authentication.js';
import { csvAndJsonPolicy } from '../src/middlewares/http.js';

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

test('smart image processor trims uniform whitespace, corrects EXIF orientation, preserves complex backgrounds, and generates responsive square variants', async () => {
  const tallBottle = await sharp({ create: { width: 800, height: 1200, channels: 3, background: '#ffffff' } })
    .composite([{ input: await sharp({ create: { width: 240, height: 700, channels: 3, background: '#1e6b52' } }).png().toBuffer(), left: 280, top: 250 }])
    .png().toBuffer();
  const wideBox = await sharp({ create: { width: 1200, height: 700, channels: 3, background: '#f9f9f9' } })
    .composite([{ input: await sharp({ create: { width: 720, height: 220, channels: 3, background: '#c96f53' } }).png().toBuffer(), left: 240, top: 240 }])
    .jpeg().toBuffer();
  const complexShelf = await sharp({ create: { width: 900, height: 1100, channels: 3, background: '#6c5a4e' } })
    .composite([
      { input: await sharp({ create: { width: 450, height: 550, channels: 3, background: '#b3957b' } }).png().toBuffer(), left: 0, top: 0 },
      { input: await sharp({ create: { width: 380, height: 640, channels: 3, background: '#21589c' } }).png().toBuffer(), left: 260, top: 230 },
    ]).jpeg().toBuffer();
  const rotated = await sharp({ create: { width: 900, height: 520, channels: 3, background: '#2d7a4f' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
  const transparentPng = await sharp({ create: { width: 700, height: 700, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: await sharp({ create: { width: 340, height: 340, channels: 4, background: { r: 220, g: 50, b: 90, alpha: 1 } } }).png().toBuffer(), left: 180, top: 180 }])
    .png().toBuffer();
  const tiny = await sharp({ create: { width: 180, height: 140, channels: 3, background: '#886655' } }).png().toBuffer();

  const [bottleRes, wideRes, shelfRes, rotRes, alphaRes, tinyRes, manualRes] = await Promise.all([
    processProductPhotograph(tallBottle),
    processProductPhotograph(wideBox),
    processProductPhotograph(complexShelf),
    processProductPhotograph(rotated),
    processProductPhotograph(transparentPng),
    processProductPhotograph(tiny),
    processProductPhotograph(tallBottle, { mode: 'manual', zoom: 1.4, rotate: 90, offsetX: 0.06, offsetY: -0.04 }),
  ]);

  assert.equal(bottleRes.trimmed, true);
  assert.ok(bottleRes.occupancy >= 85 && bottleRes.occupancy <= 96);
  assert.equal(wideRes.trimmed, true);
  assert.ok(wideRes.occupancy >= 85 && wideRes.occupancy <= 96);
  assert.ok(shelfRes.preparedWidth >= 900 && shelfRes.preparedHeight >= 900);
  assert.equal(rotRes.sourceWidth, 520);
  assert.equal(rotRes.sourceHeight, 900);
  assert.equal(alphaRes.transparent, true);
  assert.equal(tinyRes.quality.lowResolution, true);
  assert.equal(manualRes.adjust.rotate, 90);
  assert.equal(manualRes.adjustKey, 'manual:90:1.4:0.06:-0.04');

  for (const [key, size] of [['320', 320], ['480', 480], ['800', 800], ['1000', 1000]]) {
    const meta = await sharp(bottleRes.variants[key].buffer).metadata();
    assert.equal(meta.width, size);
    assert.equal(meta.height, size);
    assert.equal(meta.format, 'webp');
  }

  const fakeHeic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic0000')]);
  assert.equal(imageExtension(fakeHeic), 'heic');
});

test('SIA maps Hinglish concern queries to matching category topics and aligns returned cards strictly to recommended items', async () => {
  const [{ parseRequest }, { alignCardsWithReply, relatedCategories }] = await Promise.all([
    import('../src/services/sia-language.js'),
    import('../src/services/sia-assistant.js'),
  ]);
  const parsed = parseRequest('mere chacha ji k baal jhad rhe hai unke liye kuch btao');
  assert.equal(parsed.term, 'hair');
  assert.doesNotMatch(parsed.clean, /\b(?:chacha|ji|rhe|kuch|btao)\b/);

  const cats = [
    { _id: 'cat-toys', name: 'Toys' },
    { _id: 'cat-skin', name: 'Skin care' },
    { _id: 'cat-hair', name: 'Hair care' },
  ];
  const matched = relatedCategories(cats, parsed.plain);
  assert.equal(matched[0]?._id, 'cat-hair');

  const aligned = alignCardsWithReply(
    [
      { id: '1', name: 'Neem' },
      { id: '2', name: "Exceed's Kids Helicopter" },
      { id: '3', name: 'Pilgrim Keratin&Amazonian Patua Smoothening Shampoo' },
    ],
    [{ locale: 'roman', text: 'Chacha ji ke liye Pilgrim Keratin&Amazonian Patua Smoothening Shampoo achha rahega.' }],
  );
  assert.deepEqual(aligned.map(item => item.name), ['Pilgrim Keratin&Amazonian Patua Smoothening Shampoo']);
});

test('universal variant helpers handle toy designs, independent stock, shared shades, and pricing', () => {
  assert.ok(VARIANT_TYPES.includes('design'));
  assert.equal(variantSkuPrefix('design'), 'D');
  assert.equal(variantSkuPrefix('model'), 'M');

  const toyProduct = {
    sku: 'SGS-001',
    price: 29900,
    mrp: 39900,
    variantsEnabled: true,
    variantType: 'design',
    variantSelectionRequired: true,
    available: 14,
    variants: [
      { key: 'yellow-duck', name: 'Yellow Duck', sku: 'SGS-001-D01', variantType: 'design', price: 29900, mrp: 39900, available: 5, active: true, images: ['/duck.webp'] },
      { key: 'pink-animal', name: 'Pink Animal', sku: 'SGS-001-D02', variantType: 'design', price: 31900, mrp: 39900, available: 3, active: true, images: ['/pink.webp'] },
      { key: 'cute-owl', name: 'Cute Owl', sku: 'SGS-001-D03', variantType: 'design', price: 34900, mrp: 44900, available: 4, active: true, images: ['/owl.webp'] },
      { key: 'red-animal', name: 'Red Animal', sku: 'SGS-001-D04', variantType: 'design', price: 29900, mrp: 39900, available: 2, active: true, images: ['/red.webp'] },
      { key: 'green-dinosaur', name: 'Green Dinosaur', sku: 'SGS-001-D05', variantType: 'design', price: 29900, mrp: 39900, available: 0, active: true, images: ['/dino.webp'] },
      { key: 'old-bear', name: 'Old Bear', sku: 'SGS-001-D06', variantType: 'design', price: 29900, mrp: 39900, available: 0, active: false, archived: true },
    ],
  };

  assert.equal(variantTypeSlug(toyProduct), 'design');
  assert.equal(variantTypeLabel(toyProduct), 'Design');
  assert.equal(requiresVariantSelection(toyProduct), true);
  assert.equal(activeProductVariants(toyProduct).length, 5);
  assert.equal(effectiveStockVariant(toyProduct, 'green-dinosaur'), 'green-dinosaur');
  assert.equal(priceLine(toyProduct, 'cute-owl').unitPrice, 34900);
  assert.equal(priceLine(toyProduct, 'cute-owl').originalUnit, 44900);

  const sharedShadeProduct = {
    sku: 'SGS-002',
    price: 25000,
    mrp: 30000,
    stock: { base: 10 },
    variants: [
      { key: 'rose-pink', name: 'Rose Pink', color: '#e91e63', available: 0 },
      { key: 'nude-beige', name: 'Nude Beige', color: '#d7a98c', available: 0 },
    ],
  };
  assert.equal(requiresVariantSelection(sharedShadeProduct), false);
  assert.equal(effectiveStockVariant(sharedShadeProduct, 'rose-pink'), '');
  assert.equal(isPhotoVariantProduct(toyProduct), true);
  assert.equal(isPhotoVariantProduct(sharedShadeProduct), false);

  // Mixed legacy shade + size variants without explicit photo mode must stay non-photo mode
  const mixedLegacy = {
    price: 4000,
    mrp: 5000,
    stock: {},
    variants: [
      { key: 'coral', name: 'Coral Peach', color: '#f38c6b', images: ['/lamp.webp'], active: true },
      { key: 'nude', name: 'Nude Beige', color: '#e6c2a8', active: true },
      { key: '100g', name: '100 g', active: true },
    ],
  };
  assert.equal(isPhotoVariantProduct(mixedLegacy), false);

  // Same price for all designs inherits main product selling price & MRP cleanly
  const samePriceToys = {
    price: 19900,
    mrp: 59900,
    variantsEnabled: true,
    variantType: 'design',
    sameVariantPrice: true,
    variants: [
      { key: 'yellow-duck', name: 'Yellow Duck', active: true, images: ['/duck.webp'] },
      { key: 'cute-owl', name: 'Cute Owl', active: true, images: ['/owl.webp'] },
    ],
  };
  assert.equal(isPhotoVariantProduct(samePriceToys), true);
  assert.equal(priceLine(samePriceToys, 'cute-owl').unitPrice, 19900);
  assert.equal(priceLine(samePriceToys, 'cute-owl').originalUnit, 59900);
});

test('assignVariantSkus preserves immutable variant SKUs across renames and reorders without reusing retired codes', () => {
  const initial = assignVariantSkus('SGS-001', 'design', null, [
    { key: 'yellow-duck', name: 'Yellow Duck', active: true },
    { key: 'cute-owl', name: 'Cute Owl', active: true },
  ]);
  assert.equal(initial.variants[0].sku, 'SGS-001-D01');
  assert.equal(initial.variants[1].sku, 'SGS-001-D02');
  assert.equal(initial.variantSeq, 2);

  const existingRow = { sku: 'SGS-001', variantSeq: initial.variantSeq, variants: initial.variants };
  const updated = assignVariantSkus('SGS-001', 'design', existingRow, [
    { key: 'cute-owl', name: 'Golden Cute Owl', active: true },
    { key: 'yellow-duck', name: 'Yellow Duck', archived: true, active: false },
    { key: 'green-dinosaur', name: 'Green Dinosaur', active: true },
  ]);
  assert.equal(updated.variants[0].sku, 'SGS-001-D02');
  assert.equal(updated.variants[1].sku, 'SGS-001-D01');
  assert.equal(updated.variants[2].sku, 'SGS-001-D03');
  assert.equal(updated.variantSeq, 3);
});

test('product validator enforces unique variant SKUs and barcodes plus MRP >= selling price', () => {
  const basePayload = {
    name: 'Soft Toys Collection',
    category: '507f1f77bcf86cd799439011',
    price: 29900,
    mrp: 39900,
    unit: 'piece',
    variantsEnabled: true,
    variantType: 'design',
    variantSelectionRequired: true,
    variants: [
      { key: 'yellow-duck', name: 'Yellow Duck', sku: 'SGS-001-D01', barcode: '8901234560011', price: 29900, mrp: 39900 },
      { key: 'cute-owl', name: 'Cute Owl', sku: 'SGS-001-D02', barcode: '8901234560028', price: 34900, mrp: 44900 },
    ],
  };
  assert.equal(productSchema.safeParse(basePayload).success, true);

  const dupSku = {
    ...basePayload,
    variants: [
      basePayload.variants[0],
      { ...basePayload.variants[1], sku: 'SGS-001-D01' },
    ],
  };
  assert.equal(productSchema.safeParse(dupSku).success, false);

  const badMrp = {
    ...basePayload,
    variants: [
      { key: 'yellow-duck', name: 'Yellow Duck', sku: 'SGS-001-D01', price: 39900, mrp: 29900 },
    ],
  };
  assert.equal(productSchema.safeParse(badMrp).success, false);
});

test('automatic pack prices and savings use only the packs assigned to the selected size', () => {
  const soap = {
    name: 'Soap',
    category: '507f1f77bcf86cd799439011',
    unit: 'piece', price: 900, pricingMode: 'selling',
    multiUnitEnabled: true, autoPackPricing: true, variantSpecificUnits: true,
    baseAllowedUnitKeys: ['small-pack'],
    variantsEnabled: true, variantType: 'size',
    variants: [
      { key: 'medium', name: '85 g', price: 1800, allowedUnitKeys: ['medium-pack'] },
      { key: 'large', name: '100 g', price: 2500, allowedUnitKeys: [] },
    ],
    sellingUnits: [
      { key: 'small-pack', name: 'Pack of 12', conversion: 12000, price: 10500 },
      { key: 'medium-pack', name: 'Pack of 12', conversion: 12000, price: 12000 },
    ],
  };
  assert.equal(productSchema.safeParse(soap).success, true);
  assert.equal(productSchema.safeParse({ ...soap, baseAllowedUnitKeys: ['missing'] }).success, false);
  assert.deepEqual(productActiveSellingUnits(soap).map(unit => unit.key), ['small-pack']);
  assert.equal(priceLine(soap, '', 12000).total, 10500);
  assert.equal(priceLine(soap, 'medium', 12000).total, 12000);
  assert.equal(priceLine(soap, 'large', 12000).total, 30000);
  assert.equal(offerHint(soap, '', 1000, 12000).savings, 300);
  assert.equal(offerHint(soap, '', 1000, 12000, undefined, {}, 'medium').savings, 9600);
  assert.equal(offerHint(soap, '', 1000, 12000, undefined, {}, 'large'), null);
  assert.equal(productActiveSellingUnits({ ...soap, variantSpecificUnits: false }, 'large').length, 2);
});

test('group offers follow size groups and variant offers apply only to the selected variant', () => {
  const soap = {
    name: 'Soap', category:'507f1f77bcf86cd799439011', unit:'piece', price:900, pricingMode:'selling',
    variantsEnabled:true, variantType:'size', quantityOffersEnabled:true,
    variants:[
      {key:'jasmine',name:'Jasmine',sizeGroup:'Small',price:900},
      {key:'rose',name:'Rose',sizeGroup:'Small',price:1100},
      {key:'medium',name:'Medium',sizeGroup:'Medium',price:1800},
    ],
    quantityRules:[
      {key:'small-dozen',sizeGroup:'small',offerType:'bundle-total',minQuantity:12000,value:10500},
      {key:'rose-dozen',variantKey:'rose',offerType:'bundle-total',minQuantity:12000,value:10200},
    ],
  };
  assert.equal(productSchema.safeParse(soap).success,true);
  assert.equal(requiresVariantSelection(soap),true);
  assert.equal(priceLine(soap,'jasmine',12000).total,10500);
  assert.equal(priceLine(soap,'rose',12000).total,10200);
  assert.equal(priceLine(soap,'medium',12000).total,21600);
  assert.equal(offerHint(soap,'',1000,12000,undefined,{},'medium'),null);
  assert.equal(productSchema.safeParse({...soap,quantityRules:[{...soap.quantityRules[0],variantKey:'rose'}]}).success,false);
});

test('multi-attribute combinations and variant-specific selling units validate and price accurately', () => {
  const comboProduct = {
    name: 'Plush Combo',
    category: '507f1f77bcf86cd799439011',
    price: 19900,
    mrp: 39900,
    unit: 'piece',
    multiUnitEnabled: true,
    variantSpecificUnits: true,
    variantAttributes: [
      { name: 'Design', displayType: 'image' },
      { name: 'Size', displayType: 'size' },
    ],
    sellingUnits: [
      { key: 'box-6', name: 'Box of 6', conversion: 6000, price: 99900, active: true },
    ],
    variantsEnabled: true,
    variantType: 'design',
    variants: [
      {
        key: 'duck-sm',
        name: 'Yellow Duck — Small',
        sku: 'SGS-005-D01',
        attributes: [{ name: 'Design', value: 'Yellow Duck' }, { name: 'Size', value: 'Small' }],
        allowedUnitKeys: ['box-6'],
        price: 19900,
        images: ['/uploads/duck.webp'],
        active: true,
      },
      {
        key: 'teddy-lg',
        name: 'Large Teddy — Large',
        sku: 'SGS-005-D02',
        attributes: [{ name: 'Design', value: 'Large Teddy' }, { name: 'Size', value: 'Large' }],
        allowedUnitKeys: [],
        price: 49900,
        images: ['/uploads/teddy.webp'],
        active: true,
      },
    ],
  };

  assert.equal(productSchema.safeParse(comboProduct).success, true);
  assert.equal(hasMultiAttributes(comboProduct), true);
  assert.equal(productActiveSellingUnits(comboProduct, 'duck-sm').length, 1);
  assert.equal(productActiveSellingUnits(comboProduct, 'teddy-lg').length, 0);
  // Disallowed selling unit on Large Teddy safely falls back to base unit rather than applying Box of 6
  assert.equal(priceLine(comboProduct, 'teddy-lg', 1000, 0, 0, undefined, { sellUnit: 'box-6', unitQuantity: 1000 }).sellUnit, '');

  const dupCombo = {
    ...comboProduct,
    variants: [
      comboProduct.variants[0],
      {
        ...comboProduct.variants[1],
        key: 'duck-sm-2',
        sku: 'SGS-005-D03',
        attributes: [{ name: 'Size', value: 'Small' }, { name: 'Design', value: 'Yellow Duck' }],
      },
    ],
  };
  assert.equal(productSchema.safeParse(dupCombo).success, false);
});

test('normalizeVariantSnapshot, formatVariantDetails, and PDF renderers preserve complete variant metadata', async () => {
  const shadeProduct = {
    name: 'Compact Powder',
    variantType: 'shade',
    images: ['/uploads/powder.webp'],
    variants: [
      {
        key: 'warm-sand',
        sku: 'SGS-012-SH01',
        name: 'Warm-Sand',
        variantType: 'shade',
        shadeNumber: '01',
        color: '#E6A875',
        finish: 'Matte',
        size: '9 g',
        attributes: [{ name: 'Tone', value: 'Warm' }],
        images: [],
      },
    ],
  };
  const snap = normalizeVariantSnapshot('warm-sand', shadeProduct);
  assert.equal(snap.variantSku, 'SGS-012-SH01');
  assert.equal(snap.variantType, 'shade');
  assert.equal(snap.variantShadeNumber, '01');
  assert.equal(snap.variantColor, '#E6A875');
  assert.equal(snap.variantFinish, 'Matte');
  assert.equal(snap.variantSize, '9 g');
  assert.deepEqual(snap.variantAttributes, [{ name: 'Tone', value: 'Warm' }]);

  const formatted = formatVariantDetails(snap, { includeSku: true });
  assert.equal(formatted.headline, 'Warm-Sand');
  assert.deepEqual(formatted.details, ['SKU SGS-012-SH01']);

  const chunks = [];
  const stream = new PassThrough();
  stream.on('data', c => chunks.push(c));
  const done = new Promise(resolve => stream.on('end', () => resolve(Buffer.concat(chunks))));
  writeInvoiceTo(stream, {
    number: 'INV-TEST-01',
    createdAt: new Date(),
    buyer: { name: 'Customer', mobile: '+919876543210' },
    invoice: { name: 'Surya Store', address: 'Main Market', phone: '9876543210', currency: 'INR', taxEnabled: true, taxId: 'GST123', footer: 'Thanks' },
    items: [{
      name: 'Compact Powder',
      sku: 'SGS-012',
      ...snap,
      unit: 'piece',
      quantity: 1000,
      unitPrice: 29900,
      sellingPrice: 24900,
      originalUnit: 29900,
      customerSavings: 5000,
      gross: 29900,
      discount: 5000,
      net: 24000,
      tax: 900,
    }],
    net: 24000,
    tax: 900,
    total: 24900,
    refunds: [],
  }, [{ type: 'sale', method: 'upi', amount: 24900 }], 'Asia/Kolkata');
  const pdf = await done;
  assert.ok(pdf.subarray(0, 5).toString('utf8').startsWith('%PDF-'));

  const sumChunks = [];
  const resStub = new PassThrough();
  resStub.type = () => resStub;
  resStub.attachment = () => resStub;
  resStub.on('data', c => sumChunks.push(c));
  const sumDone = new Promise(resolve => resStub.on('end', () => resolve(Buffer.concat(sumChunks))));
  await renderShoppingSummary(resStub, {
    code: 'ABCDEF1234',
    createdAt: new Date(),
    currency: 'INR',
    estimatedTotal: 24900,
    originalTotal: 29900,
    totalSavings: 5000,
    items: [{
      name: 'Compact Powder',
      ...snap,
      quantity: 1000,
      unitPrice: 24900,
      originalUnit: 29900,
      discount: 5000,
      total: 24900,
    }],
  }, { name: 'Surya Store', address: 'Main Market', phone: '9876543210' }, 'Customer', null, 'Asia/Kolkata');
  const sumPdf = await sumDone;
  assert.ok(sumPdf.subarray(0, 5).toString('utf8').startsWith('%PDF-'));
});

test('individual variant stock auto-selects first in-stock variant while preserving shared base stock', () => {
  const strobeCream = {
    _id: '6b1f765f0695f82c8edea0db',
    name: 'Sotrue Strobe Cream',
    variantType: 'shade',
    variantsEnabled: true,
    available: 16000,
    stock: { v_s91uma2039v4: 6000, v_7iccfw8x3y02: 10000 },
    variants: [
      { key: 'v_s91uma2039v4', name: 'Royal Gold', color: '#eab308', active: true },
      { key: 'v_7iccfw8x3y02', name: 'Rose Pink', color: '#d66b88', active: true },
    ],
  };
  assert.equal(hasIndividualVariantStock(strobeCream), true);
  assert.equal(defaultSelectableVariantKey(strobeCream), 'v_s91uma2039v4');

  const outFirst = {
    ...strobeCream,
    stock: { v_s91uma2039v4: 0, v_7iccfw8x3y02: 10000 },
    available: 10000,
  };
  assert.equal(defaultSelectableVariantKey(outFirst), 'v_7iccfw8x3y02');

  const sharedShade = {
    _id: '6b1f765f0695f82c8edea0dc',
    name: 'Lipstick',
    variantType: 'shade',
    available: 20000,
    stock: { base: 20000 },
    variants: [
      { key: 'ruby', name: 'Ruby', color: '#c0262d', active: true },
    ],
  };
  assert.equal(hasIndividualVariantStock(sharedShade), false);
  assert.equal(defaultSelectableVariantKey(sharedShade), '');
});

test('24-hour bill edit window, customer bill summary, and updated invoice PDF regeneration work consistently', async () => {
  const createdAt = new Date('2026-12-15T10:00:00.000Z');
  const activeSale = {
    _id: '6b1f765f0695f82c8edea0ef',
    number: 'SM-2612EDIT1',
    createdAt,
    lastEditedAt: new Date('2026-12-15T12:00:00.000Z'),
    items: [
      {
        name: 'Aloe Gel',
        sku: 'SGS-001',
        unit: 'piece',
        quantity: 1000,
        unitPrice: 12000,
        sellingPrice: 10000,
        originalUnit: 12000,
        discount: 2000,
        customerSavings: 2000,
        net: 10000,
        tax: 0,
        returned: 0,
      },
    ],
    net: 10000,
    tax: 0,
    total: 10000,
    refunds: [],
    originalBill: {
      capturedAt: createdAt,
      total: 18000,
      discount: 2000,
      net: 18000,
      tax: 0,
      items: [],
    },
    revisions: [
      {
        editedAt: new Date('2026-12-15T12:00:00.000Z'),
        reason: 'Customer removed soap',
        refundMethod: 'cash',
        previousTotal: 18000,
        newTotal: 10000,
        adjustmentAmount: 8000,
        removedItems: [
          {
            name: 'Neem Soap',
            unit: 'piece',
            previousQuantity: 1000,
            newQuantity: 0,
            removedQuantity: 1000,
            removedAmount: 8000,
          },
        ],
      },
    ],
    invoice: { name: 'Surya General Store', currency: 'INR', taxEnabled: false },
  };

  assert.equal(isBillEditable(activeSale, createdAt.getTime() + BILL_EDIT_WINDOW_MS - 1), true);
  assert.equal(isBillEditable(activeSale, createdAt.getTime() + BILL_EDIT_WINDOW_MS), false);

  const summaryView = customerBill(activeSale, [{ type: 'sale', method: 'cash', amount: 18000 }], false);
  assert.equal(summaryView.status, 'Paid (Updated)');
  assert.equal(summaryView.edited, true);
  assert.equal(summaryView.originalTotal, 18000);
  assert.equal(summaryView.total, 10000);
  assert.equal(summaryView.adjustedTotal, 8000);
  assert.equal(summaryView.removedItems.length, 1);
  assert.equal(summaryView.removedItems[0].name, 'Neem Soap');

  const detailView = customerBill(activeSale, [{ type: 'sale', method: 'cash', amount: 18000 }], true);
  assert.equal(detailView.revisions.length, 1);
  assert.equal(detailView.originalBill.total, 18000);

  const stream = new PassThrough();
  const chunks = [];
  const pdfDone = new Promise((resolve, reject) => {
    stream.on('data', (chunk) => chunks.push(chunk));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
  writeInvoiceTo(stream, activeSale, [{ type: 'sale', method: 'cash', amount: 18000 }], 'Asia/Kolkata', { customerView: true });
  const pdfBuf = await pdfDone;
  assert.ok(pdfBuf.subarray(0, 5).toString('utf8').startsWith('%PDF-'));
});

test('FIFO batch MRP sells older ₹200 stock before ₹300 batch and stock validator allows omitted reason', () => {
  const parsedMovement = stockMovementSchema.parse({
    product: '507f1f77bcf86cd799439011',
    type: 'stock-in',
    direction: 'in',
    quantity: 5000,
    batchMrp: 30000,
    batchPrice: 28500,
    mrpAction: 'fifo-new',
  });
  assert.equal(parsedMovement.reason, '');
  assert.equal(parsedMovement.mrpAction, 'fifo-new');

  const now = Date.UTC(2026, 11, 17, 10, 0, 0);
  const oldBatch = { variant: '', quantity: 5000, mrp: 20000, price: 19000, createdAt: new Date(now - 5 * 86400000) };
  const newBatch = { variant: '', quantity: 10000, mrp: 30000, price: 28500, createdAt: new Date(now - 60000) };
  const baseProduct = { _id: '507f1f77bcf86cd799439011', name: 'Cream', price: 19000, mrp: 20000, pricingMode: 'selling', unit: 'piece' };

  const whileOldRemains = applyBatchMrpToProduct(baseProduct, [newBatch, oldBatch], now);
  assert.equal(whileOldRemains.mrp, 20000);
  assert.equal(whileOldRemains.price, 19000);
  assert.equal(whileOldRemains.mrpUpdate?.hasPendingMrp, true);
  assert.equal(whileOldRemains.mrpUpdate?.currentMrp, 20000);
  assert.equal(whileOldRemains.mrpUpdate?.upcomingMrp, 30000);
  assert.equal(whileOldRemains.mrpUpdate?.currentQty, 5000);

  // Buying 2 pcs uses batch 1 rate (2 * 190 = 380), buying 5 pcs splits FIFO across batch 1 (2 * 190) + batch 2 (3 * 285)
  const twoPcsQuote = priceLine(whileOldRemains, '', 2000, 0, 0);
  assert.equal(twoPcsQuote.net, 38000);
  assert.equal(twoPcsQuote.batchSplits, undefined);

  const batchedSoap = {
    ...baseProduct,
    price: 4000,
    mrp: 5000,
    batchTiers: {
      base: [
        { quantity: 2000, mrp: 5000, price: 4000 },
        { quantity: 3000, mrp: 5500, price: 5500 },
      ],
    },
  };
  const splitFiveQuote = priceLine(batchedSoap, '', 5000, 0, 0);
  assert.equal(splitFiveQuote.net, 24500);
  assert.equal(splitFiveQuote.batchSplits.length, 2);
  assert.equal(splitFiveQuote.batchSplits[0].subtotal, 8000);
  assert.equal(splitFiveQuote.batchSplits[1].subtotal, 16500);

  // Remaining-cart projection keeps ₹40 while old batch remains in bag and switches to ₹55 once 2 pcs are added
  assert.equal(priceLine(productForRemainingCart(batchedSoap, '', 1000), '', 1000, 0, 0).net, 4000);
  const nextAtTwo = productForRemainingCart(batchedSoap, '', 2000);
  assert.equal(nextAtTwo.price, 5500);
  assert.equal(nextAtTwo.mrp, 5500);
  assert.equal(priceLine(nextAtTwo, '', 1000, 0, 0).net, 5500);

  const afterOldSoldOut = applyBatchMrpToProduct(
    { ...baseProduct, price: 28500, mrp: 30000, previousMrp: 20000, mrpUpdatedAt: new Date(now) },
    [newBatch],
    now + 1000,
  );
  assert.equal(afterOldSoldOut.mrp, 30000);
  assert.equal(afterOldSoldOut.price, 28500);
  assert.equal(afterOldSoldOut.mrpUpdate, undefined);

  const afterOneWeek = applyBatchMrpToProduct(baseProduct, [newBatch, oldBatch], now + 8 * 86400000);
  assert.equal(afterOneWeek.mrpUpdate, undefined);
  assert.equal(afterOneWeek.batchTiers.base.length, 2);

  const parsedBulk = bulkVariantSchema.parse({
    product: '507f1f77bcf86cd799439011',
    mode: 'set',
    convertBase: true,
    entries: [
      { variant: 'coral', quantity: 16000 },
      { variant: 'nude', quantity: 16000 },
    ],
  });
  assert.equal(parsedBulk.convertBase, true);
  assert.equal(parsedBulk.entries.length, 2);
});

test('Capacitor native origin policy permits whitelisted WebView customer calls and blocks untrusted cross-site or admin requests', () => {
  const baseEnv = {
    NODE_ENV: 'production',
    MONGODB_URI: 'mongodb+srv://shop:synthetic%40pass@cluster.example.mongodb.net/smartmart360_staging',
    JWT_SECRET: 's'.repeat(40),
    APP_ORIGINS: 'https://surya-store.pages.dev',
    COOKIE_SECURE: 'true',
  };
  const cfg = getConfig(baseEnv);
  assert.ok(cfg.nativeOrigins.includes('https://localhost'));
  assert.throws(() => getConfig({ ...baseEnv, NATIVE_APP_ORIGINS: 'https://evil.example' }), /local Capacitor WebView/);

  const mockReq = (origin, clientHeader, reqPath = '/catalog/bag/validate') => ({
    method: 'POST',
    path: reqPath,
    get: (name) => {
      const k = name.toLowerCase();
      if (k === 'origin') return origin;
      if (k === 'x-store-client') return clientHeader;
      if (k === 'sec-fetch-site') return 'cross-site';
      return '';
    },
    is: () => true,
  });
  const mockRes = { set: () => {} };

  assert.equal(isNativeAppRequest(mockReq('https://localhost', 'capacitor-android'), cfg), true);
  assert.equal(isNativeAppRequest(mockReq('https://evil.example', 'capacitor-android'), cfg), false);
  assert.equal(isNativeAppRequest(mockReq('https://localhost', ''), cfg), false);

  const policy = csvAndJsonPolicy(cfg);
  let passedCustomer = false;
  policy(mockReq('https://localhost', 'capacitor-android', '/catalog/bag/validate'), mockRes, () => { passedCustomer = true; });
  assert.equal(passedCustomer, true);

  assert.throws(() => policy(mockReq('https://localhost', 'capacitor-android', '/admin/products'), mockRes, () => {}), /Cross-site|not allowed/);
  assert.throws(() => policy(mockReq('https://surya-store.pages.dev', '', '/catalog/bag/validate'), mockRes, () => {}), /Cross-site/);
});
