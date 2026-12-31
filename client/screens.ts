import { winds, type ScoreLine, type Snapshot } from '../shared/protocol.ts';
import { Drawing, ink } from './draw.ts';
import type { Viewport } from './platform.ts';

const scores: Record<ScoreLine['kind'], string> = {
  selfDraw: '自摸', discardWin: '点炮', robKong: '抢杠胡', exposedKong: '明杠', concealedKong: '暗杠', addedKong: '加杠',
};
const signed = (n: number) => n > 0 ? `+${n}` : String(n);
export type ScreenBounds = { w: number; top: number; bottom: number };

export function background(d: Drawing, { width: w, height: h }: Viewport) {
  const grd = d.ctx.createLinearGradient(0, 0, w * 0.65, h);
  grd.addColorStop(0, '#245647');
  grd.addColorStop(0.5, '#173e35');
  grd.addColorStop(1, '#102c27');
  d.rect(0, 0, w, h, grd);
}

export function header(d: Drawing, { w, top }: ScreenBounds, title: string, subtitle: string, back: (() => void) | undefined, rules: () => void) {
  if (back) d.button({ x: 16, y: top + 2, w: 40, h: 40 }, '', back, { icon: 'arrow-left', compact: true });
  const left = back ? 67 : 17;
  d.text(title, left, top + 13, 19, ink.cream, 'left', 700);
  d.text(subtitle, left, top + 36, 12, ink.muted);
  d.button({ x: w - 56, y: top + 2, w: 40, h: 40 }, '', rules, { icon: 'book-open', compact: true });
}

export function home(d: Drawing, bounds: ScreenBounds, options: {
  ready: boolean; hasRoom: boolean; starting: boolean; domainRejected: boolean; practice(): void; create(): void; join(): void; resume(): void;
}) {
  const { w, top, bottom } = bounds;
  const middle = w / 2;
  const space = bottom - top;
  const artY = top + Math.min(48, space * 0.08);
  const scale = Math.min(1.08, (space - 120) / 510);
  d.ctx.save();
  d.ctx.translate(middle, artY + 113 * scale);
  d.ctx.scale(scale, scale);
  d.rect(-137, -77, 274, 168, '#2e735b', 8, '#72a083');
  d.rect(-130, -70, 260, 154, '#26614f', 6, '#8aa98a');
  for (let index = 0; index < 14; index += 1) {
    d.rect(-120 + index * 18, -64, 10, 1, '#b4bd8e');
    d.rect(-120 + index * 18, 77, 10, 1, '#b4bd8e');
  }
  for (const { x, y, angle, tile } of [
    { x: -61, y: 2, angle: -0.29, tile: 0 },
    { x: 3, y: -17, angle: -0.02, tile: 13 },
    { x: 66, y: 5, angle: 0.26, tile: 23 },
  ]) {
    d.ctx.save();
    d.ctx.translate(x, y);
    d.ctx.rotate(angle);
    d.tile(-29, -42, 58, 88, tile);
    d.ctx.restore();
  }
  d.ctx.restore();
  const nameY = artY + 236 * scale;
  d.text('陕西麻将', middle, nameY, 38, ink.cream, 'center', 700);
  d.text('西安推倒胡', middle, nameY + 39, 16, ink.muted, 'center', 600);

  const x = Math.max(16, (w - 350) / 2);
  const panelW = w - x * 2;
  const gap = 10;
  const rowY = Math.min(bottom - (options.hasRoom ? 173 : 118), nameY + 78);
  const enabled = options.ready && !options.starting;
  d.button({ x, y: rowY, w: panelW, h: 52 }, options.starting ? '正在进入…' : '人机练习',
    enabled ? options.practice : undefined, { style: 'gold', icon: 'play' });
  const half = (panelW - gap) / 2;
  d.button({ x, y: rowY + 64, w: half, h: 48 }, '开好友房', enabled ? options.create : undefined, { icon: 'users', compact: true });
  d.button({ x: x + half + gap, y: rowY + 64, w: half, h: 48 }, '输入房号', enabled ? options.join : undefined, { icon: 'hash', compact: true });
  if (options.hasRoom) {
    d.button({ x, y: rowY + 123, w: panelW, h: 44 }, '返回当前牌桌', options.ready ? options.resume : undefined, { icon: 'rotate-ccw' });
  }
  if (!options.ready) {
    const status = options.domainRejected ? '牌桌服务域名校验失败' : '正在连接牌桌服务…';
    d.text(status, middle, Math.min(bottom - 7, rowY + (options.hasRoom ? 184 : 138)), 13, ink.muted, 'center');
  }
}

