const AI_LIMIT_PER_MINUTE = 10;

export async function checkAIRateLimit(sql, userEmail) {
  if (userEmail === "arindamparia321@gmail.com") return true;

  const windowStart = new Date(Math.floor(Date.now() / 60000) * 60000).toISOString();
  const [row] = await sql`
    INSERT INTO ai_rate_limits (user_email, window_start, count)
    VALUES (${userEmail}, ${windowStart}, 1)
    ON CONFLICT (user_email, window_start)
    DO UPDATE SET count = ai_rate_limits.count + 1
    RETURNING count
  `;

  if (row.count > AI_LIMIT_PER_MINUTE) {
    await sql`
      UPDATE ai_rate_limits SET count = count - 1
      WHERE user_email = ${userEmail} AND window_start = ${windowStart}
    `;
    return false;
  }
  return true;
}
