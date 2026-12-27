/**
 * Transactional & re-engagement emails for AlgoTracker (Resend).
 * Every dynamic value is HTML-escaped to prevent injection in email clients.
 */
import { Resend } from "resend";
import { escapeHtml } from "./http.mjs";

function wrapEmail({ title, preheader, accent = "linear-gradient(90deg,#7c6af7,#06d6a0)", badge, heading, bodyHtml, footerHtml }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background:#09090f;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#e8e8f0;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${escapeHtml(preheader || title)}&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;</div>
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#09090f;padding:32px 14px;">
    <tr>
      <td align="center">
        <table width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;">
          <tr>
            <td style="background:#11111a;border:1px solid #26263a;border-radius:16px;overflow:hidden;">
              <div style="height:3px;background:${accent};"></div>
              <div style="padding:28px 28px 20px;">
                <p style="margin:0 0 12px;font-size:10px;font-family:monospace;text-transform:uppercase;letter-spacing:2px;color:#7c7c9a;">AlgoTracker${badge ? ` &middot; ${escapeHtml(badge)}` : ""}</p>
                <h1 style="margin:0 0 10px;font-size:24px;font-weight:800;line-height:1.25;color:#f4f4fa;letter-spacing:-0.02em;">${heading}</h1>
                ${bodyHtml}
              </div>
              <div style="padding:14px 28px;border-top:1px solid #1e1e2e;background:#0d0d16;">
                <p style="margin:0;font-size:11px;color:#6b6b85;font-family:monospace;line-height:1.6;">${footerHtml}</p>
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function ctaButton(href, label, bg = "#7c6af7", color = "#ffffff") {
  return `<a href="${escapeHtml(href)}" style="display:inline-block;background:${bg};color:${color};text-decoration:none;padding:12px 26px;border-radius:9px;font-size:14px;font-weight:700;letter-spacing:0.01em;">${escapeHtml(label)}</a>`;
}

function featureRow(icon, title, desc) {
  return `
  <tr>
    <td style="padding:10px 0;vertical-align:top;width:30px;font-size:17px;">${icon}</td>
    <td style="padding:10px 0 10px 6px;vertical-align:top;">
      <div style="font-size:13.5px;font-weight:700;color:#e8e8f0;margin-bottom:2px;">${escapeHtml(title)}</div>
      <div style="font-size:12.5px;color:#9898b0;line-height:1.5;">${escapeHtml(desc)}</div>
    </td>
  </tr>`;
}

async function sendResend(env, payload) {
  if (!env?.RESEND_API_KEY) {
    console.warn(JSON.stringify({ level: "warn", message: "skipping email: RESEND_API_KEY missing", to: payload.to }));
    return { ok: false, skipped: true };
  }
  const resend = new Resend(env.RESEND_API_KEY);
  const fromEmail = env.RESEND_FROM_EMAIL || "onboarding@resend.dev";
  const res = await resend.emails.send({
    from: `AlgoTracker <${fromEmail}>`,
    ...payload,
  });
  if (res?.error) {
    throw new Error(res.error.message || JSON.stringify(res.error));
  }
  return { ok: true, id: res?.data?.id ?? res?.id ?? null };
}

function displayNameFor(name, email) {
  const clean = String(name || "").trim();
  return clean || String(email || "there").split("@")[0];
}

// ── 1. Promoted / Demoted Admin Email ─────────────────────────────────────
export function buildRoleChangeEmail({ name, email, newRole, promotedBy, siteUrl }) {
  const dName = displayNameFor(name, email);
  const isAdmin = newRole === "ADMIN";
  const subject = isAdmin
    ? `🛡️ You've been promoted to Admin on AlgoTracker`
    : `Your AlgoTracker role has been updated`;

  const text = isAdmin
    ? [
        `Hi ${dName},`,
        ``,
        `You've been promoted to Admin on AlgoTracker${promotedBy ? ` by ${promotedBy}` : ""}.`,
        ``,
        `You now have access to the Admin Panel:`,
        `- Manage Users (roles, Pro access, AI access & daily limits)`,
        `- Add new problems to the tracker`,
        `- Review genuine user feedback with AI categorization`,
        `- Preview, test, and send re-engagement broadcasts`,
        `- Pro/Premium status + Unlimited AI access`,
        ``,
        `Open AlgoTracker: ${siteUrl}`,
        ``,
        `Please use admin controls responsibly.`,
        `— AlgoTracker`,
      ].join("\n")
    : [
        `Hi ${dName},`,
        ``,
        `Your AlgoTracker account role has been updated from Admin back to User.`,
        `All of your solved problems, notes, and saved solutions remain completely safe.`,
        ``,
        `Open AlgoTracker: ${siteUrl}`,
        `— AlgoTracker`,
      ].join("\n");

  const bodyHtml = isAdmin
    ? `
      <p style="margin:0 0 18px;font-size:14.5px;color:#b4b4cc;line-height:1.65;">
        Hi <strong style="color:#f4f4fa;">${escapeHtml(dName)}</strong>, you've been promoted to <strong style="color:#ff6b77;">Admin</strong> on AlgoTracker. Refresh the site to see the new <strong>Admin</strong> button in your header.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0" style="background:#161624;border:1px solid #2a2a3e;border-radius:12px;padding:10px 18px;margin-bottom:22px;">
        ${featureRow("👥", "User Management", "Search users, view solved counts, toggle Pro/AI access, set daily limits, and promote roles.")}
        ${featureRow("➕", "Add Problems", "Publish new LeetCode, Codeforces, AtCoder, or CSES questions directly to everyone.")}
        ${featureRow("💬", "Feedback Inbox", "Read AI-categorized feature requests, bug reports, and appreciation from users.")}
        ${featureRow("📡", "Broadcasts & Comeback Emails", "Preview, test-send, and reach inactive users with personalized problem recommendations.")}
        ${featureRow("✨", "Pro Status + Unlimited AI", "Your account is also upgraded to Pro with unlimited AI Code Analysis, Ghost Replay, and Mock Interviews.")}
      </table>
      <div style="margin:6px 0 12px;">${ctaButton(siteUrl, "Open Admin Panel →", "#ff4757", "#ffffff")}</div>
      <p style="margin:14px 0 0;font-size:12px;color:#7c7c9a;">With great power comes great responsibility — please be careful with user permissions and broadcast sends.</p>`
    : `
      <p style="margin:0 0 18px;font-size:14.5px;color:#b4b4cc;line-height:1.65;">
        Hi <strong style="color:#f4f4fa;">${escapeHtml(dName)}</strong>, your AlgoTracker account role has been changed to <strong>User</strong>.
      </p>
      <p style="margin:0 0 22px;font-size:13.5px;color:#9898b0;line-height:1.6;">
        Nothing was deleted — all of your solved problems, streaks, notes, and saved solutions are completely safe. If you think this was a mistake, just reply to this email.
      </p>
      ${ctaButton(siteUrl, "Open AlgoTracker →")}`;

  const html = wrapEmail({
    title: subject,
    preheader: isAdmin ? "Your Admin Panel controls are now unlocked." : "Your AlgoTracker role was updated.",
    accent: isAdmin ? "linear-gradient(90deg,#ff4757,#7c6af7)" : "linear-gradient(90deg,#7c6af7,#4f8ef7)",
    badge: isAdmin ? "Admin Access Granted" : "Account Update",
    heading: isAdmin ? `Welcome to the Admin Team &#128737;&#65039;` : `Your Role Has Been Updated`,
    bodyHtml,
    footerHtml: `AlgoTracker &middot; <a href="${escapeHtml(siteUrl)}" style="color:#818cf8;text-decoration:none;">${escapeHtml(siteUrl.replace(/^https?:\/\//, ""))}</a>`,
  });

  return { to: email, subject, text, html };
}

// ── 2. Upgraded / Removed Pro Subscription Email ──────────────────────────
export function buildSubscriptionEmail({ name, email, isSubscribed, dailyLimit, siteUrl }) {
  const dName = displayNameFor(name, email);
  const effectiveLimit = isSubscribed ? Math.max(dailyLimit || 4, 10) : (dailyLimit || 4);
  const subject = isSubscribed
    ? `✨ You're now on AlgoTracker Pro!`
    : `Your AlgoTracker plan is now on Free`;

  const text = isSubscribed
    ? [
        `Hi ${dName},`,
        ``,
        `Awesome news — your AlgoTracker account has been upgraded to Pro!`,
        ``,
        `What's unlocked for you:`,
        `- AI Access enabled across the platform`,
        `- ${effectiveLimit} AI Code Analyses per day (up from 4)`,
        `- Ghost Replay on Hard problems + Snowy AI Chat`,
        `- Socratic Mock Interviews & AI Hints`,
        ``,
        `Open AlgoTracker: ${siteUrl}`,
        `— AlgoTracker`,
      ].join("\n")
    : [
        `Hi ${dName},`,
        ``,
        `Your AlgoTracker account has been moved from Pro back to the Free plan.`,
        `All your progress, notes, solutions, and streaks are 100% preserved.`,
        ``,
        `Current daily AI analysis limit: ${effectiveLimit}/day.`,
        `Open AlgoTracker: ${siteUrl}`,
        `— AlgoTracker`,
      ].join("\n");

  const bodyHtml = isSubscribed
    ? `
      <p style="margin:0 0 18px;font-size:14.5px;color:#b4b4cc;line-height:1.65;">
        Hi <strong style="color:#f4f4fa;">${escapeHtml(dName)}</strong>, your account has been upgraded to <strong style="color:#c4b5fd;">AlgoTracker Pro</strong>. Refresh the site to see your Pro badge inside your profile.
      </p>
      <table width="100%" cellpadding="0" cellspacing="0" style="background:linear-gradient(145deg,rgba(139,92,246,0.12),rgba(6,214,160,0.04));border:1px solid rgba(139,92,246,0.35);border-radius:12px;padding:10px 18px;margin-bottom:22px;">
        ${featureRow("🤖", `${effectiveLimit} AI Code Analyses / Day`, "Deep complexity breakdown, optimal approach comparison, and auto-marking when correct.")}
        ${featureRow("👻", "Ghost Replay for Hard Problems", "Watch the optimal solution typed out live with intuition, brute-force breakdown, and dry run.")}
        ${featureRow("💬", "Socratic Mock Interviews", "Practice explaining your approach out loud with Snowy, your Staff Engineer coach.")}
        ${featureRow("🔗", "Shareable Problem Cards", "Jump straight to any problem with one link (/?q=<number>) and share with friends.")}
      </table>
      ${ctaButton(siteUrl, "Start Using Pro →", "#7c6af7", "#ffffff")}`
    : `
      <p style="margin:0 0 18px;font-size:14.5px;color:#b4b4cc;line-height:1.65;">
        Hi <strong style="color:#f4f4fa;">${escapeHtml(dName)}</strong>, your account has moved back to the <strong>Free</strong> plan.
      </p>
      <p style="margin:0 0 22px;font-size:13.5px;color:#9898b0;line-height:1.6;">
        All of your solved problems, streaks, notes, and saved solutions are 100% safe. Your daily AI analysis limit is now <strong>${effectiveLimit}/day</strong>. Reply anytime if you have questions!
      </p>
      ${ctaButton(siteUrl, "Open AlgoTracker →")}`;

  const html = wrapEmail({
    title: subject,
    preheader: isSubscribed ? `${effectiveLimit} AI analyses/day + Pro perks unlocked.` : "Your AlgoTracker plan was updated.",
    accent: isSubscribed ? "linear-gradient(90deg,#8b5cf6,#06d6a0)" : "linear-gradient(90deg,#64748b,#7c6af7)",
    badge: isSubscribed ? "Pro Unlocked" : "Plan Update",
    heading: isSubscribed ? `Welcome to AlgoTracker Pro &#10024;` : `Your Plan Has Been Updated`,
    bodyHtml,
    footerHtml: `AlgoTracker &middot; <a href="${escapeHtml(siteUrl)}" style="color:#818cf8;text-decoration:none;">${escapeHtml(siteUrl.replace(/^https?:\/\//, ""))}</a>`,
  });

  return { to: email, subject, text, html };
}

// ── 3. AI Access Toggled Email ────────────────────────────────────────────
export function buildAiAccessEmail({ name, email, enabled, dailyLimit, siteUrl }) {
  const dName = displayNameFor(name, email);
  const subject = enabled
    ? `⚡ AI Features are now enabled on your AlgoTracker account`
    : `Update on AI Access for your AlgoTracker account`;

  const text = enabled
    ? `Hi ${dName},\n\nAI features (Code Analysis, Hints, Mock Interview & Ghost Replay) are now enabled on your AlgoTracker account (${dailyLimit || 4} analyses/day).\n\nOpen AlgoTracker: ${siteUrl}\n— AlgoTracker`
    : `Hi ${dName},\n\nAI features have been temporarily paused on your AlgoTracker account. All core tracking, notes, solutions, and study modes remain fully available.\n\nIf you think this is a mistake, reply to this email.\n— AlgoTracker`;

  const bodyHtml = enabled
    ? `
      <p style="margin:0 0 18px;font-size:14.5px;color:#b4b4cc;line-height:1.65;">
        Hi <strong style="color:#f4f4fa;">${escapeHtml(dName)}</strong>, AI access is now <strong style="color:#06d6a0;">enabled</strong> on your account with <strong>${dailyLimit || 4} analyses/day</strong>.
      </p>
      ${ctaButton(siteUrl, "Try AI Analysis →", "#06d6a0", "#05140f")}`
    : `
      <p style="margin:0 0 18px;font-size:14.5px;color:#b4b4cc;line-height:1.65;">
        Hi <strong style="color:#f4f4fa;">${escapeHtml(dName)}</strong>, AI features have been paused on your account by an admin.
      </p>
      <p style="margin:0 0 22px;font-size:13.5px;color:#9898b0;line-height:1.6;">
        All core features — problem tracking, saved solutions, notes, company prep, spaced repetition, and focus mode — continue to work normally. Reply if you'd like to request access back.
      </p>
      ${ctaButton(siteUrl, "Open AlgoTracker →")}`;

  const html = wrapEmail({
    title: subject,
    preheader: enabled ? "AI Code Analysis & Ghost Replay are ready." : "Core tracking remains fully available.",
    accent: enabled ? "linear-gradient(90deg,#06d6a0,#7c6af7)" : "linear-gradient(90deg,#f59e0b,#ef4444)",
    badge: enabled ? "AI Enabled" : "AI Paused",
    heading: enabled ? `AI Features Unlocked &#9889;` : `AI Access Paused`,
    bodyHtml,
    footerHtml: `AlgoTracker &middot; <a href="${escapeHtml(siteUrl)}" style="color:#818cf8;text-decoration:none;">${escapeHtml(siteUrl.replace(/^https?:\/\//, ""))}</a>`,
  });

  return { to: email, subject, text, html };
}

// ── 4. Flagship Comeback / Re-engagement Broadcast Email ──────────────────
export function buildComebackEmail({
  user,
  problem,
  done,
  total,
  siteUrl,
  customSubject,
  customNote,
  isTest = false,
}) {
  const toEmail = user.send_to;
  const dName = displayNameFor(user.name, toEmail);
  const pct = total ? Math.round((done / total) * 100) : 0;
  const remaining = Math.max(0, total - done);
  const unsubscribeUrl = `${siteUrl}/api/unsubscribe?email=${encodeURIComponent(user.email)}`;
  const problemLink = problem ? `${siteUrl}/?q=${encodeURIComponent(problem.lc_number)}` : siteUrl;

  const diffStyle = {
    Easy: { color: "#06d6a0", border: "rgba(6,214,160,0.4)" },
    Medium: { color: "#f8b500", border: "rgba(248,181,0,0.4)" },
    Hard: { color: "#ff4757", border: "rgba(255,71,87,0.4)" },
  };
  const ds = diffStyle[problem?.difficulty] || diffStyle.Medium;

  const baseSubject =
    (customSubject || "").trim() ||
    `${dName}, AlgoTracker just got 5× faster — your next problem is waiting ⚡`;
  const subject = isTest ? `[TEST] ${baseSubject}` : baseSubject;

  const noteHtml = (customNote || "").trim()
    ? `<div style="margin:0 0 20px;padding:14px 16px;background:rgba(124,106,247,0.10);border-left:3px solid #7c6af7;border-radius:0 10px 10px 0;font-size:13.5px;color:#e0ddff;line-height:1.6;">${escapeHtml(customNote.trim()).replace(/\n/g, "<br>")}</div>`
    : "";

  const progressCard = `
    <div style="margin:0 0 20px;padding:16px 18px;background:#161624;border:1px solid #26263a;border-radius:12px;">
      <table width="100%" cellpadding="0" cellspacing="0">
        <tr>
          <td style="font-size:10px;font-family:monospace;text-transform:uppercase;letter-spacing:0.12em;color:#7c7c9a;">Your Progress</td>
          <td align="right" style="font-size:13px;font-family:monospace;font-weight:700;color:#06d6a0;">${done} / ${total} solved</td>
        </tr>
      </table>
      <div style="margin-top:9px;background:#222236;border-radius:999px;height:6px;overflow:hidden;">
        <div style="width:${pct}%;background:linear-gradient(90deg,#7c6af7,#06d6a0);height:100%;border-radius:999px;"></div>
      </div>
      <p style="margin:7px 0 0;font-size:11px;font-family:monospace;color:#7c7c9a;text-align:right;">
        ${pct}% complete &middot; ${remaining} problem${remaining === 1 ? "" : "s"} left to conquer
      </p>
    </div>`;

  const problemCard = problem
    ? `
    <div style="margin:0 0 22px;border:1px solid rgba(124,106,247,0.38);border-radius:12px;overflow:hidden;background:linear-gradient(145deg,rgba(124,106,247,0.12),rgba(6,214,160,0.04));">
      <div style="padding:9px 18px;border-bottom:1px solid rgba(124,106,247,0.25);background:rgba(124,106,247,0.08);">
        <span style="font-size:10px;font-family:monospace;text-transform:uppercase;letter-spacing:1.6px;color:#c4b5fd;">&#127919; One Quick Win For Today</span>
      </div>
      <div style="padding:18px;">
        <div style="font-size:11px;font-family:monospace;color:#9d8ff7;margin-bottom:4px;">#${escapeHtml(problem.lc_number)}</div>
        <div style="font-size:18px;font-weight:800;color:#f4f4fa;line-height:1.3;margin-bottom:12px;">${escapeHtml(problem.name)}</div>
        <div style="margin-bottom:16px;">
          <span style="display:inline-block;color:${ds.color};border:1px solid ${ds.border};border-radius:999px;padding:3px 11px;font-size:10px;font-weight:700;font-family:monospace;text-transform:uppercase;">${escapeHtml(problem.difficulty)}</span>
          &nbsp;
          <span style="display:inline-block;background:rgba(124,106,247,0.12);color:#b8acff;border:1px solid rgba(124,106,247,0.28);border-radius:5px;padding:3px 10px;font-size:10px;font-family:monospace;">${escapeHtml(problem.topic)}</span>
        </div>
        ${ctaButton(problemLink, "Open Problem in AlgoTracker →", "#06d6a0", "#05140f")}
      </div>
    </div>`
    : "";

  const bodyHtml = `
    <p style="margin:0 0 18px;font-size:14.5px;color:#b4b4cc;line-height:1.65;">
      Hey <strong style="color:#f4f4fa;">${escapeHtml(dName)}</strong> — we've missed seeing you on the grind! We just shipped our biggest speed &amp; experience upgrade yet so your daily prep feels instant.
    </p>
    ${noteHtml}
    ${progressCard}
    ${problemCard}
    <p style="margin:0 0 8px;font-size:10px;font-family:monospace;text-transform:uppercase;letter-spacing:1.6px;color:#7c7c9a;">What's New</p>
    <table width="100%" cellpadding="0" cellspacing="0" style="background:#161624;border:1px solid #26263a;border-radius:12px;padding:8px 18px;margin-bottom:22px;">
      ${featureRow("⚡", "5× Faster Everywhere", "We completely rebuilt our backend for speed. Pages, progress sync, and study tools now load almost instantly.")}
      ${featureRow("🔗", "Shareable Problem Spotlight Links", "Click Share on any problem to send a direct link (/?q=1) that opens a clean quick-action card right after login.")}
      ${featureRow("👻", "Ghost Replay & Snowy Chat", "Stuck on a Hard problem? Watch the optimal code typed out live with intuition, dry run, and live Q&A.")}
      ${featureRow("💬", "Socratic Mock Interviews", "Practice explaining your approach out loud — Snowy probes your logic like a real interviewer.")}
    </table>
    <div style="text-align:center;padding:8px 0 4px;">
      ${ctaButton(siteUrl, "Back to My Dashboard →", "#7c6af7", "#ffffff")}
      <p style="margin:14px 0 0;font-size:12px;color:#7c7c9a;">Even 1 problem today keeps the streak alive. Reply anytime if you want a feature or hit a bug — we actually read every email.</p>
    </div>`;

  const plainText = [
    `Hey ${dName},`,
    ``,
    `We've missed seeing you on the grind! AlgoTracker just shipped a huge speed & feature upgrade:`,
    (customNote || "").trim() ? `\n${customNote.trim()}\n` : "",
    `- 5× Faster page loads and instant progress sync`,
    `- Shareable Problem Links (/?q=<number>) with a quick-action Spotlight card`,
    `- Ghost Replay Engine for Hard problems + live Snowy Q&A`,
    `- Socratic Mock Interviews`,
    ``,
    `Your progress: ${done} / ${total} solved (${pct}%, ${remaining} remaining).`,
    problem
      ? `\nOne quick win for today: #${problem.lc_number} ${problem.name} (${problem.difficulty}, ${problem.topic})\nOpen directly: ${problemLink}`
      : "",
    ``,
    `Open AlgoTracker: ${siteUrl}`,
    `— AlgoTracker`,
    ``,
    `Unsubscribe: ${unsubscribeUrl}`,
  ]
    .filter((line) => line !== undefined)
    .join("\n");

  const html = wrapEmail({
    title: subject,
    preheader: problem
      ? `5× faster + today's pick: ${problem.name} (${done}/${total} solved)`
      : `5× faster on Cloudflare — ${done}/${total} solved so far!`,
    accent: "linear-gradient(90deg,#7c6af7,#06d6a0)",
    badge: isTest ? "Test Preview" : "We Upgraded Everything",
    heading: `AlgoTracker Just Got <span style="color:#06d6a0;">5&times; Faster</span> &#9889;`,
    bodyHtml,
    footerHtml: `You're receiving this because you have an AlgoTracker account. &middot; <a href="${escapeHtml(unsubscribeUrl)}" style="color:#818cf8;text-decoration:none;">Unsubscribe</a> &middot; <a href="${escapeHtml(siteUrl)}" style="color:#818cf8;text-decoration:none;">Dashboard</a>`,
  });

  return {
    to: toEmail,
    subject,
    text: plainText,
    html,
    headers: {
      "X-Mailer": "AlgoTracker/2.0",
      "List-Unsubscribe": `<${unsubscribeUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      Precedence: "bulk",
    },
  };
}

// ── 5. Resend Marketing Broadcast Template (0 transactional quota) ────────
export function buildMarketingComebackTemplate({ customSubject, customNote, siteUrl }) {
  const safeSiteUrl = siteUrl || "https://algotracker.xyz";
  const subject =
    (customSubject || "").trim() ||
    "{{{FIRST_NAME|Hey}}}, AlgoTracker just got 5× faster — come back for 1 quick problem ⚡";

  const noteHtml = (customNote || "").trim()
    ? `<div style="margin:0 0 20px;padding:14px 16px;background:rgba(124,106,247,0.10);border-left:3px solid #7c6af7;border-radius:0 10px 10px 0;font-size:13.5px;color:#e0ddff;line-height:1.6;">${escapeHtml(customNote.trim()).replace(/\n/g, "<br>")}</div>`
    : "";

  const bodyHtml = `
    <p style="margin:0 0 18px;font-size:14.5px;color:#b4b4cc;line-height:1.65;">
      Hey <strong style="color:#f4f4fa;">{{{FIRST_NAME|there}}}</strong> — we've missed seeing you on the grind! We just shipped our biggest speed &amp; experience upgrade yet so your daily prep feels instant.
    </p>
    ${noteHtml}
    <p style="margin:0 0 8px;font-size:10px;font-family:monospace;text-transform:uppercase;letter-spacing:1.6px;color:#7c7c9a;">What's New</p>
    <table width="100%" cellpadding="0" cellspacing="0" style="background:#161624;border:1px solid #26263a;border-radius:12px;padding:8px 18px;margin-bottom:22px;">
      ${featureRow("⚡", "5× Faster Everywhere", "We completely rebuilt our backend for speed. Pages, progress sync, and study tools now load almost instantly.")}
      ${featureRow("🔗", "Shareable Problem Spotlight Links", "Click Share on any problem to send a direct link (/?q=1) that opens a clean quick-action card right after login.")}
      ${featureRow("👻", "Ghost Replay & Snowy Chat", "Stuck on a Hard problem? Watch the optimal code typed out live with intuition, dry run, and live Q&A.")}
      ${featureRow("💬", "Socratic Mock Interviews", "Practice explaining your approach out loud — Snowy probes your logic like a real interviewer.")}
    </table>
    <div style="text-align:center;padding:8px 0 4px;">
      ${ctaButton(safeSiteUrl, "Back to My Dashboard →", "#7c6af7", "#ffffff")}
      <p style="margin:14px 0 0;font-size:12px;color:#7c7c9a;">Even 1 problem today keeps the streak alive. Reply anytime if you want a feature or hit a bug — we actually read every email.</p>
    </div>`;

  const text = [
    `Hey {{{FIRST_NAME|there}}},`,
    ``,
    `We've missed seeing you on the grind! AlgoTracker just shipped a huge speed & feature upgrade:`,
    (customNote || "").trim() ? `\n${customNote.trim()}\n` : "",
    `- 5× Faster page loads and instant progress sync`,
    `- Shareable Problem Links (/?q=<number>) with a quick-action Spotlight card`,
    `- Ghost Replay Engine for Hard problems + live Snowy Q&A`,
    `- Socratic Mock Interviews`,
    ``,
    `Open AlgoTracker: ${safeSiteUrl}`,
    `— AlgoTracker`,
    ``,
    `Unsubscribe: {{{RESEND_UNSUBSCRIBE_URL}}}`,
  ]
    .filter((line) => line !== undefined)
    .join("\n");

  const html = wrapEmail({
    title: subject.replace(/\{\{\{FIRST_NAME\|([^}]*)\}\}\}/g, "$1"),
    preheader: "We rebuilt AlgoTracker to feel instant — even 1 problem today keeps your streak alive.",
    accent: "linear-gradient(90deg,#7c6af7,#06d6a0)",
    badge: "We Upgraded Everything",
    heading: `AlgoTracker Just Got <span style="color:#06d6a0;">5&times; Faster</span> &#9889;`,
    bodyHtml,
    footerHtml: `You're receiving this because you have an AlgoTracker account. &middot; <a href="{{{RESEND_UNSUBSCRIBE_URL}}}" style="color:#818cf8;text-decoration:none;">Unsubscribe</a> &middot; <a href="${escapeHtml(safeSiteUrl)}" style="color:#818cf8;text-decoration:none;">Dashboard</a>`,
  });

  return { subject, html, text };
}

export async function sendAdminActionEmail(env, payload) {
  try {
    return await sendResend(env, payload);
  } catch (err) {
    console.error(JSON.stringify({ level: "error", message: "admin action email failed", error: err.message }));
    return { ok: false, error: err.message };
  }
}

export { sendResend };
