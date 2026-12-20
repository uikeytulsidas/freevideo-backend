const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const { promisify } = require("util");

const { YTDLP_BIN, YTDLP_TIMEOUT_MS } = require("../config");

const execFileAsync = promisify(execFile);
const ffmpeg = require("@ffmpeg-installer/ffmpeg").path;
const ffprobe = require("@ffprobe-installer/ffprobe").path;
const mediaPath = [process.env.PATH, path.dirname(ffmpeg), path.dirname(ffprobe)].join(path.delimiter);

let cachedTool = null;

function splitCommand(command) {
  const parts = [];
  const regex = /"([^"]+)"|'([^']+)'|(\S+)/g;
  let match;

  while ((match = regex.exec(String(command || "")))) {
    parts.push(match[1] || match[2] || match[3]);
  }

  return parts;
}

function normalizeTool(command) {
  const parts = splitCommand(command);

  if (!parts.length) {
    return null;
  }

  return {
    raw: command,
    file: parts[0],
    baseArgs: parts.slice(1),
  };
}

function cleanError(error) {
  return String(
    error?.stderr ||
      error?.stdout ||
      error?.message ||
      error ||
      "Unknown yt-dlp error"
  )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 3000);
}

function getCandidates() {
  return [
    YTDLP_BIN,
    "./bin/yt-dlp",
    "./node_modules/yt-dlp-exec/bin/yt-dlp",
    "yt-dlp",
    "python3 -m yt_dlp",
    "python -m yt_dlp",
  ]
    .filter(Boolean)
    .map((item) => String(item).trim());
}

async function runTool(tool, args, options = {}) {
  const task = execFileAsync(tool.file, [...tool.baseArgs, "--ignore-config", ...args], {
    timeout: options.timeout || YTDLP_TIMEOUT_MS,
    maxBuffer: 12 * 1024 * 1024,
    windowsHide: true,
    cwd: path.join(__dirname, "..", ".."),
    env: { ...process.env, PATH: mediaPath, PYTHONIOENCODING: "utf-8" },
  });
  if (options.snapshot) {
    const input = task.child.stdin;
    // The extractor may exit before consuming stdin. Its exit status is authoritative.
    input.on("error", () => {});
    input.end(options.snapshot);
  }
  return task;
}

let resolving;
function resolveYtDlp() {
  if (cachedTool) return Promise.resolve(cachedTool);
  if (!resolving) resolving = discoverTool().finally(() => { resolving = null; });
  return resolving;
}

async function discoverTool() {
  if (cachedTool) {
    return cachedTool;
  }

  const errors = [];

  for (const candidateText of getCandidates()) {
    const tool = normalizeTool(candidateText);

    if (!tool) {
      continue;
    }

    const looksLikePath =
      tool.file.startsWith(".") ||
      tool.file.startsWith("/") ||
      tool.file.includes(path.sep);

    if (looksLikePath) {
      const absolutePath = path.resolve(path.join(__dirname, "..", ".."), tool.file);

      if (!fs.existsSync(absolutePath)) {
        errors.push(`${candidateText}: file not found at ${absolutePath}`);
        continue;
      }

      tool.file = absolutePath;
    }

    try {
      const result = await runTool(tool, ["--version"], { timeout: 15000 });

      cachedTool = {
        ...tool,
        version: String(result.stdout || "").trim(),
      };

      return cachedTool;
    } catch (error) {
      errors.push(`${candidateText}: ${cleanError(error)}`);
    }
  }

  throw new Error(`yt-dlp not available. Tried: ${errors.join(" | ")}`);
}

async function checkYtDlp() {
  try {
    const tool = await resolveYtDlp();

    return {
      ok: true,
      command: tool.raw,
      version: tool.version,
    };
  } catch (error) {
    return {
      ok: false,
      error: cleanError(error),
    };
  }
}

function parseJson(stdout) {
  const text = String(stdout || "").trim();

  if (!text) {
    throw new Error("yt-dlp returned empty output.");
  }

  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");

    if (start >= 0 && end > start) {
      return JSON.parse(text.slice(start, end + 1));
    }

    throw new Error(`yt-dlp did not return valid JSON: ${text.slice(0, 500)}`);
  }
}

let running = 0;
async function runYtDlp(args, options = {}) {
  if (running >= 2) throw Object.assign(new Error("Media worker busy"), { code: "MEDIA_BUSY" });
  running++;
  try {
    const result = await execute(args, options);
    if (options.mp4Path) {
      try {
        await ensureAudio(options.mp4Path);
      } catch (error) {
        if (error.code !== "AUDIO_MISSING" || !options.snapshot) throw error;
        await attachSeparateAudio(options.mp4Path, options.snapshot);
      }
    }
    return result;
  } finally {
    running--;
  }
}

