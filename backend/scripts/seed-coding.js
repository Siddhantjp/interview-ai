'use strict';

/** Add or refresh the hand-written coding problems (also runs when the server starts). `npm run coding:seed` */
const coding = require('../src/coding');
const seed = require('../src/coding/problems.seed');
const { pool } = require('../src/db/postgres');

coding
  .seedAuthored(seed)
  .then((s) => {
    console.log(s);
    if (s.drafts) console.log(`${s.drafts} Python problem(s) are waiting for the Python runner: npm run runtime:python, then run this again.`);
  })
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end().catch(() => {}));
