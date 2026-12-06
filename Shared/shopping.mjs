export const shoppingDefaults=Object.freeze({
  guestShopping:true, shoppingBag:true, loginReminder:false, loginReminderSeconds:5, requireGuestMobile:false,
});
export const preferenceDefaults=Object.freeze({requireCustomerName:true,allowContinueGuest:true,loginAnimations:true,productNarration:true,voiceSpeed:1,voiceVolume:100});

export function shoppingControls(policy) {
  return {
    ...shoppingDefaults,
    shoppingEnabled:policy.mode==='shopping',
    qrCheckout:policy.qrCheckout,
    ...Object.fromEntries([...Object.keys(shoppingDefaults),'requireCustomerName','allowContinueGuest','loginAnimations','registration','guestBrowsing']
      .filter(key=>policy[key]!==undefined).map(key=>[key,policy[key]])),
  };
}

export function indianMobile(value='') {
  const compact=(value??'').trim().replace(/[\s()-]/g,'');
  if (!compact) return '';
  if(!/^(?:\+91|91|0)?[6-9]\d{9}$/.test(compact))return null;
  return compact.slice(-10);
}

export function maskedMobile(value) {
  return value ? '+91 ••••••'+value.slice(-4) : '';
}

export const requestLabels={
  pending:'Pending',open:'Pending',retrieved:'Pending',processing:'In Billing',
  completed:'Completed',cancelled:'Cancelled',expired:'Expired',
};

