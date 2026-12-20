const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

test('local analysis, verification, download and file access', async t => {
  process.env.NODE_ENV = 'test';
  process.env.TURNSTILE_REQUIRED = 'true';
  delete process.env.TURNSTILE_SECRET_KEY;
  process.env.DOWNLOAD_RATE_LIMIT = '6';
  process.env.ANALYSIS_RATE_LIMIT = '20';
  process.env.API_RATE_LIMIT = '60';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'freevideo-test-'));
  let file;
  t.after(() => { if (file && fs.existsSync(file)) fs.unlinkSync(file); fs.rmdirSync(dir); });
  const service = require('../src/services/ytdlp.service');
  const analyzeMedia = t.mock.method(service, 'getVideoInfo', async () => ({
    _type: 'video', title: 'Sample', duration: 10.382, formats: [],
  }));
  const prepareMedia = t.mock.method(service, 'downloadWithYtDlp', async (_url, options) => {
    file = options.output.replace('%(ext)s', 'mp4');
    assert.equal(path.dirname(file), dir);
    fs.writeFileSync(file, 'fixture');
  });
  const config = require('../src/config');
  config.DOWNLOAD_DIR = dir;
  const app = require('../src/app');
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const root = 'http://127.0.0.1:' + server.address().port;
  const localFetch = global.fetch;
  const origin = 'https://freevideo.in';
  const body = { url: 'https://www.instagram.com/reel/sample/', format: 'mp4', quality: '720', audioQuality: '320' };
  const post = (route, data, source = origin) => localFetch(root + '/api/' + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(source ? { Origin: source } : {}) },
    body: JSON.stringify(data),
  });
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    return Response.json({ success: options.body.get('response') === 'fixture',
      hostname: 'freevideo.in', action: 'analyze' });
  });
  assert.equal((await post('info', body, null)).status, 403);
  assert.equal((await post('info', body, 'https://example.org')).status, 403);
  assert.equal((await post('info', body)).status, 503);
  process.env.TURNSTILE_SECRET_KEY = require('node:crypto').randomUUID();
  assert.equal((await post('info', body)).status, 403);
  assert.equal((await post('info', { ...body, turnstileToken: 'invalid' })).status, 403);
  assert.equal((await post('info', { ...body, url: 'http://example.org' })).status, 400);
  const analyze = () => post('info', { ...body, turnstileToken: 'fixture' });
  const info = await analyze();
  assert.equal(info.status, 200);
  const { downloadTicket, duration } = await info.json();
  assert.equal(duration, '0:10');
  assert.ok(downloadTicket);
  const request = { ...body, downloadTicket };
  assert.equal((await post('download', body)).status, 403);
  assert.equal((await post('download', { ...request, quality: '480' })).status, 403);
  const download = await post('download', request);
  assert.equal(download.status, 200);
  assert.equal(analyzeMedia.mock.callCount(), 1);
  assert.equal(prepareMedia.mock.callCount(), 1);
  const options = prepareMedia.mock.calls[0].arguments[1];
  assert.equal(JSON.parse(options.snapshot.toString()).title, 'Sample');
  assert.ok(!path.basename(options.output).includes('Sample'));
  const { downloadUrl } = await download.json();
  assert.match(downloadUrl, /^\/api\/file\/[a-f0-9-]+$/);
  assert.equal((await post('download', request)).status, 403);
  const fileResponse = await localFetch(root + downloadUrl);
  assert.equal(await fileResponse.text(), 'fixture');
  assert.equal(fileResponse.headers.get('cache-control'), 'private, no-store');
  assert.equal((await localFetch(root + '/api/file/unknown')).status, 404);
  const repeat = await (await analyze()).json();
  assert.notEqual(repeat.downloadTicket, downloadTicket);
  assert.equal(analyzeMedia.mock.callCount(), 1);
  const repeatedFile = await post('download', { ...body, downloadTicket: repeat.downloadTicket });
  assert.equal(repeatedFile.status, 200);
  const freshLink = (await repeatedFile.json()).downloadUrl;
  assert.notEqual(freshLink, downloadUrl);
  assert.equal(await (await localFetch(root + freshLink)).text(), 'fixture');
  assert.equal(prepareMedia.mock.callCount(), 1);
  fs.unlinkSync(file);
  const delayed = await (await analyze()).json();
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now + 301000);
  assert.equal((await post('download', { ...body, downloadTicket: delayed.downloadTicket })).status, 200);
  assert.equal(prepareMedia.mock.calls[1].arguments[1].snapshot, undefined);
  clock.mock.mockImplementation(() => now + 3660000);
  assert.equal((await localFetch(root + downloadUrl)).status, 404);
  clock.mock.restore();
  assert.equal((await post('download', body)).status, 429);
});


test('a network change preserves an unused ticket but never allows replay', () => {
  const { issueTicket, requireTicket } = require('../src/middleware/requestGuard');
  const req = { get: () => 'https://freevideo.in', ip: '192.0.2.1',
    body: { url: 'https://www.facebook.com/reel/sample/', format: 'mp4', quality: '720', audioQuality: '320' } };
  req.body.downloadTicket = issueTicket(req, { title: 'Sample' }, '720p');
  req.ip = '198.51.100.1';
  let accepted = 0;
  const res = { locals: {}, status(code) { assert.equal(code, 403); return this; }, json() {} };
  requireTicket(req, res, () => accepted++);
  requireTicket(req, res, () => accepted++);
  assert.equal(accepted, 1);
});
