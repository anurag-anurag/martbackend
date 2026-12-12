import { Schema,str, integer, embedded, model } from './schema.js';
import { experienceDefaults } from '../constants/experience.js';

const fields=Object.fromEntries(Object.entries(experienceDefaults).map(([key,value])=>[key,typeof value==='boolean'?Boolean:typeof value==='number'?Number:String]));

export const StoreSettings = model("StoreSettings", {
  key: str({ unique: true, default: "store" }),
  name: str({ default: "Surya General Store" }),
  logo: str(),
  demo: { type: Boolean, default: false },
  address: str(),
  phone: str(),
  currency: str({ default: "INR" }),
  taxEnabled: { type: Boolean, default: false },
  taxId: str(),
  invoicePrefix: str({ default: "SM" }),
  invoiceFooter: str({ default: "Thank you for shopping with us." }),
  locale: str({ default: "en" }),
  theme: str({ default: "system" }),
  customerExperience:{type:embedded(fields),default:undefined},
  notificationDefaults:{type:Schema.Types.Mixed,default:undefined},
  branding:{type:Schema.Types.Mixed,default:undefined},
  whatsappBilling:{type:embedded({mode:String,automatic:Boolean,pdf:Boolean,retry:Boolean,english:String,hindi:String}),default:undefined},
  unitPricing:{type:embedded({multiUnitSelling:Boolean,autoPackConversion:Boolean,autoQuantityOffers:Boolean,showPackSavings:Boolean,showOfferSuggestions:Boolean,customerUnitSelection:Boolean}),default:undefined},
  requestRevision:{type:Number,default:0},
  kioskMinutes: integer({ default: 0, min: 0, max: 30 }),
  lowStockDefault: integer({ default: 5000 }),
  expiryDays: integer({ default: 30 }),
  reorderMultiplier: integer({ default: 2, min: 1 }),
  alerts: {
    stock: { type: Boolean, default: true },
    expiry: { type: Boolean, default: true },
    supplier: { type: Boolean, default: true },
    daily: { type: Boolean, default: true },
  },
});
