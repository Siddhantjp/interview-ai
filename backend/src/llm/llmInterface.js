'use strict';

/**
 * LLM interface / factory.
 *
 * All application code should call `getLLMClient(provider)` to obtain a client
 * rather than importing provider-specific modules directly. This makes it easy
 * to swap providers (Groq → OpenAI, Anthropic, etc.) by changing a single env
 * var without touching any call-sites.
 *
 * Every client returned by this factory must implement:
 *   complete(prompt: string, options?: object): Promise<string>
 */

const SUPPORTED_PROVIDERS = ['groq'];

/**
 * Returns the LLM client for the given provider.
 *
 * @param {string} [provider] - Provider name. Defaults to 'groq'.
 * @returns {{ complete: (prompt: string, options?: object) => Promise<string> }}
 */
function getLLMClient(provider) {
  const resolvedProvider = (provider || process.env.LLM_PROVIDER || 'groq').toLowerCase();

  switch (resolvedProvider) {
    case 'groq':
      return require('./groqClient');

    // Future providers — uncomment and implement when needed:
    // case 'openai':
    //   return require('./openaiClient');
    // case 'anthropic':
    //   return require('./anthropicClient');

    default:
      throw new Error(
        `Unsupported LLM provider: "${resolvedProvider}". ` +
          `Supported providers: ${SUPPORTED_PROVIDERS.join(', ')}`
      );
  }
}

module.exports = { getLLMClient };
