import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import type { Command, Seat, ServerMessage, Session, Snapshot, TurnAction } from '../shared/protocol.ts';
import type { Drawing } from '../client/draw.ts';
import { settlement } from '../client/screens.ts';
import { defaultSettings } from '../client/account-screens.ts';
import { TableEffects } from '../client/effects.ts';
import { createGameServer } from '../server/http.ts';
import { advanceTimers, changeRoom, defaultTiming, endRoom, fillSeat, maintainWaiting, makeRoom, promoteSpectators, seatFor, snapshotFor, type Room } from '../server/rooms.ts';
import { makeWall, newRound } from '../server/rules.ts';
import { RoomStore } from '../server/store.ts';
import { IdentityError, type IdentityOptions } from '../server/identity.ts';
import { legacyTokens, makeLegacyDatabase } from './fixtures/legacy-rooms.ts';

type Message<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;
type Peer = Awaited<ReturnType<typeof connect>>;

async function launch(path: string, deal = newRound, identity?: IdentityOptions) {
  const app = createGameServer(path, { bot: 0, discard: 45_000, claim: 12_000 }, deal, identity);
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
    send: (command: Command) => {
      const scoped = session?.instanceId && current && ['act', 'ready', 'again', 'leave', 'trustee', 'rules', 'dismiss', 'remove', 'vote', 'queue'].includes(command.type);
      ws.send(JSON.stringify(scoped ? { instanceId: session!.instanceId, entryId: session!.entryId, round: current!.round, ...command } : command));
    },
    snapshot: (predicate: (state: Snapshot) => boolean = () => true) => wait(() => current && predicate(current) ? current : undefined),
    session: () => wait(() => session),
  };
}

async function seatedFriends(url: string) {
  const host = await connect(url);
  host.send({ type: 'create', mode: 'friends', token: host.token });
  const { code } = await host.session();
  const players = [host];
  for (let seat = 1; seat < 4; seat += 1) {
    const guest = await connect(url);
    guest.send({ type: 'join', code, token: guest.token });
    assert.equal((await guest.session()).seat, seat);
    players.push(guest);
  }
  return { code, players, host };
}

function winningDeal(dealer: Seat) {
  const round = newRound(dealer, makeWall());
  round.players[0].hand = [0, 1, 2, 3, 4, 5, 9, 9, 9, 18, 19, 20, 26, 26];
  round.phase = { kind: 'turn', seat: 0, drawn: 26 };
  return round;
}

const dev = (value: string) => ({ kind: 'dev', value: `development-browser-identity-${value}` } as const);

function login(peer: Peer, credential: Extract<Command, { type: 'auth' }>['credential'], id = 'login',
  legacy?: { code: string; token: string }) {
  peer.send({ type: 'auth', id, version: 2, credential, legacy });
  return peer.find('auth', message => message.id === id);
}

test('A06、A09 同一身份并发创建，接管、资料冲突、退出和恢复', async () => {
  const app = await launch(':memory:', winningDeal, { development: true });
  try {
    const [first, second] = await Promise.all([connect(app.socket), connect(app.socket)]);
    const results = await Promise.all([login(first, dev('same')), login(second, dev('same'))]);
    assert.deepEqual(results[0].profile, results[1].profile);
    const owner = results[0].takeover ? second : first;
    const other = owner === first ? second : first;
    const creds = owner === first ? results[1] : results[0];
    owner.send({ type: 'create', mode: 'friends', token: owner.token });
    const state = await owner.snapshot();
    other.send({ type: 'profile', id: 'premature', version: 1, nickname: 1, avatar: 2 });
    assert.equal((await other.find('error', e => e.id === 'premature')).code, 'replaced');
    other.send({ type: 'takeover', id: 'take' });
    const takeover = await other.find('auth', e => e.id === 'take');
    assert.equal(takeover.active?.code, state.code);
    await owner.find('replaced');
    assert.equal((await other.snapshot(s => s.players[0].online)).you, 0);
    other.send({ type: 'profile', id: 'edit', version: 1, nickname: 1, avatar: 2 });
    const edited = await other.find('profile', s => s.id === 'edit');
    assert.deepEqual(edited.profile, { gameId: creds.profile.gameId, version: 2, nickname: 1, avatar: 2 });
    assert.deepEqual((await other.snapshot(s => s.players[0].profile?.version === 2)).players[0].profile, edited.profile);
    other.send({ type: 'profile', id: 'stale-edit', version: 1, nickname: 0, avatar: 0 });
    assert.equal((await other.find('error', e => e.id === 'stale-edit')).code, 'stale');
    other.send({ type: 'logout', id: 'logout' });
    await other.find('ack', e => e.id === 'logout');
    const returned = await connect(app.socket);
    const authenticated = await login(returned, dev('same'), 'return');
    assert.deepEqual(authenticated.profile, edited.profile);
    assert.equal((await returned.snapshot()).code, state.code);
    const independent = await connect(app.socket);
    assert.notEqual((await login(independent, dev('independent'))).profile.gameId, creds.profile.gameId);
  } finally {
    await app.close();
  }
});

