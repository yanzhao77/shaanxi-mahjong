import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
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

const app = createGameServer(':memory:', { bot: 120, discard: 45_000, claim: 12_000 }, fixedDeal);
app.http.listen(0, '127.0.0.1');
await once(app.http, 'listening');
const address = app.http.address();
assert(address && typeof address !== 'string');
const url = `http://127.0.0.1:${address.port}/`;
await mkdir('test-results', { recursive: true });
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'chrome' });

async function load(page: Page, suffix = '') {
  let snapshot: Snapshot | undefined;
  let ready = false;
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('websocket', socket => {
    snapshot = undefined;
    socket.on('framereceived', ({ payload }) => {
      const message = JSON.parse(String(payload)) as ServerMessage;
      if (message.type === 'hello') ready = true;
      if (message.type === 'snapshot') snapshot = message.snapshot;
    });
  });
  const response = await page.goto(url + suffix);
  assert(response?.ok());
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

async function confirmLastTile(page: Page, width: number, height: number) {
  const tileW = Math.min(29, (width - 51) / 14);
  const x = width / 2 + ((14 * (tileW + 1) + 5) / 2) - tileW / 2;
  await tap(page, x, height - 19 - 12 - 15 - Math.round(tileW * 1.56) / 2);
  await tap(page, x, height - 19 - 12 - 15 - Math.round(tileW * 1.56) / 2);
}

async function visibleFrame(page: Page, file: string) {
  const stats = await page.locator('canvas').evaluate(canvas => {
    const c = canvas as HTMLCanvasElement;
    const ctx = c.getContext('2d')!;
    const colors = new Set<string>();
    let light = 0;
    for (let y = 0; y < c.height; y += 8) {
      for (let x = 0; x < c.width; x += 8) {
        const pixel = Array.from(ctx.getImageData(x, y, 1, 1).data);
        colors.add(pixel.join(','));
        if (pixel[0] > 210 && pixel[1] > 170) light += 1;
      }
    }
    return { colors: colors.size, light };
  });
  assert(stats.colors > 100);
  assert(stats.light > 100);
  await page.screenshot({ path: `test-results/${file}.png` });
}

try {
  for (const [w, h] of [[402, 874], [375, 812], [390, 844], [430, 932]]) {
    const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2 });
    const snapshot = await load(page);
    if (w === 402) await visibleFrame(page, 'home-402');
    await tap(page, w / 2, 455);
    const s = await snapshot(s => s.stage === 'playing');
    assert.equal(s.mode, 'practice');
    await visibleFrame(page, `table-${w}`);
    await confirmLastTile(page, w, h);
    const done = await snapshot(s => s.stage === 'result');
    assert.equal(done.result?.kind, 'discardWin');
    assert.equal(done.result?.winners[0].seat, 1);
    if (w === 402) await visibleFrame(page, 'result-402');
    await tap(page, w / 2, h - 56);
    const next = await snapshot(s => s.stage === 'playing' && s.round === 2);
    assert.equal(next.dealer, 1);
    await page.context().close();
  }

  const host = await browser.newPage({ viewport: { width: 402, height: 874 } });
  const hostState = await load(host);
  await tap(host, 105, 520);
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
      await tap(page, 295, 520);
      await page.getByRole('textbox', { name: '六位房号' }).fill(lobby.code);
      await page.getByRole('button', { name: '进房' }).click();
    }
    const joined = await state(s => s.stage === 'lobby');
    assert.equal(joined.you, seat);
    players.push({ page, state });
  }
  await hostState(s => s.players.every(p => p.occupied));
  await visibleFrame(host, 'lobby-402');
  for (const { page } of players) await tap(page, 201, 816);
  await hostState(s => s.stage === 'playing');
  await Promise.all([players[2].page.waitForEvent('websocket'), players[2].page.reload()]);
  const restored = await players[2].state(s => s.stage === 'playing');
  assert.equal(restored.you, 2);
  await confirmLastTile(host, 402, 874);
  const claimed = await players[1].state(s => s.actions.some(a => a.kind === 'win'));
  assert.equal(claimed.pending?.tile, 26);
  await visibleFrame(players[1].page, 'claim-402');
  await tap(players[1].page, 142, 760);
  for (const { state } of players) {
    const result = await state(s => s.stage === 'result');
    assert.equal(result.result?.kind, 'discardWin');
  }
  console.log('四种屏幕的人机对局和续局、好友房号与分享邀请、旧座位失效后进房、四人出牌胡牌和刷新恢复均通过');
} finally {
  await browser.close();
  await app.close();
}
