import { winds, type Profile, type ScoreLine, type Snapshot } from '../shared/protocol.ts';
import { avatar, landmark, profileName } from './account-screens.ts';
import { roundLabel } from './room-screens.ts';
import { Drawing, ink } from './draw.ts';
import type { Viewport } from './platform.ts';

const scores: Record<ScoreLine['kind'], string> = {
  selfDraw: '自摸', discardWin: '点炮', robKong: '抢杠胡', exposedKong: '明杠', concealedKong: '暗杠', addedKong: '加杠',
};
const signed = (n: number) => n > 0 ? `+${n}` : String(n);
export type ScreenBounds = { w: number; top: number; bottom: number };

export function background(d: Drawing, { width: w, height: h }: Viewport) {
  const grd = d.ctx.createLinearGradient(0, 0, w * 0.65, h);
  grd.addColorStop(0, '#2b4f40');
  grd.addColorStop(0.55, '#173b32');
  grd.addColorStop(1, '#0f2925');
  d.rect(0, 0, w, h, grd);
}

export function header(d: Drawing, { w, top }: ScreenBounds, title: string, subtitle: string,
  back: (() => void) | undefined, rules: () => void, leaveLabel?: string, leave?: () => void) {
  if (back) d.button({ x: 16, y: top + 2, w: 44, h: 44 }, '', back, { icon: 'arrow-left', compact: true });
  const left = back ? 70 : 17;
  d.text(title, left, top + 13, 19, ink.cream, 'left', 700);
  d.text(subtitle, left, top + 36, 12, ink.muted);
  if (leaveLabel) d.button({ x: w - 146, y: top + 2, w: 78, h: 44 }, leaveLabel, leave, { compact: true });
  d.button({ x: w - 60, y: top + 2, w: 44, h: 44 }, '', rules, { icon: 'book-open', compact: true });
}

export function home(d: Drawing, bounds: ScreenBounds, options: {
  ready: boolean; hasRoom: boolean; starting: boolean; domainRejected: boolean; offeredRoom?: string;
  loginError?: string; takingOver?: boolean; retry(): void; takeOver(): void;
  profile?: Profile; table?: Snapshot; account(): void; settings(): void; history(): void;
  practice(): void; create(): void; join(): void; watch(): void; resume(): void;
}) {
  const { w, top, bottom } = bounds;
  const middle = w / 2;
  const rowY = Math.max(top + 350, bottom - 210);
  const artY = top + 62;
  landmark(d, w, artY, rowY - artY - 28);
  d.rect(middle - 94, artY + 97, 42, 1, '#edc88b9c');
  d.rect(middle + 52, artY + 97, 42, 1, '#edc88b9c');
  const ctx = d.ctx;
  ctx.save();
  ctx.shadowColor = '#07231a';
  ctx.shadowBlur = 12;
  ctx.shadowOffsetY = 3;
  d.text('陕西麻将', middle, artY + 54, 52, ink.cream, 'center', 900);
  ctx.restore();
  d.text('西安推倒胡', middle, artY + 97, 16, ink.cream, 'center', 600);
  if (options.profile) {
    avatar(d, options.profile.avatar, 17, top, 44);
    d.text(profileName(options.profile, '牌友'), 72, top + 22, 16, ink.cream, 'left', 700);
    d.hit({ x: 16, y: top, w: 175, h: 46 }, options.account);
  }
  d.button({ x: w - 112, y: top + 2, w: 44, h: 44 }, '', options.settings, { icon: 'settings' });

  const x = Math.max(16, (w - 350) / 2);
  const panelW = w - x * 2;
  const gap = 10;
  const enabled = options.ready && !options.starting;
  const current = options.table;
  const returnLabel = current ? `返回牌桌 · ${current.code}${current.round ? ` · 第 ${current.round} 局` : ''}` : '返回当前牌桌';
  d.button({ x, y: rowY, w: panelW, h: 56 }, options.starting ? '正在进入…' : options.hasRoom ? returnLabel : '开好友房',
    enabled ? (options.hasRoom ? options.resume : options.create) : undefined,
    { style: 'gold', icon: options.hasRoom ? 'rotate-ccw' : 'users', featured: true });
  const half = (panelW - gap) / 2;
  d.button({ x, y: rowY + 66, w: half, h: 48 }, '输入房号', enabled ? options.join : undefined, { icon: 'hash', compact: true });
  d.button({ x: x + half + gap, y: rowY + 66, w: half, h: 48 }, '人机练习', enabled && !options.hasRoom ? options.practice : undefined, { icon: 'play', compact: true });
  d.button({ x, y: rowY + 124, w: half, h: 48 }, options.offeredRoom ? `观战 ${options.offeredRoom}` : '观战', enabled ? options.watch : undefined,
    { icon: 'eye', style: options.offeredRoom ? 'gold' : 'quiet', compact: true });
  d.button({ x: x + half + gap, y: rowY + 124, w: half, h: 48 }, '战绩', options.ready ? options.history : undefined, { icon: 'history' });
  if (current?.actions.length && options.hasRoom) d.text('轮到你操作', middle, rowY - 15, 15, ink.gold, 'center');
  if (!options.ready) {
    const status = options.takingOver ? '此账号已在另一台设备在线' :
      options.loginError ?? (options.domainRejected ? '牌桌服务域名校验失败' : '正在登录牌桌服务…');
    if (options.takingOver || options.loginError || options.domainRejected) {
      d.rect(x, rowY + 115, panelW, 100, ink.backdrop, 8);
      d.text(status, middle, rowY + 145, 13, ink.muted, 'center');
      d.button({ x, y: rowY + 165, w: panelW, h: 44 }, options.takingOver ? '接管此账号' : '重试登录',
        options.takingOver ? options.takeOver : options.retry, { style: 'gold' });
    } else d.text(status, middle, rowY + 184, 13, ink.muted, 'center');
  }
}

