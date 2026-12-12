import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import http from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath, URL } from 'node:url';
import { after, before, test } from 'node:test';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { chromium } from 'playwright';
import { io as socket } from 'socket.io-client';
import { createApp } from '../src/app.js';
import { beginSession, hashPassword } from '../src/services/authentication.js';
import { connect } from '../src/db.js';
import { attachLive } from '../src/live.js';
import { AuditLog, Customer, User } from '../src/models.js';
import { provisionDeveloper } from '../src/developer/auth.js';
import { DeveloperAiDay, DeveloperIdentity, DeveloperMetric, DeveloperSession } from '../src/developer/models.js';
import { nextQuotaReset, reserveCloudflare, settleCloudflare } from '../src/developer/quota.js';
import { flushTelemetry } from '../src/developer/telemetry.js';
import { productAiUsage,reserveProductQuota } from '../src/services/product-ai-storage.js';
import { productDescription } from '../src/services/product-specifications.js';
import { decrypted, dumpEncrypted, encrypt, restoreVerifiedArchive } from '../scripts/developer-backup.mjs';

let mongo, server, io, base, config, browser, signed, cookie, csrf;
const auth = { email: 'monitor@fixture.invalid', password: randomBytes(24).toString('hex') };
const local = fileURLToPath(new URL('../.mongodb-binaries/mongod-x64-win32-7.0.24.exe', import.meta.url));

before(async () => {
  const binary = process.env.MONGOMS_SYSTEM_BINARY || (existsSync(local) ? local : undefined);
  mongo = await MongoMemoryReplSet.create({ ...(binary && { binary: { systemBinary: binary } }), replSet: { count: 1, ip: '127.0.0.1' } });
  config = {
    MONGODB_URI: mongo.getUri('sgs_developer_test'), JWT_SECRET: randomBytes(36).toString('hex'),
    DEVELOPER_ENCRYPTION_KEY: randomBytes(32).toString('hex'), DEVELOPER_ENABLED: 'true', DEVELOPER_TELEMETRY: 'true',
    AI_PROVIDER: 'cloudflare', AI_API_KEY: randomBytes(32).toString('hex'), AI_DAILY_NEURON_LIMIT: 60,
    YOUTUBE_API_KEY: randomBytes(24).toString('hex'), STORE_TIMEZONE: 'Asia/Kolkata', origins: [], production: false, secure: false,
    MEDIA_STORAGE: 'disk', TRUST_PROXY: 0,
    PRODUCT_AI_ENABLED:'true',PRODUCT_AI_CACHE_ENABLED:'true',PRODUCT_AI_CACHE_TTL_HOURS:24,
    PRODUCT_SERPAPI_KEY:randomBytes(24).toString('hex'),PRODUCT_GEMINI_API_KEY:randomBytes(24).toString('hex'),
    PRODUCT_SERPAPI_MONTHLY_LIMIT:250,PRODUCT_SERPAPI_SAFETY_LIMIT:225,PRODUCT_GEMINI_MODEL:'gemini-3.5-flash-lite',
    PRODUCT_GEMINI_RPD:20,PRODUCT_GEMINI_RPM:3,PRODUCT_GEMINI_UNBILLED:'true',PRODUCT_AI_REQUEST_TIMEOUT_MS:4000,
  };
  await connect(config);
  server = http.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
  config.origins.push(base);
  const app = createApp(config);
  server.on('request', app);
  io = attachLive(app, server, config);
});

after(async () => {
  await browser?.close();
  if (io) await new Promise(resolve => io.close(resolve));
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  await mongoose.disconnect();
  await mongo?.stop();
});

const request = (route, { developer = true, token = cookie, origin = base, body, header = csrf, extra = {} } = {}) => fetch(base + (developer ? '/api/developer' : '') + route, {
  method: body === undefined ? 'GET' : 'POST', headers: { ...(token && { Cookie: token }), ...(origin && { Origin: origin }),
    ...(header && { 'X-SGS-CSRF': header }), ...(body !== undefined && { 'Content-Type': 'application/json' }), ...extra },
  ...(body !== undefined && { body: JSON.stringify(body) }),
});
const disregardDashboardReports = page => page.route('**/api/developer/report/**', route => route.fulfill({
  json: { cards: [], tables: [], series: [], notices: [], links: [] },
}));

