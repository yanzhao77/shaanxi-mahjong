import { randomInt, randomUUID } from 'node:crypto';
import { WebSocket, type WebSocketServer } from 'ws';
import { type Command, type Seat, type ServerMessage, type Session } from '../shared/protocol.ts';
import { parseCommand } from './commands.ts';
import { advanceTimers, changeRoom, defaultTiming, fillSeat, makeRoom, nextDeadline, promoteSpectators, seatFor, snapshotFor, vacantSeat, type Room, type Timing } from './rooms.ts';
import { newRound } from './rules.ts';
import { RoomStore } from './store.ts';

const retention = 24 * 60 * 60_000;
const maxRooms = 1000;
const maxSpectators = 32;
type SocketState = { socket: WebSocket; session?: Session; alive: boolean; burst: number; windowAt: number };
type ErrorMessage = Extract<ServerMessage, { type: 'error' }>;

function send(peer: SocketState, message: ServerMessage) {
  if (peer.socket.readyState === WebSocket.OPEN) peer.socket.send(JSON.stringify(message));
}

function error(peer: SocketState, code: ErrorMessage['code'], message: string, id?: string) {
  send(peer, { type: 'error', code, message, id });
}

export function attachGameService(
  server: WebSocketServer, store: RoomStore, timing: Timing = defaultTiming, deal = newRound,
) {
  const rooms = new Map(store.load(Date.now() - retention).map(room => [room.code, room]));
  const connections = new Map<string, Map<string, SocketState>>();

  function roomPeers(code: string) {
    let peers = connections.get(code);
    if (!peers) {
      peers = new Map();
      connections.set(code, peers);
    }
    return peers;
  }

  function broadcast(room: Room) {
    const peers = connections.get(room.code);
    if (!peers) return;
    const online = new Set<Seat>();
    for (const token of peers.keys()) {
      const seat = seatFor(room, token);
      if (seat !== null && seat !== undefined) online.add(seat);
    }
    const now = Date.now();
    for (const [token, peer] of peers) {
      const seat = seatFor(room, token);
      if (seat === undefined) continue;
      if (peer.session?.seat !== seat) handoff(peer, room.code, seat, token);
      send(peer, { type: 'snapshot', snapshot: snapshotFor(room, seat, online, now, timing, seat === null ? token : undefined) });
    }
  }

  function persist(room: Room) {
    room.updatedAt = Date.now();
    store.save(room);
    rooms.set(room.code, room);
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
    if (room) broadcast(room);
  }

  function handoff(peer: SocketState, code: string, seat: Seat | null, token: string) {
    const session = { code, seat, token };
    peer.session = session;
    send(peer, { type: 'session', session });
  }

  function attach(peer: SocketState, room: Room, token: string) {
    if (peer.session?.code !== room.code || peer.session.token !== token) detach(peer);
    const peers = roomPeers(room.code);
    const previous = peers.get(token);
    if (previous && previous !== peer) {
      delete previous.session;
      previous.socket.close(4001, 'replaced');
    }
    peers.set(token, peer);
    handoff(peer, room.code, seatFor(room, token)!, token);
    broadcast(room);
  }

  function enter(peer: SocketState, command: Extract<Command, { token: string }>) {
    if (command.type === 'create') {
      const existing = [...rooms.values()].find(room => room.members[0]?.token === command.token);
      if (existing) return attach(peer, existing, command.token);
      if (rooms.size >= maxRooms) return error(peer, 'busy', '房间已满，请稍后再试');
      let code: string;
      do { code = String(randomInt(100000, 1000000)); } while (rooms.has(code));
      const room = makeRoom(code, command.mode, command.token, Date.now(), deal);
      persist(room);
      return attach(peer, room, command.token);
    }

    const room = rooms.get(command.code);
    if (!room) return error(peer, 'missing', '房间不存在或已失效');
    const existing = seatFor(room, command.token);
    if (existing !== undefined && (existing !== null || !(room.openSeats?.length))) return attach(peer, room, command.token);
    if (existing === undefined && command.type === 'resume') return error(peer, 'missing', '此牌桌的座位已失效');
    if (room.mode !== 'friends') return error(peer, 'full', '该牌桌仅供人机练习');
    const updated = structuredClone(room);
    if (existing === undefined && command.type === 'watch') {
      if ((updated.spectators?.length ?? 0) >= maxSpectators) return error(peer, 'full', '观战队列已满');
      updated.spectators = [...(updated.spectators ?? []), command.token];
    }
    const online = new Set(connections.get(room.code)?.keys());
    online.add(command.token);
    promoteSpectators(updated, online);
    if (existing === undefined && command.type === 'join') {
      const seat = vacantSeat(updated);
      if (seat === undefined) return error(peer, 'full', '牌桌已满或已开局，可进入观战');
      fillSeat(updated, seat, command.token);
    }
    updated.revision += 1;
    persist(updated);
    attach(peer, updated, command.token);
  }

  function handle(peer: SocketState, command: Command) {
    if ('token' in command) return enter(peer, command);
    const session = peer.session;
    if (!session || connections.get(session.code)?.get(session.token) !== peer) {
      return error(peer, 'missing', '请重新进入牌桌', command.id);
    }
    const room = rooms.get(session.code);
    if (!room) return error(peer, 'missing', '房间已失效', command.id);
    const seat = seatFor(room, session.token);
    if (seat === undefined) return error(peer, 'missing', '此牌桌的座位已失效', command.id);
    const updated = structuredClone(room);
    const status = changeRoom(updated, seat, command, Date.now(), deal, session.token);
    if (status === 'invalid' || status === 'stale') {
      error(peer, status, status === 'stale' ? '牌桌已更新，请重新操作' : '当前无法执行此操作', command.id);
      return broadcast(room);
    }
    if (status === 'duplicate') {
      send(peer, { type: 'ack', id: command.id });
      return broadcast(room);
    }

    updated.revision += 1;
    if (command.type === 'leave') promoteSpectators(updated, new Set(connections.get(room.code)?.keys()));
    const deleteRoom = command.type === 'leave' && !updated.members.some(member => member && !member.bot) && !updated.spectators?.length;
    if (deleteRoom) {
      store.delete(updated.code);
      rooms.delete(updated.code);
    } else {
      persist(updated);
    }
    send(peer, { type: 'ack', id: command.id });
    if (command.type === 'leave') detach(peer);
    else broadcast(updated);
  }

  const allPeers = new Set<SocketState>();
  server.on('connection', socket => {
    const peer: SocketState = { socket, alive: true, burst: 0, windowAt: Date.now() };
    allPeers.add(peer);
    send(peer, { type: 'hello', token: randomUUID() });
    socket.on('pong', () => { peer.alive = true; });
    socket.on('error', () => socket.terminate());
    socket.on('close', () => {
      allPeers.delete(peer);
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
        console.error(JSON.stringify({ event: 'game.command_failed', type: command.type, message: String(cause) }));
        error(peer, 'busy', '服务繁忙，请稍后重试', 'id' in command ? command.id : undefined);
      }
    });
  });

  const timer = setInterval(() => {
    const now = Date.now();
    for (const room of rooms.values()) {
      try {
        if (room.updatedAt < now - retention && !connections.has(room.code)) {
          store.delete(room.code);
          rooms.delete(room.code);
          continue;
        }
        if (nextDeadline(room, timing) > now) continue;
        const updated = structuredClone(room);
        if (!advanceTimers(updated, now, timing)) continue;
        updated.revision += 1;
        persist(updated);
        broadcast(updated);
      } catch (cause) {
        console.error(JSON.stringify({ event: 'game.timer_failed', room: room.code, message: String(cause) }));
      }
    }
  }, 40);

  const heartbeat = setInterval(() => {
    for (const peer of allPeers) {
      if (!peer.alive) peer.socket.terminate();
      else if (peer.socket.readyState === WebSocket.OPEN) {
        peer.alive = false;
        peer.socket.ping();
      }
    }
  }, 20_000);
  return () => {
    clearInterval(timer);
    clearInterval(heartbeat);
    for (const peer of allPeers) peer.socket.terminate();
  };
}
