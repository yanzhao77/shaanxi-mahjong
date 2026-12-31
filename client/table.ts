import { winds, type AvailableAction, type Snapshot, type Tile } from '../shared/protocol.ts';
import { Drawing, ink, tileName } from './draw.ts';
import { profileName, type Settings } from './account-screens.ts';

type TableOptions = {
  snapshot: Snapshot; width: number; top: number; bottom: number; remaining?: number;
  selected: number; busy: boolean; onTile: (index: number, tile: Tile) => void;
  settings: Settings;
  notice?: { label: string; until: number; animate: boolean };
  chat?: string;
  now: number;
  onPlayer: (player: Snapshot['players'][number]) => void;
  onAction: (action: Exclude<AvailableAction, { kind: 'discard' }>) => void;
};
type Player = Snapshot['players'][number];
const relative = (snapshot: Snapshot, distance: number) => snapshot.players[((snapshot.you ?? 0) + distance) % 4];

function playerLabel(d: Drawing, player: Player, x: number, y: number, snapshot: Snapshot, maxWidth: number, click: () => void) {
  const current = snapshot.active === player.seat || snapshot.pending?.from === player.seat;
  d.rect(x, y, maxWidth, 42, current ? '#387b63' : '#17473b', 8, current ? ink.gold : '#3d755e');
  d.circle(x + 15, y + 14, 9, current ? ink.gold : '#326350');
  d.text(winds[player.seat], x + 15, y + 14, 11, current ? ink.dark : ink.cream, 'center', 700);
  const name = profileName(player.profile, player.seat === snapshot.you ? '我' : player.covering ? '托管' : player.bot ? '人机' : '牌友');
  d.text(name.length > 5 ? `${name.slice(0, 4)}…` : name, x + 29, y + 14, 12);
  const status = !player.online ? '离线' : player.trustee || player.covering ? '托管' : player.seat === snapshot.dealer ? '庄' : '';
  d.text(status, x + 9, y + 31, 11, ink.muted);
  d.text(String(player.score), x + maxWidth - 8, y + 31, 12, ink.gold, 'right');
  d.hit({ x, y, w: maxWidth, h: 44 }, click);
}

function visibleMelds(player: Player) {
  return player.melds.map(meld => Array<Tile | undefined>(meld.kind === 'pung' ? 3 : 4).fill(meld.tile));
}

function opponentMelds(d: Drawing, player: Player, x: number, y: number, width: number, vertical: boolean) {
  const melds = visibleMelds(player);
  if (!melds.length) return;
  const tileW = vertical ? Math.min(13, (width - 5) / 4) : 12;
  const groupW = tileW * 4 + 3;
  melds.forEach((group, index) => group.forEach((tile, i) => {
    const left = vertical ? x : x + (width - melds.length * groupW) / 2 + index * groupW;
    d.tile(left + i * (tileW + 1), y + (vertical ? index * 20 : 0), tileW, 18, tile);
  }));
}

function river(d: Drawing, player: Player, snapshot: Snapshot, x: number, y: number, width: number, height: number, cols: number, center: boolean) {
  const hasLast = snapshot.lastDiscard?.from === player.seat;
  const rows = Math.max(1, Math.ceil(player.river.length / cols));
  const w = Math.min(20, (width - cols + 1) / cols, (height - rows + 1) / (rows * 1.36));
  const h = w * 1.36;
  if (w < 3) return;
  player.river.forEach((tile, index) => {
    const column = index % cols;
    const row = Math.floor(index / cols);
    const count = Math.min(cols, player.river.length - row * cols);
    const start = center ? x + (width - count * (w + 1) + 1) / 2 : x + (width - cols * (w + 1) + 1) / 2;
    const left = start + column * (w + 1);
    const top = y + row * (h + 1);
    d.tile(left, top, w, h, tile);
    if (hasLast && index === player.river.length - 1) d.circle(left + w / 2, top - 2, 2.3, ink.gold);
  });
}

function moveLabel(action: Exclude<AvailableAction, { kind: 'discard' }>) {
  switch (action.kind) {
    case 'win': return '胡';
    case 'pung': return '碰';
    case 'pass': return '过';
    case 'exposedKong': return '杠';
    case 'concealedKong': return `暗杠 ${tileName(action.tile)}`;
    case 'addedKong': return `加杠 ${tileName(action.tile)}`;
  }
}

