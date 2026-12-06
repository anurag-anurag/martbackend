import { requireThat } from '../domain.js';

const AUDIO_CACHE = new Map();
const TRANSLATE_CACHE = new Map();
const MAX_AUDIO_CACHE = 64;
const MAX_TRANSLATE_CACHE = 250;
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';

function remember(cache, key, value, limit) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > limit) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
}

export function splitSpeechChunks(text, maxLength = 170) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const clauses = clean.split(/(?<=[.।?!,;:])\s+/u).filter(Boolean);
  const chunks = [];
  let current = '';

  const pushWordWrapped = (segment) => {
    for (const word of segment.split(' ')) {
      if (!word) continue;
      if (word.length > maxLength) {
        if (current) { chunks.push(current); current = ''; }
        for (let i = 0; i < word.length; i += maxLength) {
          chunks.push(word.slice(i, i + maxLength));
        }
        continue;
      }
      const next = current ? `${current} ${word}` : word;
      if (next.length > maxLength) {
        if (current) chunks.push(current);
        current = word;
      } else {
        current = next;
      }
    }
  };

  for (const clause of clauses) {
    if (clause.length > maxLength) {
      pushWordWrapped(clause);
      continue;
    }
    const next = current ? `${current} ${clause}` : clause;
    if (next.length > maxLength) {
      if (current) chunks.push(current);
      current = clause;
    } else {
      current = next;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export async function translateEnglishToHindi(text, signal) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (/^[\u0900-\u097F\d\s.,'’"()\-+/|%:₹]+$/u.test(clean)) return clean;

  if (TRANSLATE_CACHE.has(clean)) {
    const cached = TRANSLATE_CACHE.get(clean);
    remember(TRANSLATE_CACHE, clean, cached, MAX_TRANSLATE_CACHE);
    return cached;
  }

  requireThat(process.env.NODE_ENV !== 'test', 503, 'Translation is offline in test mode.');
  const combinedSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(5000)])
    : AbortSignal.timeout(5000);
  const endpoint =
    'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=hi&dt=t&q=' +
    encodeURIComponent(clean);
  const response = await fetch(endpoint, {
    headers: { 'User-Agent': USER_AGENT },
    signal: combinedSignal,
  });
  requireThat(response.ok, 503, 'Translation service is temporarily unavailable.');
  const payload = await response.json();
  const translated = Array.isArray(payload?.[0])
    ? payload[0].map((part) => (Array.isArray(part) ? part[0] || '' : '')).join('').trim()
    : '';
  requireThat(translated, 503, 'Translation returned empty output.');
  remember(TRANSLATE_CACHE, clean, translated, MAX_TRANSLATE_CACHE);
  return translated;
}

export async function synthesizeSpeech(text, lang = 'en', signal) {
  const locale = lang === 'hi' ? 'hi' : 'en';
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  requireThat(clean.length > 0, 400, 'Speech text is required.');
  const cacheKey = `${locale}:${clean}`;
  if (AUDIO_CACHE.has(cacheKey)) {
    const cached = AUDIO_CACHE.get(cacheKey);
    remember(AUDIO_CACHE, cacheKey, cached, MAX_AUDIO_CACHE);
    return cached;
  }

  requireThat(process.env.NODE_ENV !== 'test', 503, 'External speech synthesis is disabled in tests.');

  let prepared = clean;
  if (locale === 'hi') {
    const segments = splitSpeechChunks(clean, 300);
    const localized = await Promise.all(
      segments.map(async (segment) => {
        const latinCount = (segment.match(/[A-Za-z]{3,}/g) || []).length;
        if (latinCount < 4) return segment;
        try {
          return await translateEnglishToHindi(segment, signal);
        } catch {
          return segment;
        }
      }),
    );
    prepared = localized.join(' ');
  }

  const chunks = splitSpeechChunks(prepared, 175);
  const tl = locale === 'hi' ? 'hi-IN' : 'en-IN';
  const buffers = [];
  for (const chunk of chunks) {
    const combinedSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(6000)])
      : AbortSignal.timeout(6000);
    const url =
      `https://translate.google.com/translate_tts?ie=UTF-8&tl=${tl}&client=tw-ob&q=` +
      encodeURIComponent(chunk);
    const response = await fetch(url, {
      headers: {
        'User-Agent': USER_AGENT,
        Referer: 'https://translate.google.com/',
      },
      signal: combinedSignal,
    });
    requireThat(response.ok, 503, 'Human speech service is temporarily unavailable.');
    const contentType = response.headers.get('content-type') || '';
    const bytes = Buffer.from(await response.arrayBuffer());
    requireThat(contentType.includes('audio') && bytes.length > 100, 503, 'Invalid speech audio stream.');
    buffers.push(bytes);
  }

  const audio = Buffer.concat(buffers);
  remember(AUDIO_CACHE, cacheKey, audio, MAX_AUDIO_CACHE);
  return audio;
}
