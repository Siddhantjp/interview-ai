'use strict';

/**
 * Question-bank review from the command line.
 *
 *   npm run questions:review                 questions needing attention, with the evidence
 *   npm run questions:review -- retired      or: active | flagged | retired
 *   npm run questions:recalibrate            re-judge every question that has new evidence
 *   npm run questions:drift                  original difficulty label against observed difficulty
 */
const calibration = require('../src/calibration');
const { pool } = require('../src/db/postgres');

(async () => {
  const [cmd = 'review', arg] = process.argv.slice(2);
  try {
    if (cmd === 'review') {
      const rows = await calibration.list(arg || 'flagged', 100);
      if (!rows.length) console.log(`No ${arg || 'flagged'} questions.`);
      for (const q of rows) {
        const pass = q.pass_rate == null ? 'n/a' : `${Math.round(q.pass_rate * 100)}%`;
        console.log(`\n${q.id}  [${q.skill_name} | ${q.difficulty}${q.calibrated_difficulty ? ` -> ${q.calibrated_difficulty}` : ''} | ${q.type}]  ${q.moderator_locked ? '(locked by a moderator)' : ''}`);
        console.log(`  ${q.question_text.slice(0, 200)}`);
        console.log(`  status: ${q.status} (${q.status_source || '-'}) ${q.status_reason || ''}`);
        console.log(`  attempts ${q.attempts}, pass rate ${pass}, discrimination ${q.discrimination ?? 'n/a'}, reports ${q.report_count}`);
      }
    } else if (cmd === 'recalibrate') {
      console.log(await calibration.recalibrateStale());
    } else if (cmd === 'drift') {
      console.table(await calibration.drift());
    } else {
      console.error('Usage: questions.js review [status] | recalibrate | drift');
      process.exitCode = 1;
    }
  } finally {
    await pool.end().catch(() => {});
  }
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
