import { z } from 'zod';
import * as v from '../validation.js';
import { synthesizeSpeech, translateEnglishToHindi } from '../services/speech.js';

const speechQuery = z.object({
  text: z.string().trim().min(1).max(1500),
  lang: z.enum(['en', 'hi']).default('en'),
});

const translateQuery = z.object({
  text: z.string().trim().min(1).max(240),
  to: z.enum(['hi']).default('hi'),
});

export const speechAudio = async (req, res) => {
  const { text, lang } = v.validate(speechQuery, req.query);
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  try {
    const audio = await synthesizeSpeech(text, lang, controller.signal);
    if (controller.signal.aborted) return;
    res.set('Content-Type', 'audio/mpeg');
    res.set('Cache-Control', 'public, max-age=3600');
    res.set('Cross-Origin-Resource-Policy', 'cross-origin');
    res.send(audio);
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    res.removeListener('close', abort);
  }
};

export const translateAdminText = async (req, res) => {
  const { text, to } = v.validate(translateQuery, req.query);
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once('close', abort);
  try {
    const translated = to === 'hi' ? await translateEnglishToHindi(text, controller.signal) : text;
    if (!controller.signal.aborted) res.json({ text, translated });
  } catch (error) {
    if (!controller.signal.aborted) throw error;
  } finally {
    res.removeListener('close', abort);
  }
};
