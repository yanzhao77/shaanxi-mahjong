import { randomUUID } from 'node:crypto';
import { seats, type Command, type EndReason, type Profile, type PublicParticipant, type RoomRules, type Seat, type Snapshot } from '../shared/protocol.ts';
import { automaticAction } from './bot.ts';
import { applyAction, availableActions, newRound, winShape, type Round } from './rules.ts';

type Member = {
  entryId: string;
  token: string;
  playerId?: string;
  profile?: Profile;
  bot: boolean;
  covering?: boolean;
  ready: boolean;
  rematch: boolean;
  score: number;
  receipts: string[];
  reservedUntil?: number;
  trustee?: boolean;
  replacement?: boolean;
};
type ResultSeat = PublicParticipant & { entryId: string; replacement: boolean; playerId?: string };
type Vote = { id: string; roundId: string; until: number; voters: { seat: Seat; entryId: string }[]; agreed: Seat[] };
export type Room = {
  code: string;
  instanceId: string;
  format: 2;
  mode: Snapshot['mode'];
  members: (Member | null)[];
  revision: number;
  roundNumber: number;
  round?: Round;
  rules: RoomRules;
  hostEntryId?: string;
  hostCursor?: Seat;
  endedAt?: number;
  ended?: EndReason;
  resultAt?: number;
  vote?: Vote;
  departedScores?: Partial<Record<Seat, number>>;
  settledScores?: number[];
  resultSeats?: ResultSeat[];
  spectators?: string[];
  spectatorPlayers?: Record<string, string>;
  watchOnly?: string[];
  openSeats?: Seat[];
  openedAt: number;
  updatedAt: number;
  phaseStartedAt: number;
};

export type Timing = { bot: number; discard: number; claim: number; reservation?: number };
export const defaultTiming: Timing = { bot: 480, discard: 45_000, claim: 12_000 };
export const reservationMs = 90_000;
export type GameCommand = Extract<Command, { type: 'ready' | 'again' | 'leave' | 'act' | 'queue' | 'trustee' | 'rules' | 'remove' | 'dismiss' | 'vote' }>;
export const makeMember = (token: string, bot = false): Member => ({
  entryId: randomUUID(), token, bot, ready: bot, rematch: bot, score: 0, receipts: [],
});

const active = (room: Room) => !room.ended && room.round && room.round.phase.kind !== 'end';
export const hostSeat = (room: Room) => seats.find(seat => room.hostEntryId && room.members[seat]?.entryId === room.hostEntryId);
export const roundId = (room: Room) => `${room.instanceId}:${room.roundNumber}`;
export const hasPlayers = (room: Room) => room.members.some(member => member && !member.bot) || Boolean(room.spectators?.length);

function voteIsCurrent(room: Room, vote: Vote, now: number) {
  return vote.roundId === roundId(room) && vote.until > now &&
    vote.voters.every(voter => room.members[voter.seat]?.entryId === voter.entryId);
}

export function upgradeRoom(room: Room) {
  let changed = room.format !== 2 || !room.instanceId;
  room.instanceId ??= randomUUID();
  room.format = 2;
  room.rules ??= { rounds: 0, hints: room.mode === 'practice' };
  for (const member of room.members) {
    if (!member || member.entryId) continue;
    member.entryId = randomUUID();
    changed = true;
  }
  if (!room.hostEntryId && room.hostCursor === undefined) room.hostEntryId = room.members[0]?.entryId;
  return changed;
}

export function maintainWaiting(room: Room, online: ReadonlySet<string>, now: number, hold = reservationMs) {
  if (room.ended) return false;
  let changed = false;
  if (room.vote && !voteIsCurrent(room, room.vote, now)) {
    delete room.vote;
    changed = true;
  }
  if (room.mode === 'practice' || active(room)) return selectHost(room, online) || changed;
  for (const seat of seats) {
    const member = room.members[seat];
    if (!member) continue;
    if (member.covering || (member.reservedUntil !== undefined && member.reservedUntil <= now)) {
      releaseSeat(room, seat, true);
    } else if (online.has(member.token)) {
      if (member.reservedUntil === undefined) continue;
      delete member.reservedUntil;
    } else {
      if (member.reservedUntil !== undefined && !member.ready && !member.rematch) continue;
      member.ready = false;
      member.rematch = false;
      member.reservedUntil ??= now + hold;
    }
    changed = true;
  }
  return selectHost(room, online) || changed;
}

