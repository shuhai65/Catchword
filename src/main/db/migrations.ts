export interface Migration {
  version: number
  up: string
}

/** 迁移只增不改（见 docs/03-data-model.md §4） */
export const migrations: Migration[] = [
  {
    version: 1,
    up: `
CREATE TABLE notes (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  source          TEXT    NOT NULL CHECK (source IN ('screenshot','input','clipboard')),
  source_lang     TEXT    NOT NULL DEFAULT 'en',
  target_lang     TEXT    NOT NULL DEFAULT 'zh-CN',
  original_text   TEXT    NOT NULL,
  ocr_text        TEXT,
  corrected_text  TEXT    NOT NULL,
  translated_text TEXT    NOT NULL,
  screenshot_path TEXT,
  model           TEXT,
  elapsed_ms      INTEGER,
  starred         INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_notes_created ON notes(created_at DESC);

CREATE TABLE words (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  lemma         TEXT    NOT NULL UNIQUE,
  word          TEXT    NOT NULL,
  phonetic      TEXT    NOT NULL DEFAULT '',
  pos           TEXT    NOT NULL DEFAULT '',
  meaning_zh    TEXT    NOT NULL,
  lookups       INTEGER NOT NULL DEFAULT 1,
  first_seen_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_seen_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_words_last_seen ON words(last_seen_at DESC);

CREATE TABLE note_words (
  note_id         INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  word_id         INTEGER NOT NULL REFERENCES words(id) ON DELETE CASCADE,
  surface         TEXT    NOT NULL,
  context_meaning TEXT    NOT NULL,
  example         TEXT    NOT NULL DEFAULT '',
  key_rank        INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (note_id, word_id)
);
CREATE INDEX idx_note_words_word ON note_words(word_id);
`,
  },
  {
    // v2：笔记与生词本解耦——note_words 保存关键词快照（lemma/phonetic/pos），
    // 删除生词本单词不再连带删除笔记关键词（word_id 置空），删除笔记也不再影响生词本
    version: 2,
    up: `
CREATE TABLE note_words_v2 (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id         INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
  word_id         INTEGER REFERENCES words(id) ON DELETE SET NULL,
  surface         TEXT    NOT NULL,
  lemma           TEXT    NOT NULL DEFAULT '',
  phonetic        TEXT    NOT NULL DEFAULT '',
  pos             TEXT    NOT NULL DEFAULT '',
  context_meaning TEXT    NOT NULL,
  example         TEXT    NOT NULL DEFAULT '',
  key_rank        INTEGER NOT NULL DEFAULT 0
);
INSERT INTO note_words_v2 (note_id, word_id, surface, lemma, phonetic, pos, context_meaning, example, key_rank)
SELECT nw.note_id, nw.word_id, nw.surface, w.lemma, w.phonetic, w.pos, nw.context_meaning, nw.example, nw.key_rank
FROM note_words nw JOIN words w ON w.id = nw.word_id;
DROP TABLE note_words;
ALTER TABLE note_words_v2 RENAME TO note_words;
CREATE INDEX idx_note_words_note ON note_words(note_id);
CREATE INDEX idx_note_words_word ON note_words(word_id);
`,
  },
  {
    // v3：播客模块（见 docs/03-data-model.md §10）——只新增表，不改动 notes / words / note_words
    version: 3,
    up: `
CREATE TABLE podcasts (
  id              TEXT PRIMARY KEY,
  feed_url        TEXT NOT NULL UNIQUE,
  title           TEXT NOT NULL,
  author          TEXT NOT NULL DEFAULT '',
  description     TEXT NOT NULL DEFAULT '',
  artwork_url     TEXT NOT NULL DEFAULT '',
  site_url        TEXT NOT NULL DEFAULT '',
  language        TEXT NOT NULL DEFAULT '',
  source          TEXT NOT NULL DEFAULT 'rss' CHECK (source IN ('rss','apple','xyz','youtube')),
  etag            TEXT NOT NULL DEFAULT '',
  last_modified   TEXT NOT NULL DEFAULT '',
  last_fetched_at TEXT NOT NULL DEFAULT '',
  subscribed_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  sort_order      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE episodes (
  id              TEXT PRIMARY KEY,
  podcast_id      TEXT NOT NULL REFERENCES podcasts(id) ON DELETE CASCADE,
  guid            TEXT NOT NULL DEFAULT '',
  title           TEXT NOT NULL,
  description     TEXT NOT NULL DEFAULT '',
  audio_url       TEXT NOT NULL DEFAULT '',
  page_url        TEXT NOT NULL DEFAULT '',
  artwork_url     TEXT NOT NULL DEFAULT '',
  duration_sec    INTEGER NOT NULL DEFAULT 0,
  published_at    TEXT NOT NULL DEFAULT '',
  transcript_url  TEXT NOT NULL DEFAULT '',
  transcript_type TEXT NOT NULL DEFAULT '',
  played          INTEGER NOT NULL DEFAULT 0,
  played_at       TEXT NOT NULL DEFAULT '',
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_episodes_podcast_pub ON episodes(podcast_id, published_at DESC);

CREATE TABLE episode_progress (
  episode_id   TEXT PRIMARY KEY REFERENCES episodes(id) ON DELETE CASCADE,
  position_sec REAL NOT NULL DEFAULT 0,
  duration_sec REAL NOT NULL DEFAULT 0,
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE episode_transcripts (
  episode_id  TEXT PRIMARY KEY REFERENCES episodes(id) ON DELETE CASCADE,
  source      TEXT NOT NULL CHECK (source IN ('feed','asr')),
  format      TEXT NOT NULL DEFAULT '',
  cues_json   TEXT NOT NULL,
  model       TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE episode_translations (
  episode_id  TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('translation','keyword')),
  text_hash   TEXT NOT NULL,
  original    TEXT NOT NULL,
  payload     TEXT NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (episode_id, kind, text_hash)
);

CREATE TABLE episode_summaries (
  episode_id  TEXT PRIMARY KEY REFERENCES episodes(id) ON DELETE CASCADE,
  focus       TEXT NOT NULL DEFAULT '',
  user_prompt TEXT NOT NULL DEFAULT '',
  content     TEXT NOT NULL,
  model       TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE episode_queue (
  episode_id TEXT PRIMARY KEY REFERENCES episodes(id) ON DELETE CASCADE,
  position   INTEGER NOT NULL,
  added_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_episode_queue_position ON episode_queue(position);

CREATE TABLE episode_downloads (
  episode_id       TEXT PRIMARY KEY REFERENCES episodes(id) ON DELETE CASCADE,
  file_path        TEXT NOT NULL DEFAULT '',
  state            TEXT NOT NULL CHECK (state IN ('queued','downloading','paused','completed','failed','cancelled')),
  bytes_downloaded INTEGER NOT NULL DEFAULT 0,
  total_bytes      INTEGER NOT NULL DEFAULT 0,
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE episode_words (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  episode_id      TEXT NOT NULL REFERENCES episodes(id) ON DELETE CASCADE,
  word_id         INTEGER REFERENCES words(id) ON DELETE SET NULL,
  surface         TEXT NOT NULL,
  lemma           TEXT NOT NULL DEFAULT '',
  phonetic        TEXT NOT NULL DEFAULT '',
  pos             TEXT NOT NULL DEFAULT '',
  context_meaning TEXT NOT NULL,
  example         TEXT NOT NULL DEFAULT '',
  start_ms        INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_episode_words_episode ON episode_words(episode_id);
CREATE INDEX idx_episode_words_word ON episode_words(word_id);

CREATE TABLE listen_daily (
  date    TEXT PRIMARY KEY,
  seconds INTEGER NOT NULL DEFAULT 0
);
`,
  },
  {
    // v4：单词卡片复习（M10，见 docs/03-data-model.md §11）——只新增表，不改动 words
    version: 4,
    up: `
CREATE TABLE word_reviews (
  word_id          INTEGER PRIMARY KEY REFERENCES words(id) ON DELETE CASCADE,
  ease             REAL    NOT NULL DEFAULT 2.5,
  interval_days    REAL    NOT NULL DEFAULT 0,
  reps             INTEGER NOT NULL DEFAULT 0,
  lapses           INTEGER NOT NULL DEFAULT 0,
  due_at           TEXT    NOT NULL,
  last_reviewed_at TEXT    NOT NULL,
  last_rating      TEXT    NOT NULL CHECK (last_rating IN ('again','hard','good','easy')),
  created_at       TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_word_reviews_due ON word_reviews(due_at);

CREATE TABLE review_logs (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  word_id         INTEGER NOT NULL REFERENCES words(id) ON DELETE CASCADE,
  rating          TEXT    NOT NULL CHECK (rating IN ('again','hard','good','easy')),
  was_new         INTEGER NOT NULL DEFAULT 0,
  interval_before REAL    NOT NULL DEFAULT 0,
  interval_after  REAL    NOT NULL DEFAULT 0,
  ease_after      REAL    NOT NULL DEFAULT 0,
  reviewed_at     TEXT    NOT NULL
);
CREATE INDEX idx_review_logs_reviewed ON review_logs(reviewed_at);
`,
  },
  {
    // v5：复习日志记录评分前状态，用于「撤销上一张」（M10 体验增强）
    version: 5,
    up: `
ALTER TABLE review_logs ADD COLUMN prev_state TEXT NOT NULL DEFAULT '';
`,
  },
]
