import type { MatchRecord, RecordSummary, ServerMessage, Snapshot } from '../shared/protocol.ts';
import { profileName } from './account-screens.ts';
import { Drawing, ink } from './draw.ts';
import { roundLabel } from './room-screens.ts';
import type { ScreenBounds } from './screens.ts';

export type HistoryPage = Extract<ServerMessage, { type: 'history' }>;
export type ArchivedRound = Extract<ServerMessage, { type: 'record' }>;
export type MatchPage = Extract<ServerMessage, { type: 'match' }>;
export type Mode = 'friends' | 'practice';
const labels = { friends: '好友房', practice: '人机练习' } as const;
export const resultLabels = { selfDraw: '自摸', discardWin: '点炮', robKong: '抢杠胡', draw: '流局' };
const signed = (n: number) => n > 0 ? `+${n}` : String(n);
const dateLabel = (ms: number) => {
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

export function historyScreen(d: Drawing, { w, top, bottom }: ScreenBounds, options: {
  mode: Mode; data?: HistoryPage; offset: number; busy: boolean; error?: string;
  select(mode: Mode): void; detail(id: string): void; more(): void; retry(): void;
}) {
  const half = (w - 40) / 2;
  (Object.keys(labels) as Mode[]).forEach((mode, i) => d.button(
    { x: 16 + i * (half + 8), y: top, w: half, h: 46 }, labels[mode],
    () => options.select(mode), { style: mode === options.mode ? 'gold' : 'quiet' }));
  const stats = options.data?.stats[options.mode];
  if (stats) {
    const rate = stats.count ? `${Math.round(100 * stats.wins / stats.count)}%` : '—';
    const values = [[String(stats.count), '参与局数'], [rate, '胡牌率'], [String(stats.selfDraws), '自摸'], [signed(stats.points), '累计得失']];
    values.forEach(([value, label], i) => {
      const x = 16 + (w - 32) * (i + 0.5) / values.length;
      d.text(value, x, top + 77, 20, ink.gold, 'center', 700);
      d.text(label, x, top + 103, 13, ink.muted, 'center');
    });
  }
  const start = top + 128;
  const limit = bottom - 64;
  const records = options.data?.records ?? [];
  if (!records.length) {
    d.text(options.busy ? '正在加载战绩…' : options.error ?? '暂无战绩', w / 2, start + 55, 16, ink.muted, 'center');
  }
  d.ctx.save();
  d.clip(16, start, w - 32, limit - start);
  for (const [i, record] of records.entries()) {
    const y = start + i * 65 - options.offset;
    if (y + 59 <= start || y >= limit) continue;
    d.rect(16, y, w - 32, 59, '#205044', 8);
    d.text(`第 ${record.round} 局 · ${resultLabels[record.kind]}${record.replacement ? ' · 补位' : ''}`, 27, y + 18, 15);
    d.text(`${dateLabel(record.at)} · ${record.code}`, 27, y + 41, 13, ink.muted);
    d.text(signed(record.points), w - 50, y + 24, 19, record.points > 0 ? ink.gold : ink.cream, 'right', 700);
    d.icon('chevron-right', w - 41, y + 17, 18);
    const hitY = Math.max(y, start);
    d.hit({ x: 16, y: hitY, w: w - 32, h: Math.min(y + 59, limit) - hitY }, () => options.detail(record.id));
  }
  d.ctx.restore();
  if (options.error) d.button({ x: 16, y: bottom - 53, w: w - 32, h: 46 }, '重试加载', options.retry, { icon: 'rotate-ccw' });
  else if (options.data?.cursor) d.button({ x: 16, y: bottom - 53, w: w - 32, h: 46 }, options.busy ? '正在加载…' : '加载更多',
    options.busy ? undefined : options.more, { icon: 'plus' });
  return Math.max(0, start + records.length * 65 - limit);
}

export function archivedSnapshot(message: ArchivedRound): Snapshot {
  const r = message.record;
  return {
    code: r.code, instanceId: r.matchId, revision: 0, mode: r.mode, stage: 'result', you: null,
    round: r.round, dealer: r.dealer, step: 0, players: r.participants.map(p => ({
      seat: p.seat, occupied: true, bot: p.bot, covering: p.covering, ready: false, online: false,
      rematch: false, score: p.score, handSize: 0, river: [], melds: [],
    })),
    hand: [], tilesLeft: 0, actions: [], result: r.result, rules: r.rules, resultYou: message.you,
    resultScores: r.participants.map(p => p.score),
    resultProfiles: r.participants.map(p => p.profile),
    resultParticipants: r.participants,
  };
}

export function matchScreen(d: Drawing, { w, top, bottom }: ScreenBounds, match: MatchRecord,
  rounds: MatchPage['rounds'], offset: number, actions: { detail(id: string): void; share(): void; restart?: () => void }) {
  const state = match.end === 'complete' ? '整场完成' : match.end === 'dismissed' ? '已解散' : match.end ? '已结束' : '进行中';
  d.text(state, 17, top + 21, 24, ink.cream, 'left', 700);
  d.text(`${match.code} · 已结算 ${match.completed} 局 · ${roundLabel(match.rules)}`, 18, top + 53, 14, ink.muted);
  const start = top + 77;
  const stop = bottom - (actions.restart ? 109 : 57);
  d.ctx.save();
  d.clip(16, start, w - 32, stop - start);
  let y = start - offset;
  for (const person of match.participants) {
    d.rect(16, y, w - 32, 53, '#205044', 8);
    d.text(profileName(person.profile, person.label, true), 26, y + 15, 15);
    d.text(`${person.rounds} 局${person.entries > 1 ? ` · ${person.entries} 次入座` : ''}`, 26, y + 36, 12, ink.muted);
    d.text(signed(person.points), w - 30, y + 27, 20, person.points > 0 ? ink.gold : ink.cream, 'right', 700);
    y += 60;
  }
  if (rounds.length) y += 10;
  for (const round of rounds) {
    d.rect(16, y, w - 32, 46, '#173f34', 8);
    d.text(`第 ${round.round} 局 · ${dateLabel(round.at)}`, 27, y + 23, 14);
    if (round.points !== undefined) {
      d.text(signed(round.points), w - 45, y + 23, 14, ink.gold, 'right');
      d.icon('chevron-right', w - 38, y + 14, 18);
      const hitY = Math.max(start, y);
      const hitHeight = Math.min(stop, y + 46) - hitY;
      if (hitHeight > 0) d.hit({ x: 16, y: hitY, w: w - 32, h: hitHeight }, () => actions.detail(round.id));
    }
    y += 54;
  }
  d.ctx.restore();
  d.button({ x: 16, y: bottom - (actions.restart ? 105 : 53), w: w - 32, h: 46 }, '分享预览', actions.share, { icon: 'share-2' });
  if (actions.restart) d.button({ x: 16, y: bottom - 53, w: w - 32, h: 46 }, '再开同规则房', actions.restart, { style: 'gold', icon: 'users' });
  return Math.max(0, y + offset - stop);
}
