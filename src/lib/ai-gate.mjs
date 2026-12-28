import { Redis } from "@upstash/redis";
import { Ratelimit } from "@upstash/ratelimit";
import { jsonResponse } from "./http.mjs";

const ADMIN_EMAIL = "arindamparia321@gmail.com";
const CACHE_TTL_S = 600;

function createRedisClients(env) {
  if (!env?.UPSTASH_REDIS_REST_URL || !env?.UPSTASH_REDIS_REST_TOKEN) {
    return { redis: null, rl1s: null, rl1m: null, rl1h: null };
  }
  try {
    const redis = new Redis({
      url: env.UPSTASH_REDIS_REST_URL,
      token: env.UPSTASH_REDIS_REST_TOKEN,
    });
    return {
      redis,
      rl1s: new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(1, "1 s"), prefix: "rl1s" }),
      rl1m: new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(20, "1 m"), prefix: "rl1m" }),
      rl1h: new Ratelimit({ redis, limiter: Ratelimit.slidingWindow(200, "60 m"), prefix: "rl1h" }),
    };
  } catch {
    return { redis: null, rl1s: null, rl1m: null, rl1h: null };
  }
}

function cacheKey(email) {
  return `ai_gate:${email}`;
}

async function getCachedRow(redis, email) {
  if (!redis) return null;
  try {
    return await redis.get(cacheKey(email));
  } catch {
    return null;
  }
}

async function setCachedRow(redis, email, row) {
  if (!redis) return;
  try {
    await redis.set(cacheKey(email), row, { ex: CACHE_TTL_S });
  } catch {}
}

export async function invalidateAccessCache(env, email) {
  const { redis } = createRedisClients(env);
  if (!redis) return;
  try {
    await redis.del(cacheKey(email));
  } catch {}
}

function blocked429(headers, retryAfter, message) {
  return jsonResponse(
    { ok: false, error: "rate_limited", message },
    429,
    { ...headers, "Retry-After": String(retryAfter) }
  );
}

async function checkRateLimits(sql, clients, userEmail, fnName, headers) {
  const id = `${fnName}:${userEmail}`;
  const { rl1s, rl1m, rl1h } = clients;

  if (rl1s && rl1m && rl1h) {
    try {
      const [r1s, r1m, r1h] = await Promise.all([
        rl1s.limit(id),
        rl1m.limit(id),
        rl1h.limit(id),
      ]);
      if (!r1s.success) {
        return blocked429(headers, 1, "Slow down — 1 message per second please.");
      }
      if (!r1m.success) {
        const wait = Math.ceil((r1m.reset - Date.now()) / 1000);
        return blocked429(
          headers,
          wait,
          `Too many requests. You can send up to 20 messages per minute. Try again in ${wait}s.`
        );
      }
      if (!r1h.success) {
        const wait = Math.ceil((r1h.reset - Date.now()) / 1000);
        return blocked429(
          headers,
          wait,
          `Hourly limit reached. You can send up to 200 messages per hour. Resets in ${Math.ceil(wait / 60)} min.`
        );
      }
      return null;
    } catch { /* fall through to Postgres */ }
  }

  try {
    const windowStart = new Date(Math.floor(Date.now() / 60000) * 60000).toISOString();
    const [row] = await sql`
      INSERT INTO ai_rate_limits (user_email, window_start, count)
      VALUES (${userEmail}, ${windowStart}, 1)
      ON CONFLICT (user_email, window_start)
      DO UPDATE SET count = ai_rate_limits.count + 1
      RETURNING count
    `;
    if (row.count > 20) {
      await sql`
        UPDATE ai_rate_limits SET count = count - 1
        WHERE user_email = ${userEmail} AND window_start = ${windowStart}
      `;
      return blocked429(headers, 30, "Too many requests. Please wait a moment.");
    }
  } catch { /* fail open */ }

  return null;
}

let usageTableReady = false;
async function ensureUsageTable(sql) {
  if (usageTableReady) return;
  await sql`
    CREATE TABLE IF NOT EXISTS ai_daily_usage (
      user_email TEXT    NOT NULL,
      day        DATE    NOT NULL,
      count      INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_email, day)
    )
  `;
  usageTableReady = true;
}

const utcDay = () => new Date().toISOString().slice(0, 10);