export function lobby(d: Drawing, { w, top, bottom }: ScreenBounds, s: Snapshot, callbacks: {
  ready?: () => void; share(): void; copy(): void; manage?: () => void; now: number;
  player(seat: Snapshot['players'][number]): void;
}) {
  const mid = w / 2;
  const area = w - 32;
  d.text(s.spectators ? `房号 · ${s.spectators} 人观战` : '房号', mid, top + 18, 14, ink.muted, 'center');
  d.text(s.code, mid - 17, top + 56, 34, ink.cream, 'center', 700);
  d.button({ x: mid + 59, y: top + 35, w: 44, h: 44 }, '', callbacks.copy, { icon: 'copy', compact: true });
  const confirmed = s.players.filter(p => p.online && p.ready).length;
  d.text(`${roundLabel(s.rules)} · ${confirmed}/4 已准备`, mid, top + 93, 14, ink.gold, 'center');
  const y = top + 119;
  const rowH = Math.min(62, (bottom - y - 130) / 4);
  for (const player of s.players) {
    const row = y + player.seat * rowH;
    const own = player.seat === s.you;
    d.panel(16, row, area, rowH - 8, own);
    if (player.profile) avatar(d, player.profile.avatar, 25, row + (rowH - 40) / 2, 32);
    else d.circle(41, row + (rowH - 8) / 2, 15, own ? ink.gold : '#427760');
    const name = profileName(player.profile, player.occupied ? '牌友' : '空座', s.players.filter(p => p.profile?.nickname === player.profile?.nickname).length > 1);
    d.text(`${winds[player.seat]} · ${name}${own ? ' · 我' : ''}`, 68, row + (rowH - 8) / 2 - (s.host === player.seat ? 7 : 0), 15,
      ink.cream, 'left', 600, w - 182);
    if (s.host === player.seat) d.text('房主', 68, row + (rowH - 8) / 2 + 12, 12, ink.gold);
    const reserved = player.reservedUntil ? ` ${Math.max(0, Math.ceil((player.reservedUntil - callbacks.now) / 1000))} 秒` : '';
    const status = !player.occupied ? '等待加入' : !player.online ? `离线${reserved}` : player.ready ? '已准备' : '未准备';
    d.text(status, w - 32, row + (rowH - 8) / 2, 13, player.ready && player.online ? ink.gold : ink.muted, 'right');
    if (player.occupied) d.hit({ x: 16, y: row, w: area, h: rowH - 8 }, () => callbacks.player(player));
  }
  const selfReady = s.you !== null && s.players[s.you].ready;
  d.button({ x: 16, y: bottom - 110, w: area, h: 48 }, '邀请微信好友', callbacks.share, { icon: 'share-2' });
  if (callbacks.manage) d.button({ x: 16, y: bottom - 166, w: area, h: 48 }, '管理房间', callbacks.manage, { icon: 'settings' });
  d.button({ x: 16, y: bottom - 54, w: area, h: 50 }, s.you === null ? '等待补位' : selfReady ? '取消准备' : '准备',
    callbacks.ready, { style: 'gold' });
}

