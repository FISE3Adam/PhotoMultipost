// Historique local (SQLite, volume « timing-data »). Contient des dates et des
// compteurs : ni texte, ni image, ni jeton.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const openStore = (dataDir) => {
  if (dataDir !== ':memory:') {
    mkdirSync(dataDir, { recursive: true });
  }
  const db = new DatabaseSync(
    dataDir === ':memory:' ? dataDir : join(dataDir, 'timing.sqlite')
  );
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS channels (
      id TEXT PRIMARY KEY,
      network TEXT NOT NULL,
      name TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending',
      message TEXT,
      attempted_at INTEGER,
      synced_at INTEGER,
      retry_at INTEGER,
      activity TEXT
    );
    CREATE TABLE IF NOT EXISTS posts (
      channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      published_at INTEGER NOT NULL,
      format TEXT NOT NULL,
      views INTEGER, likes INTEGER, comments INTEGER,
      saves INTEGER, shares INTEGER, clicks INTEGER,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (channel_id, id)
    ) WITHOUT ROWID;
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
  `);

  const upsertChannel = db.prepare(`
    INSERT INTO channels (id, network, name) VALUES (?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET network = excluded.network, name = excluded.name`);
  const upsertPost = db.prepare(`
    INSERT INTO posts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (channel_id, id) DO UPDATE SET
      published_at = excluded.published_at, format = excluded.format,
      -- une statistique que le réseau ne donne plus garde sa dernière valeur
      views = coalesce(excluded.views, views), likes = coalesce(excluded.likes, likes),
      comments = coalesce(excluded.comments, comments), saves = coalesce(excluded.saves, saves),
      shares = coalesce(excluded.shares, shares), clicks = coalesce(excluded.clicks, clicks),
      updated_at = excluded.updated_at`);

  const transaction = (work) => {
    db.exec('BEGIN');
    try {
      work();
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };

  return {
    // les comptes retirés de Postiz emportent leur historique
    setChannels: (channels) =>
      transaction(() => {
        for (const p of channels) {
          upsertChannel.run(p.id, p.network, p.name);
        }
        const keep = new Set(channels.map((p) => p.id));
        for (const { id } of db.prepare('SELECT id FROM channels').all()) {
          if (!keep.has(id)) {
            db.prepare('DELETE FROM posts WHERE channel_id = ?').run(id);
            db.prepare('DELETE FROM channels WHERE id = ?').run(id);
          }
        }
      }),
    channels: () =>
      db
        .prepare(
          `SELECT c.*, (SELECT count(*) FROM posts p WHERE p.channel_id = c.id) AS posts
           FROM channels c ORDER BY network, name`
        )
        .all()
        .map((p) => ({ ...p, activity: p.activity ? JSON.parse(p.activity) : null })),
    // un échec garde l'historique et la date de la dernière réussite
    setState: (id, { state, message = null, retryAt = null, now }) =>
      db
        .prepare(
          `UPDATE channels SET state = ?, message = ?, retry_at = ?, attempted_at = ? WHERE id = ?`
        )
        .run(state, message, retryAt, now, id),
    saveSync: (id, { posts, activity, message = null, now }) =>
      transaction(() => {
        for (const p of posts) {
          upsertPost.run(
            id, p.id, p.publishedAt, p.format,
            p.views, p.likes, p.comments, p.saves, p.shares, p.clicks, now
          );
        }
        db.prepare(
          `UPDATE channels SET state = 'ok', message = ?, retry_at = NULL,
             attempted_at = ?, synced_at = ?, activity = ? WHERE id = ?`
        ).run(message, now, now, activity ? JSON.stringify(activity) : null, id);
      }),
    posts: (channelId) =>
      db
        .prepare(
          `SELECT id, published_at AS publishedAt, format, views, likes, comments, saves, shares, clicks
           FROM posts WHERE channel_id = ? ORDER BY published_at, id`
        )
        .all(channelId),
    getMeta: (key) =>
      db.prepare('SELECT value FROM meta WHERE key = ?').get(key)?.value ?? null,
    setMeta: (key, value) =>
      db
        .prepare(
          'INSERT INTO meta VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value'
        )
        .run(key, String(value)),
    close: () => db.close(),
  };
};
