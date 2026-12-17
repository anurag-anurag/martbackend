export const ADMIN_APP_ORIGIN = 'https://admin.localhost';
export const ADMIN_SESSION_ISSUER = 'surya-admin-android';
export const ADMIN_SESSION_DURATION = 12 * 3600000;

export function isAdminAppRequest(req) {
  return req.get('origin') === ADMIN_APP_ORIGIN &&
    req.get('x-store-client') === 'capacitor-admin-android' && req.get('x-store-portal') === 'staff';
}
