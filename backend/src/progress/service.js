'use strict';

/**
 * The progress dashboard, from the user's own records (no graph call: it reports activity and results, it does
 * not ask a question or write a report).
 */

const DAY = 86_400_000;
const round1 = (n) => (n == null ? null : Math.round(Number(n) * 10) / 10);

/** Shift a YYYY-MM-DD calendar day by n days (calendar arithmetic, no time zone involved). */
const shiftDay = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

/**
 * Consecutive days of activity ending today (or yesterday, so the streak survives until the day is over).
 * `days` and `today` are calendar days (YYYY-MM-DD) in the user's own time zone; a Date is read as UTC.
 */
function streak(days, today) {
  const set = new Set(days);
  const t = today instanceof Date ? today.toISOString().slice(0, 10) : String(today);
  let cursor = set.has(t) ? t : shiftDay(t, -1);
  let n = 0;
  while (set.has(cursor)) {
    n += 1;
    cursor = shiftDay(cursor, -1);
  }
  return n;
}

/** An IANA time-zone name the database knows, or UTC. Never interpolated: always passed as a parameter. */
async function resolveZone(db, tz) {
  if (typeof tz !== 'string' || !/^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/.test(tz)) return 'UTC';
  const { rows } = await db.query('SELECT 1 FROM pg_timezone_names WHERE name = $1', [tz]);
  return rows.length ? tz : 'UTC';
}

function createProgressService({ db, budget }) {
  /** `tz` is the browser's time zone, so "today", the streak and the activity grid follow the user's own calendar. */
  async function dashboard(userId, { tz } = {}) {
    const zone = await resolveZone(db, tz);
    const q = async (sql, params = [userId]) => (await db.query(sql, params)).rows;
    const [tests, weekly, interviews, designs, coding, reports, reviews, activity, prefs] = await Promise.all([
      q("SELECT count(*)::int AS n, avg(overall_score) AS avg FROM tests WHERE user_id = $1 AND status = 'completed'"),
      q(
        `SELECT to_char(date_trunc('week', completed_at AT TIME ZONE $2), 'YYYY-MM-DD') AS week, count(*)::int AS tests, avg(overall_score) AS avg
           FROM tests WHERE user_id = $1 AND status = 'completed' AND completed_at > NOW() - INTERVAL '8 weeks' GROUP BY 1 ORDER BY 1`,
        [userId, zone],
      ),
      q("SELECT count(*)::int AS n, avg(overall_score) AS avg, max(completed_at) AS last FROM interviews WHERE user_id = $1 AND status = 'completed'"),
      q("SELECT count(*)::int AS n, avg(overall) AS avg FROM design_rounds WHERE user_id = $1 AND status = 'evaluated'"),
      q('SELECT count(*)::int AS submissions FROM coding_attempts WHERE user_id = $1'),
      q(`SELECT r.id, r.readiness, r.verdict, r.created_at, j.role_title FROM reports r LEFT JOIN job_descriptions j ON j.id = r.jd_id
          WHERE r.user_id = $1 ORDER BY r.created_at DESC LIMIT 12`),
      q(`SELECT count(*) FILTER (WHERE r.due_at <= NOW())::int AS due, count(*)::int AS scheduled
           FROM review_items r JOIN questions qu ON qu.id = r.question_id AND qu.status = 'active' WHERE r.user_id = $1`),
      q(
        `SELECT DISTINCT to_char(d AT TIME ZONE $2, 'YYYY-MM-DD') AS day FROM (
           SELECT completed_at AS d FROM tests WHERE user_id = $1 AND status = 'completed'
           UNION ALL SELECT completed_at FROM interviews WHERE user_id = $1 AND status = 'completed'
           UNION ALL SELECT created_at FROM coding_attempts WHERE user_id = $1
           UNION ALL SELECT evaluated_at FROM design_rounds WHERE user_id = $1 AND status = 'evaluated') x
          WHERE d > NOW() - INTERVAL '60 days'`,
        [userId, zone],
      ),
      q('SELECT reminders_enabled FROM users WHERE id = $1'),
    ]);
    const solved = (await q("SELECT count(DISTINCT problem_id)::int AS n FROM coding_attempts WHERE user_id = $1 AND status = 'passed'"))[0].n;
    const days = activity.map((a) => a.day).sort();
    const today = (await db.query("SELECT to_char(NOW() AT TIME ZONE $1, 'YYYY-MM-DD') AS d", [zone])).rows[0].d;
    const series = reports.slice().reverse().map((r) => ({ id: r.id, date: r.created_at, readiness: r.readiness, role: r.role_title }));
    const first = series[0]?.readiness;
    const last = series[series.length - 1]?.readiness;
    return {
      totals: {
        tests: { completed: tests[0].n, average: round1(tests[0].avg) },
        interviews: { completed: interviews[0].n, average: round1(interviews[0].avg), last: interviews[0].last },
        design_rounds: { completed: designs[0].n, average: round1(designs[0].avg) },
        coding: { solved, submissions: coding[0].submissions },
      },
      weekly_tests: weekly.map((w) => ({ week: w.week, tests: w.tests, average: round1(w.avg) })),
      readiness: { series, change: series.length >= 2 ? last - first : null, latest: last ?? null },
      reviews: { due: reviews[0].due, scheduled: reviews[0].scheduled },
      activity: { streak_days: streak(days, today), active_days_last_14: days.filter((d) => d > shiftDay(today, -14) && d <= today).length, days, today, time_zone: zone },
      usage: budget ? await budget.usage(userId) : null,
      preferences: { reminders: prefs[0]?.reminders_enabled ?? true },
    };
  }

  async function setPreferences(userId, { reminders }) {
    await db.query('UPDATE users SET reminders_enabled = $2 WHERE id = $1', [userId, !!reminders]);
    return { reminders: !!reminders };
  }

  return { dashboard, setPreferences };
}

module.exports = { createProgressService, streak };
