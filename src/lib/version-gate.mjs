/**
 * version-gate middleware — enforces minimum client version at the edge.
 * Port of netlify/edge-functions/version-gate.js.
 */
import { jsonResponse } from "./http.mjs";

function parseVersion(v) {
  const [major = 0, minor = 0, patch = 0] = String(v || "").split(".").map(Number);
  return major * 10000 + minor * 100 + patch;
}

const EXCLUDED = new Set([
  "/.netlify/functions/cp-proxy",
  "/.netlify/functions/unsubscribe",
  "/.netlify/functions/morning-reminder",
  "/.netlify/functions/night-reminder",
  "/.netlify/functions/broadcast",
  "/.netlify/functions/trigger-broadcast",
  "/.netlify/functions/clerk-config",
]);

export function checkVersionGate(request, url, env) {
  if (request.method === "OPTIONS") return null;
  if (EXCLUDED.has(url.pathname)) return null;

  const minVersion = env?.MIN_CLIENT_VERSION || "";
  if (!minVersion || minVersion === "0.0.0") return null;

  const clientVersion = request.headers.get("x-client-version") || "";
  const origin = request.headers.get("origin") || "*";
  const isOutdated =
    !clientVersion || parseVersion(clientVersion) < parseVersion(minVersion);

  if (isOutdated) {
    return jsonResponse(
      { ok: false, error: "Client outdated — reload required", reload: true },
      426,
      {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Version",
      }
    );
  }

  return null;
}
