'use strict';

/**
 * Spaced-repetition reminders: one e-mail a day at most, only to people with reviews due, only to verified
 * addresses, and only if they have not turned reminders off. Runs as part of the housekeeping sweep (one
 * instance at a time), as the system because it looks across users.
 */

const LIMIT_PER_RUN = 200;

function createReminders({ db, send, baseUrl, runAsSystem = (fn) => fn(), log = console }) {
  const message = (name, due) => ({
    subject: `${due} question${due === 1 ? ' is' : 's are'} ready for review`,
    text: [
      `Hi${name ? ` ${name}` : ''},`,
      '',
      `${due} question${due === 1 ? '' : 's'} you missed earlier ${due === 1 ? 'is' : 'are'} due for review today. A few minutes now helps them stick.`,
      '',
      `Start your review: ${baseUrl}/test?mode=review`,
      '',
      `You can turn these reminders off any time on your progress page: ${baseUrl}/progress`,
    ].join('\n'),
  });

  function sendDue() {
    return runAsSystem(async () => {
      const { rows } = await db.query(
        `SELECT u.id, u.email, u.name, count(*)::int AS due
           FROM users u
           JOIN review_items r ON r.user_id = u.id AND r.due_at <= NOW()
           JOIN questions q ON q.id = r.question_id AND q.status = 'active'
          WHERE u.reminders_enabled AND u.email_verified_at IS NOT NULL
            AND (u.last_reminder_at IS NULL OR u.last_reminder_at < NOW() - INTERVAL '23 hours')
          GROUP BY u.id HAVING count(*) > 0
          LIMIT ${LIMIT_PER_RUN}`
      );
      let sent = 0;
      let failed = 0;
      for (const u of rows) {
        try {
          // Claim first, so two instances (or a retry) never send the same day's reminder twice.
          const claim = await db.query("UPDATE users SET last_reminder_at = NOW() WHERE id = $1 AND (last_reminder_at IS NULL OR last_reminder_at < NOW() - INTERVAL '23 hours')", [u.id]);
          if (claim.rowCount !== 1) continue;
          await send({ to: u.email, ...message(u.name, u.due) });
          sent += 1;
        } catch (err) {
          failed += 1;
          log.warn?.({ err: err.message }, 'reminder could not be sent');
          await db.query('UPDATE users SET last_reminder_at = NULL WHERE id = $1', [u.id]).catch(() => {});
        }
      }
      return { candidates: rows.length, sent, failed };
    });
  }

  return { sendDue, message };
}

module.exports = { createReminders };