export function gameTable(d: Drawing, options: TableOptions) {
  const { snapshot: s, width: w, top, bottom, selected, busy, remaining } = options;
  const tableW = w - 32;
  const mid = w / 2;
  const you = relative(s, 0), right = relative(s, 1), opposite = relative(s, 2), left = relative(s, 3);
  const canDiscard = s.actions.some(action => action.kind === 'discard');
  const controls = s.actions.filter(action => action.kind !== 'discard');
  const all = [...s.hand, ...(s.drawn === undefined ? [] : [s.drawn])];
  const tileW = Math.min(options.settings.largeTiles ? 32 : 29, (tableW - (options.settings.largeTiles ? 2 : 19)) / 14);
  const tileH = Math.round(tileW * 1.56);
  const handY = bottom - tileH - 15;
  const controlRows = Math.max(1, Math.ceil(controls.length / 3));
  const trayY = handY - 58 - (controlRows - 1) * 51;
  const tableBottom = trayY - 12;
  const tableH = tableBottom - top;
  const felt = d.ctx.createLinearGradient(0, top, w, tableBottom);
  felt.addColorStop(0, '#286b56');
  felt.addColorStop(1, '#17493d');
  d.rect(16, top, tableW, tableH, felt, 8, '#7ba388');
  d.rect(22, top + 6, tableW - 12, tableH - 12, '#ffffff04', 6, '#ffffff1c');
  const sideW = 93;
  const labelY = top + Math.round(tableH * 0.32);
  const labels = [[opposite, mid - 53, top + 8, 106], [left, 25, labelY, sideW],
    [right, w - 25 - sideW, labelY, sideW], [you, mid - 53, tableBottom - 46, 106]] as const;
  for (const [player, x, y, width] of labels) playerLabel(d, player, x, y, s, width, () => options.onPlayer(player));

  const backW = 8;
  const backCount = opposite.handSize;
  for (let i = 0; i < backCount; i += 1) {
    d.tile(mid - backCount * 4.5 + i * 9, top + 54, backW, 13);
  }
  opponentMelds(d, opposite, mid - 100, top + 71, 200, false);
  river(d, opposite, s, mid - 102, top + 94, 204, tableH * 0.24 - 12, 9, true);
  for (const [player, x] of [[left, 29], [right, w - 29 - 65]] as const) {
    for (let i = 0; i < player.handSize; i += 1) {
      d.rect(x + 4 + i * 4.1, labelY + 46, 3.4, 8, '#77a98b', 1);
    }
    opponentMelds(d, player, x + 7, labelY + 53, 64, true);
    river(d, player, s, x, labelY + 55 + player.melds.length * 20, 66,
      Math.max(30, tableBottom - labelY - player.melds.length * 20 - 65), 3, false);
  }
  river(d, you, s, mid - 93, tableBottom - 121, 186, 55, 9, true);
  opponentMelds(d, you, mid - 104, tableBottom - 63, 208, false);

  const statusY = top + Math.round(tableH * 0.49);
  const pendingTile = s.pending?.tile ?? s.lastDiscard?.tile;
  const statusW = Math.min(150, w - 222);
  d.rect(mid - statusW / 2, statusY - 16, statusW, 76, '#195143', 8, '#52826a');
  d.text(`余 ${s.tilesLeft} 张`, mid, statusY, 13, ink.muted, 'center');
  if (pendingTile !== undefined) d.tile(mid - 13, statusY + 13, 26, 38, pendingTile, Boolean(s.pending));
  else d.text(winds[s.dealer] + '家坐庄', mid, statusY + 30, 15, ink.cream, 'center', 600);
  if (options.notice) {
    const shift = options.notice.animate ? Math.max(0, (options.notice.until - options.now - 620) / 16) : 0;
    const y = statusY + 80 + shift;
    d.rect(mid - 80, y - 14, 160, 28, '#173b30', 7, '#b68f63');
    d.text(options.notice.label, mid, y, 14, ink.gold, 'center', 700);
  }
  if (options.chat) d.text(options.chat, mid, top + 91, 14, ink.cream, 'center', 700);

  const hints = options.settings.hints ? s.hints?.options.find(option => option.discard === all[selected]) : undefined;
  const turnText = busy ? '正在同步…' : you.trustee && s.you !== null ? '托管中' : canDiscard ? selected >= 0 && options.settings.confirmPrompt ? '再点一次出牌' : '轮到你出牌'
    : controls.length ? s.pending?.kind === 'addedKong' ? '可抢杠' : '请选择操作'
      : s.pending ? '等待响应' : s.active === undefined ? '等待发牌' : `${winds[s.active]}家出牌`;
  if (controls.length === 0) {
    d.text(turnText, mid, trayY + 21, 15, canDiscard ? ink.gold : ink.muted, 'center', 600);
  } else {
    const gap = 6;
    controls.forEach((action, i) => {
      const row = Math.floor(i / 3);
      const length = Math.min(3, controls.length - row * 3);
      const width = Math.min(112, (tableW - gap * (length - 1)) / length);
      const x = mid - (width * length + gap * (length - 1)) / 2;
      d.button({ x: x + (i % 3) * (width + gap), y: trayY + row * 51, w: width, h: 44 }, moveLabel(action),
        busy ? undefined : () => options.onAction(action), {
          style: action.kind === 'win' ? 'win' : action.kind === 'pass' ? 'quiet' : 'gold',
          compact: true,
        });
    });
  }
  if (remaining !== undefined) {
    const urgent = remaining <= 5000;
    d.text(`${Math.ceil(remaining / 1000)} 秒`, w - 19, trayY - 10, 16, urgent ? '#FFA28A' : ink.gold, 'right', 700);
  }
  if (hints?.wins.length || (options.settings.hints && s.hints?.passed)) {
    const label = s.hints?.passed ? '过胡期间仅能自摸' : '可胡张数上限';
    const summary = hints?.wins.slice(0, 6).map(({ tile, max }) => `${tileName(tile)} ×${max}`).join('  ');
    d.text(label, 18, trayY - 25, 13, ink.gold);
    if (summary) d.text(summary, 18, trayY - 8, 12, ink.cream);
  }

  const stride = tileW + 1;
  const split = s.drawn === undefined ? 0 : 6;
  const count = s.you === null ? you.handSize : all.length;
  const startX = mid - (count * stride + split - 1) / 2;
  if (s.you === null) {
    for (let i = 0; i < count; i += 1) d.tile(startX + i * stride, handY, tileW, tileH);
  }
  all.forEach((tile, i) => {
    const x = startX + i * stride + (i === s.hand.length ? split : 0);
    const raised = selected === i && canDiscard;
    d.tile(x, handY - (raised ? 9 : 0), tileW, tileH, tile, raised);
    const hitLeft = x - (i === s.hand.length && split ? split / 2 : 0);
    const hitWidth = stride + ((i === s.hand.length - 1 || i === s.hand.length) ? split / 2 : 0);
    if (canDiscard && !busy) d.hit({ x: hitLeft, y: handY - 14, w: hitWidth, h: tileH + 26 }, () => options.onTile(i, tile));
  });
}
