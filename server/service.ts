import { randomInt, randomUUID } from 'node:crypto';
import { WebSocket, type WebSocketServer } from 'ws';
import { protocolVersion, type ActiveTable, type Command, type Seat, type ServerMessage, type Session } from '../shared/protocol.ts';
import { parseCommand } from './commands.ts';
import { advanceTimers, changeRoom, defaultTiming, endRoom, fillSeat, hasPlayers, maintainWaiting, makeRoom, nextDeadline, promoteSpectators, seatFor, snapshotFor, vacantSeat, type Room, type Timing } from './rooms.ts';
import { newRound } from './rules.ts';
import { RoomStore } from './store.ts';
import { authenticate, digest, IdentityError, type Authentication, type IdentityOptions } from './identity.ts';
import { eventsBetween } from './events.ts';

const retention = 24 * 60 * 60_000;
const maxRooms = 1000;
const maxSpectators = 32;
const trace = (id: string | undefined) => id === undefined ? undefined : digest(id).slice(0, 12);
type SocketState = {
  socket: WebSocket; session?: Session; token: string; alive: boolean; burst: number; windowAt: number;
  connectedAt: number;
  account?: Authentication; pending?: Authentication; authenticating?: boolean; authRetryAt?: number;
};
type ErrorMessage = Extract<ServerMessage, { type: 'error' }>;
type Receipt = { player: string; operation: string; id: string; fingerprint: string };

function send(peer: SocketState, message: ServerMessage) {
  if (peer.socket.bufferedAmount > 256 * 1024) return peer.socket.terminate();
  if (peer.socket.readyState === WebSocket.OPEN) peer.socket.send(JSON.stringify(message));
}

function error(peer: SocketState, code: ErrorMessage['code'], message: string, id?: string) {
  send(peer, { type: 'error', code, message, id });
}

