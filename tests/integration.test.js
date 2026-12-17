import { test,before,after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHmac,randomBytes,randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import supertest from 'supertest';
import sharp from 'sharp';
import { experienceDefaults } from '../src/constants/experience.js';
import { workGeneration } from '../src/services/generation-queue.js';
import { io as socketClient } from 'socket.io-client';
import { connect } from '../src/db.js';
import { createApp } from '../src/app.js';
import { metaClient,processInvoiceDelivery } from '../src/services/whatsapp.js';
import { getConfig } from '../src/config.js';
import { attachLive } from '../src/live.js';
import { hashPassword } from '../src/auth.js';
import { createFirstOwner,runOwnerPrompt } from '../src/services/owner-setup.js';
import { AuditLog,Counter,Customer,InventoryBatch,InventoryMovement,Payment,Product,Sale,ShoppingRequest,StoreSettings,User } from '../src/models.js';
import { publicCategories } from '../src/services/categories.js';
import { ensureSkuCounter,previewNextSku } from '../src/services/sku.js';
import { purgeExpiredProducts } from '../src/services/product-trash.js';

const base = new URL(process.env.MONGO_TEST_URI || 'mongodb://127.0.0.1:27017/?replicaSet=rs0');
if (base.protocol !== 'mongodb:' || !['127.0.0.1','localhost'].includes(base.hostname)) throw new Error('Integration tests require loopback MongoDB.');
const dbName = 'smartmart360_test_' + randomUUID().replaceAll('-','');
base.pathname = '/' + dbName;
const testUploads = await mkdtemp(path.join(tmpdir(),'smartmart-upload-'));
const config = getConfig({ NODE_ENV:'test',UPLOAD_DIR:testUploads,MONGODB_URI:base.href,JWT_SECRET:randomBytes(36).toString('base64url') });
const credentials = { email:'owner@integration.test',password:randomBytes(16).toString('hex') };
const cashier = { email:'cashier@integration.test',password:randomBytes(16).toString('hex') };
const guest = { email:'shopper@integration.test',password:randomBytes(16).toString('hex'),name:'Integration Shopper' };
let app,server,io,url,request,ownerClient,cashierClient,guestClient,ownerCookie;
before(async () => {
  await connect(config);
  const conflictEmail='account-in-use@integration.test';
  const collision=await User.create({name:'Existing Shopper',email:conflictEmail,role:'Customer',passwordHash:await hashPassword(randomBytes(16).toString('hex'))});
  const profile=await Customer.create({name:'Existing Shopper',email:conflictEmail,user:collision.id});
  const questions=['Test Owner',conflictEmail,credentials.email];
  const secrets=['short',credentials.password,credentials.password,credentials.password];
  const prompts=[];
  const owner=await runOwnerPrompt({question:async ()=>questions.shift(),secret:async ()=>secrets.shift(),print:text=>prompts.push(text)});
  assert.equal(owner.role,'Owner');
  assert.ok(prompts.some(message=>message.includes('customer account')));
  assert.ok(prompts.some(message=>message.includes('do not match')));
  assert.equal((await User.findById(collision.id)).role,'Customer');
  assert.equal(String((await Customer.findById(profile.id)).user),collision.id);
  await assert.rejects(()=>createFirstOwner({...credentials,name:'Another Owner',confirmation:credentials.password}),/First-owner setup is closed/);
  const stored=await User.findById(owner.id).select('+passwordHash');
  assert.ok(stored.passwordHash.startsWith('$2'));
  assert.notEqual(stored.passwordHash,credentials.password);
  await User.create({email:cashier.email,name:'Test Cashier',role:'Cashier',passwordHash:await hashPassword(cashier.password)});
  app = createApp(config);
  server = http.createServer(app);
  io = attachLive(app,server,config);
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  url = 'http://127.0.0.1:' + server.address().port;
  request = supertest(server);
  ownerClient = supertest.agent(server);
  cashierClient = supertest.agent(server);
  guestClient = supertest.agent(server);
});
after(async () => {
  if (io) await new Promise(resolve => io.close(resolve));
  if (mongoose.connection.readyState === 1 && mongoose.connection.name === dbName) {
    // This randomly named database owns only fixtures created by this suite.
    await mongoose.connection.dropDatabase();
  }
  await mongoose.disconnect();
  if(path.dirname(path.resolve(testUploads))===path.resolve(tmpdir())&&path.basename(testUploads).startsWith('smartmart-upload-'))await rm(testUploads,{recursive:true});
});

test('Creative Studio deduplicates private originals and exposes only approved campaign artwork', async () => {
  const owner = supertest.agent(server);
  const cashierAgent = supertest.agent(server);
  const endpoint = '/api/v1/admin/creative';
  await owner.post('/api/v1/auth/login').send({ ...credentials, portal: 'staff' }).expect(200);
  await cashierAgent.post('/api/v1/auth/login').send({ ...cashier, portal: 'staff' }).expect(200);
  await cashierAgent.get(endpoint + '/assets').expect(403);
  await request.get(endpoint + '/designs').expect(401);
  const original = await sharp({ create: { width: 26, height: 24, channels: 4, background: '#e8b574' } }).png().toBuffer();
  const upload = () => owner.post(endpoint + '/assets').field('name', 'Creative fixture').field('source', 'canva')
    .attach('image', original, { filename: 'original.png', contentType: 'image/png' }).expect(201);
  const asset = (await upload()).body;
  assert.equal((await upload()).body._id, asset._id);
  assert.equal((await owner.get(endpoint + '/assets').expect(200)).body.total, 1);
  const originalPath = asset.url.replace('/display', '/original');
  assert.deepEqual((await owner.get(originalPath).expect(200)).body, original);
  await request.get(originalPath).expect(401);
  const artwork = asset.url.replace('/admin', '');
  await request.get(artwork).expect(404);
  const config = { headline: 'Fixture', message: '', background: '#211D2C', foreground: '#FFF8E7', accent: '#E8B574',
    imagePosition: 'right', imageScale: 1, pricePosition: 'inline', fontScale: 1,
    gradient: true, offerBadge: true, decoration: true, branding: true, variant: '' };
  const draft = { title: 'Fixture campaign', template: 'Royal Amethyst', format: 'desktop-banner', config, image: asset._id };
  await owner.post(endpoint + '/designs').send({ ...draft, canvaUrl: 'https://not-canva.example/design/test' }).expect(400);
  const { _id } = (await owner.post(endpoint + '/designs').send(draft).expect(201)).body;
  const path = endpoint + '/designs/' + _id;
  const date = offset => new Date(Date.now() + offset).toISOString();
  await owner.post(path + '/approve').send({ placement: 'hero', startsAt: date(60_000), endsAt: date(120_000) }).expect(200);
  assert.equal((await request.get('/api/v1/creative').expect(200)).body.hero, null);
  await request.get(artwork).expect(404);
  await owner.post(path + '/unpublish').send({}).expect(200);
  await owner.post(path + '/approve').send({ placement: 'hero', startsAt: date(-60_000), endsAt: date(60_000) }).expect(200);
  assert.equal((await request.get('/api/v1/creative').expect(200)).body.hero.url, artwork);
  await request.get(artwork).expect('Content-Type', /image\/webp/).expect(200);
  await request.get(artwork.replace('/display', '/fallback')).expect('Content-Type', /image\/png/).expect(200);
  await owner.put(path).send(draft).expect(409);
  await owner.post(path + '/unpublish').send({}).expect(200);
  await request.get(artwork).expect(404);
  assert.deepEqual((await owner.get(originalPath).expect(200)).body, original);
});

test('accounts, catalogue, stock, billing, receipts and reports share a real MongoDB replica set',{timeout:90000},async t => {
  let category,supplier,product,requestId,saleId;
  const auth = async (agent,body,portal) => agent.post('/api/auth/login').send({...body,portal});
  await t.test('customer and staff login, cookie flags, CORS, role boundaries and revocation',async () => {
    await request.get('/api/v1/health').expect(200,{status:'ok'});
    await request.get('/api/v1/ready').expect(200,{status:'ok'});
    await request.post('/api/v1/auth/login').set('Content-Type','application/json').send('{"password":"fixture-private-value" invalid').expect(400,{message:'The request contains invalid JSON.'});
    await request.get('/api/admin/settings').expect(401);
    await request.post('/api/auth/login').send({...credentials,password:'incorrect'}).expect(401);
    const response = await auth(ownerClient,credentials,'staff');
    assert.equal(response.status,200);
    const cookie = response.headers['set-cookie'].at(-1);
    assert.match(cookie,/HttpOnly/);
    assert.match(cookie,/SameSite=Strict/);
    ownerCookie = cookie.split(';')[0];
    assert.equal(response.body.role,'Owner');
    await request.post('/api/auth/login').set('Origin','https://untrusted.example').send(credentials).expect(403);
    await auth(cashierClient,cashier,'staff').then(row => assert.equal(row.status,200));
    await cashierClient.get('/api/admin/settings').expect(403);
    const accessQr='/api/v1/admin/settings/access-qr';
    const origin='http://localhost:5173';
    await request.post(accessQr).send({origin}).expect(401);
    await cashierClient.post(accessQr).send({origin}).expect(403);
    await ownerClient.post(accessQr).send({origin:'https://untrusted.example'}).expect(422);
    const codes=(await ownerClient.post(accessQr).send({origin}).expect(200)).body;
    assert.equal(codes.customer.url,origin+'/');
    assert.equal(codes.admin.url,origin+'/admin/login');
    assert.match(codes.customer.image,/^data:image\/png;base64,/);
    assert.match(codes.admin.image,/^data:image\/png;base64,/);
    assert.notEqual(codes.admin.image,codes.customer.image);
    await guestClient.post('/api/auth/register').send(guest).expect(201);
    const mismatch=await auth(guestClient,{email:guest.email,password:guest.password},'staff');
    assert.equal(mismatch.status,403);
    assert.match(mismatch.body.message,/customer shopping/);
    await guestClient.get('/api/admin/products').expect(401);
    await guestClient.get('/api/customer/profile').expect(200);
    await guestClient.post('/api/auth/logout').set('X-Store-Portal','customer').send({}).expect(204);
    await guestClient.get('/api/customer/profile').expect(401);
    await auth(guestClient,{email:guest.email,password:guest.password},'kiosk').then(row => assert.equal(row.status,200));
    const socket = socketClient(url,{ transports:['websocket'],reconnection:false });
    try {const [error] = await once(socket,'connect_error');assert.match(error.message,/Staff authentication/);}
    finally {socket.close();}
  });
  await t.test('category, product create/edit/archive/import validation, search and privacy',async () => {
    category = (await ownerClient.post('/api/admin/categories').send({name:'Grocery',slug:'grocery',icon:'grocery'}).expect(201)).body;
    supplier = (await ownerClient.post('/api/admin/suppliers').send({name:'Sample Supplier',phone:'9876500000'}).expect(201)).body;
    const data = {sku:'BASMATI-1',barcode:'299122233311',name:'Basmati Rice',nameHi:'बासमती चावल',category:category._id,supplier:supplier._id,unit:'packet',price:2500,mrp:2800,purchasePrice:1000,discount:1000,tax:500,threshold:2000};
    product = (await ownerClient.post('/api/admin/products').send({...data,opening:{quantity:2000,batch:'LOT-001'}}).expect(201)).body;
    assert.equal(product.quantity,2000);
    assert.equal(product.stockValue,2000);
    await ownerClient.put('/api/admin/products/'+product._id).send({...data,purchasePrice:1,name:'Aged Basmati Rice'}).expect(200);
    const visible = await request.get('/api/catalog/products?q=basamti').expect(200);
    assert.equal(visible.body.items[0]._id,product._id);
    assert.equal(visible.body.items[0].purchasePrice,undefined);
    assert.equal(visible.body.items[0].supplier,undefined);
    assert.equal(visible.body.items[0].available,2000);
    const scanned = await cashierClient.get('/api/admin/products/scan/299122233311').expect(200);
    assert.equal(scanned.body.stockValue,undefined);
    await ownerClient.post('/api/admin/products/import').send({csv:'sku,name,price\nbad,Missing category,abc'}).expect(400);
    await ownerClient.get('/api/admin/products.csv').expect(200).expect('Content-Type',/text\/csv/);
    const child=(await ownerClient.post('/api/v1/admin/categories').send({name:'Pantry',slug:'pantry',parent:category._id}).expect(201)).body;
    await ownerClient.put('/api/v1/admin/categories/'+child._id).send({name:'Pantry goods',slug:'pantry',parent:category._id}).expect(200);
    await ownerClient.delete('/api/v1/admin/categories/'+child._id).send({}).expect(204);
    assert.ok(!(await request.get('/api/v1/catalog/categories')).body.some(row=>row._id===child._id));
    const glb=await readFile(new URL('../../Frontend/public/media/models/bucket.glb',import.meta.url));
    const model=await ownerClient.post('/api/v1/admin/uploads/model').attach('model',glb,'bucket.glb').expect(201);
    await request.get(model.body.path).expect(200);
    const external=Buffer.from(JSON.stringify({asset:{version:'2.0'},scenes:[{}],meshes:[{}],buffers:[{uri:'https://example.invalid/model.bin'}]}));
    await ownerClient.post('/api/v1/admin/uploads/model').attach('model',external,'external.gltf').expect(415);
    const setup=await ownerClient.get('/api/v1/admin/customer-experience').expect(200);
    assert.equal(setup.body.settings.mode,'showroom');
    assert.equal(setup.body.settings.slideshowMs,2500);
    assert.equal(setup.body.settings.qrCheckout,false);
    await cashierClient.put('/api/v1/admin/customer-experience').send(setup.body.settings).expect(403);
    const items=[{product:product._id,quantity:1000}];
    await guestClient.post('/api/catalog/requests').send({items}).expect(403);
    await ownerClient.put('/api/v1/admin/customer-experience').send({...experienceDefaults,mode:'shopping',prices:false}).expect(200);
    const hidden=await request.get('/api/catalog/products/'+product._id).expect(200);
    assert.equal(hidden.body.price,undefined);
    await request.get('/api/catalog/products?sort=price-asc').expect(400);
    const manual=await guestClient.post('/api/catalog/requests').send({items}).expect(201);
    assert.equal(manual.body.qr,undefined);
    assert.equal(manual.body.estimatedTotal,undefined);
    await ShoppingRequest.updateOne({code:manual.body.code},{$set:{expiresAt:new Date(Date.now()-1000)}});
    await guestClient.get('/api/catalog/requests/'+manual.body.code).expect(200).then(row=>assert.equal(row.body.status,'expired'));
    await cashierClient.post('/api/admin/requests/retrieve').send({code:manual.body.code}).expect(410)
      .then(row=>assert.equal(row.body.message,'This shopping request has expired.'));
    await ownerClient.put('/api/v1/admin/customer-experience').send({...experienceDefaults,mode:'shopping',qrCheckout:true}).expect(200);
    await guestClient.put('/api/v1/customer/profile').send({favourites:[],recentlyViewed:[],shoppingList:[product._id],shoppingItems:[{product:product._id,quantity:2000}]}).expect(200);
    const profile=await guestClient.get('/api/v1/customer/profile').expect(200);
    assert.equal(profile.body.shoppingItems[0].quantity,2000);
    const png=await sharp({create:{width:24,height:18,channels:3,background:'#ccaa90'}}).png().toBuffer();
    const upload = await ownerClient.post('/api/admin/uploads').attach('image',png,'sample.png').expect(201);
    await request.get(upload.body.path).expect(200).expect('Content-Type',/image\/webp/);
    await request.get(upload.body.thumbnail).expect(200);
    const original='/api/v1/admin/uploads/original?path='+encodeURIComponent(upload.body.path);
    await request.get(original).expect(401);
    const originalResponse=await ownerClient.get(original).expect(200);
    assert.deepEqual(originalResponse.body,png);
    const modelProduct=(await ownerClient.post('/api/admin/products').send({...data,sku:'MODEL-PHOTO',barcode:'',images:[upload.body.path]}).expect(201)).body;
    const modelJob={product:modelProduct._id,photos:[upload.body.path]};
    await ownerClient.post('/api/v1/admin/3d-jobs').send(modelJob).expect(409);
    app.set('generation',{generate:async()=>{throw new Error('Fixture failure');}});
    const job=(await ownerClient.post('/api/v1/admin/3d-jobs').send(modelJob).expect(202)).body;
    await workGeneration(app.get('generation'),testUploads);
    const history='/api/v1/admin/3d-jobs?product='+modelProduct._id;
    assert.equal((await ownerClient.get(history)).body.jobs[0].status,'failed');
    await ownerClient.post('/api/v1/admin/3d-jobs/'+job.id+'/retry').send({}).expect(200);
    app.set('generation',{generate:async({output})=>copyFile(new URL('../../Frontend/public/media/models/bucket.glb',import.meta.url),output)});
    await workGeneration(app.get('generation'),testUploads);
    assert.equal((await ownerClient.get(history)).body.jobs[0].status,'awaiting-approval');
    assert.equal((await request.get('/api/catalog/products/'+modelProduct._id)).body.modelPath,undefined);
    await request.get('/api/v1/admin/3d-jobs/'+job.id+'/preview').expect(401);
    await ownerClient.get('/api/v1/admin/3d-jobs/'+job.id+'/preview').expect(200);
    await ownerClient.post('/api/v1/admin/3d-jobs/'+job.id+'/publish').send({}).expect(200);
    const published=(await request.get('/api/catalog/products/'+modelProduct._id)).body;
    assert.equal(published.modelSource,'generated');
    await request.get(published.modelPath).expect(200);
    await ownerClient.post('/api/v1/admin/3d-jobs/'+job.id+'/remove').send({}).expect(200);
    assert.equal((await request.get('/api/catalog/products/'+modelProduct._id)).body.modelPath,'');
    await request.get(published.modelPath).expect(404);
    app.set('generation',null);
    await ownerClient.post('/api/admin/uploads').attach('image',Buffer.from('<svg>invalid upload</svg>'),'sample.svg').expect(415);
    await ownerClient.post('/api/admin/products').send(data).expect(409);
    const unused = (await ownerClient.post('/api/admin/products').send({...data,sku:'ARCHIVE-ME',barcode:'',netQuantity:400,netUnit:'ml',opening:{quantity:2000}}).expect(201)).body;
    assert.equal(unused.netQuantity,400);
    assert.equal(unused.netUnit,'ml');
    const editedUnused = (await ownerClient.put('/api/admin/products/'+unused._id).send({...data,sku:'ARCHIVE-ME',barcode:'',netQuantity:1,netUnit:'kg'}).expect(200)).body;
    assert.equal(editedUnused.netQuantity,1);
    assert.equal(editedUnused.netUnit,'kg');
    await ownerClient.delete('/api/admin/products/'+unused._id).send({}).expect(204);
    await request.get('/api/catalog/products/'+unused._id).expect(404);
    assert.equal((await Product.findById(unused._id)).status,'archived');
    await ownerClient.delete('/api/admin/products/'+unused._id+'/permanent').send({}).expect(204);
    const trashed = await Product.findById(unused._id);
    assert.equal(+trashed.purgeAt - +trashed.deletedAt, 30 * 86400000);
    assert.ok(await InventoryBatch.exists({product:unused._id,quantity:2000}));
    assert.equal((await ownerClient.get('/api/admin/products').query({q:'ARCHIVE-ME'}).expect(200)).body.total,0);
    assert.equal((await ownerClient.get('/api/admin/products').query({trash:1,q:'ARCHIVE-ME'}).expect(200)).body.total,1);
    await cashierClient.get('/api/admin/products').query({trash:1}).expect(403);
    await ownerClient.post('/api/admin/products/bulk').send({ids:[unused._id],status:'active'}).expect(200,{updated:0});
    await ownerClient.put('/api/admin/products/'+unused._id).send({...data,sku:'ARCHIVE-ME',barcode:''}).expect(409);
    await purgeExpiredProducts(new Date(+trashed.purgeAt - 1));
    assert.ok(await Product.exists({_id:unused._id}));
    await ownerClient.post('/api/admin/products/'+unused._id+'/restore').send({}).expect(204);
    assert.equal((await Product.findById(unused._id)).status,'archived');
    await purgeExpiredProducts(trashed.purgeAt);
    assert.ok(await Product.exists({_id:unused._id}));
    await ownerClient.delete('/api/admin/products/'+unused._id+'/trash').send({}).expect(204);
    const scheduled = await Product.findById(unused._id);
    await ownerClient.delete('/api/admin/products/'+unused._id+'/trash').send({}).expect(204);
    assert.equal(+(await Product.findById(unused._id)).purgeAt,+scheduled.purgeAt);
    await purgeExpiredProducts(scheduled.purgeAt);
    assert.equal(await Product.findById(unused._id),null);
    assert.equal(await InventoryBatch.exists({product:unused._id}),null);
    assert.ok(await InventoryMovement.exists({product:unused._id,type:'opening'}));
    assert.ok(await Product.exists({_id:product._id}));
    assert.ok(await AuditLog.exists({action:'purge',entity:'product',target:unused._id}));
    const inbox = (await ownerClient.get('/api/admin/notifications').expect(200)).body;
    assert.equal(inbox.items.filter(row=>row.kind==='product-added'&&row.message===product.name&&row.productId===product._id).length,1);
    const cashierInbox = (await cashierClient.get('/api/admin/notifications').expect(200)).body;
    assert.equal(cashierInbox.items.some(row=>row.kind==='product-added'),false);
    await guestClient.put('/api/customer/profile').send({favourites:[product._id],shoppingList:[product._id],recentlyViewed:[product._id]}).expect(200);
  });
  await t.test('purchases update weighted-average cost and requests leave inventory untouched',async () => {
    const purchase = (await ownerClient.post('/api/admin/purchases').send({supplier:supplier._id,invoice:'INV-1',receive:false,lines:[{product:product._id,quantity:1000,unitCost:1600,batch:'LOT-002'}]}).expect(201)).body;
    assert.equal((await Product.findById(product._id)).quantity,2000);
    await ownerClient.post('/api/admin/purchases/'+purchase._id+'/receive').send({}).expect(200);
    await ownerClient.post('/api/admin/purchases/'+purchase._id+'/receive').send({}).expect(409);
    await ownerClient.post('/api/admin/purchases/'+purchase._id+'/payments').send({method:'cash',amount:600}).expect(201);
    await ownerClient.post('/api/admin/purchases/'+purchase._id+'/payments').send({method:'cash',amount:1500}).expect(409);
    const now = await Product.findById(product._id);
    assert.equal(now.purchasePrice,1200);
    assert.equal(now.quantity,3000);
    const result = await guestClient.post('/api/catalog/requests').send({items:[{product:product._id,quantity:2000}]}).expect(201);
    assert.match(result.body.qr,/^data:image\/png/);
    const requests = (await cashierClient.get('/api/admin/requests').query({code:result.body.code}).expect(200)).body;
    requestId = requests[0]._id;
    assert.equal(requests[0].status,'pending');
    assert.match(result.body.code,/^[A-F0-9]{10}$/);
    const reviewed=await cashierClient.post('/api/admin/requests/retrieve').send({code:result.body.code}).expect(200);
    assert.equal(reviewed.body.status,'retrieved');
    const processing=await cashierClient.post('/api/admin/requests/'+requestId+'/process').send({}).expect(200);
    assert.equal(processing.body.status,'processing');
    assert.equal((await Product.findById(product._id)).quantity,3000);
  });
  await t.test('checkout concurrency, idempotent retry, mixed recorded payments and realtime low stock',async () => {
    const socket = socketClient(url,{transports:['websocket'],reconnection:false,extraHeaders:{Cookie:ownerCookie}});
    try {
      await once(socket,'connect');
      const event = once(socket,'notification',{signal:AbortSignal.timeout(12000)});
      await ownerClient.put('/api/admin/settings').send({taxEnabled:true,taxId:'DEMO-TAX'}).expect(200);
      const body = {key:randomUUID(),request:requestId,items:[{product:product._id,quantity:2000}],payments:[{method:'cash',amount:2000},{method:'upi',amount:2725,reference:'TEST-UPI'}]};
      const competing = {key:randomUUID(),items:body.items,payments:body.payments};
      const results = await Promise.all([
        cashierClient.post('/api/admin/sales').send(body),
        cashierClient.post('/api/admin/sales').send(body),
        cashierClient.post('/api/admin/sales').send(competing),
      ]);
      const successful = results.filter(row => row.status === 201);
      assert.equal(successful.length,1,JSON.stringify(results.map(row => row.body)));
      const winner = successful[0];
      saleId = winner.body._id;
      const persisted = await Sale.findById(saleId);
      const winnerBody = persisted.key === body.key ? body : competing;
      const retry = await cashierClient.post('/api/admin/sales').send(winnerBody).expect(200);
      assert.equal(retry.body._id,saleId);
      assert.equal(retry.body.cost,undefined);
      assert.equal((await Product.findById(product._id)).quantity,1000);
      const submittedRequest=await ShoppingRequest.findById(requestId).select('code status').lean();
      const billed=winnerBody===body;
      assert.equal(submittedRequest.status,billed?'completed':'processing');
      await ShoppingRequest.updateOne({_id:requestId},{$set:{expiresAt:new Date(Date.now()-1000)}});
      const retrieval=await cashierClient.post('/api/admin/requests/retrieve').send({code:submittedRequest.code}).expect(billed?409:410);
      assert.equal(retrieval.body.message,billed?'This shopping request has already been billed.':'This shopping request has expired.');
      assert.equal(persisted.cost,2400);
      assert.equal(persisted.net,4500);
      assert.equal(persisted.tax,225);
      assert.equal((await event)[0].kind,'low-stock');
      const alerts = (await ownerClient.get('/api/admin/notifications').expect(200)).body;
      assert.equal(alerts.items.filter(item => item.kind === 'low-stock' && item.message.includes('Aged Basmati')).length,1);
      await ownerClient.post('/api/admin/notifications/read').send({}).expect(204);
      assert.equal((await ownerClient.get('/api/admin/notifications').expect(200)).body.unread,0);
      await ownerClient.post('/api/admin/inventory/movement').send({product:product._id,quantity:2000,type:'stock-out',reason:'Negative test'}).expect(409);
      assert.equal((await Product.findById(product._id)).quantity,1000);
    } finally {socket.close();}
  });
  await t.test('repeated partial refunds restore stock once and reconcile financial reports',async () => {
    const data = {key:randomUUID(),method:'cash',reason:'Sealed package returned',items:[{index:0,quantity:1000}]};
    await cashierClient.post('/api/admin/sales/'+saleId+'/refunds').send(data).expect(403);
    const result = (await ownerClient.post('/api/admin/sales/'+saleId+'/refunds').send(data).expect(201)).body;
    assert.equal(result.net,2250);
    assert.equal(result.cost,1200);
    assert.equal(result.tax,113);
    await ownerClient.post('/api/admin/sales/'+saleId+'/refunds').send(data).expect(200);
    await ownerClient.post('/api/admin/sales/'+saleId+'/refunds').send({...data,key:randomUUID(),items:[{index:0,quantity:2000}]}).expect(409);
    assert.equal((await Product.findById(product._id)).quantity,2000);
    assert.equal(await InventoryMovement.countDocuments({product:product._id,type:'customer-return'}),1);
    await ownerClient.post('/api/admin/expenses').send({description:'Counter supplies',category:'Supplies',amount:350,method:'cash'}).expect(201);
    const report = (await ownerClient.get('/api/admin/reports').expect(200)).body;
    assert.equal(report.totals.net,2250);
    assert.equal(report.totals.net,report.totals.gross-report.totals.discount-report.totals.returns);
    assert.equal(report.totals.cost,1200);
    assert.equal(report.totals.grossProfit,1050);
    assert.equal(report.totals.netProfit,700);
    assert.equal(report.stock.purchaseValue,2400);
    assert.equal(report.cash.supplier,600);
    await cashierClient.get('/api/admin/sales/'+saleId+'/invoice.pdf').expect(200).expect('Content-Type',/application\/pdf/);
    await request.get('/api/v1/admin/sales/'+saleId+'/invoice.pdf').expect(401);
    await guestClient.get('/api/v1/admin/sales/'+saleId+'/invoice.pdf').expect(401);
    await ownerClient.get('/api/admin/reports.pdf').expect(200).expect('Content-Type',/application\/pdf/);
    await ownerClient.get('/api/admin/reports.csv').expect(200).expect('Content-Type',/text\/csv/);
    assert.equal(await AuditLog.countDocuments({action:'checkout'}),1);
    await ownerClient.post('/api/admin/inventory/movement').send({product:product._id,quantity:1000,type:'damage',reason:'Damaged package'}).expect(201);
    const afterDamage = (await ownerClient.get('/api/admin/reports').expect(200)).body;
    assert.equal(afterDamage.totals.expenses,1550);
    assert.equal(afterDamage.totals.netProfit,-500);
    assert.equal(afterDamage.cash.expenses,350);
  });
  await t.test('owner assigns financial reports and returns and can revoke active staff sessions',async () => {
    const tempPassword=randomBytes(16).toString('hex');
    const added=(await ownerClient.post('/api/v1/admin/users').send({name:'Operations Admin',email:'operations@integration.test',role:'Admin',password:tempPassword,permissions:{reports:false,returns:false}}).expect(201)).body;
    assert.equal(added.passwordHash,undefined);
    const operations=supertest.agent(server);
    await auth(operations,{email:added.email,password:tempPassword},'staff').then(row=>assert.equal(row.status,200));
    await operations.get('/api/v1/admin/reports').expect(403);
    await operations.get('/api/v1/admin/inventory').expect(200);
    await operations.get('/api/v1/admin/users').expect(403);
    await ownerClient.put('/api/v1/admin/users/'+added._id).send({permissions:{reports:true,returns:false}}).expect(204);
    await operations.get('/api/v1/admin/reports').expect(401);
    await auth(operations,{email:added.email,password:tempPassword},'staff').then(row=>assert.equal(row.status,200));
    await operations.get('/api/v1/admin/reports').expect(200);
    const inventory=(await ownerClient.post('/api/v1/admin/users').send({name:'Stock Manager',email:'inventory@integration.test',role:'Inventory Manager',password:tempPassword}).expect(201)).body;
    const stock=supertest.agent(server);
    await auth(stock,{email:inventory.email,password:tempPassword},'staff').then(row=>assert.equal(row.status,200));
    await stock.get('/api/v1/admin/inventory').expect(200);
    await stock.get('/api/v1/admin/sales').expect(403);
    await stock.get('/api/v1/admin/reports').expect(403);
    const cashierRow=await User.findOne({email:cashier.email});
    await ownerClient.put('/api/v1/admin/users/'+cashierRow.id).send({permissions:{reports:false,returns:true}}).expect(204);
    await cashierClient.get('/api/v1/admin/sales').expect(401);
    const login=await auth(cashierClient,cashier,'staff');
    assert.equal(login.body.permissions.returns,true);
    const data={key:randomUUID(),method:'cash',reason:'Granted cashier refund',items:[{index:0,quantity:1000}]};
    const refund=(await cashierClient.post('/api/v1/admin/sales/'+saleId+'/refunds').send(data).expect(201)).body;
    assert.equal(refund.cost,undefined);
    assert.equal(refund.items[0].cost,undefined);
  });

  await t.test('scheduled offers, new arrivals, stale counter quotes, and actual sale accounting',async()=>{
    const upsert={category:category._id,unit:'piece',pricingMode:'selling',mrp:49900,price:39900,purchasePrice:25000,offerTitle:'Counter offer',tax:0};
    const regularDiscount=(await ownerClient.post('/api/v1/admin/products').send({category:category._id,unit:'piece',pricingMode:'selling',mrp:49900,price:39900,purchasePrice:25000,tax:0,sku:'REG-DISC',name:'Regular MRP Discount',opening:{quantity:2000}}).expect(201)).body;
    const newItem=(await ownerClient.post('/api/v1/admin/products').send({category:category._id,unit:'piece',pricingMode:'selling',mrp:20000,price:18000,purchasePrice:12000,tax:0,newArrival:true,sku:'NEW-ITEM',name:'Fresh Arrival Item',opening:{quantity:2000}}).expect(201)).body;
    const discounted=(await ownerClient.post('/api/v1/admin/products').send({...upsert,sku:'COUNTER-OFFER',name:'Counter offer tin',opening:{quantity:3000}}).expect(201)).body;
    const expired=(await ownerClient.post('/api/v1/admin/products').send({...upsert,sku:'OLD-OFFER',name:'Past offer tin',offerEnd:'2020-01-01'}).expect(201)).body;
    const offers=(await request.get('/api/v1/catalog/products?mode=offers&sort=discount-desc').expect(200)).body.items;
    assert.ok(offers.some(row=>row._id===discounted._id));
    assert.ok(!offers.some(row=>row._id===expired._id));
    assert.ok(!offers.some(row=>row._id===regularDiscount._id));
    const arrivals=(await request.get('/api/v1/catalog/products?mode=new').expect(200)).body.items;
    assert.ok(arrivals.some(row=>row._id===newItem._id));
    assert.ok(!arrivals.some(row=>row._id===regularDiscount._id));
    const one=(await request.get('/api/v1/catalog/products/'+discounted._id).expect(200)).body;
    assert.equal(one.pricing.sellingPrice,39900);
    assert.equal(one.pricing.savings,10000);
    assert.equal(one.pricing.percent,20);
    assert.equal(one.purchasePrice,undefined);
    const past=(await request.get('/api/v1/catalog/products/'+expired._id).expect(200)).body;
    assert.equal(past.pricing.sellingPrice,49900);
    assert.equal(past.pricing.savings,0);
    const items=[{product:discounted._id,quantity:2000}];
    const ticket=(await guestClient.post('/api/v1/catalog/requests').send({items}).expect(201)).body;
    assert.equal(ticket.estimatedTotal,79800);
    assert.equal(ticket.originalTotal,99800);
    assert.equal(ticket.quantity,2000);
    const review=async()=>(await cashierClient.post('/api/v1/admin/requests/retrieve').send({code:ticket.code}).expect(200)).body;
    const before=await review();
    assert.equal(before.priceChanged,false);
    await ownerClient.put('/api/v1/admin/products/'+discounted._id).send({...upsert,sku:discounted.sku,name:discounted.name,price:37900}).expect(200);
    const body={key:randomUUID(),request:before._id,quote:before.quote,items,payments:[{method:'cash',amount:79800}]};
    await cashierClient.post('/api/v1/admin/sales').send(body).expect(409);
    assert.equal((await Product.findById(discounted._id)).quantity,3000);
    const after=await review();
    assert.notEqual(after.quote,before.quote);
    assert.equal(after.priceChanged,true);
    assert.equal(after.items[0].sellingPrice,37900);
    body.quote=after.quote;body.payments[0].amount=75800;
    const sold=(await cashierClient.post('/api/v1/admin/sales').send(body).expect(201)).body;
    assert.equal(sold.items[0].sellingPrice,37900);
    assert.equal(sold.items[0].originalUnit,49900);
    assert.equal(sold.items[0].customerSavings,24000);
    const stored=await Sale.findById(sold._id);
    assert.equal(stored.net-stored.cost,25800);
    assert.equal(stored.discount,24000);
    assert.equal((await Product.findById(discounted._id)).quantity,1000);
    await cashierClient.post('/api/v1/admin/sales').send(body).expect(200);
    await cashierClient.post('/api/v1/admin/sales').send({...body,key:randomUUID()}).expect(409);
    const archive=await cashierClient.get('/api/v1/admin/requests/history').query({q:ticket.code,status:'completed'}).expect(200);
    assert.equal(archive.body.items[0].sale,sold._id);
    await guestClient.get('/api/v1/admin/requests/item/'+before._id).expect(401);
  });
  await t.test('Owner branding and store feedback, authorized inbox and safe public settings',async()=>{
    const branding=(await ownerClient.get('/api/v1/admin/store-branding').expect(200)).body;
    assert.equal(branding.developerName,"Anurag Code's");
    await cashierClient.put('/api/v1/admin/store-branding').send(branding).expect(403);
    await ownerClient.put('/api/v1/admin/store-branding').send({...branding,maps:'javascript:void(0)'}).expect(400);
    await ownerClient.put('/api/v1/admin/store-branding').send({...branding,tagline:'Browser fixture tagline',email:'public@integration.test',policies:{...branding.policies,faq:'Approved fixture policy.'}}).expect(200);
    const settings=(await request.get('/api/v1/settings').expect(200)).body;
    assert.equal(settings.branding.email,'public@integration.test');
    assert.notEqual(settings.branding.email,credentials.email);
    const defaults=(await ownerClient.get('/api/v1/admin/notification-defaults').expect(200)).body;
    await cashierClient.put('/api/v1/admin/notification-defaults').send(defaults).expect(403);
    await ownerClient.put('/api/v1/admin/notification-defaults').send({...defaults,sound:true,volume:31,desktopAllowed:true}).expect(200);
    await cashierClient.put('/api/v1/admin/notifications/preferences').send({volume:12,vibration:true,quietStart:'22:00',quietEnd:'07:00'}).expect(200);
    const session=(await cashierClient.get('/api/v1/auth/session').set('X-Store-Portal','staff').expect(200)).body;
    assert.equal(session.notifications.volume,12);
    assert.equal((await request.get('/api/v1/settings')).body.notificationDefaults.volume,31);
    const ownerInbox=(await ownerClient.get('/api/v1/admin/notifications').expect(200)).body;
    const cashierInbox=(await cashierClient.get('/api/v1/admin/notifications').expect(200)).body;
    assert.ok(ownerInbox.items.some(item=>item.kind==='refund'));
    assert.ok(!cashierInbox.items.some(item=>item.kind==='refund'));
    const alert=ownerInbox.items.find(item=>item.kind==='shopping-request');
    assert.ok(alert.requestCode&&alert.productCount);
    await ownerClient.post('/api/v1/admin/notifications/read').send({id:alert._id}).expect(204);
    assert.ok((await ownerClient.get('/api/v1/admin/notifications')).body.items.find(item=>item._id===alert._id).read);
  });

  await t.test('guest settings, private contact snapshots and checkout after disabling shopping',async()=>{
    const pathToSettings='/api/v1/admin/customer-shopping-controls';
    const initial=(await ownerClient.get(pathToSettings).expect(200)).body;
    assert.equal(initial.loginReminderSeconds,5);
    await cashierClient.put(pathToSettings).send(initial).expect(403);
    const save=async values=>ownerClient.put(pathToSettings).send({...initial,...values}).expect(200);
    const example=(await ownerClient.post('/api/v1/admin/products').send({
      sku:'GUEST-SHOPPING',name:'Guest order kettle',category:category._id,unit:'piece',price:12900,mrp:14900,pricingMode:'selling',
      purchasePrice:7000,opening:{quantity:2000},
    }).expect(201)).body;
    const items=[{product:example._id,quantity:1000}];
    const submit=contact=>request.post('/api/v1/catalog/requests').send({items,contact});
    await save({shoppingEnabled:false,guestShopping:true,shoppingBag:true});
    await request.get('/api/v1/catalog/products/'+example._id).expect(200);
    await request.post('/api/v1/catalog/bag/validate').send({items}).expect(403);
    await submit({name:'Counter Guest'}).expect(403);
    await save({shoppingEnabled:true,guestShopping:false,shoppingBag:true});
    await request.post('/api/v1/catalog/bag/validate').send({items}).expect(401);
    await submit({name:'Counter Guest'}).expect(401);
    await guestClient.post('/api/v1/catalog/bag/validate').send({items}).expect(204);
    await save({shoppingEnabled:true,guestShopping:true,shoppingBag:false});
    await request.post('/api/v1/catalog/bag/validate').send({items}).expect(403);
    await submit({name:'Counter Guest'}).expect(403);
    await save({shoppingEnabled:true,guestShopping:true,shoppingBag:true,qrCheckout:true,requireGuestMobile:true,loginReminder:true});
    await request.post('/api/v1/catalog/bag/validate').send({items}).expect(204);
    await submit(undefined).expect(422);
    await submit({name:'Counter Guest'}).expect(422);
    await submit({name:'Counter Guest',mobile:'1122334455'}).expect(422);
    const response=(await submit({name:'Counter Guest',mobile:'+91 98765-43210'}).expect(201)).body;
    assert.match(response.qr,/^data:image/);
    assert.equal(response.estimatedTotal,12900);
    assert.equal(response.contact,undefined);
    assert.equal(response.mobile,undefined);
    assert.ok(response.createdAt);
    const notice=(await cashierClient.get('/api/v1/admin/notifications').expect(200)).body.items.find(item=>item.requestCode===response.code);
    assert.equal(notice.customerName,'Counter Guest');assert.equal(notice.customerKind,'guest');
    assert.match(notice.maskedMobile,/3210$/);assert.ok(!JSON.stringify(notice).includes('9876543210'));
    const stored=await ShoppingRequest.findOne({code:response.code}).lean();
    assert.equal(stored.contact.name,'Counter Guest');
    assert.equal(stored.contact.mobile,'9876543210');
    assert.equal(stored.contact.kind,'guest');
    assert.equal(stored.items[0].quotedSavings,2000);
    assert.equal((await Product.findById(example._id)).quantity,2000);
    const publicPass=(await request.get('/api/v1/catalog/requests/'+response.code).expect(200)).body;
    assert.equal(publicPass.contact,undefined);
    await guestClient.get('/api/v1/admin/requests?q=9876543210').expect(401);
    for(const q of ['Counter Guest','+91 9876543210']){
      const found=(await cashierClient.get('/api/v1/admin/requests').query({q}).expect(200)).body;
      assert.equal(found[0].contact.mobile,'9876543210');
      assert.equal(found[0].code,response.code);
    }
    await save({shoppingEnabled:false});
    const loaded=(await cashierClient.post('/api/v1/admin/requests/'+stored._id+'/process').send({}).expect(200)).body;
    assert.equal(loaded.status,'processing');
    assert.equal(loaded.items[0].productDetails.stock.base,2000);
    const details={key:randomUUID(),request:String(stored._id),quote:loaded.quote,items,payments:[{method:'cash',amount:12900}]};
    await cashierClient.post('/api/v1/admin/sales').send(details).expect(201);
    await cashierClient.post('/api/v1/admin/sales').send({...details,key:randomUUID()}).expect(409);
    assert.equal((await Product.findById(example._id)).quantity,1000);
    assert.equal((await request.get('/api/v1/catalog/requests/'+response.code).expect(200)).body.status,'completed');
  });

  await t.test('GridFS keeps published media and protected originals available across app instances',async()=>{
    const hosted={...config,MEDIA_STORAGE:'gridfs'};
    const setup=createApp(hosted);
    const staff=(method,endpoint)=>supertest(setup)[method]('/api/v1/admin'+endpoint).set('Cookie',ownerCookie).set('X-Store-Portal','staff');
    const png=await sharp({create:{width:32,height:24,channels:3,background:'#afa08c'}}).png().toBuffer();
    const photo=(await staff('post','/uploads').attach('image',png,'fixture.png').expect(201)).body;
    const modelBytes=await readFile(new URL('../../Frontend/public/media/models/bucket.glb',import.meta.url));
    const uploaded=(await staff('post','/uploads/model').attach('model',modelBytes,'fixture.glb').expect(201)).body;
    const second=supertest(createApp(hosted));
    await second.get(photo.path).expect(200).expect('Content-Type','image/webp').expect('Cache-Control',/max-age/);
    await second.head(photo.thumbnail).expect(200);
    const served=await second.get(uploaded.path).buffer(true).parse((res,callback)=>{
      const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>callback(null,Buffer.concat(chunks)));
    }).expect(200).expect('Content-Type','model/gltf-binary');
    assert.deepEqual(served.body,modelBytes);
    const original='/api/v1/admin/uploads/original?path='+encodeURIComponent(photo.path);
    await second.get(original).expect(401);
    const source=await second.get(original).set('Cookie',ownerCookie).expect(200).expect('Cache-Control','private, no-store');
    assert.deepEqual(source.body,png);
    await second.get('/uploads/.original-photos/'+photo.path.split('/').pop()).expect(404);
    await second.get('/uploads/nonexistent.webp').expect(404);
    const collection=mongoose.connection.db.collection('retailMedia.files');
    assert.ok(await collection.findOne({filename:photo.path.split('/').pop()}));
    const product=(await staff('post','/products').send({name:'Durable fixture',sku:'GRIDFS-FIXTURE',category:category._id,unit:'piece',price:1000,images:[photo.path]}).expect(201)).body;
    const engine={timeout:6000,generate:async ({inputs,output})=>{
      assert.deepEqual(await readFile(inputs[0]),png);
      await copyFile(new URL('../../Frontend/public/media/models/bucket.glb',import.meta.url),output);
    }};
    setup.set('generation',engine);
    const queued=(await staff('post','/3d-jobs').send({product:product._id,photos:[photo.path]}).expect(202)).body;
    assert.equal(await workGeneration(engine,testUploads,undefined,undefined,setup.get('media')),true);
    await second.get('/api/v1/admin/3d-jobs/'+queued.id+'/preview').expect(401);
    await second.get('/api/v1/admin/3d-jobs/'+queued.id+'/preview').set('Cookie',ownerCookie).expect(200).expect('Cache-Control','private, no-store');
    await second.post('/api/v1/admin/3d-jobs/'+queued.id+'/publish').set('Cookie',ownerCookie).send({}).expect(200);
    const published=(await Product.findById(product._id)).modelPath;
    await second.get(published).expect(200).expect('Cache-Control','no-store');
    await second.post('/api/v1/admin/3d-jobs/'+queued.id+'/remove').set('Cookie',ownerCookie).send({}).expect(200);
    await second.get(published).expect(404);
  });

  await t.test('paid and consented WhatsApp invoices use the same PDF and signed status events',async()=>{
    const product=(await ownerClient.post('/api/v1/admin/products').send({
      sku:'WA-INVOICE',name:'Invoice test mug',category:category._id,unit:'piece',price:3600,opening:{quantity:5000},
    }).expect(201)).body;
    assert.equal((await ownerClient.get('/api/v1/admin/whatsapp-billing').expect(200)).body.configured,false);
    const configReady={...config,WHATSAPP_PHONE_NUMBER_ID:'1001',WHATSAPP_GRAPH_VERSION:'v27.0',WHATSAPP_ACCESS_TOKEN:'fixture-token',
      WHATSAPP_APP_SECRET:'fixture-signature',WHATSAPP_VERIFY_TOKEN:'fixture-verify-token',WHATSAPP_TEST_RECIPIENT:'+919876543210'};
    const api=supertest(createApp(configReady));
    const staff=(method,path)=>api[method]('/api/v1'+path).set('Cookie',ownerCookie).set('X-Store-Portal','staff');
    const cloudPrefs={pdf:true,retry:true,english:'paid_invoice',hindi:'paid_invoice_hi'};
    const mode=value=>staff('put','/admin/whatsapp-billing').send({...cloudPrefs,mode:value}).expect(200);
    await StoreSettings.updateOne({key:'store'},{$set:{whatsappBilling:{...cloudPrefs,automatic:true}}});
    assert.deepEqual((await staff('get','/admin/whatsapp-billing/availability').expect(200)).body,{mode:'free',configured:true});
    await staff('post','/admin/whatsapp-billing/test-connection').send({}).expect(409);
    await mode('cloud');
    assert.ok(!JSON.stringify((await staff('get','/admin/whatsapp-billing').expect(200)).body).includes('fixture-token'));
    const submit=(target,overrides={})=>target.send({key:randomUUID(),items:[{product:product._id,quantity:1000}],
      payments:[{method:'upi',amount:3600}],buyer:{name:'Consent Shopper',mobile:'+91 98765 43210'},...overrides});
    await mode('free');
    const free=(await submit(staff('post','/admin/sales'),{whatsappConsent:true}).expect(201)).body;
    assert.equal(free.delivery.mode,'free');assert.equal(free.delivery.status,'not-requested');
    assert.equal((await Sale.findById(free._id)).whatsapp,undefined);
    await staff('post','/admin/sales/'+free._id+'/whatsapp').send({consent:true}).expect(409);
    await staff('post','/admin/whatsapp-billing/test-invoice').send({number:free.number}).expect(409);
    await staff('get','/admin/sales/'+free._id+'/invoice.pdf').expect(200).expect('Content-Type',/application\/pdf/);
    await mode('disabled');
    assert.equal((await staff('get','/admin/sales/'+free._id).expect(200)).body.delivery.mode,'disabled');
    await staff('post','/admin/whatsapp-billing/test-connection').send({}).expect(409);
    await mode('cloud');
    const missing=(await submit(ownerClient.post('/api/v1/admin/sales'),{whatsappConsent:true}).expect(201)).body;
    assert.equal(missing.delivery.status,'not-configured');assert.equal(missing.delivery.consent,true);
    const declined=(await submit(staff('post','/admin/sales')).expect(201)).body;
    assert.equal(declined.delivery.status,'not-requested');
    await staff('post','/admin/sales/'+declined._id+'/whatsapp').send({}).expect(422);
    await api.post('/api/v1/admin/sales/'+declined._id+'/whatsapp').send({consent:true}).expect(401);
    const sale=(await submit(staff('post','/admin/sales'),{whatsappConsent:true}).expect(201)).body;
    assert.equal(sale.delivery.status,'pending');
    const paid=(await staff('get','/admin/notifications').expect(200)).body.items.find(row=>row.invoiceNumber===sale.number);
    assert.match(paid.message,/Consent Shopper.*36.*UPI/);
    const pdf=await staff('get','/admin/sales/'+sale._id+'/invoice.pdf').expect(200).expect('Content-Type',/application\/pdf/);
    assert.ok(pdf.body.subarray(0,5).equals(Buffer.from('%PDF-')));
    const notices=[];
    const relay={to:()=>({emit:(kind,event)=>notices.push([kind,event])})};
    const calls=[];
    let failMedia=true;
    const mock=metaClient(configReady,async(url,options)=>{
      calls.push([url,options.body]);
      if(url.endsWith('/media')){
        if(failMedia){failMedia=false;return Response.json({error:{code:1}},{status:503});}
        const file=options.body.get('file');
        assert.equal(file.name,sale.number+'.pdf');
        assert.equal(Buffer.from(await file.arrayBuffer()).subarray(0,5).toString(),'%PDF-');
        return Response.json({id:'fixture-media'});
      }
      const payload=JSON.parse(options.body);
      assert.equal(payload.to,'919876543210');
      assert.equal(payload.template.name,'paid_invoice');
      assert.equal(payload.template.components[0].parameters[0].document.id,'fixture-media');
      assert.deepEqual(payload.template.components[1].parameters.map(row=>row.text),['Consent Shopper',sale.invoice.name,sale.number,'₹36.00','UPI']);
      return Response.json({messages:[{id:'fixture-message'}]});
    });
    const now=new Date();
    assert.equal(await processInvoiceDelivery(configReady,relay,mock,now),true);
    assert.equal((await Sale.findById(sale._id)).whatsapp.status,'pending');
    assert.equal(await processInvoiceDelivery(configReady,relay,mock,now),false);
    const later=new Date(+now+31000);
    await mode('free');
    assert.equal(await processInvoiceDelivery(configReady,relay,mock,later),false);
    await mode('disabled');
    assert.equal(await processInvoiceDelivery(configReady,relay,mock,later),false);
    assert.equal(calls.length,1);
    await mode('cloud');
    const beforePause=[];
    assert.equal(await processInvoiceDelivery(configReady,relay,async edge=>{
      beforePause.push(edge);
      await mode('free');
      return {id:'paused-media'};
    },later),false);
    assert.deepEqual(beforePause,['/media']);
    assert.equal((await Sale.findById(sale._id)).whatsapp.status,'pending');
    await mode('cloud');
    await Promise.all([processInvoiceDelivery(configReady,relay,mock,new Date(+now+31000)),processInvoiceDelivery(configReady,relay,mock,new Date(+now+31000))]);
    assert.equal(calls.filter(([url])=>url.endsWith('/messages')).length,1);
    assert.equal((await Sale.findById(sale._id)).whatsapp.status,'sent');
    assert.equal((await Product.findById(product._id)).quantity,1000);
    const callback='/api/v1/webhooks/whatsapp';
    await api.get(callback).query({'hub.mode':'subscribe','hub.verify_token':configReady.WHATSAPP_VERIFY_TOKEN,'hub.challenge':'1234'}).expect(200,'1234');
    const report=(status,signed=true,sender='1001')=>{
      const body=JSON.stringify({object:'whatsapp_business_account',entry:[{changes:[{field:'messages',value:{
        metadata:{phone_number_id:sender},statuses:[{id:'fixture-message',status}],
      }}]}]});
      const digest=createHmac('sha256',configReady.WHATSAPP_APP_SECRET).update(body).digest('hex');
      return api.post(callback).set('Content-Type','application/json').set('X-Hub-Signature-256',signed?'sha256='+digest:'sha256=invalid').send(body);
    };
    await report('delivered',false).expect(403);
    await report('delivered',true,'other').expect(200);
    assert.equal((await Sale.findById(sale._id)).whatsapp.status,'sent');
    await report('delivered').expect(200);await report('delivered').expect(200);await report('read').expect(200);await report('sent').expect(200);
    assert.equal((await Sale.findById(sale._id)).whatsapp.status,'read');
    const inbox=(await staff('get','/admin/notifications').expect(200)).body.items;
    assert.equal(inbox.filter(row=>row.kind==='whatsapp-delivery'&&row.invoiceNumber===sale.number).length,1);
    await staff('post','/admin/sales/'+sale._id+'/whatsapp').send({}).expect(202);
    await processInvoiceDelivery(configReady,relay,async(edge)=>{if(edge==='/media')return {id:'fixture-media'};throw new Error('fixture network');},new Date(Date.now()+100));
    assert.equal((await Sale.findById(sale._id)).whatsapp.status,'failed');
    assert.equal((await Product.findById(product._id)).quantity,1000);
    assert.equal(await Sale.countDocuments({number:sale.number}),1);
    assert.equal(await Sale.countDocuments({number:free.number}),1);
  });

});

