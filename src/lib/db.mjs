/**
 * Database client for Cloudflare Workers + Hyperdrive (Neon Postgres in Singapore).
 *
 * Uses postgres.js over Hyperdrive's transaction pooler:
 *  - prepare: true   (default; required for Hyperdrive prepared-statement compatibility)
 *  - fetch_types: true (default; keeps TEXT[] and INTEGER[] as native JS arrays)
 *  - max: 5          (recommended per Worker isolate)
 */
import postgres from "postgres";

export function createDb(env, ctx) {
  const connStr = env.HYPERDRIVE?.connectionString || env.NEON_DATABASE_URL;
  if (!connStr) {
    throw new Error("HYPERDRIVE binding or NEON_DATABASE_URL is not configured");
  }
  const sql = postgres(connStr, {
    max: 5,
    prepare: true,
    fetch_types: true,
    idle_timeout: 5,
    connect_timeout: 15,
  });

  if (ctx?.waitUntil) {
    // Allow callers to clean up automatically after the response is sent.
    sql.__closeAfter = () => ctx.waitUntil(sql.end({ timeout: 2 }).catch(() => {}));
  } else {
    sql.__closeAfter = () => {};
  }
  return sql;
}

export function isMissingSchemaError(err) {
  return (
    err?.code === "42703" ||
    err?.code === "42P01" ||
    /does not exist/i.test(err?.message || "")
  );
}

export async function withSchema(sql, fn) {
  try {
    return await fn();
  } catch (err) {
    if (!isMissingSchemaError(err)) throw err;
    await initSchema(sql);
    return await fn();
  }
}

