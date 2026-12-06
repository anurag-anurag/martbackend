import { z } from 'zod';
import { noticeKinds,profiles } from '../../Shared/feedback.mjs';

const clock=z.string().regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/).or(z.literal(''));
const fields={enabled:z.boolean().optional(),sound:z.boolean(),vibration:z.boolean(),volume:z.number().int().min(0).max(100),desktop:z.boolean(),desktopAllowed:z.boolean(),
  quietStart:clock,quietEnd:clock,critical:z.boolean(),profiles:z.partialRecord(z.enum(profiles),z.boolean()),muted:z.array(z.enum(noticeKinds)).max(noticeKinds.length)};
export const personalFeedback=z.object(fields).omit({desktopAllowed:true}).partial().strict();
export const storeFeedback=z.object(fields).strict();