test('customer records survive edits, archive, returns and restore with private manager fields', {timeout:60000}, async()=>{
  const staff=async(client,body)=>client.post('/api/v1/auth/login').send({...body,portal:'staff'}).expect(200);
  await staff(ownerClient,credentials);
  await staff(cashierClient,cashier);
  await guestClient.post('/api/v1/auth/login').send({email:guest.email,password:guest.password,portal:'kiosk'}).expect(200);
  const existing=(await ownerClient.get('/api/v1/admin/customers').query({q:guest.email}).expect(200)).body.items[0];
  assert.equal(existing.source,'website');
  assert.equal(existing.registered,true);

  const payload={name:'Counter Customer',phone:'09800330000',email:'counter-test@integration.test',address:'24 Market Street',notes:'Private staff note'};
  const created=await ownerClient.post('/api/v1/admin/customers').send(payload).expect(201);
  const id=created.body._id;
  const person='/api/v1/admin/customers/'+id;
  assert.equal(created.body.phone,'+919800330000');
  assert.equal(created.body.source,'in-store');
  assert.equal(created.body.registered,false);
  assert.equal((await Customer.findById(id).select('+notes')).notes,payload.notes);
  await ownerClient.post('/api/v1/admin/customers').send({...payload,phone:'+91 98003-30000',email:'alternate@integration.test'}).expect(409);
  await ownerClient.post('/api/v1/admin/customers').send({...payload,phone:'9800330002',source:'website'}).expect(400);
  assert.equal((await ownerClient.get('/api/v1/admin/customers').query({q:'9800330000',limit:1}).expect(200)).body.items[0]._id,id);

  const race=await Promise.all(['+(91) 98003 30008','09800330008'].map(phone=>
    ownerClient.post('/api/v1/admin/customers').send({name:'Concurrent Counter Customer',phone})));
  assert.deepEqual(race.map(result=>result.status).sort(),[201,409]);
  const legacy=await Customer.collection.insertOne({name:'Legacy Customer',phone:'09800330009',createdAt:new Date()});
  assert.equal((await ownerClient.get('/api/v1/admin/customers/'+legacy.insertedId).expect(200)).body.source,'legacy');
  await ownerClient.post('/api/v1/admin/customers').send({name:'Duplicate legacy phone',phone:'+91 98003 30009'}).expect(409);

  await ownerClient.patch(person).send({name:'Updated Counter Customer',address:'52 Market Street',notes:'Updated internal note'}).expect(200);
  const updated=(await ownerClient.get(person).expect(200)).body;
  assert.equal(updated.name,'Updated Counter Customer');
  assert.equal(updated.address,'52 Market Street');
  assert.equal(updated.notes,'Updated internal note');
  assert.ok(!('phoneKey' in updated)&&!('emailKey' in updated));
  assert.ok(!('notes' in (await cashierClient.get(person).expect(200)).body));
  assert.ok(!('notes' in (await ownerClient.get('/api/v1/admin/customers').query({q:payload.email}).expect(200)).body.items[0]));
  await cashierClient.patch(person).send({notes:'Forbidden'}).expect(403);
  await cashierClient.patch(person+'/status').send({status:'archived'}).expect(403);
  await guestClient.get(person).expect(401);
  const own='/api/v1/admin/customers/'+existing._id;
  await ownerClient.patch(own).send({notes:'Manager-only registered note'}).expect(200);
  await ownerClient.patch(own+'/status').send({status:'archived'}).expect(200);
  const account=(await guestClient.get('/api/v1/customer/account').expect(200)).body;
  assert.equal(account.name,guest.name);
  assert.ok(!('notes' in account)&&!JSON.stringify(account).includes('Manager-only'));
  await ownerClient.patch(own+'/status').send({status:'active'}).expect(200);

  const fixture=(await ownerClient.post('/api/v1/admin/categories').send({name:'Customer Ledger Demo',slug:'ledger-demo'}).expect(201)).body;
  const item=(await ownerClient.post('/api/v1/admin/products').send({
    name:'Ledger Demo Stock',sku:'LEDGER-DEMO',category:fixture._id,unit:'piece',price:8500,purchasePrice:2000,opening:{quantity:4000},
  }).expect(201)).body;
  const checkout={key:randomUUID(),customer:id,items:[{product:item._id,quantity:1000}],payments:[{method:'cash',amount:8500}]};
  const sale=(await ownerClient.post('/api/v1/admin/sales').send(checkout).expect(201)).body;
  await ownerClient.post('/api/v1/admin/sales').send(checkout).expect(200);
  assert.equal((await Product.findById(item._id)).quantity,3000);
  await ownerClient.patch(person+'/status').send({status:'archived'}).expect(200);
  assert.ok(!(await ownerClient.get('/api/v1/admin/customers').expect(200)).body.some(row=>row._id===id));
  const archived=(await ownerClient.get('/api/v1/admin/customers').query({status:'archived',q:'Updated Counter'}).expect(200)).body.items[0];
  assert.equal(archived._id,id);
  assert.equal(archived.purchaseCount,1);
  await ownerClient.post('/api/v1/admin/sales').send({...checkout,key:randomUUID()}).expect(422);
  assert.equal((await Product.findById(item._id)).quantity,3000);
  const ledger=(await ownerClient.get(person+'/ledger').query({page:1,limit:1}).expect(200)).body;
  assert.equal(ledger.statistics.purchaseCount,1);
  assert.equal(ledger.statistics.currencies[0].net,8500);
  assert.equal(ledger.sales[0].number,sale.number);
  assert.equal(ledger.sales[0].buyer.name,'Updated Counter Customer');
  await ownerClient.get('/api/v1/admin/sales/'+sale._id+'/invoice.pdf').expect('Content-Type',/application\/pdf/).expect(200);

  const refund={key:randomUUID(),method:'cash',reason:'Counter refund recorded',items:[{index:0,quantity:1000}]};
  await ownerClient.post('/api/v1/admin/sales/'+sale._id+'/refunds').send(refund).expect(201);
  await ownerClient.post('/api/v1/admin/sales/'+sale._id+'/refunds').send(refund).expect(200);
  assert.equal((await Product.findById(item._id)).quantity,4000);
  const returned=(await ownerClient.get(person+'/ledger').expect(200)).body.statistics;
  assert.equal(returned.purchaseCount,1);
  assert.equal(returned.currencies[0].net,0);
  assert.equal(returned.currencies[0].refunded,8500);
  await ownerClient.patch(person+'/status').send({status:'active'}).expect(200);
  assert.equal((await ownerClient.get(person).expect(200)).body.status,'active');
  assert.equal(await AuditLog.countDocuments({entity:'customer',target:id,action:{$in:['archive','restore']}}),2);

  const saleStore=await StoreSettings.findOne({key:'store'}).lean();
  await StoreSettings.updateOne({key:'store'},{$set:{'customerExperience.mode':'shopping','customerExperience.shoppingBag':true,'customerExperience.prices':true}});
  try {
    const request=(await guestClient.post('/api/v1/catalog/requests').send({items:[{product:item._id,quantity:1000}]}).expect(201)).body;
    const stored=await ShoppingRequest.findOne({code:request.code}).lean();
    assert.equal(String(stored.customer),existing._id);
    const data={key:randomUUID(),request:String(stored._id),items:[{product:item._id,quantity:1000}],payments:[{method:'cash',amount:8500}]};
    await ownerClient.post('/api/v1/admin/sales').send({...data,customer:id}).expect(409);
    const linked=(await ownerClient.post('/api/v1/admin/sales').send(data).expect(201)).body;
    assert.equal(linked.customer,existing._id);
    assert.equal(linked.requestCode,request.code);
    await ownerClient.post('/api/v1/admin/sales').send({...data,key:randomUUID()}).expect(409);
  } finally {await StoreSettings.updateOne({key:'store'},{$set:{customerExperience:saleStore.customerExperience}});}
});

