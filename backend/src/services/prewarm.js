'use strict';

// Wired singletons: the prewarm job's worker (assessment/prewarm.js) and the service that starts it.
const logger = require('../lib/logger');
const graph = require('../graph');
const questions = require('../models/question');
const bank = require('./questionBank');
const jobsSvc = require('./jobs');
const jdModel = require('../models/jobDescription');
const profileModel = require('../models/profile');
const { createPrewarmer } = require('../assessment/prewarm');
const { createPrewarmService } = require('./prewarm.service');

const prewarmer = createPrewarmer({ graph, bank, questions, log: logger });
const service = createPrewarmService({ jobs: jobsSvc.jobs, startJob: jobsSvc.start, missing: prewarmer.missing, jdModel, profileModel, log: logger });

module.exports = { ...service, prewarm: prewarmer.prewarm };
