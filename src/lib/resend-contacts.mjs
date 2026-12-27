/**
 * Resend Marketing Contacts & Segments sync (no periodic cron needed).
 *
 * - Incremental sync: called via ctx.waitUntil on signup, Pro/Admin change, and unsubscribe.
 * - Full live sync:   computed directly from Postgres right before sending a broadcast
 *                     (or when an admin clicks "Sync Resend Segments Now").
 *
 * Uses env.RESEND_CONTACTS_API_KEY (Full Access) if configured, falling back to
 * env.RESEND_API_KEY. Fails gracefully so signup, Pro toggles, and unsubscribes
 * are never blocked if the key is missing/restricted or Resend is temporarily down.
 */

export const RESEND_SEGMENTS = {
  GENERAL: "9b46096e-6e36-4e0b-b6d1-1f8cce29c4b3",
  INACTIVE_7D: "baa6f4f6-eb64-4a60-b165-f5578cc5986e",
  PRO: "c3caf4df-37c5-4895-b2b6-0c262b16c6bd",
};

const SEGMENT_KEYS = [
  { key: "general", id: RESEND_SEGMENTS.GENERAL },
  { key: "inactive_7d", id: RESEND_SEGMENTS.INACTIVE_7D },
  { key: "pro", id: RESEND_SEGMENTS.PRO },
];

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

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function resendFetch(env, path, init = {}, retries = 1) {
  const key = getContactsKey(env);
  if (!key) return { ok: false, skipped: true, error: "RESEND_CONTACTS_API_KEY not configured" };
  try {
    const res = await fetch(`https://api.resend.com${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        ...(init.headers || {}),
      },
      signal: AbortSignal.timeout(8000),
    });

    if (res.status === 429 && retries > 0) {
      await sleep(600);
      return resendFetch(env, path, init, retries - 1);
    }

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      console.warn(
        JSON.stringify({
          level: "warn",
          message: "resend api request failed",
          path,
          status: res.status,
          body: body.slice(0, 200),
        })
      );
      return { ok: false, status: res.status, error: `Resend HTTP ${res.status}: ${body.slice(0, 160)}` };
    }
    return { ok: true, data: await res.json().catch(() => null) };
  } catch (err) {
    console.warn(
      JSON.stringify({
        level: "warn",
        message: "resend api request error",
        path,
        error: err.message,
      })
    );
    return { ok: false, error: err.message };
  }
}

/**
 * Fetches all pages of a Resend list endpoint (`has_more` + `after` cursor).
 */
async function fetchAllPages(env, basePath, maxPages = 20) {
  const items = [];
  let after = null;

  for (let page = 0; page < maxPages; page++) {
    const qs = after ? `?limit=100&after=${encodeURIComponent(after)}` : "?limit=100";
    const res = await resendFetch(env, `${basePath}${qs}`, { method: "GET" });
    if (!res.ok) return { ok: false, error: res.error, status: res.status, items };

    const data = Array.isArray(res.data?.data) ? res.data.data : [];
    items.push(...data);

    if (!res.data?.has_more || !data.length) break;
    const lastId = data[data.length - 1]?.id;
    if (!lastId) break;
    after = lastId;
  }

  return { ok: true, items };
}

/**
 * Runs async tasks in small batches with a short pause to respect Resend's 10 req/s limit.
 */
async function runBatched(tasks, batchSize = 5, delayMs = 350) {
  let ok = 0;
  let failed = 0;
  for (let i = 0; i < tasks.length; i += batchSize) {
    const slice = tasks.slice(i, i + batchSize);
    const results = await Promise.all(slice.map((fn) => fn()));
    for (const r of results) {
      if (r?.ok) ok++;
      else failed++;
    }
    if (i + batchSize < tasks.length && delayMs > 0) {
      await sleep(delayMs);
    }
  }
  return { ok, failed };
}

/**
 * Pure diff calculator comparing live Postgres users against current Resend state.
 * Minimizes API calls so just-in-time sync before broadcast send stays fast.
 */
export function computeSegmentDiff(dbUsers, resendState) {
  const contactByEmail = new Map();
  for (const c of resendState.contacts || []) {
    const e = normalizeEmail(c.email);
    if (e) contactByEmail.set(e, c);
  }

  const currentSets = {
    general: new Set((resendState.segments?.general || []).map((c) => normalizeEmail(c.email)).filter(Boolean)),
    inactive_7d: new Set((resendState.segments?.inactive_7d || []).map((c) => normalizeEmail(c.email)).filter(Boolean)),
    pro: new Set((resendState.segments?.pro || []).map((c) => normalizeEmail(c.email)).filter(Boolean)),
  };

  const desiredSets = {
    general: new Set(),
    inactive_7d: new Set(),
    pro: new Set(),
  };

  const toCreate = [];
  const toUpdate = [];
  let unsubscribedCount = 0;

  for (const u of dbUsers || []) {
    const email = normalizeEmail(u.email);
    if (!email || !email.includes("@")) continue;

    const { first_name, last_name } = splitName(u.name);
    const unsubscribed = Boolean(u.broadcast_unsubscribed);
    const isInactive = Boolean(u.is_inactive_7d);
    const isPro = Boolean(u.is_subscribed);

    if (unsubscribed) unsubscribedCount++;

    desiredSets.general.add(email);
    if (isInactive) desiredSets.inactive_7d.add(email);
    if (isPro) desiredSets.pro.add(email);

    const existing = contactByEmail.get(email);
    if (!existing) {
      const payload = { email, unsubscribed };
      if (first_name) payload.first_name = first_name;
      if (last_name) payload.last_name = last_name;
      toCreate.push(payload);
    } else {
      const patch = {};
      if (Boolean(existing.unsubscribed) !== unsubscribed) patch.unsubscribed = unsubscribed;
      if (!existing.first_name && first_name) patch.first_name = first_name;
      if (!existing.last_name && last_name) patch.last_name = last_name;
      if (Object.keys(patch).length > 0) {
        toUpdate.push({ email, patch });
      }
    }
  }

  const segments = {};
  for (const { key } of SEGMENT_KEYS) {
    const desired = desiredSets[key];
    const current = currentSets[key];
    const toAdd = [];
    const toRemove = [];

    for (const email of desired) {
      if (!current.has(email)) toAdd.push(email);
    }
    for (const email of current) {
      if (!desired.has(email)) toRemove.push(email);
    }

    segments[key] = { toAdd, toRemove };
  }

  return {
    totals: {
      users: desiredSets.general.size,
      general: desiredSets.general.size,
      inactive_7d: desiredSets.inactive_7d.size,
      pro: desiredSets.pro.size,
      unsubscribed: unsubscribedCount,
    },
    toCreate,
    toUpdate,
    segments,
  };
}

/**
 * Computes live General, Inactive 7d+, Pro Users, and unsubscribed status from
 * Postgres and applies only the minimal diff to Resend.
 */
export async function syncAllSegmentsWithResend(env, sql) {
  if (!getContactsKey(env)) {
    return { ok: false, skipped: true, error: "RESEND_CONTACTS_API_KEY not configured" };
  }

  const dbUsers = await sql`
    SELECT
      email,
      COALESCE(NULLIF(TRIM(clerk_name), ''), NULLIF(TRIM(name), ''), '') AS name,
      COALESCE(is_subscribed, FALSE) AS is_subscribed,
      COALESCE(broadcast_unsubscribed, FALSE) AS broadcast_unsubscribed,
      (last_active IS NULL OR last_active < NOW() - INTERVAL '7 days') AS is_inactive_7d
    FROM users
    ORDER BY created_at ASC
  `;

  const [contactsRes, generalRes, inactiveRes, proRes] = await Promise.all([
    fetchAllPages(env, "/contacts"),
    fetchAllPages(env, `/segments/${RESEND_SEGMENTS.GENERAL}/contacts`),
    fetchAllPages(env, `/segments/${RESEND_SEGMENTS.INACTIVE_7D}/contacts`),
    fetchAllPages(env, `/segments/${RESEND_SEGMENTS.PRO}/contacts`),
  ]);

  const firstFailure = [contactsRes, generalRes, inactiveRes, proRes].find((r) => !r.ok);
  if (firstFailure) {
    return { ok: false, error: firstFailure.error || "Failed to read Resend contacts/segments" };
  }

  const diff = computeSegmentDiff(dbUsers, {
    contacts: contactsRes.items,
    segments: {
      general: generalRes.items,
      inactive_7d: inactiveRes.items,
      pro: proRes.items,
    },
  });

  // 1. Create / update global contacts first so segment calls always succeed.
  const contactTasks = [
    ...diff.toCreate.map((payload) => () =>
      resendFetch(env, "/contacts", { method: "POST", body: JSON.stringify(payload) })
    ),
    ...diff.toUpdate.map(({ email, patch }) => () =>
      resendFetch(env, `/contacts/${encodeURIComponent(email)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      })
    ),
  ];
  const contactStats = await runBatched(contactTasks, 5, 350);

  // 2. Apply minimal segment membership diffs (add/remove).
  const segmentTasks = [];
  for (const { key, id } of SEGMENT_KEYS) {
    const { toAdd, toRemove } = diff.segments[key];
    for (const email of toAdd) {
      segmentTasks.push(() =>
        resendFetch(env, `/contacts/${encodeURIComponent(email)}/segments/${id}`, { method: "POST" })
      );
    }
    for (const email of toRemove) {
      segmentTasks.push(() =>
        resendFetch(env, `/contacts/${encodeURIComponent(email)}/segments/${id}`, { method: "DELETE" })
      );
    }
  }
  const segStats = await runBatched(segmentTasks, 5, 350);

  const summary = {
    ok: true,
    totals: diff.totals,
    changes: {
      contacts_created: diff.toCreate.length,
      contacts_updated: diff.toUpdate.length,
      added: {
        general: diff.segments.general.toAdd.length,
        inactive_7d: diff.segments.inactive_7d.toAdd.length,
        pro: diff.segments.pro.toAdd.length,
      },
      removed: {
        general: diff.segments.general.toRemove.length,
        inactive_7d: diff.segments.inactive_7d.toRemove.length,
        pro: diff.segments.pro.toRemove.length,
      },
    },
    failed: contactStats.failed + segStats.failed,
  };

  console.log(JSON.stringify({ level: "info", message: "resend segments synced", ...summary }));
  return summary;
}

