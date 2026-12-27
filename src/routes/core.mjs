import { getAuthEmail, getAuthInfo, unauthorized } from "../lib/clerk-auth.mjs";
import { createDb, withSchema } from "../lib/db.mjs";
import { syncContactToResend } from "../lib/resend-contacts.mjs";
import { jsonResponse } from "../lib/http.mjs";

export function handleClerkConfig(request, env, headers) {
  const pk = env.CLERK_PUBLISHABLE_KEY ?? "";
  const allowAllUsers = env.ALLOW_ALL_USERS === "true";
  return jsonResponse({ pk, allowAllUsers }, 200, headers);
}

export async function handleGetQuestions(request, env, ctx, headers) {
  let userEmail;
  try {
    userEmail = await getAuthEmail(request, env);
  } catch (err) {
    return unauthorized(err.message, headers);
  }

  const sql = createDb(env, ctx);
  try {
    const rows = await withSchema(sql, () => sql`
      SELECT
        q.lc_number,
        q.name,
        q.url,
        q.topic,
        q.difficulty,
        q.section,
        q.section_order,
        q.tags,
        COALESCE(p.is_done, false)          AS is_done,
        COALESCE(p.solution, '')            AS solution,
        COALESCE(p.notes, '')               AS notes,
        COALESCE(p.needs_review, false)     AS needs_review,
        COALESCE(p.time_complexity, '')     AS time_complexity,
        COALESCE(p.space_complexity, '')    AS space_complexity,
        COALESCE(p.ai_analysis, '')         AS ai_analysis,
        COALESCE(p.srs_interval_index, 0)   AS srs_interval_index,
        p.srs_last_reviewed_at              AS srs_last_reviewed_at,
        q.similar_problems                  AS similar_problems,
        COALESCE(q.companies_asked, '{}')   AS companies_asked,
        q.hint                              AS hint,
        p.updated_at                        AS updated_at,
        p.solved_at                         AS solved_at
      FROM questions q
      LEFT JOIN progress p
        ON p.lc_number = q.lc_number
       AND p.user_email = ${userEmail}
      ORDER BY q.section_order ASC, q.lc_number ASC
    `);
    return jsonResponse({ ok: true, questions: rows }, 200, headers);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, 500, headers);
  } finally {
    sql.__closeAfter();
  }
}

export async function handleGetProgress(request, env, ctx, headers) {
  let userEmail;
  try {
    ({ email: userEmail } = await getAuthInfo(request, env));
  } catch (err) {
    return unauthorized(err.message, headers);
  }

  const sql = createDb(env, ctx);
  try {
    const rows = await sql`
      SELECT
        lc_number,
        COALESCE(is_done, false)          AS is_done,
        COALESCE(solution, '')            AS solution,
        COALESCE(notes, '')               AS notes,
        COALESCE(needs_review, false)     AS needs_review,
        COALESCE(time_complexity, '')     AS time_complexity,
        COALESCE(space_complexity, '')    AS space_complexity,
        COALESCE(ai_analysis, '')         AS ai_analysis,
        COALESCE(srs_interval_index, 0)   AS srs_interval_index,
        srs_last_reviewed_at,
        updated_at,
        solved_at
      FROM progress
      WHERE user_email = ${userEmail}
    `;
    return jsonResponse({ ok: true, progress: rows }, 200, headers);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, 500, headers);
  } finally {
    sql.__closeAfter();
  }
}

