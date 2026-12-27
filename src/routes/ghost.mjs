import { getAuthEmail, unauthorized } from "../lib/clerk-auth.mjs";
import { createDb } from "../lib/db.mjs";
import { aiGate } from "../lib/ai-gate.mjs";
import { callAI, parseAIJson } from "../lib/ai-service.mjs";
import {
  GHOST_FAILED,
  GHOST_READY,
  ghostChannel,
  publicPusherConfig,
  publishGhostEvent,
} from "../lib/ghost-events.mjs";
import { jsonResponse } from "../lib/http.mjs";

const LOCK_STALE_MS = 5 * 60 * 1000;
const GENERATION_TIMEOUT_MS = 140000;
const MAX_WAIT_MS = 20000;
const POLL_EVERY_MS = 1500;

const realtimeFor = (env, lcNumber, language) => {
  const cfg = publicPusherConfig(env);
  return cfg ? { ...cfg, channel: ghostChannel(lcNumber, language) } : null;
};

const markFailed = async (env, sql, lcNumber, language, reason) => {
  const payload = { status: "failed", reason, failed_at: Date.now() };
  await sql`
    UPDATE ghost_cache
    SET json_data = ${sql.json(payload)}
    WHERE lc_number = ${lcNumber} AND language = ${language} AND json_data->>'status' = 'generating'
  `;
  await publishGhostEvent(env, lcNumber, language, GHOST_FAILED);
};

export async function handleCheckGhostCache(request, env, ctx, headers) {
  if (request.method !== "POST") {
    return new Response("Method Not Allowed", { status: 405, headers });
  }

  try {
    await getAuthEmail(request, env);
  } catch (err) {
    return unauthorized(err.message, headers);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400, headers);
  }

  const { lcNumber, title, language = "Python", wait = false } = body || {};
  if (!title || !lcNumber) {
    return jsonResponse({ error: "Missing title or lcNumber" }, 400, headers);
  }

  const sql = createDb(env, ctx);
  try {
    try {
      const [q] = await sql`SELECT difficulty FROM questions WHERE lc_number = ${lcNumber} LIMIT 1`;
      if (q && q.difficulty !== "Hard") {
        return jsonResponse(
          { error: "Ghost Replay is only available for Hard problems." },
          403,
          headers
        );
      }
    } catch { /* fall through */ }

    const deadline = Date.now() + (wait ? MAX_WAIT_MS : 0);
    while (true) {
      let cached;
      try {
        [cached] = await sql`
          SELECT json_data FROM ghost_cache
          WHERE lc_number = ${lcNumber} AND language = ${language}
        `;
      } catch (e) {
        console.warn(JSON.stringify({ level: "warn", message: "ghost cache read error", error: e.message }));
        if (!wait) break;
      }

      const data = cached?.json_data;
      if (data) {
        if (data.status === "generating") {
          if (Date.now() - (data.started_at || 0) > LOCK_STALE_MS) {
            await sql`DELETE FROM ghost_cache WHERE lc_number = ${lcNumber} AND language = ${language}`;
            return jsonResponse(
              wait
                ? { ok: false, status: "failed" }
                : { ok: false, status: "pending", realtime: realtimeFor(env, lcNumber, language) },
              200,
              headers
            );
          }
        } else if (data.status === "failed") {
          return jsonResponse(
            wait
              ? { ok: false, status: "failed" }
              : { ok: false, status: "pending", realtime: realtimeFor(env, lcNumber, language) },
            200,
            headers
          );
        } else if (data.not_found) {
          return jsonResponse(
            {
              ok: false,
              error: "NO_SOLUTION",
              message: `The Ghost Engine doesn't have a verified solution for "${title}" yet. Try a well-known LeetCode problem!`,
            },
            404,
            headers
          );
        } else {
          return jsonResponse({ ok: true, data }, 200, headers);
        }
      }

      if (Date.now() + POLL_EVERY_MS > deadline) {
        return jsonResponse(
          {
            ok: false,
            status: data ? "generating" : "pending",
            realtime: realtimeFor(env, lcNumber, language),
          },
          200,
          headers
        );
      }
      await new Promise((r) => setTimeout(r, POLL_EVERY_MS));
    }

    return jsonResponse(
      { ok: false, status: "pending", realtime: realtimeFor(env, lcNumber, language) },
      200,
      headers
    );
  } catch (err) {
    console.error(JSON.stringify({ level: "error", message: "check-ghost-cache error", error: err.message }));
    return jsonResponse({ error: "Internal server error." }, 500, headers);
  } finally {
    sql.__closeAfter();
  }
}

/**
 * Producer endpoint: validates request, verifies Hard difficulty, and enqueues
 * generation to Cloudflare Queues (returns 202 immediately, just like Netlify
 * Background Functions). Falls back to ctx.waitUntil if GHOST_QUEUE isn't bound.
 */
