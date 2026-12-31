import assert from 'node:assert/strict';
import test from 'node:test';
import { Connection } from '../client/connection.ts';
import type { Platform, SocketStopReason } from '../client/platform.ts';
import { protocolVersion, type Command, type Profile, type ServerMessage } from '../shared/protocol.ts';

const profile: Profile = { gameId: 'SJ-000001', nickname: 0, avatar: 0, version: 1 };
const credentialKey = 'mahjong.account.v2';
const resume = 'saved-session';
const hello = { type: 'hello', token: 'new-transport', version: protocolVersion } as const;

function fixture() {
  const storage = new Map([[credentialKey, resume]]);
  const links: ReturnType<typeof link>[] = [];
  const received: ServerMessage[] = [];
  const stopped: SocketStopReason[] = [];
  let logins = 0;

  function link(events: Parameters<Platform['socket']>[0]) {
    const commands: Command[] = [];
    return {
      commands,
      transport: {
        send: (value: string) => { commands.push(JSON.parse(value) as Command); },
        close: () => events.close(),
      },
      disconnect: events.close,
      message: (message: ServerMessage) => events.message(JSON.stringify(message)),
      latest<T extends Command['type']>(type: T) {
        const command = [...commands].reverse().find(candidate => candidate.type === type);
        assert.ok(command?.type === type, `expected ${type}, sent ${commands.map(item => item.type).join(', ')}`);
        return command as Extract<Command, { type: T }>;
      },
      authorize(next = profile, takeover = false) {
        this.message(hello);
        this.message({ type: 'auth', id: this.latest('auth').id, profile: next, credential: resume,
          expiresAt: Date.now() + 86_400_000, serverTime: Date.now(), takeover });
      },
    };
  }

  const platform = {
    socket: events => {
      const peer = link(events);
      links.push(peer);
      return peer.transport;
    },
    login: async () => {
      logins += 1;
      return { kind: 'wechat', value: 'wx-code' };
    },
    get: key => storage.get(key),
    put: (key, value) => { storage.set(key, value); },
    remove: key => { storage.delete(key); },
  } satisfies Pick<Platform, 'socket' | 'login' | 'get' | 'put' | 'remove'>;
  const connection = new Connection(platform, message => received.push(message), () => {}, reason => stopped.push(reason));
  return { connection, storage, links, received, stopped, logins: () => logins };
}

test('profile edit can be retried after a transport disconnect and ignores the old reply', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { connection, links } = fixture();
  connection.start();
  links[0].authorize();
  connection.changeProfile(2, 3, 1);
  const original = links[0].latest('profile');

  links[0].disconnect();
  assert.equal(connection.editingProfile, false);
  t.mock.timers.tick(450);
  links[1].authorize();
  connection.changeProfile(2, 3, 1);
  const retry = links[1].latest('profile');
  assert.notEqual(retry.id, original.id);
  links[0].message({ type: 'profile', id: original.id, profile: { ...profile, version: 5 } });
  assert.equal(connection.profile?.version, 1);
  const saved = { ...profile, nickname: 2, avatar: 3, version: 2 };
  links[1].message({ type: 'profile', id: retry.id, profile: saved });
  links[1].message({ type: 'profile', id: retry.id, profile: { ...saved, version: 6 } });
  assert.deepEqual(connection.profile, saved);
});

test('backgrounding releases a pending profile and recovers the profile after a lost success response', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { connection, links } = fixture();
  connection.start();
  links[0].authorize();
  connection.changeProfile(2, 3, 1);
  connection.stop();
  assert.equal(connection.editingProfile, false);
  connection.start();
  const saved = { ...profile, nickname: 2, avatar: 3, version: 2 };
  links[1].authorize(saved);
  assert.deepEqual(connection.profile, saved);
});

test('profile times out on a silent transport and can be sent after reconnection', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { connection, links, received } = fixture();
  connection.start();
  links[0].authorize();
  connection.changeProfile(2, 3, 1);
  const { id } = links[0].latest('profile');
  t.mock.timers.tick(6500);
  assert.equal(connection.editingProfile, false);
  assert.ok(received.some(message => message.type === 'error' && message.code === 'timeout' && message.id === id));
  assert.equal(links.length, 2);
  links[1].authorize();
  connection.changeProfile(2, 3, 1);
  assert.notEqual(links[1].latest('profile').id, id);
});

test('a logout lost before delivery is retried once the original account reconnects', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { connection, links, storage, logins } = fixture();
  connection.start();
  links[0].authorize();
  connection.logout();
  const { id } = links[0].latest('logout');
  links[0].disconnect();
  t.mock.timers.tick(450);
  links[1].authorize();
  assert.equal(links[1].latest('logout').id, id);
  links[1].message({ type: 'ack', id });
  assert.equal(connection.profile, undefined);
  assert.equal(connection.token, undefined);
  assert.equal(storage.get(credentialKey), undefined);
  assert.equal(logins(), 0);
});

test('a lost logout acknowledgement does not sign in again after revocation', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { connection, links, storage, logins } = fixture();
  connection.start();
  links[0].authorize();
  connection.logout();
  connection.stop();
  connection.start();
  links[1].message(hello);
  const { id } = links[1].latest('auth');
  links[1].message({ type: 'error', id, code: 'expired', message: '登录已失效' });
  t.mock.timers.tick(1000);
  await Promise.resolve();
  assert.equal(connection.profile, undefined);
  assert.equal(storage.get(credentialKey), undefined);
  assert.equal(connection.loginError, '已退出登录');
  assert.equal(logins(), 0);
});

test('timed-out queries release their controls and ignore late replies', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { connection, links, received } = fixture();
  connection.start();
  links[0].authorize();
  assert.equal(connection.query({ type: 'history', id: 'history-1' }), true);
  t.mock.timers.tick(6500);
  assert.ok(received.some(message => message.type === 'error' && message.id === 'history-1' && message.code === 'timeout'));
  const stats = { count: 0, wins: 0, selfDraws: 0, points: 0 };
  links[0].message({ type: 'history', id: 'history-1', records: [], stats: { friends: stats, practice: stats } });
  assert.equal(received.some(message => message.type === 'history'), false);
  assert.equal(connection.query({ type: 'history', id: 'history-2' }), true);
  assert.equal(links[0].latest('history').id, 'history-2');
});
