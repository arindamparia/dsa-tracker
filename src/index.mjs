/**
 * AlgoTracker — Cloudflare Worker entrypoint
 *
 * Serves:
 *   - Static assets from dist/ (via Workers Static Assets, bypassing Worker CPU)
 *   - All API endpoints at /.netlify/functions/* (preserves frontend URLs & email unsubscribe links)
 *   - Cron Triggers for morning (02:30 UTC) and night (16:30 UTC) reminders
 *   - Queue consumer for async Ghost Replay generation
 */
import { corsHeaders, jsonResponse, logEvent } from "./lib/http.mjs";
import { checkVersionGate } from "./lib/version-gate.mjs";
import {
  handleAddQuestion,
  handleClerkConfig,
  handleGetProgress,
  handleGetQuestions,
  handleGetUserSettings,
  handleUpdateProgress,
  handleUpdateQuestion,
  handleUpdateReminderSettings,
} from "./routes/core.mjs";
import {
  handleAdminUsers,
  handleGetFeedback,
  handleSubmitFeedback,
  handleUnsubscribe,
} from "./routes/admin-feedback.mjs";
import {
  handleAnalyzeCode,
  handleGhostChat,
  handleMockInterview,
  handleRankSimilarProblems,
} from "./routes/ai.mjs";
import {
  handleCheckGhostCache,
  handleGenerateGhostEnqueue,
  processGhostJob,
} from "./routes/ghost.mjs";
import { handleCpProxy } from "./routes/cp-proxy.mjs";
import {
  handleBroadcast,
  handleMorningReminder,
  handleNightReminder,
  handleTriggerBroadcast,
  runMorningReminder,
  runNightReminder,
} from "./routes/emails.mjs";

const PREFIX = "/.netlify/functions/";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (!url.pathname.startsWith(PREFIX)) {
      return env.ASSETS.fetch(request);
    }

    const headers = corsHeaders(env);

    // Handle CORS preflight globally for API routes
    if (request.method === "OPTIONS") {
      return new Response("", { status: 200, headers });
    }

    // Edge version gate (port of netlify/edge-functions/version-gate.js)
    const gateResponse = checkVersionGate(request, url, env);
    if (gateResponse) return gateResponse;

    const name = url.pathname.slice(PREFIX.length).replace(/\/+$/, "");

    try {
      switch (name) {
        case "clerk-config":
          return handleClerkConfig(request, env, headers);
        case "get-questions":
          return await handleGetQuestions(request, env, ctx, headers);
        case "get-progress":
          return await handleGetProgress(request, env, ctx, headers);
        case "update-progress":
          return await handleUpdateProgress(request, env, ctx, headers);
        case "get-user-settings":
          return await handleGetUserSettings(request, env, ctx, headers);
        case "update-reminder-settings":
          return await handleUpdateReminderSettings(request, env, ctx, headers);
        case "add-question":
          return await handleAddQuestion(request, env, ctx, headers);
        case "update-question":
          return await handleUpdateQuestion(request, env, ctx, headers);
        case "admin-users":
          return await handleAdminUsers(request, url, env, ctx, headers);
        case "submit-feedback":
          return await handleSubmitFeedback(request, env, ctx, headers);
        case "get-feedback":
          return await handleGetFeedback(request, env, ctx, headers);
        case "unsubscribe":
          return await handleUnsubscribe(request, url, env, ctx);
        case "cp-proxy":
          return await handleCpProxy(request, url);
        case "analyze-code":
          return await handleAnalyzeCode(request, env, ctx, headers);
        case "ghost-chat":
          return await handleGhostChat(request, env, ctx, headers);
        case "mock-interview":
          return await handleMockInterview(request, env, ctx, headers);
        case "rank-similar-problems":
          return await handleRankSimilarProblems(request, env, ctx, headers);
        case "check-ghost-cache":
          return await handleCheckGhostCache(request, env, ctx, headers);
        case "generate-ghost-background":
          return await handleGenerateGhostEnqueue(request, env, ctx, headers);
        case "morning-reminder":
          return await handleMorningReminder(request, url, env);
        case "night-reminder":
          return await handleNightReminder(request, url, env);
        case "broadcast":
          return await handleBroadcast(request, url, env);
        case "trigger-broadcast":
          return await handleTriggerBroadcast(request, env, ctx, headers);
        default:
          return jsonResponse({ ok: false, error: "Not found" }, 404, headers);
      }
    } catch (err) {
      logEvent("error", "unhandled worker error", {
        route: name,
        method: request.method,
        error: err instanceof Error ? err.message : String(err),
      });
      return jsonResponse({ ok: false, error: "Internal server error" }, 500, headers);
    }
  },

  async scheduled(controller, env, ctx) {
    if (controller.cron === "30 2 * * *") {
      ctx.waitUntil(
        runMorningReminder(env).then((r) =>
          logEvent("info", "morning reminder cron finished", r)
        )
      );
    } else if (controller.cron === "30 16 * * *") {
      ctx.waitUntil(
        runNightReminder(env).then((r) =>
          logEvent("info", "night reminder cron finished", r)
        )
      );
    }
  },

  async queue(batch, env) {
    for (const msg of batch.messages) {
      try {
        await processGhostJob(msg.body, env);
        msg.ack();
      } catch (err) {
        logEvent("error", "ghost queue message failed", {
          error: err instanceof Error ? err.message : String(err),
        });
        msg.ack(); // DB failure state already recorded & Pusher notified inside processGhostJob
      }
    }
  },
};
