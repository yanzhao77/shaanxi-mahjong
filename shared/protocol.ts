export const winds = ['东', '南', '西', '北'] as const;
export type Seat = 0 | 1 | 2 | 3;
export const seats = [0, 1, 2, 3] as const;
export type Tile = number;
export const protocolVersion = 2;
export const nicknames = ['城墙牌友', '钟楼牌友', '长安雀友', '雁塔牌友', '关中牌友', '秦岭牌友'] as const;
export const avatarCount = 6;
export type Profile = { gameId: string; nickname: number; avatar: number; version: number };
export type ActiveTable = { code: string; instanceId: string; seat: Seat | null; mode: 'practice' | 'friends'; round: number };
export type Credential = { kind: 'resume' | 'dev' | 'wechat'; value: string };
export const roundCounts = [4, 8, 16, 0] as const;
export type RoomRules = { rounds: typeof roundCounts[number]; hints: boolean };
export type TableScope = { instanceId?: string; entryId?: string; round?: number };
export type PublicVote = { id: string; until: number; agreed: Seat[]; seats: Seat[] };
export type EndReason = 'complete' | 'dismissed' | 'expired' | 'abandoned';
export type PublicParticipant = { seat: Seat; profile?: Profile; bot: boolean; covering: boolean; points: number; score: number };
export type RoundRecord = { id: string; matchId: string; code: string; mode: 'practice' | 'friends'; round: number;
  at: number; dealer: Seat; result: Result; participants: PublicParticipant[]; rules: RoomRules };
export type MatchParticipant = { label: string; profile?: Profile; points: number; rounds: number; entries: number };
export type MatchRecord = { id: string; code: string; mode: 'practice' | 'friends'; rules: RoomRules;
  at: number; end?: EndReason; completed: number; participants: MatchParticipant[] };
export type RecordSummary = { id: string; matchId: string; code: string; mode: 'practice' | 'friends'; round: number;
  at: number; points: number; kind: Result['kind']; replacement: boolean };
export type PlayerStats = { count: number; wins: number; selfDraws: number; points: number };
export const feedbackKinds = ['操作体验', '规则计分', '网络连接', '其他'] as const;
export const phrases = ['打得好', '稍等一下', '到你了', '好牌'] as const;
export type GameEffect = 'deal' | 'draw' | 'discard' | 'pung' | 'kong' | 'win' | 'tie';
export type GameEvent = { id: string; instanceId: string; at: number; kind: GameEffect; seat?: Seat; tile?: Tile;
  outcome?: 'selfDraw' | 'robKong' | 'discardWin'; round?: number };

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

export type Session = { code: string; token: string; seat: Seat | null; instanceId?: string; entryId?: string };
export type Command =
  | { type: 'auth'; id: string; version: number; credential: Credential; legacy?: { code: string; token: string } }
  | { type: 'takeover'; id: string }
  | { type: 'logout'; id: string }
  | { type: 'profile'; id: string; nickname: number; avatar: number; version: number }
  | { type: 'create'; mode: 'practice' | 'friends'; token: string; id?: string; rules?: RoomRules }
  | { type: 'join'; code: string; token: string; id?: string }
  | { type: 'watch'; code: string; token: string; id?: string }
  | { type: 'resume'; code: string; token: string }
  | ({ type: 'switch'; id: string; code: string; watch: boolean } & TableScope)
  | ({ type: 'leave'; id: string; watching?: boolean } & TableScope)
  | ({ type: 'again'; id: string; value?: boolean } & TableScope)
  | ({ type: 'ready'; id: string; value?: boolean } & TableScope)
  | ({ type: 'act'; id: string; round: number; step: number; action: TurnAction } & TableScope)
  | ({ type: 'queue' | 'trustee'; id: string; value: boolean } & TableScope)
  | ({ type: 'rules'; id: string; rules: RoomRules } & TableScope)
  | ({ type: 'remove'; id: string; targetEntryId: string } & TableScope)
  | ({ type: 'dismiss'; id: string; confirmed: boolean } & TableScope)
  | ({ type: 'vote'; id: string; voteId: string; value: boolean } & TableScope)
  | { type: 'history'; id: string; mode?: 'practice' | 'friends'; cursor?: string }
  | { type: 'record'; id: string; recordId: string }
  | { type: 'match'; id: string; matchId: string }
  | { type: 'feedback'; id: string; category: number; text: string; recordId?: string }
  | ({ type: 'chat'; id: string; phrase: number } & TableScope);

export type Snapshot = {
  code: string;
  instanceId?: string;
  revision: number;
  mode: 'practice' | 'friends';
  stage: 'lobby' | 'playing' | 'result';
  you: Seat | null;
  spectators?: number;
  queuePosition?: number;
  queued?: boolean;
  rules?: RoomRules;
  host?: Seat;
  vote?: PublicVote;
  finished?: EndReason;
  match?: MatchRecord;
  recordId?: string;
  resultParticipants?: PublicParticipant[];
  hints?: { passed: boolean; options: { discard?: Tile; wins: { tile: Tile; max: number }[] }[] };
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
    reservedUntil?: number;
    profile?: Profile;
    trustee?: boolean;
    entryId?: string;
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
  resultYou?: Seat | null;
  resultScores?: number[];
  resultProfiles?: (Profile | undefined)[];
};

export type ServerMessage =
  | { type: 'hello'; token: string; version?: number; development?: boolean }
  | { type: 'auth'; id: string; profile: Profile; credential: string; expiresAt: number; serverTime: number; active?: ActiveTable; takeover: boolean }
  | { type: 'profile'; id: string; profile: Profile }
  | { type: 'history'; id: string; records: RecordSummary[]; cursor?: string; stats: Record<'friends' | 'practice', PlayerStats> }
  | { type: 'record'; id: string; record: RoundRecord; you?: Seat }
  | { type: 'match'; id: string; match: MatchRecord; rounds: { id: string; round: number; at: number; points?: number }[] }
  | { type: 'feedback'; id: string; receipt: string }
  | { type: 'tableClosed'; reason: EndReason }
  | { type: 'event'; event: GameEvent }
  | { type: 'chat'; id: string; instanceId: string; phrase: number; seat: Seat | null; at: number }
  | { type: 'replaced' }
  | { type: 'session'; session: Session }
  | { type: 'snapshot'; snapshot: Snapshot }
  | { type: 'ack'; id: string }
  | { type: 'error'; message: string; code: 'invalid' | 'missing' | 'full' | 'stale' | 'busy'
    | 'unauthenticated' | 'expired' | 'forbidden' | 'replaced' | 'limited' | 'version' | 'timeout' | 'configuration'; id?: string; profile?: Profile };
