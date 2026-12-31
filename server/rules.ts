import agari from 'agari';
import { randomInt } from 'node:crypto';
import { seats, type AvailableAction, type Meld, type Result, type ScoreLine, type Seat, type Tile, type TurnAction, type Winner, type WinShape } from '../shared/protocol.ts';

type Player = { hand: Tile[]; melds: Meld[]; river: Tile[]; passedWin: boolean };
type Claim = 'win' | 'pung' | 'exposedKong' | 'pass';
type Turn = { kind: 'turn'; seat: Seat; drawn?: Tile };
type Claims = {
  kind: 'claims'; from: Seat; tile: Tile; source: 'discard' | 'addedKong';
  offers: Partial<Record<Seat, Claim[]>>;
  answered: Partial<Record<Seat, Claim>>;
};

export type Round = {
  dealer: Seat;
  players: Player[];
  wall: Tile[];
  phase: Turn | Claims | { kind: 'end'; result: Result };
  step: number;
  lines: ScoreLine[];
  lastDiscard?: { from: Seat; tile: Tile };
};

const nextSeat = (seat: Seat, distance = 1): Seat => seats[(seat + distance) % seats.length];
const nextSeats = (seat: Seat) => [1, 2, 3].map(distance => nextSeat(seat, distance));
const count = (hand: Tile[], tile: Tile) => hand.filter(value => value === tile).length;
export const makeWall = () => Array.from({ length: 108 }, (_, index) => Math.floor(index / 4));

function shuffledWall() {
  const wall = makeWall();
  for (let index = wall.length - 1; index > 0; index -= 1) {
    const other = randomInt(index + 1);
    [wall[other], wall[index]] = [wall[index], wall[other]];
  }
  return wall;
}

export function winShape(hand: Tile[], exposedCount: number): WinShape | undefined {
  if (exposedCount < 0 || exposedCount > 4 || hand.length !== 14 - exposedCount * 3) return;
  const groups: agari.HaiArr = [
    [0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0, 0, 0],
    [0, 0, 0, 0, 0, 0, 0],
  ];
  for (const tile of hand) {
    if (!Number.isInteger(tile) || tile < 0 || tile >= 27) return;
    const suit = groups[Math.floor(tile / 9)];
    const rank = tile % 9;
    const copies = suit[rank] + 1;
    if (copies > 4) return;
    suit[rank] = copies as agari.Hai;
  }
  if (exposedCount === 0 && groups.every(suit => suit.every(copies => copies % 2 === 0))) return 'sevenPairs';
  if (agari.check(groups)) return 'standard';
}

export function newRound(dealer: Seat, tiles = shuffledWall()): Round {
  const wall = [...tiles];
  const players = seats.map((): Player => ({ hand: [], melds: [], river: [], passedWin: false }));
  for (let deal = 0; deal < 13; deal += 1) {
    for (const seat of [dealer, ...nextSeats(dealer)]) {
      players[seat].hand.push(wall.shift()!);
    }
  }
  const drawn = wall.shift()!;
  players[dealer].hand.push(drawn);
  return { dealer, players, wall, phase: { kind: 'turn', seat: dealer, drawn }, step: 1, lines: [] };
}

export function availableActions(round: Round, seat: Seat): AvailableAction[] {
  const { phase, players, wall } = round;
  const player = players[seat];
  if (phase.kind === 'claims') {
    return phase.answered[seat] ? [] : (phase.offers[seat] ?? []).map(kind => ({ kind }));
  }
  if (phase.kind !== 'turn' || phase.seat !== seat) return [];

  const actions: AvailableAction[] = [{ kind: 'discard' }];
  if (phase.drawn === undefined) return actions;
  if (winShape(player.hand, player.melds.length)) actions.push({ kind: 'win' });
  if (wall.length === 0) return actions;
  for (const tile of new Set(player.hand)) {
    if (count(player.hand, tile) === 4) actions.push({ kind: 'concealedKong', tile });
    if (player.melds.some(meld => meld.kind === 'pung' && meld.tile === tile)) {
      actions.push({ kind: 'addedKong', tile });
    }
  }
  return actions;
}

function removeTiles(hand: Tile[], tile: Tile, quantity: number) {
  for (let index = 0; index < quantity; index += 1) hand.splice(hand.lastIndexOf(tile), 1);
}

function draw(round: Round, seat: Seat, fromTail = false) {
  const tile = fromTail ? round.wall.pop() : round.wall.shift();
  if (tile === undefined) {
    finish(round, 'draw', []);
    return;
  }
  round.players[seat].hand.push(tile);
  round.players[seat].passedWin = false;
  round.phase = { kind: 'turn', seat, drawn: tile };
  round.step += 1;
}

