import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocket } from 'ws';
import { createGameServer } from '../server/http.ts';
import { makeWall, newRound } from '../server/rules.ts';
import { protocolVersion, type Command, type Seat, type ServerMessage, type Session } from '../shared/protocol.ts';

const seconds = Number(process.env.SWEEP_SECONDS ?? 180);
assert(Number.isFinite(seconds) && seconds > 0);
const output = process.env.SWEEP_OUTPUT ?? 'test-results/v2.1-after/soak.json';
const temporary = await mkdtemp(join(tmpdir(), 'mahjong-soak-'));
const database = join(temporary, 'client-load.sqlite');
const laneCount = 6;

function deal(dealer: Seat) {
  const wall = makeWall();
  const hand = [0, 1, 2, 3, 4, 5, 9, 9, 9, 18, 19, 20, 26, 26];
  const first = Array<number>(53);
  for (let i = 0; i < 13; i += 1) first[4 * i] = hand[i];
  first[52] = hand[13];
  for (const tile of hand) wall.splice(wall.indexOf(tile), 1);
  for (let i = 0; i < first.length; i += 1) first[i] ??= wall.shift()!;
  return newRound(dealer, [...first, ...wall]);
}

const app = createGameServer(database, undefined, deal, { development: true });
app.http.listen(0, '127.0.0.1');
await once(app.http, 'listening');
const address = app.http.address();
assert(address && typeof address === 'object');
const url = `ws://127.0.0.1:${address.port}/game`;

async function connect(lane: number, seat: number) {
  const socket = new WebSocket(url);
  let inbox: ServerMessage[] = [];
  let session: Session | undefined;
  socket.on('message', raw => {
    const message = JSON.parse(raw.toString()) as ServerMessage;
    if (message.type === 'session') session = message.session;
    if (message.type === 'ack' || message.type === 'event') return;
    inbox.push(message);
    if (inbox.length > 48) inbox.shift();
  });
  const receive = async <T extends ServerMessage['type']>(type: T, predicate: (message: Extract<ServerMessage, { type: T }>) => boolean = () => true) => {
    const deadline = Date.now() + 4500;
    while (Date.now() < deadline) {
      const index = inbox.findIndex(message => message.type === type && predicate(message as Extract<ServerMessage, { type: T }>));
      if (index !== -1) {
        const result = inbox[index] as Extract<ServerMessage, { type: T }>;
        inbox = inbox.slice(index + 1);
        return result;
      }
      const error = inbox.find(message => message.type === 'error');
      assert(!error, JSON.stringify(error));
      await delay(8);
    }
    throw new Error(`Room ${lane}, seat ${seat} timed out waiting for ${type}`);
  };
  const send = (command: Command) => socket.send(JSON.stringify(command));
  const hello = await receive('hello');
  send({ type: 'auth', id: `login-${lane}-${seat}`, version: protocolVersion, credential: {
    kind: 'dev', value: `local-soak-player-identity-${lane}-${seat}`,
  } });
  await receive('auth');
  return { socket, token: hello.token, send, receive, scope: (round: number) => ({ instanceId: session?.instanceId, entryId: session?.entryId, round }) };
}

let completed = 0;
const samples: { seconds: number; rss: number; heapUsed: number }[] = [];
const clients = await Promise.all(Array.from({ length: laneCount }, (_, lane) =>
  Promise.all(Array.from({ length: 4 }, (_, seat) => connect(lane, seat)))));

async function runMatch(players: (typeof clients)[number], serial: number) {
  const host = players[0];
  host.send({ type: 'create', id: `create-${serial}`, mode: 'friends', token: host.token });
  const session = await host.receive('session');
  await Promise.all(players.slice(1).map(async guest => {
    guest.send({ type: 'join', id: `join-${serial}`, code: session.session.code, token: guest.token });
    await guest.receive('session');
  }));
  for (const player of players) player.send({ type: 'ready', id: `ready-${serial}`, ...player.scope(0) });
  for (let round = 1; round <= 4; round += 1) {
    const { snapshot } = await host.receive('snapshot', message => message.snapshot.stage === 'playing' && message.snapshot.round === round);
    host.send({ type: 'act', id: `win-${serial}-${round}`, ...host.scope(round), round, step: snapshot.step, action: { kind: 'win' } });
    const settled = await Promise.all(players.map(player => player.receive('snapshot', message => message.snapshot.stage === 'result' && message.snapshot.round === round)));
    assert.deepEqual(settled[0].snapshot.resultScores, [3 * round, -round, -round, -round]);
    if (round === 4) {
      assert.equal(settled[0].snapshot.match?.completed, 4);
      assert.equal(settled[0].snapshot.match?.participants.reduce((sum, player) => sum + player.points, 0), 0);
    } else {
      for (const player of players) player.send({ type: 'again', id: `next-${serial}-${round}`, ...player.scope(round) });
    }
  }
  completed += 1;
}

const start = performance.now();
let serial = 0;
const db = new DatabaseSync(database, { readOnly: true });
try {
  do {
    await Promise.all(clients.map(players => runMatch(players, serial)));
    assert.equal(db.prepare('SELECT count(*) AS n FROM rooms').get()?.n, 0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM active_tables').get()?.n, 0);
    if (serial % 5 === 0) {
      global.gc?.();
      const { rss, heapUsed } = process.memoryUsage();
      samples.push({ seconds: Math.round((performance.now() - start) / 1000), rss, heapUsed });
    }
    serial += 1;
    await delay(1000);
  } while (performance.now() - start < seconds * 1000);
  assert.equal(db.prepare('SELECT count(*) AS n FROM round_results').get()?.n, completed * 4);
  assert.equal(db.prepare('SELECT count(*) AS n FROM participations').get()?.n, completed * 16);
  assert.equal(db.prepare('SELECT sum(points) AS points FROM participations').get()?.points, 0);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  const report = { runSeconds: (performance.now() - start) / 1000, sockets: laneCount * 4, parallelRooms: laneCount,
    completed, settledRounds: completed * 4, activeRoomRowsAfterEveryBatch: 0, activeBindingsAfterEveryBatch: 0, samples };
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
} finally {
  db.close();
  for (const lane of clients) for (const peer of lane) peer.socket.terminate();
  await app.close();
  await rm(temporary, { recursive: true, force: true });
}
