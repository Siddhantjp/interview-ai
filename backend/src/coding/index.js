'use strict';

// Wired coding-practice service: Postgres + knowledge graph + sandboxes + LLM problem writer.
const config = require('../config/env');
const logger = require('../lib/logger');
const gateway = require('../llm');
const graph = require('../graph');
const repo = require('../models/coding');
const { recordSkillScores } = require('../services/graphUpdate.service');
const { runSql } = require('./sandbox/sqlRunner');
const { runPython, available } = require('./sandbox/pythonRunner');
const { createGenerator } = require('./generator');
const { createCodingService } = require('./service');

const generator = createGenerator({ gateway, model: config.groq.generationModel, runSql, runPython, log: logger });

module.exports = createCodingService({ repo, graph, runSql, runPython, pythonAvailable: available, recordSkillScores, generator, log: logger });
