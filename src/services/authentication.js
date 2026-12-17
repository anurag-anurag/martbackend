import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import cookieParser from 'cookie-parser';
import { createHmac,randomBytes,randomUUID } from 'node:crypto';
import { Customer, Session, User } from '../models.js';
import { requireThat } from '../domain.js';
import { samePhone } from './customer-records.js';
import { ADMIN_SESSION_DURATION, ADMIN_SESSION_ISSUER, isAdminAppRequest } from './admin-native-session.js';

export const MANAGEMENT = ['Owner','Admin'];
export const STOCK = [...MANAGEMENT,'Inventory Manager'];
export const SALES = [...MANAGEMENT,'Cashier'];
export const STAFF = [...STOCK,'Cashier'];
export const canReport = user => user?.role === 'Owner' || user?.role === 'Admin' && user.permissions?.reports !== false;
export const canReturn = user => !!user && (MANAGEMENT.includes(user.role) || user.role === 'Cashier' && user.permissions?.returns === true);
export const permit = check => (req,_res,next) => {
  requireThat(req.user,401,'Please sign in.');
  requireThat(check(req.user),403,'Your account has not been assigned this permission.');
  next();
};
export const cookie = 'smartmart_session';
const cookies={customer:'smartmart_customer_session',staff:'smartmart_staff_session'};
const lane=user=>user.role==='Customer'?'customer':'staff';
const cookieOptions = config => ({ sameSite: 'strict', httpOnly: true, secure: config.secure, path: '/' });
const historyCookie='smartmart_bill_device';
const historyDuration=30*24*3600000;

export function isNativeAppRequest(req, config) {
  const origin = req?.get?.('origin');
  return Boolean(origin && config?.nativeOrigins?.includes(origin) && req.get('x-store-client') === 'capacitor-android');
}

export function billDeviceFor(req,res,user,mobile,config) {
  const headerToken = isNativeAppRequest(req, config) ? req.get('x-bill-device') : '';
  const previous = req.cookies?.[historyCookie] || headerToken;
  const token=typeof previous==='string'&&/^[\w-]{43}$/.test(previous)?previous:randomBytes(32).toString('base64url');
  res.cookie(historyCookie,token,{...cookieOptions(config),maxAge:historyDuration});
  if (req && isNativeAppRequest(req, config)) req.nativeBillDeviceToken = token;
  return createHmac('sha256',config.JWT_SECRET).update('bill-device:'+user.id+':'+mobile+':'+token).digest('hex');
}
export function forgetBillDevice(res,config) {
  res.clearCookie(historyCookie,cookieOptions(config));
}

export function publicUser(user, session={}) {
  if(session.shoppingMobile)return {_id:user.id,name:session.shoppingName,role:'Customer',shoppingOnly:true,mobileVerified:!!session.verifiedMobile};
  return { _id: user.id, name: user.name, email: user.passwordlessOnly ? undefined : user.email, role: user.role,
    ...(user.role==='Customer'&&{mobileVerified:!!session.verifiedMobile}), permissions: { reports:canReport(user),returns:canReturn(user) }, notifications: user.notifications };
}
export const PERSISTENT_SESSION_MS = 20 * 24 * 3600000;

export async function beginSession(user, res, config, {verifiedMobile,shoppingName,shoppingMobile,billDevice,req}={}) {
  const nativeStaff = req && isAdminAppRequest(req) && STAFF.includes(user.role);
  const duration = nativeStaff ? ADMIN_SESSION_DURATION : PERSISTENT_SESSION_MS;
  const sessionId = randomUUID();
  const session=await Session.create({ user: user.id, sessionId, loginVersion: user.loginVersion,
    expiresAt: new Date(Date.now() + duration), verifiedMobile,shoppingName,shoppingMobile,billDevice });
  const token = jwt.sign({ sid: sessionId }, config.JWT_SECRET, { subject: user.id, expiresIn: Math.floor(duration / 1000), issuer: nativeStaff ? ADMIN_SESSION_ISSUER : 'smartmart360' });
  if (nativeStaff) return { ...publicUser(user, session), nativeToken: token };
  res.cookie(cookies[lane(user)], token, { ...cookieOptions(config), maxAge: duration });
  const profile = publicUser(user,session);
  if (user.role === 'Customer' && isNativeAppRequest(req, config)) {
    return {
      ...profile,
      nativeToken: token,
      ...(req.nativeBillDeviceToken ? { billDeviceToken: req.nativeBillDeviceToken } : {}),
    };
  }
  return profile;
}

