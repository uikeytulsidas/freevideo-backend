const { MAX_URL_LENGTH } = require('../config');
const { SUPPORTED_HOSTS } = require('../constants/platforms');

function isPrivateOrLocalHost(hostname) {
  const host = hostname.toLowerCase();

  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    host.startsWith('169.254.') ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  );
}

function validatePublicUrl(value) {
  if (!value || typeof value !== 'string' || value.length > Math.min(MAX_URL_LENGTH || 2048, 4096)) {
    return { ok: false, message: 'Video URL is required.' };
  }

  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    return { ok: false, message: 'Please enter a valid URL.' };
  }

  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) {
    return { ok: false, message: 'Use a public HTTPS link without credentials.' };
  }

  if (isPrivateOrLocalHost(parsed.hostname)) {
    return { ok: false, message: 'Local/private URLs are not allowed.' };
  }

  if (parsed.hostname === 'twitch.tv' || parsed.hostname.endsWith('.twitch.tv')) {
    const clip = parsed.hostname === 'clips.twitch.tv'
      ? /^\/[\w-]+\/?$/
      : /^\/[\w-]+\/clip\/[\w-]+\/?$/;
    if (!clip.test(parsed.pathname)) {
      return { ok: false, message: 'Please share a published Twitch clip.' };
    }
  }

  const hostAllowed = SUPPORTED_HOSTS.some(
    (host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`)
  );

  if (!hostAllowed) {
    return {
      ok: false,
      message:
        'Choose a listed platform.',
    };
  }

  return {
    ok: true,
    url: parsed.toString(),
    hostname: parsed.hostname,
  };
}

module.exports = {
  validatePublicUrl,
  isPrivateOrLocalHost,
};
