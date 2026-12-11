import { googleProductDescription } from './product-description-ai.js';
import { cachedProductResearch } from './product-ai-storage.js';

const titlePublishers = [
  ['Minimalist', 'https://beminimalist.co'],
  ['The Derma Co', 'https://thedermaco.com', 'derma co'],
  ['Dot & Key', 'https://www.dotandkey.com', 'dot and key', 'dot key'],
  ['Plum', 'https://plumgoodness.com', 'plum goodness'],
  ['mCaffeine', 'https://www.mcaffeine.com'],
  ['Mamaearth', 'https://mamaearth.in', 'mama earth'],
  ['Lakmé', 'https://www.lakmeindia.com'],
  ['Swiss Beauty', 'https://swissbeauty.in', 'swissbeauty'],
  ['RENEE', 'https://www.reneecosmetics.in', 'renee cosmetics'],
  ['Dermatouch', 'https://dermatouch.com'],
  ['Pilgrim', 'https://discoverpilgrim.com'],
  ['Lotus Herbals', 'https://www.lotusherbals.com'],
].map(([brand, origin, ...aliases]) => ({ brand, origin, aliases: [brand, ...aliases].map(normalize).sort((a, b) => b.length - a.length) }));

const dotBarrier = {
  title:'Ceramides & Hyaluronic Barrier Repair Moisturizer',
  url:'https://www.dotandkey.com/products/dot-key-ceramides-hyaluronic-hydrating-face-cream-i-repairs-skin-barrier-intense-moisturization-sensitive-dry-skin-fragrance-free',
  description:'Vitamins: Vitamin E (tocopheryl acetate). A moisturiser with five ceramides and sodium hyaluronate, formulated to hydrate and support the skin barrier.',
};

function knownBarrierResearch(product) {
  const name=normalize(product.name).replace(sizePattern,'').split(/\s+/).filter(Boolean);
  const supported=new Set(['dot','key','and','ceramide','ceramides','hyaluronic','acid','skin','barrier','repair','moisturizer','moisturiser']);
  const sizes=sizesIn(product.name+' '+product.size);
  const sameBrand=(name.includes('dot')&&name.includes('key'))||['dot key','dot and key'].includes(normalize(product.brand));
  if(!sameBrand||!['hyaluronic','barrier','repair'].every(word=>name.includes(word))||!name.some(word=>/^ceramides?$/.test(word))
    ||name.some(word=>!supported.has(word))||[...sizes].some(item=>item!=='100g')||product.barcode||product.model||product.variant||product.shade||product.quantity)return null;
  return {status:'matched',method:'manufacturer',description:dotBarrier.description+(sizes.size?' Pack size 100 g.':''),
    source:{title:dotBarrier.title,brand:'Dot & Key',url:dotBarrier.url}};
}

function knownGlowResearch(product, size) {
  if (product.barcode || product.model || product.variant || product.shade || product.quantity) return null;
  if ((product.size || size) && !['25g', '50g', '80g'].includes(size)) return null;
  const brand = normalize(product.brand);
  if (brand && !/^(?:(?:fair|glow) (?:and )?lovely|hul|hindustan unilever|unilever)$/.test(brand)) return null;
  const name = normalize(product.name).replace(sizePattern, '').trim().replace(/\s+/g, ' ');
  if (!/^(?:fair (?:and )?lovely(?: glow (?:and )?lovely)?|glow (?:and )?lovely) advanced multi ?vitamin (?:(?:face|serum in) )?cream$/.test(name)) return null;
  return {
    status: 'matched',
    method: 'manufacturer',
    description: 'Vitamins: Vitamin B3 (niacinamide), B6, C and E. A face cream formulated for radiance and smoother-looking skin texture.'
      + (size ? ' Pack size ' + size.replace('g', ' g') + '.' : ''),
    source: {
      title: 'Glow & Lovely Advanced Multi-Vitamin Cream',
      brand: 'Hindustan Unilever',
      url: 'https://www.hul.co.in/brands/beauty-wellbeing/glow-lovely/',
    },
  };
}

