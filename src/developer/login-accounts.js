import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { indianMobile } from '../../Shared/shopping.mjs';
import { STAFF, hashPassword } from '../auth.js';
import { audit, transaction } from '../db.js';
import { escapeRegex, requireThat } from '../domain.js';
import { limit } from '../middlewares/http.js';
import { Customer, Session, User } from '../models.js';
import { contactValues, ensureUniqueContact } from '../services/customer-records.js';
import { saveStaff, staffAccountRoles } from '../services/staff.js';
import { email, id, password, required, validate } from '../validation.js';
import { confirmDeveloperPassword } from './auth.js';

const portal = z.enum(['staff', 'website']);
const search = z.object({ portal, q: z.string().trim().max(100).default('') }).strict();
const accountPath = z.object({ portal, id }).strict();
const mobile = z.string().trim().max(30).refine(value => Boolean(indianMobile(value)), 'Enter a valid Indian mobile number.')
  .transform(value => '+91' + indianMobile(value));
const edit = z.object({
  developerPassword: password,
  email: email.or(z.literal('')).optional(),
  phone: mobile.optional(),
  password: password.optional(),
}).strict().refine(value => value.email !== undefined || value.phone !== undefined || value.password !== undefined,
  'Choose at least one login detail to change.');
const createAdmin = z.object({ name: required(120), email, password, developerPassword: password }).strict();
const createStaff = createAdmin.extend({ role: z.enum(staffAccountRoles) });

function accountView(user, customer) {
  const passwordLogin = Boolean(user && !user.passwordlessOnly);
  return {
    id: String(customer?._id ?? user._id),
    name: customer?.name ?? user.name,
    role: customer ? 'Customer' : user.role,
    email: (passwordLogin ? user.email : customer?.email) || '',
    ...(customer && { phone: customer.phone || '' }),
    passwordLogin,
  };
}

async function listAccounts({ portal: section, q }) {
  const pattern = new RegExp(escapeRegex(q), 'i');
  if (section === 'staff') {
    const rows = await User.find({ active: true, role: { $in: STAFF }, ...(q && { $or: [{ name: pattern }, { email: pattern }] }) })
      .select('name role email passwordlessOnly').sort({ name: 1, _id: 1 }).limit(31).maxTimeMS(2000).lean();
    return { items: rows.slice(0, 30).map(user => accountView(user)), more: rows.length > 30 };
  }

  if (q.length < 3) return { items: [], more: false };
  const matchingUsers = await User.find({ active: true, role: 'Customer', email: pattern, passwordlessOnly: { $ne: true } })
    .select('_id').limit(31).maxTimeMS(2000).lean();
  const choices = [{ name: pattern }, { email: pattern }, { user: { $in: matchingUsers.map(user => user._id) } }];
  const digits = indianMobile(q) || q.replace(/[+()\s-]/g, '');
  if (/^\d{3,15}$/.test(digits)) choices.push({ phoneKey: new RegExp(digits) }, { phone: new RegExp(Array.from(digits).join('[\\s()-]*')) });
  const customers = await Customer.find({ status: { $ne: 'archived' }, $or: choices })
    .select('name email phone user').sort({ name: 1, _id: 1 }).limit(31).maxTimeMS(2000).lean();
  const users = await User.find({ _id: { $in: customers.flatMap(row => row.user ? [row.user] : []) }, role: 'Customer', active: true })
    .select('email passwordlessOnly').maxTimeMS(2000).lean();
  const byId = new Map(users.map(user => [String(user._id), user]));
  const items = customers.flatMap(customer => {
    const user = byId.get(String(customer.user));
    return (customer.user ? user : indianMobile(customer.phone)) ? [accountView(user, customer)] : [];
  });
  return { items: items.slice(0, 30), more: customers.length > 30 || matchingUsers.length > 30 };
}

