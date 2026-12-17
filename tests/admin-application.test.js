import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import mongoose from 'mongoose';
import supertest from 'supertest';
import { connect } from '../src/db.js';
import { createApp } from '../src/app.js';
import { User } from '../src/models.js';
import { hashPassword } from '../src/auth.js';
import { provisionDeveloper } from '../src/developer/auth.js';
import { ADMIN_RELEASE_BUCKET, ADMIN_APK_NAME } from '../src/routes/admin-application.js';

const uri = new URL(process.env.MONGO_TEST_URI || 'mongodb://127.0.0.1:27017/?replicaSet=rs0');
if (uri.protocol !== 'mongodb:' || !['127.0.0.1', 'localhost'].includes(uri.hostname)) throw new Error('Use a local MongoDB replica set.');
const database = 'admin_app_test_' + randomUUID().replaceAll('-', '');
uri.pathname = database;
const config = { MONGODB_URI: uri.href, JWT_SECRET: randomBytes(36).toString('hex'), origins: ['https://store.test'],
  nativeOrigins: ['https://localhost'], DEVELOPER_ENABLED: 'true', DEVELOPER_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  TRUST_PROXY: 0, production: false, secure: false, STORE_TIMEZONE: 'Asia/Kolkata' };
const password = randomBytes(18).toString('hex');
const step = '/api/v1/admin/application/release';
const developerPath = '/api/developer/admin-application/release';
const native = { Origin: 'https://admin.localhost', 'X-Store-Portal': 'staff', 'X-Store-Client': 'capacitor-admin-android', 'Sec-Fetch-Site': 'cross-site' };
const apk = Buffer.from('Private binary fixture');
let app;

before(async () => {
  await connect(config);
  const passwordHash = await hashPassword(password);
  await User.create([{ name: 'Fixture Staff', email: 'staff@fixture.test', role: 'Cashier', passwordHash },
    { name: 'Fixture Customer', email: 'customer@fixture.test', role: 'Customer', passwordHash }]);
  await provisionDeveloper(config, { email: 'developer@fixture.test', password });
  app = createApp(config);
});

after(async () => {
  if (mongoose.connection.name === database) await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('private Admin APK is available only to staff and the separate developer session', async () => {
  const anonymous = supertest(app);
  const staff = supertest.agent(app);
  const customer = supertest.agent(app);
  const developer = supertest.agent(app);
  await anonymous.get(step + '/apk').expect(401);
  await staff.post('/api/v1/auth/login').send({ email: 'staff@fixture.test', password, portal: 'staff' }).expect(200);
  await staff.get(step).expect(200, { status: 'not-published' });
  await staff.get(step + '/apk').expect(404);
  await customer.post('/api/v1/auth/login').send({ email: 'customer@fixture.test', password, portal: 'kiosk' }).expect(200);
  const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: ADMIN_RELEASE_BUCKET });
  await pipeline(Readable.from(apk), bucket.openUploadStream(ADMIN_APK_NAME, { metadata: {
    versionName: '1.0.0', versionCode: 1, minimumSdk: 23, fileSizeBytes: apk.length, sha256: createHash('sha256').update(apk).digest('hex'),
  } }));
  await customer.get(step + '/apk').expect(401);
  await customer.get(developerPath + '/apk').expect(401);
  await staff.get(developerPath + '/apk').expect(401);
  await anonymous.get('/downloads/' + ADMIN_APK_NAME).expect(404);
  await anonymous.get('/uploads/' + ADMIN_APK_NAME).expect(404);
  await developer.post('/api/developer/login').set('Origin', config.origins[0]).send({ email: 'developer@fixture.test', password }).expect(200);
  const parse = (res, callback) => {
    const chunks=[];
    res.on('data', chunk => chunks.push(chunk));
    res.on('end', () => callback(null, Buffer.concat(chunks)));
  };
  for (const [agent, url] of [[staff, step], [developer, developerPath]]) {
    const metadata = (await agent.get(url).expect(200)).body;
    assert.equal(metadata.status, 'ready');
    const file = await agent.get(url + '/apk').buffer(true).parse(parse).expect(200)
      .expect('Cache-Control', 'private, no-store').expect('Content-Disposition', /Surya-Store-Admin\.apk/);
    assert.deepEqual(file.body, apk);
  }
});

test('native Admin bearer stays separate from both web sessions and customer auth', async () => {
  const request = supertest(app);
  await request.post('/api/v1/auth/login').set(native).send({ email: 'customer@fixture.test', password, portal: 'staff' }).expect(403);
  const signIn = await request.post('/api/v1/auth/login').set(native).send({ email: 'staff@fixture.test', password, portal: 'staff' }).expect(200);
  assert.ok(signIn.body.nativeToken);
  assert.equal(signIn.headers['set-cookie'], undefined);
  const authorization = 'Bearer ' + signIn.body.nativeToken;
  await request.get(step).set('Authorization', authorization).expect(401);
  await request.get(step).set(native).set('Authorization', authorization).expect(200);
  await request.get('/api/v1/admin/users').set(native).set('Authorization', authorization).expect(403);
  await request.post('/api/v1/auth/logout').set(native).set('Authorization', authorization).send({}).expect(204);
  await request.get(step).set(native).set('Authorization', authorization).expect(401);
});
