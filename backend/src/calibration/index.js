'use strict';

// Wired singleton: Postgres data access, run-as-system for cross-user reads.
const logger = require('../lib/logger');
const repo = require('../models/calibration');
const { runAsSystem } = require('../db/rls');
const { createCalibrationService } = require('./service');

module.exports = createCalibrationService({ repo, runAsSystem, log: logger });
