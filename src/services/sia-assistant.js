import { effectiveStockVariant, hasSeparateBaseSize, isWholeUnit, priceLine, productActiveSellingUnits, requiresVariantSelection, resolveSellingUnit } from '../../Shared/pricing.mjs';
import { catalogue, catalogueItem } from './catalogue-view.js';
import { publicCategories } from './categories.js';
import { publicStoreSettings } from './settings.js';
import { answerConversation, classify } from './sia-provider.js';
import { productVideoReply, videoIntent } from './sia-video.js';
import { norm, parseRequest, preferredLanguage, privateText, shadeMatches, stemWord, unitAliases } from './sia-language.js';
import { actionText, money, productText, translation, words } from './sia-messages.js';

const cardLimit = 5;
const localImage = value => /^\/(?:uploads|media)\/[\w%.-]+$/i.test(value || '') ? value : '';
const publicLabel = (value, max = 160) => String(value ?? '').replace(/\p{Cc}/gu, ' ').trim().slice(0, max);
const containsTerm = (label, term) => (' ' + norm(label) + ' ').includes(' ' + norm(term) + ' ');
const budgetQuery = parsed => parsed.max !== undefined || parsed.cheapest || parsed.kit;
const generalOffers = parsed => /^(?:(?:current|today|store) )?(?:offers?|deals?|discounts?)$/.test(parsed.clean);
const selectionQuery = parsed => !!(parsed.shade || parsed.colour || parsed.finish || parsed.undertone || parsed.skin);
const canShop = policy => policy.mode === 'shopping' && policy.shoppingBag;
const greetings = /^(?:hi+|hey|hello|namaste|namaskar|नमस्ते|नमस्कार)[! .]*$/iu;
const generic = /^(?:help|मदद)[?! .]*$/iu;
const adviceQuestion = /\b(?:how (?:to|do|does|can|should)|why|when|what (?:is|are|does|do)|which|better|difference|benefit|benefits|use|apply|routine|advice|tips|safe|good for|bad for|explain|meaning|suggest|recommend|who are you|what can you do|joke|thank)\b|kaise|kyu|kyon|kab|kya hota|farak|antar|fayda|fayde|lagaye|lagate|lagana|use\s*kar|ke baare|samjhao|batao|btao|bataiye|btaiye|kya haal|shukriya|dhanyawad/iu;
const relativeSearch = /\b(?:cheaper|cheapest|similar|more|other|sast[ai]|same|inme|inke)\b|और|सस्ता|इनमें/u;
const shadeRequest = /\bshades?\b|शेड/u;
const bagQuote = /\b(?:bag|cart)\b.*\b(?:total|cost|price)\b|\b(?:total|cost|price)\b.*\b(?:bag|cart)\b|बैग.*कुल|कार्ट.*कुल/u;
const infoPattern = /\b(?:hours|opening time|closing time|closed|open today|address|location|address of|phone|contact|whatsapp|support|returns?|refund|privacy|faq|store policies|terms|timing)\b|समय|कब खुल|बंद|पता|फ़ोन|संपर्क|वापसी|गोपनीयता/u;
const storeReference = /\b(?:surya general store|store|dukaan|dukan|shopping pass|shopping qr|shopping bag|my (?:cart|bag|order|bill|account)|(?:this|your|is|iss|aapki|aapke) (?:site|website|shop|app))\b|स्टोर|दुकान|शॉपिंग/u;
const shortStoreInfo = /^(?:(?:what (?:is|are) )?your |aapka |aapke )?(?:hours|(?:opening|closing) (?:time|hours)|closed|open today|address|location|phone(?: number)?|contact(?: number)?|whatsapp(?: number)?|support|return(?:s| policy)?|refund(?: policy)?|privacy(?: policy)?|faq|terms|timing|समय|पता|फ़ोन|संपर्क|वापसी)[?!. ]*$/u;
const thanks = /^(?:thank(?:s| you)?|thankyou|shukriya|dhanyawad|धन्यवाद|शुक्रिया)[! .]*$/iu;
const navigationCommand = /^(?:(?:please|can you|could you)\s+)?(?:open|go to|take me|navigate to|switch to|change to|activate)\b|खोल(?:ो|ें| दो)|ले चलो|बदल(?:ो|ें)|\b(?:khol(?:o)?|le chalo|lagao)\b/u;

