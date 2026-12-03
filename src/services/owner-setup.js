import { Bootstrap, User } from '../models.js';
import { hashPassword } from '../auth.js';
import { audit, transaction } from '../db.js';
import { HttpError, requireThat } from '../domain.js';
import { account, email, validate } from '../validation.js';

export async function ensureFirstOwnerAvailable() {
  requireThat(!await User.exists({ role:'Owner' }),409,'An Owner already exists. First-owner setup is closed.');
}
export async function checkOwnerEmail(input) {
  const normalized = validate(email,input.trim().toLowerCase());
  const existing = await User.findOne({ email:normalized }).select('role').lean();
  if (existing?.role === 'Customer') {
    throw new HttpError(409,'That email belongs to a customer account. Choose another email for your Owner login. Your customer account and shopping data are preserved.');
  }
  requireThat(!existing,409,'That email is already in use. Choose a different Owner email.');
  return normalized;
}
export async function createFirstOwner({ name, email: address, password, confirmation }) {
  await ensureFirstOwnerAvailable();
  const email = await checkOwnerEmail(address);
  requireThat(password === confirmation,400,'The passwords do not match.');
  const data = validate(account,{ name,email,password });
  const passwordHash = await hashPassword(data.password);
  try {
    return await transaction(async session => {
      requireThat(!await User.exists({role:'Owner'}).session(session),409,'An Owner already exists. First-owner setup is closed.');
      await Bootstrap.create([{ key:'first-owner' }],{ session });
      const [user] = await User.create([{ name:data.name,email,passwordHash,role:'Owner' }],{ session });
      await audit(user.id,'bootstrap','user',user.id,{},session);
      return { id:user.id, role:user.role };
    });
  } catch (error) {
    if (error.code === 11000) throw new HttpError(409,'Setup is closed or the email was just claimed. Check your email and try again.');
    throw error;
  }
}

export async function runOwnerPrompt({ question, secret, print }) {
  await ensureFirstOwnerAvailable();
  const name = await question('Owner name: ');
  let email;
  while (!email) {
    const address = await question('Owner email: ');
    try { email = await checkOwnerEmail(address); }
    catch (error) {
      if (![400,409].includes(error.status)) throw error;
      print(error.message);
    }
  }
  while (true) {
    const password = await secret('Owner password (at least 12 characters): ');
    const confirmation = await secret('Confirm owner password: ');
    try { return await createFirstOwner({ name,email,password,confirmation }); }
    catch (error) {
      if (error.status !== 400) throw error;
      print(error.message);
      if (!name.trim() || name.trim().length > 180) throw new HttpError(400,'Restart setup and enter a name between 1 and 180 characters.');
    }
  }
}
