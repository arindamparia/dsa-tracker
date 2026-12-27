/**
 * Automatic Resend Marketing Contacts sync (best-effort via ctx.waitUntil).
 *
 * Uses env.RESEND_CONTACTS_API_KEY (Full Access) if configured, falling back to
 * env.RESEND_API_KEY. Fails gracefully so signup, Pro toggles, and unsubscribes
 * are never blocked if the key is sending-only or Resend is temporarily down.
 */

export const RESEND_SEGMENTS = {
  GENERAL: "9b46096e-6e36-4e0b-b6d1-1f8cce29c4b3",
  INACTIVE_7D: "baa6f4f6-eb64-4a60-b165-f5578cc5986e",
  PRO: "c3caf4df-37c5-4895-b2b6-0c262b16c6bd",
};

function getContactsKey(env) {
  return env?.RESEND_CONTACTS_API_KEY || env?.RESEND_API_KEY || "";
}

function splitName(fullName) {
  const parts = String(fullName || "").trim().split(/\s+/).filter(Boolean);
  return {
    first_name: parts[0] || "",
    last_name: parts.slice(1).join(" ") || "",
  };
}

async function resendFetch(env, path, init = {}) {
  const key = getContactsKey(env);
  if (!key) return { ok: false, skipped: true };
  try {
    const res = await fetch(`https://api.resend.com${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        ...(init.headers || {}),
      },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.warn(
        JSON.stringify({
          level: "warn",
          message: "resend contacts sync failed",
          path,
          status: res.status,
          body: body.slice(0, 200),
        })
      );
      return { ok: false, status: res.status };
    }
    return { ok: true, data: await res.json().catch(() => null) };
  } catch (err) {
    console.warn(
      JSON.stringify({
        level: "warn",
        message: "resend contacts sync error",
        path,
        error: err.message,
      })
    );
    return { ok: false, error: err.message };
  }
}

/**
 * Upserts a contact in Resend and ensures membership in the General segment
 * (plus Pro Users when isSubscribed is true).
 */
export async function syncContactToResend(env, { email, name, isSubscribed, unsubscribed }) {
  if (!email || !getContactsKey(env)) return { ok: false, skipped: true };
  const safeEmail = String(email).trim().toLowerCase();
  const { first_name, last_name } = splitName(name);

  const payload = { email: safeEmail };
  if (first_name) payload.first_name = first_name;
  if (last_name) payload.last_name = last_name;
  if (typeof unsubscribed === "boolean") payload.unsubscribed = unsubscribed;

  // Create/update global contact
  const res = await resendFetch(env, "/contacts", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (!res.ok) return res;

  // Ensure General segment membership
  await resendFetch(
    env,
    `/contacts/${encodeURIComponent(safeEmail)}/segments/${RESEND_SEGMENTS.GENERAL}`,
    { method: "POST" }
  );

  // Sync Pro Users segment membership when explicitly specified
  if (typeof isSubscribed === "boolean") {
    await resendFetch(
      env,
      `/contacts/${encodeURIComponent(safeEmail)}/segments/${RESEND_SEGMENTS.PRO}`,
      { method: isSubscribed ? "POST" : "DELETE" }
    );
  }

  return { ok: true };
}

export async function syncUnsubscribeToResend(env, email) {
  if (!email || !getContactsKey(env)) return { ok: false, skipped: true };
  const safeEmail = String(email).trim().toLowerCase();
  return resendFetch(env, `/contacts/${encodeURIComponent(safeEmail)}`, {
    method: "PATCH",
    body: JSON.stringify({ unsubscribed: true }),
  });
}