test('local browser creates the first developer account and signs in with email and password', { timeout: 60_000 }, async () => {
  const channel = process.platform === 'win32' ? 'chrome' : undefined;
  browser = await chromium.launch({ channel, headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
  await disregardDashboardReports(page);
  const setupEmail = 'enrollment@fixture.invalid';
  const password = randomBytes(24).toString('base64url');
  try {
    const enrollment = { email: setupEmail, password };
    assert.equal((await request('/setup/finish', { origin: 'https://invalid.example', body: enrollment })).status, 403);
    assert.equal((await request('/setup/finish', { extra: { 'X-Forwarded-For': '192.0.2.12' }, body: enrollment })).status, 403);
    assert.equal((await request('/setup/finish', { body: { email: setupEmail, password: 'short' } })).status, 422);

    await page.route('**/api/developer/session', route => route.fulfill({ status: 404, json: { message: 'Not found.' } }));
    await page.goto(base + '/developer/login');
    await page.getByText('Developer access is off', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Sign in', exact: true }).isDisabled(), true);
    assert.equal(await page.getByText('Not found.', { exact: true }).count(), 0);
    await page.unroute('**/api/developer/session');
    await page.getByRole('button', { name: 'Check again', exact: true }).click();
    await page.getByText('Developer access is off', { exact: true }).waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Switch to light theme' }).click();
    assert.equal(await page.locator('.dp-root').getAttribute('data-theme'), 'light');
    await page.getByLabel('Password', { exact: true }).fill(password);
    assert.equal(await page.getByLabel('Password', { exact: true }).getAttribute('type'), 'password');
    assert.equal(await page.getByRole('button', { name: 'Show password', exact: true }).locator('svg.lucide-eye-off').count(), 1);
    await page.getByRole('button', { name: 'Show password', exact: true }).click();
    assert.equal(await page.getByLabel('Password', { exact: true }).getAttribute('type'), 'text');
    assert.equal(await page.getByRole('button', { name: 'Hide password', exact: true }).locator('svg.lucide-eye').count(), 1);
    await page.getByRole('button', { name: 'Hide password', exact: true }).click();
    assert.equal(await page.getByLabel('Password', { exact: true }).getAttribute('type'), 'password');

    for (const width of [320, 390, 820, 1440]) {
      await page.setViewportSize({ width, height: 850 });
      await page.waitForFunction(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1, null, { timeout: 3000 });
    }
    await page.getByRole('navigation', { name: 'Developer access' }).getByRole('link', { name: 'Create account' }).click();
    await page.getByRole('heading', { name: 'Create developer account' }).waitFor();
    assert.equal(await page.getByLabel(/setup code|authenticator/i).count(), 0);
    await page.getByLabel('Developer email').fill(setupEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Create account', exact: true }).click();
    await page.waitForURL('**/developer');
    await page.getByRole('heading', { name: 'System overview', exact: true }).waitFor();
    assert.equal(await DeveloperIdentity.countDocuments({ email: setupEmail }), 1);
    assert.equal((await request('/setup/finish', { body: enrollment })).status, 409);
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await page.getByRole('heading', { name: 'Developer sign-in' }).waitFor();
    assert.equal(await page.getByLabel(/authenticator/i).count(), 0);
    await page.getByLabel('Developer email').fill(setupEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('heading', { name: 'System overview', exact: true }).waitFor();
  } finally {
    await page.close();
    await DeveloperSession.deleteMany({});
    await DeveloperIdentity.deleteMany({});
    await provisionDeveloper(config, auth);
  }
});

test('independent authorization rejects other roles, forged headers and unregistered sockets', async () => {
  for (const path of ['/session', '/report/database', '/report/backups?format=json', '/environment/example', '/logs', '/notes']) {
    const denied = await request(path, { extra: { 'X-Store-Portal': 'owner', 'X-Developer-Role': 'Developer' } });
    assert.equal(denied.status, 401);
    assert.match(denied.headers.get('cache-control'), /no-store/);
    assert.match(denied.headers.get('x-robots-tag'), /noindex/);
    assert.deepEqual(await denied.json(), { message: 'Access denied.' });
  }
  for (const role of ['Owner', 'Admin', 'Cashier', 'Inventory Manager', 'Customer']) {
    const user = await User.create({ role, name: 'Test account', email: role.toLowerCase().replaceAll(' ', '-') + '@fixture.invalid', passwordHash: 'unused-fixture-hash' });
    let official;
    await beginSession(user, { cookie(name, value) { official = name + '=' + value; } }, config);
    const store = await request('/api/v1/auth/session', { developer: false, token: official, extra: { 'X-Store-Portal': role === 'Customer' ? 'customer' : 'staff' } });
    assert.equal(store.status, 200);
    assert.equal((await request('/report/overview', { token: official })).status, 401);
    assert.equal((await request('/session', { token: `sgs_developer=${official.split('=')[1]}` })).status, 401);
  }
  const connection = socket(base + '/developer', { transports: ['websocket'], reconnection: false, timeout: 4000 });
  try { const [error] = await once(connection, 'connect_error'); assert.match(error.message, /Invalid namespace/); } finally { connection.disconnect(); }
});

test('developer password sign-in preserves CSRF, expiry, lockout, and safe reports', { timeout: 75_000 }, async () => {
  const invalidPassword = 'incorrect fixture password';
  await DeveloperIdentity.collection.updateOne({}, { $set: { mfaSecret: 'legacy fixture', lastStep: 1 } });
  assert.equal((await request('/login', { body: { ...auth, password: invalidPassword } })).status, 401);
  assert.equal((await request('/login', { origin: 'https://invalid.example', body: auth })).status, 403);
  signed = await request('/login', { body: auth });
  assert.equal(signed.status, 200);
  const set = signed.headers.getSetCookie()[0];
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=Strict/);
  assert.match(set, /Path=\/api\/developer/);
  cookie = set.split(';')[0];
  csrf = (await signed.json()).csrf;
  assert.equal((await request('/notes', { header: 'forged', body: { title: 'Wrong', content: 'Body text' } })).status, 403);
  assert.equal((await request('/notes', { body: { title: 'Sensitive', content: 'api_key=' + config.YOUTUBE_API_KEY } })).status, 422);
  const note = await request('/notes', { body: { title: 'Backup drill', content: 'Run verification before an isolated restore.' } });
  assert.equal(note.status, 200);
  const record = await note.json();
  assert.match(await (await request(`/notes/${record._id}/export`)).text(), /Backup drill/);
  assert.equal((await request('/notes/../../package.json/export')).status, 404);
  await DeveloperSession.updateMany({}, { $set: { verifiedAt: new Date(Date.now() - 360_000) } });
  assert.equal((await request('/sessions/revoke', { body: {} })).status, 403);
  assert.equal((await request('/reauthenticate', { body: { password: invalidPassword } })).status, 403);
  assert.equal((await request('/reauthenticate', { body: { password: auth.password } })).status, 200);
  assert.equal((await request('/sessions/revoke', { body: {} })).status, 204);
  const env = await (await request('/environment/example')).text();
  assert.match(env, /YOUTUBE_API_KEY=\n/);
  assert.doesNotMatch(env, new RegExp(config.AI_API_KEY));
  await request('/api/v1/health?token=metric-needle', { developer: false });
  assert.equal((await request('/api/v1/telemetry/browser', { developer: false, token: '', body: {
    session: randomBytes(16).toString('hex'), visitor: randomBytes(16).toString('hex'), device: 'phone', browser: 'Chromium', events: [{ type: 'page' }, { type: 'active' }],
    metrics: [{ name: 'lcp', value: 660 }, { name: 'cls', value: .03 }],
  } })).status, 204);
  await flushTelemetry();
  assert.ok(await DeveloperMetric.exists({ kind: 'performance', name: 'lcp' }));
  const sections = ['overview', 'analytics', 'api-monitor', 'ai', 'youtube', 'database', 'performance', 'optimization', 'backups', 'restore',
    'configuration', 'environment', 'security', 'deployments', 'dependencies', 'media', 'testing', 'notifications', 'whatsapp', 'source'];
  for (const section of sections) {
    const res = await request(`/report/${section}?days=1&format=json`);
    assert.equal(res.status, 200, section);
    const text = await res.text();
    assert.doesNotMatch(text, new RegExp([config.YOUTUBE_API_KEY, config.AI_API_KEY, config.DEVELOPER_ENCRYPTION_KEY, 'metric-needle'].join('|')));
    const data = JSON.parse(text);
    if (section === 'database') assert.ok(data.tables[0].rows.some(row => row[0] === 'products'));
    if (section === 'analytics') assert.equal(data.cards.find(card => card.label === 'Sampled page views').value, 1);
    if (section === 'analytics') assert.equal(data.cards.find(card => card.label === 'Visitor estimate today').value, 1);
    if (section === 'api-monitor') assert.ok(data.cards.find(card => card.label === 'Backend HTTP requests').value > 0);
  }
  assert.equal((await request('/services',{ token:null })).status,401);
  const registry=await request('/services');
  assert.equal(registry.status,200);
  const registryData=await registry.json();
  assert.ok(registryData.services.some(item=>item.serviceId==='serp'));
  assert.ok(registryData.services.some(item=>item.serviceId==='render'&&item.quotas.every(quota=>quota.used===null)));
  assert.ok(!JSON.stringify(registryData).includes(config.PRODUCT_SERPAPI_KEY));
  assert.equal((await request('/report/analytics?range=yesterday')).status,200);
  assert.equal((await request('/report/analytics?from=2026-01-01&to=2026-12-31')).status,400);
  const check=await request('/server/check',{body:{}});
  assert.equal(check.status,200);
  assert.equal((await check.json()).status,'Healthy');
  const logs = await request('/logs?q=developer-login&format=csv');
  assert.match(await logs.text(), /developer-login-rejected/);
  assert.equal((await request('/report/backups?format=zip')).status, 400);
  assert.equal((await request('/restore/run', { body: {} })).status, 404);

  const channel = process.platform === 'win32' ? 'chrome' : undefined;
  browser ??= await chromium.launch({ channel, headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 950 }, reducedMotion: 'reduce', acceptDownloads: true });
  await context.addCookies([{ name: 'sgs_developer', value: cookie.split('=')[1], domain: '127.0.0.1', path: '/api/developer', httpOnly: true, sameSite: 'Strict' }]);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base + '/developer/overview');
  await page.getByRole('heading', { name: 'System overview', exact: true }).waitFor();
  await page.getByText('This request reached Express').waitFor();
  await page.getByRole('link',{name:'Server',exact:true}).click();
  await page.waitForURL('**/developer#server');
  const monitorPanel=page.getByRole('region',{name:'Server monitoring controls'});
  await monitorPanel.getByText('Cloudflare storage is disconnected',{exact:false}).waitFor();
  const switchButton=monitorPanel.getByRole('switch',{name:'Automatic server monitoring'});
  assert.equal(await switchButton.getAttribute('aria-checked'),'false');
  assert.equal(await switchButton.isDisabled(),true);
  if(process.env.SGS_MONITOR_SCREENSHOT)await monitorPanel.screenshot({path:process.env.SGS_MONITOR_SCREENSHOT});
  for (const width of [1440, 820, 390, 320]) {
    await page.setViewportSize({ width, height: 840 });
    await page.waitForFunction(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth + 1, null, { timeout: 3000 });
  }
  assert.equal(new URL(page.url()).pathname,'/developer');
  await page.getByRole('link', { name: 'Environment', exact: true }).click();
  assert.equal(new URL(page.url()).pathname,'/developer');
  await page.getByRole('heading', { name: 'Environment', exact: true }).waitFor();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '.env.example', exact: true }).click();
  assert.equal((await download).suggestedFilename(), 'sgs.env.example');
  await page.getByRole('button', { name: 'Switch to light theme' }).click();
  assert.equal(await page.locator('.dp-root').getAttribute('data-theme'), 'light');
  await page.keyboard.press('Control+k');
  await page.getByRole('textbox', { name: 'Search dashboard sections' }).fill('notes');
  await page.getByRole('textbox', { name: 'Search dashboard sections' }).press('Enter');
  await page.getByRole('heading', { name: 'Developer notes' }).waitFor();
  await page.getByRole('button', { name: 'Backup drill' }).waitFor();
  assert.deepEqual(errors, []);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('heading', { name: 'Developer sign-in' }).waitFor();
  await context.close();
  // Use an older session row to verify expiry is enforced independently of MongoDB TTL deletion.
  const expired = randomBytes(32).toString('base64url');
  await DeveloperSession.create({ _id: createHash('sha256').update(expired).digest('hex'), publicId: 'expired', generation: (await DeveloperIdentity.findOne()).generation, expiresAt: new Date(0), verifiedAt: new Date(0) });
  assert.equal((await request('/session', { token: `sgs_developer=${expired}` })).status, 401);
  for (let i = 0; i < 6; i++) assert.equal((await request('/login', { body: { ...auth, password: invalidPassword } })).status, 401);
  assert.ok((await DeveloperIdentity.findOne()).lockedUntil > new Date());
  assert.equal((await request('/login', { body: auth })).status, 401);
});