test('A07、A27 公开服务拒绝匿名和预览身份，登录错误可恢复', async () => {
  const app = await launch(':memory:', winningDeal, { exchange: async code => {
    if (code === 'timeout') throw new IdentityError('timeout', '登录超时');
    return 'test-wechat-subject';
  } });
  try {
    const peer = await connect(app.socket);
    peer.send({ type: 'create', mode: 'practice', token: peer.token });
    assert.equal((await peer.find('error', e => e.code === 'unauthenticated')).code, 'unauthenticated');
    peer.send({ type: 'auth', id: 'dev', version: 2, credential: dev('forbidden') });
    assert.equal((await peer.find('error', e => e.id === 'dev')).code, 'forbidden');
    await delay(130);
    peer.send({ type: 'auth', id: 'bad-resume', version: 2, credential: { kind: 'resume', value: 'invalid' } });
    assert.equal((await peer.find('error', e => e.id === 'bad-resume')).code, 'expired');
    await delay(130);
    peer.send({ type: 'auth', id: 'timeout', version: 2, credential: { kind: 'wechat', value: 'timeout' } });
    assert.equal((await peer.find('error', e => e.id === 'timeout')).code, 'timeout');
    await delay(130);
    const signedIn = await login(peer, { kind: 'wechat', value: 'test-code' }, 'wechat');
    assert.equal(signedIn.takeover, false);
    peer.send({ type: 'logout', id: 'logout' });
    await peer.find('ack', e => e.id === 'logout');
    const reopened = await connect(app.socket);
    reopened.send({ type: 'auth', id: 'revoked', version: 2, credential: { kind: 'resume', value: signedIn.credential } });
    assert.equal((await reopened.find('error', e => e.id === 'revoked')).code, 'expired');
  } finally {
    await app.close();
  }
});