function stockFor(row, variant, unit) {
  const stockKey = effectiveStockVariant(row, variant) || 'base';
  let amount = row.stock?.[stockKey] || 0;
  const useTotalFallback = !variant && !requiresVariantSelection(row) && !hasSeparateBaseSize(row) && amount <= 0 && (row.available || 0) > 0;
  if (row.sealedPackTracking) {
    if (useTotalFallback) {
      const keys = (row.variants || []).filter(v => !v.archived && v.active !== false).map(v => v.key);
      return unit.key
        ? keys.reduce((s, vk) => s + (row.packStock?.[vk]?.packs?.[unit.key] || 0), 0) * 1000
        : keys.reduce((s, vk) => s + (row.packStock?.[vk]?.loose || 0), 0);
    }
    return unit.key ? (row.packStock?.[stockKey]?.packs?.[unit.key] || 0) * 1000 : (row.packStock?.[stockKey]?.loose || 0);
  }
  if (useTotalFallback) amount = row.available;
  return unit.key ? Math.floor(amount / unit.conversion) * 1000 : amount;
}
function unitFor(row, options, settings, variant) {
  const policy = settings.unitPricing;
  const base = { key: '', name: row.unit || 'piece', conversion: 1000 };
  if (options.baseUnit) return base;
  const extra = (row.unitSettings?.customerUnitSelection ?? policy.customerUnitSelection)
    ? productActiveSellingUnits(row, variant, policy) : [];
  if (options.sellUnit) return extra.find(unit => unit.key === options.sellUnit);
  if (options.unit) {
    const name = unitAliases.get(options.unit) || options.unit;
    const isMatch = unit => (unitAliases.get(norm(unit.name)) ?? norm(unit.name)) === name || norm(unit.nameHi) === options.unit;
    return [base, ...extra].find(isMatch);
  }
  return stockFor(row, variant, base) ? base : extra.find(unit => stockFor(row, variant, unit) > 0) || base;
}
function quoteFor(row, variant, unit, quantity, settings) {
  if (!settings.experience.prices) return null;
  const info = resolveSellingUnit(row, variant, unit.key, settings.unitPricing, row.pricingDay);
  if (!info) return null;
  const quoted = priceLine(row, variant, quantity, settings.taxEnabled ? row.tax : 0, 0, row.pricingDay,
    { sellUnit: unit.key, unitQuantity: quantity, policy: settings.unitPricing });
  return { total: quoted.total, unitPrice: quoted.sellingPrice, mrp: info.mrp || 0, savings: quoted.savings, tax: quoted.tax,
    qty: quoted.sellQuantity, unit: publicLabel(info.name, 80), ...(settings.experience.offers && quoted.appliedOffer ? { offer: publicLabel(quoted.appliedOffer) } : {}) };
}
function listedVariant(variant) {
  return { key: variant.key, name: publicLabel(variant.name, 80), color: /^#[\da-f]{6}$/i.test(variant.color || '') ? variant.color : '' };
}
export function productFact(row, parsed, settings, canAdd) {
  const policy = settings.experience;
  const variants = row.variants || [];
  const shades = variants.filter(row => row.color || parsed.shade);
  const matching = shades.filter(row => shadeMatches(row, parsed));
  const metadata = [row.name, row.nameHi, row.description, row.brand, ...(row.tags || []), ...(row.searchKeywords || [])].join(' ');
  const metadataColour = !shades.length && parsed.colour && shadeMatches({ name: metadata }, { colour: parsed.colour });
  if ((parsed.shade || parsed.colour && !metadataColour) && !matching.length) return null;
  if ([parsed.finish, parsed.undertone, parsed.skin].some(term => term && !containsTerm(metadata, term) && !matching.some(shade => containsTerm(shade.name, term)))) return null;
  const requested = parsed.variant && variants.find(variant => variant.key === parsed.variant);
  if (parsed.variant && !requested) return null;
  const candidates = requested ? [requested] : parsed.baseOnly ? [null] : parsed.shade || parsed.colour && !metadataColour ? matching : [null, ...variants];
  const options = candidates.map(variant => {
    const key = variant?.key || '';
    const unit = unitFor(row, parsed, settings, key);
    if (!unit) return null;
    const stock = stockFor(row, key, unit);
    const quantity = parsed.qty ?? (isWholeUnit(unit.name) || stock >= 1000 || stock === 0 ? 1000 : stock);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 9999999 || (isWholeUnit(unit.name) && quantity % 1000)) return null;
    const inStock = stock >= quantity;
    const quote = quoteFor(row, key, unit, quantity, settings);
    return { variant, key, unit, quantity, inStock, quote };
  }).filter(Boolean);
  const viable = options.filter(option => (!parsed.stockOnly || option.inStock) &&
    (parsed.max === undefined || (option.quote && option.quote.total <= parsed.max && option.quote.total >= (parsed.min || 0))));
  const selection = viable.find(option => option.inStock) || viable[0];
  if (!selection) return null;
  const { variant, key, unit, quantity, inStock, quote } = selection;
  const stockShown = policy.stockDisplay !== 'hide';
  const shadeFacts = matching.slice(0, 24).flatMap(shade => {
    const shadeUnit = unitFor(row, parsed, settings, shade.key);
    if (!shadeUnit) return [];
    const available = stockFor(row, shade.key, shadeUnit) >= quantity;
    if (!available && !stockShown) return [];
    const price = quoteFor(row, shade.key, shadeUnit, quantity, settings);
    return [{ ...listedVariant(shade), ...(stockShown ? { inStock: available } : {}), ...(price ? { quote: price } : {}) }];
  });
  return { id: String(row._id), name: publicLabel(row.name), nameHi: publicLabel(row.nameHi), brand: publicLabel(row.brand, 100),
    category: String(row.category), image: (variant?.images || []).map(localImage).find(Boolean) || localImage(variant?.image) || (row.images || []).map(localImage).find(Boolean) || '',
    ...(parsed.details ? { summary: publicLabel(row.description, 420), sku: publicLabel(row.sku, 80), size: row.netQuantity && row.netUnit ? row.netQuantity + ' ' + row.netUnit : '' } : {}),
    ...(stockShown ? { inStock } : {}), quote, shades: shadeFacts,
    shade: variant?.color ? publicLabel(variant.name, 80) : '', model: !!(policy.viewer3D && (row.modelPath || row.spinImages?.length)),
    selection: { variant: key, sellUnit: unit.key, quantity },
    canAdd: !!(canAdd && inStock && (!shades.length || key)) };
}

function destinationAllowed(target, policy, user) {
  if (['login', 'theme', 'home', 'support', 'bills'].includes(target)) return true;
  if (target === 'profile') return !!user;
  if (target === 'register') return policy.registration;
  if (!(policy.guestBrowsing || user)) return false;
  if (target === 'bag' || target === 'list') return canShop(policy);
  if (target === 'offers') return policy.prices && policy.offers;
  if (target === 'recent') return policy.recentlyViewed;
  if (target === 'favourites') return policy.favourites;
  if (target === 'viewer') return policy.viewer3D;
  return true;
}

function smartLocalFallback({ parsed, medicalFlag }, locale) {
  if (medicalFlag) return words('medical', locale);
  if (parsed.finish || parsed.undertone) {
    return translation(locale,
      'You can pick a shade based on undertone: warm shades suit golden/yellow undertones, neutral shades suit balanced tones, and cool shades suit rosy undertones. Want me to show shades in stock?',
      'आप अंडरटोन के हिसाब से शेड चुन सकते हैं: वॉर्म शेड सुनहरे अंडरटोन के लिए, न्यूट्रल संतुलित टोन के लिए और कूल गुलाबी अंडरटोन के लिए अच्छे रहते हैं।',
      'Aap undertone ke hisaab se shade chun sakte hain: warm shade golden tone par, neutral balanced tone par aur cool pink tone par achha lagta hai.');
  }
  return translation(locale,
    'I couldn’t finish a reply just now. Tap Retry to send the same question again.',
    'अभी जवाब पूरा नहीं हो पाया। वही सवाल फिर भेजने के लिए Retry दबाएँ।',
    'Abhi jawab poora nahi ho paaya. Wahi sawaal dobara bhejne ke liye Retry dabaiye.');
}