export async function handleUpdateProgress(request, env, ctx, headers) {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405, headers);
  }

  let userEmail;
  try {
    userEmail = await getAuthEmail(request, env);
  } catch (err) {
    return unauthorized(err.message, headers);
  }

  let body;
  try {
    body = (await request.json()) || {};
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400, headers);
  }

  const {
    lc_number,
    is_done,
    solution,
    notes,
    needs_review,
    time_complexity,
    space_complexity,
    ai_analysis,
    solved_at,
    srs_interval_index,
    srs_last_reviewed_at,
  } = body;

  if (!lc_number) {
    return jsonResponse({ error: "lc_number required" }, 400, headers);
  }

  const sql = createDb(env, ctx);
  try {
    await sql`
      INSERT INTO progress (
        lc_number, user_email, is_done, solution, notes, needs_review,
        time_complexity, space_complexity, ai_analysis,
        updated_at, solved_at, srs_interval_index, srs_last_reviewed_at
      )
      VALUES (
        ${lc_number}, ${userEmail}, ${is_done ?? false}, ${solution ?? ""},
        ${notes ?? ""}, ${needs_review ?? false},
        ${time_complexity ?? ""}, ${space_complexity ?? ""}, ${ai_analysis ?? ""},
        NOW(), ${solved_at || null}, ${srs_interval_index ?? 0}, ${srs_last_reviewed_at || null}
      )
      ON CONFLICT (lc_number, user_email) DO UPDATE SET
        is_done              = EXCLUDED.is_done,
        solution             = EXCLUDED.solution,
        notes                = EXCLUDED.notes,
        needs_review         = EXCLUDED.needs_review,
        time_complexity      = EXCLUDED.time_complexity,
        space_complexity     = EXCLUDED.space_complexity,
        ai_analysis          = EXCLUDED.ai_analysis,
        solved_at            = EXCLUDED.solved_at,
        srs_interval_index   = EXCLUDED.srs_interval_index,
        srs_last_reviewed_at = EXCLUDED.srs_last_reviewed_at,
        updated_at           = NOW()
    `;

    // Update last_active without blocking the response.
    const updateLastActive = sql`UPDATE users SET last_active = NOW() WHERE email = ${userEmail}`
      .catch(() => {})
      .finally(() => sql.end({ timeout: 2 }).catch(() => {}));
    if (ctx?.waitUntil) {
      ctx.waitUntil(updateLastActive);
    } else {
      await updateLastActive;
    }

    return jsonResponse({ ok: true }, 200, headers);
  } catch (err) {
    sql.__closeAfter();
    return jsonResponse({ ok: false, error: err.message }, 500, headers);
  }
}

export async function handleGetUserSettings(request, env, ctx, headers) {
  let userEmail, clerkId, clerkName;
  try {
    ({ email: userEmail, clerkId, name: clerkName } = await getAuthInfo(request, env));
  } catch (err) {
    return unauthorized(err.message, headers);
  }

  const checkOnly = new URL(request.url).searchParams.get("check") === "1";
  const sql = createDb(env, ctx);
  try {
    // Pure read-only SELECT for background polls (zero write churn / lets DB sleep when idle).
    let row;
    if (checkOnly) {
      [row] = await withSchema(sql, () => sql`
        SELECT is_subscribed, reminders_enabled, reminder_email, name, phone, role, clerk_name, image_url, ai_access, ai_daily_limit
        FROM users
        WHERE email = ${userEmail}
        LIMIT 1
      `);
    }

    if (!row) {
      [row] = await withSchema(sql, () => sql`
        INSERT INTO users (email, clerk_id, name, clerk_name, image_url, last_active)
        VALUES (${userEmail}, ${clerkId}, ${clerkName}, ${clerkName}, ${null}, NOW())
        ON CONFLICT (email) DO UPDATE SET
          clerk_id   = EXCLUDED.clerk_id,
          clerk_name = COALESCE(EXCLUDED.clerk_name, users.clerk_name),
          name       = COALESCE(NULLIF(users.name, ''), EXCLUDED.clerk_name),
          image_url  = COALESCE(EXCLUDED.image_url, users.image_url),
          last_active = CASE
            WHEN users.last_active IS NULL OR users.last_active < NOW() - INTERVAL '5 minutes'
            THEN NOW()
            ELSE users.last_active
          END
        RETURNING is_subscribed, reminders_enabled, reminder_email, name, phone, role, clerk_name, image_url, ai_access, ai_daily_limit,
                  (xmax = 0) AS is_new_user
      `);

      // Automatically register newly signed-up users in Resend Marketing (General segment)
      if (row?.is_new_user && ctx?.waitUntil) {
        ctx.waitUntil(
          syncContactToResend(env, {
            email: userEmail,
            name: row.clerk_name || row.name || clerkName,
            isSubscribed: !!row.is_subscribed,
            unsubscribed: false,
          })
        );
      }
    }

    if (!row) {
      return jsonResponse({ ok: false, error: "User not found" }, 404, headers);
    }

    return jsonResponse(
      {
        ok: true,
        is_subscribed: row.is_subscribed ?? false,
        reminders_enabled: row.reminders_enabled ?? false,
        reminder_email: row.reminder_email ?? null,
        user_name: row.name ?? null,
        user_phone: row.phone ?? null,
        user_role: row.role ?? "USER",
        clerk_name: row.clerk_name ?? null,
        image_url: row.image_url ?? null,
        ai_access: row.ai_access ?? true,
        ai_daily_limit: row.ai_daily_limit ?? 4,
      },
      200,
      headers
    );
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, 500, headers);
  } finally {
    sql.__closeAfter();
  }
}

