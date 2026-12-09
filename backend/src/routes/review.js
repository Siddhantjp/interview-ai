'use strict';

const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/testController');

/** GET /api/review/summary — how many missed questions are due for spaced-repetition review */
router.get('/summary', ctrl.reviewSummary);

module.exports = router;
