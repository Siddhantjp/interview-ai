// A fake Gemini embeddings endpoint for tests. Embeds text with a deterministic
// bag-of-words hash, so texts sharing words are genuinely closer -- enough to
// exercise retrieval ranking end to end through the REAL embedder client.
const fnv = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
};

const STOP = new Set(['the', 'and', 'for', 'that', 'with', 'this', 'are', 'you', 'can', 'from', 'your', 'but', 'not', 'has', 'was', 'all', 'its']);

export function hashEmbed(text, dim) {
  const v = new Array(dim).fill(0);
  const words = (String(text).toLowerCase().match(/[a-z0-9]{3,}/g) || []).filter((w) => !STOP.has(w));
  for (const w of words) v[fnv(w) % dim] += 1;
  if (v.every((x) => x === 0)) v[0] = 1;
  return v;
}

/** Install a fake global fetch for the Gemini host; everything else is rejected. Returns call log + restore(). */
export function installFakeGemini() {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes('generativelanguage.googleapis.com')) throw new Error(`unexpected network call in test: ${url}`);
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), headers: init.headers, requests: body.requests });
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({
        embeddings: body.requests.map((r) => ({ values: hashEmbed(r.content.parts[0].text, r.outputDimensionality) })),
      }),
      text: async () => '',
    };
  };
  return { calls, restore: () => (globalThis.fetch = original) };
}
