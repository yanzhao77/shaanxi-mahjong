import { protocolVersion, type ActiveTable, type Command, type Credential, type Profile, type ServerMessage, type Session } from '../shared/protocol.ts';
import type { Link, Platform, SocketStopReason } from './platform.ts';

const sessionKey = 'mahjong.session.v1';
const pendingKey = 'mahjong.entry.v1';
const credentialKey = 'mahjong.account.v2';
const logoutKey = 'mahjong.logout.v2';
const signedOutKey = 'mahjong.signed-out.v2';
const responseTimeout = 6500;
type Entry = Extract<Command, { type: 'create' | 'join' | 'watch' }>;
type Operation = Extract<Command, { type: 'leave' | 'ready' | 'again' | 'act' | 'queue' | 'trustee' | 'rules' | 'dismiss' | 'vote' | 'remove' | 'switch' | 'chat' }>;
type Query = Extract<Command, { type: 'feedback' | 'history' | 'record' | 'match' }>;
type Timer = ReturnType<typeof setTimeout>;
type Transport = Pick<Platform, 'socket' | 'login' | 'get' | 'put' | 'remove'>;

function restore<T>(platform: Transport, key: string): T | undefined {
  try {
    const item = platform.get(key);
    if (item) return JSON.parse(item) as T;
  } catch {
    platform.remove(key);
  }
}

export class Connection {
  session?: Session;
  entry?: Entry;
  token?: string;
  operation?: Operation;
  resuming = false;
  profile?: Profile;
  active?: ActiveTable;
  loginError?: string;
  takingOver = false;
  serverOffset = 0;
  private blocked = false;
  private legacy?: Session;
  private credential?: string;
  private entryOwner?: string;
  private hello?: Extract<ServerMessage, { type: 'hello' }>;
  private authRequest?: { id: string; kind: Credential['kind'] | 'takeover' };
  private authTimer?: Timer;
  private connectTimer?: Timer;
  private intentTimer?: Timer;
  private accountTimer?: Timer;
  private logoutTimer?: Timer;
  private readonly queries = new Map<string, { type: Query['type']; timer: Timer }>();
  private accountRequest?: string;
  private logoutRequest?: { id: string; gameId: string };
  private sequence = 0;
  private link?: Link;
  private generation = 0;
  private retries = 0;
  private reconnect?: ReturnType<typeof setTimeout>;
  private shown = true;
  private readonly platform: Transport;
  private readonly receive: (message: Exclude<ServerMessage, { type: 'hello' }>) => void;
  private readonly changed: () => void;
  private readonly stopped: (reason: SocketStopReason) => void;

  constructor(
    platform: Transport,
    receive: (message: Exclude<ServerMessage, { type: 'hello' }>) => void,
    changed: () => void,
    stopped: (reason: SocketStopReason) => void,
  ) {
    this.platform = platform;
    this.receive = receive;
    this.changed = changed;
    this.stopped = stopped;
    this.legacy = restore<Session>(platform, sessionKey);
    const pending = restore<Entry & { gameId?: string }>(platform, pendingKey);
    if (pending) {
      const { gameId, ...entry } = pending;
      this.entry = entry;
      this.entryOwner = gameId;
    }
    const logout = restore<{ id?: unknown; gameId?: unknown }>(platform, logoutKey);
    if (typeof logout?.id === 'string' && typeof logout.gameId === 'string') {
      this.logoutRequest = { id: logout.id, gameId: logout.gameId };
    }
    if (platform.get(signedOutKey)) {
      this.blocked = true;
      this.loginError = '已退出登录';
    }
  }

  start() {
    this.shown = true;
    if (this.link || this.blocked) return;
    if (this.reconnect) clearTimeout(this.reconnect);
    this.reconnect = undefined;
    const id = ++this.generation;
    this.connectTimer = setTimeout(() => this.interrupt(id), 7500);
    try {
      const link = this.platform.socket({
        open: () => {},
        message: value => {
          if (id !== this.generation) return;
          try {
            this.onMessage(JSON.parse(value) as ServerMessage);
          } catch {
            return;
          }
        },
        close: reason => this.interrupt(id, reason),
      });
      if (id === this.generation) this.link = link;
      else link.close();
    } catch {
      this.interrupt(id);
    }
  }

