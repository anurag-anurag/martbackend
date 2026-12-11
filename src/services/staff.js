import { Session, User } from '../models.js';
import { hashPassword, publicUser } from '../auth.js';
import { audit, transaction } from '../db.js';
import { requireThat } from '../domain.js';

export const staffAccountRoles = ['Admin','Cashier','Inventory Manager'];

export async function listStaff() {
  return User.find({ role: { $ne:'Customer' } }).select('name email role active permissions').sort({ name:1 });
}
export async function saveStaff(actor,id,{ password,...data },{ developerSession }={}) {
  const passwordHash = password ? await hashPassword(password) : undefined;
  return transaction(async session => {
    const row = id ? await User.findOne({ _id:id,role:{ $nin:['Owner','Customer'] } }).session(session) : new User({ active:true });
    requireThat(row,404,'Staff account not found.');
    const revoke = !!id && (passwordHash || ['email','role','active','permissions'].some(key => Object.hasOwn(data,key)));
    row.set({ ...data, ...(passwordHash && { passwordHash }) });
    await row.save({session});
    if (revoke) await Session.deleteMany({ user:row.id },{session});
    await audit(actor,id ? 'update' : 'create','user',row.id,{
      fields:Object.keys(data),passwordChanged:!!passwordHash,...(developerSession&&{developerSession}),
    },session);
    return { user:{ ...publicUser(row),active:row.active },revoke };
  });
}
