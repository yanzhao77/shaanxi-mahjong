import type { Seat, Tile, TurnAction } from '../shared/protocol.ts';
import { availableActions, type Round } from './rules.ts';

function usefulness(hand: Tile[], tile: Tile) {
  return hand.reduce((value, other) => {
    if (tile === other) return value + 4;
    if (Math.floor(tile / 9) !== Math.floor(other / 9)) return value;
    const gap = Math.abs(tile - other);
    return value + (gap === 1 ? 2 : gap === 2 ? 1 : 0);
  }, 0);
}

export function automaticAction(round: Round, seat: Seat, bot: boolean): TurnAction | undefined {
  const options = availableActions(round, seat);
  if (options.length === 0) return;
  if (bot) {
    for (const kind of ['win', 'concealedKong', 'addedKong', 'exposedKong', 'pung', 'pass'] as const) {
      const action = options.find(option => option.kind === kind);
      if (action && action.kind !== 'discard') return action;
    }
  }
  if (round.phase.kind !== 'turn') return { kind: 'pass' };
  const { hand } = round.players[seat];
  const last = hand[hand.length - 1];
  const tile = bot
    ? hand.reduce((best, next) => usefulness(hand, next) < usefulness(hand, best) ? next : best, last)
    : round.phase.drawn ?? last;
  return { kind: 'discard', tile };
}