test('ranked catalogue reaches old products beyond the former cap and hides inactive branches', {timeout:60000}, async()=>{
  const original=await StoreSettings.findOne({key:'store'}).lean();
  await StoreSettings.updateOne({key:'store'},{$set:{'customerExperience.prices':false,'customerExperience.stockDisplay':'show'}});
  try{
    const addCategory=(data)=>ownerClient.post('/api/v1/admin/categories').send(data).expect(201).then(response=>response.body);
    const parent=await addCategory({name:'Pantry Test',slug:'pantry-test'});
    const child=await addCategory({name:'Natural Sweeteners Test',slug:'natural-sweeteners-test',parent:parent._id});
    const empty=await addCategory({name:'Empty but visible',slug:'empty-visible'});
    const hidden=await addCategory({name:'Hidden Parent',slug:'hidden-parent',active:false});
    const excludedChild=await addCategory({name:'Hidden Child',slug:'hidden-child',parent:hidden._id});
    const old=await Product.create({sku:'SEARCH-OLD',name:'Pure Cane Sugar',nameHi:'चीनी',brand:'Pantry Gold',
      tags:['baking staple'],searchKeywords:['grainsweet'],description:'Granulated natural ingredient',category:parent._id,subcategory:child._id,unit:'piece',price:5400,purchasePrice:1200,createdAt:new Date('2020-01-01')});
    await Product.create({sku:'SEARCH-DISABLED',name:'Pure Cane Sugar',category:hidden._id,subcategory:excludedChild._id,unit:'piece',price:100});
    await Product.create({sku:'SEARCH-ARCHIVED',name:'Pure Cane Sugar',category:parent._id,unit:'piece',price:100,status:'archived'});
    await Product.insertMany(Array.from({length:2050},(_,index)=>({
      sku:'SEARCH-PAGE-'+index,name:'Pantry Jar '+index,category:parent._id,unit:'piece',price:100,
    })));
    const publicCategories=(await request.get('/api/v1/catalog/categories').expect(200)).body;
    assert.ok(publicCategories.some(row=>row._id===empty._id));
    assert.ok(publicCategories.some(row=>row._id===child._id));
    assert.ok(!publicCategories.some(row=>row._id===hidden._id||row._id===excludedChild._id));
    for(const q of ['pure cane','sugr','cheeni','चीनी','Pantry Gold','natural sweeteners test','grainsweet','Granulated natural ingredient','SEARCH-OLD']){
      const {body}=await request.get('/api/v1/catalog/products').query({category:parent._id,q,limit:8}).expect(200);
      assert.equal(body.items[0]?._id,old.id,q);
      assert.ok(!('purchasePrice' in body.items[0])&&!('price' in body.items[0]));
      assert.ok(body.items.every(row=>row.sku!=='SEARCH-DISABLED'&&row.sku!=='SEARCH-ARCHIVED'));
    }
    const paged=await request.get('/api/v1/catalog/products').query({q:'Pantry Jar',category:parent._id,limit:10,page:2}).expect(200);
    assert.equal(paged.body.total,2050);
    assert.equal(paged.body.items.length,10);
    const long=(await request.get('/api/v1/catalog/products').query({q:'x'.repeat(141)}));
    assert.equal(long.status,400);
    await ownerClient.put('/api/v1/admin/categories/'+child._id).send({name:'Renamed Pantry Child',slug:'natural-sweeteners-test',parent:parent._id}).expect(200);
    assert.ok((await request.get('/api/v1/catalog/categories').expect(200)).body.some(row=>row.name==='Renamed Pantry Child'));
    await ownerClient.delete('/api/v1/admin/categories/'+parent._id).send({}).expect(204);
    assert.ok(!(await request.get('/api/v1/catalog/categories').expect(200)).body.some(row=>row._id===child._id));
    assert.equal((await request.get('/api/v1/catalog/products').query({category:parent._id,q:'cheeni'}).expect(200)).body.total,0);
  } finally {await StoreSettings.updateOne({key:'store'},{$set:{customerExperience:original.customerExperience}});}
});