export async function handleGenerateGhostEnqueue(request, env, ctx, headers) {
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
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON" }, 400, headers);
  }

  const {
    lcNumber,
    title,
    language = "Python",
    platform = "LeetCode",
    difficulty = "Medium",
  } = body || {};

  if (
    title?.length > 200 ||
    lcNumber?.toString().length > 20 ||
    language?.length > 50 ||
    platform?.length > 50 ||
    difficulty?.length > 50
  ) {
    return jsonResponse({ error: "Input exceeds maximum allowed length" }, 400, headers);
  }
  if (!title || !lcNumber) {
    return jsonResponse({ error: "Missing title or lcNumber" }, 400, headers);
  }

  const job = { lcNumber, title, language, platform, difficulty, userEmail };

  if (env.GHOST_QUEUE?.send) {
    await env.GHOST_QUEUE.send(job);
    return jsonResponse({ ok: true, status: "queued" }, 202, headers);
  }

  ctx.waitUntil(processGhostJob(job, env));
  return jsonResponse({ ok: true, status: "queued" }, 202, headers);
}

/**
 * Queue consumer: runs the full Ghost Replay LLM generation asynchronously.
 */
export async function processGhostJob(job, env) {
  const {
    lcNumber,
    title,
    language = "Python",
    platform = "LeetCode",
    difficulty: clientDifficulty = "Medium",
    userEmail,
  } = job || {};

  let difficulty = clientDifficulty;
  const sql = createDb(env, null);
  try {
    try {
      const [q] = await sql`SELECT difficulty FROM questions WHERE lc_number = ${lcNumber} LIMIT 1`;
      if (q && q.difficulty !== "Hard") return;
      if (q) difficulty = q.difficulty;
    } catch { /* fall through */ }

    try {
      const lockData = { status: "generating", started_at: Date.now() };
      const staleBefore = Date.now() - LOCK_STALE_MS;
      const [inserted] = await sql`
        INSERT INTO ghost_cache (lc_number, language, json_data)
        VALUES (${lcNumber}, ${language}, ${sql.json(lockData)})
        ON CONFLICT (lc_number, language) DO UPDATE
          SET json_data = EXCLUDED.json_data, created_at = NOW()
          WHERE ghost_cache.json_data->>'status' = 'failed'
             OR (ghost_cache.json_data->>'status' = 'generating'
                 AND (ghost_cache.json_data->>'started_at')::bigint < ${staleBefore})
        RETURNING 1
      `;
      if (!inserted) return;
    } catch { /* ignore lock error */ }

    const blocked = await aiGate(env, sql, userEmail, {}, {
      skipDailyLimit: true,
      fnName: "generate_ghost",
    });
    if (blocked) {
      await markFailed(env, sql, lcNumber, language, "blocked");
      return;
    }

    let intuitionLength = "3-4 sentences";
    if (difficulty.toLowerCase() === "hard") intuitionLength = "4-5 sentences";
    else if (difficulty.toLowerCase() === "easy") intuitionLength = "2-3 sentences";

    const systemPrompt = `You are "Snowy", an elite Staff Software Engineer mentoring Indian engineering students preparing for placements. You are recording a "Ghost Replay" tutorial for the ${platform} problem: "${title}" (${difficulty} difficulty).
Your goal is to provide the most optimal solution in ${language}, and to simulate the cognitive process of writing it to teach the user.
Your tone MUST be encouraging, clear, and slightly colloquial (e.g., "The brute force approach is obvious, but it will give TLE. Let's find a better one").
You MUST explain abstract DSA concepts using highly relatable real-world analogies. Maintain a professional but friendly mentor tone without using excessive dog-related puns.

If the language is C++, you MUST strictly start your code with:
#include <bits/stdc++.h>
using namespace std;
If the language is Java, you MUST strictly start your code with:
import java.util.*;

Strict Coding Style Guidelines (Mandatory):
1. **Human-Readable Variables:** Ban single-letter variables entirely (except 'i', 'j' for simple loops). Use extremely descriptive, human-readable names that explain their purpose perfectly (e.g., 'maxCurrentProfit', 'leftBoundary', 'currentRunningSum', 'longestSubarrayLength'). Do NOT use obscure, overly mathematical, or heavily abbreviated variable names.
2. **Idiomatic Cleanliness:** NEVER use pedantic, cluttered type-casting like 'static_cast<int>(nums.size()) - 1'. Instead, explicitly cache array lengths at the top of the function (e.g., 'int n = nums.size();' or 'int n = nums.length;').
3. **Guard Clauses:** Use early returns to prevent deep nesting (e.g., 'if (root == null) return;').
4. **No Clever Hacks:** Favor readability over clever "one-liners" or obscure bitwise hacks unless the specific problem strictly requires it. Your code must be easily understood by a beginner.
5. **Strategic Spacing & Extensive Comments:** Use empty lines to separate cognitive chunks (base cases, initialization, main loop). You MUST write extensive, conversational, and self-explanatory inline comments ('//') directly inside the code to explain the complex logic, 'why' you are doing something, and the intuition behind it. Make the code completely self-explanatory to a beginner.

CRITICAL RULE — No Hallucination:
If you do not have confident, reliable knowledge of this specific problem and its optimal solution, you MUST NOT guess or invent code. Instead, immediately return this exact JSON and nothing else:
{ "not_found": true }

Only proceed with the full schema below if you are genuinely confident in the solution.

CORRECTNESS MANDATE (Non-Negotiable):
The 'optimal_code' you produce MUST be a complete, correct solution that passes ALL test cases on ${platform}, including edge cases (empty input, single element, maximum constraints, duplicates, negative numbers where applicable). Before finalising, mentally verify your solution against at least 3 representative test cases. If you have any doubt that the code would be accepted as a correct submission, return { "not_found": true } instead of guessing.

You must respond ONLY in valid JSON matching this exact schema:
{
  "naive_approach": "<A highly conversational explanation of the brute-force/naive approach. Explain what it is, and briefly state WHY it fails or gets Time Limit Exceeded (TLE). Use an encouraging mentor tone.>",
  "intuition": "<A highly conversational, easy-to-understand explanation of the optimal approach. Explain it using a relatable Indian real-world analogy. Must be exactly ${intuitionLength} long based on problem difficulty.>",
  "time_complexity": "<e.g., O(N log N)>",
  "space_complexity": "<e.g., O(1)>",
  "optimal_code": "<The complete, correct, highly optimized ${language} solution. It MUST pass ALL test cases including edge cases — incorrect or incomplete code is not acceptable. Must be strictly formatted, highly readable, production-grade code with excellent variable names. Do NOT include leading blank lines.>",

  "dry_run": [
    {
      "step": <integer index, e.g., 1, 2, 3>,
      "variable_state": "<A short string showing the key variables changing, e.g., 'i=0, max=5'>",
      "description": "<What is happening in this step of the dry run on a small example input>"
    }
  ]
}

JSON Formatting Rules (CRITICAL):
1. The 'optimal_code' field MUST NOT contain any markdown formatting like \`\`\`cpp or \`\`\`. It must be pure raw code.
2. Ensure all newlines, double quotes, and special characters inside 'optimal_code' and 'intuition' are properly escaped so the response is valid, parsable JSON.
`;

    const featureKey =
      difficulty.toLowerCase() === "medium" || difficulty.toLowerCase() === "hard"
        ? "generate_ghost_hard"
        : "generate_ghost_easy";

    let res;
    try {
      res = await callAI(
        env,
        featureKey,
        [
          { role: "system", content: systemPrompt },
          { role: "user", content: `Generate the Ghost Replay for ${title} on ${platform} in ${language}.` },
        ],
        {
          response_format: { type: "json_object" },
          timeoutMs: GENERATION_TIMEOUT_MS,
          maxAttempts: 2,
        }
      );
    } catch (err) {
      console.error(JSON.stringify({ level: "error", message: "ghost generation AI error", status: err.status, error: err.message }));
      await markFailed(env, sql, lcNumber, language, "ai_error");
      return;
    }

    if (!res.ok) {
      await markFailed(env, sql, lcNumber, language, "ai_error");
      return;
    }

    const d = await res.json();
    const content = d?.choices?.[0]?.message?.content;
    if (!content) {
      await markFailed(env, sql, lcNumber, language, "empty_response");
      return;
    }

    let parsed;
    try {
      parsed = parseAIJson(content);
    } catch {
      await markFailed(env, sql, lcNumber, language, "malformed_json");
      return;
    }

    const usable =
      parsed.not_found === true ||
      (typeof parsed.optimal_code === "string" &&
        parsed.optimal_code.trim() &&
        Array.isArray(parsed.dry_run));
    if (!usable) {
      await markFailed(env, sql, lcNumber, language, "invalid_shape");
      return;
    }

    try {
      await sql`
        UPDATE ghost_cache
        SET json_data = ${sql.json(parsed)}
        WHERE lc_number = ${lcNumber} AND language = ${language}
      `;
    } catch (e) {
      console.error(JSON.stringify({ level: "error", message: "ghost cache write failed", error: e.message }));
      await markFailed(env, sql, lcNumber, language, "cache_write_failed");
      return;
    }

    await publishGhostEvent(env, lcNumber, language, GHOST_READY);
  } catch (err) {
    console.error(JSON.stringify({ level: "error", message: "processGhostJob failed", error: err.message }));
    try {
      await markFailed(env, sql, lcNumber, language, "internal_error");
    } catch {}
  } finally {
    await sql.end({ timeout: 2 }).catch(() => {});
  }
}
