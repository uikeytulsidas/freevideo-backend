const express = require('express');
const { validInput, verifyVisitor, requireTicket } = require('../middleware/requestGuard');
const { analysisLimiter, downloadLimiter } = require('../middleware/rateLimit.middleware');
const {
  healthCheck,
  analyzeVideo,
  prepareDownload,
  downloadFile,
} = require('../controllers/video.controller');

const router = express.Router();

router.get('/health', healthCheck);
router.post('/info', analysisLimiter, validInput, verifyVisitor, analyzeVideo);
router.post('/download', downloadLimiter, validInput, requireTicket, prepareDownload);
router.get('/file/:filename', downloadFile);

module.exports = router;
