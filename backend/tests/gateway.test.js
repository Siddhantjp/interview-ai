import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';
import { z } from 'zod';

const require = createRequire(import.meta.url);
const { createGateway, parseJsonLoose } = require('../src/llm/gateway.js');

const schema = z.object({ skills: z.array(z.string()).min(1) });
const reply = (text) => ({ text, usage: { in: 10, out: 5 }, model: 'test-model' });

function setup(responses) {
  const completeDetailed = vi.fn();
  for (const r of responses) {
    if (r instanceof Error) completeDetailed.mockRejectedValueOnce(r);
    else completeDetailed.mockResolvedValueOnce(reply(r));
  }
  const ledger = { record: vi.fn().mockResolvedValue() };
  const gateway = createGateway({
    getClient: () => ({ completeDetailed, provider: 'test' }),
    ledger,
    breaker: { maxFailures: 2, cooldownMs: 1000 },
  });
  return { gateway, completeDetailed, ledger };
}

const call = (gateway, extra = {}) =>
  gateway.generateJson({ purpose: 'test', schema, prompt: 'p', ...extra });

describe('parseJsonLoose', () => {
  it('handles fenced JSON and surrounding prose', () => {
    expect(parseJsonLoose('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseJsonLoose('Sure! Here you go: {"a":1} hope it helps')).toEqual({ a: 1 });
  });
  it('throws on non-JSON', () => {
    expect(() => parseJsonLoose('no json here')).toThrow(/not valid JSON/);
  });
});

describe('generateJson', () => {
  it('returns validated data and records an ok ledger entry', async () => {
    const { gateway, ledger } = setup(['{"skills":["sql"]}']);
    const res = await call(gateway, { userId: 'u1', promptVersion: 'v1' });
    expect(res.data).toEqual({ skills: ['sql'] });
    expect(res.attempts).toBe(1);
    expect(ledger.record).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'ok', purpose: 'test', userId: 'u1', model: 'test-model', promptVersion: 'v1' })
    );
  });

  it('retries with the validation error fed back, then succeeds', async () => {
    const { gateway, completeDetailed } = setup(['{"skills":[]}', '{"skills":["go"]}']);
    const res = await call(gateway);
    expect(res.attempts).toBe(2);
    expect(completeDetailed.mock.calls[1][0]).toMatch(/previous reply was rejected/);
    expect(res.usage).toEqual({ in: 20, out: 10 }); // tokens accumulate across attempts
  });

  it('fails with 422 and logs invalid_output when every attempt is invalid', async () => {
    const { gateway, ledger } = setup(['nope', 'still nope']);
    await expect(call(gateway)).rejects.toMatchObject({ status: 422, code: 'LLM_INVALID_OUTPUT' });
    expect(ledger.record).toHaveBeenCalledWith(expect.objectContaining({ status: 'invalid_output', attempts: 2 }));
  });

  it('maps provider errors to 502 without leaking details', async () => {
    const { gateway } = setup([new Error('401 secret key rejected')]);
    const err = await call(gateway).catch((e) => e);
    expect(err).toMatchObject({ status: 502, code: 'LLM_ERROR' });
    expect(err.message).not.toMatch(/secret/);
  });

  it('opens the circuit after repeated provider failures', async () => {
    const { gateway, completeDetailed } = setup([new Error('x'), new Error('x')]);
    await call(gateway).catch(() => {});
    await call(gateway).catch(() => {});
    const err = await call(gateway).catch((e) => e);
    expect(err).toMatchObject({ status: 503, code: 'LLM_UNAVAILABLE' });
    expect(completeDetailed).toHaveBeenCalledTimes(2); // third call never reached the provider
  });

  it('does not let a ledger failure break the request', async () => {
    const { gateway, ledger } = setup(['{"skills":["a"]}']);
    ledger.record.mockRejectedValue(new Error('db down'));
    await expect(call(gateway)).resolves.toBeTruthy();
  });
});

