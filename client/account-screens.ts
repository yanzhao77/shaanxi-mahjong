import { avatarCount, feedbackKinds, nicknames, type Profile } from '../shared/protocol.ts';
import { Drawing, ink } from './draw.ts';
import type { ScreenBounds } from './screens.ts';

export const settingLabels = {
  sound: '牌桌音效', voice: '普通话报牌', dialect: '陕西方言报牌', vibration: '触感反馈', reducedMotion: '减少动效',
  largeTiles: '放大牌面', confirmPrompt: '出牌确认提示', messages: '接收快捷消息', hints: '显示听牌辅助',
};
export type Settings = Record<keyof typeof settingLabels, boolean>;
export const defaultSettings: Settings = {
  sound: true, voice: false, dialect: false, vibration: true, reducedMotion: false,
  largeTiles: false, confirmPrompt: true, messages: true, hints: true,
};

const palettes = [
  ['#A03C2B', '#FFE2AA'], ['#235B52', '#CCE3BD'], ['#314F72', '#DCE7EE'],
  ['#896132', '#FFEDBF'], ['#624563', '#F3CEE1'], ['#2E6865', '#CFEBE7'],
] as const;

export function avatar(d: Drawing, index: number, x: number, y: number, size: number) {
  const [bg, fg] = palettes[index] ?? palettes[0];
  const ctx = d.ctx;
  d.rect(x, y, size, size, d.gradient(y, size, bg, '#1a3933'), 8, '#edc684');
  ctx.save();
  ctx.translate(x + size / 2, y + size / 2);
  ctx.scale(size / 40, size / 40);
  d.circle(5, -7, 5, fg);
  ctx.beginPath();
  ctx.moveTo(-16, 10);
  ctx.lineTo(-9, -5 + index);
  ctx.lineTo(-4, 1);
  ctx.lineTo(7, -1 - index);
  ctx.lineTo(16, 10);
  ctx.closePath();
  ctx.fillStyle = fg;
  ctx.fill();
  d.rect(-15, 11, 30, 3, bg, 1);
  d.rect(-12, 15, 24, 1, fg);
  ctx.restore();
}

export function profileName(profile: Profile | undefined, fallback: string, disambiguate = false) {
  if (!profile) return fallback;
  const name = nicknames[profile.nickname] ?? fallback;
  return disambiguate ? `${name} · ${profile.gameId.slice(-3)}` : name;
}