function storeAnswer(input, branding, locale) {
  if (/\b(?:privacy|returns?|refund|terms|faq)\b|वापसी|गोपनीयता/u.test(input)) {
    const key = /privacy|गोपनीयता/u.test(input) ? 'privacy' : /return|refund|वापसी/u.test(input) ? 'returns' : /faq/.test(input) ? 'faq' : 'terms';
    return publicLabel(branding.policies?.[key], 1400) || '';
  }
  const details = [];
  if (/hours|timing|time|open|closed|बंद|समय|कब खुल/u.test(input) && (branding.opens || branding.closes || branding.closedDay)) {
    const hours = [branding.opens, branding.closes].filter(Boolean).join('–');
    if (hours) details.push(translation(locale, 'Store hours: ', 'स्टोर का समय: ', 'Store timing: ') + hours);
    if (branding.closedDay) details.push(translation(locale, 'Closed: ', 'बंद: ', 'Band: ') + branding.closedDay);
  }
  if (/address|location|पता/u.test(input) && branding.address) details.push(translation(locale, 'Address: ', 'पता: ', 'Pata: ') + branding.address);
  if (/phone|contact|support|फ़ोन|संपर्क/u.test(input) && branding.phone) details.push(translation(locale, 'Store phone: ', 'स्टोर का फ़ोन: ', 'Dukaan ka phone: ') + branding.phone);
  if (/whatsapp/.test(input) && branding.whatsapp) details.push('WhatsApp: ' + branding.whatsapp);
  return details.join('\n');
}