describe('provider-rejected output', () => {
  const cutOff = () => Object.assign(new Error('400 {"error":{"code":"json_validate_failed","failed_generation":"max completion tokens reached"}}'), { status: 400 });

  it('retries once when the provider reports cut-off or invalid JSON, and asks for brevity', async () => {
    const { gateway, completeDetailed } = setup([cutOff(), '{"skills":["go"]}']);
    const res = await call(gateway);
    expect(res.data.skills).toEqual(['go']);
    expect(completeDetailed).toHaveBeenCalledTimes(2);
    expect(completeDetailed.mock.calls[1][0]).toMatch(/cut off|keep it short/);
  });

  it('gives up with a 502 if it happens every time, and does not retry other provider errors', async () => {
    const twice = setup([cutOff(), cutOff()]);
    await expect(call(twice.gateway)).rejects.toMatchObject({ status: 502, code: 'LLM_ERROR' });
    expect(twice.completeDetailed).toHaveBeenCalledTimes(2);

    const other = setup([Object.assign(new Error('401 bad key'), { status: 401 })]);
    await expect(call(other.gateway)).rejects.toMatchObject({ status: 502 });
    expect(other.completeDetailed).toHaveBeenCalledTimes(1);
  });
});

describe('waiting out the provider rate limit', () => {
  const { retryAfterMs } = require('../src/llm/groqClient.js');
  it('reads how long to wait from the header or the message, with a cap', () => {
    expect(retryAfterMs({ headers: { 'retry-after': '12' } })).toBe(12_250);
    expect(retryAfterMs({ message: 'Rate limit reached. Please try again in 13.1625s. Need more tokens' })).toBe(13_413);
    expect(retryAfterMs({ message: 'try again in 2m3.5s' })).toBe(30_000);
    expect(retryAfterMs({ message: 'no hint here' })).toBe(5250);
    expect(retryAfterMs({ headers: { 'retry-after': '600' } })).toBe(30_000);
  });
});

describe('the daily allowance per user', () => {
  const { createBudget } = require('../src/llm/budget.js');
  const { createGateway } = require('../src/llm/gateway.js');

  it('counts the last 24 hours, caches briefly, and bumps the total as calls finish', async () => {
    const used = vi.fn(async () => 900);
    const b = createBudget({ limit: 1000, used, ttlMs: 60_000 });
    expect(await b.check('u')).toEqual({ exceeded: false, used: 900, limit: 1000 });
    await b.check('u');
    expect(used).toHaveBeenCalledTimes(1);
    b.record('u', 150);
    expect(await b.check('u')).toMatchObject({ exceeded: true, used: 1050 });
    expect(used.mock.calls[0][1].getTime()).toBeLessThan(Date.now() - 86_000_000);
  });

  it('is off when the limit is 0, and never limits calls made on nobody\'s behalf', async () => {
    const used = vi.fn(async () => 10 ** 9);
    expect((await createBudget({ limit: 0, used }).check('u')).exceeded).toBe(false);
    expect((await createBudget({ limit: 5, used }).check(null)).exceeded).toBe(false);
    expect(used).not.toHaveBeenCalled();
  });

  it('stops a user who is over the limit before any model call is made, with a clear 429', async () => {
    const completeDetailed = vi.fn();
    const budget = createBudget({ limit: 100, used: async () => 100 });
    const gateway = createGateway({ getClient: () => ({ completeDetailed, provider: 't' }), ledger: { record: vi.fn() }, budget });
    await expect(call(gateway, { userId: 'u1' })).rejects.toMatchObject({ status: 429, code: 'LLM_BUDGET_EXCEEDED' });
    expect(completeDetailed).not.toHaveBeenCalled();
    completeDetailed.mockResolvedValueOnce(reply('{"skills":["go"]}'));
    expect((await call(gateway, {})).data.skills).toEqual(['go']); // no user: not limited
  });

  it('adds what a successful call used to the user\'s total', async () => {
    const completeDetailed = vi.fn(async () => reply('{"skills":["go"]}')); // 10 in + 5 out
    const budget = createBudget({ limit: 20, used: async () => 0 });
    const gateway = createGateway({ getClient: () => ({ completeDetailed, provider: 't' }), ledger: { record: vi.fn() }, budget });
    await call(gateway, { userId: 'u2' });
    expect((await budget.check('u2')).used).toBe(15);
    await call(gateway, { userId: 'u2' });
    await expect(call(gateway, { userId: 'u2' })).rejects.toMatchObject({ code: 'LLM_BUDGET_EXCEEDED' });
  });
});
