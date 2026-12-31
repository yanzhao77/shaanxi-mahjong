import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { avatarCount, nicknames, winds, type MatchRecord, type PlayerStats, type Profile, type RecordSummary, type RoundRecord, type Seat } from '../shared/protocol.ts';
import { endRoom, roundId, upgradeRoom, type Room } from './rooms.ts';

export type Account = { id: string; profile: Profile };
const databaseVersion = 3;

function readAccount(row: Record<string, unknown>): Account {
  return {
    id: String(row.id),
    profile: { gameId: String(row.game_id), nickname: Number(row.nickname), avatar: Number(row.avatar), version: Number(row.version) },
  };
}

export class RoomStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    try {
      this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000');
      this.migrate();
    } catch (error) {
      this.db.close();
      throw new Error('Database migration failed', { cause: error });
    }
  }

  transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private migrate() {
    const current = Number(this.db.prepare('PRAGMA user_version').get()?.user_version);
    if (current === databaseVersion) return;
    if (current < 0 || current > databaseVersion) throw new Error(`Unsupported database version ${current}`);
    this.transaction(() => {
      if (current === 0) this.db.exec(`
        CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, updated_at INTEGER NOT NULL, payload TEXT NOT NULL);
        CREATE TABLE players (
          id TEXT PRIMARY KEY, game_id TEXT NOT NULL UNIQUE,
          platform TEXT NOT NULL, app TEXT NOT NULL, subject TEXT NOT NULL,
          nickname INTEGER NOT NULL, avatar INTEGER NOT NULL, version INTEGER NOT NULL,
          created_at INTEGER NOT NULL, edited_at INTEGER NOT NULL,
          UNIQUE (platform, app, subject)
        );
        CREATE TABLE sessions (
          digest TEXT PRIMARY KEY, player_id TEXT NOT NULL REFERENCES players(id),
          expires_at INTEGER NOT NULL, revoked_at INTEGER
        );
        CREATE INDEX session_expiry ON sessions(expires_at);
        CREATE TABLE active_tables (
          player_id TEXT PRIMARY KEY REFERENCES players(id), code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
          instance_id TEXT NOT NULL, token TEXT NOT NULL, entry_id TEXT, UNIQUE (code, token)
        );
        CREATE INDEX active_tables_room ON active_tables(code);
      `);
      if (current < 2) this.db.exec(`
        CREATE TABLE matches (
          id TEXT PRIMARY KEY, code TEXT NOT NULL, mode TEXT NOT NULL, opened_at INTEGER NOT NULL,
          rules TEXT NOT NULL, ended_at INTEGER, reason TEXT
        );
        CREATE TABLE round_results (
          id TEXT PRIMARY KEY, match_id TEXT NOT NULL REFERENCES matches(id), number INTEGER NOT NULL,
          at INTEGER NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, UNIQUE (match_id, number)
        );
        CREATE TABLE participations (
          round_id TEXT NOT NULL REFERENCES round_results(id), seat INTEGER NOT NULL,
          player_id TEXT REFERENCES players(id), entry_id TEXT NOT NULL, mode TEXT NOT NULL,
          at INTEGER NOT NULL, points INTEGER NOT NULL, won INTEGER NOT NULL, self_draw INTEGER NOT NULL,
          replacement INTEGER NOT NULL, PRIMARY KEY (round_id, seat)
        );
        CREATE INDEX participation_history ON participations(player_id, at DESC, round_id DESC);
        CREATE TABLE receipts (
          player_id TEXT NOT NULL REFERENCES players(id), operation TEXT NOT NULL, id TEXT NOT NULL,
          fingerprint TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (player_id, operation, id)
        );
        CREATE INDEX receipt_expiry ON receipts(at);
      `);
      this.db.exec(`
        CREATE TABLE feedback (
          receipt TEXT PRIMARY KEY, player_id TEXT NOT NULL REFERENCES players(id), request TEXT NOT NULL,
          category INTEGER NOT NULL, description TEXT NOT NULL, round_id TEXT REFERENCES round_results(id),
          at INTEGER NOT NULL, status TEXT NOT NULL, UNIQUE (player_id, request)
        );
        CREATE INDEX feedback_rate ON feedback(player_id, at);
      `);
      for (const row of this.db.prepare('SELECT payload FROM rooms').all()) {
        const room = JSON.parse(String(row.payload)) as Room;
        upgradeRoom(room);
        this.writeRoom(room);
      }
      this.db.exec(`PRAGMA user_version = ${databaseVersion}`);
    });
  }

  accountFor(platform: string, app: string, subject: string, now: number): Account {
    const salt = randomBytes(5);
    const gameId = salt.toString('hex').toUpperCase();
    this.db.prepare(`
      INSERT INTO players VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(platform, app, subject) DO NOTHING
    `).run(randomUUID(), gameId, platform, app, subject, salt[0] % nicknames.length, salt[1] % avatarCount, now, now);
    return readAccount(this.db.prepare('SELECT * FROM players WHERE platform = ? AND app = ? AND subject = ?')
      .get(platform, app, subject)!);
  }

  profile(playerId: string): Profile | undefined {
    const row = this.db.prepare('SELECT * FROM players WHERE id = ?').get(playerId);
    return row ? readAccount(row).profile : undefined;
  }

  updateProfile(playerId: string, nickname: number, avatar: number, version: number, now: number) {
    const row = this.db.prepare(`
      UPDATE players SET nickname = ?, avatar = ?, edited_at = ?, version = version + 1
      WHERE id = ? AND version = ? RETURNING *
    `).get(nickname, avatar, now, playerId, version);
    return row ? readAccount(row).profile : undefined;
  }

  issueSession(playerId: string, digest: string, expiresAt: number, now: number) {
    this.db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
    this.db.prepare('INSERT INTO sessions VALUES (?, ?, ?, NULL)').run(digest, playerId, expiresAt);
  }

  restoreSession(digest: string, now: number) {
    const row = this.db.prepare(`
      SELECT players.*, sessions.expires_at FROM sessions JOIN players ON player_id = players.id
      WHERE digest = ? AND revoked_at IS NULL AND expires_at > ?
    `).get(digest, now);
    return row ? { ...readAccount(row), expiresAt: Number(row.expires_at), platform: String(row.platform), app: String(row.app) } : undefined;
  }

  revokeSession(digest: string, now: number) {
    this.db.prepare('UPDATE sessions SET revoked_at = ? WHERE digest = ?').run(now, digest);
  }

  activeTable(playerId: string) {
    const row = this.db.prepare('SELECT * FROM active_tables WHERE player_id = ?').get(playerId);
    return row ? { code: String(row.code), token: String(row.token), instanceId: String(row.instance_id) } : undefined;
  }

  load(since: number): Room[] {
    return this.transaction(() => {
      const active: Room[] = [];
      for (const row of this.db.prepare('SELECT updated_at, payload FROM rooms').all()) {
        const room = JSON.parse(String(row.payload)) as Room;
        if (!room.ended && Number(row.updated_at) >= since) active.push(room);
        else {
          if (!room.ended) endRoom(room, 'expired', Date.now());
          this.writeRoom(room);
        }
      }
      return active;
    });
  }

  save(room: Room) {
    this.transaction(() => this.writeRoom(room));
  }

  writeRoom(room: Room) {
    if (room.ended) {
      this.writeHistory(room);
      this.delete(room.code);
      return;
    }
    this.db.prepare(`
      INSERT INTO rooms VALUES (?, ?, ?)
      ON CONFLICT(code) DO UPDATE SET updated_at = excluded.updated_at, payload = excluded.payload
    `).run(room.code, room.updatedAt, JSON.stringify(room));
    this.db.prepare('DELETE FROM active_tables WHERE code = ?').run(room.code);
    const bind = this.db.prepare('INSERT INTO active_tables VALUES (?, ?, ?, ?, ?)');
    for (const member of room.members) {
      if (member?.playerId) bind.run(member.playerId, room.code, room.instanceId, member.token, member.entryId);
    }
    for (const [token, playerId] of Object.entries(room.spectatorPlayers ?? {})) {
      bind.run(playerId, room.code, room.instanceId, token, null);
    }
    this.writeHistory(room);
  }

  private writeHistory(room: Room) {
    const round = room.round;
    if (!round && !room.ended) return;
    this.db.prepare(`
      INSERT INTO matches VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET ended_at = excluded.ended_at, reason = excluded.reason
    `).run(room.instanceId, room.code, room.mode, room.openedAt, JSON.stringify(room.rules), room.endedAt ?? null, room.ended ?? null);
    if (!room.resultAt || !room.resultSeats || round?.phase.kind !== 'end') return;
    const id = roundId(room);
    const record: RoundRecord = {
      id, matchId: room.instanceId, code: room.code, mode: room.mode, round: room.roundNumber,
      at: room.resultAt, dealer: round.dealer, result: round.phase.result, rules: room.rules,
      participants: room.resultSeats.map(({ seat, profile, bot, covering, points, score }) => ({ seat, profile, bot, covering, points, score })),
    };
    const inserted = this.db.prepare('INSERT INTO round_results VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING')
      .run(id, room.instanceId, room.roundNumber, room.resultAt, record.result.kind, JSON.stringify(record));
    if (!inserted.changes) return;
    const participate = this.db.prepare('INSERT INTO participations VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    for (const player of room.resultSeats) {
      const win = record.result.winners.some(winner => winner.seat === player.seat);
      participate.run(id, player.seat, player.playerId ?? null, player.entryId, room.mode, room.resultAt, player.points,
        Number(win), Number(win && record.result.kind === 'selfDraw'), Number(player.replacement));
    }
  }

  receipt(player: string, operation: string, id: string) {
    return this.db.prepare('SELECT fingerprint FROM receipts WHERE player_id = ? AND operation = ? AND id = ?')
      .get(player, operation, id)?.fingerprint as string | undefined;
  }

  writeReceipt(player: string, operation: string, id: string, fingerprint: string, now: number) {
    this.db.prepare('INSERT INTO receipts VALUES (?, ?, ?, ?, ?)').run(player, operation, id, fingerprint, now);
  }

  pruneReceipts(now: number) {
    this.db.prepare('DELETE FROM receipts WHERE at < ?').run(now - 7 * 24 * 60 * 60_000);
  }

  feedback(playerId: string, id: string, category: number, description: string, recordId: string | undefined, now: number) {
    return this.transaction(() => {
      const prior = this.db.prepare('SELECT * FROM feedback WHERE player_id = ? AND request = ?').get(playerId, id);
      if (prior) {
        if (prior.category !== category || prior.description !== description || prior.round_id !== (recordId ?? null)) return { error: 'invalid' } as const;
        return { receipt: String(prior.receipt) };
      }
      if (recordId && !this.record(recordId, playerId)) return { error: 'forbidden' } as const;
      const count = this.db.prepare('SELECT COUNT(*) AS count FROM feedback WHERE player_id = ? AND at >= ?').get(playerId, now - 60_000);
      if (Number(count?.count) >= 3) return { error: 'limited' } as const;
      const receipt = randomUUID();
      this.db.prepare('INSERT INTO feedback VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(receipt, playerId, id, category, description, recordId ?? null, now, 'received');
      return { receipt };
    });
  }

  history(playerId: string, mode?: RoundRecord['mode'], cursor?: string) {
    const key = cursor?.match(/^(\d{1,16}):([a-f0-9-]{36}:\d+)$/);
    if (cursor && !key) return;
    const rows = this.db.prepare(`
      SELECT r.id, r.match_id, r.number, r.at, r.kind, m.code, p.mode, p.points, p.replacement
      FROM participations p JOIN round_results r ON p.round_id = r.id JOIN matches m ON r.match_id = m.id
      WHERE p.player_id = ? AND (? IS NULL OR p.mode = ?)
        AND (p.at < ? OR (p.at = ? AND p.round_id < ?))
      ORDER BY p.at DESC, p.round_id DESC LIMIT 21
    `).all(playerId, mode ?? null, mode ?? null, key ? Number(key[1]) : Number.MAX_SAFE_INTEGER, key ? Number(key[1]) : 0, key?.[2] ?? '');
    const records: RecordSummary[] = rows.slice(0, 20).map(row => ({
      id: String(row.id), matchId: String(row.match_id), code: String(row.code), mode: row.mode as RoundRecord['mode'],
      round: Number(row.number), at: Number(row.at), points: Number(row.points), kind: row.kind as RoundRecord['result']['kind'],
      replacement: Boolean(row.replacement),
    }));
    const stats: Record<RoundRecord['mode'], PlayerStats> = {
      friends: { count: 0, wins: 0, selfDraws: 0, points: 0 }, practice: { count: 0, wins: 0, selfDraws: 0, points: 0 },
    };
    const totals = this.db.prepare(`
      SELECT mode, COUNT(*) AS count, SUM(won) AS wins, SUM(self_draw) AS self_draws, SUM(points) AS points
      FROM participations WHERE player_id = ? GROUP BY mode
    `).all(playerId);
    for (const row of totals) {
      stats[row.mode as RoundRecord['mode']] = {
        count: Number(row.count), wins: Number(row.wins), selfDraws: Number(row.self_draws), points: Number(row.points),
      };
    }
    return { records, stats, cursor: rows.length > 20 ? `${records[19].at}:${records[19].id}` : undefined };
  }

  record(id: string, playerId: string) {
    const row = this.db.prepare(`
      SELECT r.payload, p.seat FROM round_results r JOIN participations p ON p.round_id = r.id
      WHERE r.id = ? AND p.player_id = ?
    `).get(id, playerId);
    return row ? { record: JSON.parse(String(row.payload)) as RoundRecord, you: Number(row.seat) as Seat } : undefined;
  }

  match(id: string, playerId?: string) {
    const table = this.db.prepare('SELECT * FROM matches WHERE id = ?').get(id);
    if (!table) return;
    const rounds = this.db.prepare('SELECT * FROM round_results WHERE match_id = ? ORDER BY number').all(id);
    const entries = this.db.prepare(`
      SELECT p.* FROM participations p JOIN round_results r ON r.id = p.round_id
      WHERE r.match_id = ? ORDER BY r.number, p.seat
    `).all(id);
    if (playerId && !entries.some(row => row.player_id === playerId)) return;
    const details = new Map(rounds.map(row => [row.id, JSON.parse(String(row.payload)) as RoundRecord]));
    const people = new Map<string, MatchRecord['participants'][number] & { seats: Set<string> }>();
    for (const entry of entries) {
      const key = String(entry.player_id ?? (entry.entry_id || entry.seat));
      const p = details.get(entry.round_id)?.participants[Number(entry.seat)];
      if (!p) continue;
      let person = people.get(key);
      if (!person) {
        const label = p.covering ? '空位托管' : p.bot ? '练习人机' : `${winds[p.seat]}家`;
        person = { label, profile: p.profile, points: 0, rounds: 0, entries: 0, seats: new Set() };
        people.set(key, person);
      }
      person.points += p.points;
      person.rounds += 1;
      person.seats.add(String(entry.entry_id));
    }
    const match: MatchRecord = {
      id, code: String(table.code), mode: table.mode as MatchRecord['mode'], rules: JSON.parse(String(table.rules)),
      at: Number(table.ended_at ?? table.opened_at), end: (table.reason ?? undefined) as MatchRecord['end'], completed: rounds.length,
      participants: [...people.values()].map(({ seats, ...person }) => ({ ...person, entries: seats.size })),
    };
    return { match, rounds: rounds.map(row => ({
      id: String(row.id), round: Number(row.number), at: Number(row.at),
      points: entries.find(entry => entry.round_id === row.id && entry.player_id === playerId)?.points as number | undefined,
    })) };
  }

  delete(code: string) {
    this.db.prepare('DELETE FROM rooms WHERE code = ?').run(code);
  }

  close() {
    this.db.close();
  }

  healthy() {
    try {
      return this.db.prepare('SELECT count(*) AS count FROM rooms').get() !== undefined;
    } catch {
      return false;
    }
  }
}
