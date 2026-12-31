import { roundCounts, winds, type RoomRules, type Snapshot } from '../shared/protocol.ts';
import { Drawing, ink } from './draw.ts';
import type { Viewport } from './platform.ts';
import type { ScreenBounds } from './screens.ts';

export const roundLabel = (rules?: RoomRules) => rules?.rounds ? `${rules.rounds} 局` : '不限局数';

export function roomEditor(d: Drawing, { w, top, bottom }: ScreenBounds, draft: RoomRules,
  update: (rules: RoomRules) => void, submit: (() => void) | undefined, editing: boolean) {
  d.text('西安推倒胡', 18, top + 21, 23, ink.cream, 'left', 700);
  d.text('四人好友房 · 出牌 45 秒 · 响应 12 秒', 18, top + 59, 15, ink.muted);
  d.text('自摸三家付分 · 点炮由放铳者付分', 18, top + 88, 15, ink.muted);
  d.text('局数', 18, top + 144, 16);
  const width = (w - 40) / 2;
  roundCounts.forEach((rounds, i) => {
    d.button({ x: 16 + (i % 2) * (width + 8), y: top + 168 + Math.floor(i / 2) * 56, w: width, h: 48 },
      roundLabel({ ...draft, rounds }), () => update({ ...draft, rounds }), { style: rounds === draft.rounds ? 'gold' : 'quiet' });
  });
  d.button({ x: 16, y: top + 302, w: w - 32, h: 48 }, `听牌辅助  ${draft.hints ? '开启' : '关闭'}`,
    () => update({ ...draft, hints: !draft.hints }), { icon: 'eye' });
  if (editing) d.text('房规变更后需要重新准备。', 18, top + 375, 14, ink.muted);
  d.button({ x: 16, y: bottom - 54, w: w - 32, h: 50 }, editing ? '保存房规' : '创建好友房', submit, { style: 'gold', icon: 'users' });
}

export function confirmPanel(d: Drawing, { width, height }: Viewport, title: string, words: string[],
  buttons: { label: string; click?: () => void; style?: 'gold' | 'quiet' | 'win' }[]) {
  const w = Math.min(width - 32, 390);
  const x = (width - w) / 2;
  const h = 115 + words.length * 25;
  const y = (height - h) / 2;
  d.rect(0, 0, width, height, '#081f1ad8');
  d.hit({ x: 0, y: 0, w: width, h: height }, () => {});
  d.rect(x, y, w, h, '#224b3e', 8, '#9ca88b');
  d.text(title, width / 2, y + 30, 21, ink.cream, 'center', 700);
  words.forEach((line, index) => d.text(line, width / 2, y + 62 + index * 25, 14, ink.muted, 'center'));
  const buttonW = (w - 32 - (buttons.length - 1) * 8) / buttons.length;
  buttons.forEach(({ label, click, style }, i) =>
    d.button({ x: x + 16 + i * (buttonW + 8), y: y + h - 63, w: buttonW, h: 46 }, label, click, { style, compact: buttons.length > 2 }));
}

export function voteStrip(d: Drawing, { w, top }: ScreenBounds, s: Snapshot, now: number,
  choose: (value: boolean) => void, busy: boolean) {
  const vote = s.vote!;
  const until = Math.max(0, Math.ceil((vote.until - now) / 1000));
  const canVote = s.you !== null && vote.seats.includes(s.you) && !vote.agreed.includes(s.you);
  d.rect(16, top, w - 32, 52, '#553e31', 8);
  d.text(`解散 ${vote.agreed.length}/${vote.seats.length} · ${until} 秒`, 27, top + 26, 15, ink.cream, 'left', 700);
  if (canVote) {
    d.button({ x: w - 162, y: top + 4, w: 66, h: 44 }, '拒绝', busy ? undefined : () => choose(false), { compact: true });
    d.button({ x: w - 88, y: top + 4, w: 66, h: 44 }, '同意', busy ? undefined : () => choose(true), { compact: true, style: 'win' });
  } else d.text(vote.agreed.map(seat => winds[seat]).join('、'), w - 27, top + 26, 14, ink.muted, 'right');
}
