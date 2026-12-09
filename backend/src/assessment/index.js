'use strict';

// Wired assessment engine: Postgres + knowledge graph + question bank + rubric grader.
const config = require('../config/env');
const logger = require('../lib/logger');
const gateway = require('../llm');
const graph = require('../graph');
const repo = require('../models/assessment');
const questions = require('../models/question');
const bank = require('../services/questionBank');
const { createGrader } = require('./grading');
const { createAssessmentService } = require('./service');

const grader = createGrader({ gateway, model: config.groq.generationModel, log: logger });

module.exports = createAssessmentService({ repo, questions, bank, graph, grader, log: logger });
