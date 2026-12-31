import { seats, type GameEvent } from '../shared/protocol.ts';
import type { Room } from './rooms.ts';

export function eventsBetween(previous: Room | undefined, current: Room, at: number) {
  const round = current.round;
  if (!round) return [];
  const events: GameEvent[] = [];
  const emit = (kind: GameEvent['kind'], details?: Pick<GameEvent, 'seat' | 'tile' | 'outcome'>) => events.push({
    id: `${current.instanceId}:${current.roundNumber}:${round.step}:${kind}:${details?.seat ?? ''}`,
    instanceId: current.instanceId, round: current.roundNumber, at, kind, ...details,
  });
  if (!previous || previous.roundNumber !== current.roundNumber) {
    emit('deal', { seat: round.dealer });
    return events;
  }
  const before = previous.round;
  if (!before || before.step === round.step) return [];
  const discard = round.lastDiscard;
  if (discard && round.players[discard.from].river.length > before.players[discard.from].river.length) {
    emit('discard', { seat: discard.from, tile: discard.tile });
  }
  for (const seat of seats) {
    const earlier = before.players[seat].melds;
    for (const [i, meld] of round.players[seat].melds.entries()) {
      if (earlier[i]?.kind === meld.kind) continue;
      emit(meld.kind === 'pung' ? 'pung' : 'kong', { seat, tile: meld.kind === 'concealedKong' ? undefined : meld.tile });
    }
  }
  if (round.phase.kind === 'turn' && round.phase.drawn !== undefined) {
    emit('draw', { seat: round.phase.seat, tile: round.phase.drawn });
  }
  if (round.phase.kind === 'end') {
    if (round.phase.result.kind === 'draw') emit('tie');
    else for (const winner of round.phase.result.winners) {
      emit('win', { seat: winner.seat, tile: winner.tile, outcome: round.phase.result.kind });
    }
  }
  return events;
}
