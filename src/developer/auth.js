import bcrypt from 'bcryptjs';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { limit } from '../middlewares/http.js';
import { DeveloperIdentity, DeveloperInvite, DeveloperSession } from './models.js';
import { recordEvent } from './telemetry.js';

const account = 'authorized-developer';
const inviteAge = 20 * 60_000;
const sessionAge = 30 * 60_000;
const recentAge = 5 * 60_000;
const cookie = 'sgs_developer';
const digest = text => createHash('sha256').update(text).digest('hex');
const base32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const hashPlaceholder = '$2b$12$' + 'a'.repeat(53);
const goodKey = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value);
export const developerEnabled = config => config.DEVELOPER_ENABLED === 'true' && goodKey(config.DEVELOPER_ENCRYPTION_KEY) && (!config.production || config.secure);
const key = config => Buffer.from(config.DEVELOPER_ENCRYPTION_KEY, 'hex');
const options = config => ({ httpOnly: true, secure: !!config.secure, sameSite: 'strict', path: '/api/developer' });
const csrf = (config, token) => createHmac('sha256', key(config)).update('developer-csrf:' + token).digest('hex');
const emailAddress = z.string().trim().toLowerCase().pipe(z.email().max(254));
const passwordField = z.string().min(12).refine(value => Buffer.byteLength(value) <= 72);
const authenticatorCode = z.string().regex(/^\d{6}$/);
const credentials = z.object({ email: emailAddress.optional(), password: passwordField, code: authenticatorCode }).strict();
const inviteFields = z.object({ email: emailAddress, invite: z.string().trim().regex(/^[\w-]{43}$/) }).strict();
const enrollmentFields = inviteFields.extend({ password: passwordField.refine(value => value.length >= 16), code: authenticatorCode });
const equal = (left, right) => typeof left === 'string' && typeof right === 'string' && Buffer.byteLength(left) === Buffer.byteLength(right) && timingSafeEqual(Buffer.from(left), Buffer.from(right));
const originAllowed = (req, config) => config.origins.includes(req.get('origin')) && req.get('sec-fetch-site') !== 'cross-site' && req.is('application/json');

export function noStore(_req, res, next) {
  res.set({ 'Cache-Control': 'private, no-store, max-age=0', 'X-Robots-Tag': 'noindex, nofollow, noarchive', 'Referrer-Policy': 'no-referrer' });
  next();
}

function seal(secret, config) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(config), iv);
  const encrypted = Buffer.concat([cipher.update(secret), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
}
function unseal(value, config) {
  const data = Buffer.from(value, 'base64');
  const decoder = createDecipheriv('aes-256-gcm', key(config), data.subarray(0, 12));
  decoder.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([decoder.update(data.subarray(28)), decoder.final()]);
}
function encodeSecret(secret) {
  const bits = [...secret].map(byte => byte.toString(2).padStart(8, '0')).join('');
  return bits.match(/.{1,5}/g).map(group => base32[parseInt(group.padEnd(5, '0'), 2)]).join('');
}
export function totp(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash = createHmac('sha1', secret).update(counter).digest();
  return ((hash.readUInt32BE(hash[hash.length - 1] & 15) & 0x7fffffff) % 1_000_000).toString().padStart(6, '0');
}

function verifyCode(secret, code, now, lastStep = -1) {
  const step = Math.floor(+now / 30_000);
  return [step, step - 1, step + 1].find(candidate => candidate > lastStep && equal(totp(secret, candidate), code));
}

const identityFields = (email, passwordHash, mfaSecret, lastStep = -1) => ({
  email, passwordHash, mfaSecret, lastStep, generation: randomUUID(), failed: 0, lockedUntil: new Date(0),
});

function enrollment(email, secret) {
  const encoded = encodeSecret(secret);
  return { secret: encoded, uri: `otpauth://totp/${encodeURIComponent('SGS Developer:' + email)}?secret=${encoded}&issuer=SGS%20Developer&digits=6&period=30` };
}

export async function issueDeveloperInvite(config, email) {
  if (!developerEnabled(config)) throw new Error('Enable the developer portal and configure its encryption key first.');
  const address = emailAddress.safeParse(email);
  if (!address.success) throw new Error('Provide a valid developer email.');
  if (await DeveloperIdentity.exists({ _id: account })) throw new Error('The developer account already exists. Use sign-in or the recovery command.');
  const code = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + inviteAge);
  await DeveloperInvite.updateOne({ _id: account }, { $set: {
    email: address.data, tokenHash: digest(code), mfaSecret: seal(randomBytes(20), config), expiresAt,
  } }, { upsert: true });
  return { code, expiresAt };
}