export async function initSchema(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS questions (
      id            SERIAL PRIMARY KEY,
      lc_number     INTEGER NOT NULL UNIQUE,
      name          TEXT NOT NULL,
      url           TEXT NOT NULL,
      topic         TEXT NOT NULL,
      difficulty    TEXT NOT NULL CHECK (difficulty IN ('Easy','Medium','Hard')),
      section       TEXT NOT NULL,
      section_order INTEGER NOT NULL DEFAULT 99,
      tags          TEXT[] DEFAULT '{}',
      created_at    TIMESTAMPTZ DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS users (
      id         SERIAL PRIMARY KEY,
      email      TEXT NOT NULL UNIQUE,
      clerk_id   TEXT,
      name       TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS progress (
      id          SERIAL PRIMARY KEY,
      lc_number   INTEGER NOT NULL UNIQUE REFERENCES questions(lc_number) ON DELETE CASCADE,
      is_done     BOOLEAN DEFAULT FALSE,
      solution    TEXT DEFAULT '',
      notes       TEXT DEFAULT '',
      updated_at  TIMESTAMPTZ DEFAULT NOW()
    )
  `;

  try {
    await sql`ALTER TABLE questions ADD COLUMN IF NOT EXISTS similar_problems INTEGER[] DEFAULT NULL`;
    await sql`ALTER TABLE questions ADD COLUMN IF NOT EXISTS companies_asked TEXT[] DEFAULT '{}'`;
    await sql`ALTER TABLE questions ADD COLUMN IF NOT EXISTS hint TEXT DEFAULT NULL`;
  } catch (e) {
    if (!e?.message?.includes("already exists")) { /* ignore */ }
  }

  try {
    await sql`ALTER TABLE progress ADD COLUMN IF NOT EXISTS needs_review BOOLEAN DEFAULT FALSE`;
    await sql`ALTER TABLE progress ADD COLUMN IF NOT EXISTS time_complexity TEXT DEFAULT ''`;
    await sql`ALTER TABLE progress ADD COLUMN IF NOT EXISTS space_complexity TEXT DEFAULT ''`;
    await sql`ALTER TABLE progress ADD COLUMN IF NOT EXISTS srs_interval_index INTEGER DEFAULT 0`;
    await sql`ALTER TABLE progress ADD COLUMN IF NOT EXISTS srs_last_reviewed_at TIMESTAMPTZ DEFAULT NULL`;
    await sql`ALTER TABLE progress ADD COLUMN IF NOT EXISTS ai_analysis TEXT DEFAULT ''`;
    await sql`ALTER TABLE progress ADD COLUMN IF NOT EXISTS solved_at TIMESTAMPTZ DEFAULT NULL`;
  } catch {}

  try {
    await sql`
      ALTER TABLE progress
      ADD COLUMN IF NOT EXISTS user_email TEXT NOT NULL DEFAULT ''
    `;
  } catch {}

  try { await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_subscribed BOOLEAN DEFAULT FALSE`; } catch {}
  try { await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS reminders_enabled BOOLEAN DEFAULT FALSE`; } catch {}
  try { await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS reminder_email TEXT`; } catch {}
  try { await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT`; } catch {}
  try { await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'USER'`; } catch {}
  try { await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS clerk_name TEXT`; } catch {}
  try { await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS last_active TIMESTAMPTZ`; } catch {}
  try { await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS broadcast_unsubscribed BOOLEAN DEFAULT FALSE`; } catch {}
  try { await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS image_url TEXT`; } catch {}
  try { await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS ai_access BOOLEAN NOT NULL DEFAULT TRUE`; } catch {}
  try { await sql`UPDATE users SET ai_access = TRUE WHERE ai_access = FALSE`; } catch {}
  try { await sql`CREATE INDEX IF NOT EXISTS idx_users_ai_access ON users(ai_access) WHERE ai_access = TRUE`; } catch {}
  try { await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS ai_daily_limit INTEGER NOT NULL DEFAULT 4`; } catch {}
  try { await sql`UPDATE users SET last_active = created_at WHERE last_active IS NULL`; } catch {}
  try { await sql`UPDATE users SET clerk_name = name WHERE clerk_name IS NULL AND name IS NOT NULL`; } catch {}

  try {
    await sql`ALTER TABLE progress DROP CONSTRAINT IF EXISTS progress_lc_number_key`;
  } catch {}

  try {
    await sql`
      DO $$ BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint WHERE conname = 'progress_lc_user_unique'
        ) THEN
          ALTER TABLE progress
            ADD CONSTRAINT progress_lc_user_unique UNIQUE (lc_number, user_email);
        END IF;
      END $$
    `;
  } catch {}

  try {
    await sql`CREATE INDEX IF NOT EXISTS idx_progress_user_email ON progress(user_email)`;
    await sql`CREATE INDEX IF NOT EXISTS idx_progress_lc_user ON progress(lc_number, user_email)`;
    await sql`CREATE INDEX IF NOT EXISTS idx_questions_section_order ON questions(section_order, lc_number)`;
    await sql`CREATE INDEX IF NOT EXISTS idx_users_email ON users(email)`;
    await sql`CREATE INDEX IF NOT EXISTS idx_progress_user_done_solved ON progress(user_email, solved_at) WHERE is_done = TRUE`;
    await sql`CREATE INDEX IF NOT EXISTS idx_progress_user_is_done ON progress(user_email) WHERE is_done = TRUE`;
  } catch {}

  try {
    await sql`
      CREATE TABLE IF NOT EXISTS feedback (
        id         SERIAL PRIMARY KEY,
        user_email TEXT NOT NULL,
        user_name  TEXT,
        message    TEXT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback(created_at DESC)`;
  } catch {}

  try { await sql`ALTER TABLE feedback ADD COLUMN IF NOT EXISTS is_genuine BOOLEAN DEFAULT TRUE`; } catch {}
  try { await sql`ALTER TABLE feedback ADD COLUMN IF NOT EXISTS ai_category TEXT`; } catch {}

  try {
    await sql`
      CREATE TABLE IF NOT EXISTS ai_rate_limits (
        user_email   TEXT        NOT NULL,
        window_start TIMESTAMPTZ NOT NULL,
        count        INTEGER     NOT NULL DEFAULT 0,
        PRIMARY KEY (user_email, window_start)
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_rate_limits_user ON ai_rate_limits(user_email)`;
    await sql`DELETE FROM ai_rate_limits WHERE window_start < NOW() - INTERVAL '1 hour'`;
  } catch {}

  try {
    await sql`
      CREATE TABLE IF NOT EXISTS ghost_cache (
        id SERIAL PRIMARY KEY,
        lc_number INTEGER NOT NULL REFERENCES questions(lc_number) ON DELETE CASCADE,
        language TEXT NOT NULL,
        json_data JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (lc_number, language)
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_ghost_cache_lookup ON ghost_cache(lc_number, language)`;
  } catch (e) {
    console.error(JSON.stringify({ level: "error", message: "ghost_cache migration error", error: e.message }));
  }
}
