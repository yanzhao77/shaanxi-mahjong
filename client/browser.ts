import { startGame } from './app.ts';
import type { Platform, Point } from './platform.ts';

declare const MAHJONG_DIALECT: boolean;
const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const dialog = document.querySelector<HTMLDialogElement>('dialog')!;
const input = dialog.querySelector<HTMLInputElement>('input')!;
const form = dialog.querySelector<HTMLFormElement>('form')!;
const roomQuery = () => new URL(location.href).searchParams.get('room') ?? undefined;
let scroll = (_delta: number) => {};
const audio = { effect: new Audio(), voice: new Audio() };

function editText(room: boolean, initial: string, confirmed: (value: string) => void, canceled: () => void) {
  const field = room ? '六位房号' : '问题描述';
  dialog.querySelector('h1')!.textContent = room ? '输入房号' : '填写反馈';
  form.querySelector('button[type=submit]')!.textContent = room ? '进房' : '确定';
  input.setAttribute('aria-label', field);
  input.placeholder = field;
  input.maxLength = room ? 6 : 240;
  input.inputMode = room ? 'numeric' : 'text';
  if (room) input.pattern = '[0-9]{6}';
  else input.removeAttribute('pattern');
  input.value = initial;
  dialog.returnValue = '';
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    dialog.close('confirm');
  };
  form.addEventListener('submit', submit);
  dialog.addEventListener('close', () => {
    form.removeEventListener('submit', submit);
    if (dialog.returnValue === 'confirm') confirmed(input.value.trim());
    else canceled();
  }, { once: true });
  dialog.showModal();
  input.focus();
}

const platform: Platform = {
  canvas, font: 'Mahjong Sans',
  dialect: MAHJONG_DIALECT,
  play(path, channel, volume) {
    const player = audio[channel];
    player.src = `/assets/audio/${path}.wav`;
    player.volume = volume;
    void player.play().catch(() => {});
  },
  stopSound(channel) {
    for (const player of channel ? [audio[channel]] : Object.values(audio)) player.pause();
  },
  vibrate: () => { navigator.vibrate?.(35); },
  viewport() {
    return { width: canvas.clientWidth, height: canvas.clientHeight, ratio: Math.min(3, devicePixelRatio), top: 30, bottom: 19 };
  },
  image(path, loaded) {
    const image = new Image();
    image.onload = loaded;
    image.src = `/assets/${path}`;
    return image;
  },
  socket(events) {
    const endpoint = `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/game`;
    const socket = new WebSocket(endpoint);
    socket.addEventListener('open', events.open);
    socket.addEventListener('message', event => { if (typeof event.data === 'string') events.message(event.data); });
    socket.addEventListener('close', event => events.close(event.code === 4001 ? 'replaced' : undefined));
    return {
      send(data) {
        if (socket.readyState !== WebSocket.OPEN) throw new Error('Socket closed');
        socket.send(data);
      },
      close: () => socket.close(),
    };
  },
  async login(development) {
    if (!development) throw new Error('请在微信打开小游戏登录');
    const key = 'mahjong.preview.identity';
    let value = this.get(key);
    if (!value) {
      value = [...crypto.getRandomValues(new Uint8Array(24))].map(byte => byte.toString(16).padStart(2, '0')).join('');
      this.put(key, value);
    }
    return { kind: 'dev', value };
  },
  get: key => localStorage.getItem(key) ?? undefined,
  put: (key, value) => localStorage.setItem(key, value),
  remove: key => localStorage.removeItem(key),
  inputRoom: (initial, confirmed, canceled) => editText(true, initial, confirmed, canceled),
  inputFeedback: (initial, confirmed, canceled) => editText(false, initial, confirmed, canceled),
  async copy(value) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      return false;
    }
  },
  share(code) {
    const url = `${location.origin}/?room=${code}`;
    if (navigator.share) void navigator.share({ title: '来打一桌西安麻将', url }).catch(() => {});
    else this.copy(url);
  },
  async shareResult(summary) {
    if (!navigator.share) return this.copy(summary);
    try {
      await navigator.share({ title: '陕西麻将', text: summary });
      return true;
    } catch {
      return false;
    }
  },
  onTouch(handler) {
    let pointer: Point | undefined;
    let distance = 0;
    canvas.addEventListener('pointerdown', event => {
      canvas.setPointerCapture(event.pointerId);
      pointer = { x: event.offsetX, y: event.offsetY };
      distance = 0;
    });
    canvas.addEventListener('pointermove', event => {
      if (!pointer) return;
      const delta = pointer.y - event.offsetY;
      distance += Math.hypot(pointer.x - event.offsetX, delta);
      if (distance >= 8) scroll(delta);
      pointer = { x: event.offsetX, y: event.offsetY };
    });
    canvas.addEventListener('pointerup', event => {
      if (pointer) handler({ x: event.offsetX, y: event.offsetY }, distance);
      pointer = undefined;
    });
    canvas.addEventListener('pointercancel', () => { pointer = undefined; });
  },
  onScroll(handler) {
    scroll = handler;
    canvas.addEventListener('wheel', event => handler(event.deltaY));
  },
  onShow(handler) {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) handler(); });
    handler(roomQuery());
    if (roomQuery()) history.replaceState(null, '', location.pathname);
  },
  onHide(handler) { document.addEventListener('visibilitychange', () => { if (document.hidden) handler(); }); },
  onResize(handler) { new ResizeObserver(handler).observe(canvas); },
};

document.fonts.load('16px "Mahjong Sans"').then(() => startGame(platform), () => startGame(platform));
