'use strict';

const express = require('express');
const router = express.Router();
const gateway = require('../llm');

/** GET /api/usage - how much of your daily AI allowance you have used */
router.get('/', (req, res, next) => {
  gateway.budget.usage(req.user.id).then((data) => res.json({ data })).catch(next);
});

module.exports = router;
