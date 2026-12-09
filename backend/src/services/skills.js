'use strict';

// Wired singleton skill resolver (Postgres-backed).
const logger = require('../lib/logger');
const skillModel = require('../models/skill');
const { createSkillResolver } = require('./skills.service');

module.exports = createSkillResolver({ store: skillModel, log: logger });
