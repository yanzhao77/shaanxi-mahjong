import { z } from 'zod';
import { avatarCount, feedbackKinds, nicknames, phrases, type Command } from '../shared/protocol.ts';

const tileAction = z.object({
  kind: z.enum(['discard', 'concealedKong', 'addedKong']),
  tile: z.number().int().min(0).max(26),
});
const action = z.union([tileAction, z.object({ kind: z.enum(['win', 'pass', 'pung', 'exposedKong']) })]);
const id = z.string().min(1).max(64);
const token = z.uuidv4();
const code = z.string().regex(/^\d{6}$/);
const scope = { instanceId: token.optional(), entryId: token.optional(), round: z.int().nonnegative().optional() };
const rules = z.object({ rounds: z.union([z.literal(0), z.literal(4), z.literal(8), z.literal(16)]), hints: z.boolean() });
const command = z.discriminatedUnion('type', [
  z.object({ type: z.literal('auth'), id, version: z.int().positive(), credential: z.object({
    kind: z.enum(['resume', 'dev', 'wechat']), value: z.string().min(1).max(256),
  }), legacy: z.object({ code, token }).optional() }),
  z.object({ type: z.literal('takeover'), id }),
  z.object({ type: z.literal('logout'), id }),
  z.object({
    type: z.literal('profile'), id, nickname: z.int().min(0).max(nicknames.length - 1),
    avatar: z.int().min(0).max(avatarCount - 1), version: z.int().positive(),
  }),
  z.object({ type: z.literal('create'), mode: z.enum(['practice', 'friends']), token, id: id.optional(), rules: rules.optional() }),
  z.object({ type: z.literal('join'), code, token, id: id.optional() }),
  z.object({ type: z.literal('watch'), code, token, id: id.optional() }),
  z.object({ type: z.literal('resume'), code, token }),
  z.object({ type: z.literal('ready'), id, ...scope, value: z.boolean().optional() }),
  z.object({ type: z.literal('again'), id, ...scope, value: z.boolean().optional() }),
  z.object({ type: z.literal('leave'), id, ...scope, watching: z.boolean().optional() }),
  z.object({ type: z.literal('act'), id, ...scope, round: z.int().positive(), step: z.int().positive(), action }),
  z.object({ type: z.literal('switch'), id, ...scope, code, watch: z.boolean() }),
  z.object({ type: z.enum(['queue', 'trustee']), id, ...scope, value: z.boolean() }),
  z.object({ type: z.literal('rules'), id, ...scope, rules }),
  z.object({ type: z.literal('remove'), id, ...scope, targetEntryId: token }),
  z.object({ type: z.literal('dismiss'), id, ...scope, confirmed: z.boolean() }),
  z.object({ type: z.literal('vote'), id, ...scope, voteId: token, value: z.boolean() }),
  z.object({ type: z.literal('history'), id, mode: z.enum(['practice', 'friends']).optional(), cursor: z.string().max(100).optional() }),
  z.object({ type: z.literal('record'), id, recordId: z.string().min(1).max(64) }),
  z.object({ type: z.literal('match'), id, matchId: token }),
  z.object({ type: z.literal('feedback'), id, category: z.int().min(0).max(feedbackKinds.length - 1),
    text: z.string().trim().min(1).max(240), recordId: z.string().min(1).max(64).optional() }),
  z.object({ type: z.literal('chat'), id, ...scope, phrase: z.int().min(0).max(phrases.length - 1) }),
]);

export function parseCommand(payload: string): Command | undefined {
  try {
    const parsed = command.safeParse(JSON.parse(payload));
    if (parsed.success) return parsed.data;
  } catch {
    return;
  }
}
