import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium, type Page } from 'playwright';
import { createGameServer } from '../server/http.ts';
import { makeWall, newRound } from '../server/rules.ts';
import type { Seat, ServerMessage, Snapshot } from '../shared/protocol.ts';

function fixedDeal(dealer: Seat) {
  const hands = [
    [0, 1, 2, 3, 4, 5, 9, 9, 9, 18, 19, 20, 26],
    [6, 7, 8, 10, 11, 12, 15, 15, 15, 21, 22, 23, 26],
    [0, 0, 1, 2, 3, 4, 5, 9, 13, 17, 20, 22, 24],
    [0, 2, 4, 6, 7, 8, 10, 11, 16, 18, 19, 24, 25],
  ];
  const wall = makeWall();
  const first = Array.from({ length: 52 }, (_, index) => hands[(dealer + index % 4) % 4][Math.floor(index / 4)]);
  first.push(26);
  for (const tile of first) {
    const at = wall.indexOf(tile);
    assert(at >= 0);
    wall.splice(at, 1);
  }
  return newRound(dealer, [...first, ...wall]);
}

const app = createGameServer(':memory:', { bot: 120, discard: 45_000, claim: 12_000 }, fixedDeal, { development: true });
app.http.listen(0, '127.0.0.1');
await once(app.http, 'listening');
const address = app.http.address();
assert(address && typeof address !== 'string');
const url = `http://127.0.0.1:${address.port}/`;
const screenshotDir = process.env.MAHJONG_SCREENSHOTS ?? 'test-results/m8';
await mkdir(screenshotDir, { recursive: true });
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome' });

async function load(page: Page, suffix = '', beforeAuth?: () => Promise<void>) {
  let snapshot: Snapshot | undefined;
  let ready = false;
  const errors: string[] = [];
  await page.addInitScript(() => {
    const labels: Record<string, { x: number; y: number }> = {};
    Object.assign(window, { mahjongText: labels });
    const prototype = CanvasRenderingContext2D.prototype;
    const setTransform = prototype.setTransform;
    const fillText = prototype.fillText;
    prototype.setTransform = function (...args: [DOMMatrix2DInit?] | [number, number, number, number, number, number]) {
      if (args.length === 6) {
        for (const label of Object.keys(labels)) delete labels[label];
      }
      Reflect.apply(setTransform, this, args);
    };
    prototype.fillText = function (label, x, y, maxWidth) {
      labels[label] = { x, y };
      Reflect.apply(fillText, this, maxWidth === undefined ? [label, x, y] : [label, x, y, maxWidth]);
    };
  });
  page.on('pageerror', error => errors.push(error.message));
  page.on('websocket', socket => {
    snapshot = undefined;
    socket.on('framereceived', ({ payload }) => {
      const message = JSON.parse(String(payload)) as ServerMessage;
      if (message.type === 'auth' && !message.takeover) ready = true;
      if (message.type === 'snapshot') snapshot = message.snapshot;
    });
  });
  const response = await page.goto(url + suffix);
  assert(response?.ok());
  await beforeAuth?.();
  async function wait<T>(read: () => T | undefined) {
    for (let frame = 0; frame < 250; frame += 1) {
      assert.deepEqual(errors, []);
      const value = read();
      if (value !== undefined) {
        await page.waitForTimeout(75);
        return value;
      }
      await page.waitForTimeout(32);
    }
    throw new Error('Timed out waiting for preview snapshot');
  }
  await wait(() => ready ? true : undefined);
  return (predicate: (s: Snapshot) => boolean) => wait(() => snapshot && predicate(snapshot) ? snapshot : undefined);
}

async function tap(page: Page, x: number, y: number) {
  await page.locator('canvas').click({ position: { x, y } });
  await page.waitForTimeout(65);
}