export function lobby(d: Drawing, { w, top, bottom }: ScreenBounds, s: Snapshot, callbacks: {
  ready?: () => void; share(): void; copy(): void;
}) {
  const mid = w / 2;
  const area = w - 32;
  d.text('房号', mid, top + 18, 14, ink.muted, 'center');
  d.text(s.code, mid - 17, top + 56, 34, ink.cream, 'center', 700);
  d.button({ x: mid + 59, y: top + 39, w: 40, h: 36 }, '', callbacks.copy, { icon: 'copy', compact: true });
  const y = top + 105;
  const rowH = Math.min(62, (bottom - y - 130) / 4);
  for (const player of s.players) {
    const row = y + player.seat * rowH;
    const own = player.seat === s.you;
    d.rect(16, row, area, rowH - 8, own ? '#326b55' : '#225144', 8, own ? '#769982' : undefined);
    d.circle(44, row + (rowH - 8) / 2, 15, own ? ink.gold : '#427760');
    d.text(winds[player.seat], 44, row + (rowH - 8) / 2, 15, own ? ink.dark : ink.cream, 'center', 700);
    d.text(own ? '我' : player.occupied ? '牌友' : '空座', 70, row + (rowH - 8) / 2, 16);
    const status = !player.occupied ? '等待加入' : !player.online ? '离线' : player.ready ? '已准备' : '未准备';
    d.text(status, w - 32, row + (rowH - 8) / 2, 13, player.ready && player.online ? ink.gold : ink.muted, 'right');
  }
  const selfReady = s.players[s.you].ready;
  d.button({ x: 16, y: bottom - 110, w: area, h: 48 }, '邀请微信好友', callbacks.share, { icon: 'share-2' });
  d.button({ x: 16, y: bottom - 54, w: area, h: 50 }, selfReady ? '等待其他玩家准备' : '准备',
    selfReady ? undefined : callbacks.ready, { style: 'gold' });
}

