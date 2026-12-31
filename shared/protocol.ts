export const winds = ['东', '南', '西', '北'] as const;
export type Seat = 0 | 1 | 2 | 3;
export const seats = [0, 1, 2, 3] as const;
export type Tile = number;

export type TurnAction =
  | { kind: 'discard'; tile: Tile }
  | { kind: 'concealedKong' | 'addedKong'; tile: Tile }
  | { kind: 'win' | 'pass' | 'pung' | 'exposedKong' };

export type AvailableAction = Exclude<TurnAction, { kind: 'discard' }> | { kind: 'discard' };
export type Meld = { kind: 'pung' | 'exposedKong' | 'concealedKong' | 'addedKong'; tile: Tile; from?: Seat };
export type PublicMeld = Omit<Meld, 'tile'> & { tile?: Tile };
export type WinShape = 'standard' | 'sevenPairs';
export type ScoreLine = {
  kind: 'selfDraw' | 'discardWin' | 'robKong' | 'exposedKong' | 'concealedKong' | 'addedKong';
  from: Seat;
  to: Seat;
  points: number;
};
export type Winner = { seat: Seat; hand: Tile[]; tile: Tile; melds: Meld[]; shape: WinShape };
export type Result = {
  kind: 'selfDraw' | 'discardWin' | 'robKong' | 'draw';
  winners: Winner[];
  lines: ScoreLine[];
  nextDealer: Seat;
};

export type Session = { code: string; token: string; seat: Seat | null };
export type Command =
  | { type: 'create'; mode: 'practice' | 'friends'; token: string }
  | { type: 'join'; code: string; token: string }
  | { type: 'watch'; code: string; token: string }
  | { type: 'resume'; code: string; token: string }
  | { type: 'leave' | 'again'; id: string; round?: number }
  | { type: 'ready'; id: string }
  | { type: 'act'; id: string; round: number; step: number; action: TurnAction };

export type Snapshot = {
  code: string;
  revision: number;
  mode: 'practice' | 'friends';
  stage: 'lobby' | 'playing' | 'result';
  you: Seat | null;
  spectators?: number;
  queuePosition?: number;
  round: number;
  dealer: Seat;
  players: {
    seat: Seat;
    occupied: boolean;
    bot: boolean;
    covering?: boolean;
    ready: boolean;
    online: boolean;
    rematch: boolean;
    score: number;
    handSize: number;
    river: Tile[];
    melds: PublicMeld[];
  }[];
  hand: Tile[];
  drawn?: Tile;
  tilesLeft: number;
  step: number;
  active?: Seat;
  pending?: { from: Seat; tile: Tile; kind: 'discard' | 'addedKong' };
  lastDiscard?: { from: Seat; tile: Tile };
  remainingMs?: number;
  actions: AvailableAction[];
  result?: Result;
};

export type ServerMessage =
  | { type: 'hello'; token: string }
  | { type: 'session'; session: Session }
  | { type: 'snapshot'; snapshot: Snapshot }
  | { type: 'ack'; id: string }
  | { type: 'error'; message: string; code: 'invalid' | 'missing' | 'full' | 'stale' | 'busy'; id?: string };
