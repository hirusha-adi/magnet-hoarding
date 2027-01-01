import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export function openDatabase(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(join(directory, 'magnets.sqlite'))
  db.function('fold', { deterministic: true }, value => value.toLowerCase())
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      salt BLOB NOT NULL
    );
    INSERT OR IGNORE INTO settings VALUES (1, randomblob(32));

    CREATE TABLE IF NOT EXISTS access_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      digest BLOB UNIQUE NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
      createdAt TEXT NOT NULL,
      lastUsedAt TEXT
    );
    CREATE TABLE IF NOT EXISTS sessions (
      digest TEXT PRIMARY KEY,
      keyId INTEGER NOT NULL REFERENCES access_keys(id) ON DELETE CASCADE,
      expiresAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_key ON sessions(keyId);

    CREATE TABLE IF NOT EXISTS agent_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      adminId INTEGER NOT NULL REFERENCES access_keys(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      digest TEXT UNIQUE NOT NULL,
      createdAt TEXT NOT NULL,
      lastUsedAt TEXT
    );

    CREATE TABLE IF NOT EXISTS magnets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      uri TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS magnets_uri ON magnets(uri);
    CREATE TABLE IF NOT EXISTS magnet_tags (
      magnetId INTEGER NOT NULL REFERENCES magnets(id) ON DELETE CASCADE,
      folded TEXT NOT NULL,
      name TEXT NOT NULL,
      position INTEGER NOT NULL,
      PRIMARY KEY (magnetId, folded)
    );
    CREATE INDEX IF NOT EXISTS tags_by_name ON magnet_tags(folded, name);

    CREATE TABLE IF NOT EXISTS images (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      magnetId INTEGER NOT NULL REFERENCES magnets(id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      thumbnail BLOB,
      data BLOB NOT NULL
    );
    CREATE INDEX IF NOT EXISTS images_magnet ON images(magnetId, position);

    -- Keep the displayed author even if their access key is later revoked.
    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      magnetId INTEGER NOT NULL REFERENCES magnets(id) ON DELETE CASCADE,
      author TEXT NOT NULL,
      role TEXT NOT NULL,
      body TEXT NOT NULL,
      createdAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS comments_magnet ON comments(magnetId);
  `)
  return db
}

// Only synchronous SQLite work belongs inside a transaction.
export function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
