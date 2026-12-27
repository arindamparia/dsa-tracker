/**
 * Realtime "ghost replay finished" notifications over Pusher Channels REST API.
 * Uses node:crypto + fetch instead of the heavyweight Node pusher SDK so Worker
 * cold starts and CPU time stay minimal on the Workers Free plan.
 */
import { createHash, createHmac } from "node:crypto";

export const GHOST_READY = "ghost-ready";
export const GHOST_FAILED = "ghost-failed";

const PUBLISH_TIMEOUT_MS = 4000;

export const pusherConfigured = (env) =>
  !!(env?.PUSHER_APP_ID && env?.PUSHER_KEY && env?.PUSHER_SECRET && env?.PUSHER_CLUSTER);

export const publicPusherConfig = (env) =>
  pusherConfigured(env)
    ? { key: env.PUSHER_KEY, cluster: env.PUSHER_CLUSTER }
    : null;

export const ghostChannel = (lcNumber, language) =>
  `ghost-${String(lcNumber).replace(/[^A-Za-z0-9]/g, "")}-${String(language)
    .toLowerCase()
    .replace(/\+/g, "p")
    .replace(/#/g, "s")
    .replace(/[^a-z0-9]/g, "_")}`;

export async function publishGhostEvent(env, lcNumber, language, event) {
  if (!pusherConfigured(env)) return false;

  try {
    const channel = ghostChannel(lcNumber, language);
    const path = `/apps/${env.PUSHER_APP_ID}/events`;
    const body = JSON.stringify({
      name: event,
      channel,
      data: JSON.stringify({ lcNumber, language, at: Date.now() }),
    });

    const bodyMd5 = createHash("md5").update(body).digest("hex");
    const timestamp = Math.floor(Date.now() / 1000);
    const query =
      `auth_key=${encodeURIComponent(env.PUSHER_KEY)}` +
      `&auth_timestamp=${timestamp}` +
      `&auth_version=1.0` +
      `&body_md5=${bodyMd5}`;

    const stringToSign = `POST\n${path}\n${query}`;
    const signature = createHmac("sha256", env.PUSHER_SECRET)
      .update(stringToSign)
      .digest("hex");

    const url = `https://api-${env.PUSHER_CLUSTER}.pusher.com${path}?${query}&auth_signature=${signature}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(PUBLISH_TIMEOUT_MS),
    });

    if (!res.ok) {
      throw new Error(`pusher HTTP ${res.status}`);
    }
    return true;
  } catch (err) {
    console.error(JSON.stringify({ level: "error", message: "ghost event publish failed", error: err.message }));
    return false;
  }
}
