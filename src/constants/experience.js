import { shoppingDefaults,preferenceDefaults } from '../../Shared/shopping.mjs';
export const experienceDefaults = Object.freeze({
  mode:'showroom', qrCheckout:false, registration:true, guestBrowsing:true, prices:true,
  recentlyViewed:true, favourites:true, voiceAssistant:true, voiceSearch:true,
  viewer3D:true, autoGenerate3D:false, slideshow:true, animations:true,
  promotions:true,offers:true,heroProduct:'', stockDisplay:'last', fullscreen:true, theme:'system', language:'en',
  ...shoppingDefaults,...preferenceDefaults,slideshowMs:2500, animationIntensity:55, cardSize:'large', columns:3,
  inactivityMinutes:5, requestExpirationMinutes:45,
});
export const liveRequestStates = ['open','pending','retrieved','processing'];
export const requestedState = state => state==='open' ? 'pending' : state;
