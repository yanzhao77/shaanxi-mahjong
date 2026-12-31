import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Result, Seat, Tile, TurnAction } from '../shared/protocol.ts';
import { applyAction, availableActions, makeWall, newRound, winShape, type Round } from '../server/rules.ts';
import { changeRoom, makeRoom } from '../server/rooms.ts';

const waitingA = [0, 1, 2, 3, 4, 5, 9, 9, 9, 18, 19, 20, 26];
const waitingB = [6, 7, 8, 10, 11, 12, 15, 15, 15, 21, 22, 23, 26];
const waitingSequence = [0, 1, 2, 3, 4, 5, 9, 10, 11, 14, 14, 24, 25];

function fixture(hands: Tile[][], wall = [17, 13], dealer: Seat = 0): Round {
  return {
    dealer, wall: [...wall], phase: { kind: 'turn', seat: dealer, drawn: hands[dealer].at(-1) },
    players: hands.map(hand => ({ hand: [...hand], melds: [], river: [], passedWin: false })),
    step: 1, lines: [],
  };
}

function act(round: Round, seat: Seat, action: TurnAction) {
  assert.equal(applyAction(round, seat, action), true, JSON.stringify(action));
}

function result(round: Round): Result {
  assert.equal(round.phase.kind, 'end');
  return round.phase.result;
}

const discard = (round: Round, seat: Seat, tile: Tile) => act(round, seat, { kind: 'discard', tile });
const kinds = (round: Round, seat: Seat) => availableActions(round, seat).map(action => action.kind);

test('R01 发牌保留 108 张牌的四副拷贝', () => {
  const round = newRound(2, makeWall());
  assert.deepEqual(round.players.map(p => p.hand.length), [13, 13, 14, 13]);
  assert.equal(round.wall.length, 55);
  const all = [...round.wall, ...round.players.flatMap(p => p.hand)].sort((a, b) => a - b);
  assert.deepEqual(all, makeWall());
  assert.equal(round.phase.kind, 'turn');
  assert.equal(round.phase.seat, 2);
});

test('R02 普通胡及跨色顺子', () => {
  assert.equal(winShape([...waitingA, 26], 0), 'standard');
  assert.equal(winShape([7, 8, 9, 0, 1, 2, 10, 11, 12, 18, 19, 20, 26, 26], 0), undefined);
  assert.equal(winShape([0, 1, 2, 10, 10], 3), 'standard');
  assert.equal(winShape([0, 1, 2, 10, 10], 2), undefined);
});

test('R03 七对含四张同牌', () => {
  assert.equal(winShape([0, 0, 0, 0, 1, 1, 4, 4, 7, 7, 9, 9, 13, 13], 0), 'sevenPairs');
  assert.equal(winShape([0, 0, 0, 1, 1, 4, 4, 7, 7, 9, 9], 1), undefined);
});

test('R04 两家胡同一弃牌，按座次结算，与点击顺序无关', () => {
  const round = fixture([[26], waitingA, waitingB, []]);
  discard(round, 0, 26);
  act(round, 2, { kind: 'win' });
  assert.equal(round.phase.kind, 'claims');
  act(round, 1, { kind: 'win' });
  assert.deepEqual(result(round).winners.map(w => w.seat), [1, 2]);
  assert.deepEqual(result(round).lines.map(l => [l.from, l.to, l.points]), [[0, 1, 1], [0, 2, 1]]);
});

test('R05 胡优先于明杠，同级响应按最近座位', () => {
  const round = fixture([[26], [26, 26, 26], waitingSequence, []]);
  discard(round, 0, 26);
  act(round, 1, { kind: 'exposedKong' });
  act(round, 2, { kind: 'win' });
  assert.deepEqual(result(round).lines.map(l => l.kind), ['discardWin']);
  const claims = fixture([[26], [], [], []]);
  claims.phase = {
    kind: 'claims', from: 0, tile: 26, source: 'discard',
    offers: { 1: ['pung', 'pass'], 2: ['pung', 'pass'] }, answered: {},
  };
  claims.players[0].river = [26];
  claims.players[1].hand = claims.players[2].hand = [26, 26];
  claims.players[2].hand = [...claims.players[2].hand];
  act(claims, 2, { kind: 'pung' });
  act(claims, 1, { kind: 'pung' });
  assert.deepEqual(claims.phase, { kind: 'turn', seat: 1 });
});