export function attachGameService(
  server: WebSocketServer, store: RoomStore, timing: Timing = defaultTiming, deal = newRound,
  identity: IdentityOptions = { legacy: true },
) {
  const rooms = new Map(store.load(Date.now() - retention).map(room => [room.code, room]));
  const connections = new Map<string, Map<string, SocketState>>();
  const signedIn = new Map<string, SocketState>();
  const recentChat = new Map<string, { at: number; id: string; phrase: number }>();
  const entryLimits = new Map<string, { until: number; count: number }>();
  let stopping = false;
  const startedAt = Date.now();
  for (const room of rooms.values()) {
    const waiting = maintainWaiting(room, new Set(), startedAt, timing.reservation);
    if (!hasPlayers(room)) endRoom(room, 'abandoned', startedAt);
    if (waiting || room.ended) {
      room.revision += 1;
      store.save(room);
    }
    if (room.ended) rooms.delete(room.code);
  }

  function roomPeers(code: string) {
    let peers = connections.get(code);
    if (!peers) {
      peers = new Map();
      connections.set(code, peers);
    }
    return peers;
  }

  function onlineTokens(code: string) {
    const tokens = new Set<string>();
    for (const [token, peer] of connections.get(code) ?? []) {
      if (peer.socket.readyState === WebSocket.OPEN) tokens.add(token);
    }
    return tokens;
  }

  function broadcast(room: Room, previous?: Room, newDeal = false) {
    const peers = connections.get(room.code);
    if (!peers) return;
    const online = new Set<Seat>();
    const tokens = onlineTokens(room.code);
    for (const token of tokens) {
      const seat = seatFor(room, token);
      if (seat !== null && seat !== undefined) online.add(seat);
    }
    const now = Date.now();
    const events = previous || newDeal ? eventsBetween(previous, room, now) : [];
    const match = room.ended === 'complete' ? store.match(room.instanceId)?.match : undefined;
    for (const [token, peer] of peers) {
      const seat = seatFor(room, token);
      if (seat === undefined) continue;
      if (peer.session?.seat !== seat) handoff(peer, room, seat, token);
      const view = snapshotFor(room, seat, online, now, timing, seat === null ? token : undefined, peer.account ? tokens : undefined);
      send(peer, { type: 'snapshot', snapshot: { ...view, match } });
      for (const event of events) {
        const publicEvent = event.kind === 'draw' && event.seat !== seat ? { ...event, tile: undefined } : event;
        send(peer, { type: 'event', event: publicEvent });
      }
      if (room.ended && room.ended !== 'complete') {
        send(peer, { type: 'tableClosed', reason: room.ended });
        delete peer.session;
        peers.delete(token);
      }
    }
    if (peers.size === 0) connections.delete(room.code);
  }

  function hydrateProfiles(room: Room) {
    for (const member of room.members) {
      if (member?.playerId && !member.profile) member.profile = store.profile(member.playerId);
    }
  }

  function persist(room: Room, receipt?: Receipt, previous?: Room) {
    const now = Date.now();
    const writes = previous ? [previous, room] : [room];
    for (const item of writes) {
      item.updatedAt = now;
      hydrateProfiles(item);
    }
    store.transaction(() => {
      for (const item of writes) store.writeRoom(item);
      if (receipt) store.writeReceipt(receipt.player, receipt.operation, receipt.id, receipt.fingerprint, now);
    });
    for (const item of writes) {
      if (item.ended && (item.ended !== 'complete' || !connections.has(item.code))) rooms.delete(item.code);
      else rooms.set(item.code, item);
    }
  }

  function refreshRoom(room: Room, now: number, online = onlineTokens(room.code)) {
    if (room.ended) return room;
    const updated = structuredClone(room);
    const timerChanged = nextDeadline(room, timing) <= now && advanceTimers(updated, now, timing);
    const waitingChanged = maintainWaiting(updated, online, now, timing.reservation);
    if (!timerChanged && !waitingChanged) return room;
    if (waitingChanged) promoteSpectators(updated, online);
    if (!updated.ended && !hasPlayers(updated)) endRoom(updated, 'abandoned', now);
    updated.revision += 1;
    persist(updated);
    return updated;
  }

  function detach(peer: SocketState) {
    const session = peer.session;
    delete peer.session;
    if (!session) return;
    const peers = connections.get(session.code);
    if (peers?.get(session.token) !== peer) return;
    peers.delete(session.token);
    if (peers.size === 0) connections.delete(session.code);
    const room = rooms.get(session.code);
    if (!room || stopping) return;
    if (room.ended && !connections.has(room.code)) {
      rooms.delete(room.code);
      return;
    }
    try {
      broadcast(refreshRoom(room, Date.now()));
    } catch {
      console.error(JSON.stringify({ event: 'game.disconnect_write_failed', room: room.code }));
      broadcast(room);
    }
  }

  function handoff(peer: SocketState, room: Room, seat: Seat | null, token: string) {
    const session: Session = { code: room.code, seat, token };
    if (peer.account) {
      session.instanceId = room.instanceId;
      session.entryId = seat === null ? token : room.members[seat]?.entryId;
    }
    peer.session = session;
    send(peer, { type: 'session', session });
  }

  function attach(peer: SocketState, room: Room, token: string, now = Date.now(), newDeal = false) {
    if (peer.session?.code !== room.code || peer.session.token !== token) detach(peer);
    const online = onlineTokens(room.code);
    online.add(token);
    room = refreshRoom(room, now, online);
    if (room.ended || seatFor(room, token) === undefined) return error(peer, 'missing', '此牌桌的座位已失效');
    if (seatFor(room, token) === null && !room.watchOnly?.includes(token)) {
      const updated = structuredClone(room);
      promoteSpectators(updated, online);
      if (updated.spectators?.length !== room.spectators?.length) {
        updated.revision += 1;
        persist(updated);
        room = updated;
      }
    }
    const peers = roomPeers(room.code);
    const previous = peers.get(token);
    if (previous && previous !== peer) {
      delete previous.session;
      previous.socket.close(4001, 'replaced');
    }
    peers.set(token, peer);
    handoff(peer, room, seatFor(room, token)!, token);
    broadcast(room, undefined, newDeal);
  }

  function currentTable(playerId: string) {
    const binding = store.activeTable(playerId);
    const saved = binding && rooms.get(binding.code);
    if (!binding || !saved || saved.ended || binding.instanceId !== saved.instanceId) return;
    const room = refreshRoom(saved, Date.now());
    if (room !== saved) broadcast(room);
    const seat = seatFor(room, binding.token);
    if (!room.ended && seat !== undefined) return { room, seat, token: binding.token };
  }

  function claimLegacy(account: Authentication, old: { code: string; token: string }) {
    const saved = rooms.get(old.code);
    if (!saved) return;
    const room = refreshRoom(saved, Date.now());
    const seat = seatFor(room, old.token);
    if (room.ended || seat === undefined) return;
    const updated = structuredClone(room);
    const token = randomUUID();
    if (seat === null) {
      if (updated.spectatorPlayers?.[old.token]) return;
      updated.spectators = updated.spectators?.map(value => value === old.token ? token : value);
      updated.watchOnly = updated.watchOnly?.map(value => value === old.token ? token : value);
      (updated.spectatorPlayers ??= {})[token] = account.id;
    } else {
      const member = updated.members[seat]!;
      if (member.playerId) return;
      Object.assign(member, { playerId: account.id, token, profile: account.profile });
    }
    updated.revision += 1;
    persist(updated);
    const previous = connections.get(room.code)?.get(old.token);
    if (previous) {
      previous.socket.close(4001, 'replaced');
      detach(previous);
    }
    return { room: updated, seat, token };
  }

  function activate(peer: SocketState, requestId: string, account: Authentication, takeOver: boolean,
    legacy?: { code: string; token: string }) {
    const previous = signedIn.get(account.id);
    const conflict = Boolean(previous && previous !== peer && previous.socket.readyState === WebSocket.OPEN);
    let table = currentTable(account.id);
    if (!conflict || takeOver) {
      if (!table && legacy) table = claimLegacy(account, legacy);
      if (previous && previous !== peer) {
        if (previous.account && previous.account.credential !== account.credential) {
          store.revokeSession(digest(previous.account.credential), Date.now());
        }
        delete previous.account;
        if (table && previous.session?.code === table.room.code) {
          roomPeers(table.room.code).delete(table.token);
          delete previous.session;
        } else detach(previous);
        send(previous, { type: 'replaced' });
        previous.socket.close(4001, 'replaced');
      }
      if (peer.session && (!table || peer.session.token !== table.token)) detach(peer);
      peer.account = account;
      delete peer.pending;
      signedIn.set(account.id, peer);
    } else {
      peer.pending = account;
    }
    const active: ActiveTable | undefined = table && {
      code: table.room.code, instanceId: table.room.instanceId, seat: table.seat,
      mode: table.room.mode, round: table.room.roundNumber,
    };
    send(peer, {
      type: 'auth', id: requestId, profile: store.profile(account.id) ?? account.profile, credential: account.credential,
      expiresAt: account.expiresAt, serverTime: Date.now(), active, takeover: conflict && !takeOver,
    });
    if (table && (!conflict || takeOver)) attach(peer, table.room, table.token);
  }

  async function signIn(peer: SocketState, command: Extract<Command, { type: 'auth' }>) {
    if (command.version !== protocolVersion) return error(peer, 'version', '请更新小游戏后重试', command.id);
    if (peer.account || peer.pending || peer.authenticating || (peer.authRetryAt ?? 0) > Date.now()) {
      return error(peer, 'limited', '请稍候再试', command.id);
    }
    peer.authenticating = true;
    const started = Date.now();
    try {
      const account = await authenticate(store, command.credential, identity);
      if (peer.socket.readyState !== WebSocket.OPEN) return;
      activate(peer, command.id, account, false, command.legacy);
      console.log(JSON.stringify({ event: 'game.auth', request: trace(command.id), protocol: protocolVersion, elapsedMs: Date.now() - started }));
    } catch (cause) {
      console.error(JSON.stringify({ event: 'game.auth_failed', code: cause instanceof IdentityError ? cause.code : 'busy' }));
      if (cause instanceof IdentityError) error(peer, cause.code, cause.message, command.id);
      else error(peer, 'busy', '登录服务暂不可用，请重试', command.id);
    } finally {
      peer.authenticating = false;
      peer.authRetryAt = Date.now() + 100;
    }
  }

  function editProfile(peer: SocketState, command: Extract<Command, { type: 'profile' }>) {
    const account = peer.account!;
    const table = currentTable(account.id);
    const updated = table && table.seat !== null ? structuredClone(table.room) : undefined;
    const profile = store.transaction(() => {
      const next = store.updateProfile(account.id, command.nickname, command.avatar, command.version, Date.now());
      if (next && updated && table?.seat != null) {
        updated.members[table.seat]!.profile = next;
        updated.revision += 1;
        store.writeRoom(updated);
      }
      return next;
    });
    if (!profile) return send(peer, { type: 'error', code: 'stale', message: '资料已更新，请核对后重试',
      id: command.id, profile: store.profile(account.id) });
    account.profile = profile;
    if (updated) {
      rooms.set(updated.code, updated);
      broadcast(updated);
    }
    send(peer, { type: 'profile', id: command.id, profile });
  }

  function prepareEntry(room: Room, token: string, watch: boolean, account?: Authentication) {
    if (room.mode !== 'friends') return { error: '该牌桌仅供人机练习' };
    const updated = structuredClone(room);
    const online = onlineTokens(room.code);
    online.add(token);
    if (watch) {
      if ((updated.spectators?.length ?? 0) >= maxSpectators) return { error: '观战席已满' };
      updated.spectators = [...(updated.spectators ?? []), token];
      if (account) {
        (updated.spectatorPlayers ??= {})[token] = account.id;
        updated.watchOnly = [...(updated.watchOnly ?? []), token];
      }
    }
    promoteSpectators(updated, online);
    if (!watch) {
      const seat = vacantSeat(updated);
      if (seat === undefined) return { error: '牌桌已满或已开局，可进入观战' };
      fillSeat(updated, seat, token);
      if (account) Object.assign(updated.members[seat]!, { playerId: account.id, profile: account.profile });
    }
    updated.revision += 1;
    return { updated };
  }

  function enter(peer: SocketState, command: Extract<Command, { token: string }>, receipt?: Receipt) {
    const account = peer.account;
    if (account) {
      const table = currentTable(account.id);
      if (table) {
        if (command.type === 'create' || command.code === table.room.code) {
          if (receipt) persist(structuredClone(table.room), receipt);
          return attach(peer, rooms.get(table.room.code)!, table.token);
        }
        return error(peer, 'busy', '当前已有牌桌，请先确认切换', 'id' in command ? command.id : undefined);
      }
      command = { ...command, token: randomUUID() };
    }
    if (command.type === 'create') {
      const existing = [...rooms.values()].find(room => !room.ended && room.members[0]?.token === command.token);
      if (existing) return existing.members[0]?.playerId === account?.id
        ? attach(peer, existing, command.token) : error(peer, 'forbidden', '无法加入这个座位');
      let activeCount = 0;
      for (const room of rooms.values()) if (!room.ended) activeCount += 1;
      if (activeCount >= maxRooms) return error(peer, 'busy', '房间已满，请稍后再试', 'id' in command ? command.id : undefined);
      let code: string;
      do { code = String(randomInt(100000, 1000000)); } while (rooms.has(code));
      const rules = command.mode === 'practice' ? { rounds: 0, hints: true } as const :
        command.rules ?? { rounds: account ? 4 : 0, hints: false } as const;
      const room = makeRoom(code, command.mode, command.token, Date.now(), deal, rules);
      if (account) Object.assign(room.members[0]!, { playerId: account.id, profile: account.profile });
      persist(room, receipt);
      return attach(peer, room, command.token, Date.now(), room.mode === 'practice');
    }

    const saved = rooms.get(command.code);
    if (!saved || saved.ended) return error(peer, 'missing', '房间不存在或已失效', 'id' in command ? command.id : undefined);
    const now = Date.now();
    const room = refreshRoom(saved, now);
    if (room !== saved) broadcast(room);
    if (room.ended) return error(peer, 'missing', '房间不存在或已失效', 'id' in command ? command.id : undefined);
    const existing = seatFor(room, command.token);
    if (existing !== undefined) {
      const owner = existing === null ? room.spectatorPlayers?.[command.token] : room.members[existing]?.playerId;
      if (owner !== account?.id) return error(peer, 'forbidden', '无法加入这个座位');
    }
    if (existing === undefined && command.type === 'resume') return error(peer, 'missing', '此牌桌的座位已失效');
    if (existing !== undefined) {
      if (existing !== null || !room.openSeats?.length) return attach(peer, room, command.token, now);
      const updated = structuredClone(room);
      const online = onlineTokens(room.code);
      online.add(command.token);
      promoteSpectators(updated, online);
      updated.revision += 1;
      persist(updated, receipt);
      return attach(peer, updated, command.token, now);
    }
    const next = prepareEntry(room, command.token, command.type === 'watch', account);
    if (!next.updated) return error(peer, 'full', next.error, 'id' in command ? command.id : undefined);
    persist(next.updated, receipt);
    attach(peer, next.updated, command.token, now);
  }

  function switchTable(peer: SocketState, command: Extract<Command, { type: 'switch' }>, receipt?: Receipt) {
    const account = peer.account!;
    const active = currentTable(account.id);
    if (!active || active.room.instanceId !== command.instanceId || active.room.roundNumber !== command.round ||
      active.token !== peer.session?.token || peer.session?.entryId !== command.entryId) {
      return error(peer, 'stale', '原牌桌已更新，请重新确认', command.id);
    }
    if (active.room.code === command.code) return attach(peer, active.room, active.token);
    const saved = rooms.get(command.code);
    if (!saved || saved.ended) return error(peer, 'missing', '邀请的房间已失效', command.id);
    const now = Date.now();
    const room = refreshRoom(saved, now);
    if (room !== saved) broadcast(room, saved);
    if (room.ended) return error(peer, 'missing', '邀请的房间已失效', command.id);
    const token = randomUUID();
    const next = prepareEntry(room, token, command.watch, account);
    if (!next.updated) return error(peer, 'full', next.error, command.id);
    const previous = structuredClone(active.room);
    const online = onlineTokens(previous.code);
    online.delete(active.token);
    const status = changeRoom(previous, active.seat, { ...command, type: 'leave', watching: active.seat === null }, now, online, deal, active.token);
    if (status !== 'changed') return error(peer, 'stale', '原牌桌已更新，请重新确认', command.id);
    promoteSpectators(previous, online);
    maintainWaiting(previous, online, now, timing.reservation);
    if (!hasPlayers(previous)) endRoom(previous, 'abandoned', now);
    previous.revision += 1;
    persist(next.updated, receipt, previous);
    attach(peer, next.updated, token, now);
    broadcast(previous);
  }

  function handle(peer: SocketState, command: Command) {
    if (command.type === 'auth') {
      void signIn(peer, command);
      return;
    }
    if (command.type === 'takeover' && peer.pending && peer.pending.expiresAt > Date.now()) {
      return activate(peer, command.id, peer.pending, true);
    }
    if (peer.account && (peer.account.expiresAt <= Date.now() || signedIn.get(peer.account.id) !== peer)) {
      return error(peer, 'expired', '登录已失效，请重新登录', 'id' in command ? command.id : undefined);
    }
    if (!peer.account && (!identity.legacy || peer.pending || command.type === 'profile' || command.type === 'logout' || command.type === 'takeover')) {
      return error(peer, peer.pending ? 'replaced' : 'unauthenticated', '请先登录并确认当前设备', 'id' in command ? command.id : undefined);
    }
    if (command.type === 'takeover') return error(peer, 'stale', '接管请求已失效', command.id);
    if (command.type === 'profile') return editProfile(peer, command);
    if (command.type === 'feedback') {
      if (!peer.account) return error(peer, 'unauthenticated', '请先登录', command.id);
      const result = store.feedback(peer.account.id, command.id, command.category, command.text, command.recordId, Date.now());
      if (result.error) {
        const message = result.error === 'limited' ? '提交较频繁，请稍后重试' : '反馈内容或关联对局无效';
        return error(peer, result.error, message, command.id);
      }
      return send(peer, { type: 'feedback', id: command.id, receipt: result.receipt });
    }
    if (command.type === 'logout') {
      const account = peer.account!;
      store.revokeSession(digest(account.credential), Date.now());
      signedIn.delete(account.id);
      delete peer.account;
      detach(peer);
      return send(peer, { type: 'ack', id: command.id });
    }
    if (command.type === 'history' || command.type === 'record' || command.type === 'match') {
      if (!peer.account) return error(peer, 'unauthenticated', '请先登录', command.id);
      const id = command.id, player = peer.account.id;
      if (command.type === 'history') {
        const page = store.history(player, command.mode, command.cursor);
        return page ? send(peer, { type: 'history', id, ...page }) : error(peer, 'invalid', '翻页标记已失效', id);
      }
      if (command.type === 'record') {
        const record = store.record(command.recordId, player);
        return record ? send(peer, { type: 'record', id, ...record }) : error(peer, 'forbidden', '无法查看这局记录', id);
      }
      const match = store.match(command.matchId, player);
      return match ? send(peer, { type: 'match', id, ...match }) : error(peer, 'forbidden', '无法查看这场记录', id);
    }
    if (command.type === 'chat') {
      const session = peer.session;
      const room = session && rooms.get(session.code);
      if (!session || !room || room.ended || session.entryId !== command.entryId || room.instanceId !== command.instanceId ||
        connections.get(room.code)?.get(session.token) !== peer || seatFor(room, session.token) === undefined) {
        return error(peer, 'stale', '牌桌已更新，请重新操作', command.id);
      }
      const sender = peer.account?.id ?? session.token;
      const last = recentChat.get(sender);
      const now = Date.now();
      if (last?.id === command.id) {
        if (last.phrase !== command.phrase) return error(peer, 'invalid', '请求编号已被其他操作使用', command.id);
        return send(peer, { type: 'ack', id: command.id });
      }
      if (last && now - last.at < 2500) return error(peer, 'limited', '发送过快，请稍后重试', command.id);
      recentChat.set(sender, { at: now, id: command.id, phrase: command.phrase });
      send(peer, { type: 'ack', id: command.id });
      for (const [token, listener] of connections.get(room.code) ?? []) {
        if (seatFor(room, token) === undefined) continue;
        send(listener, { type: 'chat', id: `${room.instanceId}:${session.seat}:${now}`, instanceId: room.instanceId,
          phrase: command.phrase, seat: session.seat, at: now });
      }
      return;
    }
    const requestId = 'id' in command ? command.id : undefined;
    if (command.type === 'vote' && peer.account) {
      const session = peer.session;
      const room = session && rooms.get(session.code);
      if (!room || room.instanceId !== command.instanceId || room.roundNumber !== command.round || session?.entryId !== command.entryId) {
        return error(peer, 'stale', '牌桌已更新，请重新操作', command.id);
      }
    }
    const receipt = peer.account && requestId ? {
      player: peer.account.id, operation: command.type, id: requestId,
      fingerprint: JSON.stringify('token' in command ? { ...command, token: undefined } : command),
    } : undefined;
    if (receipt) {
      const prior = store.receipt(receipt.player, receipt.operation, receipt.id);
      if (prior !== undefined) {
        if (prior !== receipt.fingerprint) return error(peer, 'invalid', '请求编号已被其他操作使用', receipt.id);
        send(peer, { type: 'ack', id: receipt.id });
        const table = currentTable(receipt.player);
        if (table) attach(peer, table.room, table.token);
        return;
      }
    }
    if (command.type === 'switch') {
      if (!peer.account) return error(peer, 'unauthenticated', '请先登录', command.id);
      return switchTable(peer, command, receipt);
    }
    if ('token' in command) {
      if (peer.account && command.type !== 'resume') {
        const now = Date.now();
        const player = peer.account.id;
        const previous = entryLimits.get(player);
        const attempt = previous && previous.until > now ? previous : { until: now + 10_000, count: 0 };
        entryLimits.set(player, attempt);
        if (++attempt.count > 16) return error(peer, 'limited', '进房操作过于频繁，请稍后再试', requestId);
      }
      return enter(peer, command, receipt);
    }
    const session = peer.session;
    if (!session || connections.get(session.code)?.get(session.token) !== peer) {
      return error(peer, 'missing', '请重新进入牌桌', command.id);
    }
    const saved = rooms.get(session.code);
    if (!saved) return error(peer, 'missing', '房间已失效', command.id);
    const now = Date.now();
    const online = onlineTokens(saved.code);
    const room = refreshRoom(saved, now, online);
    if (room !== saved) broadcast(room, saved);
    const seat = seatFor(room, session.token);
    if (seat === undefined) return error(peer, 'missing', '此牌桌的座位已失效', command.id);
    if (peer.account && (command.instanceId !== room.instanceId || command.entryId !== session.entryId || command.round === undefined)) {
      return error(peer, 'stale', '牌桌或座位已更新', command.id);
    }
    const updated = structuredClone(room);
    const status = changeRoom(updated, seat, command, now, online, deal, session.token);
    if (status === 'invalid' || status === 'stale') {
      error(peer, status, status === 'stale' ? '牌桌已更新，请重新操作' : '当前无法执行此操作', command.id);
      return broadcast(room);
    }
    if (status === 'duplicate') {
      send(peer, { type: 'ack', id: command.id });
      return broadcast(room);
    }

    updated.revision += 1;
    const waitingChanged = maintainWaiting(updated, online, now, timing.reservation);
    if (command.type === 'leave' || command.type === 'queue' || waitingChanged) promoteSpectators(updated, online);
    if (!updated.ended && !hasPlayers(updated)) endRoom(updated, 'abandoned', now);
    persist(updated, receipt);
    send(peer, { type: 'ack', id: command.id });
    if (command.type === 'leave') detach(peer);
    else broadcast(updated, room);
  }

  const allPeers = new Set<SocketState>();
  server.on('connection', socket => {
    const now = Date.now();
    const peer: SocketState = { socket, token: randomUUID(), alive: true, burst: 0, windowAt: now, connectedAt: now };
    allPeers.add(peer);
    send(peer, { type: 'hello', token: peer.token, version: protocolVersion, development: identity.development });
    socket.on('pong', () => { peer.alive = true; });
    socket.on('error', () => socket.terminate());
    socket.on('close', () => {
      allPeers.delete(peer);
      if (peer.account && signedIn.get(peer.account.id) === peer) signedIn.delete(peer.account.id);
      detach(peer);
    });
    socket.on('message', payload => {
      const now = Date.now();
      if (now - peer.windowAt >= 1000) {
        peer.burst = 0;
        peer.windowAt = now;
      }
      if (++peer.burst > 30) return socket.close(1008, 'rate limit');
      const command = parseCommand(payload.toString());
      if (!command) return error(peer, 'invalid', '无法识别此操作');
      try {
        handle(peer, command);
      } catch (cause) {
        console.error(JSON.stringify({ event: 'game.command_failed', type: command.type, request: 'id' in command ? trace(command.id) : undefined }));
        error(peer, 'busy', '服务繁忙，请稍后重试', 'id' in command ? command.id : undefined);
      }
    });
  });

  const timer = setInterval(() => {
    const now = Date.now();
    for (const room of rooms.values()) {
      try {
        if (room.ended === 'complete' && (room.endedAt ?? room.updatedAt) < now - retention) {
          broadcast({ ...room, ended: 'expired' });
          rooms.delete(room.code);
          continue;
        }
        if (room.updatedAt < now - retention && !connections.has(room.code)) {
          const expired = structuredClone(room);
          if (!expired.ended) endRoom(expired, 'expired', now);
          persist(expired);
          continue;
        }
        if (nextDeadline(room, timing) > now) continue;
        const updated = refreshRoom(room, now);
        if (updated !== room) broadcast(updated, room);
      } catch {
        console.error(JSON.stringify({ event: 'game.timer_failed', room: room.code }));
      }
    }
  }, 40);

  const heartbeat = setInterval(() => {
    const now = Date.now();
    try { store.pruneReceipts(now); } catch { console.error('game.receipt_cleanup_failed'); }
    for (const [sender, last] of recentChat) if (now - last.at > 60_000) recentChat.delete(sender);
    for (const [player, attempt] of entryLimits) if (now >= attempt.until) entryLimits.delete(player);
    for (const peer of allPeers) {
      if (peer.account && peer.account.expiresAt <= now) {
        error(peer, 'expired', '登录已失效，请重新登录');
        peer.socket.close(4002, 'expired');
        continue;
      }
      if (!peer.alive || (!peer.account && !peer.session && now - peer.connectedAt >= 120_000)) peer.socket.terminate();
      else if (peer.socket.readyState === WebSocket.OPEN) {
        peer.alive = false;
        peer.socket.ping();
      }
    }
  }, 20_000);
  return () => {
    stopping = true;
    clearInterval(timer);
    clearInterval(heartbeat);
    for (const peer of allPeers) peer.socket.terminate();
  };
}
