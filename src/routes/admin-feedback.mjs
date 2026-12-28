import { getAuthEmail, getAuthInfo, unauthorized } from "../lib/clerk-auth.mjs";
import { createDb } from "../lib/db.mjs";
import { invalidateAccessCache } from "../lib/ai-gate.mjs";
import { callAI, parseAIJson } from "../lib/ai-service.mjs";
import { PROMPT_INJECTION_DEFENSE } from "../lib/ai-config.mjs";
import {
  buildAiAccessEmail,
  buildComebackEmail,
  buildRoleChangeEmail,
  buildSubscriptionEmail,
  sendAdminActionEmail,
} from "../lib/admin-emails.mjs";
import { syncContactToResend, syncUnsubscribeToResend } from "../lib/resend-contacts.mjs";
import { escapeHtml, htmlResponse, jsonResponse, textResponse } from "../lib/http.mjs";

const ADMIN_EMAIL = "arindamparia321@gmail.com";

const SITE_CONTEXT = `AlgoTracker (algotracker.xyz) — DSA question progress tracker and interview prep app.

PROGRESS TRACKING: mark problems done/undone (checkbox), solved count stats (Easy/Medium/Hard totals), overall completion % progress bar, daily streak counter, "solved today" green border highlight, per-problem solution code editor (auto-save, syntax-validated), per-problem notes editor (auto-save), time/space complexity dropdowns (16 Big-O options), needs-review star flag, view toggles to hide/show solutions/notes/tags/company-pills globally

PROBLEMS: 450+ LeetCode problems + Codeforces/AtCoder/CSES support, organised into topic sections (Arrays, Strings, LinkedList, Trees, Graphs, Dynamic Programming, Binary Search, Stack/Queue, Hashing, Greedy, Backtracking, Two Pointers, Sliding Window, Bit Manipulation), Easy/Medium/Hard difficulty tags, collapsible section accordions, admin can add custom questions

SEARCH & FILTERS: real-time full-text search (title/topic/tags), difficulty filter (Easy/Medium/Hard), status filter (Done/Undone/Review/starred), company filter dropdown (527+ companies with solve progress bar and solved/total count)

COMPANY FEATURES: company pills on each problem row (sorted by frequency), 527+ company filter dropdown, Company Prep Mode (select a company → filters to only its problems, sticky session bar with solved count + elapsed time, end session → summary modal with Easy/Medium/Hard breakdown), Company Stats panel (Interview Readiness Score per company: Hard×3 + Medium×2 + Easy×1, labels: Interview Ready/On Track/Needs Work/Just Starting)

STUDY MODES: Focus Mode (select topic → strips UI to only unsolved problems in that section, auto-starts stopwatch, exit → session summary with time + problems solved by difficulty), Company Prep Mode (described above), Coding Round Mode (configure Easy+Medium+Hard count + optional company/section filter + time limit 30/45/60/90/120 min, AI disabled during session, countdown turns red in final 5 min, submit → report card with score + rating Excellent/Passed/Needs Practice)

AI FEATURES: AI Hint per problem (1-2 sentence nudge, free), AI Code Analysis (complexity extraction, LeetCode-style breakdown, approach vs optimal, code style score, auto-marks question done when AI confirms correct solution, premium only), AI Similar Problems (top 3 structurally similar problems ranked by AI, cached, clickable to jump), Smart Pick/Smart Queue (adaptive scoring: section weakness 35% + difficulty progression 25% + SRS urgency 20% + company relevance 15% + never attempted 5%; shortcut R; next suggestion slide-in card after solving)

GHOST REPLAY (Temporal Ghost Replay): available only for Hard difficulty problems, AI types out the optimal solution live with a typing animation, shows Naive Approach panel (why brute force fails), Optimal Intuition panel with time/space complexity badges, Dry Run panel (mental tracing steps), user picks language (C++ or Java) before summoning, solutions cached per problem+language, Snowy Chat sidebar (AI Q&A assistant about the solution code, chat history saved per problem in localStorage), AI disclaimer shown, auto-verifies correctness before generating

SPACED REPETITION (SRS): Anki-style review queue, intervals 1d/3d/1w/2w/1mo, due-problems banner at top of dashboard, Mark Reviewed button, morning email listing due reviews

ANALYTICS & STATS: stats bar (total solved + Easy/Medium/Hard counts + streak), global progress bar, daily goal ring (SVG fills as you solve, confetti on exact goal hit, ghost ring for over-achievement), Mastery Radar Chart (proficiency per algorithm topic), Activity Heatmap (GitHub-style daily grid, hover for count), Weakness Heatmap (section × difficulty grid coloured red→green by completion %, click cell to filter, shortcut H)

TIME MANAGEMENT: Stopwatch + Pomodoro timer (floating header widget, configurable hours+minutes), physics-based timer button (leans toward cursor, swings on hover)

GAMIFICATION: Boss Battle modal on Hard solve (fire embers, screen flashes, quotes), confetti on daily goal, daily motivational quotes widget (refresh button), streak counter

AMBIENT & UI: ambient audio player (rain/ocean/flute/chanting + FFT visualiser), dark/light theme toggle, PWA (installable on Android/iOS/Mac, offline support), responsive mobile layout, performance tiers (full/standard/lite)

REMINDERS: morning SRS review email, night solved-summary email, configurable email address, unsubscribe link

CP RESOURCES: integrated cp-algorithms.com reader (server-side CORS proxy, no new tab needed)

ACCOUNT & AUTH: Clerk auth (email + Google OAuth), user profile (name/email/phone/reminders/theme/perf tier), Premium badge shown in profile if subscribed, free + premium tier (AI Code Analysis + Ghost Replay gated behind premium/ai_access)

FEEDBACK: users can submit feedback via header button or settings page (min 5 words, max 5 per day), AI classifies into: feature_request, bug_report, suggestion, already_exists, appreciation, spam, off_topic; if already_exists AI tells user where the feature is; admins cannot submit feedback

ADMIN ONLY: add question, broadcast email to all users, view all user feedback (genuine only, with category badge: Feature Request/Bug Report/Suggestion/Already Exists/Appreciation), user management panel (search users, toggle AI access/subscription per user, set daily AI limit, see last active)

KEYBOARD SHORTCUTS: S or / (search), R (Smart Pick), F (Focus Mode), M (Coding Round), H (Weakness Heatmap), Esc (close modal)

NOT BUILT (genuinely missing): public leaderboard, friend/peer comparison, social features, video explanations, discussion comments per problem, difficulty voting, LeetCode account import/sync, native mobile app, interview scheduling, resume builder`;

