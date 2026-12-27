import { Resend } from "resend";
import { getAuthInfo, unauthorized } from "../lib/clerk-auth.mjs";
import { createDb } from "../lib/db.mjs";
import { buildComebackEmail, buildMarketingComebackTemplate } from "../lib/admin-emails.mjs";
import {
  RESEND_SEGMENTS,
  sendMarketingBroadcast,
  syncAllSegmentsWithResend,
} from "../lib/resend-contacts.mjs";
import { jsonResponse, textResponse, timingSafeEqualStr } from "../lib/http.mjs";

const ADMIN_EMAIL = "arindamparia321@gmail.com";

const AUDIENCE_TO_SEGMENT = {
  inactive: RESEND_SEGMENTS.INACTIVE_7D,
  all: RESEND_SEGMENTS.GENERAL,
  subscribed: RESEND_SEGMENTS.PRO,
};

function verifyBroadcastSecret(url, env) {
  const secret = env.REMINDER_SECRET;
  const provided = url.searchParams.get("secret") || "";
  return Boolean(secret && timingSafeEqualStr(provided, secret));
}

export async function runBroadcast(env, options = {}) {
  const {
    audience = "all",
    mode = "transactional",
    customSubject = "",
    customNote = "",
    testEmail = null,
    previewOnly = false,
  } = options;

  const resend = new Resend(env.RESEND_API_KEY);
  const sql = createDb(env, null);
  const siteUrl = env.URL || "https://algotracker.xyz";
  const fromEmail = env.RESEND_FROM_EMAIL || "onboarding@resend.dev";

  try {
    const validAudience = ["all", "inactive", "subscribed", "admins"].includes(audience)
      ? audience
      : "all";

    const users = testEmail
      ? await sql`
          SELECT email,
                 COALESCE(NULLIF(TRIM(reminder_email), ''), email) AS send_to,
                 COALESCE(NULLIF(TRIM(clerk_name), ''), NULLIF(TRIM(name), ''), '') AS name
          FROM   users
          WHERE  email = ${testEmail}
          LIMIT  1
        `
      : await sql`
          SELECT email,
                 COALESCE(NULLIF(TRIM(reminder_email), ''), email) AS send_to,
                 COALESCE(NULLIF(TRIM(clerk_name), ''), NULLIF(TRIM(name), ''), '') AS name
          FROM   users
          WHERE  COALESCE(broadcast_unsubscribed, FALSE) = FALSE
            AND (
              ${validAudience} = 'all'
              OR (${validAudience} = 'inactive' AND (last_active IS NULL OR last_active < NOW() - INTERVAL '7 days'))
              OR (${validAudience} = 'subscribed' AND is_subscribed = TRUE)
              OR (${validAudience} = 'admins' AND role = 'ADMIN')
            )
          ORDER  BY created_at ASC
        `;

    if (previewOnly) {
      return {
        ok: true,
        count: users.length,
        audience: validAudience,
        marketing_supported: Boolean(AUDIENCE_TO_SEGMENT[validAudience]),
      };
    }
    if (!users.length) {
      return { ok: true, count: 0, sent: 0, total: 0, audience: validAudience, mode };
    }

    // ── Marketing Broadcast mode (0 transactional quota, live just-in-time segment sync) ──
    if (!testEmail && (mode === "marketing" || mode === "marketing_draft")) {
      const segmentId = AUDIENCE_TO_SEGMENT[validAudience];
      if (!segmentId) {
        return {
          ok: false,
          error: "Admins audience doesn't have a Marketing segment — switch to Personalized Direct.",
        };
      }

      const sync = await syncAllSegmentsWithResend(env, sql);
      if (!sync.ok) {
        return {
          ok: false,
          error: sync.error || "Could not sync Resend segments before broadcast",
          sync,
        };
      }

      const tpl = buildMarketingComebackTemplate({ customSubject, customNote, siteUrl });
      const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
      const bc = await sendMarketingBroadcast(env, {
        segmentId,
        fromEmail,
        name: `AlgoTracker ${validAudience} (${stamp} UTC)`,
        subject: tpl.subject,
        html: tpl.html,
        text: tpl.text,
        send: mode === "marketing",
      });

      if (!bc.ok) {
        return { ok: false, error: bc.error, broadcast_id: bc.id, broadcast_url: bc.url, sync };
      }

      return {
        ok: true,
        mode,
        audience: validAudience,
        total: users.length,
        sent: bc.sent ? users.length : 0,
        broadcast_id: bc.id,
        broadcast_url: bc.url,
        status: bc.status,
        sync,
      };
    }

    // ── Personalized Transactional mode (batch.send, counts toward daily cap) ──
    let sync = null;
    if (!testEmail) {
      try {
        sync = await syncAllSegmentsWithResend(env, sql);
      } catch (syncErr) {
        console.warn(JSON.stringify({ level: "warn", message: "pre-broadcast sync failed", error: syncErr.message }));
      }
    }

    const userEmails = users.map((u) => u.email);
    const [[{ total: totalQuestions }], allDone, allProblems] = await Promise.all([
      sql`SELECT COUNT(*)::int AS total FROM questions`,
      sql`
        SELECT user_email, COUNT(*)::int AS done
        FROM   progress
        WHERE  is_done    = TRUE
          AND  user_email = ANY(${userEmails})
        GROUP  BY user_email
      `,
      sql`
        SELECT u.email AS user_email, sub.name, sub.lc_number, sub.difficulty, sub.topic, sub.url
        FROM   users u
        CROSS JOIN LATERAL (
          SELECT q.name, q.lc_number, q.difficulty, q.topic, q.url
          FROM   questions q
          LEFT JOIN progress p
            ON  p.lc_number  = q.lc_number
            AND p.user_email = u.email
          WHERE  COALESCE(p.is_done, false) = false
          ORDER  BY RANDOM()
          LIMIT  1
        ) sub
        WHERE  u.email = ANY(${userEmails})
      `,
    ]);

    const total = Number(totalQuestions || 0);
    const doneMap = Object.fromEntries(allDone.map((r) => [r.user_email, Number(r.done || 0)]));
    const problemMap = Object.fromEntries(allProblems.map((r) => [r.user_email, r]));

    const buildPayload = (user) => {
      const mail = buildComebackEmail({
        user,
        problem: problemMap[user.email] || null,
        done: doneMap[user.email] || 0,
        total,
        siteUrl,
        customSubject,
        customNote,
        isTest: Boolean(testEmail),
      });
      return { from: `AlgoTracker <${fromEmail}>`, ...mail };
    };

    // Resend batch API sends up to 100 transactional emails in a single HTTP request.
    const BATCH_LIMIT = 100;
    let sent = 0;
    let failed = 0;
    const payloads = users.map(buildPayload);

    for (let i = 0; i < payloads.length; i += BATCH_LIMIT) {
      const chunk = payloads.slice(i, i + BATCH_LIMIT);
      if (chunk.length === 1) {
        const res = await resend.emails.send(chunk[0]);
        if (res?.error) failed++;
        else sent++;
      } else {
        const res = await resend.batch.send(chunk);
        if (res?.error) {
          failed += chunk.length;
          console.error(JSON.stringify({ level: "error", message: "resend batch send error", error: res.error.message || res.error }));
        } else {
          sent += Array.isArray(res?.data?.data) ? res.data.data.length : chunk.length;
        }
      }
    }

    console.log(
      JSON.stringify({
        level: "info",
        message: "broadcast complete",
        mode: testEmail ? "test" : "transactional",
        audience: testEmail ? "test" : validAudience,
        sent,
        failed,
        total: users.length,
      })
    );
    return {
      ok: true,
      mode: testEmail ? "test" : "transactional",
      sent,
      failed,
      total: users.length,
      audience: testEmail ? "test" : validAudience,
      sync,
    };
  } finally {
    await sql.end({ timeout: 2 }).catch(() => {});
  }
}

