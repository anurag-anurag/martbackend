import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { Customer, CustomerVerification, Session, User } from '../models.js';
import { audit, transaction } from '../db.js';
import { requireThat } from '../domain.js';
import { indianMobile } from '../../Shared/shopping.mjs';
import { ensureUniqueContact } from './customer-records.js';
import { beginSession, endSession } from '../auth.js';
import { getExperience } from './experience.js';

const ttl = 10 * 60000;
const maxAttempts = 5;
const digest = (key, value) => createHmac('sha256', key).update(value).digest('hex');
const live = () => ({ expiresAt: { $gt: new Date() }, consumedAt: { $exists: false } });
const invalidCode = 'The code is incorrect, expired or locked. Start again if needed.';

export function canonicalMobile(value) {
  const number = indianMobile(value);
  requireThat(number, 422, 'Enter a valid Indian mobile number.');
  return '+91' + number;
}

export async function verifiedCustomer(req) {
  if(req.user?.role!=='Customer'||!req.session?.verifiedMobile)return null;
  return Customer.findOne({user:req.user.id,verifiedMobile:req.session.verifiedMobile});
}

export async function createVerification(req, {purpose,phone,name}, key) {
  const mobile=canonicalMobile(phone);
  const current=purpose==='change'?await verifiedCustomer(req):null;
  requireThat(purpose!=='change'||current,403,'Sign in with verified mobile access before changing your number.');
  requireThat(purpose!=='register'||(await getExperience()).registration,403,'Customer registration is currently closed.');
  const active=await CustomerVerification.countDocuments({mobile,...live()});
  requireThat(active<5,429,'Too many verification requests. Try again in 10 minutes.');
  const secret=randomBytes(32).toString('base64url');
  const reference=randomBytes(6).toString('hex').toUpperCase();
  await CustomerVerification.create({reference,browserDigest:digest(key,secret),mobile,name,purpose,
    customer:current?._id,attempts:0,expiresAt:new Date(Date.now()+ttl)});
  return {reference,secret,expiresInSeconds:ttl/1000};
}

export async function approveVerification({reference,phone,customer}, actor, key) {
  const mobile=canonicalMobile(phone);
  const pin=String(randomInt(10000000,100000000));
  await transaction(async session=>{
    const challenge=await CustomerVerification.findOne({reference,mobile,...live(),approvedBy:{$exists:false}}).session(session);
    requireThat(challenge,404,'No pending request matches this reference and mobile number.');
    const known=await Customer.findOne({verifiedMobile:mobile}).session(session);
    const target=challenge.purpose==='change'
      ? await Customer.findById(challenge.customer).session(session)
      : customer?await Customer.findById(customer).session(session):known;
    requireThat(!(customer&&!target),404,'Customer record was not found.');
    requireThat(!known||String(known.id)===target?.id,409,'This mobile belongs to a different verified account.');
    if(target&&challenge.purpose!=='change'){
      const linked=await Customer.findById(target.id).select('+verifiedMobile').session(session);
      requireThat(!linked.verifiedMobile||linked.verifiedMobile===mobile,409,'Use verified mobile change for this account.');
      requireThat(linked.verifiedMobile===mobile||linked.status!=='archived',409,'Restore this customer before linking a mobile account.');
    }
    requireThat(target||challenge.purpose==='register',409,'Select the existing customer record, or ask the customer to create an account.');
    await ensureUniqueContact({phoneKey:mobile},session,target?.id,'This number matches an existing contact. Verify the correct customer record before linking it.');
    challenge.customer=target?.id;
    challenge.approvedBy=actor;
    challenge.pinDigest=digest(key,reference+':'+pin);
    await challenge.save({session});
    await audit(actor,'mobile-approve','customer-verification',challenge.id,{purpose:challenge.purpose},session);
  });
  return {pin};
}

export async function completeVerification(req,res,{reference,secret,pin},config) {
  const key=config.JWT_SECRET;
  const match={reference,browserDigest:digest(key,secret),...live(),approvedBy:{$exists:true},attempts:{$lt:maxAttempts}};
  const attempt=await CustomerVerification.findOneAndUpdate(match,{$inc:{attempts:1}},{new:true});
  requireThat(attempt,422,invalidCode);
  const signed=Buffer.from(digest(key,reference+':'+pin),'hex');
  requireThat(timingSafeEqual(signed,Buffer.from(attempt.pinDigest,'hex')),422,invalidCode);
  const current=attempt.purpose==='change'?await verifiedCustomer(req):null;
  requireThat(attempt.purpose!=='change'||current?.id===String(attempt.customer),403,'Sign in again before changing your mobile number.');
  let user;
  try {
    user=await transaction(async session=>{
      const approved=await CustomerVerification.findOneAndUpdate({_id:attempt.id,...live()},{$set:{consumedAt:new Date()}},{session});
      requireThat(approved,422,invalidCode);
      let customer=approved.customer?await Customer.findById(approved.customer).select('+verifiedMobile').session(session):null;
      requireThat(!approved.customer||customer,409,'The selected customer is unavailable.');
      const alreadyVerified=customer?.verifiedMobile===approved.mobile;
      requireThat(alreadyVerified||approved.purpose==='change'||!customer?.verifiedMobile,409,'This account already has a different verified number.');
      requireThat(alreadyVerified||customer?.status!=='archived',409,'Restore this customer before linking a mobile account.');
      await ensureUniqueContact({phoneKey:approved.mobile},session,customer?.id);
      let account=customer?.user?await User.findOne({_id:customer.user,role:'Customer',active:true}).session(session):null;
      requireThat(!customer?.user||account,403,'This customer account is unavailable.');
      if(!account){
        const name=customer?.name||approved.name;
        requireThat(name,422,'Enter your full name on the registration screen.');
        [account]=await User.create([{name,role:'Customer',email:'mobile-account:'+randomUUID(),passwordlessOnly:true}],{session});
      }
      customer ||= new Customer({name:account.name,source:'website'});
      if(!alreadyVerified){
        customer.set({user:account.id,phone:approved.mobile,phoneKey:approved.mobile,verifiedMobile:approved.mobile,mobileVerifiedAt:new Date()});
        await customer.save({session});
      }
      if(approved.purpose==='change')await Session.deleteMany({user:account.id},{session});
      await audit(account.id,'mobile-verified','customer',customer.id,{purpose:approved.purpose,verifiedBy:approved.approvedBy},session);
      return account;
    });
  } catch(error) {
    if(error.code===11000)requireThat(false,409,'This mobile number already belongs to an account. Start a new sign-in request.');
    throw error;
  }
  await endSession(req,res,config,'customer');
  return beginSession(user,res,config,attempt.mobile);
}
