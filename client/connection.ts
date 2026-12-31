import type { Command, ServerMessage, Session } from '../shared/protocol.ts';
import type { Link, Platform, SocketStopReason } from './platform.ts';

const sessionKey = 'mahjong.session.v1';
const pendingKey = 'mahjong.entry.v1';
type Entry = Extract<Command, { type: 'create' | 'join' }>;
type Operation = Extract<Command, { id: string }>;

function restore<T>(platform: Platform, key: string): T | undefined {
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
  private link?: Link;
  private generation = 0;
  private retries = 0;
  private reconnect?: ReturnType<typeof setTimeout>;
  private shown = true;

  constructor(
    private readonly platform: Platform,
    private readonly receive: (message: Exclude<ServerMessage, { type: 'hello' }>) => void,
    private readonly changed: () => void,
    private readonly stopped: (reason: SocketStopReason) => void,
  ) {
    this.session = restore<Session>(platform, sessionKey);
    this.entry = restore<Entry>(platform, pendingKey);
  }

  start() {
    this.shown = true;
    if (this.link) return;
    if (this.reconnect) clearTimeout(this.reconnect);
    this.reconnect = undefined;
    const id = ++this.generation;
    this.link = this.platform.socket({
      open: () => {},
      message: value => {
        if (id !== this.generation) return;
        try {
          this.onMessage(JSON.parse(value) as ServerMessage);
        } catch {
          return;
        }
      },
      close: reason => {
        if (id !== this.generation) return;
        this.link = undefined;
        this.token = undefined;
        this.resuming = false;
        this.changed();
        if (reason) this.stopped(reason);
        else if (this.shown) this.reconnect = setTimeout(() => this.start(), Math.min(5000, 450 * 2 ** this.retries++));
      },
    });
  }

  stop() {
    this.shown = false;
    this.generation += 1;
    if (this.reconnect) clearTimeout(this.reconnect);
    this.reconnect = undefined;
    this.link?.close();
    this.link = undefined;
    this.token = undefined;
    this.resuming = false;
    this.changed();
  }

  enter(entry: Entry) {
    this.entry = entry;
    this.platform.put(pendingKey, JSON.stringify(entry));
    this.send(entry);
    this.changed();
  }

  act(command: Operation) {
    if (!this.session || !this.token || this.operation) return;
    this.operation = command;
    this.send(command);
    this.changed();
  }

  resume() {
    if (!this.session || !this.token || this.resuming) return;
    const { code, token } = this.session;
    this.resuming = true;
    this.send({ type: 'resume', code, token });
  }

  private send(command: Command) {
    this.link?.send(JSON.stringify(command));
  }

  private onMessage(message: ServerMessage) {
    switch (message.type) {
      case 'hello':
        this.token = message.token;
        this.retries = 0;
        if (this.entry) this.send(this.entry);
        else this.resume();
        this.changed();
        return;
      case 'session':
        this.resuming = false;
        this.session = message.session;
        this.platform.put(sessionKey, JSON.stringify(message.session));
        this.clearEntry();
        if (this.operation) this.send(this.operation);
        break;
      case 'ack':
        if (message.id === this.operation?.id) {
          if (this.operation.type === 'leave') this.clearSession();
          this.operation = undefined;
        }
        break;
      case 'error':
        if (message.id && this.operation?.id === message.id) this.operation = undefined;
        if (!message.id) {
          this.resuming = false;
          this.clearEntry();
        }
        if (message.code === 'missing') this.clearSession();
        break;
      case 'snapshot':
        break;
    }
    this.receive(message);
    this.changed();
  }

  private clearSession() {
    this.session = undefined;
    this.operation = undefined;
    this.platform.remove(sessionKey);
  }

  private clearEntry() {
    this.entry = undefined;
    this.platform.remove(pendingKey);
  }
}
