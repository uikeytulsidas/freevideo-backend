const rateLimit = require('express-rate-limit');

function limit(scope, setting, fallback) {
  const value = Number(setting);
  const max = Number.isSafeInteger(value) && value > 0 ? Math.min(value, fallback) : fallback;
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      success: false,
      message: 'Too many requests. Please try again later.',
      scope,
      limit: max,
      windowMinutes: 15,
    },
  });
}

module.exports = {
  apiLimiter: limit('api', process.env.API_RATE_LIMIT, 60),
  analysisLimiter: limit('analysis', process.env.ANALYSIS_RATE_LIMIT, 20),
  downloadLimiter: limit('download', process.env.DOWNLOAD_RATE_LIMIT, 6),
};