export function settlement(d: Drawing, { w, top, bottom }: ScreenBounds, s: Snapshot, offset: number, again?: () => void,
  links?: { archive?: boolean; match?: () => void; share(): void }) {
  const r = s.result!;
  const mid = w / 2;
  const area = w - 32;
  const limit = bottom - (links ? 122 : 70);
  const points = [0, 0, 0, 0];
  for (const line of r.lines) {
    points[line.from] -= line.points;
    points[line.to] += line.points;
  }
  d.ctx.save();
  d.clip(16, top, area, limit - top);
  let y = top - offset;
  d.rect(mid - 62, y + 5, 124, 48, d.gradient(y + 5, 48, '#9b4937', '#6c332e'), 8, '#d29d68');
  d.text(r.kind === 'draw' ? '流局' : scores[r.kind], mid, y + 29, 28, ink.cream, 'center', 700);
  d.text(`下局 ${winds[r.nextDealer]}家坐庄`, mid, y + 62, 13, ink.muted, 'center');
  y += 86;
  const colW = (area - 8) / 2;
  for (const player of s.players) {
    const x = 16 + (player.seat % 2) * (colW + 8);
    const row = y + Math.floor(player.seat / 2) * 83;
    const profile = s.resultProfiles?.[player.seat];
    const name = profileName(profile, winds[player.seat], Boolean(profile && s.resultProfiles?.filter(p => p?.nickname === profile.nickname).length! > 1));
    d.panel(x, row, colW, 74, player.seat === s.resultYou);
    d.text(player.seat === s.resultYou ? `${name} · 我` : name, x + 10, row + 16, 13, ink.cream);
    d.text(signed(points[player.seat]), x + 10, row + 48, 22, points[player.seat] > 0 ? ink.gold : ink.cream, 'left', 700);
    d.text(`总分 ${s.resultScores?.[player.seat] ?? 0}`, x + colW - 11, row + 51, 13, ink.muted, 'right');
  }
  y += 175;
  if (s.you !== null && s.resultYou === null) {
    d.text(`下局入座 · 起始 ${s.players[s.you].score}`, 18, y + 6, 14, ink.gold);
    y += 28;
  }
  for (const winner of r.winners) {
    const from = r.lines.find(line => line.to === winner.seat && (line.kind === 'discardWin' || line.kind === 'robKong'));
    const name = profileName(s.resultProfiles?.[winner.seat], `${winds[winner.seat]}家`);
    d.text(`${name} · ${winner.shape === 'sevenPairs' ? '七对' : '普通胡'}${from ? ` · 来自${winds[from.from]}家` : ''}`,
      18, y + 9, 15, ink.cream, 'left', 600);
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
    const from = profileName(s.resultProfiles?.[line.from], `${winds[line.from]}家`);
    const to = profileName(s.resultProfiles?.[line.to], `${winds[line.to]}家`);
    d.text(`${from} → ${to}`, mid + 6, y + 17, 13, ink.muted, 'center');
    d.text(`${line.points} 分`, w - 18, y + 17, 13, ink.gold, 'right');
    y += 34;
  }
  d.ctx.restore();
  const missing = s.players.some(player => !player.occupied);
  const label = s.finished ? '返回大厅' : s.you === null ? '等待补位' : missing ? '等待补齐座位' : s.players[s.you].rematch ? '取消续局确认' : '再来一局';
  if (links) {
    const half = (area - 8) / 2;
    const row = bottom - (links.archive ? 54 : 108);
    d.button({ x: 16, y: row, w: half, h: 46 }, '整场明细', links.match, { icon: 'history', compact: true });
    d.button({ x: 24 + half, y: row, w: half, h: 46 }, '分享预览', links.share, { icon: 'share-2', compact: true });
  }
  if (!links?.archive) d.button({ x: 16, y: bottom - 54, w: area, h: 50 }, label, again, { style: 'gold', icon: 'rotate-ccw' });
  return Math.max(0, y + offset - limit);
}