function selectHost(room: Room, online: ReadonlySet<string>) {
  if (room.hostEntryId || room.hostCursor === undefined) return false;
  for (let distance = 1; distance <= 4; distance += 1) {
    const member = room.members[(room.hostCursor + distance) % 4];
    if (!member || member.bot || !online.has(member.token)) continue;
    room.hostEntryId = member.entryId;
    delete room.hostCursor;
    return true;
  }
  return false;
}

function releaseSeat(room: Room, seat: Seat, free: boolean) {
  const member = room.members[seat];
  if (member && member.entryId === room.hostEntryId) {
    delete room.hostEntryId;
    room.hostCursor = seat;
  }
  room.members[seat] = null;
  delete room.vote;
  if (!free) return;
  room.openSeats = Array.from(new Set([...(room.openSeats ?? []), seat]));
  if (active(room)) room.members[seat] = { ...makeMember('', true), covering: true };
}

export function endRoom(room: Room, reason: EndReason, now: number) {
  room.ended = reason;
  room.endedAt = now;
  delete room.vote;
}

export function seatFor(room: Room, token: string): Seat | null | undefined {
  return seats.find(seat => room.members[seat]?.token === token) ?? (room.spectators?.includes(token) ? null : undefined);
}

export function fillSeat(room: Room, seat: Seat, token: string) {
  if (room.round?.phase.kind === 'end' && !room.settledScores) {
    room.settledScores = seats.map(index => room.members[index]?.score ?? room.departedScores?.[index] ?? 0);
  }
  room.members[seat] = makeMember(token);
  room.members[seat]!.replacement = Boolean(room.roundNumber || room.openSeats?.includes(seat));
  const playerId = room.spectatorPlayers?.[token];
  if (playerId) {
    room.members[seat]!.playerId = playerId;
    delete room.spectatorPlayers![token];
  }
  room.spectators = room.spectators?.filter(candidate => candidate !== token);
  room.watchOnly = room.watchOnly?.filter(candidate => candidate !== token);
  room.openSeats = room.openSeats?.filter(candidate => candidate !== seat);
  delete room.vote;
}

export function promoteSpectators(room: Room, online: ReadonlySet<string>) {
  if (room.ended) return;
  const waitingSeats = active(room) ? [] : seats.filter(seat => !room.members[seat]);
  const openSeats = new Set([...(room.openSeats ?? []), ...waitingSeats]);
  for (const seat of openSeats) {
    const waiting = room.spectators?.find(token => online.has(token) && !room.watchOnly?.includes(token));
    if (!waiting) break;
    fillSeat(room, seat, waiting);
  }
  selectHost(room, online);
}

export function vacantSeat(room: Room) {
  if (active(room) || room.ended) return;
  return seats.find(seat => !room.members[seat] || room.members[seat]?.covering);
}

