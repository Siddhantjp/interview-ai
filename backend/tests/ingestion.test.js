import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { isBlockedAddress, parseUrl, safeFetch } = require('../src/lib/safeFetch.js');
const { detectType, extractText } = require('../src/services/documentText.service.js');
const { htmlToText } = require('../src/services/jdSource.service.js');
const { createJobRunner, isPermanent } = require('../src/services/jobs.service.js');
const { AppError, badRequest } = require('../src/lib/errors.js');

describe('SSRF protection', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '::1', 'fe80::1', 'fc00::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1',
  ])('blocks %s', (ip) => expect(isBlockedAddress(ip)).toBe(true));

  it.each(['8.8.8.8', '93.184.216.34', '2606:4700:4700::1111'])('allows public %s', (ip) =>
    expect(isBlockedAddress(ip)).toBe(false)
  );

  it('rejects dangerous URLs up front', () => {
    expect(() => parseUrl('file:///etc/passwd')).toThrow(/http/);
    expect(() => parseUrl('ftp://example.com/x')).toThrow(/http/);
    expect(() => parseUrl('http://127.0.0.1/admin')).toThrow(/not allowed/);
    expect(() => parseUrl('http://[::1]/')).toThrow(/not allowed/);
    expect(() => parseUrl('http://169.254.169.254/latest/meta-data')).toThrow(/not allowed/);
    expect(() => parseUrl('http://example.com:8080/')).toThrow(/ports/);
    expect(() => parseUrl('http://user:pass@example.com/')).toThrow(/credentials/);
    expect(() => parseUrl('not a url')).toThrow(/valid URL/);
    expect(parseUrl('https://example.com/jobs/1').hostname).toBe('example.com');
  });

  it('refuses hostnames that resolve to loopback (checked at connect time)', async () => {
    // "localhost" resolves to 127.0.0.1 / ::1 → the guarded lookup must refuse the connection
    await expect(safeFetch('http://localhost/')).rejects.toMatchObject({ status: 400 });
  });
});

describe('document type detection', () => {
  it('trusts content, not the filename', () => {
    expect(detectType(Buffer.from('%PDF-1.7 ...'), 'resume.docx')).toBe('pdf');
    expect(detectType(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0]), 'cv.docx')).toBe('docx');
    expect(detectType(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0]), 'archive.zip')).toBe('zip');
    expect(detectType(Buffer.from('plain text here'), 'x.txt')).toBe('txt');
    expect(detectType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]), 'x.png')).toBe('unknown');
  });

  it('rejects disallowed types', async () => {
    await expect(extractText(Buffer.from([0, 1, 2, 3, 0]), { allow: ['pdf'] })).rejects.toMatchObject({ status: 400 });
    await expect(extractText(Buffer.from('hello'), { allow: ['pdf', 'docx'] })).rejects.toMatchObject({ status: 400 });
  });

  it('extracts plain text and tidies whitespace', async () => {
    const r = await extractText(Buffer.from('Line one\r\n\r\n\r\n\r\nLine two   \n'), { filename: 'jd.txt' });
    expect(r).toMatchObject({ method: 'txt', text: 'Line one\n\nLine two' });
  });

  it('reports corrupted PDFs as a client error', async () => {
    await expect(extractText(Buffer.from('%PDF-1.4 this is not really a pdf'), { filename: 'x.pdf' })).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe('html → text', () => {
  it('drops scripts, nav and links but keeps the content', () => {
    const html = `<html><body><nav>Home Jobs</nav><script>track()</script>
      <h1>Senior Engineer</h1><p>We need <a href="http://x">Python</a> and Docker.</p><footer>© Corp</footer></body></html>`;
    const text = htmlToText(html);
    expect(text).toContain('SENIOR ENGINEER');
    expect(text).toContain('Python and Docker');
    expect(text).not.toMatch(/track\(\)|Home Jobs|© Corp|http:\/\/x/);
  });
});

describe('tracked job runner', () => {
  function setup(rowOverrides = {}) {
    const row = { id: 'j1', user_id: '11111111-1111-4111-8111-111111111111', kind: 'resume.process', status: 'queued', ...rowOverrides };
    const jobs = {
      findById: vi.fn(async () => row),
      markRunning: vi.fn(),
      setProgress: vi.fn(),
      markSucceeded: vi.fn(),
      markFailed: vi.fn(),
      markRetrying: vi.fn(),
    };
    return { jobs, runner: createJobRunner({ jobs, log: { error() {} } }) };
  }

  it('records success with the handler result', async () => {
    const { jobs, runner } = setup();
    await runner.run('j1', null, async ({ progress }) => {
      await progress('analyzing', 50);
      return { ok: 1 };
    });
    expect(jobs.markRunning).toHaveBeenCalled();
    expect(jobs.setProgress).toHaveBeenCalledWith('j1', 'analyzing', 50);
    expect(jobs.markSucceeded).toHaveBeenCalledWith('j1', { ok: 1 });
  });

  it('fails permanently on client errors without asking the queue to retry', async () => {
    const { jobs, runner } = setup();
    await expect(runner.run('j1', { attemptsMade: 0, opts: { attempts: 3 } }, async () => { throw badRequest('bad file'); })).resolves.toBeUndefined();
    expect(jobs.markFailed).toHaveBeenCalledWith('j1', { code: 'BAD_REQUEST', message: 'bad file' });
    expect(jobs.markRetrying).not.toHaveBeenCalled();
  });

  it('rethrows transient errors while attempts remain, then fails with a generic message', async () => {
    const { jobs, runner } = setup();
    const boom = async () => { throw new Error('neo4j connection refused at 10.0.0.5'); };

    await expect(runner.run('j1', { attemptsMade: 0, opts: { attempts: 3 } }, boom)).rejects.toThrow(/neo4j/);
    expect(jobs.markRetrying).toHaveBeenCalledTimes(1);
    expect(jobs.markFailed).not.toHaveBeenCalled();

    await expect(runner.run('j1', { attemptsMade: 2, opts: { attempts: 3 } }, boom)).resolves.toBeUndefined();
    const [, err] = jobs.markFailed.mock.calls[0];
    expect(err.code).toBe('PROCESSING_FAILED');
    expect(err.message).not.toMatch(/10\.0\.0\.5|neo4j/); // internals never reach the user
  });

  it('ignores duplicate delivery of a finished job', async () => {
    const { jobs, runner } = setup({ status: 'succeeded' });
    const handler = vi.fn();
    await runner.run('j1', null, handler);
    expect(handler).not.toHaveBeenCalled();
    expect(jobs.markRunning).not.toHaveBeenCalled();
  });

  it('classifies errors', () => {
    expect(isPermanent(badRequest('x'))).toBe(true);
    expect(isPermanent(new AppError(502, 'LLM_ERROR', 'x'))).toBe(false);
    expect(isPermanent(new AppError(429, 'RATE_LIMITED', 'x'))).toBe(false);
    expect(isPermanent(new Error('x'))).toBe(false);
  });
});
