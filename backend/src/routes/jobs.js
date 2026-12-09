'use strict';

const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/jobsController');

/**
 * GET /api/jobs/:id         — Current status / progress / result of a background job
 * GET /api/jobs/:id/events  — Server-Sent Events stream of the same
 */
router.get('/:id', ctrl.getJob);
router.get('/:id/events', ctrl.streamJob);

module.exports = router;
