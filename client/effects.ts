import { winds, type GameEffect, type GameEvent } from '../shared/protocol.ts';
import type { Settings } from './account-screens.ts';
import { tileName } from './draw.ts';
import type { Platform } from './platform.ts';

const labels: Record<GameEffect, string> = {
  deal: '发牌', draw: '摸牌', discard: '出牌', pung: '碰', kong: '杠', win: '胡', tie: '流局',
};

export class TableEffects {
  private readonly seen = new Set<string>();
  private lastEffectAt = -Infinity;

  play(event: GameEvent, instanceId: string | undefined, you: number | null | undefined, now: number, age: number,
    settings: Settings, platform: Pick<Platform, 'play' | 'vibrate' | 'dialect'>) {
    if (event.instanceId !== instanceId || age > 2000 || this.seen.has(event.id)) return;
    this.seen.add(event.id);
    if (this.seen.size > 64) this.seen.delete(this.seen.values().next().value!);
    if (settings.sound && (event.kind !== 'draw' || now - this.lastEffectAt > 130)) {
      platform.play(`fx/${event.kind}`, 'effect', 0.7);
      this.lastEffectAt = now;
    }
    const voice = settings.dialect && platform.dialect ? 'voice-sx' : settings.voice ? 'voice-cn' : undefined;
    if (voice) {
      const spoken = event.kind === 'discard' && event.tile !== undefined ? `tile-${event.tile}` :
        ['pung', 'kong', 'win'].includes(event.kind) ? event.kind : undefined;
      if (spoken) platform.play(`${voice}/${spoken}`, 'voice', 0.9);
    }
    if (settings.vibration && event.seat === you && event.kind === 'win') platform.vibrate();
    const actor = event.seat === undefined || event.kind === 'deal' ? '' : `${winds[event.seat]}家`;
    const tile = event.kind === 'discard' && event.tile !== undefined ? ` ${tileName(event.tile)}` : '';
    return { label: `${actor}${labels[event.kind]}${tile}`, until: now + (settings.reducedMotion ? 900 : 820), animate: !settings.reducedMotion };
  }
}
