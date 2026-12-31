/// <reference types="minigame-api-typings" />
import { startGame } from './app.ts';
import type { Platform, Point, SocketStopReason } from './platform.ts';

declare const MAHJONG_SOCKET: string;
declare const MAHJONG_LOCAL_LOGIN: boolean;
declare const MAHJONG_DIALECT: boolean;
const mainCanvas = wx.createCanvas();
let activeRoom = '';
let scroll = (_delta: number) => {};
const launch = wx.getLaunchOptionsSync();
const seenInvitations = new Set<string>();
const font = wx.loadFont('assets/font.ttf') || 'Mahjong Sans';
const audio: Partial<Record<'effect' | 'voice', ReturnType<typeof wx.createInnerAudioContext>>> = {};
const invitation = (code: string) => `room=${code}&invite=${code}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
wx.onShareAppMessage(() => ({
  title: activeRoom ? '来打一桌西安麻将' : '陕西麻将 · 西安推倒胡',
  query: activeRoom ? invitation(activeRoom) : '',
}));

function editText(room: boolean, initial: string, confirmed: (value: string) => void, canceled: () => void) {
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
    defaultValue: initial, maxLength: room ? 6 : 240, multiple: !room, keyboardType: room ? 'number' : 'text',
    confirmHold: false, confirmType: room ? 'go' : 'done', fail: complete,
  });
}

const platform: Platform = {
  canvas: mainCanvas as unknown as HTMLCanvasElement,
  font,
  dialect: MAHJONG_DIALECT,
  play(path, channel, volume) {
    try {
      const player = audio[channel] ??= wx.createInnerAudioContext();
      player.stop();
      player.src = `assets/audio/${path}.wav`;
      player.volume = volume;
      player.play();
    } catch { /* Optional sounds never interrupt the table. */ }
  },
  stopSound(channel) {
    for (const player of channel ? [audio[channel]] : Object.values(audio)) player?.stop();
  },
  vibrate: () => wx.vibrateShort({ type: 'light' }),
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
      if (ended) return;
      const rejected = /domain list|invalid domain|domain.*(?:not allowed|whitelist)|合法域名/i.test(errMsg);
      finish(rejected ? 'domain' : undefined);
      try { task.close({}); } catch { /* The transport may already be closed. */ }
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
  login(development) {
    if (MAHJONG_LOCAL_LOGIN && development) {
      const key = 'mahjong.simulator.identity';
      let value = this.get(key);
      if (!value) {
        value = `simulator-${Date.now().toString(36)}-${Array.from({ length: 4 }, () => Math.random().toString(36).slice(2)).join('')}`;
        this.put(key, value);
      }
      return Promise.resolve({ kind: 'dev', value });
    }
    return new Promise((resolve, reject) => {
      wx.login({
        timeout: 5000,
        success: ({ code }) => code ? resolve({ kind: 'wechat', value: code }) : reject(new Error('微信登录没有返回凭证')),
        fail: () => reject(new Error('微信登录未完成，请重试')),
      });
    });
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
  inputRoom: (initial, confirmed, canceled) => editText(true, initial, confirmed, canceled),
  inputFeedback: (initial, confirmed, canceled) => editText(false, initial, confirmed, canceled),
  copy: value => new Promise(resolve => wx.setClipboardData({ data: value, success: () => resolve(true), fail: () => resolve(false) })),
  share: code => wx.shareAppMessage({ title: '来打一桌西安麻将', query: invitation(code) }),
  async shareResult(summary) {
    try {
      wx.shareAppMessage({ title: summary });
      return true;
    } catch {
      return false;
    }
  },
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
    const visit = (query?: Record<string, string>) => {
      const room = query?.room;
      if (!room || !/^\d{6}$/.test(room)) return handler();
      const id = query?.invite;
      const key = id && /^[a-z0-9-]{1,48}$/.test(id) ? `${room}:${id}` : room;
      if (seenInvitations.has(key)) return handler();
      seenInvitations.add(key);
      if (seenInvitations.size > 24) seenInvitations.delete(seenInvitations.values().next().value!);
      handler(room);
    };
    wx.onShow(({ query }) => visit(query));
    visit(launch.query);
  },
  onHide: handler => wx.onHide(handler),
  onResize: handler => wx.onWindowResize(handler),
};

startGame(platform);
