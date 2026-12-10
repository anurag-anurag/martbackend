import { createHash } from 'node:crypto';
import { normalizeSearch as normalize } from '../../Shared/catalogue-search.mjs';

const filler = new Set('a an and by the for with of in is ml g kg gm pcs pack piece kit set size cm official product new mini regular standard extra super deep gentle soft buy online girls men women best original black white pink blue red brown nude ivory beige small medium large'.split(' '));
const kinds = [
  ['kajal', /\b(kajal|kohl)\b|काजल/u], ['eyeliner', /\b(eyeliner|eye liner)\b|आईलाइनर/u],
  ['mascara', /\bmascara\b|मस्कारा/u], ['lipstick', /\b(lipstick|lip stick|lip color|lip colour)\b|लिपस्टिक/u],
  ['foundation', /\bfoundation\b|फाउंडेशन/u], ['powder', /\b(compact|face powder|setting powder)\b|पाउडर/u],
  ['shampoo', /\bshampoo\b|शैम्पू|शैंपू/u], ['soap', /\b(soap|bathing bar|bath bar)\b|साबुन/u],
  ['wash', /\b(face wash|facewash|body wash|face cleanser)\b|फेस वॉश/u],
  ['moisturizer', /\b(moisturi[sz]er|face cream|face gel|skin cream)\b|क्रीम/u],
  ['oil', /\boil\b|तेल/u], ['perfume', /\b(perfume|fragrance|eau de parfum)\b|परफ्यूम/u],
  ['sunscreen', /\b(sunscreen|sun screen|sunblock)\b|सनस्क्रीन/u],
];
const types = new Set('kajal kohl eyeliner mascara lipstick foundation compact powder shampoo soap cleansing cleanser wash face cream gel body bathing moisturiser moisturizer oil perfume fragrance sunscreen serum lotion bar spray scrub makeup'.split(' '));
const knownBrands = ['lakme', 'maybelline', 'loreal', 'swiss beauty', 'mamaearth', 'cetaphil', 'ponds', 'renee', 'dermatouch', 'nivea', 'dove', 'vaseline', 'lotus herbals', 'himalaya', 'garnier', 'biotique', 'sugar cosmetics', 'insight cosmetics', 'nykaa', 'faces canada', 'plum', 'colorbar', 'revlon'];
const rejected = /\b(?:counterfeit|fake vs|dupe|giveaway|haul|compilation|vs|versus|alternatives|dupes)\b/u;
const fold = value => normalize(String(value ?? '').normalize('NFKD').replace(/([a-z])\p{M}+/giu, '$1'))
  .replace(/\bmama earth\b/gu, 'mamaearth').replace(/\bl oreal\b/gu, 'loreal').replace(/\bpond s\b/gu, 'ponds');
const contains = (value, part) => (' ' + value + ' ').includes(' ' + part + ' ');
const tokens = value => [...new Set(fold(value).split(' ').filter(token => token.length > 1 && !filler.has(token) && !/^\d+$/.test(token)))];
const category = value => kinds.filter(([, pattern]) => pattern.test(value)).map(([kind]) => kind);

export const videoIdPattern = /^[A-Za-z0-9_-]{11}$/;

export function videoProfile(product, variantKey, region) {
  const name = product.name || product.nameHi || '';
  const latinName = fold(name);
  const variant = variantKey ? product.variants?.find(item => item.key === variantKey) : null;
  const brand = fold(product.brand) || knownBrands.find(item => contains(latinName, item)) || '';
  const brandTokens = new Set(tokens(brand));
  const words = tokens(name).filter(word => !brandTokens.has(word));
  const signature = words.filter(word => !types.has(word));
  if (variantKey && !variant) return null;
  if (!name || !signature.length || (!brand && signature.length < 2)) return null;
  const variantLabel = variant?.name?.trim() || '';
  const variantWords = [...new Set(fold(variantLabel).split(' ').filter(word => word && !/^(default|standard|shade|variant|size)$/.test(word)))];
  const query = [brand && !contains(latinName, brand) ? product.brand || brand : '', name,
    variantLabel && !contains(latinName, fold(variantLabel)) ? variantLabel : ''].filter(Boolean).join(' ').slice(0, 170);
  const key = createHash('sha256').update(JSON.stringify([2, String(product._id), query, region])).digest('hex');
  return { key, query, brand, signature, variantWords, kinds: category(latinName), exactName: latinName };
}

export function playbackCandidate(row, profile, region) {
  const { status, snippet, contentDetails } = row;
  if (!videoIdPattern.test(row.id) || !snippet?.title || !snippet.channelTitle ||
      status?.embeddable !== true || status.privacyStatus !== 'public' || status.madeForKids !== false ||
      (status.uploadStatus && status.uploadStatus !== 'processed') ||
      (snippet.liveBroadcastContent && snippet.liveBroadcastContent !== 'none') ||
      contentDetails?.contentRating?.ytRating === 'ytAgeRestricted') return null;
  const regions = contentDetails?.regionRestriction;
  if (regions?.blocked?.includes(region) || regions?.allowed && !regions.allowed.includes(region)) return null;

  const title = fold(snippet.title);
  const channel = fold(snippet.channelTitle);
  const channelBrand = !!profile.brand && (channel === profile.brand ||
    ['official', 'india', 'beauty', 'cosmetics', 'in', 'global'].some(suffix => channel === profile.brand + ' ' + suffix) ||
    channel === 'official ' + profile.brand);
  const described = fold(snippet.description?.slice(0, 1000));
  const exact = contains(title, profile.exactName);
  const titledBrand = !profile.brand || contains(title, profile.brand) || channelBrand;
  const productKinds = category(title);
  if (rejected.test(title) || !titledBrand ||
      (profile.kinds.length && !profile.kinds.some(kind => productKinds.includes(kind))) ||
      (profile.variantWords.length && !profile.variantWords.every(word => contains(title, word) || channelBrand && contains(described, word)))) return null;

  const overlaps = profile.signature.filter(word => contains(title, word)).length;
  const needed = Math.min(profile.signature.length, profile.brand ? Math.max(1, Math.ceil(profile.signature.length * .66)) : Math.max(2, Math.ceil(profile.signature.length * .8)));
  if (!exact && overlaps < needed) return null;
  return {
    id: row.id, title: snippet.title.slice(0, 150), channel: snippet.channelTitle.slice(0, 100),
    score: (channelBrand ? 30 : 0) + (exact ? 20 : 0) + overlaps * 4,
  };
}