const mamaearthResearchItems = [
  {
    name: /^vitamin c daily glow face cream(?: with (?:vitamin c (?:and )?turmeric|turmeric (?:and )?vitamin c))?(?: for skin illumination)?$/,
    title: 'Mamaearth Vitamin C Daily Glow Face Cream with Vitamin C & Turmeric',
    description: 'Vitamins: C, B3 (niacinamide), B5, B6 and E. A lightweight daily face cream with turmeric and glycerin for moisture and radiance.',
    slug: 'vitamin-c-daily-glow-face-cream-with-vitamin-c-turmeric-for-skin-illumination',
    sizes: ['80g', '20g', '150g'],
  },
  {
    name: /^rice dewy bright face ?wash(?: with rice water (?:and )?niacinamide)?(?: for glass skin)?$/,
    title: 'Mamaearth Rice Dewy Bright Face Wash with Rice Water & Niacinamide',
    description: 'Vitamins: B3 (niacinamide) and E (tocopherol). A daily face wash with fermented rice water and glycerin that cleanses the skin and helps retain moisture.',
    slug: 'rice-face-wash-with-rice-water-niacinamide-for-glass-skin',
    sizes: ['100ml', '50ml', '150ml'],
    distinctiveName: true,
  },
];

function knownMamaearthResearch(product, size) {
  if (product.barcode || product.model || product.variant || product.shade || product.quantity) return null;
  const brand = normalize(product.brand);
  const name = normalize(product.name).replace(sizePattern, '').trim().replace(/\s+/g, ' ');
  const brandPrefix = /^mama ?earth /;
  if (brand && !/^mama ?earth$/.test(brand)) return null;
  const title = name.replace(brandPrefix, '');
  const item = mamaearthResearchItems.find(entry=>entry.name.test(title) && (entry.distinctiveName || brand || brandPrefix.test(name)));
  if (!item || ((product.size || size) && !item.sizes.includes(size))) return null;

  const pack = size ? ' Pack size ' + size.replace(/(ml|g)$/, ' $1') + '.' : '';
  const sourceSize = (size || item.sizes[0]).replace(/(ml|g)$/, '-$1');
  return {
    status: 'matched',
    method: 'manufacturer',
    description: item.description + pack,
    source: {
      title: item.title,
      brand: 'Mamaearth',
      url: 'https://mamaearth.in/products/' + item.slug + '-' + sourceSize,
    },
  };
}

const garnier = { brand: 'Garnier', origin: 'https://www.garnier.in', aliases: ['garnier skin naturals', 'garnier'] };
const garnierProducts = [
  {
    title: 'Bright Complete Vitamin C Serum Cream UV',
    sizes: ['23g', '45g'],
    handle: 'bright-complete-vitamin-c-serum-cream-uv',
    specialty: 'Brightening face moisturiser for uneven tone and dark spots, formulated with UV filters.',
    ingredients: ['Ascorbyl Glucoside (Vitamin C)', 'Niacinamide (Vitamin B3)', 'Tocopheryl Acetate (Vitamin E)', 'Yuzu Lemon Extract'],
  },
  {
    title: 'Bright Complete Vitamin C Serum Cream SPF 40 PA+++',
    sizes: ['45g'],
    handle: 'vitamin-c-serum-cream-spf-40',
    specialty: 'Brightening face moisturiser with SPF 40 and PA+++ UV protection.',
    ingredients: ['Ascorbyl Glucoside (Vitamin C)', 'Niacinamide (Vitamin B3)', 'Tocopheryl Acetate (Vitamin E)', 'Yuzu Lemon Extract'],
  },
  {
    title: 'Bright Complete 30X Vitamin C Booster Face Serum',
    sizes: ['15ml', '30ml', '50ml'],
    handle: 'vitamin-c-face-serum',
    ingredients: ['3-O-Ethyl Ascorbic Acid (Vitamin C)', 'Niacinamide (Vitamin B3, 2%)', 'Salicylic Acid (0.5%)', 'Tocopheryl Acetate (Vitamin E)'],
  },
  {
    title: 'Bright Complete Overnight 10% Pure Vitamin C Face Serum',
    sizes: ['15ml', '30ml'],
    handle: 'vitamin-c-overnight-serum',
    ingredients: ['Ascorbic Acid (Vitamin C, 10%)', 'Salicylic Acid', 'Sodium Hyaluronate'],
  },
];

