import { Resend } from "resend";
import { getAuthInfo, unauthorized } from "../lib/clerk-auth.mjs";
import { createDb } from "../lib/db.mjs";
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

export async function runBroadcast(env) {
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
      WHERE  COALESCE(broadcast_unsubscribed, FALSE) = FALSE
      ORDER  BY created_at ASC
    `;

    if (!users.length) return { ok: true, count: 0, sent: 0, total: 0 };

    const userEmails = users.map((u) => u.email);
    const diffStyle = {
      Easy: { color: "#06d6a0", border: "rgba(6,214,160,0.35)" },
      Medium: { color: "#f8b500", border: "rgba(248,181,0,0.35)" },
      Hard: { color: "#ff4757", border: "rgba(255,71,87,0.35)" },
    };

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

    const buildPayload = (user) => {
      const toEmail = user.send_to;
      const displayName = user.name || user.send_to.split("@")[0];
      const problem = problemMap[user.email] || null;
      const ds = diffStyle[problem?.difficulty] || diffStyle.Hard;
      const unsubscribeUrl = `${siteUrl}/.netlify/functions/unsubscribe?email=${encodeURIComponent(user.email)}`;

      const problemPlain = problem
        ? [
            ``,
            `🎯 Try This Today`,
            `   ${problem.name}`,
            `   Difficulty: ${problem.difficulty}  ·  Topic: ${problem.topic}`,
            `   ${problem.url}`,
          ].join("\n")
        : "";

      const problemCardHtml = problem
        ? `
        <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:20px;border:1px solid #2a2a3e;border-radius:10px;overflow:hidden;">
          <tr>
            <td style="background:#16162a;padding:10px 20px;border-bottom:1px solid #2a2a3e;">
              <span style="font-size:10px;font-family:monospace;text-transform:uppercase;letter-spacing:1.8px;color:#6b6b85;">&#127919; Try This Today</span>
            </td>
          </tr>
          <tr>
            <td style="padding:18px 20px 22px;">
              <p style="margin:0 0 10px;font-size:18px;font-weight:700;color:#e8e8f0;line-height:1.3;">${problem.name}</p>
              <p style="margin:0 0 18px;">
                <span style="display:inline-block;color:${ds.color};border:1px solid ${ds.border};border-radius:999px;padding:3px 12px;font-size:10px;font-weight:700;font-family:monospace;text-transform:uppercase;letter-spacing:0.06em;">${problem.difficulty}</span>
                &nbsp;
                <span style="display:inline-block;background:rgba(124,106,247,0.1);color:#9d8ff7;border:1px solid rgba(124,106,247,0.25);border-radius:4px;padding:3px 10px;font-size:10px;font-family:monospace;">${problem.topic}</span>
              </p>
              <a href="${problem.url}" style="display:inline-block;background:#06d6a0;color:#000811;text-decoration:none;padding:10px 24px;border-radius:7px;font-size:13px;font-weight:700;font-family:monospace;letter-spacing:0.02em;">Solve It Now &rarr;</a>
            </td>
          </tr>
        </table>`
        : "";

      const plainText = [
        `Hi ${displayName},`,
        ``,
        `Interview season is brutal. You need every edge you can get.`,
        ``,
        `AlgoTracker just got a serious upgrade — here's what's new and why it matters:`,
        ``,
        `👻 Ghost Replay Engine`,
        `   Watch the optimal solution being typed out character-by-character in Python, C++, Java, or Go.`,
        `   It breaks down the Naive Approach, the Intuition, and provides a Mental Dry Run.`,
        ``,
        `💬 Socratic Mock Interviews`,
        `   Stop reading solutions. Start explaining them out loud.`,
        `   Snowy will interview you on any problem you attempt. She never gives away the answer.`,
        ``,
        `⚡ Lightning-Fast, Unbreakable Engine`,
        `   We rebuilt our backend to be bulletproof. The AI generation happens via a fault-tolerant background process.`,
        `   Plus, with Smart Auto-Marking, whenever the AI verifies your code, it automatically updates your streak.`,
        ``,
        problemPlain,
        ``,
        `These aren't just UI polish. Each one is designed to remove friction between you and consistent daily practice.`,
        ``,
        `Open AlgoTracker: ${siteUrl}`,
        ``,
        `— AlgoTracker`,
        `P.S. Reply to this email if you have feedback or questions. We actually read it.`,
        ``,
        `To unsubscribe: ${unsubscribeUrl}`,
      ].join("\n");

      const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <title>AlgoTracker — What's New</title>