test('developer changes staff and website logins through the existing account flows', {timeout:60_000}, async () => {
  await provisionDeveloper(config, { ...auth, recover: Boolean(await DeveloperIdentity.exists({})) });
  const authenticated = await request('/login', { body: auth });
  assert.equal(authenticated.status, 200);
  const developerCookie = authenticated.headers.getSetCookie()[0].split(';')[0];
  const developerCsrf = (await authenticated.json()).csrf;
  const endpoint = '/api/developer/login-accounts';
  const api = (path, { token = developerCookie, header = developerCsrf, body, method = body ? 'PUT' : 'GET' } = {}) => fetch(base + endpoint + path, {
    method,
    headers: { Cookie: token, Origin: base, 'X-SGS-CSRF': header, ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  const staffEmail = 'test-login-owner@fixture.invalid';
  const nextStaffEmail = 'updated-login-owner@fixture.invalid';
  const oldPassword = randomBytes(18).toString('hex');
  const newPassword = randomBytes(18).toString('hex');
  const owner = await User.create({ name: 'Login Settings Owner', role: 'Owner', email: staffEmail, passwordHash: await hashPassword(oldPassword) });
  const customerUser = await User.create({ name: 'Login Settings Customer', role: 'Customer', email: 'mobile-account:test-settings', passwordlessOnly: true });
  const customer = await Customer.create({ name: customerUser.name, user: customerUser.id, phone: '+919700012341',
    phoneKey: '+919700012341', verifiedMobile: '+919700012341', mobileVerifiedAt: new Date(), source: 'website' });
  await Customer.create({ name: 'Other customer', phone: '+919700012342', phoneKey: '+919700012342' });
  const oldWebsite = await request('/api/v1/customer/sign-in', { developer: false, token: '', body: { name: customer.name, phone: customer.phone } });
  assert.equal(oldWebsite.status, 200);
  const oldCustomerCookie = oldWebsite.headers.getSetCookie().findLast(value => value.startsWith('smartmart_customer_session=')).split(';')[0];
  assert.equal((await (await request('/api/v1/auth/session', { developer: false, token: oldCustomerCookie })).json())._id, customerUser.id);
  let staffCookie;
  await beginSession(owner, { cookie(name, value) { staffCookie = name + '=' + value; } }, config);
  const fields = { developerPassword: auth.password, email: nextStaffEmail, password: newPassword };
  assert.equal((await api('?portal=staff', { token: staffCookie })).status, 401);
  assert.equal((await api('/staff/' + owner.id, { header: 'invalid', body: fields })).status, 403);
  assert.equal((await api('/staff/' + owner.id, { body: { ...fields, developerPassword: 'incorrect developer password' } })).status, 403);
  const staff = await (await api('?portal=staff&q=Login+Settings+Owner')).json();
  assert.deepEqual(staff.items.map(item => item.email), [staffEmail]);
  assert.ok(!Object.hasOwn(staff.items[0], 'passwordHash'));
  const site = await (await api('?portal=website&q=9700012341')).json();
  assert.deepEqual(site.items.map(item => item.id), [customer.id]);
  assert.equal(site.items[0].passwordLogin, false);
  assert.equal((await api('/website/' + customer.id, { body: { developerPassword: auth.password, password: newPassword } })).status, 422);
  assert.equal((await api('/website/' + customer.id, { body: { developerPassword: auth.password, phone: '9700012342' } })).status, 409);
  const nextWebsite = await api('/website/' + customer.id, {
    body: { developerPassword: auth.password, email: 'mobile-contact@fixture.invalid', phone: '9700012343' },
  });
  assert.equal(nextWebsite.status, 200);
  assert.equal((await nextWebsite.json()).phone, '+919700012343');
  const updatedCustomer = await Customer.findById(customer.id).select('+verifiedMobile +phoneKey').lean();
  assert.equal(updatedCustomer.phoneKey, '+919700012343');
  assert.equal(updatedCustomer.verifiedMobile, undefined);
  assert.equal((await (await request('/api/v1/auth/session', { developer: false, token: oldCustomerCookie })).json()), null);
  const mobileLogin = phone => request('/api/v1/customer/sign-in', { developer: false, token: '', body: { name: customer.name, phone } });
  assert.equal((await mobileLogin('9700012341')).status, 404);
  assert.equal((await (await mobileLogin('9700012343')).json())._id, customerUser.id);

  browser ??= await chromium.launch({ channel: process.platform === 'win32' ? 'chrome' : undefined, headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 850 }, reducedMotion: 'reduce' });
  await disregardDashboardReports(page);
  await page.context().addCookies([{ name: 'sgs_developer', value: developerCookie.split('=')[1], domain: '127.0.0.1', path: '/api/developer' }]);
  try {
    const [accountList] = await Promise.all([
      page.waitForResponse(response => new URL(response.url()).pathname === endpoint, { timeout: 15000 }),
      page.goto(base + '/developer#login-settings'),
    ]);
    assert.equal(accountList.status(), 200);
    assert.ok((await accountList.json()).items.some(item => item.id === owner.id));
    const section = page.getByRole('region', { name: 'Login settings' });
    await section.getByRole('heading', { name: 'Login settings' }).waitFor();
    await section.getByLabel('Account', { exact: true }).selectOption(owner.id);
    await section.getByLabel('Login email').fill(nextStaffEmail);
    await section.getByLabel('New password (optional)', { exact: true }).fill(newPassword);
    await section.getByLabel('Developer password', { exact: true }).fill(auth.password);
    assert.equal(await section.getByLabel(/authenticator code/i).count(), 0);
    await section.getByRole('button', { name: 'Save changes' }).click();
    await section.getByText('Login settings saved.').waitFor();
    assert.equal(await section.getByLabel('Developer password', { exact: true }).inputValue(), '');
    assert.equal(await section.getByLabel('New password (optional)', { exact: true }).inputValue(), '');
  } finally {
    await page.close();
  }
  assert.equal((await (await request('/api/v1/auth/session', { developer: false, token: staffCookie })).json()), null);
  // Even a session issued by a concurrent login that read the old user is invalid.
  await beginSession(owner, { cookie(name, value) { staffCookie = name + '=' + value; } }, config);
  assert.equal((await (await request('/api/v1/auth/session', { developer: false, token: staffCookie })).json()), null);
  const staffLogin = (email, password) => request('/api/v1/auth/login', { developer: false, token: '', body: { email, password, portal: 'staff' } });
  assert.equal((await staffLogin(staffEmail, oldPassword)).status, 401);
  assert.equal((await staffLogin(nextStaffEmail, oldPassword)).status, 401);
  const newStaffSession = await staffLogin(nextStaffEmail, newPassword);
  assert.equal(newStaffSession.status, 200);
  const freshCookie = newStaffSession.headers.getSetCookie().findLast(value => value.startsWith('smartmart_staff_session=')).split(';')[0];
  assert.equal((await (await request('/api/v1/auth/session', { developer: false, token: freshCookie })).json())._id, owner.id);
  const legacy = await User.create({ name: 'Legacy email login', role: 'Customer', email: 'website-old@fixture.invalid', passwordHash: await hashPassword(oldPassword) });
  const legacyProfile = await Customer.create({ name: legacy.name, user: legacy.id, email: legacy.email, source: 'website' });
  const legacyEmail = 'website-new@fixture.invalid';
  const legacyResponse = await api('/website/' + legacyProfile.id, {
    body: { email: legacyEmail, password: newPassword, developerPassword: auth.password },
  });
  assert.equal(legacyResponse.status, 200);
  assert.equal((await Customer.findById(legacyProfile.id).select('+emailKey')).emailKey, legacyEmail);
  assert.equal((await request('/api/v1/auth/login', { developer: false, token: '', body: { email: legacyEmail, password: newPassword, portal: 'kiosk' } })).status, 200);

  const adminData = { name: 'New Test Admin', email: 'create-admin@fixture.invalid', password: newPassword, developerPassword: auth.password };
  const post = (path, body, options = {}) => api(path, { method: 'POST', body, ...options });
  assert.equal((await post('/admin', adminData, { token: freshCookie })).status, 401);
  assert.equal((await post('/admin', adminData, { header: 'wrong' })).status, 403);
  assert.equal((await post('/admin', { ...adminData, role: 'Cashier' })).status, 400);
  assert.equal((await post('/staff', { ...adminData, role: 'Owner' })).status, 400);
  const cashier = { ...adminData, name: 'New Test Cashier', email: 'create-cashier@fixture.invalid', role: 'Cashier' };
  const stock = { ...adminData, name: 'New Test Inventory Manager', email: 'create-stock@fixture.invalid', role: 'Inventory Manager' };
  const created = await post('/staff', stock);
  assert.equal(created.status, 201);
  assert.equal((await created.json()).role, stock.role);

  const publicPage = await browser.newPage({ viewport: { width: 390, height: 850 }, reducedMotion: 'reduce' });
  await disregardDashboardReports(publicPage);
  try {
    await publicPage.goto(base + '/admin/login');
    await publicPage.getByRole('heading', { name: 'Staff sign in' }).waitFor();
    assert.equal(await publicPage.getByText('Setting up the first Owner?').count(), 0);
    assert.equal(await publicPage.getByText('Create admin account', { exact: true }).count(), 0);
    const staffPassword = publicPage.getByLabel('Password', { exact: true });
    await staffPassword.fill(oldPassword);
    for (const width of [390, 1440]) {
      await publicPage.setViewportSize({ width, height: 850 });
      const showPassword = publicPage.getByRole('button', { name: 'Show password', exact: true });
      assert.equal(await showPassword.locator('svg.lucide-eye-off').count(), 1);
      await showPassword.click();
      const hidePassword = publicPage.getByRole('button', { name: 'Hide password', exact: true });
      assert.equal(await hidePassword.locator('svg.lucide-eye').count(), 1);
      const fieldBox = await staffPassword.boundingBox();
      const eyeBox = await hidePassword.boundingBox();
      assert.ok(Math.abs(fieldBox.y + fieldBox.height / 2 - eyeBox.y - eyeBox.height / 2) <= 1.5);
      assert.equal(await staffPassword.getAttribute('type'), 'text');
      await hidePassword.click();
      assert.equal(await staffPassword.getAttribute('type'), 'password');
    }
    await publicPage.setViewportSize({ width: 390, height: 850 });
    await publicPage.goto(base + '/developer/login?create=admin');
    await publicPage.getByRole('heading', { name: 'Developer sign-in' }).waitFor();
    assert.equal(new URL(publicPage.url()).searchParams.get('create'), 'admin');
    assert.equal(await publicPage.getByRole('button', { name: 'Create account', exact: true }).count(), 0);
    await publicPage.context().addCookies([{ name: 'sgs_developer', value: developerCookie.split('=')[1], domain: '127.0.0.1', path: '/api/developer' }]);
    await publicPage.reload();
    const section = publicPage.getByRole('region', { name: 'Login settings' });
    await section.getByRole('heading', { name: 'Create admin account' }).waitFor();
    assert.equal(await section.getByRole('combobox', { name: 'Role' }).count(), 0);
    await section.getByLabel('Full name', { exact: true }).fill(adminData.name);
    await section.getByLabel('Login email', { exact: true }).fill(adminData.email);
    await section.getByLabel('Account password', { exact: true }).fill(newPassword);
    await section.getByLabel('Developer password', { exact: true }).fill(auth.password);
    const [adminCreation] = await Promise.all([
      publicPage.waitForResponse(response => new URL(response.url()).pathname === endpoint + '/admin', { timeout: 10000 }),
      section.getByRole('button', { name: 'Create account', exact: true }).click(),
    ]);
    assert.equal(adminCreation.status(), 201, adminCreation.ok() ? undefined : (await adminCreation.json()).message);
    await section.getByText('Admin account created.', { exact: false }).waitFor();
    assert.equal(await section.getByLabel('Account password', { exact: true }).inputValue(), '');
    await section.getByRole('link', { name: 'Manage login accounts' }).click();
    const navigation = publicPage.getByRole('navigation', { name: 'Dashboard sections' });
    const active = navigation.locator('[aria-current="location"]');
    await active.filter({ hasText: 'Login settings' }).waitFor();
    await publicPage.locator('#environment').evaluate(element => element.scrollIntoView({ block: 'start' }));
    await active.filter({ hasText: 'Environment' }).waitFor();
    await navigation.getByRole('link', { name: 'Login settings', exact: true }).click();
    await active.filter({ hasText: 'Login settings' }).waitFor();
    const actions = section.getByRole('group', { name: 'Login settings actions' });
    const changeMode = actions.getByRole('button', { name: 'Change login details' });
    const createMode = actions.getByRole('button', { name: 'Create account' });
    assert.equal(await changeMode.getAttribute('aria-pressed'), 'true');
    assert.equal(await section.getByRole('region', { name: 'New staff account' }).count(), 0);
    await createMode.click();
    assert.equal(await createMode.getAttribute('aria-pressed'), 'true');
    assert.equal(await section.getByLabel('Find an account').count(), 0);
    const createStaffForm = section.getByRole('region', { name: 'New staff account' });
    await createStaffForm.getByRole('combobox', { name: 'Role' }).selectOption('Cashier');
    await createStaffForm.getByLabel('Full name', { exact: true }).fill(cashier.name);
    await createStaffForm.getByLabel('Login email', { exact: true }).fill(cashier.email);
    await createStaffForm.getByLabel('Account password', { exact: true }).fill(newPassword);
    await createStaffForm.getByLabel('Developer password', { exact: true }).fill(auth.password);
    await createStaffForm.getByRole('button', { name: 'Create account', exact: true }).click();
    await createStaffForm.getByText('Cashier account created.', { exact: false }).waitFor();
    await changeMode.click();
    await section.getByLabel('Find an account').waitFor();
    assert.equal(await createStaffForm.count(), 0);
  } finally {
    await publicPage.close();
  }
  const adminLogin = await staffLogin(adminData.email, newPassword);
  assert.equal(adminLogin.status, 200);
  const newAdmin = await adminLogin.json();
  assert.equal(newAdmin.role, 'Admin');
  for (const values of [cashier, stock]) {
    const login = await staffLogin(values.email, newPassword);
    assert.equal(login.status, 200);
    assert.equal((await login.json()).role, values.role);
  }
  assert.equal((await post('/admin', adminData)).status, 409);
  const creationAudit = await AuditLog.findOne({ action: 'create', entity: 'user', target: newAdmin._id }).lean();
  assert.ok(creationAudit.details.developerSession);
  assert.ok(!JSON.stringify(creationAudit.details).includes(newPassword));
  const audits = await AuditLog.find({ action: 'developer-login-settings', target: { $in: [owner.id, customer.id] } }).lean();
  assert.equal(audits.length, 2);
  assert.ok(audits.every(row => !JSON.stringify(row.details).includes(newPassword)));
});

test('add-product name lookup uses persistent free quotas, while edit only opens Google', {timeout:45_000}, async () => {
  const name='Garnier Bright Complete Vitamin C UV Serum Cream';
  const detailedName=name+' with Yuzu Lemon Extract';
  const glowName='Fair & Lovely Glow & Lovely Advanced Multi Vitamin Cream';
  const mamaearthName='Mamaearth Vitamin C Daily Glow Face Cream With Vitamin C & Turmeric';
  const riceName='Rice Dewy Bright Face Wash With Rice Water & Niacinamide For Glass Skin';
  const unmatchedName='Unlisted Daily Cleanser 125 Ml';
  const source='https://www.garnier.in/about-our-brands/skin-naturals/bright-complete/bright-complete-vitamin-c-serum-cream-uv';
  const category='507f1f77bcf86cd799439011';
  const user=await User.create({name:'Fixture Staff',email:'product-ai@fixture.invalid',role:'Admin',active:true,passwordHash:randomBytes(32).toString('hex')});
  let staffToken;
  await beginSession(user,{cookie:(key,value)=>{staffToken=key+'='+value;}},config);
  let searchCalls=0, geminiCalls=0;
  const nativeFetch=globalThis.fetch;
  const activeSource={sourceIndex:0,productTitle:name.replace(/^Garnier /,''),brand:'Garnier',category:'Skin care',subcategory:'',barcode:'',
    shortDescription:'Brightening UV face moisturiser.',detailedDescription:'Brightening UV face moisturiser.',specialty:'Brightening',
    packSize:'23 g',usage:'',packageType:'Jar',finish:'',variants:[],shadeNames:[],shadeNumbers:[],colourFamilies:[],
    features:['UV filters'],specifications:['Face moisturiser'],observedPrice:'',imageSources:[],ingredients:['Yuzu Lemon Extract'],vitamins:['Vitamin C','Vitamin B3','Vitamin E']};
  const responseFor=async(input,options)=>{
    const address=new URL(input);
    if(address.hostname==='serpapi.com'){
      if(address.pathname==='/account.json') return Response.json({plan_monthly_price:0,plan_renewal_date:new Date(Date.now()+25*86400000).toISOString().slice(0,10),
        searches_per_month:250,this_month_usage:223,plan_searches_left:27,extra_credits:0,account_rate_limit_per_hour:50});
      searchCalls++;
      return Response.json({organic_results:[{title:name,link:source,snippet:'Product ingredients'}]});
    }
    if(address.hostname==='generativelanguage.googleapis.com'){
      geminiCalls++;
      assert.ok(JSON.parse(options.body).tools.some(item=>item.urlContext));
      return Response.json({usageMetadata:{promptTokenCount:120,candidatesTokenCount:50},candidates:[{finishReason:'STOP',
        content:{parts:[{text:JSON.stringify(activeSource)}]},urlContextMetadata:{urlMetadata:[{retrievedUrl:source,urlRetrievalStatus:'URL_RETRIEVAL_STATUS_SUCCESS'}]}}]});
    }
    return nativeFetch(input,options);
  };
  globalThis.fetch=responseFor;
  try {
    const endpoint='/api/v1/admin/products/research';
    const staff={developer:false,token:staffToken};
    assert.equal((await request(endpoint,{developer:false,token:null,body:{name}})).status,401);
    assert.equal((await request('/api/v1/admin/products/specifications?name='+encodeURIComponent(name),staff)).status,404);
    assert.equal((await request(endpoint,{...staff,body:{name,barcode:'bad'}})).status,400);
    assert.equal(searchCalls,0);
    const result=await (await request(endpoint,{...staff,body:{name:detailedName,size:'23 g'}})).json();
    assert.equal(result.method,'google-ai',JSON.stringify(result));
    assert.match(result.description,/Vitamin C.+Vitamin B3.+Vitamin E/);
    const repeated=await (await request(endpoint,{...staff,body:{name:detailedName.toUpperCase(),size:'23 g'}})).json();
    assert.equal(repeated.cached,true);
    assert.equal(searchCalls,1);assert.equal(geminiCalls,1);
    assert.equal((await productAiUsage(config)).remaining,1);
    const wrongVariant=await (await request(endpoint,{...staff,body:{name:'Different Night Formula Beauty Cream'}})).json();
    assert.equal(wrongVariant.status,'unsupported');
    assert.equal(wrongVariant.aiStatus,'no-match');
    const exhausted=await (await request(endpoint,{...staff,body:{name:'Another Moisturising Face Cream'}})).json();
    assert.equal(exhausted.aiStatus,'quota');
    assert.equal(searchCalls,2);
    assert.equal(geminiCalls,2);
    assert.equal((await (await request(endpoint,{...staff,body:{name:detailedName,size:'23 g'}})).json()).cached,true);
    const reservations=await Promise.all(Array.from({length:5},()=>reserveProductQuota('isolated-capacity-test',2,new Date(Date.now()+86400000))));
    assert.equal(reservations.filter(Boolean).length,2);
    const mamaearthPack=await (await request(endpoint,{...staff,body:{name:mamaearthName,size:'20 g'}})).json();
    assert.equal(mamaearthPack.method,'manufacturer');
    assert.match(mamaearthPack.source.url,/-20-g$/);
    assert.match(mamaearthPack.description,/Pack size 20 g/);
    const ricePack=await productDescription({name:riceName,size:'150 ml'},config);
    assert.equal(ricePack.method,'manufacturer');
    assert.match(ricePack.source.url,/-150-ml$/);
    assert.match(ricePack.description,/Pack size 150 ml/);
    browser ??= await chromium.launch({channel:process.platform==='win32'?'chrome':undefined,headless:true});
    const page=await browser.newPage({viewport:{width:390,height:850},reducedMotion:'reduce'});
    const [cookieName,cookieValue]=staffToken.split('=');
    await page.context().addCookies([{name:cookieName,value:cookieValue,url:base}]);
    let browserSearches=0;
    await page.route('**/api/v1/**',async route=>{
      const pathname=new URL(route.request().url()).pathname;
      if(pathname===endpoint){
        browserSearches++;
        const lookupName=route.request().postDataJSON()?.name;
        if([glowName,mamaearthName,riceName].includes(lookupName))return route.continue();
        if(lookupName===unmatchedName)return route.fulfill({json:{status:'no-match'}});
        return route.fulfill({json:result});
      }
      if(pathname===endpoint+'/status')return route.fulfill({json:{status:'ready',remaining:1}});
      if(pathname.endsWith('/ready')||pathname.endsWith('/settings'))return route.continue();
      if(pathname.endsWith('/auth/session'))return route.fulfill({json:{_id:String(user._id),name:'Fixture Staff',role:'Admin',permissions:{}}});
      if(pathname.endsWith('/admin/products'))return route.fulfill({json:{items:[{_id:'507f191e810c19729de860ea',name,brand:'Garnier',sku:'SGS-1',
        category,unit:'piece',netQuantity:23,netUnit:'g',price:10000,mrp:11000,available:2000,quantity:2000,variants:[],images:[],status:'active',description:'Visible from the original record.'}],total:1}});
      if(pathname.endsWith('/admin/categories'))return route.fulfill({json:[{_id:category,name:'Skin care'}]});
      if(pathname.endsWith('/next-sku'))return route.fulfill({json:{sku:'SGS-002'}});
      return route.fulfill({json:[]});
    });
    try{
      await page.goto(base+'/admin/products');
      await page.locator('#startup-splash').waitFor({state:'detached'});
      await page.getByRole('button',{name:'Add product',exact:true}).click();
      const add=page.getByRole('dialog',{name:'Add product'});
      await add.getByLabel('Product name',{exact:true}).fill(name);
      assert.equal(browserSearches,0);
      assert.equal(await add.getByRole('button',{name:'Search with AI'}).count(),0);
      await add.getByRole('link',{name:'garnier.in'}).waitFor();
      assert.match(await add.getByLabel('Description',{exact:true}).inputValue(),/Vitamin B3/);
      assert.equal(browserSearches,1);
      await add.getByRole('button',{name:'Close',exact:true}).click();
      await page.getByRole('button',{name:'Add product',exact:true}).click();
      const [glowResponse]=await Promise.all([
        page.waitForResponse(response=>new URL(response.url()).pathname===endpoint),
        add.getByLabel('Product name',{exact:true}).fill(glowName),
      ]);
      assert.equal(glowResponse.status(),200);
      assert.equal((await glowResponse.json()).method,'manufacturer');
      await add.getByRole('link',{name:'Hindustan Unilever'}).waitFor();
      assert.match(await add.getByLabel('Description',{exact:true}).inputValue(),/^Vitamins: Vitamin B3 \(niacinamide\), B6, C and E/);
      assert.equal(searchCalls,2);
      assert.equal(geminiCalls,2);
      assert.equal(browserSearches,2);
      await add.getByRole('button',{name:'Close',exact:true}).click();
      if(process.env.SGS_PRODUCT_AI_SCREENSHOT)await page.setViewportSize({width:1200,height:1050});
      await page.getByRole('button',{name:'Add product',exact:true}).click();
      const description=add.getByLabel('Description',{exact:true});
      const fetchDetails=add.getByRole('button',{name:'Fetch product details',exact:true});
      await description.fill('My description');
      await add.getByLabel('Product name',{exact:true}).fill(mamaearthName);
      assert.equal(await fetchDetails.isDisabled(),true);
      assert.equal(await description.inputValue(),'My description');
      await description.fill('  ');
      const [mamaearthResponse]=await Promise.all([
        page.waitForResponse(response=>new URL(response.url()).pathname===endpoint),
        fetchDetails.click(),
      ]);
      assert.equal(mamaearthResponse.status(),200);
      assert.equal((await mamaearthResponse.json()).method,'manufacturer');
      await add.getByRole('link',{name:'Mamaearth'}).waitFor();
      assert.match(await description.inputValue(),/^Vitamins: C, B3 \(niacinamide\), B5, B6 and E/);
      assert.equal(browserSearches,3);
      await add.getByLabel('Product name',{exact:true}).fill(unmatchedName);
      await fetchDetails.click();
      const fallback=add.getByRole('link',{name:'Google Search'});
      await fallback.waitFor();
      assert.match(new URL(await fallback.getAttribute('href')).searchParams.get('q'),/^Unlisted Daily Cleanser 125 ml /i);
      await page.context().route('https://www.google.com/search?*',route=>route.fulfill({body:'Google fixture'}));
      const [fallbackTab]=await Promise.all([page.waitForEvent('popup'),fallback.click()]);
      await fallbackTab.waitForLoadState();
      assert.equal(new URL(fallbackTab.url()).hostname,'www.google.com');
      await fallbackTab.close();
      assert.equal((await description.inputValue()).trim(),'');
      if(process.env.SGS_PRODUCT_AI_SCREENSHOT){
        await add.getByLabel('Product name',{exact:true}).scrollIntoViewIfNeeded();
        await add.locator('.dialog-scroll').evaluate(element=>{element.scrollTop-=40;});
        await add.screenshot({path:process.env.SGS_PRODUCT_AI_SCREENSHOT});
      }
      await add.getByLabel('Product name',{exact:true}).fill(riceName);
      const [riceResponse]=await Promise.all([
        page.waitForResponse(response=>new URL(response.url()).pathname===endpoint),
        fetchDetails.click(),
      ]);
      assert.equal(riceResponse.status(),200);
      assert.equal((await riceResponse.json()).method,'manufacturer');
      await add.getByRole('link',{name:'Mamaearth'}).waitFor();
      assert.match(await description.inputValue(),/^Vitamins: B3 \(niacinamide\) and E/);
      assert.equal(await fallback.count(),0);
      if(process.env.SGS_DESCRIPTION_SCREENSHOT){
        await description.scrollIntoViewIfNeeded();
        await add.screenshot({path:process.env.SGS_DESCRIPTION_SCREENSHOT});
      }
      assert.equal(browserSearches,5);
      await add.getByRole('button',{name:'Close',exact:true}).click();
      await page.getByRole('button',{name:'Edit',exact:true}).click();
      const edit=page.getByRole('dialog',{name:'Edit product'});
      await edit.getByLabel('Description',{exact:true}).fill('Unsaved edit');
      const google=edit.getByRole('link',{name:'Google Search'});
      assert.equal(await google.getAttribute('target'),'_blank');
      const [popup]=await Promise.all([page.waitForEvent('popup'),google.click()]);
      await popup.waitForLoadState();
      assert.equal(new URL(popup.url()).hostname,'www.google.com');
      await popup.close();
      assert.match(new URL(await google.getAttribute('href')).searchParams.get('q'),/Garnier.*23 g/);
      assert.equal(await edit.getByRole('button',{name:'Search with AI'}).count(),0);
      assert.equal(await edit.getByLabel('Description',{exact:true}).inputValue(),'Unsaved edit');
      assert.equal(browserSearches,5);
    }finally{await page.close();}
  } finally {globalThis.fetch=nativeFetch;}
});

test('provider quotas reserve atomically and Pacific reset observes daylight saving', async () => {
  const now = new Date('2026-06-01T20:00:00Z');
  assert.equal(nextQuotaReset('America/Los_Angeles', now).toISOString(), '2026-06-02T07:00:00.000Z');
  assert.equal(nextQuotaReset('America/Los_Angeles', new Date('2026-12-01T20:00:00Z')).toISOString(), '2026-12-02T08:00:00.000Z');
  assert.equal(nextQuotaReset('UTC', now).toISOString(), '2026-06-02T00:00:00.000Z');
  const all = await Promise.all(Array.from({ length: 20 }, () => reserveCloudflare(config, { messages: [{ role: 'user', content: 'Test' }], max_tokens: 16 }, now)));
  const reservations = all.filter(Boolean);
  assert.ok(reservations.length > 0 && reservations.length < 20);
  assert.ok((await DeveloperAiDay.findById('2026-06-01')).used <= config.AI_DAILY_NEURON_LIMIT);
  await settleCloudflare(reservations[0], { ok: true, usage: { prompt_tokens: 25, completion_tokens: 2 }, duration: 80 });
  const saved = await DeveloperAiDay.findById('2026-06-01').lean();
  assert.equal(saved.succeeded, 1);
  assert.equal(saved.input, 25);
  assert.equal(saved.measured, 1);
});

test('encrypted secret backup round trip rejects a wrong key and an unsafe restore target', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'sgs-crypto-test-'));
  const archive = join(folder, 'fixture.gcm');
  const key = randomBytes(32);
  const contents = 'PRIVATE_FIXTURE_VALUE=temporary\n';
  const chunks = [];
  const sink = () => new Writable({ write(chunk, _encoding, callback) { chunks.push(chunk); callback(); } });
  try {
    await encrypt(Readable.from(contents), archive, key);
    assert.ok(!(await readFile(archive)).includes(contents));
    await decrypted(archive, key, sink());
    assert.equal(Buffer.concat(chunks).toString(), contents);
    await assert.rejects(decrypted(archive, randomBytes(32), sink()));
    await assert.rejects(restoreVerifiedArchive({ file: archive, key, source: 'products', sandbox: 'production', port: 27017 }), /valid local sandbox/);
  } finally { await unlink(archive).catch(() => {}); await rmdir(folder); }
});