async function tapText(page: Page, text: string) {
  const handle = await waitText(page, text);
  const point = await handle.jsonValue();
  assert(point);
  const { x, y } = point;
  const bounds = await page.locator('canvas').boundingBox();
  assert(bounds);
  await tap(page, Math.min(x, bounds.width - 22), y);
}

function waitText(page: Page, text: string) {
  return page.waitForFunction(label =>
    (window as unknown as { mahjongText?: Record<string, { x: number; y: number }> }).mahjongText?.[label], text);
}

async function confirmLastTile(page: Page, width: number, height: number) {
  const tileW = Math.min(29, (width - 51) / 14);
  const x = width / 2 + ((14 * (tileW + 1) + 5) / 2) - tileW / 2;
  await tap(page, x, height - 19 - 12 - 15 - Math.round(tileW * 1.56) / 2);
  await tap(page, x, height - 19 - 12 - 15 - Math.round(tileW * 1.56) / 2);
}

async function visibleFrame(page: Page, file: string, expectedColor?: string) {
  const stats = await page.locator('canvas').evaluate((canvas, color) => {
    const c = canvas as HTMLCanvasElement;
    const ctx = c.getContext('2d')!;
    const colors = new Set<string>();
    let light = 0;
    for (let y = 0; y < c.height; y += 8) {
      for (let x = 0; x < c.width; x += 8) {
        const pixel = Array.from(ctx.getImageData(x, y, 1, 1).data);
        colors.add(pixel.join(','));
        if (color ? pixel.slice(0, 3).join(',') === color : pixel[0] > 210 && pixel[1] > 170) light += 1;
      }
    }
    return { colors: colors.size, light };
  }, expectedColor);
  await page.screenshot({ path: `${screenshotDir}/${file}.png` });
  assert(stats.colors > 100);
  assert(stats.light > 100);
}