  stop() {
    this.shown = false;
    this.resetTransport();
    this.changed();
  }

  private resetTransport() {
    this.generation += 1;
    if (this.reconnect) clearTimeout(this.reconnect);
    this.reconnect = undefined;
    if (this.connectTimer) clearTimeout(this.connectTimer);
    this.connectTimer = undefined;
    const link = this.link;
    this.link = undefined;
    this.token = undefined;
    this.resuming = false;
    this.hello = undefined;
    this.clearAuth();
    this.clearIntentTimer();
    this.clearProfileRequest();
    if (this.logoutTimer) clearTimeout(this.logoutTimer);
    this.logoutTimer = undefined;
    for (const request of this.queries.values()) clearTimeout(request.timer);
    this.queries.clear();
    this.takingOver = false;
    try { link?.close(); } catch { /* The transport may already be closed. */ }
  }

  private interrupt(generation: number, reason?: SocketStopReason) {
    if (generation !== this.generation) return;
    this.resetTransport();
    if (reason) {
      this.blocked = true;
      if (reason === 'replaced') {
        if (this.logoutRequest) return this.finishLogout();
        if (this.platform.get(credentialKey) === this.credential) this.platform.remove(credentialKey);
        this.profile = undefined;
        this.active = undefined;
        this.clearSession();
        this.clearEntry();
      }
      this.stopped(reason);
    } else if (this.shown) {
      this.reconnect = setTimeout(() => this.start(), Math.min(5000, 450 * 2 ** this.retries++));
    }
    this.changed();
  }

  retry() {
    this.loginError = undefined;
    this.blocked = false;
    this.platform.remove(signedOutKey);
    if (this.hello && this.link) void this.login();
    else this.start();
    this.changed();
  }

  takeOver() {
    if (!this.takingOver || this.authRequest) return;
    const id = this.requestId();
    this.watchAuth(id, 'takeover');
    this.send({ type: 'takeover', id });
  }

  changeProfile(nickname: number, avatar: number, version: number) {
    if (!this.token || this.accountRequest || this.logoutRequest) return;
    const id = this.accountRequest = this.requestId();
    this.accountTimer = setTimeout(() => {
      this.clearProfileRequest();
      this.receive({ type: 'error', id, code: 'timeout', message: '保存超时，恢复连接后请核对资料' });
      this.reconnectNow();
    }, responseTimeout);
    this.send({ type: 'profile', id, nickname, avatar, version });
  }

  get editingProfile() { return Boolean(this.accountRequest); }

  clearFinishedTable() {
    this.clearSession();
    this.active = undefined;
  }

  query(command: Query) {
    if (!this.token || this.logoutRequest || this.queries.has(command.id)) return false;
    const timer = setTimeout(() => {
      this.queries.delete(command.id);
      this.receive({ type: 'error', id: command.id, code: 'timeout', message: '请求超时，请重试' });
      this.changed();
    }, responseTimeout);
    this.queries.set(command.id, { type: command.type, timer });
    return this.send(command);
  }

  logout() {
    if (!this.token || !this.profile || this.logoutRequest) return;
    this.logoutRequest = { id: this.requestId(), gameId: this.profile.gameId };
    this.platform.put(logoutKey, JSON.stringify(this.logoutRequest));
    this.sendLogout();
    this.changed();
  }

  get loggingOut() { return Boolean(this.logoutRequest); }

  private sendLogout() {
    const id = this.logoutRequest?.id;
    if (!id || this.logoutTimer) return;
    this.logoutTimer = setTimeout(() => this.reconnectNow(), responseTimeout);
    this.send({ type: 'logout', id });
  }

  enter(entry: Entry) {
    if (!this.token || this.logoutRequest) return;
    this.entry = { ...entry, id: entry.id ?? this.requestId() };
    this.entryOwner = this.profile?.gameId;
    this.platform.put(pendingKey, JSON.stringify({ ...this.entry, gameId: this.entryOwner }));
    this.watchIntent();
    this.send(this.entry);
    this.changed();
  }

  act(command: Operation) {
    if (!this.session || !this.token || this.operation || this.logoutRequest) return;
    this.operation = { ...command, instanceId: this.session.instanceId, entryId: this.session.entryId };
    this.watchIntent();
    this.send(this.operation);
    this.changed();
  }