/**
 * Creates (and optionally sends) a Resend Marketing Broadcast to a synced segment.
 * Uses 0 transactional email quota.
 */
export async function sendMarketingBroadcast(env, { segmentId, fromEmail, name, subject, html, text, send = true }) {
  const createRes = await resendFetch(env, "/broadcasts", {
    method: "POST",
    body: JSON.stringify({
      segment_id: segmentId,
      from: `AlgoTracker <${fromEmail}>`,
      name,
      subject,
      html,
      text,
    }),
  });
  if (!createRes.ok) {
    return { ok: false, error: createRes.error || "Failed to create marketing broadcast" };
  }

  const broadcastId = createRes.data?.id;
  if (!broadcastId) {
    return { ok: false, error: "Resend did not return a broadcast ID" };
  }

  const broadcastUrl = `https://resend.com/broadcasts/${broadcastId}`;
  if (!send) {
    return { ok: true, id: broadcastId, sent: false, status: "draft", url: broadcastUrl };
  }

  const sendRes = await resendFetch(env, `/broadcasts/${encodeURIComponent(broadcastId)}/send`, {
    method: "POST",
  });
  if (!sendRes.ok) {
    return {
      ok: false,
      id: broadcastId,
      url: broadcastUrl,
      error: `Draft created (${broadcastUrl}), but send failed: ${sendRes.error}`,
    };
  }

  return { ok: true, id: broadcastId, sent: true, status: "sent", url: broadcastUrl };
}

/**
 * Upserts a contact in Resend and ensures membership in the General segment
 * (plus Pro Users when isSubscribed is true).
 */
export async function syncContactToResend(env, { email, name, isSubscribed, unsubscribed }) {
  if (!email || !getContactsKey(env)) return { ok: false, skipped: true };
  const safeEmail = normalizeEmail(email);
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
  const safeEmail = normalizeEmail(email);
  return resendFetch(env, `/contacts/${encodeURIComponent(safeEmail)}`, {
    method: "PATCH",
    body: JSON.stringify({ unsubscribed: true }),
  });
}
