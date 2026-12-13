import { catalogue, catalogueItem } from './catalogue-view.js';
import { norm, parseRequest } from './sia-language.js';
import { translation } from './sia-messages.js';
import { productVideos } from './product-videos.js';

const commands = [
  ['unmute', /\b(?:unmute|sound on|enable sound)\b|आवाज़ चालू|आवाज चालू|अनम्यूट|aawaz chalu/iu],
  ['mute', /\b(?:mute|sound off|silence)\b|आवाज़ बंद|आवाज बंद|म्यूट|aawaz band/iu],
  ['close', /\b(?:close|dismiss|band (?:kar(?:o|e|na)?|do))\b|बंद (?:करो|करें|कर दो|कर दीजिए)/iu],
  ['pause', /\b(?:pause|stop|roko|rok do)\b|रोको|रोक दो|पॉज़/iu],
  ['play', /\b(?:play|resume|start|chalao|chala do)\b|चलाओ|चला दो|प्ले/iu],
];
const replies = {
  choose: ['Open a product or tell me its exact name to find a video.', 'वीडियो खोजने के लिए उत्पाद खोलें या उसका पूरा नाम बताएं।', 'Video ke liye product kholiye ya poora naam bataiye.'],
  missing: ['I couldn’t find a relevant playable video for this product.', 'इस उत्पाद के लिए चलने वाला कोई संबंधित वीडियो नहीं मिला।', 'Is product ke liye matching playable video nahi mila.'],
  wait: ['The store is checking this video. Please try again shortly.', 'वीडियो की जांच हो रही है। थोड़ी देर में फिर पूछें।', 'Video ki jaanch ho rahi hai, thodi der mein phir poochhiye.'],
  open: ['I can open the product video.', 'मैं उत्पाद का वीडियो खोल सकती हूँ।', 'Main product ka video khol sakti hoon.'],
  play: ['I can play the product video.', 'मैं उत्पाद का वीडियो चला सकती हूँ।', 'Main product ka video chala sakti hoon.'],
  close: ['I can close the product video.', 'मैं उत्पाद का वीडियो बंद कर सकती हूँ।', 'Main product ka video band kar sakti hoon.'],
  pause: ['I can pause the product video.', 'मैं उत्पाद का वीडियो रोक सकती हूँ।', 'Main product ka video rok sakti hoon.'],
  mute: ['I can mute the product video.', 'मैं उत्पाद के वीडियो की आवाज़ बंद कर सकती हूँ।', 'Main product video ki aawaz band kar sakti hoon.'],
  unmute: ['I can turn on sound for the product video.', 'मैं उत्पाद के वीडियो की आवाज़ चालू कर सकती हूँ।', 'Main product video ki aawaz chalu kar sakti hoon.'],
};

export function videoIntent(message) {
  if (!/\bvideos?\b|वीडियो|विडियो/iu.test(message)) return null;
  const command = commands.find(([, pattern]) => pattern.test(message))?.[0] || 'open';
  const remaining = commands.reduce((text, [, pattern]) => text.replace(pattern, ' '), message)
    .replace(/\b(?:videos?|youtube|open|watch|dikhao|ka|please|product)\b|वीडियो|विडियो|दिखाओ|खोलो|उत्पाद/giu, ' ');
  const parsed = parseRequest(remaining);
  return { command, search: parsed.followup || /^(?:इसका|इसकी|इसके|यह|इस)$/u.test(parsed.clean) ? '' : parsed.clean };
}

export async function productVideoReply(intent, input, { settings, zone, config, signal, respond }) {
  const reply = (key, extra = {}) => respond(locale => translation(locale, ...replies[key]), extra);
  const selected = input.context?.selected;
  if (intent.command === 'close') {
    if (!selected?.id) return reply('choose');
    return reply('close', { actions: [{ kind: 'navigate', target: 'video', id: selected.id, command: 'close', variant: selected.variant || '', automatic: true }] });
  }
  const focused = ['pause', 'mute', 'unmute'].includes(intent.command);
  if (focused && !selected?.id) return reply('choose');
  if (!config.YOUTUBE_API_KEY) return reply('missing');
  const policy = { ...settings.experience, viewer3D: false };
  const id = focused || !intent.search ? selected?.id || input.product || input.memory?.selected : input.product;
  let product;
  if (id) {
    try { product = await catalogueItem(id, policy, zone, settings.unitPricing); }
    catch (error) { if (error.status !== 404) throw error; }
  } else if (intent.search) {
    const result = await catalogue({ q: intent.search, availability: 'all', sort: 'featured', mode: 'all', limit: 6, page: 1 }, policy, zone, signal, settings.unitPricing);
    product = result.items.find(item => [item.name, item.nameHi].some(name => norm(name) === intent.search))
      || (result.total === 1 ? result.items[0] : undefined);
  }
  if (!product) return reply('choose');
  const variant = selected?.id === String(product._id) ? selected.variant || '' : '';
  const available = await productVideos(product, variant, config);
  if (available.pending) return reply('wait');
  if (!available.items.length) return reply('missing');
  return reply(intent.command, { actions: [{ kind: 'navigate', target: 'video', id: String(product._id), command: intent.command, variant, automatic: true }] });
}