test('mobile sign-in requires an existing number and explicit registration isolates invoices', {timeout:60000}, async () => {
  const root='/api/v1';
  const owner=supertest.agent(server), shopper=supertest.agent(server), stranger=supertest.agent(server);
  const guestBrowser=supertest.agent(server);
  const settings=await StoreSettings.findOne({key:'store'}).lean();
  const login=root+'/customer/sign-in';
  const register=root+'/customer/register';
  await owner.post(root+'/auth/login').send({...credentials,portal:'staff'}).expect(200);
  await StoreSettings.updateOne({key:'store'},{$set:{customerExperience:{...experienceDefaults,mode:'shopping',qrCheckout:true,guestBrowsing:true,guestShopping:true,registration:true},taxEnabled:false}});
  try {
    const phone='9891267301';
    const signIn=async(browser,number,name)=>(await browser.post(login).send({phone:number,name}).expect(200)).body;
    await shopper.post(login).send({phone:'invalid',name:'New Shopper'}).expect(422);
    await shopper.post(login).send({phone,name:''}).expect(400);
    await shopper.post(login).send({phone,name:'New Shopper'}).expect(404).expect(({body,headers})=>{
      assert.match(body.message,/Customer not found/);
      assert.equal(headers['set-cookie'],undefined);
    });
    assert.equal(await Customer.countDocuments({phone:'+91'+phone}),0);
    const registration=await shopper.post(register).send({phone,name:'New Shopper'}).expect(201);
    const account=registration.body;
    const deviceCookie=registration.headers['set-cookie'].find(cookie=>cookie.startsWith('smartmart_bill_device=')).split(';')[0];
    assert.match(registration.headers['set-cookie'].find(cookie=>cookie.startsWith('smartmart_bill_device=')),/HttpOnly/);
    const returningBrowser=supertest.agent(server);
    const returning=await signIn(returningBrowser,'+91 98912 67301','Returning Shopper');
    await stranger.post(register).send({phone:'9891267399',name:'Other Customer'}).expect(201);
    await request.post(register).send({phone:'+91 98912 67301',name:'Duplicate Name'}).expect(409);
    const concurrent=await Promise.all([1,2].map(()=>request.post(register).send({phone:'9891267312',name:'Concurrent Shopper'})));
    assert.deepEqual(concurrent.map(response=>response.status).sort(),[201,409]);
    assert.equal(await Customer.countDocuments({phone:'+919891267312'}),1);
    assert.equal(account.shoppingOnly,true);
    assert.equal(account.email,undefined);
    assert.equal(returning._id,account._id);
    assert.equal(await Customer.countDocuments({phone:'+91'+phone}),1);
    assert.deepEqual((await shopper.get(root+'/customer/request-contact').expect(200)).body,{name:'New Shopper',mobile:'+91'+phone});
    const initialName=(await Customer.findOne({user:account._id})).name;
    await shopper.get(root+'/admin/sales').expect(401);
    await shopper.get(root+'/customer/profile').expect(403);
    await shopper.put(root+'/customer/account').send({name:'Unauthorised edit'}).expect(403);
    assert.deepEqual((await shopper.get(root+'/customer/account').expect(200)).body,{name:'New Shopper',phone:'+91'+phone});
    assert.equal((await shopper.get(root+'/auth/session').set('X-Store-Portal','customer').expect(200)).body.shoppingOnly,true);

    const oldPhone='9891267303';
    const legacy=await Customer.create({name:'Legacy Counter Shopper',phone:'098912 67303',email:'private-counter@example.test',notes:'Private note'});
    const legacyBrowser=supertest.agent(server);
    const converted=await signIn(legacyBrowser,oldPhone,'Different Name');
    assert.equal(String((await Customer.findOne({user:converted._id}))._id),legacy.id);
    assert.equal(await Customer.countDocuments({phone:'098912 67303'}),1);
    assert.deepEqual((await legacyBrowser.get(root+'/customer/account').expect(200)).body,{name:'Different Name',phone:'+91'+oldPhone});
    assert.equal((await Customer.findById(legacy.id)).name,'Legacy Counter Shopper');
    await StoreSettings.updateOne({key:'store'},{$set:{'customerExperience.registration':false}});
    await request.post(register).send({phone:'9891267311',name:'Registration Closed'}).expect(403);
    await request.post(login).send({phone:'9891267311',name:'Registration Closed'}).expect(404);
    await signIn(legacyBrowser,oldPhone,'Different Name');
    await StoreSettings.updateOne({key:'store'},{$set:{'customerExperience.registration':true}});

    const category=(await owner.post(root+'/admin/categories').send({name:'Invoice Demo Category',slug:'invoice-demo'}).expect(201)).body;
    const product=(await owner.post(root+'/admin/products').send({name:'Invoice Demo Flour',sku:'INVOICE-DEMO',category:category._id,unit:'piece',price:10000,purchasePrice:1900,opening:{quantity:5000}}).expect(201)).body;
    const counts=await Promise.all([Sale.countDocuments(),Payment.countDocuments()]);
    const make=async (browser,name)=> (await browser.post(root+'/catalog/requests').send({items:[{product:product._id,quantity:1000}],contact:{name}}).expect(201)).body;
    const personal=await make(shopper,'Ignored Name'), temporary=await make(guestBrowser,'Guest Shopper');
    const pathFor=ticket=>root+'/catalog/requests/'+ticket.code;
    const access=ticket=>({'X-Shopping-Access':ticket.access});
    const pdf=(response)=>assert.match(response.headers['content-type'],/^application\/pdf/);
    await request.get(pathFor(temporary)+'/documents').expect(404);
    await request.get(pathFor(temporary)+'/documents').set(access(personal)).expect(404);
    await stranger.get(pathFor(personal)+'/documents').expect(404);
    await guestBrowser.get(pathFor(temporary)+'/summary.pdf').set(access(temporary)).expect(200).expect(pdf);
    const savedRequest=await ShoppingRequest.findOne({code:personal.code});
    assert.equal(savedRequest.contact.name,'New Shopper');
    assert.equal(savedRequest.contact.mobile,phone);
    assert.equal(savedRequest.customer,undefined);
    await shopper.get(pathFor(personal)+'/summary.pdf').set(access(personal)).expect(200).expect(pdf);
    await guestBrowser.get(pathFor(temporary)+'/invoice.pdf').set(access(temporary)).expect(409);
    assert.deepEqual(await Promise.all([Sale.countDocuments(),Payment.countDocuments()]),counts);
    assert.equal((await Product.findById(product._id)).quantity,5000);
    const pay=async (ticket)=>{
      const {body:counter}=await owner.post(root+'/admin/requests/retrieve').send({code:ticket.code}).expect(200);
      const bill={request:counter._id,quote:counter.quote,key:randomUUID(),items:[{product:product._id,quantity:2000}],payments:[{method:'cash',amount:20000}]};
      const {body:sale}=await owner.post(root+'/admin/sales').send(bill).expect(201);
      assert.equal((await owner.post(root+'/admin/sales').send(bill).expect(200)).body._id,sale._id);
      return sale;
    };
    const ownSale=await pay(personal), guestSale=await pay(temporary);
    assert.equal(ownSale.requestCode,personal.code);
    assert.equal((await Product.findById(product._id)).quantity,1000);
    assert.equal(await Sale.countDocuments(),counts[0]+2);
    assert.equal(await Payment.countDocuments(),counts[1]+2);
    const privateBill=(await guestBrowser.get(pathFor(temporary)+'/documents').set(access(temporary)).expect(200)).body;
    assert.equal(privateBill.invoice.number,guestSale.number);
    assert.equal(privateBill.invoice.items[0].quantity,2000);
    await guestBrowser.get(pathFor(temporary)+'/invoice.pdf').set(access(temporary)).expect(200).expect(pdf);
    await request.get(pathFor(temporary)+'/invoice.pdf').expect(404);
    await owner.get(root+'/admin/sales/'+guestSale._id+'/invoice.pdf').expect(200).expect(pdf);
    const byPhone=(await owner.get(root+'/admin/sales?number='+phone).expect(200)).body;
    assert.ok(byPhone.items.some(row=>row._id===ownSale._id));
    const byInvoice=(await owner.get(root+'/admin/sales?number='+ownSale.number).expect(200)).body;
    assert.deepEqual(byInvoice.items.map(row=>row._id),[ownSale._id]);
    const detail=(await shopper.get(pathFor(personal)+'/documents').set(access(personal)).expect(200)).body.invoice;
    assert.equal(detail.status,'Paid');
    assert.equal(detail.items[0].unitPrice,10000);
    assert.ok(!('cost' in detail.items[0])&&!('buyer' in detail)&&!('actor' in detail));
    await shopper.get(pathFor(personal)+'/invoice.pdf').set(access(personal)).expect(200).expect(pdf);
    await shopper.get(root+'/customer/invoices/'+ownSale._id+'/invoice.pdf').expect(200).expect(pdf);
    await returningBrowser.get(root+'/customer/invoices/'+ownSale._id+'/invoice.pdf').expect(200).expect(pdf);
    await stranger.get(root+'/customer/invoices/'+ownSale._id+'/invoice.pdf').expect(404);
    await stranger.get(root+'/customer/invoices').expect(200,{items:[],total:0,page:1});
    const {body:history}=await shopper.get(root+'/customer/invoices').expect(200);
    assert.deepEqual(history.items.map(row=>row._id),[ownSale._id]);
    const sameBrowser=supertest.agent(server);
    await sameBrowser.post(login).set('Cookie',deviceCookie).send({phone,name:'Same Device'}).expect(200);
    assert.deepEqual((await sameBrowser.get(root+'/customer/invoices').expect(200)).body.items.map(row=>row._id),[ownSale._id]);
    await shopper.post(root+'/auth/logout').set('X-Store-Portal','customer').send({}).expect(204);
    const fresh=supertest.agent(server);
    const restarted=await signIn(fresh,phone,'Do not overwrite');
    assert.equal(restarted._id,account._id);
    assert.equal((await Customer.findOne({user:account._id})).name,initialName);
    await fresh.get(pathFor(personal)+'/invoice.pdf').expect(404);
    assert.deepEqual((await fresh.get(root+'/customer/invoices').expect(200)).body.items.map(row=>row._id),[ownSale._id]);
    await fresh.get(root+'/customer/invoices/'+ownSale._id+'/invoice.pdf').expect(200).expect(pdf);
  } finally {
    await StoreSettings.updateOne({key:'store'},{$set:{customerExperience:settings.customerExperience,taxEnabled:settings.taxEnabled}});
  }
});