const sizePattern = /\b(\d+(?:\.\d+)?)\s*(ml|millilit(?:er|re)s?|kg|g|gm|grams?|l|ltr|lit(?:er|re)s?|pieces?|pcs)\b/gi;
const blendPattern = /\b(?:combo|bundle|kit|duo|multipack|pack of \d+|\d+\s*pack)\b/;
const strengths = value => new Set(value.match(/\d+(?:\.\d+)?%/g) || []);
const incompleteName = value => /\b(?:with|for|and|of|vitamin|shade)$/.test(value);
const strengthActives = String.raw`(?:vitamin [a-ek](?:\s*\d{1,2})?|niacinamide|retinol|retinal|panthenol|(?:hyaluronic|salicylic|glycolic|azelaic|kojic|ferulic) acid)`;
const percent = String.raw`\d+(?:\.\d+)?%`;
const strengthPattern = new RegExp(
  `\\b(${percent})\\s+(?:(?:pure|stabilized|triple)\\s+)?(${strengthActives})\\b|\\b(${strengthActives})\\s+(${percent})(?![\\d.])`,
  'g',
);
function ingredientStrengths(value) {
  return new Set(Array.from(value.matchAll(strengthPattern), ([, before, ingredient, reversed, after]) =>
    (ingredient || reversed).replace(/\s+/g, '') + ':' + (before || after)));
}
const readingWords = new Set(['a', 'for', 'of', 'the', 'with', 'and', 'face', 'facial', 'pure']);
const cache = new Map();
const sixHours = 6 * 60 * 60 * 1000;

const activeIngredients = [
  [/\b(?:vit(?:amin)?\.?\s*c|ascorbic acid|tetradecyl ascorbate|sodium ascorbyl phosphate|ascorbyl glucoside)\b/i, 'Vitamin C'],
  [/\b(?:vit(?:amin)?\.?\s*a|retinol|retinal(?:dehyde)?|retinyl palmitate)\b/i, 'Vitamin A'],
  [/\b(?:vit(?:amin)?\.?\s*e|tocopherol|tocopheryl(?: acetate)?)\b|\bvit(?:amin)?\.?\s*c\s*\+\s*e\b/i, 'Vitamin E'],
  [/\bvit(?:amin)?\.?\s*b\b(?!\s*\d)/i, 'Vitamin B'],
  [/\b(?:vit(?:amin)?\.?\s*b\s*1|thiamin(?:e)?)\b/i, 'Vitamin B1'],
  [/\b(?:vit(?:amin)?\.?\s*b\s*2|riboflavin)\b/i, 'Vitamin B2'],
  [/\b(?:vit(?:amin)?\.?\s*b\s*3|niacinamide|nicotinamide)\b/i, 'Niacinamide (Vitamin B3)'],
  [/\bvit(?:amin)?\.?\s*b\s*5\b/i, 'Vitamin B5'],
  [/\bpanthenol\b/i, 'Panthenol (provitamin B5)'],
  [/\b(?:vit(?:amin)?\.?\s*b\s*6|pyridoxine)\b/i, 'Vitamin B6'],
  [/\b(?:vit(?:amin)?\.?\s*b\s*7|biotin)\b/i, 'Vitamin B7 (Biotin)'],
  [/\b(?:vit(?:amin)?\.?\s*b\s*9|folic acid)\b/i, 'Vitamin B9'],
  [/\b(?:vit(?:amin)?\.?\s*b\s*12|cyanocobalamin|methylcobalamin)\b/i, 'Vitamin B12'],
  [/\b(?:vit(?:amin)?\.?\s*d3?|cholecalciferol)\b/i, 'Vitamin D'],
  [/\b(?:vit(?:amin)?\.?\s*k)\b/i, 'Vitamin K'],
  [/\bhyaluronic acid\b/i, 'Hyaluronic Acid'],
  [/\bsodium hyaluronate\b/i, 'Sodium Hyaluronate'],
  [/\bsalicylic acid\b/i, 'Salicylic Acid'],
  [/\bferulic acid\b/i, 'Ferulic Acid'],
  [/\bkojic acid\b/i, 'Kojic Acid'],
  [/\bglycolic acid\b/i, 'Glycolic Acid'],
  [/\bazelaic acid\b/i, 'Azelaic Acid'],
  [/\b(?:tea tree oil|melaleuca alternifolia (?:leaf )?oil)\b/i, 'Tea Tree Oil'],
  [/\b(?:aloe vera|aloe barbadensis)\b/i, 'Aloe Vera'],
  [/\bceramides?\b/i, 'Ceramides'],
  [/\bsqualane\b/i, 'Squalane'],
];