  resume() {
    if (!this.session || !this.token || this.resuming || this.logoutRequest) return;
    const { code, token } = this.session;
    this.resuming = true;
    this.watchIntent();
    this.send({ type: 'resume', code, token });
  }

  private requestId() {
    return `account-${Date.now().toString(36)}-${++this.sequence}`;
  }

  private clearAuth() {
    if (this.authTimer) clearTimeout(this.authTimer);
    this.authTimer = undefined;
    this.authRequest = undefined;
  }

  private clearProfileRequest() {
    if (this.accountTimer) clearTimeout(this.accountTimer);
    this.accountTimer = undefined;
    this.accountRequest = undefined;
  }

  private clearQuery(id: string) {
    const request = this.queries.get(id);
    if (!request) return;
    clearTimeout(request.timer);
    this.queries.delete(id);
  }

  private clearLogout() {
    if (this.logoutTimer) clearTimeout(this.logoutTimer);
    this.logoutTimer = undefined;
    this.logoutRequest = undefined;
    this.platform.remove(logoutKey);
  }

  private finishLogout() {
    this.clearLogout();
    this.platform.remove(credentialKey);
    this.credential = undefined;
    this.platform.put(signedOutKey, '1');
    this.blocked = true;
    this.profile = undefined;
    this.active = undefined;
    this.legacy = undefined;
    this.clearSession();
    this.clearEntry();
    this.loginError = '已退出登录';
    this.stop();
  }

  private reconnectNow() {
    if (!this.shown) return;
    this.resetTransport();
    this.changed();
    this.start();
  }

  private clearIntentTimer() {
    if (this.intentTimer) clearTimeout(this.intentTimer);
    this.intentTimer = undefined;
  }

  private watchIntent() {
    this.clearIntentTimer();
    if (!this.entry && !this.operation && !this.resuming) return;
    this.intentTimer = setTimeout(() => this.reconnectNow(), responseTimeout);
  }

  private watchAuth(id: string, kind: Credential['kind'] | 'takeover') {
    this.clearAuth();
    const intent = this.authRequest = { id, kind };
    this.authTimer = setTimeout(() => {
      this.clearAuth();
      this.loginError = '登录超时，请重试';
      this.stop();
      this.changed();
    }, 7500);
    return intent;
  }

  private async login() {
    const hello = this.hello;
    if (!hello || this.authRequest || this.token) return;
    const id = this.requestId();
    const saved = this.platform.get(credentialKey);
    if (this.logoutRequest && !saved) return this.finishLogout();
    this.loginError = undefined;
    const intent = this.watchAuth(id, saved ? 'resume' : 'wechat');
    try {
      const credential: Credential = saved ? { kind: 'resume', value: saved } : await this.platform.login(hello.development === true);
      if (this.authRequest !== intent) return;
      this.send({ type: 'auth', version: protocolVersion, id, credential, legacy: this.legacy });
    } catch (cause) {
      if (this.authRequest !== intent) return;
      this.clearAuth();
      this.loginError = cause instanceof Error ? cause.message : '登录失败，请重试';
      this.changed();
    }
  }

  private send(command: Command) {
    if (!this.link) return false;
    try {
      this.link.send(JSON.stringify(command));
      return Boolean(this.link);
    } catch {
      this.interrupt(this.generation);
      return false;
    }
  }

