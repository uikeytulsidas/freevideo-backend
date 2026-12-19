const { issueTicket } = require('../middleware/requestGuard');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const {
  DOWNLOAD_DIR,
  FILE_TTL_MINUTES,
  MAX_QUALITY,
} = require('../config');

const { validatePublicUrl } = require('../utils/urlValidator');
const { detectPlatform } = require('../utils/platform');

const {
  clampQuality,
  clampAudioBitrate,
  secondsToTime,
  getAvailableQualities,
  getQualitySizeOptions,
  getAudioSizeOptions,
  buildFormatSelector,
  getSelectedFileSize,
  getSelectedQualityTag,
} = require('../utils/format');

const {
  safeFileName,
  buildDownloadFileName,
  findDownloadedFile,
  fileExists,
} = require('../utils/file');

const {
  getVideoInfo,
  downloadWithYtDlp,
} = require('../services/ytdlp.service');

// Expose only completed downloads, never the storage path or user-supplied filenames.
const files = new Map();
const ttlMinutes = Number.isFinite(FILE_TTL_MINUTES) && FILE_TTL_MINUTES > 0
  ? Math.min(FILE_TTL_MINUTES, 60) : 60;

function healthCheck(_req, res) {
  res.json({ success: true, status: 'ok' });
}

async function analyzeVideo(req, res) {
  try {
    const validation = validatePublicUrl(req.body.url);

    if (!validation.ok) {
      return res.status(400).json({
        success: false,
        message: validation.message,
      });
    }

    const requestedFormat =
      String(req.body.format || 'mp4').toLowerCase() === 'mp3'
        ? 'mp3'
        : 'mp4';

    const requestedQuality = clampQuality(req.body.quality || 720);
    const requestedAudioQuality = clampAudioBitrate(req.body.audioQuality || 320);

    const info = await getVideoInfo(validation.url);

    const selectedSize = getSelectedFileSize(
      info,
      requestedFormat,
      requestedQuality,
      requestedAudioQuality
    );

    const selectedQualityTag = getSelectedQualityTag(
      info,
      requestedFormat,
      requestedQuality,
      requestedAudioQuality
    );

    return res.json({
      success: true,
      downloadTicket: issueTicket(req),
      platform: detectPlatform(validation.hostname, info.extractor_key || info.extractor),
      title: info.title || 'Public video detected',
      thumbnail: info.thumbnail || '',
      duration: secondsToTime(info.duration),

      fileSize: selectedSize.label,
      fileSizeBytes: selectedSize.bytes,
      fileSizeEstimated: selectedSize.estimated,

      selectedFormat: requestedFormat,
      selectedQuality: requestedQuality,
      selectedAudioQuality: requestedAudioQuality,
      selectedQualityTag,

      webpageUrl: info.webpage_url || validation.url,
      availableQualities: getAvailableQualities(info),
      qualitySizes: getQualitySizeOptions(info),
      audioSizes: getAudioSizeOptions(info),
      maxQuality: `${MAX_QUALITY}p`,

      note:
        'Only public videos you own or have permission to download are supported. Private, login-only, and DRM-protected content is not supported.',
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: 'Could not analyze this video. Make sure the URL is public and supported.',
    });
  }
}

async function prepareDownload(req, res) {
  try {
    const validation = validatePublicUrl(req.body.url);

    if (!validation.ok) {
      return res.status(400).json({
        success: false,
        message: validation.message,
      });
    }

    const requestedFormat = String(req.body.format || 'mp4').toLowerCase();
    const format = requestedFormat === 'mp3' ? 'mp3' : 'mp4';

    const quality = clampQuality(req.body.quality);
    const audioQuality = clampAudioBitrate(req.body.audioQuality || 320);

    const info = await getVideoInfo(validation.url);

    const qualityTag = getSelectedQualityTag(info, format, quality, audioQuality);
    const id = uuidv4();

    const cleanTitle = safeFileName(info.title || 'video', 130);
    const displayFilename = buildDownloadFileName(
      cleanTitle,
      qualityTag,
      format === 'mp3' ? 'mp3' : 'mp4'
    );

    const storageBaseName = safeFileName(`${cleanTitle}_${qualityTag}`, 170);
    const prefix = `${id}-${storageBaseName}`;
    const outputTemplate = path.join(DOWNLOAD_DIR, `${prefix}.%(ext)s`);

    const options = {
      output: outputTemplate,
      noWarnings: true,
      noPlaylist: true,
      restrictFilenames: false,
      windowsFilenames: true,
      format: buildFormatSelector(format, quality),
    };

    if (format === 'mp4') {
      options.mergeOutputFormat = 'mp4';
    } else {
      options.extractAudio = true;
      options.audioFormat = 'mp3';
      options.audioQuality = `${audioQuality}K`;
    }

    await downloadWithYtDlp(validation.url, options);

    const downloadedPath = await findDownloadedFile(prefix);

    if (!downloadedPath) {
      return res.status(500).json({
        success: false,
        message: 'Download finished, but file was not found.',
      });
    }

    const handle = uuidv4();
    const ttl = ttlMinutes * 60000;
    files.set(handle, { downloadedPath, displayFilename, expires: Date.now() + ttl });
    setTimeout(() => files.delete(handle), ttl).unref();
    return res.json({
      success: true,
      filename: displayFilename,
      downloadUrl: `/api/file/${handle}`,
      expiresInMinutes: ttlMinutes,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message:
        'Could not prepare download. Check the video or try another format.',
    });
  }
}

async function downloadFile(req, res, next) {
  const file = files.get(req.params.filename);
  try {
    if (!file || file.expires <= Date.now() || !(await fileExists(file.downloadedPath))) {
      return res.status(404).json({ success: false, message: 'File expired or not found.' });
    }
    res.set('Referrer-Policy', 'no-referrer');
    return res.download(file.downloadedPath, file.displayFilename);
  } catch (error) {
    next(error);
  }
}

module.exports = {
  healthCheck,
  analyzeVideo,
  prepareDownload,
  downloadFile,
};
