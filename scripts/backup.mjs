import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { statSync } from 'node:fs';

const [source, destination, ...rest] = process.argv.slice(2);
if (!source || !destination || rest.length || resolve(source) === resolve(destination)) {
  throw new Error('Usage: node scripts/backup.mjs SOURCE.sqlite NEW-BACKUP.sqlite');
}
if (!statSync(source).isFile()) throw new Error('Source must be an existing SQLite file');

process.umask(0o077);
const db = new DatabaseSync(source);
try {
  db.exec('PRAGMA busy_timeout = 5000');
  db.prepare('VACUUM INTO ?').run(resolve(destination));
} finally {
  db.close();
}
const backup = new DatabaseSync(destination, { readOnly: true });
try {
  if (backup.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' || backup.prepare('PRAGMA foreign_key_check').get()) {
    throw new Error('Backup integrity check failed');
  }
  const schema = backup.prepare('PRAGMA user_version').get()?.user_version;
  console.log(JSON.stringify({ event: 'game.backup_verified', schema, bytes: statSync(destination).size }));
} finally {
  backup.close();
}
