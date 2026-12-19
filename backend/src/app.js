const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { apiLimiter } = require('./middleware/rateLimit.middleware');
const { notFoundHandler, errorHandler } = require('./middleware/error.middleware');
const apiRoutes = require('./routes');

const app = express();
const local = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
const origins = new Set([
  'https://freevideo.in',
  'https://www.freevideo.in',
  'https://freevideo-frontend.pages.dev',
  ...(local ? ['http://localhost:4321', 'http://127.0.0.1:4321'] : []),
]);
for (const value of (process.env.FRONTEND_URL || '').split(',')) {
  if (!value.trim()) continue;
  const url = new URL(value.trim());
  if (url.protocol === 'https:') origins.add(url.origin);
}

// Render terminates TLS at a reverse proxy. Direct local connections trust no proxy.
app.set('trust proxy', process.env.RENDER === 'true' ? 1 : false);
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  const origin = req.get('Origin');
  if ((origin && !origins.has(origin)) || (req.method === 'POST' && !origin)) {
    return res.status(403).json({ success: false, message: 'Use the FreeVideo website.' });
  }
  if (req.method === 'POST' && !req.is('application/json')) {
    return res.status(415).json({ success: false, message: 'JSON required.' });
  }
  next();
});
app.use('/api', cors({
  origin: [...origins],
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type'],
  exposedHeaders: ['Content-Disposition', 'Retry-After'],
}), apiLimiter, express.json({ limit: '12kb', inflate: false }), apiRoutes);
app.get('/', (_req, res) => res.json({ success: true }));
app.use(notFoundHandler);
app.use(errorHandler);
module.exports = app;