async function verifyAdmin(request, env, sql) {
  const callerEmail = await getAuthEmail(request, env);
  if (callerEmail === ADMIN_EMAIL) return callerEmail;

  const [row] = await sql`SELECT role FROM users WHERE email = ${callerEmail} LIMIT 1`;
  if (!row || row.role !== "ADMIN") {
    const err = new Error("Forbidden: Admin access required");
    err.statusCode = 403;
    throw err;
  }
  return callerEmail;
}

export async function handleAdminUsers(request, url, env, ctx, headers) {
  const sql = createDb(env, ctx);
  const siteUrl = env.URL || "https://algotracker.xyz";
  try {
    let callerEmail;
    try {
      callerEmail = await verifyAdmin(request, env, sql);
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, err.statusCode || 401, headers);
    }

    if (request.method === "GET") {
      try {
        if (url.searchParams.get("stats") === "1") {
          const [[userStats], [qStats], [fbStats], [solveStats]] = await Promise.all([
            sql`
              SELECT
                COUNT(*)::int AS total_users,
                COUNT(*) FILTER (WHERE last_active >= NOW() - INTERVAL '7 days')::int AS active_7d,
                COUNT(*) FILTER (WHERE last_active IS NULL OR last_active < NOW() - INTERVAL '7 days')::int AS inactive_7d,
                COUNT(*) FILTER (WHERE is_subscribed = TRUE)::int AS subscribed,
                COUNT(*) FILTER (WHERE role = 'ADMIN')::int AS admins,
                COUNT(*) FILTER (WHERE ai_access = TRUE)::int AS ai_enabled,
                COUNT(*) FILTER (WHERE COALESCE(broadcast_unsubscribed, FALSE) = TRUE)::int AS unsubscribed
              FROM users
            `,
            sql`SELECT COUNT(*)::int AS total_questions FROM questions`,
            sql`SELECT COUNT(*)::int AS total_feedback FROM feedback WHERE is_genuine = TRUE`,
            sql`SELECT COUNT(*)::int AS total_solves FROM progress WHERE is_done = TRUE`,
          ]);
          return jsonResponse(
            {
              ok: true,
              stats: {
                ...userStats,
                total_questions: qStats?.total_questions ?? 0,
                total_feedback: fbStats?.total_feedback ?? 0,
                total_solves: solveStats?.total_solves ?? 0,
              },
            },
            200,
            headers
          );
        }

        const q = (url.searchParams.get("q") || "").trim().toLowerCase();
        const filter = (url.searchParams.get("filter") || "all").toLowerCase();
        const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") || "100", 10) || 100, 1), 200);
        const searchPattern = q ? `%${q}%` : null;

        const users = await sql`
          SELECT
            u.email,
            COALESCE(NULLIF(TRIM(u.clerk_name), ''), NULLIF(TRIM(u.name), ''), '') AS name,
            u.role,
            u.is_subscribed,
            u.ai_access,
            u.ai_daily_limit,
            COALESCE(u.reminders_enabled, FALSE) AS reminders_enabled,
            COALESCE(u.broadcast_unsubscribed, FALSE) AS broadcast_unsubscribed,
            u.image_url,
            u.last_active,
            u.created_at,
            COALESCE(p.solved_count, 0)::int AS solved_count
          FROM users u
          LEFT JOIN (
            SELECT user_email, COUNT(*) AS solved_count
            FROM progress
            WHERE is_done = TRUE
            GROUP BY user_email
          ) p ON p.user_email = u.email
          WHERE (
            ${searchPattern}::text IS NULL
            OR LOWER(u.email) LIKE ${searchPattern}
            OR LOWER(COALESCE(u.clerk_name, u.name, '')) LIKE ${searchPattern}
          )
          AND (
            ${filter} = 'all'
            OR (${filter} = 'pro' AND u.is_subscribed = TRUE)
            OR (${filter} = 'admins' AND u.role = 'ADMIN')
            OR (${filter} = 'inactive' AND (u.last_active IS NULL OR u.last_active < NOW() - INTERVAL '7 days'))
            OR (${filter} = 'free' AND COALESCE(u.is_subscribed, FALSE) = FALSE AND u.role <> 'ADMIN')
            OR (${filter} = 'ai_paused' AND u.ai_access = FALSE)
            OR (${filter} = 'unsubscribed' AND COALESCE(u.broadcast_unsubscribed, FALSE) = TRUE)
          )
          ORDER BY u.last_active DESC NULLS LAST
          LIMIT ${limit}
        `;

        return jsonResponse({ ok: true, users, caller_email: callerEmail, owner_email: ADMIN_EMAIL }, 200, headers);
      } catch (err) {
        console.error(JSON.stringify({ level: "error", message: "admin-users GET error", error: err.message }));
        return jsonResponse({ ok: false, error: "Internal server error" }, 500, headers);
      }
    }

    if (request.method === "POST") {
      try {
        const body = (await request.json()) || {};
        const { action, target_email, value, send_email = true } = body;

        const validActions = [
          "set_ai_access",
          "set_daily_limit",
          "set_subscribed",
          "set_role",
          "send_comeback",
        ];
        if (!validActions.includes(action)) {
          return jsonResponse({ ok: false, error: "Invalid action" }, 400, headers);
        }
        if (!target_email || typeof target_email !== "string" || !target_email.includes("@")) {
          return jsonResponse({ ok: false, error: "Invalid target_email" }, 400, headers);
        }
        if ((action === "set_ai_access" || action === "set_subscribed") && typeof value !== "boolean") {
          return jsonResponse({ ok: false, error: `value must be boolean for ${action}` }, 400, headers);
        }
        if (action === "set_daily_limit" && (typeof value !== "number" || !Number.isFinite(value) || value < 1)) {
          return jsonResponse({ ok: false, error: "value must be a positive number for set_daily_limit" }, 400, headers);
        }
        if (action === "set_role" && !["USER", "ADMIN"].includes(value)) {
          return jsonResponse({ ok: false, error: "value must be USER or ADMIN" }, 400, headers);
        }

        const safeEmail = target_email.trim().toLowerCase();
        const [target] = await sql`
          SELECT email, COALESCE(NULLIF(TRIM(clerk_name), ''), NULLIF(TRIM(name), ''), '') AS name,
                 COALESCE(NULLIF(TRIM(reminder_email), ''), email) AS send_to,
                 role, is_subscribed, ai_access, ai_daily_limit
          FROM users WHERE email = ${safeEmail} LIMIT 1
        `;
        if (!target) {
          return jsonResponse({ ok: false, error: "User not found" }, 404, headers);
        }

        if (action === "set_role") {
          if (value === "USER" && safeEmail === ADMIN_EMAIL) {
            return jsonResponse({ ok: false, error: "The owner account cannot be demoted." }, 400, headers);
          }
          if (value === "USER" && safeEmail === callerEmail) {
            return jsonResponse({ ok: false, error: "You cannot demote yourself." }, 400, headers);
          }
        }

        let updated;
        let emailPayload = null;

        if (action === "set_subscribed") {
          [updated] = value
            ? await sql`
                UPDATE users
                SET is_subscribed = true,
                    ai_access = true,
                    ai_daily_limit = GREATEST(COALESCE(ai_daily_limit, 4), 10)
                WHERE email = ${safeEmail}
                RETURNING email, COALESCE(NULLIF(TRIM(clerk_name), ''), NULLIF(TRIM(name), ''), '') AS name,
                          role, is_subscribed, ai_access, ai_daily_limit,
                          COALESCE(reminders_enabled, FALSE) AS reminders_enabled,
                          COALESCE(broadcast_unsubscribed, FALSE) AS broadcast_unsubscribed,
                          image_url, last_active, created_at
              `
            : await sql`
                UPDATE users
                SET is_subscribed = false,
                    ai_daily_limit = CASE WHEN COALESCE(ai_daily_limit, 4) = 10 THEN 4 ELSE COALESCE(ai_daily_limit, 4) END
                WHERE email = ${safeEmail}
                RETURNING email, COALESCE(NULLIF(TRIM(clerk_name), ''), NULLIF(TRIM(name), ''), '') AS name,
                          role, is_subscribed, ai_access, ai_daily_limit,
                          COALESCE(reminders_enabled, FALSE) AS reminders_enabled,
                          COALESCE(broadcast_unsubscribed, FALSE) AS broadcast_unsubscribed,
                          image_url, last_active, created_at
              `;
          if (send_email && target.is_subscribed !== value) {
            emailPayload = buildSubscriptionEmail({
              name: updated.name,
              email: updated.email,
              isSubscribed: value,
              dailyLimit: updated.ai_daily_limit,
              siteUrl,
            });
          }
        } else if (action === "set_ai_access") {
          [updated] = await sql`
            UPDATE users SET ai_access = ${value}
            WHERE email = ${safeEmail}
            RETURNING email, COALESCE(NULLIF(TRIM(clerk_name), ''), NULLIF(TRIM(name), ''), '') AS name,
                      role, is_subscribed, ai_access, ai_daily_limit,
                      COALESCE(reminders_enabled, FALSE) AS reminders_enabled,
                      COALESCE(broadcast_unsubscribed, FALSE) AS broadcast_unsubscribed,
                      image_url, last_active, created_at
          `;
          if (send_email && target.ai_access !== value) {
            emailPayload = buildAiAccessEmail({
              name: updated.name,
              email: updated.email,
              enabled: value,
              dailyLimit: updated.ai_daily_limit,
              siteUrl,
            });
          }
        } else if (action === "set_role") {
          [updated] = value === "ADMIN"
            ? await sql`
                UPDATE users
                SET role = 'ADMIN',
                    is_subscribed = true,
                    ai_access = true,
                    ai_daily_limit = GREATEST(COALESCE(ai_daily_limit, 4), 10)
                WHERE email = ${safeEmail}
                RETURNING email, COALESCE(NULLIF(TRIM(clerk_name), ''), NULLIF(TRIM(name), ''), '') AS name,
                          role, is_subscribed, ai_access, ai_daily_limit,
                          COALESCE(reminders_enabled, FALSE) AS reminders_enabled,
                          COALESCE(broadcast_unsubscribed, FALSE) AS broadcast_unsubscribed,
                          image_url, last_active, created_at
              `
            : await sql`
                UPDATE users SET role = 'USER'
                WHERE email = ${safeEmail}
                RETURNING email, COALESCE(NULLIF(TRIM(clerk_name), ''), NULLIF(TRIM(name), ''), '') AS name,
                          role, is_subscribed, ai_access, ai_daily_limit,
                          COALESCE(reminders_enabled, FALSE) AS reminders_enabled,
                          COALESCE(broadcast_unsubscribed, FALSE) AS broadcast_unsubscribed,
                          image_url, last_active, created_at
              `;
          if (send_email && target.role !== value) {
            emailPayload = buildRoleChangeEmail({
              name: updated.name,
              email: updated.email,
              newRole: value,
              promotedBy: callerEmail,
              siteUrl,
            });
          }
        } else if (action === "set_daily_limit") {
          const clampedLimit = Math.max(1, Math.min(50, Math.floor(Number(value))));
          [updated] = await sql`
            UPDATE users SET ai_daily_limit = ${clampedLimit}
            WHERE email = ${safeEmail}
            RETURNING email, COALESCE(NULLIF(TRIM(clerk_name), ''), NULLIF(TRIM(name), ''), '') AS name,
                      role, is_subscribed, ai_access, ai_daily_limit,
                      COALESCE(reminders_enabled, FALSE) AS reminders_enabled,
                      COALESCE(broadcast_unsubscribed, FALSE) AS broadcast_unsubscribed,
                      image_url, last_active, created_at
          `;
        } else if (action === "send_comeback") {
          const [[{ total }], [{ done }], [problem]] = await Promise.all([
            sql`SELECT COUNT(*)::int AS total FROM questions`,
            sql`SELECT COUNT(*)::int AS done FROM progress WHERE user_email = ${safeEmail} AND is_done = TRUE`,
            sql`
              SELECT q.name, q.lc_number, q.difficulty, q.topic, q.url
              FROM questions q
              LEFT JOIN progress p ON p.lc_number = q.lc_number AND p.user_email = ${safeEmail}
              WHERE COALESCE(p.is_done, FALSE) = FALSE
              ORDER BY RANDOM()
              LIMIT 1
            `,
          ]);
          const payload = buildComebackEmail({
            user: { email: target.email, send_to: target.send_to, name: target.name },
            problem: problem || null,
            done: Number(done || 0),
            total: Number(total || 0),
            siteUrl,
            isTest: false,
          });
          const mailRes = await sendAdminActionEmail(env, payload);
          if (!mailRes.ok) {
            return jsonResponse({ ok: false, error: mailRes.error || "Email failed to send" }, 502, headers);
          }
          return jsonResponse({ ok: true, email_sent: true }, 200, headers);
        }

        if (ctx?.waitUntil) {
          ctx.waitUntil(invalidateAccessCache(env, safeEmail));
        } else {
          await invalidateAccessCache(env, safeEmail);
        }

        // Automatically keep Resend Marketing segments in sync when Pro / Admin changes
        if (updated && (action === "set_subscribed" || (action === "set_role" && value === "ADMIN"))) {
          const syncPromise = syncContactToResend(env, {
            email: updated.email,
            name: updated.name,
            isSubscribed: !!updated.is_subscribed,
          });
          if (ctx?.waitUntil) ctx.waitUntil(syncPromise);
          else await syncPromise;
        }

        let emailQueued = false;
        if (emailPayload) {
          emailQueued = true;
          const sendPromise = sendAdminActionEmail(env, emailPayload);
          if (ctx?.waitUntil) {
            ctx.waitUntil(sendPromise);
          } else {
            await sendPromise;
          }
        }

        return jsonResponse({ ok: true, user: updated, email_queued: emailQueued }, 200, headers);
      } catch (err) {
        console.error(JSON.stringify({ level: "error", message: "admin-users POST error", error: err.message }));
        return jsonResponse({ ok: false, error: "Internal server error" }, 500, headers);
      }
    }

    return jsonResponse({ ok: false, error: "Method not allowed" }, 405, headers);
  } finally {
    sql.__closeAfter();
  }
}