async function updateAccount({ portal: section, id: accountId }, input, developer) {
  const newHash = input.password ? await hashPassword(input.password) : null;
  return transaction(async session => {
    const website = section === 'website';
    const customer = website ? await Customer.findOne({ _id: accountId, status: { $ne: 'archived' } })
      .select('+phoneKey +emailKey +verifiedMobile').session(session) : null;
    if (website) requireThat(customer, 404, 'Customer account not found.');
    const userId = website ? customer.user : accountId;
    const user = userId ? await User.findOne({ _id: userId, active: true, role: { $in: website ? ['Customer'] : STAFF } })
      .select('+passwordHash +loginVersion').session(session) : null;
    requireThat(userId ? user : indianMobile(customer.phone), 404, 'Login account not found.');
    const current = accountView(user, customer);
    requireThat(website || input.phone === undefined, 422, 'Staff sign in with email and password.');
    requireThat(current.passwordLogin || !newHash, 422, 'This account signs in by mobile number.');
    requireThat(!current.passwordLogin || input.email !== '', 422, 'A login email is required.');

    const changes = {};
    if (input.email !== undefined && input.email !== current.email) changes.email = input.email;
    if (input.phone && indianMobile(input.phone) !== indianMobile(current.phone)) changes.phone = input.phone;
    const fields = [...Object.keys(changes), ...(newHash ? ['password'] : [])];
    if (!fields.length) return { account: current };

    if (customer && Object.keys(changes).length) {
      const contact = contactValues(changes);
      await ensureUniqueContact(contact, session, customer.id);
      if (changes.phone) {
        const assigned = await Customer.exists({ _id: { $ne: customer.id }, verifiedMobile: changes.phone }).session(session);
        requireThat(!assigned, 409, 'Another customer already uses this mobile number.');
        customer.set({ verifiedMobile: undefined, mobileVerifiedAt: undefined });
      }
      customer.set(contact);
      await customer.save({ session });
    }
    const revoke = Boolean(user && (changes.phone || current.passwordLogin && (changes.email !== undefined || newHash)));
    if (revoke) {
      if (changes.email !== undefined && current.passwordLogin) user.email = changes.email;
      if (newHash) user.passwordHash = newHash;
      user.loginVersion = randomUUID();
      await user.save({ session });
      await Session.deleteMany({ user: user.id }, { session });
    }
    await audit(undefined, 'developer-login-settings', website ? 'customer' : 'user', accountId,
      { fields, developerSession: developer.publicId }, session);
    return { account: accountView(user, customer), revokedUser: revoke ? user.id : undefined };
  });
}

export function mountLoginAccounts(router) {
  const attempts = limit(15 * 60_000, 8, 'Too many failed changes. Try again later.', { skipSuccessfulRequests: true });
  async function confirmedInput(req, schema) {
    const { developerPassword, ...values } = validate(schema, req.body);
    requireThat(await confirmDeveloperPassword(req.developer, developerPassword), 403, 'Developer password is incorrect.');
    return values;
  }
  const createAccount = (schema, fixedRole) => async (req, res) => {
    const input = await confirmedInput(req, schema);
    const { user } = await saveStaff(undefined, null, { ...input, role: fixedRole ?? input.role },
      { developerSession: req.developer.publicId });
    res.status(201).json({ id: user._id, name: user.name, email: user.email, role: user.role, passwordLogin: true });
  };
  router.get('/login-accounts', async (req, res) => res.json(await listAccounts(validate(search, req.query))));
  router.post('/login-accounts/admin', attempts, createAccount(createAdmin, 'Admin'));
  router.post('/login-accounts/staff', attempts, createAccount(createStaff));
  router.put('/login-accounts/:portal/:id', attempts, async (req, res) => {
    const target = validate(accountPath, req.params);
    const input = await confirmedInput(req, edit);
    const { account, revokedUser } = await updateAccount(target, input, req.developer);
    if (revokedUser) req.app.get('io')?.in('user:' + revokedUser).disconnectSockets(true);
    res.json(account);
  });
}