test('automatic sequential SGS SKU generation, concurrency, immutability, CSV import/export, and counter persistence', async () => {
    const skuCategory = (await ownerClient.post('/api/v1/admin/categories').send({ name: 'SKU Test Category', slug: 'sku-test-cat' }).expect(201)).body;
    const baseProduct = { name: 'SKU Item', category: skuCategory._id, unit: 'piece', price: 1500 };

    const preview1 = (await ownerClient.get('/api/v1/admin/products/next-sku').expect(200)).body;
    const preview2 = (await ownerClient.get('/api/v1/admin/products/next-sku').expect(200)).body;
    assert.equal(preview1.sku, 'SGS-001');
    assert.equal(preview2.sku, 'SGS-001');

    const first = (await ownerClient.post('/api/v1/admin/products').send(baseProduct).expect(201)).body;
    assert.equal(first.sku, 'SGS-001');

    const second = (await ownerClient.post('/api/v1/admin/products').send({ ...baseProduct, name: 'SKU Item 2', sku: '' }).expect(201)).body;
    assert.equal(second.sku, 'SGS-002');

    const preview3 = (await ownerClient.get('/api/v1/admin/products/next-sku').expect(200)).body;
    assert.equal(preview3.sku, 'SGS-003');

    const concurrent = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        ownerClient.post('/api/v1/admin/products').send({ ...baseProduct, name: 'Concurrent Item ' + index }).expect(201),
      ),
    );
    const concurrentSkus = concurrent.map(response => response.body.sku).sort();
    assert.equal(new Set(concurrentSkus).size, 8);
    assert.deepEqual(concurrentSkus, ['SGS-003', 'SGS-004', 'SGS-005', 'SGS-006', 'SGS-007', 'SGS-008', 'SGS-009', 'SGS-010']);

    await ownerClient.put('/api/v1/admin/products/' + first._id).send({ ...baseProduct, name: 'Updated SKU Item' }).expect(200);
    assert.equal((await Product.findById(first._id)).sku, 'SGS-001');

    await ownerClient.put('/api/v1/admin/products/' + first._id).send({ ...baseProduct, name: 'Tampered SKU Item', sku: 'CUSTOM-999' }).expect(409);
    assert.equal((await Product.findById(first._id)).sku, 'SGS-001');

    const csvInput = [
      'name,category,unit,price',
      `CSV Auto 1,${skuCategory._id},piece,2500`,
      `CSV Auto 2,${skuCategory._id},packet,3500`,
    ].join('\n');
    const imported = (await ownerClient.post('/api/v1/admin/products/import').send({ csv: csvInput }).expect(201)).body;
    assert.equal(imported.imported, 2);
    assert.deepEqual(imported.skus, ['SGS-011', 'SGS-012']);

    const mixedCsv = [
      'sku,name,category,unit,price',
      `,CSV Blank SKU,${skuCategory._id},piece,4500`,
      `MANUAL-CSV-1,CSV Manual SKU,${skuCategory._id},piece,5500`,
    ].join('\n');
    const mixedImported = (await ownerClient.post('/api/v1/admin/products/import').send({ csv: mixedCsv }).expect(201)).body;
    assert.deepEqual(mixedImported.skus, ['SGS-013', 'MANUAL-CSV-1']);

    const exportedCsv = (await ownerClient.get('/api/v1/admin/products.csv').expect(200)).text;
    assert.ok(exportedCsv.includes('SGS-001'));
    assert.ok(exportedCsv.includes('SGS-013'));
    assert.ok(exportedCsv.includes('MANUAL-CSV-1'));

    await Counter.updateOne({ key: 'product-sku' }, { $set: { seq: 998 } });
    const sku999 = (await ownerClient.post('/api/v1/admin/products').send({ ...baseProduct, name: 'Threshold 999' }).expect(201)).body;
    const sku1000 = (await ownerClient.post('/api/v1/admin/products').send({ ...baseProduct, name: 'Threshold 1000' }).expect(201)).body;
    assert.equal(sku999.sku, 'SGS-999');
    assert.equal(sku1000.sku, 'SGS-1000');

    await Product.deleteOne({ _id: sku1000._id });
    await ensureSkuCounter();
    assert.equal((await previewNextSku()).sku, 'SGS-1001');
    const sku1001 = (await ownerClient.post('/api/v1/admin/products').send({ ...baseProduct, name: 'After Restart Check' }).expect(201)).body;
    assert.equal(sku1001.sku, 'SGS-1001');

    const scanned = (await cashierClient.get('/api/v1/admin/products/scan/SGS-999').expect(200)).body;
    assert.equal(scanned._id, sku999._id);
});

