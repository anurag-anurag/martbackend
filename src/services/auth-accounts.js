import { AuditLog,Customer,Session,User } from '../models.js';
import { beginSession,endSession,hashPassword,PERSISTENT_SESSION_MS,refreshSessionCookie,verifyLogin } from '../auth.js';
import { audit,transaction } from '../db.js';
import { requireThat } from '../domain.js';
import { contactValues, ensureUniqueContact } from './customer-records.js';
import { isAdminAppRequest } from './admin-native-session.js';

export async function signIn(data, context) {
  const user = await verifyLogin(data);
  const allowed = isAdminAppRequest(context[0]) ? data.portal === 'staff' && user.role !== 'Customer' :
    !data.portal || (data.portal === 'kiosk' ? user.role === 'Customer' : user.role !== 'Customer');
  requireThat(allowed,403,data.portal === 'staff'
    ? 'This email is registered for customer shopping. Use a separate staff account or run npm.cmd run setup:admin locally to create the first Owner.'
    : 'This email belongs to staff. Sign in through the Staff portal.');
  await endSession(...context,user.role==='Customer'?'customer':'staff');
  await AuditLog.create({actor:user.id,action:'login',entity:'user',target:user.id});
  return beginSession(user,context[1],context[2],{ req: context[0] });
}
export async function registerCustomer({ password,name,email,phone }, context) {
  const passwordHash = await hashPassword(password);
  const user = await transaction(async session => {
    const [user] = await User.create([{ name,email,passwordHash,role:'Customer' }],{session});
    const contact=contactValues({name,email,phone});
    await ensureUniqueContact(contact,session,null,'Unable to register with these contact details.');
    await Customer.create([{ ...contact,user:user.id,source:'website' }],{session});
    await audit(user.id,'register','user',user.id,{},session);
    return user;
  });
  await endSession(...context);
  return beginSession(user,context[1],context[2],{ req: context[0] });
}
export async function renewKioskSession(req,res,config) {
  if (!req.session) return;
  const targetExpiry = Date.now() + PERSISTENT_SESSION_MS;
  if (req.session.expiresAt.getTime() < targetExpiry - 24 * 3600000) {
    await Session.updateOne({ _id: req.session.id }, { $set: { expiresAt: new Date(targetExpiry) } });
    refreshSessionCookie(req.user, res, config, req.session.sessionId, { native: Boolean(req.nativeAuth) });
  }
}
