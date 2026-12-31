import type { Credential } from '../shared/protocol.ts';

export type Link = { send(value: string): void; close(): void };
export type SocketStopReason = 'replaced' | 'domain';
export type Point = { x: number; y: number };
export type Viewport = { width: number; height: number; ratio: number; top: number; bottom: number };

export interface Platform {
  canvas: HTMLCanvasElement;
  font: string;
  viewport(): Viewport;
  image(path: string, loaded: () => void): CanvasImageSource;
  socket(events: { open(): void; message(value: string): void; close(reason?: SocketStopReason): void }): Link;
  login(development: boolean): Promise<Credential>;
  get(key: string): string | undefined;
  put(key: string, value: string): void;
  remove(key: string): void;
  inputRoom(initial: string, confirmed: (value: string) => void, canceled: () => void): void;
  inputFeedback(initial: string, confirmed: (value: string) => void, canceled: () => void): void;
  copy(value: string): Promise<boolean>;
  share(code: string): void;
  shareResult(summary: string): Promise<boolean>;
  dialect: boolean;
  play(path: string, channel: 'effect' | 'voice', volume: number): void;
  stopSound(channel?: 'effect' | 'voice'): void;
  vibrate(): void;
  setShareRoom?(code?: string): void;
  onTouch(handler: (point: Point, moved: number) => void): void;
  onScroll(handler: (delta: number) => void): void;
  onShow(handler: (code?: string) => void): void;
  onHide(handler: () => void): void;
  onResize(handler: () => void): void;
}
