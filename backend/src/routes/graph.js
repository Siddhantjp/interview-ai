'use strict';

const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/graphController');

/**
 * GET /api/graph/me             — the signed-in user's knowledge graph
 * GET /api/graph/consultations  — audit trail: every question/report that consulted the graph
 */
router.get('/me', ctrl.getUserGraph);
router.get('/consultations', ctrl.listConsultations);

module.exports = router;
