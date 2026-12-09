'use strict';

/**
 * Listwise LLM reranker: one cheap call orders the candidate passages by how
 * useful they are for writing a factual interview question about the topic.
 * Cached per (query, passages). On any problem the caller keeps the fused order.
 */

const crypto = require('crypto');
const { z } = require('zod');

const SYSTEM = `You rank reference passages for a question writer.
Given a topic and numbered passages, order the passages from MOST to LEAST useful for writing a precise, factual interview question about the topic.
Prefer passages that state concrete, checkable facts or behaviours; avoid boilerplate, navigation text and tangents.
Return ONLY JSON: {"ranking":[<passage numbers, best first>]}`;

function createLlmReranker({ gateway, model, cacheSize = 200 }) {
  const cache = new Map();

  async function rerank(query, chunks) {
    const key = crypto
      .createHash('sha1')
      .update(query + '|' + chunks.map((c) => c.id).join(','))
      .digest('hex');
    if (cache.has(key)) return cache.get(key);

    const schema = z
      .object({ ranking: z.array(z.number().int()).min(1) })
      .refine((v) => v.ranking.every((i) => i >= 0 && i < chunks.length) && new Set(v.ranking).size === v.ranking.length, {
        message: `ranking must contain unique passage numbers between 0 and ${chunks.length - 1}`,
      });

    const prompt = [
      `Topic: ${query}`,
      '',
      ...chunks.map((c, i) => `[${i}] ${c.heading_path ? `(${c.heading_path}) ` : ''}${c.text.replace(/\s+/g, ' ').slice(0, 450)}`),
    ].join('\n');

    const { data } = await gateway.generateJson({
      purpose: 'rag.rerank',
      promptVersion: 'rerank-v1',
      schema,
      system: SYSTEM,
      prompt,
      model,
      maxTokens: 200,
      temperature: 0,
      maxAttempts: 1,
    });

    const seen = new Set(data.ranking);
    const ordered = [...data.ranking.map((i) => chunks[i]), ...chunks.filter((_, i) => !seen.has(i))];
    cache.set(key, ordered);
    if (cache.size > cacheSize) cache.delete(cache.keys().next().value);
    return ordered;
  }

  return { rerank };
}

module.exports = { createLlmReranker };