test('catalogue stock probes preserve page totals, pack stock and fresh settings', async () => {
  const owner = supertest.agent(server);
  await owner.post('/api/v1/auth/login').send({...credentials,portal:'staff'}).expect(200);
  const current = await StoreSettings.findOne({key:'store'}).lean();
  const api = '/api/v1';
  const category = (await owner.post(api+'/admin/categories').send({name:'Stock Probe Fixture',slug:'stock-probe-fixture'}).expect(201)).body;
  const base = {category:category._id,unit:'piece',pricingMode:'selling',price:1300,mrp:2000,purchasePrice:600,inOffer:true};
  const [empty,stocked,expired] = await Product.create([
    {...base,sku:'PROBE-EMPTY',name:'Probe Citrus A'},
    {...base,sku:'PROBE-STOCKED',name:'Probe Citrus B',sealedPackTracking:true,multiUnitEnabled:true,
      sellingUnits:[{key:'pack',name:'Pack',conversion:4000,price:4600}],variants:[{key:'red',name:'Red',color:'#ff0000'}]},
    {...base,sku:'PROBE-EXPIRED',name:'Probe Citrus C'},
  ]);
  await InventoryBatch.create([
    {product:stocked.id,variant:'red',code:'PROBE-LIVE',quantity:9500,packs:[{unitKey:'pack',count:2}]},
    {product:expired.id,code:'PROBE-EXPIRED',quantity:3000,expiresAt:new Date('2020-01-01')},
  ]);
  const list = (suffix='') => request.get(api+'/catalog/products?category='+category._id+'&sort=name'+suffix).expect(200);
  const detail = api+'/catalog/products/'+stocked.id;
  const setPolicy = (stockDisplay, prices=true) => owner.put(api+'/admin/customer-experience')
    .send({...experienceDefaults,stockDisplay,prices}).expect(200);
  try {
    await setPolicy('last');
    const page = (await list('&limit=1')).body;
    assert.equal(page.total,3);
    assert.deepEqual(page.items.map(row=>row._id),[stocked.id]);
    const row=page.items[0];
    assert.deepEqual(row.stock,{red:9500});
    assert.deepEqual(row.packStock,{red:{loose:1500,packs:{pack:2}}});
    assert.deepEqual((await request.get(detail).expect(200)).body,row);
    assert.deepEqual((await list('&limit=1&page=2')).body.items.map(row=>row._id),[empty.id]);
    assert.deepEqual((await list('&q=Probe%20Citrus&availability=out')).body.items.map(row=>row._id),[empty.id,expired.id]);
    assert.deepEqual((await list('&mode=offers&min=1300&max=1300')).body.items.map(row=>row._id),[stocked.id,empty.id,expired.id]);

    const staffPath=api+'/admin/products?q=Probe%20Citrus&availability=in';
    await request.get(staffPath).expect(401);
    const staff=(await cashierClient.get(staffPath).expect(200)).body;
    assert.equal(staff.total,1);
    assert.equal(staff.items[0]._id,stocked.id);
    assert.equal(Object.hasOwn(staff.items[0],'purchasePrice'),false);

    await setPolicy('show');
    assert.deepEqual((await list('&limit=1')).body.items.map(product=>product._id),[empty.id]);
    await setPolicy('hide',false);
    const hidden=(await request.get(detail).expect(200)).body;
    assert.equal(Object.hasOwn(hidden,'price'),false);
    assert.equal(Object.hasOwn(hidden,'pricing'),false);
    assert.equal((await list('&availability=out')).body.total,0);
    await request.get(api+'/catalog/products/'+expired.id).expect(404);
    await InventoryBatch.updateOne({product:stocked.id},{quantity:0});
    await request.get(detail).expect(404);
    assert.equal((await list()).body.total,0);

    let categoryReads=0;
    mongoose.set('debug',(collection,method)=>{
      if(collection==='categories'&&method==='find') categoryReads++;
    });
    try {
      const results=await Promise.all(Array.from({length:8},()=>publicCategories()));
      assert.ok(results.every(rows=>rows.some(item=>String(item._id)===category._id)));
      assert.equal(categoryReads,1);
    } finally {
      mongoose.set('debug',false);
    }
    await owner.delete(api+'/admin/categories/'+category._id).send({}).expect(204);
    const categories=(await request.get(api+'/catalog/categories').expect(200)).body;
    assert.equal(categories.some(item=>item._id===category._id),false);
  } finally {
    if(current.customerExperience) {
      await StoreSettings.updateOne({key:'store'},{$set:{customerExperience:current.customerExperience}});
    } else {
      await StoreSettings.updateOne({key:'store'},{$unset:{customerExperience:1}});
    }
  }
});

