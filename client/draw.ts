import type { Point, Platform } from './platform.ts';
import type { Tile } from '../shared/protocol.ts';

export const ink = {
  backdrop: '#12352e', surface: '#153d34', felt: '#21634e', line: '#77a38b', cream: '#fff0cb',
  white: '#fff8e6', dark: '#17392e', muted: '#c2d4bf', gold: '#efca80', rust: '#e65d43',
};

export const iconNames = ['arrow-left', 'users', 'hash', 'book-open', 'play', 'copy', 'share-2', 'x', 'chevron-right', 'plus', 'rotate-ccw'] as const;
export type Icon = typeof iconNames[number];
type IconTone = 'light' | 'dark';
type Box = { x: number; y: number; w: number; h: number };

const numerals = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];
export function tileName(tile: Tile) {
  return numerals[tile % 9] + ['万', '饼', '条'][Math.floor(tile / 9)];
}

function path(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, radius: number) {
  const r = Math.min(radius, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export class Drawing {
  readonly ctx: CanvasRenderingContext2D;
  private hits: { box: Box; run: () => void }[] = [];
  private icons = new Map<string, CanvasImageSource>();
  private loaded = new Set<string>();

  constructor(private readonly platform: Platform, repaint: () => void) {
    const context = platform.canvas.getContext('2d');
    if (!context) throw new Error('Canvas 2D unavailable');
    this.ctx = context;
    for (const tone of ['light', 'dark'] as const) {
      for (const icon of iconNames) {
        const key = `${icon}-${tone}`;
        this.icons.set(key, platform.image(`icons/${key}.png`, () => {
          this.loaded.add(key);
          repaint();
        }));
      }
    }
  }

  reset(ratio: number) {
    this.hits = [];
    this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  rect(x: number, y: number, w: number, h: number, color: string | CanvasGradient, radius = 0, stroke?: string) {
    if (w <= 0 || h <= 0) return;
    path(this.ctx, x, y, w, h, radius);
    this.ctx.fillStyle = color;
    this.ctx.fill();
    if (stroke) {
      this.ctx.lineWidth = 1;
      this.ctx.strokeStyle = stroke;
      this.ctx.stroke();
    }
  }

  clip(x: number, y: number, w: number, h: number, radius = 0) {
    path(this.ctx, x, y, w, h, radius);
    this.ctx.clip();
  }

  text(value: string, x: number, y: number, size: number, color = ink.white, align: CanvasTextAlign = 'left', weight = 400) {
    this.ctx.font = `${weight} ${size}px "${this.platform.font}", "PingFang SC", "Microsoft YaHei", sans-serif`;
    this.ctx.textBaseline = 'middle';
    this.ctx.textAlign = align;
    this.ctx.fillStyle = color;
    this.ctx.fillText(value, x, y);
  }

  circle(x: number, y: number, radius: number, color: string) {
    this.ctx.beginPath();
    this.ctx.arc(x, y, radius, 0, Math.PI * 2);
    this.ctx.fillStyle = color;
    this.ctx.fill();
  }

  icon(name: Icon, x: number, y: number, size: number, tone: IconTone = 'light') {
    const key = `${name}-${tone}`;
    const image = this.icons.get(key);
    if (image && this.loaded.has(key)) this.ctx.drawImage(image, x, y, size, size);
  }

  button(box: Box, label: string, run?: () => void, options: { style?: 'gold' | 'quiet' | 'win'; icon?: Icon; compact?: boolean } = {}) {
    const { x, y, w, h } = box;
    const style = options.style ?? 'quiet';
    const dark = style === 'gold';
    const active = Boolean(run);
    const color = !active ? '#386252' : dark ? ink.gold : style === 'win' ? ink.rust : '#245144';
    this.rect(x, y + 2, w, h, '#12332b', 8);
    this.rect(x, y, w, h, color, 8, style === 'quiet' ? '#467763' : undefined);
    const center = x + w / 2;
    if (options.icon) {
      const iconX = label ? x + (options.compact ? 11 : 15) : center - 10;
      this.icon(options.icon, iconX, y + h / 2 - 10, 20, dark && active ? 'dark' : 'light');
    }
    this.text(label, center + (options.icon && label ? 11 : 0), y + h / 2, options.compact ? 14 : 16,
      !active ? ink.muted : dark ? ink.dark : ink.white, 'center', 600);
    if (run) this.hit(box, run);
  }

  hit(box: Box, run: () => void) {
    this.hits.push({ box, run });
  }

  tap({ x, y }: Point) {
    for (let i = this.hits.length - 1; i >= 0; i -= 1) {
      const { box, run } = this.hits[i];
      if (x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h) {
        run();
        break;
      }
    }
  }

  tile(x: number, y: number, w: number, h: number, tile?: Tile, selected = false) {
    const edge = Math.max(1.5, Math.min(5, w / 8));
    this.rect(x + 1, y + edge + 1, w, h - edge, '#112b25', w * 0.13);
    this.rect(x, y + edge, w, h - edge, tile === undefined ? '#567e63' : '#b0a481', w * 0.13);
    this.rect(x, y, w, h - edge, tile === undefined ? '#438674' : selected ? ink.gold : ink.white, w * 0.13);
    if (tile === undefined) return;
    const cx = x + w / 2;
    const cy = y + (h - edge) / 2;
    const rank = tile % 9;
    const suit = Math.floor(tile / 9);
    if (suit === 0) {
      this.text(numerals[rank], cx, cy - w * 0.23, Math.max(7, w * 0.51), '#233c32', 'center', 700);
      this.text('萬', cx, cy + w * 0.25, Math.max(7, w * 0.47), '#af402b', 'center', 700);
      return;
    }
    const layouts = [
      [[0, 0]], [[-1, -1], [1, 1]], [[-1, -1], [0, 0], [1, 1]], [[-1, -1], [1, -1], [-1, 1], [1, 1]],
      [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]], [[-1, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [1, 1]],
      [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [1, 1]],
      [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]],
      [[-1, -1], [0, -1], [1, -1], [-1, 0], [0, 0], [1, 0], [-1, 1], [0, 1], [1, 1]],
    ];
    for (const [dx, dy] of layouts[rank]) {
      const px = cx + dx * w * 0.24;
      const py = cy + dy * w * 0.33;
      const color = rank === 0 || (dx === 0 && dy === 0) ? '#ae422f' : suit === 1 ? '#214c5b' : '#1f7651';
      if (suit === 1) {
        const r = w * (rank === 0 ? 0.26 : rank < 4 ? 0.115 : 0.086);
        this.circle(px, py, r, color);
        if (w >= 20) this.circle(px, py, r * 0.38, '#fff0ce');
      } else {
        this.rect(px - w * 0.05, py - w * 0.14, w * 0.1, w * 0.28, color, w * 0.045);
      }
    }
  }
}
