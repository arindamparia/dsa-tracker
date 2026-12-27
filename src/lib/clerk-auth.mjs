/**
 * Shared Clerk JWT verification for Cloudflare Workers.
 * Passes env explicitly — never caches secrets or clients at module scope.
 */
import { verifyToken, createClerkClient } from "@clerk/backend";
import { jsonResponse } from "./http.mjs";

function authError(msg) {
  const err = new Error("Unauthorized: " + msg);
  err.statusCode = 401;
  return err;
}

export async function getAuthInfo(request, env) {
  const authHeader = request.headers.get("authorization") || "";
  const token = authHeader.replace(/^bearer\s+/i, "").trim();

  if (!token) {
    throw authError("No token provided");
  }

  try {
    const payload = await verifyToken(token, {
      secretKey: env.CLERK_SECRET_KEY,
      clockSkewInMs: 300000,
    });

    const clerkId = payload.sub;

    if (payload.email) {
      const name =
        payload.name ||
        [payload.first_name, payload.last_name].filter(Boolean).join(" ") ||
        null;
      return { email: String(payload.email).toLowerCase(), clerkId, name };
    }

    const clerk = createClerkClient({ secretKey: env.CLERK_SECRET_KEY });
    const user = await clerk.users.getUser(clerkId);
    const primary = user.emailAddresses.find(
      (e) => e.id === user.primaryEmailAddressId
    );
    const email = primary?.emailAddress;
    if (!email) throw new Error("No primary email on Clerk account");

    const name = [user.firstName, user.lastName].filter(Boolean).join(" ") || null;
    return { email: email.toLowerCase(), clerkId, name };
  } catch (err) {
    if (err.statusCode === 401) throw err;
    throw authError(err.message);
  }
}

export async function getAuthEmail(request, env) {
  return (await getAuthInfo(request, env)).email;
}

export function unauthorized(message = "Unauthorized", headers = {}) {
  return jsonResponse({ ok: false, error: message }, 401, headers);
}