export function leaveDialog(d: Drawing, { width, height }: Viewport, confirm: (() => void) | undefined, cancel: () => void) {
  const w = Math.min(320, width - 32);
  const x = (width - w) / 2;
  const y = (height - 152) / 2;
  const buttonW = (w - 42) / 2;
  d.rect(0, 0, width, height, '#0b1a16c7');
  d.hit({ x: 0, y: 0, w: width, h: height }, () => {});
  d.rect(x, y + 4, w, 152, '#071e1a', 8);
  d.rect(x, y, w, 152, '#204c3f', 8, '#c3a776');
  d.text('确认离桌？', width / 2, y + 33, 20, ink.cream, 'center', 700);
  d.text('座位将交给观众或由人机托管', width / 2, y + 66, 14, ink.muted, 'center');
  d.button({ x: x + 16, y: y + 94, w: buttonW, h: 44 }, '继续打牌', cancel);
  d.button({ x: x + w - 16 - buttonW, y: y + 94, w: buttonW, h: 44 }, '离桌', confirm, { style: 'win' });
}

const explanation = [
  ['牌与开局', '四人使用万、饼、条，共 108 张。', '庄家先出牌，东南西北依次摸打。'],
  ['碰杠与胡牌', '可以碰、杠、胡。胡牌可自摸或点炮。', '多人同时胡优先，碰杠按出牌座次。', '可胡未胡，自己下次摸牌才解除。', '加杠能抢胡。牌墙摸空后流局。'],
  ['计分', '普通胡 1 分，七对 2 分。自摸三家付。', '点炮由放铳者付，同一张可多家胡。', '明杠放杠者付 2 分，暗杠三家各 2 分。', '加杠三家各 1 分。流局保留杠分。'],
  ['轮庄', '庄胡或流局连庄，其余由庄下家坐庄。'],
  ['超时与补位', '好友房出牌 45 秒，响应 12 秒。', '等待时断线保座 90 秒，恢复后需重新确认。', '主动离桌时按在线队列补位，本局分归接手人。'],
  ['解散与结算', '首局前可由房主解散，开局后需全员同意。', '投票 60 秒，拒绝、超时或人员改变会撤销。', '解散保留已结算各局，中止局不入战绩。'],
];

export function rulesSheet(d: Drawing, { width: w, height: h, top, bottom }: Viewport, offset: number, dismiss: () => void) {
  const start = top + 20;
  const end = h - bottom - 16;
  d.rect(0, 0, w, h, '#0b1a16c7');
  d.hit({ x: 0, y: 0, w, h }, dismiss);
  d.panel(16, start, w - 32, end - start, true);
  d.hit({ x: 16, y: start, w: w - 32, h: end - start }, () => {});
  d.text('西安推倒胡规则', 32, start + 31, 21, ink.cream, 'left', 700);
  d.button({ x: w - 70, y: start + 9, w: 44, h: 44 }, '', dismiss, { icon: 'x', compact: true });
  d.ctx.save();
  d.clip(29, start + 60, w - 58, end - start - 75);
  let y = start + 74 - offset;
  for (const [title, ...lines] of explanation) {
    d.text(title, 32, y, 16, ink.gold, 'left', 600);
    y += 27;
    for (const line of lines) {
      d.text(line, 32, y, 15, ink.cream, 'left', 400, w - 64);
      y += 23;
    }
    y += 20;
  }
  d.ctx.restore();
  return Math.max(0, y + offset - end + 15);
}