function inviteFilter({ email, invite }, now = new Date()) {
  return { _id: account, email, tokenHash: digest(invite), expiresAt: { $gt: now } };
}

async function createDeveloperSession(generation, transaction) {
  const token = randomBytes(32).toString('base64url');
  const now = new Date();
  const expiresAt = new Date(+now + sessionAge);
  await new DeveloperSession({ _id: digest(token), publicId: randomUUID(), generation, expiresAt, verifiedAt: now }).save({ session: transaction });
  return { token, expiresAt };
}

function respondWithSession(res, config, { token, expiresAt }) {
  res.cookie(cookie, token, { ...options(config), maxAge: sessionAge }).json({ csrf: csrf(config, token), expiresAt, recentMfa: true });
}

export async function provisionDeveloper(config, { email, password, recover = false, secret = randomBytes(20) }) {
  if (!developerEnabled(config)) throw new Error('Enable the developer portal and configure its encryption key first.');
  const values = credentials.parse({ email, password, code: '000000' });
  if (!values.email || values.password.length < 16) throw new Error('Provide an email and a password of at least 16 characters.');
  const row = identityFields(values.email, await bcrypt.hash(values.password, 12), seal(secret, config));
  if (recover) {
    if (!(await DeveloperIdentity.updateOne({ _id: account, email: values.email }, { $set: row })).matchedCount) throw new Error('Recovery requires the currently provisioned email.');
    await DeveloperSession.deleteMany({ generation: { $ne: row.generation } });
  } else await DeveloperIdentity.create({ _id: account, ...row });
  return enrollment(values.email, secret);
}

async function authenticate(config, body, generation) {
  const values = credentials.safeParse(body);
  if (!values.success) return null;
  const row = await DeveloperIdentity.findById(account).lean();
  const now = new Date();
  const eligible = row && row.lockedUntil <= now && (generation ? generation === row.generation : values.data.email === row.email);
  const password = await bcrypt.compare(values.data.password, eligible ? row.passwordHash : hashPlaceholder);
  if (!eligible) return null;
  const accepted = password ? verifyCode(unseal(row.mfaSecret, config), values.data.code, now, row.lastStep) : undefined;
  if (accepted === undefined) {
    await DeveloperIdentity.updateOne({ _id: account, generation: row.generation, lockedUntil: { $lte: now } }, [
      { $set: { failed: { $add: ['$failed', 1] } } },
      { $set: { lockedUntil: { $cond: [{ $gte: ['$failed', 5] }, new Date(+now + 15 * 60_000), '$lockedUntil'] },
        failed: { $cond: [{ $gte: ['$failed', 5] }, 0, '$failed'] } } },
    ]);
    return null;
  }
  const claimed = await DeveloperIdentity.updateOne({ _id: account, generation: row.generation, lockedUntil: { $lte: now }, lastStep: { $lt: accepted } },
    { $set: { lastStep: accepted, failed: 0, lockedUntil: new Date(0) } });
  return claimed.modifiedCount ? row.generation : null;
}

export async function authorizeDeveloperOperation(config, body) {
  return developerEnabled(config) && !!await authenticate(config, body);
}