function normalize(value = '') {
  return value.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/\bvit\s*c\b/g, 'vitamin c').replace(/\bvitc\b/g, 'vitamin c')
    .replace(/\bspf\s*(?=\d)/g, 'spf ').replace(/(\d)\s+%/g, '$1%').replace(/[^\p{L}\p{N}%.]+/gu, ' ').trim();
}

function sizeKey(value, unit) {
  if (/^(ml|milli)/i.test(unit)) return Number(value) + 'ml';
  if (/^l/i.test(unit)) return (Number(value) * 1000) + 'ml';
  if (/^kg/i.test(unit)) return (Number(value) * 1000) + 'g';
  if (/^g/i.test(unit)) return Number(value) + 'g';
  return Number(value) + 'pcs';
}

function sizesIn(value) {
  return new Set(Array.from(value.matchAll(sizePattern), ([, amount, unit]) => sizeKey(amount, unit)));
}

function publisherPrefix(value, publisher) {
  return publisher.aliases.find(alias => value === alias || value.startsWith(alias + ' '));
}

function productWords(value, publisher) {
  const bare = value.slice((publisherPrefix(value, publisher) || '').length);
  return new Set(bare.replace(sizePattern, '').replace(/\b\d+(?:\.\d+)?%/g, '').split(/[.\s]+/)
    .filter(word => word && !readingWords.has(word))
    .map(word => (publisher === garnier && word === 'night' ? 'overnight' : word)));
}

function selectCandidates(products, identity) {
  const { publisher, words, requestedSize, concentration, activeStrengths, bundle } = identity;
  return products.flatMap(product => {
    if (typeof product.title !== 'string' || typeof product.handle !== 'string' || !/^[a-z0-9-]+$/.test(product.handle)) return [];
    const title = normalize(product.title);
    const titleSizes = sizesIn(title);
    const candidateWords = productWords(title, publisher);
    const candidateStrengths = strengths(title);
    const candidateActives = ingredientStrengths(title);
    if (bundle !== blendPattern.test(title) || (requestedSize && titleSizes.size && !titleSizes.has(requestedSize))
      || [...words].some(word => !candidateWords.has(word))
      || [...concentration].some(value => !candidateStrengths.has(value))
      || [...activeStrengths].some(value => !candidateActives.has(value))) return [];
    const exact = candidateWords.size === words.size && candidateStrengths.size === concentration.size;
    return [{ ...product, exact, titleSizes }];
  });
}