try {
  const startupMs: { width: number; height: number; startupMs: number }[] = [];
  for (const [w, h] of [[402, 874], [375, 812], [390, 844], [430, 932]]) {
    const startup = await browser.newPage({ viewport: { width: w, height: h } });
    let hello: (() => void) | undefined;
    await startup.routeWebSocket('**/game', socket => {
      const upstream = socket.connectToServer();
      upstream.onMessage(message => {
        if (JSON.parse(String(message)).type === 'hello') hello = () => socket.send(message);
        else socket.send(message);
      });
    });
    await load(startup, '', async () => {
      await waitText(startup, '正在登录牌桌服务…');
      await visibleFrame(startup, `s01-login-${w}`);
      assert(hello);
      hello();
    });
    await startup.context().close();
    const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2 });
    if (w === 375) await page.route('**/assets/audio/fx/discard.wav', request => request.abort());
    const started = performance.now();
    const snapshot = await load(page);
    startupMs.push({ width: w, height: h, startupMs: Math.round(performance.now() - started) });
    await visibleFrame(page, `s02-home-${w}`);
    await tap(page, 37, 58);
    await waitText(page, '编辑资料');
    await visibleFrame(page, `s03-account-${w}`);
    await tapText(page, '编辑资料');
    await visibleFrame(page, `s03-profile-${w}`);
    await tap(page, 36, 57);
    await tapText(page, '设置');
    await visibleFrame(page, `s04-settings-${w}`);
    await tap(page, w - 37, 57);
    await visibleFrame(page, `s04-help-${w}`);
    await tap(page, w - 48, 82);
    await tap(page, 36, 57);
    await tap(page, 36, 57);
    await tapText(page, '输入房号');
    await page.getByRole('textbox', { name: '六位房号' }).waitFor();
    await visibleFrame(page, `s05-join-${w}`);
    await page.getByRole('button', { name: '取消' }).click();
    await tapText(page, '人机练习');
    const s = await snapshot(s => s.stage === 'playing');
    assert.equal(s.mode, 'practice');
    await visibleFrame(page, `s07-table-${w}`);
    await confirmLastTile(page, w, h);
    const done = await snapshot(s => s.stage === 'result');
    assert.equal(done.result?.kind, 'discardWin');
    assert.equal(done.result?.winners[0].seat, 1);
    await visibleFrame(page, `s09-result-${w}`);
    await tapText(page, '分享预览');
    await visibleFrame(page, `s09-share-${w}`);
    await tapText(page, '取消');
    await tap(page, 36, 57);
    await tapText(page, '战绩');
    await visibleFrame(page, `s10-empty-${w}`);
    await tapText(page, '人机练习');
    await tapText(page, '第 1 局 · 点炮');
    await visibleFrame(page, `s10-record-${w}`);
    await tapText(page, '整场明细');
    await visibleFrame(page, `s10-match-${w}`);
    await tap(page, 36, 57);
    await tap(page, 36, 57);
    await tap(page, 36, 57);
    const frame = await snapshot(s => s.stage === 'result');
    await tapText(page, `返回牌桌 · ${frame.code} · 第 1 局`);
    await tap(page, w / 2, h - 56);
    const next = await snapshot(s => s.stage === 'playing' && s.round === 2);
    assert.equal(next.dealer, 1);
    await tapText(page, '结束练习');
    await tapText(page, '确认离开');
    await tapText(page, '开好友房');
    await visibleFrame(page, `s05-create-${w}`);
    await tapText(page, '创建好友房');
    const waiting = await snapshot(s => s.mode === 'friends' && s.stage === 'lobby');
    await visibleFrame(page, `s06-lobby-${w}`);
    await tapText(page, '管理房间');
    await waitText(page, '更改房规');
    await visibleFrame(page, `s06-manage-${w}`, '34,75,62');
    await tapText(page, '返回');
    const observer = await browser.newPage({ viewport: { width: w, height: h } });
    const viewing = await load(observer);
    await tapText(observer, '观战');
    await observer.getByRole('textbox', { name: '六位房号' }).fill(waiting.code);
    await observer.getByRole('button', { name: '进房' }).click();
    await viewing(s => s.you === null);
    await tapText(observer, '申请补位');
    await visibleFrame(observer, `s08-queue-${w}`);
    await observer.context().close();
    await page.context().close();
  }
  await writeFile(`${screenshotDir}/performance.json`, JSON.stringify(startupMs, null, 2) + '\n');

  const failure = await browser.newPage({ viewport: { width: 375, height: 812 } });
  await failure.addInitScript(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (label, x, y, maxWidth) {
      if (label === '登录超时，请重试') document.documentElement.dataset.loginError = 'true';
      Reflect.apply(fillText, this, maxWidth === undefined ? [label, x, y] : [label, x, y, maxWidth]);
    };
  });
  await failure.routeWebSocket('**/game', socket => {
    socket.send(JSON.stringify({ type: 'hello', token: '00000000-0000-4000-8000-000000000000', version: 2, development: true }));
    socket.onMessage(message => {
      const command = JSON.parse(String(message));
      if (command.type === 'auth') socket.send(JSON.stringify({ type: 'error', id: command.id, code: 'timeout', message: '登录超时，请重试' }));
    });
  });
  await failure.goto(url);
  await failure.waitForFunction(() => document.documentElement.dataset.loginError === 'true');
  await visibleFrame(failure, 's01-error-375');
  await failure.context().close();

  const dense = await browser.newPage({ viewport: { width: 375, height: 812 } });
  await dense.routeWebSocket('**/game', socket => {
    const upstream = socket.connectToServer();
    upstream.onMessage(raw => {
      const message = JSON.parse(String(raw)) as ServerMessage;
      if (message.type === 'snapshot') {
        const s = message.snapshot;
        if (s.stage === 'playing') {
          s.players = s.players.map(p => ({ ...p, river: Array.from({ length: 22 }, (_, i) => (i + p.seat * 4) % 27) }));
          s.remainingMs = 4900;
          s.actions.push({ kind: 'concealedKong', tile: 0 }, { kind: 'concealedKong', tile: 9 }, { kind: 'addedKong', tile: 18 });
        } else if (s.result) {
          s.result.lines = Array.from({ length: 9 }, () => s.result!.lines).flat();
        }
      }
      socket.send(JSON.stringify(message));
    });
  });
  const denseState = await load(dense);
  await tapText(dense, '人机练习');
  await denseState(s => s.stage === 'playing');
  await waitText(dense, '暗杠 一万');
  await waitText(dense, '加杠 一条');
  await visibleFrame(dense, 's07-dense-375');
  await tapText(dense, '胡');
  await denseState(s => s.stage === 'result');
  await dense.mouse.move(175, 460);
  await dense.mouse.wheel(0, 1160);
  await dense.waitForTimeout(150);
  await visibleFrame(dense, 's09-long-375');
  await dense.context().close();

  const host = await browser.newPage({ viewport: { width: 402, height: 874 } });
  const hostState = await load(host);
  await tapText(host, '开好友房');
  await tapText(host, '创建好友房');
  const lobby = await hostState(s => s.stage === 'lobby');
  const players = [{ page: host, state: hostState }];
  for (let seat = 1; seat < 4; seat += 1) {
    const page = await browser.newPage({ viewport: { width: 402, height: 874 } });
    if (seat === 3) {
      const expiredCode = lobby.code === '100000' ? '100001' : '100000';
      await page.addInitScript(code => {
        localStorage.setItem('mahjong.session.v1', JSON.stringify({ code, token: crypto.randomUUID(), seat: 0 }));
      }, expiredCode);
    }
    const state = await load(page, seat === 1 ? '' : `?room=${lobby.code}`);
    if (seat === 1) {
      await tapText(page, '输入房号');
      await page.getByRole('textbox', { name: '六位房号' }).fill(lobby.code);
      await page.getByRole('button', { name: '进房' }).click();
    }
    const joined = await state(s => s.stage === 'lobby');
    assert.equal(joined.you, seat);
    players.push({ page, state });
  }
  await hostState(s => s.players.every(p => p.occupied));
  await visibleFrame(host, 'lobby-402');
  const watcher = await browser.newPage({ viewport: { width: 402, height: 874 } });
  const watcherState = await load(watcher, `?room=${lobby.code}`);
  await tapText(watcher, `观战 ${lobby.code}`);
  await watcherState(s => s.you === null && s.queued === false);
  await tap(watcher, 201, 816);
  await tapText(watcher, '加入队列');
  await watcherState(s => s.you === null && s.queuePosition === 1);

  const nextWatcher = await browser.newPage({ viewport: { width: 402, height: 874 } });
  const nextWatcherState = await load(nextWatcher);
  await tapText(nextWatcher, '观战');
  await nextWatcher.getByRole('textbox', { name: '六位房号' }).fill(lobby.code);
  await nextWatcher.getByRole('button', { name: '进房' }).click();
  await nextWatcherState(s => s.you === null && s.queued === false);
  await tap(nextWatcher, 201, 816);
  await tapText(nextWatcher, '加入队列');
  await nextWatcherState(s => s.you === null && s.queuePosition === 2);
  for (const { page } of players) await tap(page, 201, 816);
  await hostState(s => s.stage === 'playing');
  const publicView = await watcherState(s => s.stage === 'playing');
  assert.deepEqual(publicView.hand, []);
  assert.deepEqual(publicView.actions, []);
  await visibleFrame(watcher, 'watch-402');
  await Promise.all([players[2].page.waitForEvent('websocket'), players[2].page.reload()]);
  const restored = await players[2].state(s => s.stage === 'playing');
  assert.equal(restored.you, 2);

  const leaveX = 302;
  await tap(host, leaveX, 57);
  await visibleFrame(host, 'leave-402', '32,76,63');
  await tap(host, 127, 476);
  assert.equal((await hostState(s => s.you === 0)).step, publicView.step);
  await tap(host, leaveX, 57);
  await tap(host, 276, 476);
  const promoted = await watcherState(s => s.you === 0);
  assert.equal(promoted.step, publicView.step);
  assert.equal(promoted.drawn, 26);
  assert(await watcher.evaluate(() => Boolean(localStorage.getItem('mahjong.account.v2'))));
  await nextWatcherState(s => s.you === null && s.queuePosition === 1);
  await confirmLastTile(watcher, 402, 874);
  const claimed = await players[1].state(s => s.actions.some(a => a.kind === 'win'));
  assert.equal(claimed.pending?.tile, 26);
  await visibleFrame(players[1].page, 'claim-402');
  await tapText(players[1].page, '胡');
  for (const state of [watcherState, nextWatcherState, ...players.slice(1).map(player => player.state)]) {
    const result = await state(s => s.stage === 'result');
    assert.equal(result.result?.kind, 'discardWin');
  }
  await tap(nextWatcher, leaveX, 57);
  await tapText(nextWatcher, '确认离开');
  await watcherState(s => s.stage === 'result' && !s.spectators);
  assert.equal(await nextWatcher.evaluate(() => localStorage.getItem('mahjong.session.v1')), null);
  const account = await browser.newPage({ viewport: { width: 375, height: 812 } });
  await load(account);
  await tap(account, 37, 58);
  await tapText(account, '隐私与账号');
  await tapText(account, '退出登录');
  await waitText(account, '确认退出登录');
  await waitText(account, '退出会断开牌桌，按房间规则保留座位。');
  await visibleFrame(account, 's03-privacy-375', '32,76,63');
  await tap(account, 36, 57);
  await tapText(account, '编辑资料');
  await tapText(account, '秦岭牌友');
  await tapText(account, '保存资料');
  await tapText(account, '设置');
  await tapText(account, '放大牌面');
  const saved = await account.evaluate(() => Object.keys(localStorage).find(key => key.startsWith('mahjong.settings.')));
  assert(saved);
  assert.equal(await account.evaluate(key => JSON.parse(localStorage.getItem(key)!).largeTiles, saved), true);
  await tap(account, 36, 57);
  await tapText(account, '提交反馈');
  await tapText(account, '填写问题描述');
  await account.getByRole('textbox', { name: '问题描述' }).fill('本地浏览器验收反馈');
  await account.getByRole('button', { name: '确定' }).click();
  await tapText(account, '提交反馈');
  await account.waitForFunction(() =>
    Boolean((window as unknown as { mahjongText: Record<string, unknown> }).mahjongText['反馈已收到']));
  await visibleFrame(account, 's04-feedback-375');
  await account.reload();
  await account.waitForFunction(() =>
    Boolean((window as unknown as { mahjongText: Record<string, unknown> }).mahjongText['秦岭牌友']));
  const repeatState = await load(account);
  await tapText(account, '人机练习');
  await repeatState(s => s.stage === 'playing');
  await tapText(account, '胡');
  const selfDraw = await repeatState(s => s.stage === 'result');
  assert.equal(selfDraw.resultParticipants?.[0].points, 3);
  await tapText(account, '分享预览');
  await account.waitForFunction(() =>
    Boolean((window as unknown as { mahjongText: Record<string, unknown> }).mahjongText['本局得失 +3 分']));
  await tapText(account, '取消');
  await tap(account, 37, 58);
  await tapText(account, '战绩');
  await tapText(account, '人机练习');
  await tapText(account, '第 1 局 · 自摸');
  await tapText(account, '整场明细');
  await account.waitForFunction(() =>
    Boolean(Object.keys((window as unknown as { mahjongText: Record<string, unknown> }).mahjongText).some(label => label.includes('已结算 1 局'))));
  console.log('四种屏幕的人机对局、四人好友房、断线恢复、满桌观战、离桌补位和观战退出均通过');
} finally {
  await browser.close();
  await app.close();
}