test('A10 旧库升级可重跑，凭证只能认领一次，失败时整次回滚', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mahjong-migration-'));
  const path = join(directory, 'rooms.sqlite');
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    const source = makeLegacyDatabase(path);
    let db = new DatabaseSync(path);
    db.prepare('UPDATE rooms SET payload = ? WHERE code = ?').run('{', source[4].code);
    db.close();
    assert.throws(() => new RoomStore(path), /Database migration failed/);
    db = new DatabaseSync(path);
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM rooms').get()?.count, 5);
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name = 'players'").get(), undefined);
    db.prepare('UPDATE rooms SET payload = ? WHERE code = ?').run(JSON.stringify(source[4]), source[4].code);
    db.close();
    const inspection = new RoomStore(path);
    const initial = inspection.load(Date.now() - 24 * 60 * 60_000);
    assert.equal(initial.length, 4);
    inspection.close();
    const second = new RoomStore(path);
    assert.deepEqual(second.load(0), initial);
    second.close();
    assert('round' in source[1]);
    assert.deepEqual(JSON.parse(JSON.stringify(initial[1].round)), source[1].round);
    assert.deepEqual(initial[2].spectators, [legacyTokens[4]]);
    assert.deepEqual(initial[3].settledScores, [6, -2, -2, -2]);
    app = await launch(path, winningDeal, { development: true });
    const [a, b] = await Promise.all([connect(app.socket), connect(app.socket)]);
    const old = { code: '710002', token: legacyTokens[0] };
    const profiles = await Promise.all([login(a, dev('claim-a'), 'legacy-a', old), login(b, dev('claim-b'), 'legacy-b', old)]);
    assert.equal(profiles.filter(p => p.active?.code === old.code).length, 1);
    const winner = profiles[0].active ? a : b;
    const restored = await winner.session();
    assert.notEqual(restored.token, legacyTokens[0]);
    assert.equal(restored.entryId, initial[1].members[0]?.entryId);
    assert.equal((await winner.snapshot()).step, initial[1].round?.step);
  } finally {
    await app?.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('A08、A11 至 A13 失败切房保座，房主变更房规，观众显式排队再补位', async () => {
  const app = await launch(':memory:', winningDeal, { development: true });
  try {
    const players = await Promise.all(Array.from({ length: 6 }, (_, i) => connect(app.socket).then(async peer => {
      await login(peer, dev(`friends-${i}`));
      return peer;
    })));
    const [host, south, west, north, watching, queueing] = players;
    host.send({ type: 'create', mode: 'friends', token: host.token, id: 'create' });
    const lobby = await host.snapshot();
    assert.deepEqual(lobby.rules, { rounds: 4, hints: false });
    assert.equal(lobby.host, 0);
    for (const peer of [south, west, north]) {
      peer.send({ type: 'join', code: lobby.code, token: peer.token, id: 'join' });
      await peer.session();
    }
    const scope = async (peer: Peer) => {
      const { instanceId, entryId } = await peer.session();
      return { instanceId, entryId, round: (await peer.snapshot()).round };
    };
    south.send({ type: 'rules', id: 'invalid-rules', rules: { rounds: 8, hints: true }, ...await scope(south) });
    assert.equal((await south.find('error', e => e.id === 'invalid-rules')).code, 'invalid');
    host.send({ type: 'ready', id: 'ready-before-rules', ...await scope(host) });
    await host.snapshot(s => s.players[0].ready);
    for (const rounds of [8, 16, 0, 4] as const) {
      host.send({ type: 'rules', id: `rules-${rounds}`, rules: { rounds, hints: true }, ...await scope(host) });
      const updated = await south.snapshot(s => s.rules?.rounds === rounds);
      assert(updated.players.every(p => !p.ready));
    }
    watching.send({ type: 'create', id: 'source', mode: 'practice', token: watching.token });
    const beforeSwitch = await watching.snapshot();
    watching.send({ type: 'switch', id: 'full', code: lobby.code, watch: false, ...await scope(watching) });
    assert.equal((await watching.find('error', e => e.id === 'full')).code, 'full');
    assert.equal((await watching.snapshot()).code, beforeSwitch.code);
    watching.send({ type: 'switch', id: 'watch', code: lobby.code, watch: true, ...await scope(watching) });
    await watching.snapshot(s => s.code === lobby.code && s.queued === false);
    queueing.send({ type: 'watch', id: 'watch', code: lobby.code, token: queueing.token });
    await queueing.snapshot(s => s.you === null && s.queued === false);
    queueing.send({ type: 'queue', id: 'queue', value: true, ...await scope(queueing) });
    await queueing.snapshot(s => s.queuePosition === 1);
    for (const peer of [host, south, west, north]) peer.send({ type: 'ready', id: 'ready', ...await scope(peer) });
    const started = await host.snapshot(s => s.stage === 'playing');
    const oldWatch = await scope(queueing);
    host.send({ type: 'leave', id: 'leave', ...await scope(host) });
    const promoted = await queueing.snapshot(s => s.you === 0);
    assert.equal(promoted.host, 1);
    assert.deepEqual(promoted.hand, started.hand);
    assert.equal((await watching.snapshot()).queued, false);
    queueing.send({ type: 'leave', id: 'stale-watch', watching: true, ...oldWatch });
    assert.equal((await queueing.find('error', e => e.id === 'stale-watch')).code, 'stale');
  } finally {
    await app.close();
  }
});

test('A14、A15 托管可取消，投票拒绝、人员变动与到期撤销，中止不计分', () => {
  const room = makeRoom('555111', 'friends', 'host', 0, winningDeal);
  for (const seat of [1, 2, 3] as const) fillSeat(room, seat, String(seat));
  const online = new Set(['host', '1', '2', '3']);
  for (const seat of [0, 1, 2, 3] as const) changeRoom(room, seat, { type: 'ready', id: 'ready' }, 0, online, winningDeal);
  assert.equal(changeRoom(room, 0, { type: 'trustee', id: 'auto', value: true }, 1, online), 'changed');
  assert.equal(changeRoom(room, 0, { type: 'act', id: 'manual', round: 1, step: 1, action: { kind: 'win' } }, 2, online), 'stale');
  assert.equal(changeRoom(room, 0, { type: 'trustee', id: 'manual', value: false }, 3, online), 'changed');
  assert.equal(advanceTimers(room, 4, { bot: 0, discard: 45_000, claim: 12_000 }), false);
  assert.equal(changeRoom(room, 1, { type: 'remove', id: 'remove', targetEntryId: room.members[0]!.entryId }, 4, online), 'invalid');
  changeRoom(room, 1, { type: 'dismiss', id: 'start-1', confirmed: true }, 4, online);
  changeRoom(room, 2, { type: 'vote', id: 'refuse', value: false, voteId: room.vote!.id }, 5, online);
  assert.equal(room.vote, undefined);
  changeRoom(room, 1, { type: 'dismiss', id: 'start-2', confirmed: true }, 6, online);
  const restored = structuredClone(room);
  assert.equal(restored.vote?.id, (room.vote as Room['vote'])?.id);
  maintainWaiting(room, online, 60_006);
  assert.equal(room.vote, undefined);
  changeRoom(room, 1, { type: 'dismiss', id: 'start-3', confirmed: true }, 60_007, online);
  changeRoom(room, 2, { type: 'leave', id: 'leave' }, 60_008, online);
  assert.equal(room.vote, undefined);
  changeRoom(room, 1, { type: 'dismiss', id: 'start-4', confirmed: true }, 60_009, online);
  const voteId = (room.vote as Room['vote'])!.id;
  for (const seat of [0, 3] as const) changeRoom(room, seat, { type: 'vote', id: 'accept', value: true, voteId }, 60_010, online);
  assert.equal(room.ended, 'dismissed');
  assert.equal(room.resultAt, undefined);
  assert.equal(advanceTimers(room, 120_000, defaultTiming), false);
});

test('2.1 已解散的 1000 间旧房回收，已结算战绩和回执仍然有效', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mahjong-room-cleanup-'));
  const path = join(directory, 'rooms.sqlite');
  const store = new RoomStore(path);
  const db = new DatabaseSync(path);
  const now = Date.now();
  const account = store.accountFor('dev', 'local', 'cleanup-history', now);
  const settled = makeRoom('100000', 'practice', 'old', now, winningDeal);
  Object.assign(settled.members[0]!, { playerId: account.id, profile: account.profile });
  changeRoom(settled, 0, { type: 'act', id: 'win', round: 1, step: 1, action: { kind: 'win' } }, now, new Set(['old']));
  store.save(settled);
  store.writeReceipt(account.id, 'act', 'win', 'prior-operation', now);
  store.close();
  db.exec('BEGIN');
  const insert = db.prepare('INSERT OR REPLACE INTO rooms VALUES (?, ?, ?)');
  for (let i = 0; i < 1000; i += 1) {
    const code = String(100000 + i);
    const room = i === 0 ? settled : makeRoom(code, 'friends', `old-${i}`, now);
    endRoom(room, 'dismissed', now);
    insert.run(code, now, JSON.stringify(room));
  }
  db.exec('COMMIT');
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch(path, winningDeal, { development: true });
    const peer = await connect(app.socket);
    await login(peer, dev('cleanup-new'));
    peer.send({ type: 'create', id: 'after-cleanup', mode: 'friends', token: peer.token });
    const entered = await wait(() => peer.messages.find(m => m.type === 'session' || m.type === 'error'));
    assert.equal(entered.type, 'session');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM rooms').get()?.count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM round_results').get()?.count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM participations').get()?.count, 4);
    assert.equal(db.prepare('SELECT fingerprint FROM receipts WHERE id = ?').get('win')?.fingerprint, 'prior-operation');
    assert.equal(db.prepare('SELECT reason FROM matches WHERE id = ?').get(settled.instanceId)?.reason, 'dismissed');
  } finally {
    await app?.close();
    db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('2.1 达到 1000 间真实活跃房上限时拒绝创建，现场解散后立即恢复容量', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mahjong-room-limit-'));
  const path = join(directory, 'rooms.sqlite');
  const store = new RoomStore(path);
  const now = Date.now();
  const held = randomUUID();
  store.transaction(() => {
    for (let i = 0; i < 1000; i += 1) store.writeRoom(makeRoom(String(100000 + i), 'friends', i === 0 ? held : randomUUID(), now));
  });
  store.close();
  const db = new DatabaseSync(path);
  const app = await launch(path);
  try {
    const [peer, host] = await Promise.all([connect(app.socket), connect(app.socket)]);
    peer.send({ type: 'create', id: 'at-capacity', mode: 'friends', token: peer.token });
    const full = await peer.find('error');
    assert.equal(full.code, 'busy');
    host.send({ type: 'resume', code: '100000', token: held });
    await host.snapshot();
    host.send({ type: 'dismiss', id: 'free-one', confirmed: true });
    assert.equal((await host.find('tableClosed')).reason, 'dismissed');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM rooms').get()?.count, 999);
    assert.equal(full.id, 'at-capacity');
    peer.send({ type: 'create', id: 'at-capacity', mode: 'friends', token: peer.token });
    await peer.snapshot();
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM rooms').get()?.count, 1000);
  } finally {
    db.close();
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('2.1 首局解散投票保留正常结算，续局撤销并拒绝迟到票', async () => {
  const app = await launch(':memory:', winningDeal, { legacy: true, development: true });
  try {
    const players = await Promise.all(Array.from({ length: 4 }, async (_, index) => {
      const peer = await connect(app.socket);
      await login(peer, dev(`vote-round-${index}`));
      return peer;
    }));
    const [host, ...guests] = players;
    host.send({ type: 'create', id: 'create-vote-room', mode: 'friends', token: host.token });
    const room = await host.snapshot();
    for (const peer of guests) {
      peer.send({ type: 'join', id: 'join-vote-room', code: room.code, token: peer.token });
      await peer.session();
    }
    for (const peer of players) peer.send({ type: 'ready', id: 'ready-vote-room' });
    const started = await host.snapshot(s => s.stage === 'playing');
    host.send({ type: 'dismiss', id: 'first-vote', confirmed: true });
    const opened = await guests[0].snapshot(s => Boolean(s.vote));
    const voteId = opened.vote!.id;
    await play(host, started, { kind: 'win' }, 'first-result');
    const result = await host.snapshot(s => s.stage === 'result');
    assert.equal(result.vote?.id, voteId);
    assert.deepEqual(result.resultScores, [3, -1, -1, -1]);
    for (const peer of players) peer.send({ type: 'again', id: 'first-again', round: 1 });
    const next = await guests[0].snapshot(s => s.stage === 'playing' && s.round === 2);
    assert.equal(next.vote, undefined);
    guests[0].send({ type: 'vote', id: 'late-vote-original-round', round: 1, voteId, value: true });
    assert.equal((await guests[0].find('error', e => e.id === 'late-vote-original-round')).code, 'stale');
    guests[0].send({ type: 'vote', id: 'late-vote-current-round', round: 2, voteId, value: true });
    assert.equal((await guests[0].find('error', e => e.id === 'late-vote-current-round')).code, 'stale');
    host.send({ type: 'dismiss', id: 'second-vote', confirmed: true });
    const second = await guests[0].snapshot(s => Boolean(s.vote));
    assert.notEqual(second.vote?.id, voteId);
    assert.deepEqual(second.vote?.agreed, [0]);
  } finally {
    await app.close();
  }
});

test('A20 反馈限长、失败后重试、幂等回执及限频', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mahjong-feedback-'));
  const path = join(directory, 'rooms.sqlite');
  const app = await launch(path, winningDeal, { development: true });
  const db = new DatabaseSync(path);
  try {
    const peer = await connect(app.socket);
    await login(peer, dev('feedback'));
    const submit = { type: 'feedback', id: 'report', text: '本机反馈故障测试', category: 0 } as const;
    db.exec("CREATE TRIGGER reject_feedback BEFORE INSERT ON feedback BEGIN SELECT RAISE(ABORT, 'simulated write fault'); END");
    peer.send(submit);
    assert.equal((await peer.find('error', m => m.id === submit.id)).code, 'busy');
    db.exec('DROP TRIGGER reject_feedback');
    peer.send(submit);
    const first = await peer.find('feedback');
    peer.send(submit);
    await wait(() => peer.messages.filter(m => m.type === 'feedback' && m.receipt === first.receipt).length === 2 ? true : undefined);
    peer.send({ ...submit, text: ' ' });
    peer.send({ ...submit, text: '验'.repeat(241) });
    await wait(() => peer.messages.filter(m => m.type === 'error' && m.code === 'invalid').length === 2 ? true : undefined);
    for (let i = 0; i < 2; i += 1) {
      peer.send({ ...submit, id: `report-${i}` });
      await peer.find('feedback', m => m.id === `report-${i}`);
    }
    peer.send({ ...submit, id: 'too-many' });
    assert.equal((await peer.find('error', m => m.id === 'too-many')).code, 'limited');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM feedback').get()?.count, 3);
  } finally {
    db.close();
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('A22 听牌只用本人和公开信息，观众及关闭房规没有提示', () => {
  const room = makeRoom('555112', 'practice', 'host', 0, winningDeal);
  const initial = snapshotFor(room, 0, new Set([0]), 0, defaultTiming);
  assert(initial.hints?.options.find(option => option.discard === 26)?.wins.some(win => win.tile === 26));
  room.round!.wall = Array(30).fill(26);
  room.round!.players[1].hand = Array(13).fill(26);
  room.round!.players[2].melds = [{ kind: 'concealedKong', tile: 26 }];
  const changed = snapshotFor(room, 0, new Set([0]), 0, defaultTiming);
  assert.deepEqual(initial.hints, changed.hints);
  assert.equal(snapshotFor(room, null, new Set(), 0, defaultTiming).hints, undefined);
  room.rules.hints = false;
  assert.equal(snapshotFor(room, 0, new Set([0]), 0, defaultTiming).hints, undefined);
});

test('A24 动作按事件去重，静音与减少动效，暗牌不报牌', () => {
  const calls: string[] = [];
  const platform = { play: (path: string) => calls.push(path), vibrate: () => calls.push('vibrate'), dialect: false };
  const effects = new TableEffects();
  const settings = { ...defaultSettings, voice: true };
  const event = { id: 'a', instanceId: 't', at: 50, kind: 'discard', seat: 1, tile: 21 } as const;
  assert.equal(effects.play(event, 't', 0, 50, 0, settings, platform)?.animate, true);
  assert.equal(effects.play(event, 't', 0, 54, 4, settings, platform), undefined);
  assert.equal(effects.play({ ...event, id: 'old' }, 't', 0, 3054, 3004, settings, platform), undefined);
  const drawing = effects.play({ ...event, id: 'draw', kind: 'draw' }, 't', 0, 200, 150, settings, platform);
  assert.equal(drawing?.label, '南家摸牌');
  const reduced = { ...settings, reducedMotion: true, sound: false, voice: false, vibration: false };
  assert.equal(effects.play({ ...event, id: 'silent', kind: 'win', seat: 0 }, 't', 0, 201, 151, reduced, platform)?.animate, false);
  assert.deepEqual(calls, ['fx/discard', 'voice-cn/tile-21', 'fx/draw']);
});

test('A25 两桌消息隔离、去重与限频，重连没有旧事件', async () => {
  const app = await launch(':memory:', winningDeal, { development: true });
  try {
    const [sender, listener, elsewhere] = await Promise.all([connect(app.socket), connect(app.socket), connect(app.socket)]);
    const identities = await Promise.all([sender, listener, elsewhere].map((peer, i) => login(peer, dev(`chat-${i}`))));
    sender.send({ type: 'create', id: 'room-a', mode: 'friends', token: sender.token });
    elsewhere.send({ type: 'create', id: 'room-b', mode: 'practice', token: elsewhere.token });
    const state = await sender.snapshot();
    await elsewhere.snapshot();
    listener.send({ type: 'join', id: 'join', token: listener.token, code: state.code });
    await listener.snapshot();
    const { entryId, instanceId } = await sender.session();
    const chat = { type: 'chat', id: 'chat', phrase: 0, entryId, instanceId, round: 0 } as const;
    sender.send(chat);
    assert.equal((await listener.find('chat')).phrase, 0);
    sender.send(chat);
    sender.send({ ...chat, id: 'second' });
    assert.equal((await sender.find('error', m => m.id === 'second')).code, 'limited');
    assert.equal(listener.messages.filter(m => m.type === 'chat').length, 1);
    assert.equal(elsewhere.messages.some(m => m.type === 'chat'), false);
    const oldClose = once(listener.ws, 'close');
    listener.ws.close();
    await oldClose;
    await sender.snapshot(s => !s.players[1].online);
    const returned = await connect(app.socket);
    await login(returned, { kind: 'resume', value: identities[1].credential });
    await returned.snapshot();
    assert.equal(returned.messages.some(m => m.type === 'chat' || m.type === 'event'), false);
  } finally {
    await app.close();
  }
});

test('A16 至 A18 结算事务故障可重试，去重、20 项分页及房号复用', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mahjong-history-'));
  const path = join(directory, 'rooms.sqlite');
  const app = await launch(path, winningDeal, { development: true });
  const db = new DatabaseSync(path);
  try {
    const player = await connect(app.socket);
    const identity = await login(player, dev('history'));
    player.send({ type: 'create', id: 'create', mode: 'practice', token: player.token });
    const state = await player.snapshot();
    db.exec("CREATE TRIGGER reject_result BEFORE INSERT ON round_results BEGIN SELECT RAISE(ABORT, 'simulated write fault'); END");
    const last = { type: 'act', id: 'win', round: 1, step: state.step, action: { kind: 'win' } } as const;
    player.send(last);
    assert.equal((await player.find('error', m => m.id === 'win')).code, 'busy');
    assert.equal((await player.snapshot()).stage, 'playing');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM round_results').get()?.count, 0);
    db.exec('DROP TRIGGER reject_result');
    await play(player, state, { kind: 'win' }, 'win');
    const result = await player.snapshot(s => s.stage === 'result');
    player.send(last);
    await wait(() => player.messages.filter(m => m.type === 'ack' && m.id === 'win').length === 2 ? true : undefined);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM participations').get()?.count, 4);
    player.send({ ...last, action: { kind: 'discard', tile: 0 } });
    assert.equal((await player.find('error', m => m.id === 'win' && m.code === 'invalid')).code, 'invalid');
    const outsider = await connect(app.socket);
    await login(outsider, dev('outsider'));
    outsider.send({ type: 'record', id: 'other-record', recordId: result.recordId! });
    assert.equal((await outsider.find('error', m => m.id === 'other-record')).code, 'forbidden');
    player.send({ type: 'record', id: 'record', recordId: result.recordId! });
    const detail = await player.find('record');
    assert.equal(detail.record.participants.reduce((sum, participant) => sum + participant.points, 0), 0);
    assert.equal(detail.record.participants[0].profile?.gameId, identity.profile.gameId);
    const playerId = String(db.prepare('SELECT id FROM players WHERE game_id = ?').get(identity.profile.gameId)?.id);
    const store = new RoomStore(path);
    store.delete(state.code);
    const now = Date.now();
    const extra = (index: number) => {
      const room = makeRoom('777777', 'practice', 'p', now + index, winningDeal);
      Object.assign(room.members[0]!, { playerId, profile: identity.profile });
      changeRoom(room, 0, { type: 'act', id: 'win', round: 1, step: room.round!.step, action: { kind: 'win' } }, now + index, new Set(['p']));
      store.save(room);
      store.delete(room.code);
      return room;
    };
    try {
      const lastRoom = Array.from({ length: 21 }, (_, index) => extra(index + 1)).at(-1)!;
      const page = store.history(playerId)!;
      const added = extra(22);
      const older = store.history(playerId, undefined, page.cursor)!;
      assert.equal(page.records.length, 20);
      assert.equal(older.records.length, 2);
      assert.equal(new Set([...page.records, ...older.records].map(r => r.id)).size, 22);
      assert.equal(older.stats.practice.wins, 23);
      assert.equal(older.stats.friends.count, 0);
      assert.notEqual(lastRoom.instanceId, added.instanceId);
      assert.equal(store.match(lastRoom.instanceId, playerId)?.match.participants.reduce((sum, person) => sum + person.points, 0), 0);
    } finally {
      store.close();
    }
  } finally {
    db.close();
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('A16 四局完成只计一次，绑定释放并能再开同规则新场', async () => {
  const app = await launch(':memory:', winningDeal, { development: true });
  try {
    const players = await Promise.all(Array.from({ length: 4 }, (_, i) => connect(app.socket).then(async peer => {
      await login(peer, dev(`series-${i}`));
      return peer;
    })));
    const [host, ...guests] = players;
    host.send({ type: 'create', id: 'create', mode: 'friends', token: host.token });
    const first = await host.snapshot();
    for (const peer of guests) {
      peer.send({ type: 'join', id: 'join', code: first.code, token: peer.token });
      await peer.session();
    }
    for (const peer of players) peer.send({ type: 'ready', id: 'ready' });
    for (let round = 1; round <= 4; round += 1) {
      const start = await host.snapshot(s => s.stage === 'playing' && s.round === round);
      await play(host, start, { kind: 'win' }, `win-${round}`);
      const result = await host.snapshot(s => s.stage === 'result' && s.round === round);
      assert.deepEqual(result.resultScores, [3 * round, -round, -round, -round]);
      if (round < 4) {
        for (const peer of players) peer.send({ type: 'again', id: `again-${round}`, round });
      } else {
        assert.equal(result.finished, 'complete');
        assert.equal(result.match?.completed, 4);
        assert.equal(result.match?.participants.reduce((total, p) => total + p.points, 0), 0);
      }
    }
    host.send({ type: 'again', id: 'finished', round: 4 });
    assert.equal((await host.find('error', e => e.id === 'finished')).code, 'stale');
    host.send({ type: 'create', id: 'new', mode: 'friends', token: host.token, rules: first.rules });
    const reopened = await host.snapshot(s => s.instanceId !== first.instanceId);
    assert.equal(reopened.round, 0);
    assert.equal(reopened.players[0].score, 0);
    assert.deepEqual(reopened.rules, first.rules);
  } finally {
    await app.close();
  }
});

test('A17、A28 定时器结算故障重试，从一致性副本恢复身份与对局', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mahjong-backup-'));
  const path = join(directory, 'rooms.sqlite');
  const copy = join(directory, 'recovered.sqlite');
  let app = await launch(path, winningDeal, { development: true });
  const db = new DatabaseSync(path);
  try {
    const peer = await connect(app.socket);
    const identity = await login(peer, dev('backup'));
    peer.send({ type: 'create', id: 'create', mode: 'practice', token: peer.token });
    const open = await peer.snapshot(s => s.stage === 'playing');
    db.exec("CREATE TRIGGER reject_timer_result BEFORE INSERT ON round_results BEGIN SELECT RAISE(ABORT, 'simulated timer fault'); END");
    peer.send({ type: 'trustee', id: 'trustee', round: 1, value: true });
    await peer.find('ack', m => m.id === 'trustee');
    await delay(115);
    assert.equal((await peer.snapshot()).stage, 'playing');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM round_results').get()?.count, 0);
    db.exec('DROP TRIGGER reject_timer_result');
    await peer.snapshot(s => s.stage === 'result');
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM round_results').get()?.count, 1);
    db.prepare('VACUUM INTO ?').run(copy);
    await app.close();
    app = await launch(copy, winningDeal, { development: true });
    const recovered = await connect(app.socket);
    const loginResult = await login(recovered, { kind: 'resume', value: identity.credential });
    assert.equal(loginResult.profile.gameId, identity.profile.gameId);
    assert.equal(loginResult.active?.instanceId, open.instanceId);
    const restored = await recovered.snapshot(s => s.stage === 'result');
    assert.equal(restored.resultYou, 0);
    recovered.send({ type: 'again', id: 'again', round: 1 });
    const next = await recovered.snapshot(s => s.stage === 'playing' && s.round === 2);
    await play(recovered, next, { kind: 'win' }, 'second-win');
    await recovered.snapshot(s => s.stage === 'result' && s.round === 2);
    recovered.send({ type: 'history', id: 'history' });
    assert.equal((await recovered.find('history')).stats.practice.count, 2);
  } finally {
    await app.close();
    db.close();
    await rm(directory, { recursive: true, force: true });
  }
});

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

for (const intent of ['ready', 'again'] as const) {
  test(`A02 离线玩家重新确认前不能开始：${intent}`, async () => {
    const app = await launch(':memory:', winningDeal);
    try {
      const { code, players, host } = await seatedFriends(app.socket);
      if (intent === 'again') {
        for (const peer of players) peer.send({ type: 'ready', id: 'first' });
        await play(host, await host.snapshot(s => s.stage === 'playing'), { kind: 'win' }, 'settle');
        await host.snapshot(s => s.stage === 'result');
      }
      const round = intent === 'again' ? 1 : 0;
      const outgoing = players[3];
      outgoing.send({ type: intent, id: 'before-disconnect', round });
      await outgoing.find('ack', m => m.id === 'before-disconnect');
      outgoing.ws.close();
      await host.snapshot(s => !s.players[3].online);
      for (const peer of players.slice(0, 3)) {
        peer.send({ type: intent, id: 'confirmed', round });
        await peer.find('ack', m => m.id === 'confirmed');
      }
      const final = await host.snapshot(s => s.stage === 'playing' || s.players[2][intent === 'ready' ? 'ready' : 'rematch']);
      assert.equal(final.round, round, '离线确认不能触发开局');
      const returning = await connect(app.socket);
      returning.send({ type: 'resume', code, token: outgoing.token });
      const restored = await returning.snapshot();
      assert.equal(restored.players[3][intent === 'ready' ? 'ready' : 'rematch'], false);
      returning.send({ type: intent, id: 'confirmed-after-return', round });
      assert.equal((await host.snapshot(s => s.stage === 'playing')).round, round + 1);
    } finally {
      await app.close();
    }
  });
}

test('A03 结算时拒绝上一局的指令，保留已离桌牌友的累计得分和归属', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mahjong-settlement-'));
  const path = join(directory, 'rooms.sqlite');
  let app = await launch(path, winningDeal);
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
    assert.deepEqual(after.resultScores, [6, -2, -2, -2]);
    assert.deepEqual(after.result, settled.result);
    const replacement = await connect(app.socket);
    replacement.send({ type: 'watch', code, token: replacement.token });
    const filled = await replacement.snapshot(state => state.you === 0 && state.players.every(player => player.occupied));
    assert.deepEqual(filled.hand, []);
    assert.deepEqual(filled.result, settled.result);
    assert.deepEqual(filled.resultScores, [6, -2, -2, -2]);
    assert.deepEqual(filled.players.map(player => player.score), [0, -2, -2, -2]);
    assert.equal(filled.resultYou, null, '补位者不能被标成上一局东家的本人');
    const labels: string[] = [];
    const noop = () => {};
    const drawing = {
      ctx: { save: noop, restore: noop }, clip: noop, rect: noop, tile: noop, button: noop, panel: noop,
      gradient: (_y: number, _height: number, first: string) => first,
      text: (label: string) => labels.push(label),
    } as unknown as Drawing;
    settlement(drawing, { w: 402, top: 90, bottom: 855 }, filled, 0);
    assert(labels.includes('总分 6'));
    assert(labels.includes('下局入座 · 起始 0'));
    assert(!labels.includes('东 · 我'));

    await app.close();
    app = await launch(path, winningDeal);
    const returned = await Promise.all([replacement, ...others].map(async previous => {
      const peer = await connect(app.socket);
      peer.send({ type: 'resume', code, token: previous.token });
      await peer.session();
      return peer;
    }));
    const restored = await returned[0].snapshot(s => s.players.every(p => p.online));
    assert.equal(restored.resultYou, null);
    assert.deepEqual(restored.resultScores, [6, -2, -2, -2]);
    for (const peer of returned) peer.send({ type: 'again', id: 'third-round', round: 2 });
    const continued = await returned[0].snapshot(state => state.round === 3);
    assert.deepEqual(continued.players.map(player => player.score), [0, -2, -2, -2]);
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('A04 保座截止在重启后不变，截止同刻释放给在线队首', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mahjong-reservation-'));
  const path = join(directory, 'rooms.sqlite');
  try {
    const now = Date.now();
    const room = makeRoom('123456', 'friends', 'host', now);
    fillSeat(room, 1, 'guest');
    room.members[1]!.ready = true;
    room.spectators = ['offline', 'online'];
    maintainWaiting(room, new Set(['host', 'online']), now);
    const deadline = now + 90_000;
    assert.equal(room.members[1]!.reservedUntil, deadline);
    assert.equal(room.members[1]!.ready, false);

    let store = new RoomStore(path);
    store.save(room);
    store.close();
    store = new RoomStore(path);
    const restored = store.load(0)[0];
    store.close();
    maintainWaiting(restored, new Set(['host']), now + 500);
    assert.equal(restored.members[1]!.reservedUntil, deadline);

    const early = structuredClone(restored);
    maintainWaiting(early, new Set(['host', 'guest']), deadline - 1);
    assert.equal(early.members[1]!.entryId, room.members[1]!.entryId);
    assert.equal(early.members[1]!.reservedUntil, undefined);

    for (const expiredAt of [deadline, deadline + 1]) {
      const expired = structuredClone(restored);
      const online = new Set(['host', 'guest', 'online']);
      maintainWaiting(expired, online, expiredAt);
      promoteSpectators(expired, online);
      assert.equal(seatFor(expired, 'guest'), undefined);
      assert.equal(seatFor(expired, 'online'), 1);
      assert.notEqual(expired.members[1]!.entryId, room.members[1]!.entryId);
      assert.equal(seatFor(expired, 'host'), 0);
      assert.deepEqual(expired.spectators, ['offline']);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('A05 局中失联超过 90 秒仍保座，先执行超时，结算才开始保留期', () => {
  const room = makeRoom('123456', 'friends', 'host', 0);
  for (const seat of [1, 2, 3] as const) fillSeat(room, seat, String(seat));
  const online = new Set(['host', '1', '2', '3']);
  for (const seat of [0, 1, 2, 3] as const) {
    assert.equal(changeRoom(room, seat, { type: 'ready', id: 'ready' }, 0, online, winningDeal), 'changed');
  }
  online.delete('host');
  assert.equal(maintainWaiting(room, online, 91_000), false);
  assert.equal(room.members[0]?.reservedUntil, undefined);
  assert(advanceTimers(room, 91_000, defaultTiming));
  assert.deepEqual(room.round!.players[0].river, [26]);
  assert.equal(room.members[0]?.token, 'host');
  room.round = winningDeal(0);
  room.round.wall = [];
  changeRoom(room, 0, { type: 'act', id: 'last', round: 1, step: room.round.step, action: { kind: 'win' } }, 100_000, online);
  assert.equal(room.round.phase.kind, 'end');
  assert(maintainWaiting(room, online, 100_000));
  assert.equal(room.members[0]?.reservedUntil, 190_000);
});

test('观战保护暗牌，重启恢复排队顺序，离桌时跳过离线观众并交接当前回合', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mahjong-watch-'));
  const path = join(directory, 'rooms.sqlite');
  function deal(dealer: Seat) {
    const wall = makeWall();
    for (let i = 1; i <= 3; i += 1) [wall[i], wall[4 * i]] = [wall[4 * i], wall[i]];
    return newRound(dealer, wall);
  }
  let app = await launch(path, deal);
  try {
    const host = await connect(app.socket);
    host.send({ type: 'create', mode: 'friends', token: host.token });
    const { code } = await host.session();
    const guests: Peer[] = [];
    for (let seat = 1; seat <= 3; seat += 1) {
      const guest = await connect(app.socket);
      guest.send({ type: 'join', code, token: guest.token });
      assert.equal((await guest.session()).seat, seat);
      guests.push(guest);
    }
    const first = await connect(app.socket);
    const second = await connect(app.socket);
    first.send({ type: 'watch', code, token: first.token });
    await first.snapshot(s => s.queuePosition === 1);
    second.send({ type: 'watch', code, token: second.token });
    await second.snapshot(s => s.queuePosition === 2);
    second.send({ type: 'watch', code, token: second.token });
    assert.equal((await second.snapshot()).spectators, 2);

    for (const peer of [host, ...guests]) peer.send({ type: 'ready', id: 'ready' });
    const start = await host.snapshot(s => s.stage === 'playing');
    await play(host, start, { kind: 'concealedKong', tile: 0 }, 'concealed');
    const afterKong = await host.snapshot(s => s.step > start.step);
    const publicView = await second.snapshot(s => s.step === afterKong.step);
    assert.equal(publicView.you, null);
    assert.deepEqual(publicView.hand, []);
    assert.equal(publicView.drawn, undefined);
    assert.deepEqual(publicView.actions, []);
    assert.deepEqual(publicView.players[0].melds, [{ kind: 'concealedKong' }]);
    assert.equal(publicView.remainingMs, undefined);
    second.send({ type: 'act', id: 'spectator-act', round: 1, step: afterKong.step, action: discard(afterKong) });
    assert.equal((await second.find('error', message => message.id === 'spectator-act')).code, 'invalid');

    await app.close();
    app = await launch(path, deal);
    const resume = async (token: string) => {
      const peer = await connect(app.socket);
      peer.send({ type: 'resume', code, token });
      await peer.session();
      return peer;
    };
    const queuedSecond = await resume(second.token);
    assert.equal((await queuedSecond.snapshot()).queuePosition, 2);
    const seatedHost = await resume(host.token);
    const disconnecting = await resume(guests[0].token);
    await queuedSecond.snapshot(s => s.players[1].online);
    disconnecting.ws.close();
    const disconnected = await queuedSecond.snapshot(s => !s.players[1].online);
    assert.equal(disconnected.players[1].occupied, true);
    assert.equal(disconnected.you, null);

    seatedHost.send({ type: 'leave', id: 'leave', round: 1 });
    await seatedHost.find('ack', message => message.id === 'leave');
    const promoted = await queuedSecond.snapshot(s => s.you === 0);
    const sessionIndex = queuedSecond.messages.findIndex(m => m.type === 'session' && m.session.seat === 0);
    const snapshotIndex = queuedSecond.messages.findIndex(m => m.type === 'snapshot' && m.snapshot.you === 0);
    assert(sessionIndex >= 0 && snapshotIndex > sessionIndex);
    assert.equal(promoted.round, afterKong.round);
    assert.equal(promoted.step, afterKong.step);
    assert.deepEqual(promoted.hand, afterKong.hand);
    assert.equal(promoted.drawn, afterKong.drawn);
    assert.deepEqual(promoted.actions, afterKong.actions);
    assert.deepEqual(promoted.players[0].melds, afterKong.players[0].melds);

    queuedSecond.send({ type: 'leave', id: 'late-watch-exit', watching: true, round: 1 });
    assert.equal((await queuedSecond.find('error', m => m.id === 'late-watch-exit')).code, 'stale');
    await play(queuedSecond, promoted, discard(promoted), 'takeover-discard');
    seatedHost.send({ type: 'resume', code, token: host.token });
    assert.equal((await seatedHost.find('error')).code, 'missing');

    const queuedFirst = await resume(first.token);
    assert.equal((await queuedFirst.snapshot()).queuePosition, 1);
    const returnedGuest = await resume(guests[0].token);
    assert.equal((await returnedGuest.session()).seat, 1);
    returnedGuest.send({ type: 'leave', id: 'guest-leave', round: 1 });
    await queuedFirst.snapshot(s => s.you === 1);

    queuedSecond.send({ type: 'leave', id: 'no-watchers', round: 1 });
    await queuedFirst.snapshot(s => Boolean(s.players[0].covering));
    const late = await connect(app.socket);
    late.send({ type: 'watch', code, token: late.token });
    const reclaimed = await late.snapshot(s => s.you === 0);
    assert.equal(reclaimed.round, 1);
    assert.equal(reclaimed.players[0].covering, undefined);
  } finally {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});
