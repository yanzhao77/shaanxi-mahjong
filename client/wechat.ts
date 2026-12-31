/// <reference types="minigame-api-typings" />
import { startGame } from './app.ts';
import type { Platform, Point, SocketStopReason } from './platform.ts';

declare const MAHJONG_SOCKET: string;
const mainCanvas = wx.createCanvas();
let activeRoom = '';
let scroll = (_delta: number) => {};
const launch = wx.getLaunchOptionsSync();
const font = wx.loadFont('assets/font.ttf') || 'Mahjong Sans';
wx.onShareAppMessage(() => ({
  title: activeRoom ? '来打一桌西安麻将' : '陕西麻将 · 西安推倒胡',
  query: activeRoom ? `room=${activeRoom}` : '',
}));

const platform: Platform = {
  canvas: mainCanvas as unknown as HTMLCanvasElement,
  font,
  viewport() {
    const info = wx.getWindowInfo();
    const menu = wx.getMenuButtonBoundingClientRect();
    return {
      width: info.windowWidth, height: info.windowHeight, ratio: Math.min(3, info.pixelRatio),
      top: Math.max(info.safeArea?.top ?? 0, menu?.bottom ?? 0) + 6,
      bottom: Math.max(0, info.screenHeight - (info.safeArea?.bottom ?? info.screenHeight)),
    };
  },
  socket(events) {
    let ended = false;
    function finish(reason?: SocketStopReason) {
      if (ended) return;
      ended = true;
      events.close(reason);
    }
    function failed({ errMsg }: { errMsg: string }) {
      const rejected = /domain list|invalid domain|domain.*(?:not allowed|whitelist)|合法域名/i.test(errMsg);
      finish(rejected ? 'domain' : undefined);
    }
    const task = wx.connectSocket({ url: MAHJONG_SOCKET, fail: error => setTimeout(() => failed(error), 0) });
    task.onOpen(events.open);
    task.onMessage(({ data }) => { if (typeof data === 'string') events.message(data); });
    task.onClose(({ code }) => finish(code === 4001 ? 'replaced' : undefined));
    task.onError(failed);
    return {
      send: data => { if (!ended) task.send({ data, fail: failed }); },
      close: () => { if (!ended) task.close({ fail: failed }); },
    };
  },
  image(path, loaded) {
    const image = wx.createImage();
    image.onload = loaded;
    image.src = `assets/${path}`;
    return image as unknown as CanvasImageSource;
  },
  get(key) {
    const value: unknown = wx.getStorageSync(key);
    return typeof value === 'string' && value ? value : undefined;
  },
  put: (key, value) => wx.setStorageSync(key, value),
  remove: key => wx.removeStorageSync(key),
  inputRoom(initial, confirmed, canceled) {
    let pending = true;
    function finish(value?: string) {
      if (!pending) return;
      pending = false;
      wx.offKeyboardConfirm(confirm);
      wx.offKeyboardComplete(complete);
      if (value === undefined) canceled();
      else confirmed(value);
    }
    function confirm(event: { value: string }) { finish(event.value.trim()); }
    function complete() { finish(); }
    wx.onKeyboardConfirm(confirm);
    wx.onKeyboardComplete(complete);
    wx.showKeyboard({
      defaultValue: initial, maxLength: 6, multiple: false, keyboardType: 'number',
      confirmHold: false, confirmType: 'go', fail: complete,
    });
  },
  copy: value => wx.setClipboardData({ data: value }),
  share: code => wx.shareAppMessage({ title: '来打一桌西安麻将', query: `room=${code}` }),
  setShareRoom: code => { activeRoom = code ?? ''; },
  onTouch(handler) {
    let start: Point | undefined;
    let previous: Point | undefined;
    let travel = 0;
    wx.onTouchStart(({ touches }) => {
      const first = touches[0];
      if (!first) return;
      start = { x: first.clientX, y: first.clientY };
      previous = start;
      travel = 0;
    });
    wx.onTouchMove(({ touches }) => {
      const current = touches[0];
      if (!current || !previous) return;
      const delta = previous.y - current.clientY;
      travel += Math.hypot(previous.x - current.clientX, delta);
      if (travel >= 8) scroll(delta);
      previous = { x: current.clientX, y: current.clientY };
    });
    wx.onTouchEnd(({ changedTouches }) => {
      const end = changedTouches[0];
      if (start && end) handler({ x: end.clientX, y: end.clientY }, travel);
      start = undefined;
      previous = undefined;
    });
    wx.onTouchCancel(() => { start = undefined; previous = undefined; });
  },
  onScroll(handler) { scroll = handler; },
  onShow(handler) {
    wx.onShow(({ query }) => handler(query?.room));
    handler(launch.query?.room);
  },
  onHide: handler => wx.onHide(handler),
  onResize: handler => wx.onWindowResize(handler),
};

startGame(platform);