function finish(round: Round, kind: Result['kind'], winners: Winner[], from?: Seat) {
  if (kind !== 'draw') {
    for (const winner of winners) {
      for (const payer of from === undefined ? nextSeats(winner.seat) : [from]) {
        round.lines.push({ kind, from: payer, to: winner.seat, points: winner.shape === 'sevenPairs' ? 2 : 1 });
      }
    }
  }
  const keepDealer = kind === 'draw' || winners.some(winner => winner.seat === round.dealer);
  round.phase = {
    kind: 'end', result: {
      kind, winners, lines: round.lines, nextDealer: keepDealer ? round.dealer : nextSeat(round.dealer),
    },
  };
  round.step += 1;
}

function winnerFor(round: Round, seat: Seat, tile: Tile, byClaim: boolean): Winner {
  const player = round.players[seat];
  const hand = [...player.hand];
  if (byClaim) hand.push(tile);
  return { seat, hand, tile, melds: player.melds, shape: winShape(hand, player.melds.length)! };
}

function completeKong(round: Round, seat: Seat, tile: Tile, kind: 'concealedKong' | 'addedKong' | 'exposedKong', from?: Seat) {
  const player = round.players[seat];
  if (kind === 'addedKong') {
    player.melds.find(meld => meld.kind === 'pung' && meld.tile === tile)!.kind = kind;
  } else {
    player.melds.push({ kind, tile, from });
    removeTiles(player.hand, tile, kind === 'concealedKong' ? 4 : 3);
  }
  for (const payer of from === undefined ? nextSeats(seat) : [from]) {
    round.lines.push({ kind, from: payer, to: seat, points: kind === 'addedKong' ? 1 : 2 });
  }
  draw(round, seat, true);
}

function openClaims(round: Round, from: Seat, tile: Tile, source: Claims['source']) {
  const phase: Claims = { kind: 'claims', from, tile, source, offers: {}, answered: {} };
  for (const seat of nextSeats(from)) {
    const player = round.players[seat];
    const choices: Claim[] = [];
    if (!player.passedWin && winShape([...player.hand, tile], player.melds.length)) choices.push('win');
    if (source === 'discard') {
      const copies = count(player.hand, tile);
      if (copies >= 2) choices.push('pung');
      if (copies === 3 && round.wall.length > 0) choices.push('exposedKong');
    }
    if (choices.length > 0) phase.offers[seat] = [...choices, 'pass'];
  }
  if (Object.keys(phase.offers).length === 0) {
    resolveClaims(round, phase);
    return;
  }
  round.phase = phase;
  round.step += 1;
}

function resolveClaims(round: Round, phase: Claims) {
  const { from, tile, answered, source } = phase;
  const ordered = nextSeats(from);
  const winners = ordered.filter(seat => answered[seat] === 'win');
  if (winners.length > 0) {
    finish(round, source === 'addedKong' ? 'robKong' : 'discardWin', winners.map(seat => winnerFor(round, seat, tile, true)), from);
    return;
  }
  if (source === 'addedKong') {
    completeKong(round, from, tile, 'addedKong');
    return;
  }
  const claimant = ordered.find(seat => answered[seat] === 'pung' || answered[seat] === 'exposedKong');
  if (claimant === undefined) {
    draw(round, nextSeat(from));
    return;
  }
  round.players[from].river.pop();
  delete round.lastDiscard;
  if (answered[claimant] === 'exposedKong') {
    completeKong(round, claimant, tile, 'exposedKong', from);
    return;
  }
  const player = round.players[claimant];
  removeTiles(player.hand, tile, 2);
  player.melds.push({ kind: 'pung', tile, from });
  round.phase = { kind: 'turn', seat: claimant };
  round.step += 1;
}

export function applyAction(round: Round, seat: Seat, action: TurnAction): boolean {
  const { phase } = round;
  const player = round.players[seat];
  const offered = availableActions(round, seat).some(candidate =>
    candidate.kind === action.kind && (!('tile' in candidate) || ('tile' in action && candidate.tile === action.tile)),
  );
  if (!offered) return false;

  if (phase.kind === 'claims' && (action.kind === 'win' || action.kind === 'pung' || action.kind === 'exposedKong' || action.kind === 'pass')) {
    if (action.kind !== 'win' && phase.offers[seat]?.includes('win')) player.passedWin = true;
    phase.answered[seat] = action.kind;
    if (seats.every(other => !phase.offers[other] || phase.answered[other])) resolveClaims(round, phase);
    return true;
  }
  if (phase.kind !== 'turn') return false;
  switch (action.kind) {
    case 'discard':
      if (!player.hand.includes(action.tile)) return false;
      removeTiles(player.hand, action.tile, 1);
      player.river.push(action.tile);
      round.lastDiscard = { from: seat, tile: action.tile };
      openClaims(round, seat, action.tile, 'discard');
      return true;
    case 'win':
      finish(round, 'selfDraw', [winnerFor(round, seat, phase.drawn!, false)]);
      return true;
    case 'concealedKong':
      completeKong(round, seat, action.tile, action.kind);
      return true;
    case 'addedKong':
      removeTiles(player.hand, action.tile, 1);
      openClaims(round, seat, action.tile, 'addedKong');
      return true;
    default:
      return false;
  }
}
