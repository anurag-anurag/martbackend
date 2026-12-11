import bcrypt from 'bcryptjs';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { limit } from '../middlewares/http.js';
import { DeveloperIdentity, DeveloperSession } from './models.js';
import { recordEvent } from './telemetry.js';

const account = 'authorized-developer';
const sessionAge = 30 * 60_000;
const recentAge = 5 * 60_000;
const cookie = 'sgs_developer';
const digest = text => createHash('sha256').update(text).digest('hex');
const hashPlaceholder = '$2b$12$' + 'a'.repeat(53);
const goodKey = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
export const developerEnabled = config => config.DEVELOPER_ENABLED === 'true' && goodKey(config.DEVELOPER_ENCRYPTION_KEY) && (!config.production || config.secure);
const key = config => Buffer.from(config.DEVELOPER_ENCRYPTION_KEY, 'hex');
const options = config => ({ httpOnly: true, secure: !!config.secure, sameSite: 'strict', path: '/api/developer' });
const csrf = (config, token) => createHmac('sha256', key(config)).update('developer-csrf:' + token).digest('hex');
const emailAddress = z.string().trim().toLowerCase().pipe(z.email().max(254));
const passwordField = z.string().min(12).refine(value => Buffer.byteLength(value) <= 72);
const credentials = z.object({ email: emailAddress, password: passwordField }).strict();
const confirmation = credentials.pick({ password: true });
const provisioning = credentials.extend({ password: passwordField.refine(value => value.length >= 16) });
const equal = (left, right) => typeof left === 'string' && typeof right === 'string' && Buffer.byteLength(left) === Buffer.byteLength(right) && timingSafeEqual(Buffer.from(left), Buffer.from(right));
const originAllowed = (req, config) => config.origins.includes(req.get('origin')) && req.get('sec-fetch-site') !== 'cross-site' && req.is('application/json');
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const localAddresses = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const localSetupAllowed = (req, config) => !config.production && localAddresses.has(req.socket.remoteAddress)
  && localHosts.has(new URL(req.get('origin')).hostname) && !req.get('forwarded')
  && (req.get('x-forwarded-for') || '').split(',').every(address => !address.trim() || localAddresses.has(address.trim()));

export function noStore(_req, res, next) {
  res.set({ 'Cache-Control': 'private, no-store, max-age=0', 'X-Robots-Tag': 'noindex, nofollow, noarchive', 'Referrer-Policy': 'no-referrer' });
  next();
}

const identityFields = (email, passwordHash) => ({
  email, passwordHash, generation: randomUUID(), failed: 0, lockedUntil: new Date(0),
});

async function createDeveloperSession(generation, transaction) {
  const token = randomBytes(32).toString('base64url');
  const now = new Date();
  const expiresAt = new Date(+now + sessionAge);
  await new DeveloperSession({ _id: digest(token), publicId: randomUUID(), generation, expiresAt, verifiedAt: now }).save({ session: transaction });
  return { token, expiresAt };
}

function respondWithSession(res, config, { token, expiresAt }) {
  res.cookie(cookie, token, { ...options(config), maxAge: sessionAge }).json({ csrf: csrf(config, token), expiresAt, recentVerification: true });
}

export async function provisionDeveloper(config, { email, password, recover = false }) {
  if (!developerEnabled(config)) throw new Error('Enable the developer portal and configure its encryption key first.');
  const values = provisioning.safeParse({ email, password });
  if (!values.success) throw new Error('Provide an email and a password of at least 16 characters and at most 72 bytes.');
  const row = identityFields(values.data.email, await bcrypt.hash(values.data.password, 12));
  if (recover) {
    if (!(await DeveloperIdentity.updateOne({ _id: account, email: row.email }, { $set: row })).matchedCount) throw new Error('Recovery requires the currently provisioned email.');
    await DeveloperSession.deleteMany({ generation: { $ne: row.generation } });
  } else await DeveloperIdentity.create({ _id: account, ...row });
}

async function authenticate(body, generation) {
  const values = (generation ? confirmation : credentials).safeParse(body);
  if (!values.success) return null;
  const row = await DeveloperIdentity.findById(account).lean();
  const now = new Date();
  const eligible = row && row.lockedUntil <= now && (generation ? generation === row.generation : values.data.email === row.email);
  const password = await bcrypt.compare(values.data.password, eligible ? row.passwordHash : hashPlaceholder);
  if (!eligible) return null;
  if (!password) {
    await DeveloperIdentity.updateOne({ _id: account, generation: row.generation, lockedUntil: { $lte: now } }, [
      { $set: { failed: { $add: ['$failed', 1] } } },
      { $set: { lockedUntil: { $cond: [{ $gte: ['$failed', 5] }, new Date(+now + 15 * 60_000), '$lockedUntil'] },
        failed: { $cond: [{ $gte: ['$failed', 5] }, 0, '$failed'] } } },
    ]);
    return null;
  }
  const claimed = await DeveloperIdentity.updateOne({ _id: account, generation: row.generation, lockedUntil: { $lte: new Date() } },
    { $set: { failed: 0, lockedUntil: new Date(0) } });
  return claimed.matchedCount ? row.generation : null;
}