async function readCatalogue(data, settings, zone, signal, filters) {
  const results = [];
  for (let page = 1; page <= (filters ? 3 : 1); page++) {
    const batch = await catalogue({ q: '', availability: 'all', mode: 'all', sort: 'featured', limit: filters ? 24 : 12, page, ...data },
      { ...settings.experience, viewer3D: false }, zone, signal, settings.unitPricing);
    results.push(...batch.items);
    if (results.length >= batch.total || !batch.items.length) break;
  }
  return results;
}
async function readOne(id, settings, zone) {
  if (!id) return null;
  try { return await catalogueItem(id, settings.experience, zone, settings.unitPricing); }
  catch (error) { if (error.status === 404) return null; throw error; }
}
async function quoteCart(cart, settings, zone, canAdd) {
  return Promise.all(cart.map(async line => {
    const row = await readOne(line.id, settings, zone);
    if (!row) return null;
    return productFact(row, { variant: line.variant, sellUnit: line.sellUnit, qty: line.quantity, stockOnly: true,
      baseOnly: !line.variant, baseUnit: !line.sellUnit }, settings, canAdd);
  }));
}
const stopTokens = new Set(['and', 'the', 'for', 'with', 'items', 'item', 'care', 'products', 'product', 'store', 'shop']);
const topicAliases = [
  { query: /\b(?:hair|baal|baalon|balon|hair\s*fall|hairfall|jhad\w*|scalp|dandruff|roosi|shampoo|conditioner|hair\s*oil)\b|बाल|झड़|रूसी|शैम्पू|हेयर/iu, terms: ['hair', 'shampoo', 'conditioner', 'oil', 'serum'] },
  { query: /\b(?:skin|cream|face|chehra|chehre|pimple|pimples|acne|daane|muhase|dhoop|tanning|sunscreen|spf|moisturi[sz]er|cleanser|toner|twacha)\b|त्वचा|चेहरा|क्रीम|दाने|सनस्क्रीन/iu, terms: ['skin', 'face', 'sunscreen', 'cream', 'serum', 'cleanser', 'moistur'] },
  { query: /\b(?:makeup|lipstick|lip|honth|hoth|kajal|eyeliner|mascara|foundation|compact|blush|primer|concealer)\b|मेकअप|लिपस्टिक|काजल/iu, terms: ['makeup', 'lipstick', 'kajal', 'foundation', 'cosmetic'] },
  { query: /\b(?:toys?|dolls?|puzzles?|games?|khilona|khilone|khel|helicopter|tent)\b|खिलौने|खिलौना/iu, terms: ['toy', 'toys', 'game', 'doll', 'puzzle'] },
  { query: /\b(?:baby|bacch[aeo]?|shishu|newborn|infant|diapers?|wipes?)\b|बच्चे|बच्चों|शिशु|डायपर/iu, terms: ['baby', 'diaper', 'wipes', 'infant'] },
  { query: /\b(?:perfumes?|fragrance|scent|deodorant|deo|khushbu|attar)\b|परफ्यूम|इत्र|खुशबू/iu, terms: ['perfume', 'fragrance', 'scent', 'deo'] },
  { query: /\b(?:gifts?|presents?|birthday|anniversary|shadi|shaadi|uphar|tohfa)\b|उपहार|गिफ्ट|तोहफा/iu, terms: ['gift', 'toy', 'perfume', 'purse', 'chocolate'] },
  { query: /\b(?:purse|purses|handbag|clutch|wallet)\b|पर्स/iu, terms: ['purse', 'bag', 'wallet', 'clutch'] },
  { query: /\b(?:school|study|padhai|pen|pencil|notebook|stationery)\b|स्कूल|पढ़ाई|स्टेशनरी/iu, terms: ['school', 'stationery', 'book', 'pen', 'notebook'] },
  { query: /\b(?:clothes|kapde|kapda|lingerie|wear|garment)\b|कपड़े/iu, terms: ['clothes', 'lingerie', 'wear'] },
];
const browseStorePattern = /\b(?:kya kya|kya milta|popular|trending|all products|what do you sell|catalogue|catalog)\b|क्या क्या मिलता/iu;
const topicSkipTokens = new Set(['jhad', 'baal', 'baalon', 'balon', 'roosi', 'dandruff', 'chehra', 'chehre', 'daane', 'muhase', 'honth', 'khilona', 'khilone', 'bacche', 'bacho', 'baccho', 'khushbu']);
function tokensOf(text) {
  return norm(text).split(/\s+/).filter(token => token.length >= 3 && !stopTokens.has(token));
}
function matchingTopics(text) {
  if (!text) return [];
  return topicAliases.filter(entry => entry.query.test(text));
}
function matchCategory(categories, text) {
  if (!text) return null;
  const direct = categories.find(category => [category.name, category.nameHi].filter(Boolean).some(name => containsTerm(text, name)));
  if (direct) return direct;
  const inputTokens = tokensOf(text);
  if (!inputTokens.length) return null;
  const stemmedInput = new Set(inputTokens.map(stemWord));
  let best = null;
  let bestScore = 0;
  for (const category of categories) {
    const names = [category.name, category.nameHi].filter(Boolean);
    for (const name of names) {
      const matches = tokensOf(name).filter(token => inputTokens.includes(token) || stemmedInput.has(stemWord(token))).length;
      if (matches > bestScore) {
        bestScore = matches;
        best = category;
      }
    }
  }
  return best;
}
export function relatedCategories(categories, text) {
  const topics = matchingTopics(text);
  if (!topics.length) return [];
  const scored = [];
  for (const category of categories) {
    const wordsList = tokensOf(`${category.name || ''} ${category.nameHi || ''}`).map(stemWord);
    const score = topics.reduce((sum, topic) => sum + topic.terms.filter(term => wordsList.some(word => word.includes(term) || term.includes(word))).length, 0);
    if (score > 0) scored.push({ category, score });
  }
  return scored.sort((a, b) => b.score - a.score).map(item => item.category);
}
export function alignCardsWithReply(cards, parts) {
  if (!cards?.length || !parts?.length) return cards || [];
  const spoken = norm(parts.map(part => part.text || '').join(' '));
  if (!spoken) return cards;
  const mentioned = cards.filter(card => {
    const full = norm(card.name);
    if (full && spoken.includes(full)) return true;
    const wordsList = tokensOf(card.name).slice(0, 3);
    return wordsList.length >= 2 && wordsList.every(word => spoken.includes(word));
  });
  return mentioned.length ? mentioned : cards;
}
function shopCardFacts(rows, parsed, settings, canAdd, limit = cardLimit) {
  const unique = new Set();
  const cards = [];
  for (const row of rows) {
    if (cards.length >= limit) break;
    const id = String(row._id);
    if (unique.has(id)) continue;
    unique.add(id);
    const fact = productFact(row, { ...parsed, details: true, stockOnly: true }, settings, canAdd) ||
      productFact(row, { ...parsed, details: true, stockOnly: false }, settings, canAdd);
    if (fact) cards.push(fact);
  }
  return cards;
}
async function discoverStoreFallback({ parsed, categoryRows, settings, zone, canAdd, signal }) {
  const categories = categoryRows || await publicCategories();
  const categoryNames = categories.filter(row => !row.parent).map(row => publicLabel(row.name, 60)).filter(Boolean).slice(0, 12);
  const queryText = parsed.clean || parsed.term || parsed.plain;
  const topics = matchingTopics(parsed.plain);
  const relatedCats = relatedCategories(categories, parsed.plain);
  const matchedCategory = matchCategory(categories, queryText) || relatedCats[0] || null;
  const collected = [];
  const seen = new Set();
  const pushRows = rows => {
    for (const row of rows || []) {
      const id = String(row._id);
      if (!seen.has(id)) { seen.add(id); collected.push(row); }
    }
  };
  if (matchedCategory && !signal?.aborted) {
    const filter = { category: String(matchedCategory.parent || matchedCategory._id), ...(matchedCategory.parent ? { subcategory: String(matchedCategory._id) } : {}) };
    pushRows(await readCatalogue({ ...filter, availability: 'in', limit: 12 }, settings, zone, signal, false));
    if (!collected.length && !signal?.aborted) {
      pushRows(await readCatalogue({ ...filter, availability: 'all', limit: 12 }, settings, zone, signal, false));
    }
  }
  const topicTerms = topics.flatMap(topic => topic.terms).slice(0, 4);
  const stemCandidates = [...new Set([
    ...topicTerms,
    parsed.term,
    ...tokensOf(parsed.clean).filter(token => !topicSkipTokens.has(token)),
  ].map(stemWord).filter(Boolean))].slice(0, 5);
  for (const token of stemCandidates) {
    if (collected.length >= cardLimit || signal?.aborted) break;
    pushRows(await readCatalogue({ q: token, availability: 'in', limit: 12 }, settings, zone, signal, false));
  }
  const exactCount = collected.length;
  const allowFeatured = !matchedCategory && !topics.length && !parsed.term &&
    (!queryText.trim() || browseStorePattern.test(parsed.plain));
  if (allowFeatured && collected.length < 4 && !signal?.aborted) {
    const featured = await readCatalogue({ availability: 'in', limit: 24, sort: 'featured' }, settings, zone, signal, false);
    const groups = new Set(collected.map(row => String(row.category)));
    for (const row of featured) {
      if (collected.length >= cardLimit) break;
      if (!groups.has(String(row.category))) { groups.add(String(row.category)); pushRows([row]); }
    }
    pushRows(featured);
  }
  const cards = shopCardFacts(collected, parsed, settings, canAdd, cardLimit);
  return { matchedCategory, categoryNames, cards, relatedMatch: exactCount > 0 || !!matchedCategory };
}
function shopFallbackReply({ parsed, medicalFlag, discovery, currency }, locale) {
  if (medicalFlag) return words('medical', locale);
  if (parsed.finish || parsed.undertone) return words('unknownFinish', locale);
  const { matchedCategory, categoryNames, cards, relatedMatch } = discovery || {};
  const cats = (categoryNames || []).slice(0, 6).join(', ');
  const list = (cards || []).map(card => productText(card, locale, currency)).join('\n');
  if (matchedCategory && cards?.length) {
    const label = locale === 'hi' && matchedCategory.nameHi ? matchedCategory.nameHi : matchedCategory.name;
    return translation(locale,
      `Here are available picks from Surya General Store in ${label}:\n${list}`,
      `सूर्या जनरल स्टोर में ${label} से ये उपलब्ध विकल्प मौजूद हैं:\n${list}`,
      `Surya General Store mein ${label} se yeh available options hain:\n${list}`);
  }
  if (relatedMatch && cards?.length) {
    return translation(locale,
      `Here are matching suggestions available at Surya General Store:\n${list}`,
      `सूर्या जनरल स्टोर में आपकी ज़रूरत से जुड़े ये उपलब्ध विकल्प हैं:\n${list}`,
      `Surya General Store mein aapke sawaal se jude yeh available options hain:\n${list}`);
  }
  const catNote = cats ? translation(locale, ` Available categories: ${cats}.`, ` उपलब्ध श्रेणियाँ: ${cats}।`, ` Available categories: ${cats}.`) : '';
  if (cards?.length) {
    return translation(locale,
      `I help strictly with Surya General Store products, prices, offers, and bills.${catNote} Here are popular in-stock items you can check:\n${list}`,
      `मैं केवल सूर्या जनरल स्टोर के उत्पादों, कीमतों, ऑफ़र और बिल में मदद करती हूँ।${catNote} स्टोर में अभी ये लोकप्रिय उत्पाद उपलब्ध हैं:\n${list}`,
      `Main sirf Surya General Store ke products, prices, offers aur bills mein madad karti hoon.${catNote} Abhi hamari dukaan mein yeh popular items available hain:\n${list}`);
  }
  if (catNote) {
    return translation(locale,
      `I help strictly with Surya General Store products, prices, offers, and bills.${catNote} Tell me which product or category you want to check.`,
      `मैं केवल सूर्या जनरल स्टोर के उत्पादों, कीमतों, ऑफ़र और बिल में मदद करती हूँ।${catNote} बताइए आपको कौन-सा उत्पाद या श्रेणी देखनी है।`,
      `Main sirf Surya General Store ke products, prices, offers aur bills mein madad karti hoon.${catNote} Bataiye aapko kaunsa product ya category dekhni hai.`);
  }
  return smartLocalFallback({ parsed, medicalFlag }, locale);
}

