'use strict';

// Wired report service: Postgres + knowledge graph + RAG study resources + LLM commentary.
const config = require('../config/env');
const logger = require('../lib/logger');
const gateway = require('../llm');
const graph = require('../graph');
const rag = require('../rag');
const repo = require('../models/report');
const profiles = require('../models/profile');
const jdModel = require('../models/jobDescription');
const { createNarrator } = require('./narrative');
const { createReportService } = require('./service');

/** A short reading list for a skill from the corpus (titles and links only). Never fatal. */
async function retrieveResources(skillName) {
  const { chunks } = await rag.retriever.retrieve({ query: `learn ${skillName}`, skills: [skillName], k: 6 });
  const seen = new Set();
  const out = [];
  for (const c of chunks) {
    const key = c.url || c.document_title;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ title: `${c.source_title}: ${c.document_title}`, url: c.url || null });
  }
  return out.slice(0, 3);
}

module.exports = createReportService({
  repo,
  graph,
  profiles,
  loadJd: async (jdId, userId) => {
    const jd = await jdModel.findById(jdId);
    return jd && jd.user_id === userId ? jd : null;
  },
  narrate: createNarrator({ gateway, model: config.groq.generationModel }),
  retrieveResources,
  log: logger,
});
