const rateLimit = require('express-rate-limit');

function limit(setting, fallback) {
  const value = Number(setting);
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    max: Number.isSafeInteger(value) && value > 0 ? Math.min(value, fallback) : fallback,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message: 'Too many requests. Please try again later.' },
  });
}

module.exports = {
  apiLimiter: limit(process.env.API_RATE_LIMIT, 60),
  analysisLimiter: limit(process.env.ANALYSIS_RATE_LIMIT, 20),
  downloadLimiter: limit(process.env.DOWNLOAD_RATE_LIMIT, 6),
};