export function landmark(d: Drawing, w: number, y: number, h: number) {
  const { ctx } = d;
  const sky = ctx.createLinearGradient(0, y, 0, y + h);
  sky.addColorStop(0, '#244842');
  sky.addColorStop(.28, '#50655b');
  sky.addColorStop(.59, '#bd8060');
  sky.addColorStop(1, '#183d31');
  ctx.save();
  d.clip(0, y, w, h + 20);
  d.rect(0, y, w, h + 20, sky);
  ctx.translate(w / 2, y + h * 0.57);
  const scale = Math.min(w / 380, h / 265);
  ctx.scale(scale, scale);
  const sun = ctx.createRadialGradient(104, -29, 0, 104, -29, 86);
  sun.addColorStop(0, '#ffe4a8b8');
  sun.addColorStop(.58, '#f5bc7944');
  sun.addColorStop(1, '#f5bc7900');
  d.rect(18, -115, 172, 172, sun);
  d.circle(104, -29, 32, '#f9c989');
  for (const [x, cloudY, length] of [[-162, -65, 113], [-178, -50, 94], [67, -68, 110], [112, -47, 92]]) {
    d.rect(x, cloudY, length, 1.3, '#ffe6a55f', 1);
    d.rect(x + 14, cloudY + 4, length * .6, 1, '#ffe6a53d', 1);
  }
  const ridges = [
    [34, '#897967', '#8c8e7b', [12, 49, 33, 76, 57, 31, 54, 87, 49, 52, 12]],
    [56, '#4b655c', '#627767', [31, 59, 75, 31, 51, 79, 54, 33, 58, 42, 24]],
    [62, '#35584c', '#57745e', [4, 32, 42, 57, 33, 42, 52, 25, 39, 51, 13]],
  ] as const;
  for (const [base, color, light, peaks] of ridges) {
    ctx.beginPath();
    ctx.moveTo(-225, base);
    for (const [i, height] of peaks.entries()) {
      const x = -225 + i * 45;
      ctx.lineTo(x - 9, base - height * .81);
      ctx.lineTo(x, base - height);
    }
    ctx.lineTo(230, 162);
    ctx.lineTo(-230, 162);
    ctx.closePath();
    ctx.fillStyle = d.gradient(base - 82, 126, color, light);
    ctx.fill();
    for (const [i, height] of peaks.entries()) d.rect(-225 + i * 45, base - height + 9, 20 + (i % 3) * 8, 1,
      '#c4b69e2a', 1);
  }
  d.rect(-224, 51, 448, 78, d.gradient(51, 78, '#7f8064', '#264a3d'));
  for (let x = -217; x <= 217; x += 18) d.rect(x, 44, 11, 9, '#88846a', 1);
  for (let row = 0; row < 7; row++) {
    d.rect(-222, 54 + row * 9, 444, 1, '#243d3152');
    for (let x = -218 + (row % 2) * 12; x < 221; x += 24) d.rect(x, 55 + row * 9, 1, 8, '#213a303e');
  }
  d.rect(-111, 30, 222, 78, d.gradient(30, 78, '#b28862', '#55584a'), 1, '#bca279');
  d.rect(-34, 51, 68, 72, '#4a4032', 31, '#b59b75');
  d.rect(-24, 56, 48, 73, '#23392e', 25, '#937652');
  d.rect(-114, 33, 228, 4, '#edcd8a');
  for (const [level, width] of [[3, 177], [-24, 146], [-49, 112]]) {
    const left = -width / 2;
    d.rect(left + 12, level, width - 24, 29, d.gradient(level, 29, '#984936', '#5c352d'), 0, '#b16e48');
    for (let x = left + 17; x < -left - 15; x += 11) {
      d.rect(x, level + 6, 7, 16, '#d6b578', 1);
      d.rect(x + 3, level + 6, 1, 16, '#624136');
      d.rect(x, level + 13, 7, 1, '#624136');
    }
    ctx.beginPath();
    ctx.moveTo(left - 11, level - 3);
    ctx.quadraticCurveTo(left * .6, level, left * .41, level - 19);
    ctx.lineTo(-left * .41, level - 19);
    ctx.quadraticCurveTo(-left * .6, level, -left + 11, level - 3);
    ctx.quadraticCurveTo(-left + 8, level + 6, -left * .65, level + 5);
    ctx.lineTo(left * .65, level + 5);
    ctx.quadraticCurveTo(left - 8, level + 6, left - 11, level - 3);
    ctx.closePath();
    ctx.fillStyle = d.gradient(level - 19, 25, '#376958', '#153a32');
    ctx.fill();
    ctx.strokeStyle = '#a77e50';
    ctx.lineWidth = 1.25;
    ctx.stroke();
    for (let i = -7; i <= 7; i++) {
      ctx.beginPath();
      ctx.moveTo(i * width / 42, level - 17);
      ctx.quadraticCurveTo(i * width / 27, level - 2, i * width / 17, level + 2);
      ctx.strokeStyle = '#a4be9a66';
      ctx.lineWidth = .7;
      ctx.stroke();
    }
    d.rect(left * .42, level - 21, width * .42, 2, '#d9ab66', 1);
  }
  d.rect(-3, -78, 6, 8, '#dfb572', 2);
  const foreground = d.gradient(63, 95, '#183e3200', '#16382f');
  d.rect(-260, 63, 520, 95, foreground);
  for (const [x, dy, angle, tile] of [[-41, 93, -0.24, 0], [0, 85, -0.02, 13], [41, 93, 0.24, 23]]) {
    ctx.save();
    ctx.translate(x, dy);
    ctx.rotate(angle);
    d.tile(-18, -26, 36, 52, tile);
    ctx.restore();
  }
  ctx.restore();
  d.rect(0, y, w, 15, d.gradient(y, 15, '#22463a', '#22463a00'));
  d.rect(0, y + h - 15, w, 35, d.gradient(y + h - 15, 35, '#173b3200', '#173b32'));
}

export function accountPage(d: Drawing, bounds: ScreenBounds, profile: Profile, actions: {
  copy(): void; edit(): void; history(): void; settings(): void; help(): void; privacy(): void; feedback(): void;
}) {
  const { w, top } = bounds;
  d.panel(16, top, w - 32, 91, true);
  avatar(d, profile.avatar, 22, top + 12, 66);
  d.text(profileName(profile, '牌友'), 104, top + 32, 23, ink.cream, 'left', 700);
  d.text(`游戏 ID ${profile.gameId}`, 104, top + 60, 14, ink.muted, 'left', 400, w - 172);
  d.button({ x: w - 60, y: top + 37, w: 44, h: 44 }, '', actions.copy, { icon: 'copy' });
  const buttons = [
    ['编辑资料', actions.edit, 'user-round'], ['战绩和统计', actions.history, 'history'],
    ['设置', actions.settings, 'settings'], ['规则与帮助', actions.help, 'book-open'],
    ['隐私与账号', actions.privacy, 'shield'], ['提交反馈', actions.feedback, 'message-square'],
  ] as const;
  buttons.forEach(([label, click, icon], i) => d.button({ x: 16, y: top + 103 + i * 54, w: w - 32, h: 46 }, label, click, { icon }));
}