test('R06 过胡锁定点炮，自己的下一次摸牌解除', () => {
  const round = fixture([[26], [], waitingA, [26]], [17, 16, 13]);
  discard(round, 0, 26);
  act(round, 2, { kind: 'pass' });
  assert.equal(round.players[2].passedWin, true);
  round.phase = { kind: 'turn', seat: 3, drawn: 26 };
  discard(round, 3, 26);
  assert(!kinds(round, 2).includes('win'));
  assert.equal(round.players[2].passedWin, true);
  round.players[1].hand.push(6);
  round.phase = { kind: 'turn', seat: 1, drawn: 6 };
  discard(round, 1, 6);
  assert.equal(round.players[2].passedWin, false);
});

test('R07 明杠补尾牌，放杠者支付', () => {
  const round = fixture([[26], [26, 26, 26], [], []]);
  discard(round, 0, 26);
  assert(kinds(round, 1).includes('exposedKong'));
  act(round, 1, { kind: 'exposedKong' });
  assert.deepEqual(round.phase, { kind: 'turn', seat: 1, drawn: 13 });
  assert.deepEqual(round.wall, [17]);
  assert.deepEqual(round.lines, [{ kind: 'exposedKong', from: 0, to: 1, points: 2 }]);
  assert.deepEqual(round.players[0].river, []);
});

test('R08 暗杠三家各付两分', () => {
  const round = fixture([[0, 0, 0, 0], [], [], []]);
  act(round, 0, { kind: 'concealedKong', tile: 0 });
  assert.deepEqual(round.phase, { kind: 'turn', seat: 0, drawn: 13 });
  assert.deepEqual(round.lines.map(l => [l.from, l.to, l.points]), [[1, 0, 2], [2, 0, 2], [3, 0, 2]]);
});

test('R09 加杠可被抢胡，过后加杠成功并补尾牌', () => {
  for (const reply of ['win', 'pass'] as const) {
    const round = fixture([[26], waitingSequence, [], []]);
    round.players[0].melds = [{ kind: 'pung', tile: 26, from: 3 }];
    act(round, 0, { kind: 'addedKong', tile: 26 });
    act(round, 1, { kind: reply });
    if (reply === 'win') {
      assert.equal(result(round).kind, 'robKong');
      assert.equal(round.players[0].melds[0].kind, 'pung');
      assert.deepEqual(round.lines.map(l => l.kind), ['robKong']);
    } else {
      assert.equal(round.players[0].melds[0].kind, 'addedKong');
      assert.deepEqual(round.phase, { kind: 'turn', seat: 0, drawn: 13 });
      assert.deepEqual(round.lines.map(l => l.points), [1, 1, 1]);
    }
  }
});

test('R10 最后一张可胡，流局保留杠分且连庄', () => {
  const round = fixture([[26], waitingA, [], []], []);
  discard(round, 0, 26);
  act(round, 1, { kind: 'win' });
  assert.equal(result(round).kind, 'discardWin');
  const draw = fixture([[0, 0, 0, 0], [], [], []], [13]);
  act(draw, 0, { kind: 'concealedKong', tile: 0 });
  discard(draw, 0, 13);
  assert.equal(result(draw).kind, 'draw');
  assert.equal(result(draw).nextDealer, 0);
  assert.equal(result(draw).lines.length, 3);
});

test('R11 自摸由三家支付，庄胡连庄，其他胡换庄', () => {
  const round = fixture([[...waitingA, 26], [], [], []]);
  act(round, 0, { kind: 'win' });
  assert.equal(result(round).nextDealer, 0);
  assert.deepEqual(result(round).lines.map(l => [l.kind, l.from, l.to, l.points]),
    [1, 2, 3].map(seat => ['selfDraw', seat, 0, 1]));
  const other = fixture([[], [], [...waitingB, 26], []], [13], 2);
  other.dealer = 0;
  act(other, 2, { kind: 'win' });
  assert.equal(result(other).nextDealer, 1);
});

test('R12 同一动作幂等，拒绝他人座位、未知牌和旧行动编号', () => {
  const room = makeRoom('123456', 'practice', 'owner', 0, dealer => newRound(dealer, makeWall()));
  const online = new Set(['owner']);
  const command = { type: 'act', id: 'cmd', round: 1, step: 1, action: { kind: 'discard', tile: 13 } } as const;
  assert.equal(changeRoom(room, 1, command, 10, online), 'invalid');
  assert.equal(changeRoom(room, 0, { ...command, action: { ...command.action, tile: 26 } }, 10, online), 'invalid');
  assert.equal(changeRoom(room, 0, command, 10, online), 'changed');
  assert.equal(changeRoom(room, 0, command, 11, online), 'duplicate');
  assert.equal(changeRoom(room, 0, { ...command, id: 'other' }, 12, online), 'stale');
  assert.deepEqual(room.round?.players[0].river, [13]);
});