test('real MongoDB tools dump an encrypted archive and restore only the random sandbox namespace', { skip: process.env.SGS_TEST_DB_TOOLS !== 'true' }, async () => {
  const folder = await mkdtemp(join(tmpdir(), 'sgs-backup-test-'));
  const toolConfig = join(folder, 'tools.yml');
  const archive = join(folder, 'fixture.gcm');
  const source = 'sgs_backup_fixture';
  const sandbox = 'sgs_restore_' + randomBytes(8).toString('hex');
  const client = mongoose.connection.getClient();
  const original = client.db(source).collection('retail_fixture');
  const recovered = client.db(sandbox).collection('retail_fixture');
  const key = randomBytes(32);
  const port = Number(new URL(mongo.getUri()).port);
  try {
    await original.insertOne({ _id: 'check', title: 'Synthetic record', price: 2560 });
    await writeFile(toolConfig, 'uri: "' + mongo.getUri() + '"\n', { mode: 0o600, flag: 'wx' });
    await dumpEncrypted(toolConfig, source, archive, key);
    await restoreVerifiedArchive({ file: archive, key, source, port, sandbox, dryRun: true });
    assert.equal(await recovered.countDocuments(), 0);
    await restoreVerifiedArchive({ file: archive, key, source, port, sandbox, dryRun: false });
    assert.deepEqual(await recovered.findOne({ _id: 'check' }), await original.findOne({ _id: 'check' }));
  } finally { await unlink(toolConfig).catch(() => {}); await unlink(archive).catch(() => {}); await rmdir(folder); }
});