export async function handleSubmitFeedback(request, env, ctx, headers) {
  if (request.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405, headers });
  }

  let userEmail, clerkName;
  try {
    ({ email: userEmail, name: clerkName } = await getAuthInfo(request, env));
  } catch (err) {
    return unauthorized(err.message, headers);
  }

  const sql = createDb(env, ctx);
  try {
    const [callerRow] = await sql`SELECT role FROM users WHERE email = ${userEmail} LIMIT 1`;
    if (callerRow?.role === "ADMIN") {
      return jsonResponse({ ok: false, error: "Admins cannot submit feedback." }, 403, headers);
    }

    let message;
    try {
      ({ message } = (await request.json()) || {});
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON" }, 400, headers);
    }

    if (!message || typeof message !== "string" || !message.trim()) {
      return jsonResponse({ ok: false, error: "Message is required" }, 400, headers);
    }

    const trimmed = message.trim();
    if (trimmed.split(/\s+/).filter(Boolean).length < 5) {
      return jsonResponse(
        { ok: false, error: "Please write at least 5 words so we understand your feedback." },
        400,
        headers
      );
    }
    if (trimmed.length > 2000) {
      return jsonResponse({ ok: false, error: "Message too long (max 2000 chars)" }, 400, headers);
    }

    try {
      const [countRow] = await sql`
        SELECT COUNT(*) AS cnt FROM feedback
        WHERE user_email = ${userEmail}
          AND created_at > NOW() - INTERVAL '24 hours'
      `;
      if (parseInt(countRow?.cnt ?? 0, 10) >= 5) {
        return jsonResponse(
          { ok: false, error: "You've submitted a lot of feedback today. Please wait before sending more." },
          429,
          headers
        );
      }
    } catch { /* non-fatal */ }

    let aiReply = null;
    let alreadyImpl = false;
    let featureLocation = null;
    let isGenuine = true;
    let aiCategory = null;

    try {
      const messages = [
        {
          role: "system",
          content: `You are a feedback classifier for AlgoTracker (algotracker.xyz). Classify the user message and output JSON only.

OUTPUT FORMAT (strict JSON, no markdown, no extra keys):
{"genuine":<bool>,"category":<str>,"already_implemented":<bool>,"feature_location":<str|null>,"spam_reason":<str|null>,"reply":<str>}

CLASSIFICATION RULES — follow these exactly:
1. "genuine": true if the message is a real feature request, bug report, or suggestion or appreciation specifically about AlgoTracker. False for gibberish, random text, abuse, off-topic content, meaningless test inputs like "hello", "test", "asdf".
2. "category": classify into exactly one of these — "feature_request" | "bug_report" | "suggestion" | "already_exists" | "spam" | "off_topic" | "appreciation". Use "already_exists" when genuine but already implemented. Use "spam" when not genuine AND looks like intentional spam/abuse. Use "off_topic" when not genuine but not spam (e.g. general DSA questions).
3. "already_implemented": true if the feature or concept the user describes ALREADY EXISTS in AlgoTracker (see feature list below). Match by concept and intent — not just exact words.
4. "feature_location": if already_implemented, write max 6 words describing where it is in the app. Otherwise null.
5. "spam_reason": if not genuine, write max 8 words explaining why (e.g. "random characters", "unrelated DSA question", "abusive language"). Otherwise null.
6. "reply": one sentence, max 20 words, shown to the user.
   - If not genuine: politely ask them to send real AlgoTracker feedback.
   - If already_implemented: tell them the feature exists and where to find it.
   - If genuine new idea: thank them briefly.
7. LANGUAGE & TONE GUARD: If the message contains profanity, slurs, slang, or abusive language in any language or script (including obfuscated forms like "wtf", "sh*t", "bc", "bkl", or phonetic substitutions), set "genuine": false, "category": "spam", and "spam_reason": "contains inappropriate or abusive language". The "reply" must politely ask the user to rephrase respectfully. Do NOT attempt to extract any feature intent from such messages regardless of context.
ALGOTRACKER FEATURE LIST — check this carefully before deciding already_implemented:
${SITE_CONTEXT}` + PROMPT_INJECTION_DEFENSE,
        },
        { role: "user", content: trimmed },
      ];

      const aiRes = await callAI(env, "submit_feedback", messages, {
        max_tokens: 320,
        response_format: { type: "json_object" },
      });
      const aiData = await aiRes.json();
      const choice = aiData?.choices?.[0];
      const raw = choice?.message?.content;
      if (raw && choice?.finish_reason !== "length") {
        const parsed = parseAIJson(raw);
        aiReply = parsed.reply ?? null;
        alreadyImpl = parsed.already_implemented === true;
        featureLocation = parsed.feature_location ?? null;
        isGenuine = parsed.genuine !== false;
        aiCategory = parsed.category ?? null;
      }
    } catch (aiErr) {
      console.error(JSON.stringify({ level: "error", message: "feedback-ai exception", error: aiErr?.message }));
    }

    let displayName = clerkName || null;
    if (!displayName) {
      const [row] = await sql`
        SELECT COALESCE(NULLIF(TRIM(clerk_name), ''), NULLIF(TRIM(name), '')) AS stored_name
        FROM users WHERE email = ${userEmail} LIMIT 1
      `;
      displayName = row?.stored_name || null;
    }

    await sql`
      INSERT INTO feedback (user_email, user_name, message, is_genuine, ai_category)
      VALUES (${userEmail}, ${displayName}, ${trimmed}, ${isGenuine}, ${aiCategory})
    `;

    if (!isGenuine) {
      return jsonResponse(
        {
          ok: false,
          ai_rejected: true,
          error: aiReply || "Please write a clear, meaningful feedback so we can improve.",
        },
        400,
        headers
      );
    }

    return jsonResponse(
      {
        ok: true,
        already_implemented: alreadyImpl,
        feature_location: featureLocation,
        ai_reply: aiReply,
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

export async function handleGetFeedback(request, env, ctx, headers) {
  if (request.method !== "GET") {
    return new Response("Method Not Allowed", { status: 405, headers });
  }

  let userEmail;
  try {
    ({ email: userEmail } = await getAuthInfo(request, env));
  } catch (err) {
    return unauthorized(err.message, headers);
  }

  const sql = createDb(env, ctx);
  try {
    const [user] = await sql`SELECT role FROM users WHERE email = ${userEmail} LIMIT 1`;
    if (!user || user.role !== "ADMIN") {
      return jsonResponse({ ok: false, error: "Forbidden" }, 403, headers);
    }

    const rows = await sql`
      SELECT f.id,
             f.user_email,
             COALESCE(
               NULLIF(TRIM(f.user_name), ''),
               NULLIF(TRIM(u.clerk_name), ''),
               NULLIF(TRIM(u.name), '')
             ) AS user_name,
             u.image_url,
             f.message,
             f.is_genuine,
             f.ai_category,
             f.created_at
      FROM feedback f
      LEFT JOIN users u ON u.email = f.user_email
      WHERE f.is_genuine = TRUE
      ORDER BY f.created_at DESC
      LIMIT 200
    `;

    return jsonResponse({ ok: true, feedback: rows }, 200, headers);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, 500, headers);
  } finally {
    sql.__closeAfter();
  }
}

export async function handleUnsubscribe(request, url, env, ctx) {
  const siteUrl = env.URL || "https://algotracker.xyz";
  const email = (url.searchParams.get("email") || "").toLowerCase().trim();

  if (!email || !email.includes("@")) {
    return textResponse("Missing or invalid email parameter", 400);
  }

  const isPost = request.method === "POST";
  const isGet = request.method === "GET";
  if (!isPost && !isGet) {
    return textResponse("Method not allowed", 405);
  }

  const safeEmail = escapeHtml(email);
  const safeSiteUrl = escapeHtml(siteUrl);

  const page = (title, heading, bodyHtml) => `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title} — AlgoTracker</title>
  <style>
    body { margin:0; background:#0d0d1a; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;
           display:flex; align-items:center; justify-content:center; min-height:100vh; }
    .card { background:#111118; border:1px solid #2a2a3e; border-radius:14px;
            padding:40px 36px; max-width:440px; width:90%; text-align:center; }
    .bar  { height:3px; background:linear-gradient(90deg,#7c6af7,#06d6a0);
            border-radius:3px 3px 0 0; margin:-40px -36px 32px; }
    h1    { margin:0 0 12px; font-size:22px; color:#e8e8f0; }
    p     { margin:0 0 8px; font-size:14px; color:#9898b0; line-height:1.6; }
    small { color:#6b6b85; font-size:12px; }
    a     { display:inline-block; margin-top:24px; padding:10px 28px; background:#7c6af7;
            color:#fff; text-decoration:none; border-radius:7px; font-size:14px; font-weight:600; }
  </style>
</head>
<body>
  <div class="card">
    <div class="bar"></div>
    <h1>${heading}</h1>
    ${bodyHtml}
    <a href="${safeSiteUrl}">Back to AlgoTracker</a>
  </div>
</body>
</html>`;

  const successHtml = page(
    "Unsubscribed",
    "You've been unsubscribed",
    `<p>${safeEmail} has been removed from AlgoTracker broadcast emails.</p>
     <p><small>Reminder emails (if enabled) are unaffected.<br>You can re-enable broadcasts from your account settings.</small></p>`
  );
  const alreadyHtml = page(
    "Already unsubscribed",
    "Already unsubscribed",
    `<p>${safeEmail} is already unsubscribed from broadcast emails.</p>`
  );

  const sql = createDb(env, ctx);
  try {
    const [row] = await sql`SELECT broadcast_unsubscribed FROM users WHERE email = ${email}`;

    if (!row) {
      return isPost ? textResponse("OK", 200) : htmlResponse(successHtml, 200);
    }
    if (row.broadcast_unsubscribed) {
      return isPost ? textResponse("OK", 200) : htmlResponse(alreadyHtml, 200);
    }

    await sql`UPDATE users SET broadcast_unsubscribed = TRUE WHERE email = ${email}`;
    if (ctx?.waitUntil) ctx.waitUntil(syncUnsubscribeToResend(env, email));
    else await syncUnsubscribeToResend(env, email);
    console.log(JSON.stringify({ level: "info", message: "unsubscribe", method: request.method }));

    return isPost ? textResponse("OK", 200) : htmlResponse(successHtml, 200);
  } catch (err) {
    console.error(JSON.stringify({ level: "error", message: "unsubscribe error", error: err.message }));
    return isPost
      ? textResponse("Error", 500)
      : textResponse("Something went wrong. Please try again.", 500);
  } finally {
    sql.__closeAfter();
  }
}
