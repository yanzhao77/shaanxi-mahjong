import { seats, type Command, type Seat, type Snapshot } from '../shared/protocol.ts';
import { automaticAction } from './bot.ts';
import { applyAction, availableActions, newRound, type Round } from './rules.ts';

type Member = { token: string; bot: boolean; covering?: boolean; ready: boolean; rematch: boolean; score: number; receipts: string[] };
export type Room = {
  code: string;
  mode: Snapshot['mode'];
  members: (Member | null)[];
  revision: number;
  roundNumber: number;
  round?: Round;
  departedScores?: Partial<Record<Seat, number>>;
  settledScores?: number[];
  spectators?: string[];
  openSeats?: Seat[];
  openedAt: number;
  updatedAt: number;
  phaseStartedAt: number;
};

export type Timing = { bot: number; discard: number; claim: number };
export const defaultTiming: Timing = { bot: 480, discard: 45_000, claim: 12_000 };
export type GameCommand = Extract<Command, { id: string }>;
export const makeMember = (token: string, bot = false): Member => ({
  token, bot, ready: bot, rematch: bot, score: 0, receipts: [],
});

const active = (room: Room) => room.round && room.round.phase.kind !== 'end';

export function seatFor(room: Room, token: string): Seat | null | undefined {
  return seats.find(seat => room.members[seat]?.token === token) ?? (room.spectators?.includes(token) ? null : undefined);
}

export function fillSeat(room: Room, seat: Seat, token: string) {
  room.members[seat] = makeMember(token);
  room.spectators = room.spectators?.filter(candidate => candidate !== token);
  room.openSeats = room.openSeats?.filter(candidate => candidate !== seat);
}

export function promoteSpectators(room: Room, online: ReadonlySet<string>) {
  for (const seat of room.openSeats ?? []) {
    const waiting = room.spectators?.find(token => online.has(token));
    if (!waiting) return;
    fillSeat(room, seat, waiting);
  }
}

export function vacantSeat(room: Room) {
  if (active(room)) return;
  return seats.find(seat => !room.members[seat] || room.members[seat]?.covering);
}

export function makeRoom(code: string, mode: Room['mode'], token: string, now: number, deal = newRound): Room {
  const room: Room = {
    code, mode, members: [makeMember(token), null, null, null], revision: 1,
    roundNumber: 0, openedAt: now, updatedAt: now, phaseStartedAt: now,
  };
  if (mode === 'practice') {
    for (const seat of [1, 2, 3]) room.members[seat] = makeMember('', true);
    startRound(room, now, deal);
  }
  return room;
}

function startRound(room: Room, now: number, deal: typeof newRound) {
  const previous = room.round?.phase;
  room.round = deal(previous?.kind === 'end' ? previous.result.nextDealer : 0);
  room.roundNumber += 1;
  room.phaseStartedAt = now;
  delete room.settledScores;
  delete room.departedScores;
  for (const member of room.members) if (member) member.rematch = member.bot;
}

function recordTransition(room: Room, oldStep: number, now: number) {
  const round = room.round!;
  if (round.step !== oldStep) room.phaseStartedAt = now;
  if (round.phase.kind !== 'end') return;
  for (const line of round.phase.result.lines) {
    room.members[line.from]!.score -= line.points;
    room.members[line.to]!.score += line.points;
  }
  room.settledScores = room.members.map(member => member!.score);
}

export function changeRoom(
  room: Room, seat: Seat | null, command: GameCommand, now: number, deal = newRound, spectatorToken?: string,
): 'changed' | 'duplicate' | 'stale' | 'invalid' {
  if (seat === null) {
    if (command.type !== 'leave' || !room.spectators?.includes(spectatorToken!)) return 'invalid';
    room.spectators = room.spectators.filter(token => token !== spectatorToken);
    return 'changed';
  }
  const member = room.members[seat];
  if (!member || member.bot) return 'invalid';
  if (member.receipts.includes(command.id)) return 'duplicate';
  if ('round' in command && command.round !== undefined && command.round !== room.roundNumber) return 'stale';

  switch (command.type) {
    case 'ready':
      if (room.round) return 'stale';
      member.ready = true;
      if (room.members.every(player => player?.ready)) startRound(room, now, deal);
      break;
    case 'again':
      if (room.round?.phase.kind !== 'end' || room.members.some(player => !player || player.covering)) return 'stale';
      member.rematch = true;
      if (room.members.every(player => player?.rematch)) startRound(room, now, deal);
      break;
    case 'leave':
      if (room.round?.phase.kind === 'end') {
        room.settledScores ??= room.members.map((player, index) => player?.score ?? room.departedScores?.[seats[index]] ?? 0);
      }
      room.members[seat] = null;
      if (room.mode === 'friends') {
        room.openSeats = [...(room.openSeats ?? []), seat];
        if (active(room)) room.members[seat] = { ...makeMember('', true), covering: true };
      }
      break;
    case 'act': {
      const round = room.round;
      if (!round || command.step !== round.step || round.phase.kind === 'end') return 'stale';
      if (!applyAction(round, seat, command.action)) return 'invalid';
      recordTransition(room, command.step, now);
      break;
    }
  }
  member.receipts.push(command.id);
  if (member.receipts.length > 32) member.receipts.shift();
  return 'changed';
}