export function makeRoom(code: string, mode: Room['mode'], token: string, now: number, deal = newRound,
  rules: RoomRules = { rounds: 0, hints: mode === 'practice' }): Room {
  const host = makeMember(token);
  const room: Room = {
    code, mode, instanceId: randomUUID(), format: 2, members: [host, null, null, null], revision: 1,
    hostEntryId: host.entryId, rules,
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
  delete room.vote;
  delete room.settledScores;
  delete room.resultSeats;
  delete room.resultAt;
  delete room.departedScores;
  for (const member of room.members) {
    if (!member) continue;
    member.rematch = member.bot;
    delete member.trustee;
    delete member.reservedUntil;
  }
}

function canStart(room: Room, online: ReadonlySet<string>, confirmation: 'ready' | 'rematch') {
  return room.members.every(member => member && !member.covering && member[confirmation]
    && (room.mode === 'practice' || (!member.bot && online.has(member.token))));
}

function recordTransition(room: Room, oldStep: number, now: number) {
  const round = room.round!;
  if (round.step !== oldStep) room.phaseStartedAt = now;
  if (round.phase.kind !== 'end') return;
  room.resultAt = now;
  const points = [0, 0, 0, 0];
  for (const line of round.phase.result.lines) {
    points[line.from] -= line.points;
    points[line.to] += line.points;
  }
  room.resultSeats = seats.map(seat => {
    const member = room.members[seat]!;
    member.score += points[seat];
    delete member.trustee;
    return {
      seat, entryId: member.entryId, points: points[seat], score: member.score, playerId: member.playerId,
      profile: member.profile, bot: member.bot, covering: Boolean(member.covering), replacement: Boolean(member.replacement),
    };
  });
  room.settledScores = room.resultSeats.map(p => p.score);
  if (room.rules.rounds && room.roundNumber >= room.rules.rounds) endRoom(room, 'complete', now);
}

export function changeRoom(
  room: Room, seat: Seat | null, command: GameCommand, now: number, online: ReadonlySet<string>, deal = newRound, spectatorToken?: string,
): 'changed' | 'duplicate' | 'stale' | 'invalid' {
  if (room.ended && command.type !== 'leave') return 'stale';
  if (command.instanceId && command.instanceId !== room.instanceId) return 'stale';
  if (command.type === 'leave' && command.watching === true && seat !== null) return 'stale';
  if (seat === null) {
    if (!spectatorToken || !room.spectators?.includes(spectatorToken)) return 'invalid';
    if (command.entryId && command.entryId !== spectatorToken) return 'stale';
    if (command.round !== undefined && command.round !== room.roundNumber) return 'stale';
    if (command.type === 'queue') {
      const onlyWatch = room.watchOnly?.includes(spectatorToken) ?? false;
      if (command.value && onlyWatch) {
        room.watchOnly = room.watchOnly?.filter(token => token !== spectatorToken);
        room.spectators = [...room.spectators.filter(token => token !== spectatorToken), spectatorToken];
      } else if (!command.value && !onlyWatch) room.watchOnly = [...(room.watchOnly ?? []), spectatorToken];
      return 'changed';
    }
    if (command.type !== 'leave') return 'invalid';
    room.spectators = room.spectators.filter(token => token !== spectatorToken);
    room.watchOnly = room.watchOnly?.filter(token => token !== spectatorToken);
    if (room.spectatorPlayers) delete room.spectatorPlayers[spectatorToken];
    return 'changed';
  }
  const member = room.members[seat];
  if (!member || member.bot) return 'invalid';
  if (command.entryId && command.entryId !== member.entryId) return 'stale';
  if (command.round !== undefined && command.round !== room.roundNumber) return 'stale';
  if (!member.playerId && member.receipts.includes(command.id)) return 'duplicate';

  switch (command.type) {
    case 'ready':
      if (room.round) return 'stale';
      member.ready = command.value ?? true;
      if (canStart(room, online, 'ready')) startRound(room, now, deal);
      break;
    case 'again':
      if (room.round?.phase.kind !== 'end') return 'stale';
      member.rematch = command.value ?? true;
      if (canStart(room, online, 'rematch')) startRound(room, now, deal);
      break;
    case 'leave':
      if (room.round?.phase.kind === 'end') {
        room.settledScores ??= seats.map(index => room.members[index]?.score ?? room.departedScores?.[index] ?? 0);
      }
      releaseSeat(room, seat, room.mode === 'friends');
      break;
    case 'queue':
      return 'stale';
    case 'rules':
      if (hostSeat(room) !== seat || room.round || room.mode !== 'friends') return 'invalid';
      if (command.rules.rounds !== room.rules.rounds || command.rules.hints !== room.rules.hints) {
        room.rules = command.rules;
        for (const player of room.members) if (player) player.ready = false;
      }
      break;
    case 'remove': {
      if (hostSeat(room) !== seat || active(room)) return 'invalid';
      const target = seats.find(index => room.members[index]?.entryId === command.targetEntryId);
      if (target === undefined) return 'stale';
      const removed = room.members[target]!;
      if (online.has(removed.token) || (removed.reservedUntil ?? Infinity) > now) return 'invalid';
      releaseSeat(room, target, true);
      break;
    }
    case 'trustee':
      if (!active(room)) return 'stale';
      member.trustee = command.value;
      break;
    case 'dismiss': {
      if (!command.confirmed) return 'invalid';
      if (!room.round || room.mode === 'practice') {
        if (hostSeat(room) !== seat) return 'invalid';
        endRoom(room, 'dismissed', now);
        break;
      }
      if (room.vote) return 'stale';
      const voters = seats.flatMap(index => {
        const player = room.members[index];
        return player && !player.bot ? [{ seat: index, entryId: player.entryId }] : [];
      });
      if (voters.length === 1) endRoom(room, 'dismissed', now);
      else room.vote = { id: randomUUID(), roundId: roundId(room), until: now + 60_000, voters, agreed: [seat] };
      break;
    }
    case 'vote':
      if (!room.vote || room.vote.id !== command.voteId || !voteIsCurrent(room, room.vote, now) ||
        !room.vote.voters.some(voter => voter.seat === seat && voter.entryId === member.entryId)) return 'stale';
      if (!command.value) delete room.vote;
      else {
        if (!room.vote.agreed.includes(seat)) room.vote.agreed.push(seat);
        if (room.vote.agreed.length === room.vote.voters.length) endRoom(room, 'dismissed', now);
      }
      break;
    case 'act': {
      const round = room.round;
      if (!round || command.step !== round.step || round.phase.kind === 'end' || member.trustee) return 'stale';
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
  if (!round || room.ended || round.phase.kind === 'end') return false;
  const step = round.step;
  let changed = false;
  for (const seat of seats) {
    const member = room.members[seat];
    if (!member || now < (deadline(room, seat, timing) ?? Infinity)) continue;
    const action = automaticAction(round, seat, member.bot || member.trustee === true);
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
  if (!round || room.ended || !member || (!member.bot && !member.trustee && room.mode === 'practice')) return;
  const { phase } = round;
  const due = phase.kind === 'turn' ? phase.seat === seat : phase.kind === 'claims' && phase.offers[seat] && !phase.answered[seat];
  if (!due) return;
  const duration = member.bot || member.trustee ? timing.bot : phase.kind === 'claims' ? timing.claim : timing.discard;
  return room.phaseStartedAt + duration;
}

export function nextDeadline(room: Room, timing: Timing): number {
  if (room.ended) return Infinity;
  return Math.min(room.vote?.until ?? Infinity, ...seats.map(seat => deadline(room, seat, timing) ?? room.members[seat]?.reservedUntil ?? Infinity));
}

function hintsFor(round: Round, you: Seat): Snapshot['hints'] {
  const own = round.players[you];
  const seen = Array<number>(27).fill(0);
  for (const tile of own.hand) seen[tile] += 1;
  for (const seat of seats) {
    const player = round.players[seat];
    for (const tile of player.river) seen[tile] += 1;
    for (const meld of player.melds) {
      if (seat === you || meld.kind !== 'concealedKong') seen[meld.tile] += meld.kind === 'pung' ? 3 : 4;
    }
  }
  if (round.phase.kind === 'claims' && round.phase.source === 'addedKong' && round.phase.from !== you) seen[round.phase.tile] += 1;
  const waiting = 13 - 3 * own.melds.length;
  const discards = own.hand.length === waiting + 1 ? [...new Set(own.hand)] : [undefined];
  const options = discards.map(discard => {
    const hand = [...own.hand];
    if (discard !== undefined) hand.splice(hand.indexOf(discard), 1);
    const wins = seen.flatMap((count, tile) => count < 4 && winShape([...hand, tile], own.melds.length)
      ? [{ tile, max: 4 - count }] : []);
    return { discard, wins };
  }).filter(option => option.wins.length);
  return { passed: own.passedWin, options };
}

export function snapshotFor(room: Room, you: Seat | null, online: ReadonlySet<Seat>, now: number, timing: Timing,
  spectatorToken?: string, onlineTokens?: ReadonlySet<string>): Snapshot {
  const round = room.round;
  const phase = round?.phase;
  const privateSeat = phase?.kind === 'end' || room.ended ? null : you;
  const drawn = phase?.kind === 'turn' && phase.seat === privateSeat ? phase.drawn : undefined;
  const hand = [...(privateSeat === null ? [] : round?.players[privateSeat].hand ?? [])].sort((a, b) => a - b);
  if (drawn !== undefined) hand.splice(hand.lastIndexOf(drawn), 1);
  const limit = you === null ? undefined : deadline(room, you, timing);
  const queue = room.spectators?.filter(token => !room.watchOnly?.includes(token));
  const queued = spectatorToken ? queue?.includes(spectatorToken) ?? false : undefined;
  const queueIndex = queued ? queue?.filter(token => !onlineTokens || onlineTokens.has(token)).indexOf(spectatorToken!) ?? -1 : -1;
  const entryId = you === null ? undefined : room.members[you]?.entryId;
  return {
    code: room.code, instanceId: room.instanceId, mode: room.mode, revision: room.revision,
    stage: phase?.kind === 'end' ? 'result' : phase ? 'playing' : 'lobby',
    you, round: room.roundNumber, dealer: round?.dealer ?? 0, step: round?.step ?? 0,
    spectators: room.spectators?.length || undefined,
    queuePosition: queueIndex < 0 ? undefined : queueIndex + 1,
    queued, rules: room.rules, host: hostSeat(room), finished: room.ended,
    recordId: room.resultAt ? roundId(room) : undefined,
    vote: room.vote && { id: room.vote.id, until: room.vote.until, agreed: room.vote.agreed, seats: room.vote.voters.map(voter => voter.seat) },
    hand, drawn, tilesLeft: round?.wall.length ?? 0,
    active: phase?.kind === 'turn' ? phase.seat : undefined,
    pending: phase?.kind === 'claims' ? { from: phase.from, tile: phase.tile, kind: phase.source } : undefined,
    lastDiscard: round?.lastDiscard,
    remainingMs: limit === undefined ? undefined : Math.max(0, limit - now),
    actions: round && privateSeat !== null && !room.members[privateSeat]?.trustee ? availableActions(round, privateSeat) : [],
    result: phase?.kind === 'end' ? phase.result : undefined,
    resultYou: phase?.kind === 'end' ? room.resultSeats?.find(p => p.entryId === entryId)?.seat ?? null : undefined,
    resultScores: phase?.kind === 'end'
      ? room.settledScores ?? seats.map(seat => room.departedScores?.[seat] ?? room.members[seat]?.score ?? 0)
      : undefined,
    resultProfiles: phase?.kind === 'end' ? room.resultSeats?.map(seat => seat.profile) : undefined,
    resultParticipants: phase?.kind === 'end' ? room.resultSeats?.map(({ seat, points, score, bot, covering, profile }) => ({
      seat, points, score, bot, covering, profile,
    })) : undefined,
    hints: room.rules.hints && round && privateSeat !== null ? hintsFor(round, privateSeat) : undefined,
    players: seats.map(seat => {
      const member = room.members[seat];
      const player = round?.players[seat];
      return {
        seat, occupied: Boolean(member && !(phase?.kind === 'end' && member.covering)),
        bot: member?.bot ?? false, covering: member?.covering, ready: member?.ready ?? false,
        online: Boolean(member?.bot || online.has(seat)), rematch: member?.rematch ?? false,
        score: member?.score ?? 0, reservedUntil: member?.reservedUntil,
        profile: member?.profile,
        trustee: member?.trustee, entryId: member?.entryId,
        handSize: player?.hand.length ?? 0, river: player?.river ?? [],
        melds: (player?.melds ?? []).map(meld => meld.kind === 'concealedKong' && seat !== privateSeat
          ? { kind: meld.kind } : meld),
      };
    }),
  };
}