</head>
<body style="margin:0;padding:0;background:#09090b;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">
    Stop grinding blindly. Your AI Study Buddy just dropped.
    &zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;
  </div>
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#09090b;padding:32px 16px;">
    <tr>
      <td align="center">
        <table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;">
          <tr>
            <td style="background:#09090b;overflow:hidden;">
              <table width="100%" cellpadding="0" cellspacing="0" style="background:linear-gradient(180deg, #180d2b 0%, #09090b 100%);">
                <tr>
                  <td align="center" style="padding:56px 40px 32px;border-bottom:1px solid rgba(139,92,246,0.3);">
                    <span style="display:inline-block;background:rgba(139,92,246,0.1);border:1px solid rgba(139,92,246,0.3);border-radius:100px;padding:6px 16px;font-size:11px;font-weight:800;letter-spacing:0.15em;text-transform:uppercase;color:#c4b5fd;margin-bottom:24px;">&#128293; Massive Platform Update</span>
                    <h1 style="margin:0 0 16px;font-size:32px;font-weight:900;color:#ffffff;line-height:1.2;letter-spacing:-0.03em;">
                      Stop grinding blindly. Your <span style="color:#a78bfa;">AI Study Buddy</span> just dropped.
                    </h1>
                    <p style="margin:0;font-size:16px;color:#94a3b8;font-weight:400;line-height:1.5;">
                      Reading 100 lines of someone else's optimal code is exhausting. We just changed how you prep for FAANG.
                    </p>
                  </td>
                </tr>
              </table>
              <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:32px;">
                <tr>
                  <td style="padding:0 32px;">
                    <div style="padding:24px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.08);border-radius:16px;text-align:center;">
                      <p style="margin:0;font-size:15px;color:#cbd5e1;line-height:1.6;">
                        Stuck on a <strong style="color:#fff;">Hard</strong> problem? Hit the <strong style="color:#fff;">Summon Ghost</strong> button. Watch an elite Staff Engineer write the solution live, explain their thought process, and answer your questions mid-code.
                      </p>
                    </div>
                  </td>
                </tr>
              </table>
              <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:32px;">
                <tr>
                  <td style="padding:0 32px;">
                    <div style="margin-bottom:24px;padding:24px;border-radius:16px;background:linear-gradient(145deg, rgba(139,92,246,0.12) 0%, rgba(109,40,217,0.02) 100%);border:1px solid rgba(139,92,246,0.25);">
                      <p style="margin:0 0 8px;"><span style="font-size:24px;vertical-align:middle;margin-right:12px;">&#128123;</span><strong style="font-size:18px;color:#ffffff;">Ghost Replay Engine</strong></p>
                      <p style="margin:0 0 16px;font-size:14px;color:#94a3b8;line-height:1.6;">Watch the optimal solution being typed out character-by-character in <strong style="color:#fff;">Python, C++, Java, or Go</strong>. It breaks down the Naive Approach, the Intuition, and provides a Mental Dry Run before the coding even begins.</p>
                      <div style="background:#000;border:1px solid rgba(255,255,255,0.1);border-radius:8px;padding:16px;font-family:monospace;font-size:12px;line-height:1.6;">
                        <span style="color:#475569;font-style:italic;"># Ask questions while the code is generating:</span><br>
                        <strong style="color:#f472b6;">You:</strong> <span style="color:#cbd5e1;">Wait, why are we using a monotonic stack here?</span><br>
                        <strong style="color:#818cf8;">Snowy:</strong> <span style="color:#cbd5e1;">Great question! We need to find the "next greater element" in O(1)...</span>
                      </div>
                    </div>
                    <div style="margin-bottom:24px;padding:24px;border-radius:16px;background:linear-gradient(145deg, rgba(16,185,129,0.12) 0%, rgba(5,150,105,0.02) 100%);border:1px solid rgba(16,185,129,0.25);">
                      <p style="margin:0 0 8px;"><span style="font-size:24px;vertical-align:middle;margin-right:12px;">&#128172;</span><strong style="font-size:18px;color:#ffffff;">Socratic Mock Interviews</strong></p>
                      <p style="margin:0;font-size:14px;color:#94a3b8;line-height:1.6;">Stop reading solutions. <strong style="color:#fff;">Start explaining them out loud.</strong> Snowy will interview you on any problem you attempt. She never gives away the answer—she probes your logic and trains you to articulate your thoughts just like a real interview.</p>
                    </div>
                    <div style="margin-bottom:24px;padding:24px;border-radius:16px;background:linear-gradient(145deg, rgba(245,158,11,0.12) 0%, rgba(217,119,6,0.02) 100%);border:1px solid rgba(245,158,11,0.25);">
                      <p style="margin:0 0 8px;"><span style="font-size:24px;vertical-align:middle;margin-right:12px;">&#9889;</span><strong style="font-size:18px;color:#ffffff;">Lightning-Fast, Unbreakable Engine</strong></p>
                      <p style="margin:0;font-size:14px;color:#94a3b8;line-height:1.6;">We just rebuilt our backend to be bulletproof. The AI generation now happens via a <strong style="color:#fff;">fault-tolerant background process</strong>. Close the tab while generating? No problem. It keeps working. Plus, Auto-Marking instantly tracks your streak.</p>
                    </div>
                    ${problemCardHtml}
                    <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:40px;border-top:1px solid rgba(255,255,255,0.08);border-bottom:1px solid rgba(255,255,255,0.08);">
                      <tr>
                        <td align="center" style="padding:40px 0;">
                          <h2 style="margin:0 0 24px;font-size:24px;font-weight:900;color:#fff;">Your next problem is waiting.</h2>
                          <a href="${siteUrl}" style="display:inline-block;background:#7c3aed;color:#ffffff;font-weight:800;font-size:16px;padding:16px 40px;border-radius:100px;text-decoration:none;">Try Ghost Replay Now</a><br>
                          <a href="${siteUrl}" style="display:inline-block;color:#a78bfa;font-weight:600;font-size:14px;text-decoration:none;margin-top:16px;">View my dashboard &rarr;</a>
                        </td>
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center" style="padding:32px 32px 48px;">
                    <p style="margin:0;font-size:12px;color:#475569;line-height:1.6;">
                      You are receiving this because you're a registered user of AlgoTracker aiming to crush your placements.<br>
                      <a href="${unsubscribeUrl}" style="color:#818cf8;text-decoration:none;">Unsubscribe</a> | <a href="${siteUrl}" style="color:#818cf8;text-decoration:none;">Manage Preferences</a>
                    </p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

      return {
        from: `AlgoTracker <${fromEmail}>`,
        to: toEmail,
        subject: `${displayName}, the way you've been prepping for tech interviews is broken 👻`,
        text: plainText,
        html,
        headers: {
          "X-Mailer": "AlgoTracker/1.0",
          "List-Unsubscribe": `<${unsubscribeUrl}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          Precedence: "bulk",
        },
      };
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
    for (const { r } of allResults) {
      if (r.status === "fulfilled" && !r.value?.error) sent++;
    }

    console.log(JSON.stringify({ level: "info", message: "broadcast complete", sent, total: users.length }));
    return { ok: true, sent, total: users.length };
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
    return jsonResponse(await runBroadcast(env), 200);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, 500);
  }
}

export async function handleTriggerBroadcast(request, env, ctx, headers) {
  if (request.method !== "POST") {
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
    const result = await runBroadcast(env);
    return jsonResponse(result, 200, headers);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, 500, headers);
  } finally {
    sql.__closeAfter();
  }
}