export function refreshSessionCookie(user, res, config, sessionId, { native = false } = {}) {
  const duration = PERSISTENT_SESSION_MS;
  const token = jwt.sign({ sid: sessionId }, config.JWT_SECRET, { subject: user.id, expiresIn: Math.floor(duration / 1000), issuer: 'smartmart360' });
  res.cookie(cookies[lane(user)], token, { ...cookieOptions(config), maxAge: duration });
  if (native && user.role === 'Customer') res.set('X-Session-Token', token);
  return token;
}
export async function readSession(token, config, issuer = 'smartmart360') {
  if (!token) return null;
  let claims;
  try {
    claims = jwt.verify(token, config.JWT_SECRET, { algorithms: ['HS256'], issuer });
  } catch {
    return null;
  }
  if(typeof claims?.sub!=='string'||!/^[a-f0-9]{24}$/i.test(claims.sub)||typeof claims.sid!=='string'||!/^[a-f0-9-]{36}$/i.test(claims.sid))return null;
  const session = await Session.findOne({ user: claims.sub, sessionId: claims.sid, expiresAt: { $gt: new Date() } });
  if (!session) return null;
  const user = await User.findOne({ _id: claims.sub, active: true }).select('+loginVersion');
  return user && user.loginVersion === session.loginVersion ? { user, session } : null;
}
export const socketToken = headers => {
  const stored=cookieParser.JSONCookies(Object.fromEntries((headers.cookie||'').split(';').map(value=>{
    const position=value.indexOf('=');
    return position<0?['','']:[value.slice(0,position).trim(),value.slice(position+1)];
  })));
  return stored[cookies.staff] || stored[cookie];
};
export const sessionMiddleware = config => async (req, res, next) => {
  const path=req.path;
  const hint=req.body?.portal || req.get('x-store-portal');
  const forced=path.startsWith('/admin/')?'staff':path.startsWith('/catalog/') || path.startsWith('/customer/') || ['/auth/register','/auth/activity'].includes(path)?'customer':null;
  const requested=forced || (hint==='staff'?'staff':hint==='kiosk' || hint==='customer'?'customer':null);
  const names=requested?[cookies[requested],cookie]:[cookies.staff,cookies.customer,cookie];
  req.authLane=requested;
  if (isAdminAppRequest(req)) {
    if (requested === 'staff') {
      const bearer = /^Bearer (\S{1,2048})$/.exec(req.get('authorization') || '')?.[1];
      const result = await readSession(bearer, config, ADMIN_SESSION_ISSUER);
      if (result && STAFF.includes(result.user.role)) {
        req.user = result.user;
        req.session = result.session;
      }
    }
    return next();
  }
  for(const name of names) {
    if(!req.cookies[name])continue;
    const result=await readSession(req.cookies[name],config);
    if(!result || requested && lane(result.user)!==requested)continue;
    req.user=result.user;req.session=result.session;req.sessionCookie=name;
    if (result.session.expiresAt.getTime() - Date.now() < PERSISTENT_SESSION_MS - 5 * 24 * 3600000) {
      const nextExpiry = new Date(Date.now() + PERSISTENT_SESSION_MS);
      await Session.updateOne({ _id: result.session.id }, { $set: { expiresAt: nextExpiry } }).catch(() => {});
      result.session.expiresAt = nextExpiry;
      refreshSessionCookie(result.user, res, config, result.session.sessionId);
    }
    break;
  }
  if (!req.user && requested === 'customer' && !path.startsWith('/admin/') && isNativeAppRequest(req, config)) {
    const authHeader = req.get('authorization') || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (bearer) {
      const result = await readSession(bearer, config);
      if (result && result.user.role === 'Customer') {
        req.user = result.user;
        req.session = result.session;
        req.nativeAuth = true;
        if (result.session.expiresAt.getTime() - Date.now() < PERSISTENT_SESSION_MS - 5 * 24 * 3600000) {
          const nextExpiry = new Date(Date.now() + PERSISTENT_SESSION_MS);
          await Session.updateOne({ _id: result.session.id }, { $set: { expiresAt: nextExpiry } }).catch(() => {});
          result.session.expiresAt = nextExpiry;
          refreshSessionCookie(result.user, res, config, result.session.sessionId, { native: true });
        }
      }
    }
  }
  next();
};
export const allow = (...roles) => (req, _res, next) => {
  requireThat(req.user, 401, 'Please sign in.');
  requireThat(roles.includes(req.user.role), 403, 'Your role cannot perform this action.');
  next();
};
export async function endSession(req,res,config,expected=req.authLane) {
  if (req.session && (!expected || lane(req.user)===expected)) {
    await Session.deleteOne({ _id: req.session.id });
    req.app.get('io')?.in('session:' + req.session.sessionId).disconnectSockets(true);
  }
  if (isAdminAppRequest(req)) return;
  const name=expected?cookies[expected]:req.user?cookies[lane(req.user)]:null;
  if(name)res.clearCookie(name,cookieOptions(config));
  if(req.sessionCookie===cookie && (!expected || lane(req.user)===expected))res.clearCookie(cookie,cookieOptions(config));
}
export async function verifyLogin(data) {
  const user = await User.findOne({ email: data.email }).select('+passwordHash +loginVersion');
  // A fixed, non-account bcrypt hash keeps the password check comparable for unknown email addresses.
  const valid = await bcrypt.compare(data.password, user?.passwordHash || '$2b$12$NTmxjtFUCbm1U5UlWni9pOKUaaxVvm4afbUBycJGhDdeSFWlXbS1C');
  requireThat(user?.active && user.passwordHash && valid, 401, 'Email or password is incorrect.');
  return user;
}
export const hashPassword = value => bcrypt.hash(value, 12);
export const customerFor = user => user?.role === 'Customer' ? Customer.findOne({ user: user.id }) : null;

export function verifiedCustomer(req) {
  const mobile=req.session?.verifiedMobile;
  if(req.user?.role!=='Customer'||!mobile)return null;
  if(req.session.shoppingMobile!==undefined&&req.session.shoppingMobile!==mobile)return null;
  const match=req.session.shoppingMobile?{$or:samePhone(mobile)}:{verifiedMobile:mobile};
  return Customer.findOne({user:req.user.id,...match,status:{$ne:'archived'}});
}