test('Pages serves the separate no-store shell and preserves developer API authorization from upstream', async () => {
  const { default: worker } = await import('../../deployment/cloudflare/_worker.js');
  const forwarded = globalThis.fetch;
  const origin = 'https://example.pages.dev';
  const env = { RENDER_ORIGIN: 'https://fixture.onrender.com', ASSETS: { fetch: req => new Response(new URL(req.url).pathname) } };
  const shell = await worker.fetch(new Request(origin + '/developer/overview'), env);
  assert.equal(await shell.text(), '/developer/');
  assert.match(shell.headers.get('cache-control'), /no-store/);
  assert.match(shell.headers.get('x-robots-tag'), /noindex/);
  assert.equal(await (await worker.fetch(new Request(origin + '/media/surya-sun.svg'), env)).text(), '/media/surya-sun.svg');
  try {
    globalThis.fetch = async request => {
      const url = new URL(request.url);
      assert.equal(url.hostname, 'fixture.onrender.com');
      assert.ok(/^\/(api|uploads|socket\.io)(\/|$)/.test(url.pathname));
      return request.url.includes('/developer/') ? Response.json({ message: 'Access denied.' }, { status: 401, headers: { 'Cache-Control': 'private, no-store' } }) : new Response('forwarded');
    };
    const denied = await worker.fetch(new Request(origin + '/api/developer/report/overview'), env);
    assert.equal(denied.status, 401);
    assert.match(denied.headers.get('cache-control'), /no-store/);
    for (const path of ['/api/v1/health', '/uploads/sample.webp', '/socket.io/?EIO=4&transport=polling']) assert.equal(await (await worker.fetch(new Request(origin + path), env)).text(), 'forwarded');
  } finally { globalThis.fetch = forwarded; }
});
