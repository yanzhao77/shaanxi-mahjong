import { DatabaseSync } from 'node:sqlite';
import { applyAction, makeWall, newRound } from '../../server/rules.ts';

export const legacyTokens = [
  '00000000-0000-4000-8000-000000000001',
  '00000000-0000-4000-8000-000000000002',
  '00000000-0000-4000-8000-000000000003',
  '00000000-0000-4000-8000-000000000004',
  '00000000-0000-4000-8000-000000000005',
];

export function makeLegacyDatabase(path: string, now = Date.now()) {
  const db = new DatabaseSync(path);
  try {
    db.exec('CREATE TABLE rooms (code TEXT PRIMARY KEY, updated_at INTEGER NOT NULL, payload TEXT NOT NULL)');
    const insert = db.prepare('INSERT INTO rooms VALUES (?, ?, ?)');
    const members = legacyTokens.slice(0, 4).map((token, seat) => ({
      token, bot: false, ready: seat === 0, rematch: false, score: 0, receipts: [],
    }));
    const base = { mode: 'friends', openedAt: now, updatedAt: now, phaseStartedAt: now, revision: 1, roundNumber: 0, members };
    const live = newRound(0, makeWall());
    const end = newRound(0, makeWall());
    end.players[0].hand = [0, 1, 2, 3, 4, 5, 9, 9, 9, 18, 19, 20, 26, 26];
    end.phase = { kind: 'turn', seat: 0, drawn: 26 };
    applyAction(end, 0, { kind: 'win' });
    const expiredAt = now - 25 * 60 * 60_000;
    const rooms = [
      { ...base, code: '710001', members: [members[0], null, null, null] },
      { ...base, code: '710002', roundNumber: 1, round: live },
      { ...base, code: '710003', roundNumber: 1, round: live, spectators: [legacyTokens[4]] },
      {
        ...base, code: '710004', roundNumber: 2, round: end, settledScores: [6, -2, -2, -2], departedScores: { 0: 6 },
        members: [null, ...members.slice(1).map(member => ({ ...member, score: -2 }))],
      },
      { ...base, code: '710005', openedAt: expiredAt, updatedAt: expiredAt },
    ];
    for (const room of rooms) insert.run(room.code, room.updatedAt, JSON.stringify(room));
    return rooms;
  } finally {
    db.close();
  }
}