export function mountDeveloperAuth(router, config) {
  const attempts = limit(10 * 60_000, 12, 'Try again later.');
  const setupAttempts = limit(10 * 60_000, 16, 'Too many setup attempts. Try again later.');
  const denied = (res, status = 401) => res.status(status).json({ message: 'Access denied.' });
  router.post('/login', attempts, async (req, res) => {
    if (!originAllowed(req, config)) return denied(res, 403);
    const generation = await authenticate(config, req.body);
    recordEvent('security', generation ? 'developer-login' : 'developer-login-rejected', generation ? 'info' : 'warning', res.get('X-Request-Id'));
    if (!generation) return denied(res);
    respondWithSession(res, config, await createDeveloperSession(generation));
  });
  const inviteDenied = res => res.status(401).json({ message: 'Use an active setup code issued for this email.' });
  router.post('/setup/start', setupAttempts, async (req, res) => {
    if (!originAllowed(req, config)) return denied(res, 403);
    const body = inviteFields.safeParse(req.body);
    if (!body.success) return inviteDenied(res);
    const invite = await DeveloperInvite.findOne(inviteFilter(body.data)).lean();
    if (!invite || await DeveloperIdentity.exists({ _id: account })) return inviteDenied(res);
    res.json(enrollment(invite.email, unseal(invite.mfaSecret, config)));
  });
  router.post('/setup/finish', setupAttempts, async (req, res) => {
    if (!originAllowed(req, config)) return denied(res, 403);
    const body = enrollmentFields.safeParse(req.body);
    if (!body.success) return res.status(422).json({ message: 'Check your email, setup code, password, and authenticator code.' });
    const invite = await DeveloperInvite.findOne(inviteFilter(body.data)).lean();
    if (!invite) return inviteDenied(res);
    const claimedStep = verifyCode(unseal(invite.mfaSecret, config), body.data.code, new Date());
    if (claimedStep === undefined) return res.status(422).json({ message: 'Enter a current code from your authenticator app.' });
    const row = identityFields(invite.email, await bcrypt.hash(body.data.password, 12), invite.mfaSecret, claimedStep);
    let session;
    try {
      session = await DeveloperInvite.db.transaction(async transaction => {
        const claimed = await DeveloperInvite.deleteOne(inviteFilter(body.data), { session: transaction });
        if (!claimed.deletedCount) return null;
        await new DeveloperIdentity({ _id: account, ...row }).save({ session: transaction });
        return createDeveloperSession(row.generation, transaction);
      });
    } catch (error) {
      if (error.code !== 11000) throw error;
      return inviteDenied(res);
    }
    if (!session) return inviteDenied(res);
    recordEvent('security', 'developer-invite-redeemed', 'info', res.get('X-Request-Id'));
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
  router.get('/session', (req, res) => res.json({ csrf: req.developerCsrf, expiresAt: req.developer.expiresAt, recentMfa: Date.now() - +req.developer.verifiedAt < recentAge }));
  router.post('/logout', async (req, res) => {
    await DeveloperSession.deleteOne({ _id: req.developer._id });
    res.clearCookie(cookie, options(config)).sendStatus(204);
  });
  router.post('/reauthenticate', attempts, async (req, res) => {
    const allowed = await authenticate(config, req.body, req.developer.generation);
    recordEvent('security', allowed ? 'developer-reauthenticated' : 'developer-reauthentication-rejected', allowed ? 'info' : 'warning');
    if (!allowed) return denied(res);
    await DeveloperSession.updateOne({ _id: req.developer._id }, { $set: { verifiedAt: new Date() } });
    res.json({ recentMfa: true });
  });
  router.get('/sessions', async (req, res) => {
    const sessions = await DeveloperSession.find({ generation: req.developer.generation, expiresAt: { $gt: new Date() } })
      .select('publicId createdAt expiresAt verifiedAt -_id').sort({ createdAt: -1 }).limit(50).lean();
    res.json({ sessions, current: req.developer.publicId });
  });
  router.post('/sessions/revoke', async (req, res) => {
    if (Date.now() - +req.developer.verifiedAt >= recentAge) return res.status(403).json({ message: 'Confirm your password and a fresh authenticator code first.' });
    await DeveloperSession.deleteMany({ generation: req.developer.generation, _id: { $ne: req.developer._id } });
    recordEvent('security', 'developer-sessions-revoked', 'info');
    res.sendStatus(204);
  });
}