export async function handleUpdateReminderSettings(request, env, ctx, headers) {
  if (request.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405, headers });
  }

  let userEmail;
  try {
    userEmail = await getAuthEmail(request, env);
  } catch (err) {
    return unauthorized(err.message, headers);
  }

  let body;
  try {
    body = (await request.json()) || {};
  } catch {
    return jsonResponse({ ok: false, error: "Invalid JSON" }, 400, headers);
  }

  const { reminders_enabled, reminder_email, name, phone } = body;
  const sql = createDb(env, ctx);
  try {
    await withSchema(sql, () => sql`
      UPDATE users
      SET reminders_enabled = ${!!reminders_enabled},
          reminder_email    = ${reminder_email?.trim() || null},
          name              = ${name?.trim() || null},
          phone             = ${phone?.trim() || null}
      WHERE email = ${userEmail}
    `);
    return jsonResponse({ ok: true }, 200, headers);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, 500, headers);
  } finally {
    sql.__closeAfter();
  }
}

export async function handleAddQuestion(request, env, ctx, headers) {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405, headers);
  }

  let userEmail;
  try {
    userEmail = await getAuthEmail(request, env);
  } catch (err) {
    return unauthorized(err.message, headers);
  }

  let body = {};
  try {
    body = (await request.json()) || {};
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400, headers);
  }

  const sql = createDb(env, ctx);
  try {
    const [userRow] = await withSchema(
      sql,
      () => sql`SELECT role FROM users WHERE email = ${userEmail}`
    );
    if (!userRow || userRow.role !== "ADMIN") {
      return jsonResponse({ ok: false, error: "Admin access required" }, 403, headers);
    }

    const { lc_number, name, url, topic, difficulty, section, section_order, tags } = body;
    if (!lc_number || !name || !url || !topic || !difficulty || !section) {
      return jsonResponse(
        { error: "lc_number, name, url, topic, difficulty, section are required" },
        400,
        headers
      );
    }
    if (!["Easy", "Medium", "Hard"].includes(difficulty)) {
      return jsonResponse(
        { error: "difficulty must be Easy, Medium, or Hard" },
        400,
        headers
      );
    }

    const tagsArr = Array.isArray(tags)
      ? tags
      : tags
        ? String(tags).split(",").map((t) => t.trim()).filter(Boolean)
        : [];
    const secOrder = section_order ?? 99;

    const result = await withSchema(sql, () => sql`
      INSERT INTO questions (lc_number, name, url, topic, difficulty, section, section_order, tags)
      VALUES (${lc_number}, ${name}, ${url}, ${topic}, ${difficulty}, ${section}, ${secOrder}, ${tagsArr})
      RETURNING *
    `);
    return jsonResponse({ ok: true, question: result[0] }, 201, headers);
  } catch (err) {
    if (err.code === "23505" || (err.message && err.message.includes("unique"))) {
      return jsonResponse({ ok: false, error: `LC #${body.lc_number} already exists` }, 409, headers);
    }
    return jsonResponse({ ok: false, error: err.message }, 500, headers);
  } finally {
    sql.__closeAfter();
  }
}

export async function handleUpdateQuestion(request, env, ctx, headers) {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405, headers);
  }

  try {
    await getAuthEmail(request, env);
  } catch (err) {
    return unauthorized(err.message, headers);
  }

  let body;
  try {
    body = (await request.json()) || {};
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400, headers);
  }

  const { lc_number, similar_problems, hint } = body;
  if (!lc_number) {
    return jsonResponse({ error: "lc_number required" }, 400, headers);
  }

  const sql = createDb(env, ctx);
  try {
    if (similar_problems !== undefined && hint !== undefined) {
      await sql`
        UPDATE questions
        SET similar_problems = ${similar_problems}, hint = ${hint}
        WHERE lc_number = ${lc_number}
      `;
    } else if (similar_problems !== undefined) {
      await sql`
        UPDATE questions
        SET similar_problems = ${similar_problems}
        WHERE lc_number = ${lc_number}
      `;
    } else if (hint !== undefined) {
      await sql`
        UPDATE questions
        SET hint = ${hint}
        WHERE lc_number = ${lc_number}
      `;
    }
    return jsonResponse({ ok: true }, 200, headers);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, 500, headers);
  } finally {
    sql.__closeAfter();
  }
}
