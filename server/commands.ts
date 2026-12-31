import { z } from 'zod';
import type { Command } from '../shared/protocol.ts';

const tileAction = z.object({
  kind: z.enum(['discard', 'concealedKong', 'addedKong']),
  tile: z.number().int().min(0).max(26),
});
const action = z.union([tileAction, z.object({ kind: z.enum(['win', 'pass', 'pung', 'exposedKong']) })]);
const id = z.string().min(1).max(64);
const token = z.uuidv4();
const code = z.string().regex(/^\d{6}$/);
const command = z.discriminatedUnion('type', [
  z.object({ type: z.literal('create'), mode: z.enum(['practice', 'friends']), token }),
  z.object({ type: z.literal('join'), code, token }),
  z.object({ type: z.literal('watch'), code, token }),
  z.object({ type: z.literal('resume'), code, token }),
  z.object({ type: z.literal('ready'), id }),
  z.object({ type: z.literal('again'), id, round: z.int().positive().optional() }),
  z.object({ type: z.literal('leave'), id, round: z.int().nonnegative().optional() }),
  z.object({ type: z.literal('act'), id, round: z.int().positive(), step: z.int().positive(), action }),
]);

export function parseCommand(payload: string): Command | undefined {
  try {
    const parsed = command.safeParse(JSON.parse(payload));
    if (parsed.success) return parsed.data;
  } catch {
    return;
  }
}