export async function suggestSia({ query = '', product, exclude = [] }, { zone, user, signal }) {
  if (query && (privateText(query) || query.length < 3)) return { items: [] };
  const settings = await publicStoreSettings();
  if (!(settings.experience.guestBrowsing || user?.role === 'Customer')) return { items: [] };
  const shopping = canShop(settings.experience) && (settings.experience.guestShopping || user?.role === 'Customer');
  const parsed = parseRequest(query);
  if (query && !product && (greetings.test(query) || generic.test(query) || ((parsed.navigation || infoPattern.test(parsed.plain)) && !parsed.term))) return { items: [] };
  if ((parsed.max !== undefined && !settings.experience.prices) ||
    (generalOffers(parsed) && !(settings.experience.prices && settings.experience.offers))) return { items: [] };
  const source = product ? await readOne(product, settings, zone) : null;
  const categories = await publicCategories();
  const category = matchCategory(categories, parsed.clean || query) || relatedCategories(categories, parsed.plain)[0];
  const group = category ? {
    category: String(category.parent || category._id), ...(category.parent ? { subcategory: String(category._id) } : {}),
  } : {};
  const categoryOnly = category && [category.name, category.nameHi].some(name => name && norm(name) === parsed.clean);
  const filters = { ...parsed, stockOnly: true };
  const q = categoryOnly || generalOffers(parsed) ? '' :
    selectionQuery(parsed) || shadeRequest.test(parsed.plain) ? parsed.term : parsed.clean || parsed.term;
  const ids = new Set([...exclude, product]);
  const groups = new Set();
  const items = [];
  function collect(rows, diverse = false) {
    for (const row of rows) {
      if (items.length >= 4) break;
      const id = String(row._id);
      if (ids.has(id) || diverse && groups.has(String(row.category))) continue;
      const fact = productFact(row, filters, settings, shopping);
      if (!fact) continue;
      ids.add(id);
      groups.add(fact.category);
      items.push({ id, name: fact.name, nameHi: fact.nameHi, image: fact.image, price: fact.quote?.total, inStock: fact.inStock });
    }
  }
  if (query && !q && !category && !selectionQuery(parsed) && !budgetQuery(parsed) && !parsed.offer && !parsed.stockOnly && !shadeRequest.test(parsed.plain) && !source) return { items };
  const data = { availability: 'in', limit: query ? 16 : 24, q, ...group,
    ...(parsed.offer && settings.experience.prices && settings.experience.offers ? { mode: 'offers' } : {}),
    ...(parsed.shade || shadeRequest.test(parsed.plain) ? { withShades: true } : {}) };
  if (query || !source) {
    const rows = await readCatalogue(data, settings, zone, signal, false);
    collect(rows, !query);
    if (!query && items.length < 4) collect(rows);
    if (query && items.length < 4 && !signal?.aborted) {
      for (const token of [parsed.term, stemWord(q)].filter(t => t && t !== q)) {
        if (items.length >= 4) break;
        collect(await readCatalogue({ ...data, q: token }, settings, zone, signal, false));
      }
    }
    if (query && items.length < 4 && category && data.q && !signal?.aborted) {
      collect(await readCatalogue({ ...data, q: '' }, settings, zone, signal, false));
    }
  }
  if (source && items.length < 4 && !signal?.aborted) {
    const related = { ...data, category: String(source.category),
      subcategory: source.subcategory ? String(source.subcategory) : undefined, q: parsed.term, limit: 18 };
    collect(await readCatalogue(related, settings, zone, signal, false));
    if (!items.length && related.q && !signal?.aborted) {
      collect(await readCatalogue({ ...related, q: '' }, settings, zone, signal, false));
    }
  }
  return { items, currency: settings.currency || 'INR' };
}

