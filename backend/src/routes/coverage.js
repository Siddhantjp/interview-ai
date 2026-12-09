'use strict';

const express = require('express');
const { z } = require('zod');
const router = express.Router();
const ctrl = require('../controllers/coverageController');
const { validate } = require('../middleware/validate');

/** GET /api/coverage/jd/:id - how well the reference corpus covers the skills a job description asks for */
router.get('/jd/:id', validate({ params: z.object({ id: z.string().uuid() }) }), ctrl.forJd);

module.exports = router;
