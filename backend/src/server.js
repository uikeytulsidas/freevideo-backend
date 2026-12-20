const app = require('./app');
const { PORT, PUBLIC_BACKEND_URL } = require('./config');
const { ensureDownloadDir } = require('./utils/file');
const { startCleanupJob } = require('./jobs/cleanup.job');

const { checkYtDlp } = require('./services/ytdlp.service');

ensureDownloadDir();
startCleanupJob();
// Warm the extractor in parallel with server startup, not on the first request.
checkYtDlp().then(result => {
  if (!result.ok) console.warn('[media] Extractor unavailable at startup');
});

app.listen(PORT, () => {
  console.log(`Backend running on ${PUBLIC_BACKEND_URL}`);
});
