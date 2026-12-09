'use strict';

/**
 * Groq LLM client wrapper.
 *
 * Wraps the official `groq-sdk` package. Application code should go through
 * `llmInterface.js` (raw completions) or `gateway.js` (validated JSON +
 * retries + ledger) rather than importing this directly.
 */

const Groq = require('groq-sdk');
const config = require('../config/env');

const REASONING_MODEL = /gpt-oss/i;
const REASONING_HEADROOM = 1500;

const RATE_LIMIT_RETRIES = 3;
const MAX_WAIT_MS = 30_000;

/** How long Groq asks us to wait: the Retry-After header, or "try again in 13.1s" in the message. */
function retryAfterMs(err) {
  const header = Number(err?.headers?.['retry-after']);
  if (Number.isFinite(header) && header > 0) return Math.min(MAX_WAIT_MS, header * 1000 + 250);
  const m = /try again in (?:(\d+)m)?\s*(\d+(?:\.\d+)?)s/i.exec(String(err?.message || ''));
  const secs = m ? Number(m[1] || 0) * 60 + Number(m[2]) : 5;
  return Math.min(MAX_WAIT_MS, Math.ceil(secs * 1000) + 250);
}

let _client = null;

function getClient() {
  if (!_client) {
    if (!config.groq.apiKey) {
      throw new Error('GROQ_API_KEY is not set. Cannot initialize Groq client.');
    }
    _client = new Groq({
      apiKey: config.groq.apiKey,
      timeout: config.groq.timeoutMs,
      maxRetries: 2, // SDK-level retry with backoff on 408/429/5xx
    });
  }
  return _client;
}

/**
 * Send a chat completion request to Groq and return text plus usage.
 *
 * @param {string} prompt
 * @param {object} [options]
 * @param {string} [options.model]
 * @param {number} [options.maxTokens=1024]
 * @param {number} [options.temperature=0.7]
 * @param {string} [options.systemPrompt]
 * @param {boolean} [options.json=false] - request JSON-object output mode
 * @returns {Promise<{ text: string, usage: { in: number, out: number }, model: string }>}
 */
async function completeDetailed(prompt, options = {}) {
  const client = getClient();
  const { model: modelOverride, maxTokens = 1024, temperature = 0.7, systemPrompt, json = false } = options;

  const model = modelOverride || config.groq.model;
  const messages = [];
  if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
  messages.push({ role: 'user', content: prompt });

  // Reasoning models (gpt-oss) spend hidden "thinking" tokens out of the same limit; with a tight limit
  // they run out before writing the answer. Keep thinking short and leave room for it.
  const reasoning = REASONING_MODEL.test(model);

  const request = {
    model,
    messages,
    max_tokens: reasoning ? maxTokens + REASONING_HEADROOM : maxTokens,
    temperature,
    ...(reasoning && { reasoning_effort: 'low' }),
    ...(json && { response_format: { type: 'json_object' } }),
  };

  // Groq limits tokens per minute. When it says "try again in 13s", wait that long (a few times) rather than fail the user.
  let response;
  for (let attempt = 0; ; attempt++) {
    try {
      response = await client.chat.completions.create(request);
      break;
    } catch (err) {
      const wait = err?.status === 429 && attempt < RATE_LIMIT_RETRIES ? retryAfterMs(err) : null;
      if (wait == null) throw err;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }

  return {
    text: response.choices[0]?.message?.content ?? '',
    usage: {
      in: response.usage?.prompt_tokens ?? 0,
      out: response.usage?.completion_tokens ?? 0,
    },
    model,
  };
}

/** Backwards-compatible: returns just the generated text. */
async function complete(prompt, options = {}) {
  return (await completeDetailed(prompt, options)).text;
}

module.exports = { complete, completeDetailed, retryAfterMs, provider: 'groq' };