async function consumeDailyUse(sql, userEmail, limit) {
  if (limit <= 0) return { allowed: false, count: 0 };
  try {
    const rows = await sql`
      INSERT INTO ai_daily_usage (user_email, day, count)
      VALUES (${userEmail}, ${utcDay()}, 1)
      ON CONFLICT (user_email, day)
      DO UPDATE SET count = ai_daily_usage.count + 1
      WHERE ai_daily_usage.count < ${limit}
      RETURNING count
    `;
    if (rows.length > 0) {
      return { allowed: true, count: Number(rows[0].count) };
    }
    return { allowed: false, count: limit };
  } catch (err) {
    if (err?.code === "42P01" || /does not exist/i.test(err?.message || "")) {
      await ensureUsageTable(sql);
      const rows = await sql`
        INSERT INTO ai_daily_usage (user_email, day, count)
        VALUES (${userEmail}, ${utcDay()}, 1)
        ON CONFLICT (user_email, day)
        DO UPDATE SET count = ai_daily_usage.count + 1
        WHERE ai_daily_usage.count < ${limit}
        RETURNING count
      `;
      if (rows.length > 0) {
        return { allowed: true, count: Number(rows[0].count) };
      }
      return { allowed: false, count: limit };
    }
    throw err;
  }
}

export async function getDailyUsage(sql, userEmail) {
  try {
    const [row] = await sql`
      SELECT count FROM ai_daily_usage
      WHERE user_email = ${userEmail} AND day = ${utcDay()}
      LIMIT 1
    `;
    return Number(row?.count ?? 0);
  } catch (err) {
    if (err?.code === "42P01" || /does not exist/i.test(err?.message || "")) {
      return 0;
    }
    throw err;
  }
}

export async function refundDailyUse(sql, userEmail) {
  if (userEmail === ADMIN_EMAIL) return null;
  try {
    const rows = await sql`
      UPDATE ai_daily_usage SET count = count - 1
      WHERE user_email = ${userEmail} AND day = ${utcDay()} AND count > 0
      RETURNING count
    `;
    return rows.length ? Number(rows[0].count) : 0;
  } catch {
    return null;
  }
}

export async function aiGate(env, sql, userEmail, headers, opts = {}) {
  const { skipDailyLimit = false, skipPerMinute = false, fnName = "ai", quotaOut = null } = opts;
  if (userEmail === ADMIN_EMAIL) {
    if (quotaOut) {
      Object.assign(quotaOut, { unlimited: true, used: 0, limit: null, remaining: null });
    }
    return null;
  }

  const clients = createRedisClients(env);

  if (!skipPerMinute) {
    const rlBlocked = await checkRateLimits(sql, clients, userEmail, fnName, headers);
    if (rlBlocked) return rlBlocked;
  }

  if (!skipDailyLimit) {
    try {
      let row = await getCachedRow(clients.redis, userEmail);
      if (!row || row.role === undefined) {
        const [fetched] = await sql`
          SELECT ai_access, ai_daily_limit, is_subscribed, role
          FROM users WHERE email = ${userEmail} LIMIT 1
        `;
        row = fetched ?? {};
        await setCachedRow(clients.redis, userEmail, row);
      }

      if (row.role === "ADMIN") {
        if (quotaOut) {
          Object.assign(quotaOut, { unlimited: true, used: 0, limit: null, remaining: null });
        }
        return null;
      }

      if (row.ai_access === false) {
        return jsonResponse(
          {
            ok: false,
            error: "ai_access_denied",
            message: "AI access is not enabled for your account. Please contact support.",
          },
          403,
          headers
        );
      }

      const baseLimit = Number.isFinite(Number(row.ai_daily_limit)) ? Number(row.ai_daily_limit) : 4;
      const dailyLimit = row.is_subscribed && baseLimit < 10 ? 10 : Math.max(0, baseLimit);

      const consumption = await consumeDailyUse(sql, userEmail, dailyLimit);
      const quota = {
        unlimited: false,
        used: consumption.count,
        limit: dailyLimit,
        remaining: Math.max(0, dailyLimit - consumption.count),
      };
      if (quotaOut) Object.assign(quotaOut, quota);

      if (!consumption.allowed) {
        return jsonResponse(
          {
            ok: false,
            error: "daily_limit_reached",
            message: `Daily limit reached (${dailyLimit}/${dailyLimit} used). Resets at midnight UTC.`,
            quota,
          },
          429,
          headers
        );
      }
    } catch (err) {
      // Fail closed on daily quota checks so hard limits cannot be bypassed by DB blips.
      console.error(JSON.stringify({ level: "error", message: "aiGate daily quota check failed", error: err?.message }));
      return jsonResponse(
        {
          ok: false,
          error: "quota_check_failed",
          message: "Could not verify your daily AI limit right now. Please try again shortly.",
        },
        503,
        headers
      );
    }
  }

  return null;
}
