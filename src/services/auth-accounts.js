import { AuditLog,Customer,User } from '../models.js';
import { beginSession,endSession,hashPassword,verifyLogin } from '../auth.js';
import { audit,transaction } from '../db.js';
import { getExperience } from './experience.js';
import { requireThat } from '../domain.js';
import { contactValues, ensureUniqueContact } from './customer-records.js';

export async function signIn(data, context) {
  const user = await verifyLogin(data);
  const allowed = !data.portal || (data.portal === 'kiosk' ? user.role === 'Customer' : user.role !== 'Customer');
  requireThat(allowed,403,data.portal === 'staff'
    ? 'This email is registered for customer shopping. Use a separate staff account or run npm.cmd run setup:admin locally to create the first Owner.'
    : 'This email belongs to staff. Sign in through the Staff portal.');
  await endSession(...context,user.role==='Customer'?'customer':'staff');
  await AuditLog.create({actor:user.id,action:'login',entity:'user',target:user.id});
  return beginSession(user,context[1],context[2]);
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
  return beginSession(user,context[1],context[2]);
}
export async function renewKioskSession(req,res,config) {
  const minutes=(await getExperience()).inactivityMinutes;
  if (req.session.expiresAt - Date.now() < (minutes - .4) * 60000) {
    await endSession(req,res,config);
    await beginSession(req.user,res,config,req.session.verifiedMobile);
  }
}
