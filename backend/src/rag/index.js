'use strict';

// Wired RAG stack: Gemini embeddings + Postgres corpus + LLM reranker/writer.
const config = require('../config/env');
const logger = require('../lib/logger');
const gateway = require('../llm');
const store = require('./store');
const embeddingCache = require('../models/embeddingCache');
const { createEmbedder } = require('./embeddings');
const { createRetriever } = require('./retrieval');
const { createLlmReranker } = require('./rerank');
const { createQuestionWriter } = require('./questionWriter');
const { createTagger } = require('./tagger');
const { createIngestor } = require('./ingest');
const questionsModel = require('../models/question');

const embedder = createEmbedder({
  apiKey: config.gemini.apiKey,
  model: config.gemini.model,
  dimensions: config.gemini.dimensions,
  cacheStore: embeddingCache,
  log: logger,
});

const reranker = config.rag.rerank === 'llm' ? createLlmReranker({ gateway, model: config.groq.generationModel }) : null;
const retriever = createRetriever({ store, embedder, reranker, log: logger });
const writer = createQuestionWriter({ gateway, model: config.groq.generationModel, log: logger });
const tagger = createTagger();

const ingestor = createIngestor({
  store,
  embedder,
  tagger,
  onChunksRemoved: async (ids) => {
    const n = await questionsModel.retireByChunks(ids);
    if (n) logger.info({ retired: n }, 'retired questions grounded in changed passages');
  },
  log: logger,
});

module.exports = { embedder, retriever, writer, tagger, ingestor, store };