async function execute(args, options) {
  const tool = await resolveYtDlp();

  try {
    return await runTool(tool, args, options);
  } catch (error) {
    const finalError = new Error(cleanError(error));
    finalError.timedOut = error?.killed === true;
    finalError.stderr = error?.stderr;
    finalError.stdout = error?.stdout;
    finalError.command = tool.raw;
    throw finalError;
  }
}

async function getVideoInfo(url) {
  const args = [
    "--dump-single-json", "--socket-timeout", "12",
    "--extractor-retries", "1", "--no-warnings",
    "--no-playlist", "--skip-download", url,
  ];
  const deadline = Date.now() + Math.min(YTDLP_TIMEOUT_MS, 50000);
  const read = async () => {
    const result = await runYtDlp(args, { timeout: Math.max(1, deadline - Date.now()) });
    return parseJson(result.stdout);
  };
  try {
    return await read();
  } catch (error) {
    // Retry only transient metadata failures, never a download or access denial.
    const transient = /connection reset|timed out|temporary failure|HTTP Error 50[234]/i;
    if (!transient.test(error.message) || deadline - Date.now() < 5000) throw error;
    await new Promise(resolve => setTimeout(resolve, 500));
    return read();
  }
}

function buildDownloadArgs(url, options = {}) {
  const args = ["--concurrent-fragments", "3", "--no-warnings", "--no-playlist", "--no-progress", "--no-mtime", "--socket-timeout", "15", "--retries", "2"];

  if (options.format) {
    args.push("-f", options.format);
  }

  if (options.output) {
    args.push("-o", options.output);
  }

  if (options.mergeOutputFormat) {
    args.push("--merge-output-format", options.mergeOutputFormat, "--remux-video", "mp4");
  }

  if (options.extractAudio) {
    args.push("--extract-audio");
  }

  if (options.audioFormat) {
    args.push("--audio-format", options.audioFormat);
  }

  if (options.audioQuality) {
    args.push("--audio-quality", String(options.audioQuality));
  }

  if (options.windowsFilenames) {
    args.push("--windows-filenames");
  }

  if (options.snapshot) args.push("--load-info-json", "-");
  else args.push(url);

  return args;
}

async function audioCodec(file) {
  const { stdout } = await execFileAsync(ffprobe, [
    "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name",
    "-of", "default=nw=1:nk=1", file,
  ], { windowsHide: true, timeout: 20000 });
  return stdout.trim();
}

async function ensureAudio(file) {
  const codec = await audioCodec(file);
  if (!codec) throw Object.assign(new Error("Audio stream missing"), { code: "AUDIO_MISSING" });
  if (codec === "aac") return;

  // Preserve the original video stream and normalize less widely supported audio.
  const output = file + ".aac.mp4";
  try {
    await execFileAsync(ffmpeg, [
      "-nostdin", "-v", "error", "-i", file, "-map", "0:v:0", "-map", "0:a:0",
      "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", output,
    ], { windowsHide: true, timeout: YTDLP_TIMEOUT_MS });
    if (await audioCodec(output) !== "aac") throw new Error("Audio conversion failed");
    await fs.promises.rename(output, file);
  } finally {
    await fs.promises.rm(output, { force: true });
  }
}

// Some combined Facebook formats are video-only despite their metadata.
// Keep the existing picture and fetch only the separate audio when offered.
async function attachSeparateAudio(file, snapshot) {
  const formats = JSON.parse(snapshot.toString()).formats || [];
  if (!formats.some(f => f.vcodec === "none" && f.acodec && f.acodec !== "none")) {
    throw Object.assign(new Error("Audio stream missing"), { code: "AUDIO_MISSING" });
  }
  const audio = file + ".sound";
  const output = file + ".merged.mp4";
  try {
    await execute(["--no-playlist", "--no-progress", "--no-part", "--socket-timeout", "12",
      "--retries", "1", "-f", "ba[ext=m4a]/ba", "-o", audio, "--load-info-json", "-"],
      { snapshot, timeout: Math.min(60000, YTDLP_TIMEOUT_MS) });
    await execFileAsync(ffmpeg, [
      "-nostdin", "-v", "error", "-i", file, "-i", audio, "-map", "0:v:0", "-map", "1:a:0",
      "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", output,
    ], { windowsHide: true, timeout: YTDLP_TIMEOUT_MS });
    await ensureAudio(output);
    await fs.promises.rename(output, file);
  } finally {
    await Promise.all([audio, output].map(p => fs.promises.rm(p, { force: true })));
  }
}

async function downloadWithYtDlp(url, options = {}) {
  return runYtDlp(buildDownloadArgs(url, options), {
    snapshot: options.snapshot,
    mp4Path: options.mp4Path,
    timeout: YTDLP_TIMEOUT_MS,
  });
}

module.exports = {
  ensureAudio,
  getVideoInfo,
  downloadWithYtDlp,
  checkYtDlp,
};