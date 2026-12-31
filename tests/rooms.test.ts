import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import type { Command, Seat, ServerMessage, Session, Snapshot, TurnAction } from '../shared/protocol.ts';
import { createGameServer } from '../server/http.ts';
import { makeWall, newRound } from '../server/rules.ts';

type Message<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;
type Peer = Awaited<ReturnType<typeof connect>>;

async function launch(path: string, deal = newRound) {
  const app = createGameServer(path, { bot: 0, discard: 45_000, claim: 12_000 }, deal);
  app.http.listen(0, '127.0.0.1');
  await once(app.http, 'listening');
  const address = app.http.address();
  assert(address && typeof address !== 'string');
  const socket = `ws://127.0.0.1:${address.port}/game`;
  const health = await fetch(`http://127.0.0.1:${address.port}/health`);
  assert.deepEqual(await health.json(), { ok: true });
  return { ...app, socket };
}

async function wait<T>(get: () => T | undefined): Promise<T> {
  for (let i = 0; i < 500; i += 1) {
    const value = get();
    if (value !== undefined) return value;
    await delay(12);
  }
  throw new Error('Timed out waiting for game state');
}

async function connect(url: string) {
  const ws = new WebSocket(url);
  const messages: ServerMessage[] = [];
  let current: Snapshot | undefined;
  let session: Session | undefined;
  ws.on('message', body => {
    const message = JSON.parse(body.toString()) as ServerMessage;
    messages.push(message);
    if (message.type === 'snapshot') current = message.snapshot;
    if (message.type === 'session') session = message.session;
  });
  function find<T extends ServerMessage['type']>(type: T, predicate: (msg: Message<T>) => boolean = () => true) {
    return wait(() => messages.find(message => message.type === type && predicate(message as Message<T>)) as Message<T> | undefined);
  }
  return {
    ws, messages, find, token: (await find('hello')).token,
    send: (command: Command) => ws.send(JSON.stringify(command)),
    snapshot: (predicate: (state: Snapshot) => boolean = () => true) => wait(() => current && predicate(current) ? current : undefined),
    session: () => wait(() => session),
  };
}

const discard = (s: Snapshot): TurnAction => {
  const tile = s.drawn ?? s.hand.at(-1);
  assert(tile !== undefined);
  return { kind: 'discard', tile };
};

function play(peer: Peer, s: Snapshot, action: TurnAction, id: string) {
  peer.send({ type: 'act', id, round: s.round, step: s.step, action });
  return peer.find('ack', message => message.id === id);
}

test('与三台人机打完一局并用累计分续局', async () => {
  const app = await launch(':memory:', dealer => newRound(dealer, makeWall()));
  try {
    const player = await connect(app.socket);
    player.send({ type: 'create', mode: 'practice', token: player.token });
    let revision = 0;
    let actions = 0;
    for (;;) {
      const state = await player.snapshot(s => s.revision > revision && (s.actions.length > 0 || s.stage === 'result'));
      revision = state.revision;
      if (state.stage === 'result') {
        assert(actions > 0);
        assert(state.result);
        assert.equal(state.players.reduce((sum, p) => sum + p.score, 0), 0);
        player.send({ type: 'again', id: 'next', round: state.round });
        const next = await player.snapshot(s => s.round === 2);
        assert.equal(next.dealer, state.result.nextDealer);
        assert.deepEqual(next.players.map(p => p.score), state.players.map(p => p.score));
        break;
      }
      const action = state.actions.some(a => a.kind === 'discard') ? discard(state) : { kind: 'pass' } as const;
      await play(player, state, action, `p${++actions}`);
      assert(actions < 80);
    }
  } finally {
    await app.close();
  }
});

