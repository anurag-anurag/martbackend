import { normalizeSearch } from '../../Shared/catalogue-search.mjs';

export const languages = ['auto', 'en', 'hi', 'roman', 'mixed', 'both'];
export const destinations = ['home', 'categories', 'search', 'product', 'bag', 'offers', 'login', 'register', 'profile', 'bills', 'recent', 'list', 'favourites', 'theme', 'viewer'];
export const objectId = /^[a-f\d]{24}$/i;
const catalogueTerms = [
  ['lipstick', /\blip\s*sticks?\b|लिपस्टिक/iu], ['lip gloss', /\blip gloss\b|लिप ग्लॉस/iu],
  ['lip liner', /\blip liners?\b|लिप लाइनर/iu], ['foundation', /\bfoundations?\b|फाउंडेशन/iu],
  ['concealer', /\bconcealers?\b|कंसीलर/iu], ['compact', /\bcompact\b|कॉम्पैक्ट/iu],
  ['eyeshadow', /\beye\s*shadow\b|आईशैडो/iu], ['blush', /\bblush\b|ब्लश/iu],
  ['highlighter', /\bhighlighter\b|हाइलाइटर/iu], ['kajal', /\bkajal\b|काजल/iu],
  ['eyeliner', /\beye\s*liner\b|आईलाइनर/iu], ['mascara', /\bmascara\b|मस्कारा/iu],
  ['nail polish', /\bnail (?:polish|paint)\b|नेल पॉलिश/iu], ['color corrector', /\bcolou?r corrector\b|कलर करेक्टर/iu],
  ['bronzer', /\bbronzer\b|ब्रॉन्जर/iu], ['contour', /\bcontour\b|कंटूर/iu],
  ['eyebrow', /\beye\s*brow\b|आइब्रो/iu], ['shampoo', /\b(?:shampoo|dandruff|roosi)\b|शैम्पू|शैंपू|रूसी/iu],
  ['conditioner', /\bconditioner\b|कंडीशनर/iu], ['hair oil', /\bhair\s*oil\b|हेयर ऑयल|तेल/iu],
  ['hair', /\b(?:hair\s*fall|hairfall|scalp|hair|baal|baalon|balon)\b|बाल(?:ों)?|झड़/iu],
  ['face wash', /\bface\s*wash\b|फेस वॉश/iu], ['sunscreen', /\bsun\s*screen\b|सनस्क्रीन/iu],
  ['serum', /\bserums?\b|सीरम/iu], ['toner', /\btoners?\b|टोनर/iu],
  ['cleanser', /\bcleansers?\b|क्लींजर/iu], ['lotion', /\blotions?\b|लोशन/iu],
  ['soap', /\bsoaps?\b|साबुन/iu], ['perfume', /\bperfumes?\b|इत्र|परफ्यूम/iu],
  ['moisturiser', /\bmoisturi[sz]ers?\b|मॉइस्चराइज़र/iu], ['face cream', /\bface cream\b|\bcreams?\b|फेस क्रीम|क्रीम/iu],
  ['primer', /\bprimers?\b|प्राइमर/iu], ['powder', /\bpowders?\b|पाउडर/iu],
  ['toothpaste', /\btooth\s*pastes?\b|टूथपेस्ट/iu], ['biscuit', /\bbiscuits?\b|बिस्कुट/iu],
  ['chocolate', /\bchocolates?\b|चॉकलेट/iu], ['oil', /\bmustard oil\b|\bcooking oil\b|सरसों/iu],
  ['gift', /\bgifts?\b|\bpresents?\b|उपहार|गिफ्ट/iu], ['jewellery', /\bjewel(?:l)?ery\b|गहने|आभूषण/iu],
  ['toy', /\btoys?\b|\bdolls?\b|\bpuzzles?\b|\bsoft toys?\b|खिलौने|खिलौना/iu],
  ['stationery', /\bstationery\b|\bpens?\b|\bpencils?\b|\bnotebooks?\b|स्टेशनरी|पेन|पेंसिल|कॉपी/iu],
  ['diaper', /\bdiapers?\b|\bbaby wipes?\b|डायपर/iu], ['bottle', /\bbottles?\b|बोतल/iu],
  ['bangle', /\bbangles?\b|\bchoodi(?:yan)?\b|चूड़ी|चूड़ियाँ/iu], ['comb', /\bcombs?\b|कंघी/iu],
];
const hues = [['red', /\bred\b|लाल/u], ['pink', /\bpink\b|गुलाबी/u], ['mauve', /\bmauve\b|मॉव/u], ['nude', /\bnude\b|न्यूड/u], ['coral', /\bcoral\b|कोरल/u], ['brown', /\bbrown\b|भूरा/u], ['berry', /\bberry\b|बेरी/u], ['purple', /\bpurple\b|बैंगनी/u], ['black', /\bblack\b|काला/u], ['gold', /\bgold(?:en)?\b|सुनहरा/u], ['peach', /\bpeach\b|पीच/u], ['beige', /\bbeige\b|बेज/u]];
const families = {
  red: ['crimson', 'scarlet', 'burgundy', 'maroon', 'wine', 'cherry', 'ruby'],
  pink: ['rose', 'fuchsia', 'magenta', 'blush'], mauve: ['dusty rose'], purple: ['violet', 'plum', 'lavender'],
  brown: ['mocha', 'chocolate', 'espresso'], gold: ['golden'], nude: ['beige'],
};
const shortcuts = [
  ['home', /\b(?:home|homepage)\b|होम/u], ['categories', /\bcategor(?:y page|ies)\b|श्रेणियाँ/u],
  ['bag', /\b(?:(?:my|the|shopping) )?(?:cart|bag)\b|शॉपिंग बैग|कार्ट/u],
  ['offers', /\b(?:offers|deals|discounts)\b|ऑफ़र|ऑफर/u], ['login', /\b(?:log\s?in|sign\s?in)\b|लॉगिन/u],
  ['register', /\b(?:register|sign\s?up|create account)\b|रजिस्टर/u], ['profile', /\b(?:profile|my account)\b|प्रोफ़ाइल/u],
  ['bills', /\b(?:(?:my|past|previous) (?:bills|invoices)|bill history|receipts)\b|पुराने बिल|मेर[ेा] बिल|अपने बिल/u],
  ['recent', /\brecently viewed\b|हाल में देखे/u], ['list', /\bshopping list\b|खरीदारी सूची/u],
  ['favourites', /\b(?:favourites|favorites|wishlist)\b|पसंदीदा/u],
  ['theme', /\b(?:dark|light) (?:mode|theme)\b|(?:डार्क|लाइट) थीम/u], ['viewer', /\b3d(?: viewer| model| view)?\b|थ्री डी/u],
  ['search', /^(?:open )?(?:search|products?(?: page)?|all products)$/u],
];
const roman = /\b(?:dikhao|dikha|batao|btao|chahiye|kitn[aei]|wala|wali|karo|kholo|sasta|andar|rupaye|bhejo|kya|kaise|mujhe|lagao|nahi|nhi|hai|hain|tak|khol|rakho|chalao|roko|acch?a|acch?i|kaisa|kaisi|kaun|kauns[aei]|kons[aei]|liye|baare|bare|samjhao|fayda|fayde|farak|lagate|lagana|mein|hum|tum|aap|yaar|bhai|theek|thik|haan|krna|karna|hota|hoti|milega|milegi|sakte|sakti|pooch|puch)\b/iu;
export const norm = value => normalizeSearch(String(value ?? '')).replace(/[०-९]/g, digit => String('०१२३४५६७८९'.indexOf(digit)));
export function stemWord(word) {
  const token = norm(word);
  if (token.length <= 3) return token;
  if (token.endsWith('ies') && token.length > 4) return token.slice(0, -3) + 'y';
  if (/(?:ches|shes|xes|zes|ses)$/.test(token) && token.length > 4) return token.slice(0, -2);
  if (token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  return token;
}
export const privateText = value => /(?:\d[\s+().-]*){9,}|[\w.+-]+@[\w.-]+\.[a-z]{2,}|\b(?:otp|password|api[ -]?key|access token|pin code)\b|ओटीपी|पासवर्ड/iu.test(value);
export function preferredLanguage(choice, message, fallback) {
  if (choice !== 'auto') return choice;
  if (/[\u0900-\u097f]/u.test(message)) return 'hi';
  if (roman.test(message)) return /\b(?:shade|offer|open|budget|under|show|price|matte|lipstick)\b/i.test(message) ? 'mixed' : 'roman';
  return /[a-z]/i.test(message) ? 'en' : fallback || 'en';
}
export function parseRequest(message) {
  const plain = message.toLowerCase().replace(/[०-९]/g, digit => String('०१२३४५६७८९'.indexOf(digit)));
  const range = plain.match(/(?:between|from|range)\s*₹?\s*([\d,.]+)\s*(?:to|and|[-–])\s*₹?\s*([\d,.]+)/u);
  const budget = range || plain.match(/(?:under|below|upto|up to|within|budget(?: of)?|less than|अंदर|तक|₹|\brs\.?)[ \t₹]*([\d,]+(?:\.\d{1,2})?)(?:\s*(?:rupees?|rupaye|रुपये|रुपए))?/u) ||
    plain.match(/([\d,]+(?:\.\d{1,2})?)\s*(?:rupees?|rupaye|रुपये|रुपए)?\s*(?:ke andar|se kam|tak\b|से कम|तक)/u) ||
    plain.match(/^\s*(\d{1,6}(?:\.\d{1,2})?)\s*(?:rupees?|rupaye|रुपये|रुपए)?\s*$/u);
  const paise = value => Math.round(Number(value?.replace(/,/g, '')) * 100);
  const max = paise(range?.[2] || budget?.[1]);
  const min = paise(range?.[1]);
  const unitTerms = 'pieces?|pcs?|packs?|packets?|box(?:es)?|mala|strips?|dozens?|bottles?|cartons?|bundles?|pairs?|kg|grams?|ml|litres?|पीस|पैकेट|डिब्बे|माला|स्ट्रिप|बोतल';
  const quantity = plain.match(new RegExp('(?:^|\\s)([0-9]{1,4}(?:\\.[0-9]{1,3})?)\\s*(' + unitTerms + ')(?=\\s|$|[?!,.])', 'u'));
  const unitMention = plain.match(new RegExp('(?:^|\\s)(' + unitTerms + ')(?=\\s|$|[?!,.])', 'u'));
  const term = catalogueTerms.find(([, re]) => re.test(plain))?.[0] || '';
  const colour = hues.filter(([, re]) => re.test(plain)).map(([name]) => name).join(' ');
  const finish = plain.match(/\b(?:soft matte|matte|glossy|satin|shimmer|metallic|dewy)\b/u)?.[0] || '';
  const undertone = plain.match(/\b(?:warm|cool|neutral)(?: undertone)?\b/u)?.[0] || '';
  const skin = plain.match(/\b(?:fair|light|medium|deep|tan|dark)(?= skin| complexion| tone)\b/u)?.[0] || '';
  const fullShade = plain.match(/(?:\bshade\s+(?:name\s+)?|\bshade\s*#|शेड\s+)([a-z][a-z\d]*(?: [a-z\d]+){0,4}|\d{1,5}|#[\da-f]{6})/u)?.[1]
    ?.replace(/\s+(?:dikhao|chahiye|wala|wali|please|hai|dikha|show|under|of|for)\b.*$/u, '') || '';
  const prefixShade = plain.match(/\b(?:pink|mauve|rose|red|brown|coral|nude|golden|peach)\s+[a-z][a-z\d-]+(?=\s+shade\b)/u)?.[0] || '';
  const hex = plain.match(/#[\da-f]{6}\b/u)?.[0];
  const shade = hex || (!fullShade || catalogueTerms.some(([, re]) => re.test(fullShade)) ||
    /^(?:does|do|dikhao|dikha|chahiye|wala|wali|please|hai|show|available|options?|konsa|kaunsa|what|this|of)\b/.test(fullShade) ? prefixShade : fullShade);
  const clean = norm(plain
    .replace(budget?.[0] || /(?!) /u, ' ')
    .replace(quantity?.[0] || /(?!) /u, ' ')
    .replace(/\b(?:show(?: me)?|find(?: me)?|search(?: for)?|tell me|what (?:is|are)|how (?:much|to|do)|why|when|can i|should i|recommend|suggest|need|want|looking for|do you have|please|available|in[ -]stock|affordable|best|good|better|explain|difference|between|benefits?|uses?|apply|under|below|more|cheaper|cheapest|sasta|sasti|acch?[aei]|sabse|mujhe|mere|mer[ai]|hamare|humare|chacha|mama|papa|mummy|bhai|behen|dost|unk[aei]|unko|isk[aei]|usk[aei]|ji|k|ko|ke|ki|ka|kuch|kya|batao|btao|bataiye|btaiye|dikhao|dikha|dikhana|chahiye|kitn[aei]|kar|karo|karna|krna|kaise|kaun|kauns[aei]|kons[aei]|liye|baare|bare|samjhao|fayda|fayde|farak|lagate|lagaye|lagana|use|hai|hain|hoga|honge|hota|hoti|ho|gaya|gayi|gaye|rha|rhe|rhi|raha|rahe|rahi|mein|me|se|par|pe|na|yaar|makeup kit|routine|compare|versus|vs|details|about|price of|price|cost|of|for|this|that|shades?|finish|colours?|colors?|in|and|or|the|real|products?|options?|anything|ones?|here|wala|wali|do|i|a|some)\b/giu, ' ')
    .replace(/मुझे|मेरे|चाचा|पापा|मम्मी|भाई|बहन|जी|कुछ|दिखाओ|दिखाइए|चाहिए|बताओ|बताइए|समझाओ|कैसे|कौन|क्या|अच्छा|अच्छी|सबसे|लिए|बारे|फ़ायदे|फायदे|फ़र्क|फर्क|लगाते|लगाएं|रहा|रहे|रही|कितना|कितने|कीमत|रुपये|प्रोडक्ट|शेड|रंग|वाला|वाली|वाले|(?:^|\s)(?:का|के|की|है|हैं|में|से|तक|पर|को|होता|होती|हो|गया|गई|गये)(?=\s|$)/gu, ' '));
  const order = plain.match(/\b(first|second|third|fourth|last|pehla|pehli|dusra|dusri|teesra|teesri)\b|पहला|पहली|दूसरा|दूसरी|तीसरा|तीसरी|आखिरी/u)?.[0];
  return {
    plain, clean, term, colour, shade, finish, undertone, skin,
    max: Number.isSafeInteger(max) && max > 0 && max <= 100000000 ? max : undefined,
    min: Number.isSafeInteger(min) && min >= 0 && min < max ? min : undefined,
    qty: quantity ? Math.round(Number(quantity[1]) * 1000) : undefined,
    unit: unitMention?.[1] || '',
    order: order ? (/last|आखिरी/.test(order) ? -1 : /fourth/.test(order) ? 3 : /third|teesr|तीसर/.test(order) ? 2 : /second|dusr|दूसर/.test(order) ? 1 : 0) : undefined,
    navigation: /\b(?:open|go to|take me|le chalo|kholo|khol|navigate|switch|change|lagao|activate)\b|खोल|ले चलो|लगाओ|बदल|बिल देखने/u.test(plain),
    show: /\b(?:show|dikhao|dikha|view)\b|दिखाओ|दिखाइए/u.test(plain),
    confirmAdd: /\b(?:add|daal|dalo|daalo|rakho)\b|जोड़ो|डालो/u.test(plain) && /\b(?:bag|cart)\b|बैग|कार्ट/u.test(plain),
    compare: /\b(?:compare|versus|vs|difference)\b|तुलना|फर्क/u.test(plain),
    kit: /\b(?:makeup kit|makeup routine|makeup combo|makeup set)\b|मेकअप किट/u.test(plain),
    cheapest: /\b(?:cheap(?:er|est)?|lowest|sast[ai])\b|सस्ता|सबसे कम/u.test(plain),
    stockOnly: /\bin[ -]stock\b|\bavailable\b|स्टॉक में/u.test(plain),
    followup: /\b(?:this|that|it|same|yeh?|woh?|inme|isme|usme|unme|iska|iske|isse|is one|what about)\b|यह|इसमें|इसकी|इसके|वह|उसमें|इनमें/u.test(plain),
    offer: /\b(?:offers?|deals?|discounts?)\b|ऑफ़र|ऑफर/u.test(plain),
    destination: shortcuts.find(([, re]) => re.test(plain))?.[0],
  };
}
export function shadeMatches(variant, filters) {
  const label = norm(variant.name);
  if (filters.shade && !(filters.shade.startsWith('#') ? variant.color?.toLowerCase() === filters.shade : label.includes(norm(filters.shade)))) return false;
  if (filters.shade && filters.shade.startsWith('#')) return true;
  if (!filters.colour) return true;
  const words = label.split(' ');
  return filters.colour.split(' ').every(colour => [colour, ...(families[colour] || [])].some(value => value.includes(' ') ? label.includes(value) : words.includes(value)));
}
export const unitAliases = new Map(Object.entries({
  piece: ['piece', 'pieces', 'pc', 'pcs', 'पीस'], packet: ['packet', 'packets', 'pack', 'packs', 'पैकेट'],
  box: ['box', 'boxes', 'डिब्बे'], mala: ['mala', 'माला'], strip: ['strip', 'strips', 'स्ट्रिप'],
  bottle: ['bottle', 'bottles', 'बोतल'], dozen: ['dozen', 'dozens'], carton: ['carton', 'cartons'],
  bundle: ['bundle', 'bundles'], pair: ['pair', 'pairs'], kilogram: ['kg'], gram: ['gram', 'grams'], millilitre: ['ml'], litre: ['litre', 'litres'],
}).flatMap(([key, values]) => values.map(value => [value, key])));
