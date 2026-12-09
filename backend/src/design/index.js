'use strict';

// Wired design-round service: Postgres + knowledge graph + LLM reviewer.
const config = require('../config/env');
const logger = require('../lib/logger');
const gateway = require('../llm');
const graph = require('../graph');
const repo = require('../models/design');
const { recordSkillScores } = require('../services/graphUpdate.service');
const { createAgents } = require('./agents');
const { createDesignService } = require('./service');

const agents = createAgents({ gateway, model: config.groq.generationModel });

module.exports = createDesignService({ repo, graph, agents, recordSkillScores, log: logger });