  private onMessage(message: ServerMessage) {
    switch (message.type) {
      case 'hello':
        if (this.hello) return;
        if (this.connectTimer) clearTimeout(this.connectTimer);
        this.connectTimer = undefined;
        this.hello = message;
        if (message.version === protocolVersion) void this.login();
        else this.loginError = '牌桌服务版本不兼容';
        this.changed();
        return;
      case 'auth': {
        if (message.id !== this.authRequest?.id) return;
        this.clearAuth();
        if ((this.profile && this.profile.gameId !== message.profile.gameId) ||
          (this.entryOwner && this.entryOwner !== message.profile.gameId)) {
          this.clearSession();
          this.clearEntry();
        }
        this.profile = message.profile;
        this.active = message.active;
        this.takingOver = message.takeover;
        this.serverOffset = message.serverTime - Date.now();
        this.loginError = undefined;
        if (this.logoutRequest && this.logoutRequest.gameId !== message.profile.gameId) this.clearLogout();
        if (message.takeover && this.logoutRequest) return this.finishLogout();
        if (message.takeover) break;
        this.retries = 0;
        this.credential = message.credential;
        this.platform.put(credentialKey, message.credential);
        this.platform.remove(sessionKey);
        this.legacy = undefined;
        this.token = this.hello?.token;
        this.resuming = Boolean(message.active);
        if (this.logoutRequest) {
          this.sendLogout();
          break;
        }
        if (!message.active) {
          this.clearSession();
          if (this.entry) {
            this.watchIntent();
            this.send(this.entry);
          }
        } else this.watchIntent();
        break;
      }
      case 'replaced':
        this.interrupt(this.generation, 'replaced');
        return;
      case 'profile':
        if (message.id !== this.accountRequest) return;
        this.clearProfileRequest();
        this.profile = message.profile;
        break;
      case 'feedback':
      case 'history':
      case 'record':
      case 'match':
        if (this.queries.get(message.id)?.type !== message.type) return;
        this.clearQuery(message.id);
        break;
      case 'session': {
        if (!this.token || this.logoutRequest) return;
        const resuming = this.resuming;
        this.resuming = false;
        this.session = message.session;
        this.clearEntry();
        if (this.operation?.type === 'switch' && this.operation.code === message.session.code) this.operation = undefined;
        if (resuming && this.operation) {
          this.watchIntent();
          this.send(this.operation);
        } else if (!this.operation) this.clearIntentTimer();
        break;
      }
      case 'ack':
        if (message.id === this.logoutRequest?.id) return this.finishLogout();
        if (message.id === this.entry?.id) this.clearEntry();
        else if (message.id === this.operation?.id) {
          if (this.operation.type === 'leave') this.clearSession();
          this.operation = undefined;
        } else return;
        if (!this.entry && !this.operation) this.clearIntentTimer();
        break;
      case 'error': {
        const wasEntry = Boolean(this.entry && (!message.id || message.id === this.entry.id));
        if (message.id && message.id === this.authRequest?.id) {
          const restoreFailed = this.authRequest.kind === 'resume' && message.code === 'expired';
          this.clearAuth();
          if (restoreFailed) {
            if (this.logoutRequest) return this.finishLogout();
            this.platform.remove(credentialKey);
            const generation = this.generation;
            setTimeout(() => { if (this.shown && generation === this.generation) void this.login(); }, 180);
          } else this.loginError = message.message;
          break;
        }
        if (message.id && !wasEntry && message.id !== this.accountRequest && message.id !== this.logoutRequest?.id &&
          message.id !== this.operation?.id && !this.queries.has(message.id)) return;
        if (message.id && message.id === this.accountRequest) {
          this.clearProfileRequest();
          if (message.profile) this.profile = message.profile;
        }
        if (message.id && message.id === this.logoutRequest?.id) {
          if (message.code === 'expired' || message.code === 'unauthenticated') return this.finishLogout();
          this.clearLogout();
          if (this.resuming) this.reconnectNow();
        }
        if (message.code === 'expired') {
          if (this.logoutRequest) return this.finishLogout();
          this.platform.remove(credentialKey);
          this.reconnectNow();
          break;
        }
        if (message.id) {
          this.clearQuery(message.id);
          if (this.operation?.id === message.id) this.operation = undefined;
        }
        if (!message.id || wasEntry) {
          this.resuming = false;
          this.clearEntry();
        }
        if (message.code === 'missing' && !wasEntry && !message.id) this.clearSession();
        if (!this.entry && !this.operation) this.clearIntentTimer();
        break;
      }
      case 'tableClosed':
        this.clearSession();
        this.active = undefined;
        break;
      case 'snapshot':
        if (!this.token || this.logoutRequest || !this.session || message.snapshot.instanceId !== this.session.instanceId ||
          message.snapshot.code !== this.session.code) return;
        break;
    }
    this.receive(message);
    this.changed();
  }

  private clearSession() {
    this.session = undefined;
    this.operation = undefined;
    this.platform.remove(sessionKey);
    if (!this.entry) this.clearIntentTimer();
  }

  private clearEntry() {
    this.entry = undefined;
    this.entryOwner = undefined;
    this.platform.remove(pendingKey);
    if (!this.operation) this.clearIntentTimer();
  }
}
