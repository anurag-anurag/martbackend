import { randomUUID } from 'node:crypto';
import { indianMobile } from '../../Shared/shopping.mjs';
import { beginSession,billDeviceFor,endSession } from '../auth.js';
import { transaction } from '../db.js';
import { requireThat } from '../domain.js';
import { Customer,User } from '../models.js';
import { samePhone } from './customer-records.js';

export async function startMobileSession(req,res,{name,phone},config,{registration=false}={}) {
  const number=indianMobile(phone);
  requireThat(number,422,'Enter a valid Indian mobile number.');
  const mobile='+91'+number;
  const existingMessage='A customer already uses this mobile number. Sign in to continue.';
  let user;
  try {
    user=await transaction(async session=>{
      const row=await Customer.findOne({$or:samePhone(mobile)}).sort({status:1,_id:1}).session(session);
      if(registration)requireThat(!row,409,existingMessage);
      else requireThat(row,404,'Customer not found. Create a customer account to continue.');
      requireThat(row?.status!=='archived',403,'This customer account is unavailable.');
      if(row?.user){
        const account=await User.findOne({_id:row.user,role:'Customer',active:true}).select('+loginVersion').session(session);
        requireThat(account,403,'This customer account is unavailable.');
        return account;
      }
      const [account]=await User.create([{name:row?.name||name,email:'mobile-account:'+randomUUID(),role:'Customer',passwordlessOnly:true}],{session});
      if(row){
        row.user=account.id;
        await row.save({session});
      } else await Customer.create([{name,phone:mobile,phoneKey:mobile,user:account.id,source:'website'}],{session});
      return account;
    });
  } catch(error){
    if(error.code===11000&&error.keyPattern?.phoneKey)requireThat(false,409,existingMessage);
    throw error;
  }
  await endSession(req,res,config,'customer');
  return beginSession(user,res,config,{shoppingName:name,shoppingMobile:mobile,billDevice:billDeviceFor(req,res,user,mobile,config),req});
}