export async function answerSia(input, { config, zone, user, signal }) {
  const { message, context = {}, memory = {} } = input;
  const language = preferredLanguage(input.language, message, input.siteLanguage);
  const locales = language === 'both' ? ['en', 'hi'] : [language];
  let currency = 'INR';
  let replyMemory = {};
  const respond = (content, extra = {}) => ({
    mode: 'store', language, currency, memory: replyMemory,
    parts: locales.map(locale => ({ locale, text: typeof content === 'function' ? content(locale) : words(content, locale) })),
    ...extra,
  });
  if (privateText(message)) return respond('privacy');
  const parsed = parseRequest(message);
  if (memory.pending === 'kit' && parsed.max !== undefined && !parsed.term && !parsed.clean) parsed.kit = true;
  if (greetings.test(parsed.plain)) return respond('greeting', { mood: 'welcome' });
  if (generic.test(parsed.plain)) return respond('help');
  if (thanks.test(parsed.plain)) return respond(locale => translation(locale,
    'You’re welcome! Ask me anytime.', 'आपका स्वागत है! जब चाहें मुझसे पूछें।', 'Aapka swagat hai! Jab chahein, mujhse poochhiye.'), { memory });
  const medicalFlag = /\b(?:cure|treat|medication|diagnos[ei]|side effects|pregnan[ct])\b|इलाज|बीमारी|गर्भवती/u.test(parsed.plain);

  const settings = await publicStoreSettings();
  const policy = settings.experience;
  currency = settings.currency || 'INR';
  const shopper = user?.role === 'Customer';
  const browse = policy.guestBrowsing || shopper;
  const canAdd = canShop(policy) && (shopper || policy.guestShopping);
  replyMemory = memory;
  const converse = async ({ products = [], selectedProduct, categories = [], store = false, ...extra } = {}) => {
    if (signal?.aborted) return null;
    const reply = await answerConversation(config, {
      message, language, autoLanguage: input.language === 'auto',
      storeName: settings.name, branding: store ? settings.branding : undefined, currency,
      categories, products, selectedProduct, history: input.history, medicalNote: medicalFlag,
    }, signal);
    return reply && { mode: 'assisted', language, currency, memory: replyMemory, parts: reply.parts, mood: 'success', ...extra };
  };
  const fallback = () => respond(locale => smartLocalFallback({ parsed, medicalFlag }, locale), {
    ...(medicalFlag || parsed.finish || parsed.undertone ? {} : { retryable: true }),
  });
  const replyWithStoreContext = async existingCategories => {
    const discovery = await discoverStoreFallback({ parsed, categoryRows: existingCategories, settings, zone, canAdd, signal });
    const suggestionActions = discovery.matchedCategory
      ? [{ kind: 'navigate', target: 'search', category: String(discovery.matchedCategory.parent || discovery.matchedCategory._id),
        ...(discovery.matchedCategory.parent ? { subcategory: String(discovery.matchedCategory._id) } : {}) }]
      : [];
    const extraCards = discovery.cards.length ? { cards: discovery.cards } : {};
    const extraActions = suggestionActions.length ? { actions: suggestionActions } : {};
    const ai = await converse({
      products: discovery.cards,
      categories: discovery.categoryNames,
      store: true,
      ...extraActions,
    });
    if (ai) {
      const aligned = discovery.cards.length ? alignCardsWithReply(discovery.cards, ai.parts) : [];
      return { ...ai, ...(aligned.length ? { cards: aligned } : {}) };
    }
    return respond(
      locale => shopFallbackReply({ parsed, medicalFlag, discovery, currency }, locale),
      { ...extraCards, ...extraActions, mood: discovery.cards.length ? 'success' : 'notice' },
    );
  };
  const advice = adviceQuestion.test(parsed.plain);
  const mentionsStore = storeReference.test(parsed.plain);
  const wantsNavigation = parsed.navigation && navigationCommand.test(parsed.plain);
  const storeInfo = infoPattern.test(parsed.plain) && (mentionsStore || shortStoreInfo.test(parsed.plain));
  const nonShopRequest = /^(?:what is\s+)?[\d\s+\-*/×÷=().?]+(?:\s*(?:kitn[aei](?:\s+hot[ae])?(?:\s+hai)?|equals?))?[?. ]*$/iu.test(parsed.plain) ||
    (/\b(?:poem|poetry|shayari|story|joke|riddle|essay|code|script|program|python|java|javascript|c\+\+|html|css|sql|algorithm|capital of|president|prime minister|weather|temperature|cricket|football|movie|song|lyrics|homework)\b|कविता|चुटकुला|शायरी|मौसम|राजधानी/iu.test(parsed.plain) &&
      !parsed.term && !mentionsStore);
  if (nonShopRequest) {
    const discovery = browse
      ? await discoverStoreFallback({ parsed: { ...parsed, clean: '', term: '', plain: '' }, settings, zone, canAdd, signal })
      : { categoryNames: [], cards: [] };
    return respond(
      locale => shopFallbackReply({ parsed: { ...parsed, clean: '', term: '' }, medicalFlag: false, discovery: { ...discovery, cards: [] }, currency }, locale),
      { mood: 'notice' },
    );
  }
  const shopping = mentionsStore || storeInfo || parsed.confirmAdd || parsed.stockOnly || parsed.kit || parsed.offer ||
    parsed.term || input.product || (context.selected?.id && parsed.followup) || wantsNavigation;
  const requestedVideo = videoIntent(message);
  if (requestedVideo && (/\b(?:product|iska|iske)\b|उत्पाद|इसका/u.test(parsed.plain) ||
      (!advice && (!/[?¿？]/u.test(parsed.plain) || parsed.show || wantsNavigation || requestedVideo.command !== 'open')))) {
    if (!browse) return respond('signIn', { actions: [{ kind: 'navigate', target: 'login' }] });
    return productVideoReply(requestedVideo, input, { settings, zone, config, signal, respond });
  }
  const nav = (target, options = {}) => {
    if (!destinationAllowed(target, policy, shopper)) return respond('stopped', { mood: 'notice' });
    const action = { kind: 'navigate', target, automatic: wantsNavigation && !parsed.confirmAdd, ...options };
    return respond(locale => actionText(action, locale), { actions: [action] });
  };
  if ((storeInfo || (wantsNavigation && /\b(?:support|contact)\b|सहायता/u.test(parsed.plain))) && !parsed.term && !parsed.confirmAdd) {
    if (wantsNavigation && /support|सहायता/u.test(parsed.plain)) return nav('support');
    const published = storeAnswer(parsed.plain, settings.branding, locales[0]);
    if (published) return respond(locale => storeAnswer(parsed.plain, settings.branding, locale), { actions: [{ kind: 'navigate', target: 'support' }] });
  }
  if (/\b(?:shopping pass|shopping qr|qr code|generate qr|qr kaise)\b|शॉपिंग पास|क्यूआर/u.test(parsed.plain) &&
      (mentionsStore || /^(?:qr code|generate qr(?: code)?)$/u.test(parsed.plain)) && !parsed.term) {
    if (!canShop(policy) || !policy.qrCheckout) return respond('stopped');
    return respond(locale => translation(locale,
      'Add your items to the shopping bag and generate a shopping pass there. Show its QR at the billing counter. You can open My Bills to see available receipts.',
      'उत्पाद शॉपिंग बैग में डालें और वहीं शॉपिंग पास बनाएं। बिलिंग काउंटर पर उसका QR दिखाएं। उपलब्ध रसीदें मेरे बिल में देखें।',
      'Items shopping bag mein daaliye aur wahin shopping pass banaiye. Billing counter par uska QR dikhaiye. Available receipts My Bills mein milengi.'),
      { actions: [{ kind: 'navigate', target: 'bag' }, { kind: 'navigate', target: 'bills' }] });
  }
  if (/\b(?:checkout|pay(?:ment)?|place (?:the|my|an) order)\b|भुगतान|ऑर्डर करो/u.test(parsed.plain) &&
      (mentionsStore || /^(?:checkout|pay|payment|how (?:do i|to) (?:pay|check out)|place (?:the|my|an) order)[?!. ]*$/u.test(parsed.plain)) && !parsed.term) {
    return respond('checkout', { actions: destinationAllowed('bag', policy, shopper) ? [{ kind: 'navigate', target: 'bag' }] : [] });
  }
  if (parsed.confirmAdd && !canAdd) {
    return !shopper && canShop(policy) ? respond('signIn', { actions: [{ kind: 'navigate', target: 'login' }] }) : respond('stopped');
  }
  if (bagQuote.test(parsed.plain) && !parsed.confirmAdd && (mentionsStore || !advice)) {
    if (!destinationAllowed('bag', policy, shopper)) return respond('stopped');
    if (!policy.prices) return respond('hidden');
    const action = { kind: 'navigate', target: 'bag' };
    if (!context.cart) return respond(locale => actionText(action, locale), { actions: [action] });
    if (!context.cart.length) return respond(locale => translation(locale, 'Your shopping bag is empty.', 'आपका शॉपिंग बैग खाली है।', 'Aapka shopping bag khaali hai.'), { actions: [action] });
    const cards = await quoteCart(context.cart, settings, zone, canAdd);
    if (cards.some(card => !card?.quote)) return respond(locale => translation(locale,
      'Some items changed. Open your shopping bag to review current prices and availability.',
      'कुछ उत्पादों की जानकारी बदली है। मौजूदा कीमत और उपलब्धता के लिए शॉपिंग बैग खोलें।',
      'Kuch items change hue hain. Current price aur stock ke liye shopping bag kholiye.'), { actions: [action] });
    const total = cards.reduce((sum, card) => sum + card.quote.total, 0);
    return respond(locale => translation(locale, 'Current shopping bag total: ', 'शॉपिंग बैग का मौजूदा कुल: ', 'Shopping bag ka current total: ') +
      money(total, currency, locale) + '.\n' + cards.map(card => productText(card, locale, currency)).join('\n'), { actions: [action] });
  }
  if (!parsed.confirmAdd && parsed.destination === 'theme' && (wantsNavigation || (!advice && (parsed.navigation || /\b(?:karo|kar do|on)\b/u.test(parsed.plain))))) return nav('theme', { theme: /dark|डार्क/u.test(parsed.plain) ? 'dark' : 'light', automatic: true });
  if (!parsed.confirmAdd && parsed.destination && parsed.destination !== 'viewer' &&
      (wantsNavigation || (parsed.navigation && !advice) || (!parsed.term && !parsed.max && /^(?:offers|cart|bag|home|categories|search|login|register|my bills|shopping list|recently viewed|favourites|profile)$/i.test(parsed.plain)))) {
    return nav(parsed.destination);
  }
  if (!browse) {
    if (shopping && (parsed.confirmAdd || parsed.stockOnly || parsed.kit || parsed.offer || parsed.show || wantsNavigation || input.product)) {
      return respond('signIn', { actions: [{ kind: 'navigate', target: 'login' }] });
    }
    return await converse({ store: storeInfo }) || fallback();
  }
  if (advice && !shopping && !selectionQuery(parsed) && !shadeRequest.test(parsed.plain) &&
      !(memory.results?.length && (parsed.followup || budgetQuery(parsed) || relativeSearch.test(parsed.plain))) &&
      !parsed.compare) return await replyWithStoreContext();
  if (!policy.prices && budgetQuery(parsed)) return respond('hidden');
  if (generalOffers(parsed) && !(policy.prices && policy.offers)) return respond('stopped');

  const remembered = memory.results || [];
  const resultId = parsed.order === -1 ? remembered.at(-1) : remembered[parsed.order];
  const inherit = parsed.followup || relativeSearch.test(parsed.plain) ||
    (!parsed.term && !parsed.shade && (parsed.max !== undefined || selectionQuery(parsed)));
  const directId = context.selected && (!parsed.term || parsed.followup) && (input.product === context.selected.id || parsed.qty || parsed.followup || /price|cost|details|3d|कीमत/u.test(parsed.plain)) ? context.selected.id : '';
  const activeId = resultId || directId || (!parsed.term && (parsed.followup || parsed.qty) ? memory.selected : '');
  const productOptions = { ...parsed,
    details: advice || /\b(?:about|details|description|sku|size|usage|ingredients|compare)\b|जानकारी|सामग्री/u.test(parsed.plain),
    ...(directId && !resultId && !parsed.shade && !parsed.colour ? { variant: context.selected.variant } : {}),
    ...(directId && !resultId && !parsed.unit ? { sellUnit: context.selected.sellUnit, qty: parsed.qty ?? context.selected.quantity } : {}),
    ...(inherit && !parsed.colour && !parsed.shade && !activeId && memory.colour ? { colour: memory.colour } : {}),
    ...(inherit && parsed.max === undefined && !activeId && memory.max ? { max: memory.max } : {}),
  };
  const categoryRows = await publicCategories();
  const categoryNames = categoryRows.filter(row => !row.parent).map(row => publicLabel(row.name, 60)).filter(Boolean).slice(0, 12);
  const topicMatches = relatedCategories(categoryRows, parsed.plain);
  const category = matchCategory(categoryRows, parsed.clean || parsed.plain)
    || topicMatches[0]
    || categoryRows.find(row => String(row._id) === (inherit ? memory.category || context.category : ''));
  const categoryFilter = category ? { category: String(category.parent || category._id), ...(category.parent ? { subcategory: String(category._id) } : {}) } : {};
  const exactQuery = norm(parsed.clean.replace(/\b(?:open|go to|kholo|khol|add|bag|cart|daal|dalo|daalo|show me|view|3d|in|the|to|it|aur|is brand|section)\b/gu, ' ')
    .replace(/खोलो|खोलें|ले चलो|सेक्शन|में|दे दो/gu, ' ')).replace(/^मेरे |^मुझे /u, '');
  const broadQuery = parsed.term || (inherit ? memory.query || context.search || '' : exactQuery);
  const categoryOnly = !!category && [category.name, category.nameHi].filter(Boolean).some(name => norm(name) === exactQuery);
  if (categoryOnly && parsed.navigation) return nav('search', { ...categoryFilter });
  let q = categoryOnly ? '' : (parsed.term && !selectionQuery(parsed) && exactQuery && exactQuery !== parsed.term && !parsed.qty && !parsed.compare && !parsed.offer && !parsed.kit ? exactQuery : broadQuery);
  if (parsed.term && parsed.qty && exactQuery.includes(parsed.term) && exactQuery !== parsed.term) q = exactQuery;
  if (parsed.term && parsed.confirmAdd) q = exactQuery || parsed.term;
  if (!parsed.term && !selectionQuery(parsed) && !parsed.kit && /(?:is brand|this brand|same brand)/u.test(parsed.plain) && memory.brand) q = memory.brand;
  let rows = [];
  if (parsed.kit && parsed.max === undefined) {
    return respond(locale => translation(locale, 'What’s your budget for the makeup kit?', 'मेकअप किट के लिए आपका बजट कितना है?', 'Makeup kit ke liye aapka budget kitna hai?'), { memory: { ...memory, pending: 'kit' } });
  }
  if (activeId || input.product) {
    const row = await readOne(activeId || input.product, settings, zone);
    if (row) rows = [row];
  } else if (parsed.kit && parsed.max !== undefined) {
    const groups = await Promise.all(['lipstick', 'compact', 'kajal', 'nail polish'].map(q => readCatalogue({ q, ...categoryFilter, availability: 'in' }, settings, zone, signal, false)));
    rows = groups.flatMap((group, index) => group.map(row => ({ row, group: index })));
  } else if (parsed.compare && /\b(?:vs|versus|and)\b|और/u.test(parsed.plain)) {
    const parts = parsed.plain.replace(/^compare\s+/i, '').split(/\s+(?:vs\.?|versus|and|और)\s+/u).slice(0, 3);
    rows = (await Promise.all(parts.map(label => readCatalogue({ q: parseRequest(label).clean }, settings, zone, signal, false))))
      .flatMap(group => group.slice(0, 2));
  } else if (selectionQuery(parsed) || shadeRequest.test(parsed.plain) || category || q || parsed.offer || parsed.stockOnly || parsed.max || parsed.cheapest) {
    if ((selectionQuery(parsed) || shadeRequest.test(parsed.plain)) && !parsed.term && (!inherit || !memory.query)) q = '';
    if (generalOffers(parsed)) q = '';
    const withShades = !!(productOptions.shade || shadeRequest.test(parsed.plain) || (!parsed.term && productOptions.colour));
    const data = { q, ...categoryFilter, ...(parsed.offer && policy.prices && policy.offers ? { mode: 'offers' } : {}),
      ...(parsed.stockOnly ? { availability: 'in' } : {}),
      ...(withShades ? { withShades } : {}),
      ...(parsed.cheapest ? { sort: 'price-asc' } : {}) };
    rows = await readCatalogue(data, settings, zone, signal, withShades || selectionQuery(productOptions) || budgetQuery(productOptions));
    if (!rows.length && parsed.term && parsed.term !== q && !parsed.navigation && !parsed.confirmAdd) {
      q = parsed.term;
      rows = await readCatalogue({ ...data, q }, settings, zone, signal, selectionQuery(productOptions) || budgetQuery(productOptions));
    }
    if ((!rows.length || (advice && topicMatches.length && rows.length < cardLimit)) && category && data.q && !parsed.navigation && !parsed.confirmAdd) {
      const catRows = await readCatalogue({ ...data, q: '' }, settings, zone, signal, selectionQuery(productOptions) || budgetQuery(productOptions));
      if (!rows.length) q = '';
      rows = [...rows, ...catRows];
    }
  }
  if (signal?.aborted) return respond('help');
  const unique = new Set();
  let all = rows.flatMap(entry => {
    const row = entry.row || entry;
    if (unique.has(String(row._id))) return [];
    unique.add(String(row._id));
    const fact = productFact(row, { ...productOptions, stockOnly: parsed.stockOnly || parsed.kit }, settings, canAdd);
    return fact ? [{ fact, group: entry.group }] : [];
  });
  if (parsed.navigation || parsed.show || parsed.confirmAdd) {
    const exact = all.filter(({ fact }) => [fact.name, fact.nameHi].some(name => norm(name) === exactQuery));
    if (exact.length) all = exact;
  }
  if (parsed.cheapest || parsed.kit) all.sort((a, b) => (a.fact.quote?.total ?? Infinity) - (b.fact.quote?.total ?? Infinity));
  let kitTotal = 0;
  if (parsed.kit) {
    const groups = new Set();
    all = all.filter(({ fact, group }) => {
      if (group === undefined || groups.has(group) || kitTotal + fact.quote.total > parsed.max) return false;
      groups.add(group);
      kitTotal += fact.quote.total;
      return true;
    });
  }
  const cards = all.slice(0, cardLimit).map(entry => entry.fact);
  if (cards.length) {
    const first = cards[0];
    const single = all.length === 1;
    const { id, selection } = first;
    replyMemory = { query: (q || memory.query || '').slice(0, 100), ...(category ? { category: String(category._id) } : {}), ...(single && first.brand ? { brand: first.brand } : {}),
      ...(productOptions.max !== undefined ? { max: productOptions.max } : {}), ...(productOptions.colour ? { colour: productOptions.colour } : {}),
      results: cards.map(card => card.id), ...(single ? { selected: id } : memory.selected ? { selected: memory.selected } : {}) };
    const actions = [];
    if (single && parsed.confirmAdd && first.canAdd) actions.push({ kind: 'cart', id, ...selection });
    else if (single && (wantsNavigation || (parsed.show && (directId || [first.name, first.nameHi].filter(Boolean).some(name => norm(name) === exactQuery)))) && !parsed.confirmAdd && !parsed.kit) {
      const target = parsed.destination === 'viewer' && first.model ? 'viewer' : 'product';
      actions.push({ kind: 'navigate', target, id, automatic: true });
    }
    else if (parsed.show && !parsed.confirmAdd && !parsed.kit && (q || category) && !single) actions.push({ kind: 'navigate', target: 'search', query: q, ...categoryFilter });
    if (parsed.kit) return respond(locale => words('budgetKit', locale) + ' ' + translation(locale, 'Total ', 'कुल ', 'Total ') + money(kitTotal, currency, locale) +
      '.\n' + cards.map(card => productText(card, locale, currency)).join('\n'), { cards, actions, kitTotal, mood: 'success' });
    if (advice && !parsed.confirmAdd && (!parsed.compare || /\b(?:difference|better|which)\b|फर्क|अंतर|बेहतर/iu.test(parsed.plain))) {
      const reply = await converse({ products: cards, selectedProduct: (activeId || input.product) ? first : undefined, categories: categoryNames, store: true, actions });
      if (reply) {
        const aligned = (activeId || input.product) ? cards : alignCardsWithReply(cards, reply.parts);
        return { ...reply, cards: aligned };
      }
    }
    return respond(locale => (single ? '' : words(parsed.navigation || parsed.confirmAdd ? 'choose' : parsed.compare ? 'compare' : 'options', locale) + '\n') +
      cards.map(card => productText(card, locale, currency)).join('\n'), { cards, actions, mood: 'success' });
  }
  if (wantsNavigation && !parsed.destination && !parsed.confirmAdd && !advice) {
    const intent = await classify(config, parsed.clean.slice(0, 180), signal);
    if (intent && intent !== 'catalogue') {
      if (intent === 'hours' && storeAnswer('hours', settings.branding, locales[0])) return respond(locale => storeAnswer('hours', settings.branding, locale));
      if (intent === 'support') return nav('support');
      if (['home', 'categories', 'search', 'offers', 'login', 'register', 'bills', 'recent', 'list', 'favourites'].includes(intent)) return nav(intent);
    }
  }
  if (wantsNavigation && parsed.destination === 'viewer') return respond('choose', { actions: [{ kind: 'navigate', target: 'search' }] });
  if ((parsed.qty || parsed.unit) && !parsed.term && !activeId && remembered.length > 1) {
    const rows = await Promise.all(remembered.map(id => readOne(id, settings, zone)));
    const choices = rows.filter(Boolean).map(row => productFact(row, {}, settings, canAdd)).filter(Boolean);
    if (choices.length) return respond('choose', { cards: choices });
  }

  return await replyWithStoreContext(categoryRows);
}
