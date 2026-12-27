import { Resend } from "resend";
import { getAuthInfo, unauthorized } from "../lib/clerk-auth.mjs";
import { createDb } from "../lib/db.mjs";
import { buildComebackEmail } from "../lib/admin-emails.mjs";
import { jsonResponse, textResponse, timingSafeEqualStr } from "../lib/http.mjs";

function verifyReminderSecret(url, env) {
  const secret = env.REMINDER_SECRET;
  const provided = url.searchParams.get("secret") || "";
  return Boolean(secret && timingSafeEqualStr(provided, secret));
}

export async function runMorningReminder(env) {
  const resend = new Resend(env.RESEND_API_KEY);
  const sql = createDb(env, null);
  const siteUrl = env.URL || "https://algotracker.xyz";
  const fromEmail = env.RESEND_FROM_EMAIL || "onboarding@resend.dev";

  try {
    const users = await sql`
      SELECT email,
             COALESCE(NULLIF(TRIM(reminder_email), ''), email) AS send_to,
             name
      FROM   users
      WHERE  reminders_enabled = TRUE
        AND  role = 'ADMIN'
    `;

    if (!users.length) return { ok: true, count: 0 };

    const userEmails = users.map((u) => u.email);
    const [[{ total: totalQuestions }], allDone] = await Promise.all([
      sql`SELECT COUNT(*) AS total FROM questions`,
      sql`
        SELECT user_email, COUNT(*) AS done
        FROM   progress
        WHERE  is_done    = TRUE
          AND  user_email = ANY(${sql.array(userEmails)})
        GROUP  BY user_email
      `,
    ]);
    const total = Number(totalQuestions);
    const doneMap = Object.fromEntries(allDone.map((r) => [r.user_email, Number(r.done)]));

    const allProblems = await sql`
      SELECT u.email AS user_email, sub.name, sub.lc_number, sub.difficulty, sub.topic, sub.url
      FROM   users u
      CROSS JOIN LATERAL (
        SELECT q.name, q.lc_number, q.difficulty, q.topic, q.url
        FROM   questions q
        LEFT JOIN progress p
          ON  p.lc_number  = q.lc_number
          AND p.user_email = u.email
        WHERE  COALESCE(p.is_done, false) = false
        ORDER  BY RANDOM()
        LIMIT  1
      ) sub
      WHERE  u.email = ANY(${sql.array(userEmails)})
    `;
    const problemMap = Object.fromEntries(allProblems.map((r) => [r.user_email, r]));

    const diffStyle = {
      Easy: { color: "#06d6a0", border: "rgba(6,214,160,0.4)" },
      Medium: { color: "#f8b500", border: "rgba(248,181,0,0.4)" },
      Hard: { color: "#ff4757", border: "rgba(255,71,87,0.4)" },
    };

    const todayDate = new Date();
    const today = todayDate.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" });
    const subjectDate = todayDate.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short" });

    let sent = 0;
    for (const user of users) {
      const userEmail = user.email;
      const toEmail = user.send_to;
      const displayName = user.name || toEmail.split("@")[0];
      const problem = problemMap[userEmail] || null;
      const done = doneMap[userEmail] || 0;
      const remaining = total - done;
      const pct = total ? Math.round((done / total) * 100) : 0;
      const ds = diffStyle[problem?.difficulty] || diffStyle.Hard;

      const plainText = problem
        ? [
            `Hi ${displayName},`,
            ``,
            `Here is your LeetCode problem for today (${today}):`,
            ``,
            `  ${problem.name}`,
            `  Difficulty : ${problem.difficulty}`,
            `  Topic      : ${problem.topic}`,
            `  Link       : ${problem.url}`,
            ``,
            `Your progress: ${done} of ${total} solved (${pct}%).`,
            `${remaining} problems remaining.`,
            ``,
            `Open your tracker: ${siteUrl}`,
            ``,
            `— AlgoTracker`,
          ].join("\n")
        : `Hi ${displayName},\n\nNo unsolved problems left — every single one is done. Impressive.\n\nOpen your tracker: ${siteUrl}\n\n— AlgoTracker`;

      const problemBlock = problem
        ? `
        <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:20px;border:1px solid #2a2a3e;border-radius:10px;overflow:hidden;">
          <tr>
            <td style="background:#16162a;padding:10px 20px;border-bottom:1px solid #2a2a3e;">
              <span style="font-size:10px;font-family:monospace;text-transform:uppercase;letter-spacing:1.8px;color:#6b6b85;">&#127919; Problem of the Day</span>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 20px 24px;">
              <p style="margin:0 0 14px;font-size:20px;font-weight:700;color:#e8e8f0;line-height:1.3;">${problem.name}</p>
              <p style="margin:0 0 22px;">
                <span style="display:inline-block;background:transparent;color:${ds.color};border:1px solid ${ds.border};border-radius:999px;padding:3px 12px;font-size:10px;font-weight:700;font-family:monospace;text-transform:uppercase;letter-spacing:0.06em;">${problem.difficulty}</span>
                &nbsp;
                <span style="display:inline-block;background:rgba(124,106,247,0.12);color:#9d8ff7;border:1px solid rgba(124,106,247,0.3);border-radius:4px;padding:3px 10px;font-size:10px;font-family:monospace;">${problem.topic}</span>
              </p>
              <a href="${problem.url}"
                 style="display:inline-block;background:#06d6a0;color:#000811;text-decoration:none;padding:11px 26px;border-radius:7px;font-size:14px;font-weight:700;font-family:monospace;letter-spacing:0.02em;">
                Open on LeetCode &rarr;
              </a>
            </td>
          </tr>
        </table>`
        : `<p style="margin-top:20px;color:#6b6b85;font-size:14px;">Every problem in your list is solved. Nothing left for today!</p>`;

      const progressBar = `
      <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:20px;border:1px solid #2a2a3e;border-radius:10px;overflow:hidden;">
        <tr>
          <td style="padding:16px 20px;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="font-size:10px;font-family:monospace;text-transform:uppercase;letter-spacing:0.1em;color:#6b6b85;">Overall Progress</td>
                <td align="right" style="font-size:13px;font-family:monospace;font-weight:700;color:#06d6a0;">${done}&thinsp;/&thinsp;${total} solved</td>
              </tr>
            </table>
            <div style="margin-top:10px;background:#1e1e2e;border-radius:999px;height:5px;overflow:hidden;">
              <div style="width:${pct}%;background:linear-gradient(90deg,#7c6af7,#06d6a0);height:100%;border-radius:999px;"></div>
            </div>
            <p style="margin:6px 0 0;font-size:10px;font-family:monospace;color:#6b6b85;text-align:right;">${pct}% &middot; ${remaining} remaining</p>
          </td>
        </tr>
      </table>`;

      const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <title>DSA Problem of the Day</title>
</head>
<body style="margin:0;padding:0;background:#0d0d1a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">
    ${problem ? `Today: ${problem.name} (${problem.difficulty}) — ${done}/${total} solved` : "All problems solved!"}
    &zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;
  </div>
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#0d0d1a;padding:32px 16px;">
    <tr>
      <td align="center">
        <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
          <tr>
            <td style="background:#111118;border-radius:14px;border:1px solid #2a2a3e;overflow:hidden;">
              <div style="height:3px;background:linear-gradient(90deg,#7c6af7,#06d6a0);"></div>
              <div style="padding:28px 28px 10px;">
                <p style="margin:0 0 6px;font-size:10px;font-family:monospace;text-transform:uppercase;letter-spacing:2px;color:#6b6b85;">AlgoTracker</p>
                <h1 style="margin:0 0 8px;font-size:26px;font-weight:700;color:#e8e8f0;line-height:1.2;">Good Morning, ${displayName} &#128075;</h1>
                <p style="margin:0;font-size:14px;color:#9898b0;line-height:1.6;">
                  Your daily LeetCode problem is ready. Solve one today, stay sharp always.
                </p>
                ${progressBar}
                ${problemBlock}
                <p style="margin-top:24px;font-size:13px;color:#6b6b85;">
                  <a href="${siteUrl}" style="color:#7c6af7;text-decoration:none;font-weight:600;">Open Dashboard &rarr;</a>
                </p>
              </div>
              <div style="padding:14px 28px;border-top:1px solid #1e1e2e;">
                <p style="margin:0;font-size:10px;color:#6b6b85;font-family:monospace;">
                  Sent at 8:00 AM IST &middot;
                  <a href="${siteUrl}" style="color:#6b6b85;">${siteUrl.replace("https://", "")}</a>
                  &middot;
                  <a href="mailto:${toEmail}?subject=Unsubscribe%20DSA%20Reminder" style="color:#6b6b85;">unsubscribe</a>
                </p>
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

      await resend.emails.send({
        from: `AlgoTracker <${fromEmail}>`,
        to: toEmail,
        reply_to: toEmail,
        subject: `🌅 Your DSA Problem of the Day — ${subjectDate}`,
        text: plainText,
        html,
        headers: {
          "List-Unsubscribe": `<mailto:${toEmail}?subject=Unsubscribe%20DSA%20Reminder>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          "X-Mailer": "AlgoTracker/1.0",
        },
      });
      sent++;
    }

    return { ok: true, count: sent };
  } finally {
    await sql.end({ timeout: 2 }).catch(() => {});
  }
}

export async function runNightReminder(env) {
  const resend = new Resend(env.RESEND_API_KEY);
  const sql = createDb(env, null);
  const siteUrl = env.URL || "https://algotracker.xyz";
  const fromEmail = env.RESEND_FROM_EMAIL || "onboarding@resend.dev";

  const motivations = [
    "Every problem you solve is a version of you that didn't exist yesterday.",
    "The grind is the goal. One more problem, one step closer.",
    "Consistency beats intensity. Show up every day, even when it's hard.",
    "Champions are built in the quiet moments nobody sees. This is one of them.",
    "You're not just solving problems — you're rewiring your brain to think better.",
    "Progress isn't always loud. Sometimes it's just one more problem before bed.",
    "The best time to solve a problem was yesterday. The second best time is right now.",
    "Coding is a skill. Skills are built in the repetitions that feel boring.",
    "Every hard problem you don't skip is interest paid to your future self.",
    "You don't need motivation. You need discipline. Show up anyway.",
    "One problem a day keeps interview panic away.",
    "Small actions, compounded daily, produce extraordinary results.",
  ];

  const diffStyle = {
    Easy: { color: "#06d6a0", border: "rgba(6,214,160,0.4)" },
    Medium: { color: "#f8b500", border: "rgba(248,181,0,0.4)" },
    Hard: { color: "#ff4757", border: "rgba(255,71,87,0.4)" },
  };

  try {
    const users = await sql`
      SELECT email,
             COALESCE(NULLIF(TRIM(reminder_email), ''), email) AS send_to,
             name
      FROM   users
      WHERE  reminders_enabled = TRUE
        AND  role = 'ADMIN'
    `;

    if (!users.length) return { ok: true, count: 0 };

    const userEmails = users.map((u) => u.email);
    const todayDate = new Date();
    const today = todayDate.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long" });
    const subjectDate = todayDate.toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "short" });
    const motivation = motivations[Math.floor(Math.random() * motivations.length)];

    const [allToday, [{ total: totalQuestions }], allDone] = await Promise.all([
      sql`
        SELECT user_email, COUNT(*) AS solved_today
        FROM   progress
        WHERE  is_done     = TRUE
          AND  solved_at  >= CURRENT_DATE
          AND  user_email  = ANY(${sql.array(userEmails)})
        GROUP  BY user_email
      `,
      sql`SELECT COUNT(*) AS total FROM questions`,
      sql`
        SELECT user_email, COUNT(*) AS done
        FROM   progress
        WHERE  is_done    = TRUE
          AND  user_email = ANY(${sql.array(userEmails)})
        GROUP  BY user_email
      `,
    ]);
    const todayMap = Object.fromEntries(allToday.map((r) => [r.user_email, Number(r.solved_today)]));
    const total = Number(totalQuestions);
    const doneMap = Object.fromEntries(allDone.map((r) => [r.user_email, Number(r.done)]));

    const allProblems = await sql`
      SELECT u.email AS user_email, sub.name, sub.lc_number, sub.difficulty, sub.topic, sub.url
      FROM   users u
      CROSS JOIN LATERAL (
        SELECT q.name, q.lc_number, q.difficulty, q.topic, q.url
        FROM   questions q
        LEFT JOIN progress p
          ON  p.lc_number  = q.lc_number
          AND p.user_email = u.email
        WHERE  COALESCE(p.is_done, false) = false
        ORDER  BY RANDOM()
        LIMIT  1
      ) sub
      WHERE  u.email = ANY(${sql.array(userEmails)})
    `;
    const problemMap = Object.fromEntries(allProblems.map((r) => [r.user_email, r]));

    let sent = 0;
    for (const user of users) {
      const userEmail = user.email;
      const toEmail = user.send_to;
      const unsubscribeUrl = `${siteUrl}/.netlify/functions/unsubscribe?email=${encodeURIComponent(toEmail)}`;
      const displayName = user.name || toEmail.split("@")[0];
      const solvedToday = todayMap[userEmail] || 0;
      const suggestedProblem = solvedToday <= 1 ? problemMap[userEmail] || null : null;
      const done = doneMap[userEmail] || 0;
      const remaining = total - done;
      const pct = total ? Math.round((done / total) * 100) : 0;

      const suggestTxt = suggestedProblem
        ? [
            ``,
            `Suggested problem for tonight:`,
            `  ${suggestedProblem.name}`,
            `  Difficulty : ${suggestedProblem.difficulty}`,
            `  Topic      : ${suggestedProblem.topic}`,
            `  Link       : ${suggestedProblem.url}`,
          ].join("\n")
        : "";

      const plainText =
        solvedToday > 1
          ? [
              `Hi ${displayName},`,
              ``,
              `Great work today (${today})!`,
              `You solved ${solvedToday} problems today.`,
              ``,
              `"${motivation}"`,
              ``,
              `Overall: ${done} of ${total} solved (${pct}%).`,
              `${remaining} problems remaining.`,
              ``,
              `Keep the streak going: ${siteUrl}`,
              ``,
              `— AlgoTracker`,
            ].join("\n")
          : [
              `Hi ${displayName},`,
              ``,
              solvedToday === 1
                ? `You solved 1 problem today (${today}). Good start — can you squeeze in one more?`
                : `It's getting late (${today}) and no problems marked done yet.`,
              ``,
              `"${motivation}"`,
              suggestTxt,
              ``,
              `Overall: ${done} of ${total} solved (${pct}%).`,
              ``,
              `Open your tracker: ${siteUrl}`,
              ``,
              `— AlgoTracker`,
            ].join("\n");

      const suggestionBlock = suggestedProblem
        ? (() => {
            const ds = diffStyle[suggestedProblem.difficulty] || diffStyle.Hard;
            return `
        <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:16px;border:1px solid #2a2a3e;border-radius:10px;overflow:hidden;">
          <tr>
            <td style="background:#16162a;padding:10px 20px;border-bottom:1px solid #2a2a3e;">
              <span style="font-size:10px;font-family:monospace;text-transform:uppercase;letter-spacing:1.8px;color:#7c6af7;">&#127919; One More Before Sleep</span>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 20px 24px;">
              <p style="margin:0 0 14px;font-size:18px;font-weight:700;color:#e8e8f0;line-height:1.3;">${suggestedProblem.name}</p>
              <p style="margin:0 0 20px;">
                <span style="display:inline-block;background:transparent;color:${ds.color};border:1px solid ${ds.border};border-radius:999px;padding:3px 12px;font-size:10px;font-weight:700;font-family:monospace;text-transform:uppercase;letter-spacing:0.06em;">${suggestedProblem.difficulty}</span>
                &nbsp;
                <span style="display:inline-block;background:rgba(124,106,247,0.12);color:#9d8ff7;border:1px solid rgba(124,106,247,0.3);border-radius:4px;padding:3px 10px;font-size:10px;font-family:monospace;">${suggestedProblem.topic}</span>
              </p>
              <a href="${suggestedProblem.url}"
                 style="display:inline-block;background:#7c6af7;color:#fff;text-decoration:none;padding:11px 26px;border-radius:7px;font-size:14px;font-weight:700;font-family:monospace;letter-spacing:0.02em;">
                Open on LeetCode &rarr;
              </a>
            </td>
          </tr>
        </table>`;
          })()
        : "";

      const statusBlock =
        solvedToday > 1
          ? `
        <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:20px;border:1px solid #1a3a2a;border-radius:10px;overflow:hidden;">
          <tr>
            <td style="background:#0d2a1a;padding:10px 20px;border-bottom:1px solid #1a3a2a;">
              <span style="font-size:10px;font-family:monospace;text-transform:uppercase;letter-spacing:1.8px;color:#06d6a0;">&#9989; Today's Progress</span>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 20px 24px;">
              <p style="margin:0 0 8px;font-size:22px;font-weight:700;color:#e8e8f0;line-height:1.3;">${solvedToday} problems solved today</p>
              <p style="margin:0;font-size:13px;color:#9898b0;line-height:1.5;font-style:italic;">&ldquo;${motivation}&rdquo;</p>
            </td>
          </tr>
        </table>`
          : `
        <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:20px;border:1px solid #3a2a1a;border-radius:10px;overflow:hidden;">
          <tr>
            <td style="background:#2a1a0d;padding:10px 20px;border-bottom:1px solid #3a2a1a;">
              <span style="font-size:10px;font-family:monospace;text-transform:uppercase;letter-spacing:1.8px;color:#f8b500;">
                ${solvedToday === 1 ? "&#9888;&#65039; Only 1 problem solved" : "&#9888;&#65039; No problems solved yet"}
              </span>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 20px 24px;">
              <p style="margin:0 0 8px;font-size:18px;font-weight:700;color:#e8e8f0;line-height:1.3;">
                ${solvedToday === 1 ? "Good start — can you squeeze in one more?" : "Still time to solve one before midnight."}
              </p>
              <p style="margin:0 0 20px;font-size:13px;color:#9898b0;line-height:1.5;font-style:italic;">&ldquo;${motivation}&rdquo;</p>
              <a href="${siteUrl}"
                 style="display:inline-block;background:#f8b500;color:#000811;text-decoration:none;padding:11px 26px;border-radius:7px;font-size:14px;font-weight:700;font-family:monospace;letter-spacing:0.02em;">
                Open Tracker &rarr;
              </a>
            </td>
          </tr>
        </table>
        ${suggestionBlock}`;

      const progressBar = `
      <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:20px;border:1px solid #2a2a3e;border-radius:10px;overflow:hidden;">
        <tr>
          <td style="padding:16px 20px;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="font-size:10px;font-family:monospace;text-transform:uppercase;letter-spacing:0.1em;color:#6b6b85;">Overall Progress</td>
                <td align="right" style="font-size:13px;font-family:monospace;font-weight:700;color:#06d6a0;">${done}&thinsp;/&thinsp;${total} solved</td>
              </tr>
            </table>
            <div style="margin-top:10px;background:#1e1e2e;border-radius:999px;height:5px;overflow:hidden;">
              <div style="width:${pct}%;background:linear-gradient(90deg,#7c6af7,#06d6a0);height:100%;border-radius:999px;"></div>
            </div>
            <p style="margin:6px 0 0;font-size:10px;font-family:monospace;color:#6b6b85;text-align:right;">${pct}% &middot; ${remaining} remaining</p>
          </td>
        </tr>
      </table>`;

      const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <title>DSA Night Check-in</title>
</head>
<body style="margin:0;padding:0;background:#0d0d1a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">
    ${solvedToday > 1 ? `${solvedToday} solved today — ${done}/${total} overall. Great work!` : solvedToday === 1 ? `1 solved today — can you do one more? ${done}/${total} overall.` : `No problems solved yet today — still time before midnight!`}
    &zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;
  </div>
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#0d0d1a;padding:32px 16px;">
    <tr>
      <td align="center">
        <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;">
          <tr>
            <td style="background:#111118;border-radius:14px;border:1px solid #2a2a3e;overflow:hidden;">
              <div style="height:3px;background:linear-gradient(90deg,#7c6af7,#06d6a0);"></div>
              <div style="padding:28px 28px 10px;">
                <p style="margin:0 0 6px;font-size:10px;font-family:monospace;text-transform:uppercase;letter-spacing:2px;color:#6b6b85;">AlgoTracker</p>
                <h1 style="margin:0 0 8px;font-size:26px;font-weight:700;color:#e8e8f0;line-height:1.2;">Good Night, ${displayName} &#127769;</h1>
                <p style="margin:0;font-size:14px;color:#9898b0;line-height:1.6;">
                  Here's your end-of-day summary for <strong style="color:#e8e8f0;">${today}</strong>.
                </p>
                ${progressBar}
                ${statusBlock}
                <p style="margin-top:24px;font-size:13px;color:#6b6b85;">
                  <a href="${siteUrl}" style="color:#7c6af7;text-decoration:none;font-weight:600;">Open Dashboard &rarr;</a>
                </p>
              </div>
              <div style="padding:14px 28px;border-top:1px solid #1e1e2e;">
                <p style="margin:0;font-size:10px;color:#6b6b85;font-family:monospace;">
                  Sent at 10:00 PM IST &middot;
                  <a href="${siteUrl}" style="color:#6b6b85;">${siteUrl.replace("https://", "")}</a>
                  &middot;
                  <a href="${unsubscribeUrl}" style="color:#6b6b85;">unsubscribe</a>
                </p>
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

      await resend.emails.send({
        from: `AlgoTracker <${fromEmail}>`,
        to: toEmail,
        reply_to: toEmail,
        subject: `🌙 DSA Night Check-in — ${subjectDate}`,
        text: plainText,
        html,
        headers: {
          "List-Unsubscribe": `<${unsubscribeUrl}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          "X-Mailer": "AlgoTracker/1.0",
        },
      });
      sent++;
    }

    return { ok: true, count: sent };
  } finally {
    await sql.end({ timeout: 2 }).catch(() => {});
  }
}

export async function runBroadcast(env, options = {}) {
  const {
    audience = "all",
    customSubject = "",
    customNote = "",
    testEmail = null,
    previewOnly = false,
  } = options;

  const resend = new Resend(env.RESEND_API_KEY);
  const sql = createDb(env, null);
  const siteUrl = env.URL || "https://algotracker.xyz";
  const fromEmail = env.RESEND_FROM_EMAIL || "onboarding@resend.dev";

  try {
    const validAudience = ["all", "inactive", "subscribed", "admins"].includes(audience)
      ? audience
      : "all";

    const users = testEmail
      ? await sql`
          SELECT email,
                 COALESCE(NULLIF(TRIM(reminder_email), ''), email) AS send_to,
                 COALESCE(NULLIF(TRIM(clerk_name), ''), NULLIF(TRIM(name), ''), '') AS name
          FROM   users
          WHERE  email = ${testEmail}
          LIMIT  1
        `
      : await sql`
          SELECT email,
                 COALESCE(NULLIF(TRIM(reminder_email), ''), email) AS send_to,
                 COALESCE(NULLIF(TRIM(clerk_name), ''), NULLIF(TRIM(name), ''), '') AS name
          FROM   users
          WHERE  COALESCE(broadcast_unsubscribed, FALSE) = FALSE
            AND (
              ${validAudience} = 'all'
              OR (${validAudience} = 'inactive' AND (last_active IS NULL OR last_active < NOW() - INTERVAL '7 days'))
              OR (${validAudience} = 'subscribed' AND is_subscribed = TRUE)
              OR (${validAudience} = 'admins' AND role = 'ADMIN')
            )
          ORDER  BY created_at ASC
        `;

    if (previewOnly) {
      return { ok: true, count: users.length, audience: validAudience };
    }
    if (!users.length) {
      return { ok: true, count: 0, sent: 0, total: 0, audience: validAudience };
    }

    const userEmails = users.map((u) => u.email);
    const [[{ total: totalQuestions }], allDone, allProblems] = await Promise.all([
      sql`SELECT COUNT(*)::int AS total FROM questions`,
      sql`
        SELECT user_email, COUNT(*)::int AS done
        FROM   progress
        WHERE  is_done    = TRUE
          AND  user_email = ANY(${sql.array(userEmails)})
        GROUP  BY user_email
      `,
      sql`
        SELECT u.email AS user_email, sub.name, sub.lc_number, sub.difficulty, sub.topic, sub.url
        FROM   users u
        CROSS JOIN LATERAL (
          SELECT q.name, q.lc_number, q.difficulty, q.topic, q.url
          FROM   questions q
          LEFT JOIN progress p
            ON  p.lc_number  = q.lc_number
            AND p.user_email = u.email
          WHERE  COALESCE(p.is_done, false) = false
          ORDER  BY RANDOM()
          LIMIT  1
        ) sub
        WHERE  u.email = ANY(${sql.array(userEmails)})
      `,
    ]);

    const total = Number(totalQuestions || 0);
    const doneMap = Object.fromEntries(allDone.map((r) => [r.user_email, Number(r.done || 0)]));
    const problemMap = Object.fromEntries(allProblems.map((r) => [r.user_email, r]));

    const buildPayload = (user) => {
      const mail = buildComebackEmail({
        user,
        problem: problemMap[user.email] || null,
        done: doneMap[user.email] || 0,
        total,
        siteUrl,
        customSubject,
        customNote,
        isTest: Boolean(testEmail),
      });
      return { from: `AlgoTracker <${fromEmail}>`, ...mail };
    };

    const BATCH_SIZE = 2;
    const BATCH_DELAY_MS = 1500;
    const allResults = [];
    for (let i = 0; i < users.length; i += BATCH_SIZE) {
      const batch = users.slice(i, i + BATCH_SIZE);
      if (i > 0) await new Promise((res) => setTimeout(res, BATCH_DELAY_MS));
      const batchResults = await Promise.allSettled(
        batch.map((user) => resend.emails.send(buildPayload(user)))
      );
      batchResults.forEach((r, j) => allResults.push({ r, user: batch[j] }));
    }

    let sent = 0;
    let failed = 0;
    for (const { r } of allResults) {
      if (r.status === "fulfilled" && !r.value?.error) sent++;
      else failed++;
    }

    console.log(
      JSON.stringify({
        level: "info",
        message: "broadcast complete",
        audience: testEmail ? "test" : validAudience,
        sent,
        failed,
        total: users.length,
      })
    );
    return { ok: true, sent, failed, total: users.length, audience: testEmail ? "test" : validAudience };
  } finally {
    await sql.end({ timeout: 2 }).catch(() => {});
  }
}

export async function handleMorningReminder(request, url, env) {
  if (!verifyReminderSecret(url, env)) return textResponse("Unauthorized", 401);
  try {
    return jsonResponse(await runMorningReminder(env), 200);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, 500);
  }
}

export async function handleNightReminder(request, url, env) {
  if (!verifyReminderSecret(url, env)) return textResponse("Unauthorized", 401);
  try {
    return jsonResponse(await runNightReminder(env), 200);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, 500);
  }
}

export async function handleBroadcast(request, url, env) {
  if (!verifyReminderSecret(url, env)) return textResponse("Unauthorized", 401);
  try {
    const audience = url.searchParams.get("audience") || "all";
    const previewOnly = url.searchParams.get("preview") === "1";
    return jsonResponse(await runBroadcast(env, { audience, previewOnly }), 200);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, 500);
  }
}

export async function handleTriggerBroadcast(request, env, ctx, headers) {
  if (request.method !== "POST" && request.method !== "GET") {
    return jsonResponse({ ok: false, error: "Method not allowed" }, 405, headers);
  }

  let userEmail;
  try {
    ({ email: userEmail } = await getAuthInfo(request, env));
  } catch (err) {
    return unauthorized(err.message, headers);
  }

  const sql = createDb(env, ctx);
  try {
    const [row] = await sql`SELECT role FROM users WHERE email = ${userEmail}`;
    if (!row || row.role !== "ADMIN") {
      return jsonResponse({ ok: false, error: "Forbidden: admin only" }, 403, headers);
    }

    if (request.method === "GET") {
      const url = new URL(request.url);
      const audience = url.searchParams.get("audience") || "all";
      const result = await runBroadcast(env, { audience, previewOnly: true });
      return jsonResponse(result, 200, headers);
    }

    let body = {};
    try {
      body = (await request.json()) || {};
    } catch {}

    const audience = body.audience || "all";
    const customSubject = typeof body.custom_subject === "string" ? body.custom_subject.slice(0, 140) : "";
    const customNote = typeof body.custom_note === "string" ? body.custom_note.slice(0, 1200) : "";
    const testOnly = body.test_only === true;

    const result = await runBroadcast(env, {
      audience,
      customSubject,
      customNote,
      testEmail: testOnly ? userEmail : null,
    });
    return jsonResponse(result, 200, headers);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, 500, headers);
  } finally {
    sql.__closeAfter();
  }
}