test('multi-unit selling, pack conversion, sealed packs, quantity rules, POS scan, checkout, and refunds', async () => {
  const cat = (await ownerClient.post('/api/v1/admin/categories').send({ name: 'Multi Unit Hair', slug: 'multi-unit-hair' }).expect(201)).body;
  const shampooPayload = {
    name: 'Shampoo Multi Pack',
    category: cat._id,
    unit: 'piece',
    pricingMode: 'selling',
    price: 200,
    purchasePrice: 120,
    tax: 500,
    barcode: '890111100001',
    multiUnitEnabled: true,
    autoPackPricing: true,
    quantityOffersEnabled: true,
    sellingUnits: [
      { key: 'mala', name: 'Mala', conversion: 16000, price: 2500, purchasePrice: 1600, barcode: '890111100016', autoConvert: true, active: true },
      { key: 'box', name: 'Box', conversion: 48000, price: 7000, purchasePrice: 4500, barcode: '890111100048', autoConvert: false, active: true },
    ],
    quantityRules: [
      { key: 'buy2-loose', unitKey: '', minQuantity: 2000, offerType: 'bundle-total', value: 350, repeatable: true, title: '2 pcs for 3.50', active: true },
    ],
    opening: {
      quantity: 5000,
      packs: [{ unitKey: 'mala', count: 10 }],
      batch: 'SH-MIX-01',
    },
  };
  const shampoo = (await ownerClient.post('/api/v1/admin/products').send(shampooPayload).expect(201)).body;
  assert.equal(shampoo.quantity, 165000);
  assert.match(shampoo.sku, /^SGS-\d{3,}$/);

  const scanPiece = (await cashierClient.get('/api/v1/admin/products/scan/890111100001').expect(200)).body;
  assert.equal(scanPiece.scannedUnit, '');
  const scanMala = (await cashierClient.get('/api/v1/admin/products/scan/890111100016').expect(200)).body;
  assert.equal(scanMala.scannedUnit, 'mala');

  await ownerClient.put('/api/v1/admin/customer-experience').send({ ...experienceDefaults, mode: 'shopping', shoppingBag: true, guestShopping: true }).expect(200);
  await guestClient.post('/api/v1/catalog/bag/validate').send({
    items: [
      { product: shampoo._id, sellUnit: 'mala', quantity: 1000 },
      { product: shampoo._id, sellUnit: '', quantity: 3000 },
    ],
  }).expect(204);

  const reqCreated = (await guestClient.post('/api/v1/catalog/requests').send({
    contact: { name: 'Multi Buyer' },
    items: [
      { product: shampoo._id, sellUnit: 'mala', quantity: 1000 },
      { product: shampoo._id, sellUnit: '', quantity: 3000 },
    ],
  }).expect(201)).body;
  // 1 Mala (2500 + 125 GST) + 3 Pieces via 2-for-350 + 200 (550 + 28 GST) = 3203
  assert.equal(reqCreated.estimatedTotal, 3203);

  await ownerClient.put('/api/v1/admin/products/' + shampoo._id).send({
    ...shampooPayload,
    price: 300,
    opening: undefined,
  }).expect(200);
  const retrievedChanged = (await cashierClient.post('/api/v1/admin/requests/retrieve').send({ code: reqCreated.code }).expect(200)).body;
  assert.equal(retrievedChanged.priceChanged, true);

  await ownerClient.put('/api/v1/admin/products/' + shampoo._id).send({
    ...shampooPayload,
    price: 200,
    quantityOffersEnabled: false,
    opening: undefined,
  }).expect(200);

  await StoreSettings.updateOne({ key: 'store' }, { $set: { taxEnabled: false } });
  const mixedSale = (await cashierClient.post('/api/v1/admin/sales').send({
    key: randomUUID(),
    items: [
      { product: shampoo._id, sellUnit: 'mala', quantity: 1000, discount: 0 },
      { product: shampoo._id, sellUnit: '', quantity: 3000, discount: 0 },
    ],
    payments: [{ method: 'cash', amount: 3100 }],
  }).expect(201)).body;
  assert.equal(mixedSale.total, 3100);
  assert.equal(mixedSale.items[0].quantity, 16000);
  assert.equal(mixedSale.items[0].sellQuantity, 1000);
  assert.equal(mixedSale.items[0].sellUnitName, 'Mala');
  assert.equal(mixedSale.items[1].quantity, 3000);
  assert.equal((await Product.findById(shampoo._id)).quantity, 146000);

  await ownerClient.post('/api/v1/admin/sales/' + mixedSale._id + '/refunds').send({
    key: randomUUID(),
    reason: 'Returned 1 Mala',
    method: 'cash',
    items: [{ index: 0, quantity: 16000 }],
  }).expect(201);
  assert.equal((await Product.findById(shampoo._id)).quantity, 162000);

  const invoicePdf = await ownerClient.get('/api/v1/admin/sales/' + mixedSale._id + '/invoice.pdf').expect(200);
  assert.match(invoicePdf.headers['content-type'], /^application\/pdf/);

  await ownerClient.post('/api/v1/admin/sales').send({
    key: randomUUID(),
    items: [{ product: shampoo._id, sellUnit: 'mala', quantity: 1000 }],
    payments: [{ method: 'cash', amount: 100 }],
  }).expect(422);

  const sealed = (await ownerClient.post('/api/v1/admin/products').send({
    name: 'Sealed Shampoo Pouch',
    category: cat._id,
    unit: 'piece',
    pricingMode: 'selling',
    price: 200,
    multiUnitEnabled: true,
    sealedPackTracking: true,
    sellingUnits: [{ key: 'mala', name: 'Mala', conversion: 16000, price: 2500, active: true }],
    opening: { quantity: 20000, batch: 'LOOSE-ONLY' },
  }).expect(201)).body;
  await cashierClient.post('/api/v1/admin/sales').send({
    key: randomUUID(),
    items: [{ product: sealed._id, sellUnit: 'mala', quantity: 1000 }],
    payments: [{ method: 'cash', amount: 2500 }],
  }).expect(409);

  await ownerClient.post('/api/v1/admin/inventory/movement').send({
    product: sealed._id,
    sellUnit: 'mala',
    type: 'stock-in',
    quantity: 1000,
    reason: 'Received 1 sealed mala',
  }).expect(201);
  assert.equal((await Product.findById(sealed._id)).quantity, 36000);

  const [c1, c2] = await Promise.all([
    cashierClient.post('/api/v1/admin/sales').send({
      key: randomUUID(),
      items: [{ product: sealed._id, sellUnit: 'mala', quantity: 1000 }],
      payments: [{ method: 'cash', amount: 2500 }],
    }),
    cashierClient.post('/api/v1/admin/sales').send({
      key: randomUUID(),
      items: [{ product: sealed._id, sellUnit: 'mala', quantity: 1000 }],
      payments: [{ method: 'cash', amount: 2500 }],
    }),
  ]);
  assert.deepEqual([c1.status, c2.status].sort(), [201, 409]);

  await ownerClient.post('/api/v1/admin/inventory/movement').send({
    product: sealed._id,
    sellUnit: 'mala',
    type: 'stock-in',
    quantity: 1000,
    reason: 'Restock 1 sealed mala',
  }).expect(201);
  const beforeOpen = (await Product.findById(sealed._id)).quantity;
  const opened = (await ownerClient.post('/api/v1/admin/inventory/open-pack').send({
    product: sealed._id,
    unitKey: 'mala',
    count: 1,
  }).expect(201)).body;
  assert.equal(opened.totalQuantity, beforeOpen);
  await cashierClient.post('/api/v1/admin/sales').send({
    key: randomUUID(),
    items: [{ product: sealed._id, sellUnit: 'mala', quantity: 1000 }],
    payments: [{ method: 'cash', amount: 2500 }],
  }).expect(409);

  await ownerClient.put('/api/v1/admin/settings').send({
    unitPricing: {
      multiUnitSelling: true,
      autoPackConversion: true,
      autoQuantityOffers: true,
      showPackSavings: true,
      showOfferSuggestions: true,
      customerUnitSelection: true,
    },
  }).expect(200);

  await ownerClient.put('/api/v1/admin/customer-experience').send({ ...experienceDefaults, mode: 'shopping', shoppingBag: true, guestShopping: true }).expect(200);
  const nailPolish = (await ownerClient.post('/api/v1/admin/products').send({
    category: shampoo.category,
    name: 'Matte Nail Paint',
    unit: 'piece',
    price: 12000,
    purchasePrice: 7000,
    tax: 0,
    variants: [
      { key: 'rose-pink', name: 'Rose Pink', color: '#ec4899' },
      { key: 'coral-peach', name: 'Coral Peach', color: '#f97316', price: 14000 },
    ],
    opening: { quantity: 5000, batch: 'SHADE-01' },
  }).expect(201)).body;
  assert.equal(nailPolish.quantity, 5000);

  const shadeTicket = (await guestClient.post('/api/v1/catalog/requests').send({
    contact: { name: 'Shade Buyer' },
    items: [{ product: nailPolish._id, variant: 'rose-pink', quantity: 1000 }],
  }).expect(201)).body;
  assert.equal(shadeTicket.estimatedTotal, 12000);

  const appended = (await guestClient.patch('/api/v1/catalog/requests/' + shadeTicket.code + '/items')
    .set('X-Shopping-Access', shadeTicket.access)
    .send({ items: [{ product: nailPolish._id, variant: 'coral-peach', quantity: 1000 }] })
    .expect(200)).body;
  assert.equal(appended.estimatedTotal, 26000);
  assert.equal(appended.productCount, 2);

  await guestClient.get('/api/v1/catalog/requests/' + shadeTicket.code + '/summary.pdf')
    .set('X-Shopping-Access', shadeTicket.access)
    .expect(200)
    .expect('Content-Type', /application\/pdf/);

  const fetchedForPos = (await cashierClient.post('/api/v1/admin/requests/retrieve').send({ code: shadeTicket.code }).expect(200)).body;
  const adminAdded = (await cashierClient.patch('/api/v1/admin/requests/' + fetchedForPos._id + '/items').send({
    items: [
      { product: nailPolish._id, variant: 'rose-pink', quantity: 1000 },
      { product: nailPolish._id, variant: 'coral-peach', quantity: 1000 },
      { product: shampoo._id, quantity: 1000 },
    ],
  }).expect(200)).body;
  assert.equal(adminAdded.estimatedTotal, 26200);

  const docsAfterAdmin = (await guestClient.get('/api/v1/catalog/requests/' + shadeTicket.code + '/documents')
    .set('X-Shopping-Access', shadeTicket.access)
    .expect(200)).body;
  assert.equal(docsAfterAdmin.estimatedTotal, 26200);
  assert.equal(docsAfterAdmin.items.length, 3);

  const combinedSale = (await cashierClient.post('/api/v1/admin/sales').send({
    key: randomUUID(),
    request: fetchedForPos._id,
    quote: adminAdded.quote,
    items: [
      { product: nailPolish._id, variant: 'rose-pink', quantity: 1000 },
      { product: nailPolish._id, variant: 'coral-peach', quantity: 1000 },
      { product: shampoo._id, quantity: 1000 },
    ],
    payments: [{ method: 'cash', amount: 26200 }],
  }).expect(201)).body;
  assert.equal(combinedSale.number.length, 12);

  await guestClient.get('/api/v1/catalog/requests/' + shadeTicket.code + '/invoice.pdf')
    .set('X-Shopping-Access', shadeTicket.access)
    .expect(200)
    .expect('Content-Type', /application\/pdf/);

  assert.equal((await Product.findById(nailPolish._id)).quantity, 3000);
  await ownerClient.put('/api/v1/admin/products/' + nailPolish._id).send({
    category: shampoo.category,
    name: 'Matte Nail Paint',
    unit: 'piece',
    price: 12000,
    tax: 0,
    variants: [
      { key: 'rose-pink', name: 'Rose Pink', color: '#ec4899', price: 13000 },
      { key: 'coral-peach', name: 'Coral Peach', color: '#f97316', price: 14000 },
    ],
    variantStocks: [{ variant: 'rose-pink', quantity: 2000 }],
  }).expect(200);
  assert.equal((await Product.findById(nailPolish._id)).quantity, 5000);
  await guestClient.patch('/api/v1/catalog/requests/' + shadeTicket.code + '/items')
    .set('X-Shopping-Access', shadeTicket.access)
    .send({ items: [{ product: nailPolish._id, variant: 'rose-pink', quantity: 1000 }] })
    .expect(409);

  const lotion = (await ownerClient.post('/api/v1/admin/products').send({
    category: shampoo.category,
    name: 'Cetaphil Baby Lotion',
    unit: 'bottle',
    pricingMode: 'selling',
    price: 18000,
    mrp: 20000,
    tax: 0,
    variants: [
      { key: '100-ml', name: '100 ml', color: '', mrp: 20000, price: 18000 },
      { key: '400-ml', name: '400 ml', color: '', mrp: 80000, price: 64000 },
    ],
    opening: {
      quantity: 0,
      variantStocks: [
        { variant: '100-ml', quantity: 4000 },
        { variant: '400-ml', quantity: 2000 },
      ],
    },
  }).expect(201)).body;
  const createdLotion = (await ownerClient.get('/api/v1/admin/products/item/' + lotion._id).expect(200)).body;
  assert.equal(createdLotion.stock['100-ml'], 4000);
  assert.equal(createdLotion.stock['400-ml'], 2000);
  const sizeTicket = (await guestClient.post('/api/v1/catalog/requests').send({
    items: [{ product: lotion._id, variant: '400-ml', quantity: 1000 }],
    contact: { name: 'Size Customer' },
  }).expect(201)).body;
  assert.equal(sizeTicket.estimatedTotal, 64000);
  assert.equal(sizeTicket.originalTotal, 80000);
  assert.equal(sizeTicket.totalSavings, 16000);
  const posSizeReq = (await cashierClient.post('/api/v1/admin/requests/retrieve').send({ code: sizeTicket.code }).expect(200)).body;
  const sizeSale = (await cashierClient.post('/api/v1/admin/sales').send({
    key: randomUUID(),
    request: posSizeReq._id,
    quote: posSizeReq.quote,
    items: [{ product: lotion._id, variant: '400-ml', quantity: 1000 }],
    payments: [{ method: 'cash', amount: 64000 }],
  }).expect(201)).body;
  assert.equal(sizeSale.items[0].variant, '400-ml');
  assert.equal(sizeSale.items[0].originalUnit, 80000);
  assert.equal(sizeSale.items[0].customerSavings, 16000);
  const updatedLotion = (await ownerClient.get('/api/v1/admin/products/item/' + lotion._id).expect(200)).body;
  assert.equal(updatedLotion.stock['100-ml'], 4000);
  assert.equal(updatedLotion.stock['400-ml'], 1000);

  // Edit completed sale within 24 hours: remove/reduce item, restore stock, keep originalBill + revision log, regenerate customer bill & PDF
  const editProd = (await ownerClient.post('/api/v1/admin/products').send({
    name: 'Editable Face Wash',
    category: lotion.category,
    unit: 'piece',
    price: 15000,
    mrp: 15000,
    tax: 0,
    opening: { quantity: 5000 },
  }).expect(201)).body;
  const guestCustomer = await Customer.findOne({ email: guest.email }).lean();
  const multiSale = (await ownerClient.post('/api/v1/admin/sales').send({
    key: randomUUID(),
    customer: guestCustomer._id.toString(),
    items: [
      { product: lotion._id, variant: '100-ml', quantity: 2000 },
      { product: editProd._id, quantity: 2000 },
    ],
    payments: [{ method: 'cash', amount: 66000 }],
  }).expect(201)).body;
  assert.equal(multiSale.editable, true);

  const editedSale = (await ownerClient.patch('/api/v1/admin/sales/' + multiSale._id).send({
    key: randomUUID(),
    reason: 'Customer dropped 1 pack and removed face wash',
    refundMethod: 'cash',
    items: [
      { index: 0, quantity: 1000 },
      { index: 1, quantity: 0 },
    ],
  }).expect(200)).body;
  assert.equal(editedSale.total, 18000);
  assert.equal(editedSale.originalBill.total, 66000);
  assert.equal(editedSale.originalBill.items.length, 2);
  assert.equal(editedSale.items.length, 1);
  assert.equal(editedSale.revisions.length, 1);
  assert.equal(editedSale.revisions[0].adjustmentAmount, 48000);
  assert.equal(editedSale.revisions[0].removedItems.length, 2);

  const restoredLotion = (await ownerClient.get('/api/v1/admin/products/item/' + lotion._id).expect(200)).body;
  const restoredFaceWash = (await ownerClient.get('/api/v1/admin/products/item/' + editProd._id).expect(200)).body;
  assert.equal(restoredLotion.stock['100-ml'], 3000);
  assert.equal(restoredFaceWash.stock.base, 5000);

  const custBillDetail = (await guestClient.get('/api/v1/customer/invoices/' + multiSale._id).expect(200)).body;
  assert.equal(custBillDetail.status, 'Paid (Updated)');
  assert.equal(custBillDetail.originalTotal, 66000);
  assert.equal(custBillDetail.total, 18000);
  assert.equal(custBillDetail.removedItems.length, 2);
  const custPdf = await guestClient.get('/api/v1/customer/invoices/' + multiSale._id + '/invoice.pdf').expect(200);
  assert.match(custPdf.headers['content-type'], /application\/pdf/);

  // Backdate creation > 24h and verify editing is strictly locked
  await Sale.collection.updateOne({ _id: new mongoose.Types.ObjectId(multiSale._id) }, { $set: { createdAt: new Date(Date.now() - 25 * 3600 * 1000) } });
  await ownerClient.patch('/api/v1/admin/sales/' + multiSale._id).send({
    key: randomUUID(),
    reason: 'Too late',
    refundMethod: 'cash',
    items: [{ index: 0, quantity: 0 }],
  }).expect(403);
});