export function profilePage(d: Drawing, { w, top, bottom }: ScreenBounds, draft: Profile,
  update: (field: 'nickname' | 'avatar', value: number) => void, save?: () => void) {
  avatar(d, draft.avatar, (w - 76) / 2, top + 8, 76);
  d.text(profileName(draft, '牌友'), w / 2, top + 117, 20, ink.cream, 'center', 700);
  d.text('头像', 19, top + 163, 15);
  const gap = 8;
  const size = Math.min(54, (w - 32 - gap * (avatarCount - 1)) / avatarCount);
  const left = (w - (size + gap) * avatarCount + gap) / 2;
  for (let i = 0; i < avatarCount; i += 1) {
    const x = left + (size + gap) * i;
    if (draft.avatar === i) d.rect(x - 2, top + 182, size + 4, size + 4, ink.gold, 8);
    avatar(d, i, x, top + 184, size);
    d.hit({ x, y: top + 184, w: size, h: size }, () => update('avatar', i));
  }
  d.text('昵称', 19, top + 265, 15);
  const width = (w - 40) / 2;
  nicknames.forEach((label, i) => {
    d.button({ x: 16 + (i % 2) * (width + 8), y: top + 284 + Math.floor(i / 2) * 54, w: width, h: 46 },
      label, () => update('nickname', i), { style: draft.nickname === i ? 'gold' : 'quiet' });
  });
  d.button({ x: 16, y: bottom - 54, w: w - 32, h: 50 }, '保存资料', save, { style: 'gold', icon: 'check' });
}

export function settingsPage(d: Drawing, { w, top }: ScreenBounds, settings: Settings, toggle: (key: keyof Settings) => void, dialect: boolean) {
  (Object.keys(settingLabels) as (keyof Settings)[]).filter(key => key !== 'dialect' || dialect).forEach((key, i) => {
    const y = top + 9 + i * 54;
    d.panel(16, y, w - 32, 46);
    d.text(settingLabels[key], 28, y + 23, 16, ink.cream);
    d.rect(w - 81, y + 10, 48, 26, settings[key] ? ink.gold : '#112d25', 13, settings[key] ? '#ffe7ad' : '#648371');
    d.circle(w - (settings[key] ? 46 : 68), y + 23, 9, settings[key] ? ink.dark : ink.cream);
    d.hit({ x: 16, y, w: w - 32, h: 46 }, () => toggle(key));
  });
}

export function feedbackPage(d: Drawing, { w, top, bottom }: ScreenBounds, draft: { category: number; text: string; receipt?: string; recordId?: string },
  actions: { select(index: number): void; write(): void; submit?: () => void; copy(): void; link?: () => void }) {
  const width = (w - 40) / 2;
  feedbackKinds.forEach((label, i) => {
    d.button({ x: 16 + (i % 2) * (width + 8), y: top + 6 + Math.floor(i / 2) * 54, w: width, h: 46 },
      label, () => actions.select(i), { style: draft.category === i ? 'gold' : 'quiet' });
  });
  d.button({ x: 16, y: top + 126, w: w - 32, h: 48 }, draft.text ? '编辑问题描述' : '填写问题描述', actions.write, { icon: 'message-square' });
  d.text(`${draft.text.length} / 240`, w - 18, top + 192, 13, ink.muted, 'right');
  if (draft.receipt) {
    d.text('反馈已收到', 17, top + 233, 17, ink.gold);
    d.text(draft.receipt, 17, top + 261, 12, ink.muted);
    d.button({ x: 16, y: top + 282, w: w - 32, h: 46 }, '复制回执', actions.copy, { icon: 'copy' });
  }
  if (actions.link) d.button({ x: 16, y: top + 340, w: w - 32, h: 46 }, draft.recordId ? '取消关联本局' : '关联本局', actions.link);
  d.button({ x: 16, y: bottom - 54, w: w - 32, h: 50 }, '提交反馈', actions.submit, { style: 'gold' });
}
