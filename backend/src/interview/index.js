'use strict';

// Wired interview service: Postgres + knowledge graph + RAG references + LLM agents.
const config = require('../config/env');
const logger = require('../lib/logger');
const gateway = require('../llm');
const graph = require('../graph');
const rag = require('../rag');
const repo = require('../models/interview');
const jdModel = require('../models/jobDescription');
const { recordSkillScores } = require('../services/graphUpdate.service');
const { createAgents, scripts } = require('./agents');
const { createInterviewService } = require('./service');

const agents = createAgents({ gateway, model: config.groq.generationModel });

const FOCUS = { easy: 'core concepts', medium: 'how it works and common usage', hard: 'internals, trade-offs and pitfalls' };

/** Reference passages that keep technical questions and their evaluation factually grounded. Never fatal. */
async function retrieveReferences(topic) {
  try {
    const { chunks } = await rag.retriever.retrieve({
      query: `${topic.display}: ${FOCUS[topic.difficulty] || FOCUS.medium}`,
      skills: [topic.name],
      k: 3,
    });
    return chunks.map((c) => ({ title: `${c.source_title}: ${c.document_title}`, url: c.url, text: c.text.slice(0, 700) }));
  } catch (err) {
    logger.debug({ err: err.message, skill: topic.name }, 'no reference passages for interview question');
    return [];
  }
}

module.exports = createInterviewService({
  repo,
  graph,
  agents,
  scripts,
  retrieveReferences,
  recordSkillScores,
  loadJd: async (jdId, userId) => {
    const jd = await jdModel.findById(jdId);
    return jd && jd.user_id === userId ? jd : null;
  },
  log: logger,
});
