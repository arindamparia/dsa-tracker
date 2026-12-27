import { getAuthEmail, getAuthInfo, unauthorized } from "../lib/clerk-auth.mjs";
import { createDb } from "../lib/db.mjs";
import { invalidateAccessCache } from "../lib/ai-gate.mjs";
import { callAI } from "../lib/ai-service.mjs";
import { PROMPT_INJECTION_DEFENSE } from "../lib/ai-config.mjs";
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
  try {
    try {
      await verifyAdmin(request, env, sql);
    } catch (err) {
      return jsonResponse({ ok: false, error: err.message }, err.statusCode || 401, headers);
    }

    if (request.method === "GET") {
      try {
        const q = (url.searchParams.get("q") || "").trim().toLowerCase();
        const limit = Math.min(parseInt(url.searchParams.get("limit") || "50", 10) || 50, 50);

        const users = q
          ? await sql`
              SELECT email, COALESCE(clerk_name, name, '') AS name,
                     role, is_subscribed, ai_access, ai_daily_limit,
                     last_active, created_at
              FROM users
              WHERE LOWER(email) LIKE ${"%" + q + "%"}
                 OR LOWER(COALESCE(clerk_name, name, '')) LIKE ${"%" + q + "%"}
              ORDER BY last_active DESC NULLS LAST
              LIMIT ${limit}
            `
          : await sql`
              SELECT email, COALESCE(clerk_name, name, '') AS name,
                     role, is_subscribed, ai_access, ai_daily_limit,
                     last_active, created_at
              FROM users
              ORDER BY last_active DESC NULLS LAST
              LIMIT ${limit}
            `;

        return jsonResponse({ ok: true, users }, 200, headers);
      } catch (err) {
        console.error(JSON.stringify({ level: "error", message: "admin-users GET error", error: err.message }));
        return jsonResponse({ ok: false, error: "Internal server error" }, 500, headers);
      }
    }

    if (request.method === "POST") {
      try {
        const body = (await request.json()) || {};
        const { action, target_email, value } = body;

        if (!["set_ai_access", "set_daily_limit", "set_subscribed"].includes(action)) {
          return jsonResponse({ ok: false, error: "Invalid action" }, 400, headers);
        }
        if (!target_email || typeof target_email !== "string" || !target_email.includes("@")) {
          return jsonResponse({ ok: false, error: "Invalid target_email" }, 400, headers);
        }
        if (action === "set_ai_access" && typeof value !== "boolean") {
          return jsonResponse({ ok: false, error: "value must be boolean for set_ai_access" }, 400, headers);
        }
        if (action === "set_daily_limit" && (typeof value !== "number" || value < 1)) {
          return jsonResponse({ ok: false, error: "value must be a positive number for set_daily_limit" }, 400, headers);
        }

        const safeEmail = target_email.trim().toLowerCase();
        const [target] = await sql`SELECT email FROM users WHERE email = ${safeEmail} LIMIT 1`;
        if (!target) {
          return jsonResponse({ ok: false, error: "User not found" }, 404, headers);
        }

        let updated;
        if (action === "set_subscribed") {
          [updated] = value
            ? await sql`
                UPDATE users SET is_subscribed = true, ai_access = true
                WHERE email = ${safeEmail}
                RETURNING email, COALESCE(clerk_name, name, '') AS name, role, is_subscribed, ai_access, ai_daily_limit, last_active, created_at
              `
            : await sql`
                UPDATE users SET is_subscribed = false
                WHERE email = ${safeEmail}
                RETURNING email, COALESCE(clerk_name, name, '') AS name, role, is_subscribed, ai_access, ai_daily_limit, last_active, created_at
              `;
        } else if (action === "set_ai_access") {
          [updated] = await sql`
            UPDATE users SET ai_access = ${value}
            WHERE email = ${safeEmail}
            RETURNING email, COALESCE(clerk_name, name, '') AS name, role, is_subscribed, ai_access, ai_daily_limit, last_active, created_at
          `;
        } else {
          const clampedLimit = Math.max(1, Math.min(50, Math.floor(Number(value))));
          if (!Number.isFinite(clampedLimit)) {
            return jsonResponse({ ok: false, error: "Invalid limit value" }, 400, headers);
          }
          [updated] = await sql`
            UPDATE users SET ai_daily_limit = ${clampedLimit}
            WHERE email = ${safeEmail}
            RETURNING email, COALESCE(clerk_name, name, '') AS name, role, is_subscribed, ai_access, ai_daily_limit, last_active, created_at
          `;
        }

        ctx.waitUntil(invalidateAccessCache(env, safeEmail));
        return jsonResponse({ ok: true, user: updated }, 200, headers);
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
        const parsed = JSON.parse(raw);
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