export function advanceTimers(room: Room, now: number, timing: Timing): boolean {
  const round = room.round;
  if (!round || round.phase.kind === 'end') return false;
  const step = round.step;
  let changed = false;
  for (const seat of seats) {
    const member = room.members[seat];
    if (!member || now < (deadline(room, seat, timing) ?? Infinity)) continue;
    const action = automaticAction(round, seat, member.bot);
    if (!action || !applyAction(round, seat, action)) continue;
    changed = true;
    if (round.step !== step) {
      recordTransition(room, step, now);
      break;
    }
  }
  return changed;
}

function deadline(room: Room, seat: Seat, timing: Timing) {
  const round = room.round;
  const member = room.members[seat];
  if (!round || !member || (!member.bot && room.mode === 'practice')) return;
  if (availableActions(round, seat).length === 0) return;
  const duration = member.bot ? timing.bot : round.phase.kind === 'claims' ? timing.claim : timing.discard;
  return room.phaseStartedAt + duration;
}

export function nextDeadline(room: Room, timing: Timing): number {
  return Math.min(...seats.map(seat => deadline(room, seat, timing) ?? Infinity));
}

export function snapshotFor(room: Room, you: Seat | null, online: ReadonlySet<Seat>, now: number, timing: Timing, spectatorToken?: string): Snapshot {
  const round = room.round;
  const phase = round?.phase;
  const drawn = phase?.kind === 'turn' && phase.seat === you ? phase.drawn : undefined;
  const hand = [...(you === null ? [] : round?.players[you].hand ?? [])].sort((a, b) => a - b);
  if (drawn !== undefined) hand.splice(hand.lastIndexOf(drawn), 1);
  const limit = you === null ? undefined : deadline(room, you, timing);
  const queueIndex = spectatorToken ? room.spectators?.indexOf(spectatorToken) ?? -1 : -1;
  return {
    code: room.code, mode: room.mode, revision: room.revision,
    stage: phase?.kind === 'end' ? 'result' : phase ? 'playing' : 'lobby',
    you, round: room.roundNumber, dealer: round?.dealer ?? 0, step: round?.step ?? 0,
    spectators: room.spectators?.length || undefined,
    queuePosition: queueIndex < 0 ? undefined : queueIndex + 1,
    hand, drawn, tilesLeft: round?.wall.length ?? 0,
    active: phase?.kind === 'turn' ? phase.seat : undefined,
    pending: phase?.kind === 'claims' ? { from: phase.from, tile: phase.tile, kind: phase.source } : undefined,
    lastDiscard: round?.lastDiscard,
    remainingMs: limit === undefined ? undefined : Math.max(0, limit - now),
    actions: round && you !== null ? availableActions(round, you) : [],
    result: phase?.kind === 'end' ? phase.result : undefined,
    players: seats.map(seat => {
      const member = room.members[seat];
      const player = round?.players[seat];
      return {
        seat, occupied: Boolean(member && !(phase?.kind === 'end' && member.covering)),
        bot: member?.bot ?? false, covering: member?.covering, ready: member?.ready ?? false,
        online: Boolean(member?.bot || online.has(seat)), rematch: member?.rematch ?? false,
        score: (phase?.kind === 'end' ? room.settledScores?.[seat] : undefined) ?? member?.score ?? room.departedScores?.[seat] ?? 0,
        handSize: player?.hand.length ?? 0, river: player?.river ?? [],
        melds: (player?.melds ?? []).map(meld => meld.kind === 'concealedKong' && seat !== you
          ? { kind: meld.kind } : meld),
      };
    }),
  };
}
