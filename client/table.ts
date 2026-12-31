import { winds, type AvailableAction, type Seat, type Snapshot, type Tile } from '../shared/protocol.ts';
import { Drawing, ink, tileName } from './draw.ts';

type TableOptions = {
  snapshot: Snapshot; width: number; top: number; bottom: number; remaining?: number;
  selected: number; busy: boolean; onTile: (index: number, tile: Tile) => void;
  onAction: (action: Exclude<AvailableAction, { kind: 'discard' }>) => void;
};
type Player = Snapshot['players'][number];
const relative = (snapshot: Snapshot, distance: number) => snapshot.players[(snapshot.you + distance) % 4];

function playerLabel(d: Drawing, player: Player, x: number, y: number, snapshot: Snapshot, maxWidth: number) {
  const current = snapshot.active === player.seat || snapshot.pending?.from === player.seat;
  d.rect(x, y, maxWidth, 32, current ? '#387b63' : '#17473b', 8, current ? ink.gold : '#3d755e');
  d.circle(x + 16, y + 16, 10, current ? ink.gold : '#326350');
  d.text(winds[player.seat], x + 16, y + 16, 12, current ? ink.dark : ink.cream, 'center', 700);
  d.text(player.seat === snapshot.you ? '我' : player.bot ? '人机' : '牌友', x + 31, y + 16, 12);
  if (!player.online) d.text('离线', x + maxWidth - 9, y + 16, 10, ink.muted, 'right');
  else d.text(player.seat === snapshot.dealer ? '庄' : String(player.score), x + maxWidth - 9, y + 16, 11, ink.gold, 'right');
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
  const tileW = Math.min(29, (tableW - 19) / 14);
  const tileH = Math.round(tileW * 1.56);
  const handY = bottom - tileH - 15;
  const trayY = handY - 58;
  const tableBottom = trayY - 12;
  const tableH = tableBottom - top;
  const felt = d.ctx.createLinearGradient(0, top, w, tableBottom);
  felt.addColorStop(0, '#286b56');
  felt.addColorStop(1, '#17493d');
  d.rect(16, top, tableW, tableH, felt, 8, '#7ba388');
  d.rect(22, top + 6, tableW - 12, tableH - 12, '#ffffff04', 6, '#ffffff1c');
  const sideW = 80;
  playerLabel(d, opposite, mid - 48, top + 15, s, 96);
  const labelY = top + Math.round(tableH * 0.33);
  playerLabel(d, left, 27, labelY, s, sideW);
  playerLabel(d, right, w - 27 - sideW, labelY, s, sideW);
  playerLabel(d, you, mid - 48, tableBottom - 42, s, 96);

  const backW = 8;
  const backCount = opposite.handSize;
  for (let i = 0; i < backCount; i += 1) {
    d.tile(mid - backCount * 4.5 + i * 9, top + 54, backW, 13);
  }
  opponentMelds(d, opposite, mid - 100, top + 71, 200, false);
  river(d, opposite, s, mid - 102, top + 94, 204, tableH * 0.24 - 12, 9, true);
  for (const [player, x] of [[left, 29], [right, w - 29 - 65]] as const) {
    for (let i = 0; i < player.handSize; i += 1) {
      d.rect(x + 4 + i * 4.1, labelY + 37, 3.4, 11, '#77a98b', 1);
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

  const turnText = busy ? '正在提交…' : canDiscard ? selected >= 0 ? '再点一次出牌' : '轮到你出牌'
    : controls.length ? s.pending?.kind === 'addedKong' ? '可抢杠' : '请选择操作'
      : s.pending ? '等待响应' : s.active === undefined ? '等待发牌' : `${winds[s.active]}家出牌`;
  if (controls.length === 0) {
    d.text(turnText, mid, trayY + 21, 15, canDiscard ? ink.gold : ink.muted, 'center', 600);
  } else {
    const gap = 6;
    const buttonW = Math.min(112, (tableW - gap * (controls.length - 1)) / controls.length);
    const x = mid - (buttonW * controls.length + gap * (controls.length - 1)) / 2;
    controls.forEach((action, i) => {
      d.button({ x: x + i * (buttonW + gap), y: trayY, w: buttonW, h: 42 }, moveLabel(action),
        busy ? undefined : () => options.onAction(action), {
          style: action.kind === 'win' ? 'win' : action.kind === 'pass' ? 'quiet' : 'gold',
          compact: true,
        });
    });
  }
  if (remaining !== undefined) {
    d.text(`${Math.ceil(remaining / 1000)}秒`, w - 17, trayY - 1 - (controls.length ? 15 : 0), 12, ink.gold, 'right', 600);
  }

  const stride = tileW + 1;
  const split = s.drawn === undefined ? 0 : 6;
  const startX = mid - (all.length * stride + split - 1) / 2;
  all.forEach((tile, i) => {
    const x = startX + i * stride + (i === s.hand.length ? split : 0);
    const raised = selected === i && canDiscard;
    d.tile(x, handY - (raised ? 8 : 0), tileW, tileH, tile, raised);
    if (canDiscard && !busy) d.hit({ x, y: handY - 9, w: stride, h: tileH + 18 }, () => options.onTile(i, tile));
  });
}
