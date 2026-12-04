import { randomUUID } from 'node:crypto';
import { indianMobile } from '../../Shared/shopping.mjs';
import { beginSession, endSession } from '../auth.js';
import { transaction } from '../db.js';
import { requireThat } from '../domain.js';
import { Customer,User } from '../models.js';
import { samePhone } from './customer-records.js';
import { getExperience } from './experience.js';

export async function signInByMobile(req,res,{name,phone},config) {
  const number=indianMobile(phone);
  requireThat(number,422,'Enter a valid Indian mobile number.');
  const mobile='+91'+number;
  const registration=(await getExperience()).registration;
  const findOrCreate=()=>transaction(async session=>{
    const row=await Customer.findOne({$or:samePhone(mobile)}).sort({status:1,_id:1}).session(session);
    requireThat(row?.status!=='archived',403,'This customer account is unavailable.');
    if(row?.user){
      const user=await User.findOne({_id:row.user,role:'Customer',active:true}).session(session);
      requireThat(user,403,'This customer account is unavailable.');
      return user;
    }
    requireThat(row||registration,403,'Customer registration is currently closed.');
    const [user]=await User.create([{name:row?.name||name,email:'mobile-account:'+randomUUID(),role:'Customer',passwordlessOnly:true}],{session});
    if(row){
      row.user=user.id;
      await row.save({session});
    } else await Customer.create([{name,phone:mobile,phoneKey:mobile,user:user.id,source:'website'}],{session});
    return user;
  });
  let user;
  try {user=await findOrCreate();}
  catch(error){
    if(error.code!==11000||!error.keyPattern?.phoneKey)throw error;
    user=await findOrCreate();
  }
  await endSession(req,res,config,'customer');
  return beginSession(user,res,config,{shoppingName:name,shoppingMobile:mobile});
}