export async function handleBroadcast(request, url, env) {
  if (!verifyBroadcastSecret(url, env)) return textResponse("Unauthorized", 401);
  try {
    const audience = url.searchParams.get("audience") || "all";
    const mode = url.searchParams.get("mode") || "transactional";
    const previewOnly = url.searchParams.get("preview") === "1";
    return jsonResponse(await runBroadcast(env, { audience, mode, previewOnly }), 200);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, 500);
  }
}

export async function handleTriggerBroadcast(request, env, ctx, headers) {
  if (request.method !== "POST" && request.method !== "GET") {
    return jsonResponse({ ok: false, error: "Method not allowed" }, 405, headers);
  }

  let userEmail;
  try {
    ({ email: userEmail } = await getAuthInfo(request, env));
  } catch (err) {
    return unauthorized(err.message, headers);
  }

  const sql = createDb(env, ctx);
  try {
    if (userEmail !== ADMIN_EMAIL) {
      const [row] = await sql`SELECT role FROM users WHERE email = ${userEmail}`;
      if (!row || row.role !== "ADMIN") {
        return jsonResponse({ ok: false, error: "Forbidden: admin only" }, 403, headers);
      }
    }

    if (request.method === "GET") {
      const url = new URL(request.url);
      const audience = url.searchParams.get("audience") || "all";
      const result = await runBroadcast(env, { audience, previewOnly: true });
      return jsonResponse(result, 200, headers);
    }

    let body = {};
    try {
      body = (await request.json()) || {};
    } catch {}

    const audience = body.audience || "all";
    const mode = ["marketing", "marketing_draft", "transactional"].includes(body.mode)
      ? body.mode
      : "transactional";
    const customSubject = typeof body.custom_subject === "string" ? body.custom_subject.slice(0, 140) : "";
    const customNote = typeof body.custom_note === "string" ? body.custom_note.slice(0, 1200) : "";
    const testOnly = body.test_only === true;

    const result = await runBroadcast(env, {
      audience,
      mode,
      customSubject,
      customNote,
      testEmail: testOnly ? userEmail : null,
    });
    return jsonResponse(result, result.ok ? 200 : 502, headers);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, 500, headers);
  } finally {
    sql.__closeAfter();
  }
}

export async function handleSyncResendContacts(request, env, ctx, headers) {
  if (request.method !== "POST") {
    return jsonResponse({ ok: false, error: "Method not allowed" }, 405, headers);
  }

  let userEmail;
  try {
    ({ email: userEmail } = await getAuthInfo(request, env));
  } catch (err) {
    return unauthorized(err.message, headers);
  }

  const sql = createDb(env, ctx);
  try {
    if (userEmail !== ADMIN_EMAIL) {
      const [row] = await sql`SELECT role FROM users WHERE email = ${userEmail}`;
      if (!row || row.role !== "ADMIN") {
        return jsonResponse({ ok: false, error: "Forbidden: admin only" }, 403, headers);
      }
    }

    const result = await syncAllSegmentsWithResend(env, sql);
    return jsonResponse(result, result.ok ? 200 : 502, headers);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, 500, headers);
  } finally {
    sql.__closeAfter();
  }
}
