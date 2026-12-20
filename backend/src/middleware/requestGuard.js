const { randomBytes, createHash } = require('node:crypto');
const { validatePublicUrl } = require('../utils/urlValidator');

// Tickets are local to the worker that prepares and serves the files.
const tickets = new Map();
// Refresh stale provider metadata independently of download authorization.
const snapshotLifetime = 5 * 60 * 1000;
// Only server-produced metadata is retained. Keep the cache bounded separately
// from the ticket count and fall back to normal URL extraction on a cache miss.
const snapshots = new Map();
let retainedBytes = 0;
function takeSnapshot(key) {
  const value = snapshots.get(key);
  if (value) {
    retainedBytes -= value.bytes.length;
    snapshots.delete(key);
  }
  return value && value.refreshAt > Date.now() ? value.bytes : undefined;
}
function prune() {
  const now = Date.now();
  for (const [key, snapshot] of snapshots) {
    if (snapshot.refreshAt > now) break;
    takeSnapshot(key);
  }
}
setInterval(prune, 60000).unref();

function fingerprint(req) {
  const { url, format, quality, audioQuality } = req.body;
  return createHash('sha256').update(JSON.stringify([
    req.get('Origin'), url, format, quality, audioQuality,
  ])).digest('hex');
}

function validInput(req, res, next) {
  const { url, format, quality, audioQuality } = req.body || {};
  if (!validatePublicUrl(url).ok || !['mp3', 'mp4'].includes(format) ||
      !['240','360','480','720','1080','1440','2160','4320'].includes(quality) ||
      !['128','192','256','320'].includes(audioQuality)) {
    return res.status(400).json({ success: false, message: 'Check the video link and selected format.' });
  }
  next();
}

async function verifyVisitor(req, res, next) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret && process.env.TURNSTILE_REQUIRED !== 'true') return next();
  const token = req.body.turnstileToken;
  const deny = () => res.status(403).json({ success: false, message: 'Complete verification and retry.' });
  const unavailable = () => res.status(503).json({ success: false, message: 'Verification unavailable.' });
  if (!secret) return unavailable();
  if (typeof token !== 'string' || !token || token.length > 2048) return deny();
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret, response: token, remoteip: req.ip }),
      signal: AbortSignal.timeout(8000),
      redirect: 'error',
    });
    if (!response.ok) return unavailable();
    const result = await response.json();
    if (result.success !== true || result.action !== 'analyze' ||
        result.hostname !== new URL(req.get('Origin')).hostname) return deny();
  } catch {
    return unavailable();
  }
  next();
}

function issueTicket(req, info, qualityTag) {
  prune();
  if (tickets.size >= 5000) {
    const oldest = tickets.keys().next().value;
    tickets.delete(oldest);
    takeSnapshot(oldest);
  }
  const key = randomBytes(32).toString('base64url');
  tickets.set(key, {
    fingerprint: fingerprint(req),
    title: String(info.title || 'video').slice(0, 180), qualityTag,
  });
  if (info._type === 'video' || (!info._type && info.formats?.length)) {
    const snapshot = Buffer.from(JSON.stringify(info));
    if (snapshot.length <= 2 * 1024 * 1024) {
      while (retainedBytes + snapshot.length > 12 * 1024 * 1024) {
        takeSnapshot(snapshots.keys().next().value);
      }
      snapshots.set(key, { bytes: snapshot, refreshAt: Date.now() + snapshotLifetime });
      retainedBytes += snapshot.length;
    }
  }
  return key;
}

function requireTicket(req, res, next) {
  const key = req.body.downloadTicket;
  const ticket = tickets.get(key);
  if (!ticket || ticket.fingerprint !== fingerprint(req)) {
    return res.status(403).json({
      success: false,
      code: 'DOWNLOAD_TICKET_INVALID',
      message: 'Analyze this video again before downloading.',
    });
  }
  tickets.delete(key);
  res.locals.media = {
    title: ticket.title, qualityTag: ticket.qualityTag, snapshot: takeSnapshot(key),
  };
  next();
}

module.exports = { validInput, verifyVisitor, issueTicket, requireTicket };
