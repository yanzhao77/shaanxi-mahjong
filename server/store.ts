import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Room } from './rooms.ts';

export class RoomStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, updated_at INTEGER NOT NULL, payload TEXT NOT NULL);
    `);
  }

  load(since: number): Room[] {
    this.db.prepare('DELETE FROM rooms WHERE updated_at < ?').run(since);
    return this.db.prepare('SELECT payload FROM rooms').all().map(row => JSON.parse(String(row.payload)) as Room);
  }

  save(room: Room) {
    this.db.prepare(`
      INSERT INTO rooms VALUES (?, ?, ?)
      ON CONFLICT(code) DO UPDATE SET updated_at = excluded.updated_at, payload = excluded.payload
    `).run(room.code, room.updatedAt, JSON.stringify(room));
  }

  delete(code: string) {
    this.db.prepare('DELETE FROM rooms WHERE code = ?').run(code);
  }

  close() {
    this.db.close();
  }
}
