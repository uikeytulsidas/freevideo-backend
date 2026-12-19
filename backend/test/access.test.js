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
  const file = path.join(dir, 'sample.mp4');
  fs.writeFileSync(file, 'fixture');
  t.after(() => { fs.unlinkSync(file); fs.rmdirSync(dir); });
  const service = require('../src/services/ytdlp.service');
  t.mock.method(service, 'getVideoInfo', async () => ({ title: 'Sample', duration: 5, formats: [] }));
  t.mock.method(service, 'downloadWithYtDlp', async () => {});
  t.mock.method(require('../src/utils/file'), 'findDownloadedFile', async () => file);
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
  const { downloadTicket } = await info.json();
  assert.ok(downloadTicket);
  const request = { ...body, downloadTicket };
  assert.equal((await post('download', body)).status, 403);
  assert.equal((await post('download', { ...request, quality: '480' })).status, 403);
  const download = await post('download', request);
  assert.equal(download.status, 200);
  const { downloadUrl } = await download.json();
  assert.match(downloadUrl, /^\/api\/file\/[a-f0-9-]+$/);
  assert.equal((await post('download', request)).status, 403);
  const fileResponse = await localFetch(root + downloadUrl);
  assert.equal(await fileResponse.text(), 'fixture');
  assert.equal(fileResponse.headers.get('cache-control'), 'private, no-store');
  assert.equal((await localFetch(root + '/api/file/unknown')).status, 404);
  const expired = await (await analyze()).json();
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now + 301000);
  assert.equal((await post('download', { ...body, downloadTicket: expired.downloadTicket })).status, 403);
  clock.mock.mockImplementation(() => now + 3660000);
  assert.equal((await localFetch(root + downloadUrl)).status, 404);
  clock.mock.restore();
  assert.equal((await post('download', body)).status, 403);
  assert.equal((await post('download', body)).status, 429);
});