export function settlement(d: Drawing, { w, top, bottom }: ScreenBounds, s: Snapshot, offset: number, again?: () => void) {
  const r = s.result!;
  const mid = w / 2;
  const area = w - 32;
  const limit = bottom - 70;
  const points = [0, 0, 0, 0];
  for (const line of r.lines) {
    points[line.from] -= line.points;
    points[line.to] += line.points;
  }
  d.ctx.save();
  d.clip(16, top, area, limit - top);
  let y = top - offset;
  d.text(r.kind === 'draw' ? '流局' : scores[r.kind], mid, y + 28, 29, ink.cream, 'center', 700);
  d.text(`下局 ${winds[r.nextDealer]}家坐庄`, mid, y + 62, 13, ink.muted, 'center');
  y += 86;
  const colW = (area - 24) / 4;
  for (const player of s.players) {
    const x = 16 + player.seat * (colW + 8);
    d.rect(x, y, colW, 80, player.seat === s.you ? '#336955' : '#205044', 8);
    d.text(player.seat === s.you ? `${winds[player.seat]} · 我` : winds[player.seat], x + colW / 2, y + 17, 13, ink.muted, 'center');
    d.text(signed(points[player.seat]), x + colW / 2, y + 40, 22, points[player.seat] > 0 ? ink.gold : ink.cream, 'center', 700);
    d.text(`总分 ${player.score}`, x + colW / 2, y + 64, 12, ink.muted, 'center');
  }
  y += 103;
  for (const winner of r.winners) {
    d.text(`${winds[winner.seat]}家 · ${winner.shape === 'sevenPairs' ? '七对' : '普通胡'}`, 18, y + 9, 15, ink.cream, 'left', 600);
    const concealed = [...winner.hand].sort((a, b) => a - b);
    concealed.splice(concealed.lastIndexOf(winner.tile), 1);
    concealed.push(winner.tile);
    const tiles = [...concealed, ...winner.melds.flatMap(meld => Array<number>(meld.kind === 'pung' ? 3 : 4).fill(meld.tile))];
    const tileW = Math.min(24, (area - 18) / tiles.length);
    tiles.forEach((tile, index) => d.tile(17 + index * (tileW + 0.7), y + 24, tileW, tileW * 1.4, tile, index === concealed.length - 1));
    y += 73;
  }
  d.text('本局计分', 18, y + 6, 16, ink.cream, 'left', 700);
  y += 23;
  if (!r.lines.length) {
    d.text('本局无分数变动', 18, y + 13, 13, ink.muted);
    y += 35;
  }
  for (const line of r.lines) {
    d.rect(18, y, area - 4, 1, '#ffffff23');
    d.text(scores[line.kind], 18, y + 17, 13, ink.cream);
    d.text(`${winds[line.from]}家付给${winds[line.to]}家`, mid - 9, y + 17, 13, ink.muted, 'center');
    d.text(`${line.points} 分`, w - 18, y + 17, 13, ink.gold, 'right');
    y += 34;
  }
  d.ctx.restore();
  const missing = s.players.some(player => !player.occupied);
  const label = missing ? '牌友已离桌' : s.players[s.you].rematch ? '等待牌友再来一局' : '再来一局';
  d.button({ x: 16, y: bottom - 54, w: area, h: 50 }, label, again, { style: 'gold', icon: 'rotate-ccw' });
  return Math.max(0, y + offset - limit);
}

const explanation = [
  ['牌与开局', '四人使用万、饼、条，共 108 张。', '庄家先出牌，东南西北依次摸打。'],
  ['碰杠与胡牌', '可以碰、杠、胡。胡牌可自摸或点炮。', '多人同时胡优先，碰杠按出牌座次。', '可胡未胡，自己下次摸牌才解除。', '加杠能抢胡。牌墙摸空后流局。'],
  ['计分', '普通胡 1 分，七对 2 分。自摸三家付。', '点炮由放铳者付，同一张可多家胡。', '明杠放杠者付 2 分，暗杠三家各 2 分。', '加杠三家各 1 分。流局保留杠分。'],
  ['轮庄', '庄胡或流局连庄，其余由庄下家坐庄。'],
];

export function rulesSheet(d: Drawing, { width: w, height: h, top, bottom }: Viewport, offset: number, dismiss: () => void) {
  const start = top + 20;
  const end = h - bottom - 16;
  d.rect(0, 0, w, h, '#0b1a16c7');
  d.hit({ x: 0, y: 0, w, h }, dismiss);
  d.rect(16, start, w - 32, end - start, '#204c3f', 16, '#83a18b');
  d.hit({ x: 16, y: start, w: w - 32, h: end - start }, () => {});
  d.text('西安推倒胡规则', 32, start + 31, 21, ink.cream, 'left', 700);
  d.button({ x: w - 66, y: start + 12, w: 36, h: 36 }, '', dismiss, { icon: 'x', compact: true });
  d.ctx.save();
  d.clip(29, start + 60, w - 58, end - start - 75);
  let y = start + 74 - offset;
  for (const [title, ...lines] of explanation) {
    d.text(title, 32, y, 16, ink.gold, 'left', 600);
    y += 27;
    for (const line of lines) {
      d.text(line, 32, y, 14);
      y += 23;
    }
    y += 20;
  }
  d.ctx.restore();
  return Math.max(0, y + offset - end + 15);
}