export async function authorizeDeveloperOperation(config, body) {
  return developerEnabled(config) && !!await authenticate(body);
}

export async function confirmDeveloperPassword(developer, password) {
  return !!await authenticate({ password }, developer.generation);
}

export function mountDeveloperAuth(router, config) {
  const attempts = limit(10 * 60_000, 12, 'Try again later.', { skipSuccessfulRequests: true });
  const setupAttempts = limit(10 * 60_000, 16, 'Too many setup attempts. Try again later.');
  const denied = (res, status = 401) => res.status(status).json({ message: 'Access denied.' });
  router.post('/login', attempts, async (req, res) => {
    if (!originAllowed(req, config)) return denied(res, 403);
    const generation = await authenticate(req.body);
    recordEvent('security', generation ? 'developer-login' : 'developer-login-rejected', generation ? 'info' : 'warning', res.get('X-Request-Id'));
    if (!generation) return denied(res);
    respondWithSession(res, config, await createDeveloperSession(generation));
  });
  const alreadyCreated = res => res.status(409).json({ message: 'The developer account already exists. Use Sign in.' });
  router.post('/setup/finish', setupAttempts, async (req, res) => {
    if (!originAllowed(req, config)) return denied(res, 403);
    if (!localSetupAllowed(req, config)) return res.status(403).json({ message: 'Create the first developer account in your local workspace.' });
    const body = provisioning.safeParse(req.body);
    if (!body.success) return res.status(422).json({ message: 'Enter a valid email and a password of at least 16 characters and at most 72 bytes.' });
    if (await DeveloperIdentity.exists({ _id: account })) return alreadyCreated(res);
    const row = identityFields(body.data.email, await bcrypt.hash(body.data.password, 12));
    let session;
    try {
      session = await DeveloperIdentity.db.transaction(async transaction => {
        await new DeveloperIdentity({ _id: account, ...row }).save({ session: transaction });
        return createDeveloperSession(row.generation, transaction);
      });
    } catch (error) {
      if (error.code !== 11000) throw error;
      return alreadyCreated(res);
    }
    recordEvent('security', 'developer-account-created', 'info', res.get('X-Request-Id'));
    respondWithSession(res, config, session);
  });
  router.use(async (req, res, next) => {
    const token = req.cookies[cookie];
    const session = typeof token === 'string' && /^[\w-]{43}$/.test(token) && await DeveloperSession.findOne({ _id: digest(token), expiresAt: { $gt: new Date() } }).lean();
    if (!session || !await DeveloperIdentity.exists({ _id: account, generation: session.generation })) {
      if (token || req.path !== '/session') recordEvent('security', 'developer-access-rejected', 'warning', res.get('X-Request-Id'));
      return denied(res);
    }
    req.developer = session;
    req.developerCsrf = csrf(config, token);
    if (!['GET', 'HEAD'].includes(req.method) && (!originAllowed(req, config) || !equal(req.developerCsrf, req.get('X-SGS-CSRF')))) return denied(res, 403);
    next();
  });
  router.get('/session', (req, res) => res.json({ csrf: req.developerCsrf, expiresAt: req.developer.expiresAt, recentVerification: Date.now() - +req.developer.verifiedAt < recentAge }));
  router.post('/logout', async (req, res) => {
    await DeveloperSession.deleteOne({ _id: req.developer._id });
    res.clearCookie(cookie, options(config)).sendStatus(204);
  });
  router.post('/reauthenticate', attempts, async (req, res) => {
    const allowed = await authenticate(req.body, req.developer.generation);
    recordEvent('security', allowed ? 'developer-reauthenticated' : 'developer-reauthentication-rejected', allowed ? 'info' : 'warning');
    if (!allowed) return res.status(403).json({ message: 'Developer password is incorrect.' });
    await DeveloperSession.updateOne({ _id: req.developer._id }, { $set: { verifiedAt: new Date() } });
    res.json({ recentVerification: true });
  });
  router.get('/sessions', async (req, res) => {
    const sessions = await DeveloperSession.find({ generation: req.developer.generation, expiresAt: { $gt: new Date() } })
      .select('publicId createdAt expiresAt verifiedAt -_id').sort({ createdAt: -1 }).limit(50).lean();
    res.json({ sessions, current: req.developer.publicId });
  });
  router.post('/sessions/revoke', async (req, res) => {
    if (Date.now() - +req.developer.verifiedAt >= recentAge) return res.status(403).json({ message: 'Confirm your developer password first.' });
    await DeveloperSession.deleteMany({ generation: req.developer.generation, _id: { $ne: req.developer._id } });
    recordEvent('security', 'developer-sessions-revoked', 'info');
    res.sendStatus(204);
  });
}