function cleanText(value = '') {
  return value.replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/gi, '')
    .replace(/<[^>]*>/g, ' ').replace(/&(?:nbsp|#160);/gi, ' ')
    .replace(/&amp;/gi, '&').replace(/&(?:ndash|mdash|#8211|#8212);/gi, ' - ')
    .replace(/\s+/g, ' ').trim();
}

function ingredientsIn(product) {
  const sourceText = cleanText((product.body || '').slice(0, 9000)).slice(0, 760);
  const statements = sourceText.split(/(?<=[.!?])\s+/).filter(text =>
    /\b(?:contains?|made with|enriched with|formulated with|infused with|powered by|ingredients?)\b/i.test(text)
    && !/\b(?:free\s+(?:from|of)|without|not|unlike|compared|pair\s+with|follow\s+with|than|avoid|other\s+products?)\b/i.test(text));
  const evidence = [cleanText(product.title), ...statements];
  return activeIngredients.filter(([pattern]) => evidence.some(text => pattern.test(text))).map(([, label]) => label);
}

async function publicCatalogueJson(url) {
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Manufacturer catalogue unavailable');
  return response.json();
}

async function lookup(identity) {
  const { publisher, requestedSize, query } = identity;
  const staticSource = publisher === garnier;
  let products = garnierProducts;
  if (!staticSource) {
    const searchUrl = new URL('/search/suggest.json', publisher.origin);
    searchUrl.search = new URLSearchParams({
      q: query,
      'resources[type]': 'product',
      'resources[limit]': '8',
      'resources[options][fields]': 'title,variants.title',
    });
    const response = await publicCatalogueJson(searchUrl);
    products = response.resources?.results?.products || [];
  }

  const candidates = selectCandidates(products, identity);
  if (!candidates.length) return { status: 'no-match' };
  const exact = candidates.filter(candidate => candidate.exact);
  const shortlisted = exact.length ? exact : candidates;
  if (shortlisted.length > 3 || (!requestedSize && shortlisted.length > 1)) return { status: 'ambiguous' };
  const verified = await Promise.all(shortlisted.map(async product => {
    const path = '/products/' + product.handle;
    if (staticSource) return !requestedSize || product.sizes.includes(requestedSize) ? product : null;
    if (!requestedSize || product.titleSizes.size) return product;
    const details = await publicCatalogueJson(new URL(path + '.js', publisher.origin));
    return details.variants?.some(variant => sizesIn(String(variant.title || '')).has(requestedSize)) ? product : null;
  }));
  const matches = verified.filter(Boolean);
  if (matches.length !== 1) return { status: matches.length ? 'ambiguous' : 'no-match' };

  const product = matches[0];
  const sourceUrl = new URL(staticSource
    ? '/about-our-brands/skin-naturals/bright-complete/' + product.handle
    : '/products/' + product.handle, publisher.origin).href;
  const title = cleanText(product.title).slice(0, 180);
  const name = publisherPrefix(normalize(title), publisher) ? title : publisher.brand + ' ' + title;
  const ingredients = staticSource ? product.ingredients : ingredientsIn(product);
  const size = requestedSize && !product.titleSizes.has(requestedSize)
    ? ' Pack size ' + requestedSize.replace(/(\d)(ml|g|pcs)$/, '$1 $2') + '.'
    : '';
  const vitamins=[...new Set(ingredients.flatMap(item=>item.match(/\bVitamin\s+[A-EK](?:\d{1,2})?\b/gi)||[]))];
  const description = [vitamins.length?'Vitamins: '+vitamins.join(', ')+'.':'', name + '.', product.specialty, ingredients.length ? 'Key ingredients include ' + ingredients.join(', ') + '.' : '', size.trim()].filter(Boolean).join(' ');
  return { status: 'matched', description, source: { title, brand: publisher.brand, url: sourceUrl } };
}

function validProductInput({ name, brand = '', size = '' }) {
  return typeof name === 'string' && typeof brand === 'string' && typeof size === 'string'
    && name.length <= 160 && brand.length <= 70 && size.length <= 26;
}

function webMatch(input, result, requestedSize) {
  const title = normalize(result.source.title);
  const required = normalize(input.name);
  const brand = normalize(input.brand);
  const origin = new URL(result.source.url).origin;
  const official = [...titlePublishers, garnier].find(publisher=>publisher.origin===origin
    && (publisherPrefix(required,publisher)||publisher.aliases.includes(brand)));
  const words = value => new Set(normalize(value).replace(sizePattern, '').replace(/\b\d+(?:\.\d+)?%/g, '')
    .split(/[.\s]+/).filter(word => word && word !== 'and' && word !== 'with' && word !== 'the'));
  const titleWords = words(title);
  const requestedName = official ? required.slice(publisherPrefix(required,official)?.length||0).trim() : required;
  const [productName, ...ingredientClauses] = requestedName.split(' with ');
  const exactTitle = [...words(requestedName)].every(word => titleWords.has(word));
  const productNameWords = words(productName);
  let confirmedIngredients = false;
  if (official && ingredientClauses.length === 1 && productNameWords.size >= 2 && [...productNameWords].every(word => titleWords.has(word))) {
    const ingredientWords = words([...result.info.ingredients, ...result.info.vitamins].join(' '));
    confirmedIngredients = [...words(ingredientClauses[0])].every(word => titleWords.has(word) || ingredientWords.has(word));
  }
  const titleStrengths = strengths(title);
  const titleActives = ingredientStrengths(title);
  return (exactTitle || confirmedIngredients)
    && (!brand || official?.aliases.includes(brand) || [...words(brand)].every(word => titleWords.has(word)))
    && blendPattern.test(required) === blendPattern.test(title)
    && [...strengths(required)].every(value => titleStrengths.has(value))
    && [...ingredientStrengths(required)].every(value => titleActives.has(value))
    && (!requestedSize || sizesIn(result.packSize).has(requestedSize))
    && [input.model,input.variant,input.shade,input.quantity].filter(Boolean).every(value=>[...words(value)].every(word=>titleWords.has(word)));
}

export async function productDescription(input, config, signal) {
  if (!validProductInput(input)) return { status:'no-match' };
  if (config?.PRODUCT_AI_ENABLED !== 'true') return {status:'disabled'};
  const product = Object.fromEntries(['name','brand','size','barcode','model','variant','shade','quantity','category']
    .map(key=>[key,(input[key]||'').replace(/\s+/g,' ').trim()]));
  const normalized = normalize(product.name);
  if ((!product.barcode && normalized.split(/\s+/).length < 2) || incompleteName(normalized)) return {status:'incomplete'};
  const sizes = sizesIn(normalized+' '+product.size);
  if (sizes.size>1) return {status:'ambiguous'};
  const [requestedSize]=sizes;
  const known=knownBarrierResearch(product) || knownGlowResearch(product, requestedSize) || knownMamaearthResearch(product, requestedSize);
  if(known)return known;
  const run=async()=>{
    const web=await googleProductDescription(config,product,signal);
    if(web.status==='cancelled') return web;
    if(web.status==='matched'&&webMatch(product,web,requestedSize)&&(!product.barcode||web.info.barcode===product.barcode)) {
      const size=requestedSize?' Pack size '+requestedSize.replace(/(\d)(ml|g|pcs)$/, '$1 $2')+'.':'';
      return {...web,description:web.description+size};
    }
    const exactFallbackAllowed=!product.barcode&&!product.model&&!product.variant&&!product.shade&&!product.quantity;
    const fallback=exactFallbackAllowed?await productSpecifications(product):{status:'no-match'};
    if(fallback.source) fallback.info={productTitle:fallback.source.title,brand:fallback.source.brand,packSize:product.size};
    return {...fallback, aiStatus:web.status==='matched'?'no-match':web.status,sources:web.sources,retrievedAt:web.retrievedAt};
  };
  if(!config.PRODUCT_SERPAPI_KEY) return run();
  try{return await cachedProductResearch(product,config,run);}
  catch{return {status:'unavailable'};}
}

export function productSpecifications({ name, brand = '', size = '' }) {
  if (!validProductInput({ name, brand, size })) return { status: 'no-match' };
  const fullName = normalize(name);
  if (!fullName || incompleteName(fullName)) return { status: 'incomplete' };
  const publishers = [...titlePublishers, garnier];
  const publisher = publishers.find(item => publisherPrefix(fullName, item))
    || publishers.find(item => item.aliases.includes(normalize(brand)));
  if (!publisher) return { status: 'unsupported' };
  const words = productWords(fullName, publisher);
  if (words.size < 2) return { status: 'incomplete' };
  const combined = sizesIn(fullName + ' ' + size);
  if (combined.size > 1) return { status: 'ambiguous' };
  const [requestedSize] = combined;
  const query = fullName.slice((publisherPrefix(fullName, publisher) || '').length).replace(sizePattern, '').trim();
  const identity = { publisher, words, requestedSize, query, concentration: strengths(fullName),
    activeStrengths: ingredientStrengths(fullName), bundle: blendPattern.test(fullName) };
  const key = JSON.stringify([publisher.brand, fullName, requestedSize]);
  const previous = cache.get(key);
  if (previous && previous.until > Date.now()) return previous.result;
  if (cache.size >= 250) cache.delete(cache.keys().next().value);
  const entry = { until: Date.now() + sixHours, result: null };
  entry.result = lookup(identity).catch(() => {
    entry.until = Date.now() + 30_000;
    return { status: 'unavailable' };
  });
  cache.set(key, entry);
  return entry.result;
}