test('四人开房、重连、重启恢复、结算和续局', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mahjong-'));
  const path = join(directory, 'rooms.sqlite');
  let app = await launch(path, dealer => newRound(dealer, makeWall()));
  try {
    const first = await connect(app.socket);
    first.send({ type: 'create', mode: 'friends', token: first.token });
    const { code } = await first.session();
    const players = [first];
    for (let i = 1; i < 4; i += 1) {
      const other = await connect(app.socket);
      other.send({ type: 'join', code, token: other.token });
      assert.equal((await other.session()).seat, i);
      players.push(other);
    }
    const outsider = await connect(app.socket);
    outsider.send({ type: 'join', code, token: outsider.token });
    assert.equal((await outsider.find('error')).code, 'full');
    outsider.send({ type: 'resume', code, token: outsider.token });
    await outsider.find('error', message => message.code === 'missing');
    await Promise.all(players.map(async (peer, seat) => {
      peer.send({ type: 'ready', id: `ready-${seat}` });
      await peer.find('ack');
    }));
    const started = await first.snapshot(s => s.stage === 'playing');
    assert.equal(started.hand.length, 13);
    assert.equal(started.drawn, 13);
    assert(started.players.every(p => !('hand' in p)));
    const sessions = await Promise.all(players.map(peer => peer.session()));

    const unauthorized = await players[1].snapshot(s => s.stage === 'playing');
    players[1].send({ type: 'act', id: 'wrong', round: 1, step: unauthorized.step, action: discard(started) });
    assert.equal((await players[1].find('error', message => message.id === 'wrong')).code, 'invalid');
    players[1].ws.close();
    await first.snapshot(s => !s.players[1].online);
    const rejoined = await connect(app.socket);
    rejoined.send({ type: 'resume', code, token: sessions[1].token });
    assert.deepEqual((await rejoined.snapshot()).hand, unauthorized.hand);
    players[1] = rejoined;

    await play(first, started, discard(started), 'first-discard');
    const after = await first.snapshot(s => s.step > started.step);
    first.send({ type: 'act', id: 'first-discard', round: started.round, step: started.step, action: discard(started) });
    await wait(() => first.messages.filter(m => m.type === 'ack' && m.id === 'first-discard').length === 2 ? true : undefined);
    assert.deepEqual((await first.snapshot()).players[0].river, [13]);

    await app.close();
    app = await launch(path, dealer => newRound(dealer, makeWall()));
    const returned = await Promise.all(sessions.map(async session => {
      const peer = await connect(app.socket);
      peer.send({ type: 'resume', code, token: session.token });
      return peer;
    }));
    const restored = await returned[0].snapshot(s => s.players.every(p => p.online));
    assert.equal(restored.step, after.step);
    assert.equal(restored.revision, after.revision);
    assert.deepEqual(restored.hand, after.hand);
    assert.deepEqual(restored.lastDiscard, after.lastDiscard);

    let step = after.step - 1;
    while (true) {
      const state = await returned[0].snapshot(s => s.step > step);
      step = state.step;
      if (state.stage === 'result') {
        assert(state.result);
        const others = await Promise.all(returned.map(peer => peer.snapshot(s => s.stage === 'result')));
        assert(others.every(s => JSON.stringify(s.result) === JSON.stringify(state.result)));
        for (const [seat, peer] of returned.entries()) peer.send({ type: 'again', id: `again-${seat}`, round: state.round });
        const rematch = await returned[0].snapshot(s => s.round === 2);
        assert.equal(rematch.dealer, state.result.nextDealer);
        assert.deepEqual(rematch.players.map(p => p.score), state.players.map(p => p.score));
        break;
      }
      if (state.active !== undefined) {
        const seat = state.active;
        const own = await returned[seat].snapshot(s => s.step === step);
        await play(returned[seat], own, discard(own), `turn-${step}`);
      } else {
        const views = await Promise.all(returned.map(peer => peer.snapshot(s => s.step === step)));
        await Promise.all(views.map(async (view, seat) => {
          if (!view.actions.some(action => action.kind === 'pass')) return;
          await play(returned[seat as Seat], view, { kind: 'pass' }, `claim-${step}-${seat}`);
        }));
      }
      assert(step < 190);
    }
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('结算时拒绝上一局的指令，保留已离桌牌友的累计得分', async () => {
  function deal(dealer: Seat) {
    const round = newRound(dealer, makeWall());
    round.players[0].hand = [0, 1, 2, 3, 4, 5, 9, 9, 9, 18, 19, 20, 26, 26];
    round.phase = { kind: 'turn', seat: 0, drawn: 26 };
    return round;
  }
  const app = await launch(':memory:', deal);
  try {
    const first = await connect(app.socket);
    first.send({ type: 'create', mode: 'friends', token: first.token });
    const { code } = await first.session();
    const others = await Promise.all([1, 2, 3].map(async () => {
      const peer = await connect(app.socket);
      peer.send({ type: 'join', code, token: peer.token });
      await peer.session();
      return peer;
    }));
    for (const peer of [first, ...others]) peer.send({ type: 'ready', id: 'ready' });
    const started = await first.snapshot(state => state.stage === 'playing');
    await play(first, started, { kind: 'win' }, 'self-draw');
    const firstResult = await first.snapshot(state => state.stage === 'result');
    for (const peer of [first, ...others]) peer.send({ type: 'again', id: 'again', round: firstResult.round });
    const next = await first.snapshot(state => state.stage === 'playing' && state.round === 2);
    await play(first, next, { kind: 'win' }, 'self-draw-2');
    const settled = await others[0].snapshot(state => state.stage === 'result' && state.round === 2);
    assert.deepEqual(settled.players.map(player => player.score), [6, -2, -2, -2]);
    const revision = settled.revision;
    first.send({ type: 'again', id: 'old-again', round: firstResult.round });
    assert.equal((await first.find('error', message => message.id === 'old-again')).code, 'stale');
    first.send({ type: 'leave', id: 'old-leave', round: firstResult.round });
    assert.equal((await first.find('error', message => message.id === 'old-leave')).code, 'stale');
    assert.equal((await first.snapshot()).revision, revision);
    first.send({ type: 'leave', id: 'leave', round: settled.round });
    const after = await others[0].snapshot(state => !state.players[0].occupied);
    assert.deepEqual(after.players.map(player => player.score), [6, -2, -2, -2]);
    assert.deepEqual(after.result, settled.result);
  } finally {
    await app.close();
  }
});
