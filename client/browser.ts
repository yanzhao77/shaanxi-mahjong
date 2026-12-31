import { startGame } from './app.ts';
import type { Platform, Point } from './platform.ts';

const canvas = document.querySelector<HTMLCanvasElement>('canvas')!;
const dialog = document.querySelector<HTMLDialogElement>('dialog')!;
const input = dialog.querySelector<HTMLInputElement>('input')!;
const form = dialog.querySelector<HTMLFormElement>('form')!;
const roomQuery = () => new URL(location.href).searchParams.get('room') ?? undefined;
let scroll = (_delta: number) => {};

const platform: Platform = {
  canvas, font: 'Mahjong Sans',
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
    return { send: data => socket.send(data), close: () => socket.close() };
  },
  get: key => localStorage.getItem(key) ?? undefined,
  put: (key, value) => localStorage.setItem(key, value),
  remove: key => localStorage.removeItem(key),
  inputRoom(initial, confirmed, canceled) {
    input.value = initial;
    dialog.returnValue = '';
    const submit = (event: SubmitEvent) => {
      event.preventDefault();
      dialog.close('join');
    };
    form.addEventListener('submit', submit);
    dialog.addEventListener('close', () => {
      form.removeEventListener('submit', submit);
      if (dialog.returnValue === 'join') confirmed(input.value.trim());
      else canceled();
    }, { once: true });
    dialog.showModal();
    input.focus();
  },
  copy: value => { void navigator.clipboard?.writeText(value).catch(() => {}); },
  share(code) {
    const url = `${location.origin}/?room=${code}`;
    if (navigator.share) void navigator.share({ title: '来打一桌西安麻将', url }).catch(() => {});
    else this.copy(url);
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
