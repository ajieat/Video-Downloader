// downloader.js
// Thin wrapper around the yt-dlp binary. We spawn it directly with an args
// ARRAY (no shell) so that paths containing spaces — e.g. "Claude Projects" —
// are passed verbatim instead of being split by the shell. Keeps all yt-dlp
// details isolated so the HTTP layer (server.js) stays clean.

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');
const ffmpegPath = require('ffmpeg-static');

const DOWNLOADS_DIR = path.join(__dirname, 'downloads');

// Resolve the standalone yt-dlp binary bundled by youtube-dl-exec.
const YT_DLP = path.join(
  path.dirname(require.resolve('youtube-dl-exec/package.json')),
  'bin',
  process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'
);

// Args applied to every yt-dlp call. The retry flags matter: YouTube's media
// CDN (googlevideo) sporadically returns HTTP 403 on individual stream/fragment
// requests when throttling. Without retries a single transient 403 aborts the
// whole download; with them yt-dlp recovers automatically.
const baseArgs = [
  '--no-warnings',
  '--no-check-certificates',
  '--retries', '10', // retry the whole-file HTTP request on errors like 403
  '--fragment-retries', '10', // retry individual DASH/HLS fragments
  '--extractor-retries', '3', // retry info extraction (signature/nsig hiccups)
  '--retry-sleep', '5', // wait 5s between retries so a throttle window can clear
  // Pull stream URLs from two player clients. They sit in separate throttle
  // buckets, so if the default (web) streams get a 403, yt-dlp can fall back
  // to the android-provided formats instead of failing outright.
  '--extractor-args', 'youtube:player_client=default,android',
];

// Run yt-dlp with an args array. Resolves { code, stdout, stderr }.
// onLine(text) is called for each chunk of output (used for progress).
function runYtDlp(args, onLine) {
  return new Promise((resolve) => {
    const proc = spawn(YT_DLP, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (d) => {
      const t = d.toString();
      stdout += t;
      if (onLine) onLine(t);
    });
    proc.stderr.on('data', (d) => {
      const t = d.toString();
      stderr += t;
      if (onLine) onLine(t);
    });
    proc.on('error', (err) => resolve({ code: -1, stdout, stderr: err.message }));
    proc.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

// Map a raw yt-dlp error into something a human can read.
function friendlyError(stderr) {
  const msg = (stderr || '').toString();
  if (/Unsupported URL/i.test(msg)) return 'That link is not supported.';
  if (/is not a valid URL/i.test(msg)) return 'That does not look like a valid URL.';
  if (/Private video|login required|requires authentication|Sign in/i.test(msg)) return 'This video is private or needs a login.';
  if (/not available in your|geo|blocked in your country/i.test(msg)) return 'This video is geo-blocked in your region.';
  if (/Video unavailable|has been removed|been deleted/i.test(msg)) return 'This video is unavailable, removed, or deleted.';
  if (/Unable to download webpage|getaddrinfo|ENOTFOUND|Failed to resolve/i.test(msg)) return 'Could not reach the site. Check the link and your connection.';
  if (/HTTP Error 403|403: Forbidden/i.test(msg)) return 'The site briefly blocked the download (HTTP 403) even after retries — this is usually temporary throttling. Please click Download again.';
  const lastLine = msg.split('\n').map((l) => l.trim()).filter(Boolean).pop();
  return 'Could not process this link.' + (lastLine ? ' ' + lastLine.replace(/^ERROR:\s*/, '') : '');
}

// Fetch metadata + the list of distinct video qualities available.
async function getInfo(url) {
  const { code, stdout, stderr } = await runYtDlp([...baseArgs, '--dump-single-json', url]);
  if (code !== 0) throw new Error(friendlyError(stderr));

  let raw;
  try {
    raw = JSON.parse(stdout);
  } catch (_) {
    throw new Error('Could not read video info from this link.');
  }

  // A playlist comes back with `entries`; we only handle single videos for now.
  const info = raw.entries ? raw.entries[0] : raw;

  // Collect distinct heights from formats that actually carry video.
  const heights = new Set();
  for (const f of info.formats || []) {
    if (f.vcodec && f.vcodec !== 'none' && f.height) heights.add(f.height);
  }

  const qualities = [{ label: 'Best available', height: null }];
  [...heights]
    .sort((a, b) => b - a)
    .forEach((h) => qualities.push({ label: `${h}p`, height: h }));

  return {
    title: info.title || 'video',
    uploader: info.uploader || info.channel || '',
    thumbnail: info.thumbnail || '',
    duration: info.duration || 0,
    qualities,
  };
}

// Build the yt-dlp format selector for a requested max height.
function formatFor(height) {
  if (!height) return 'bestvideo*+bestaudio/best';
  return `bestvideo[height<=${height}]+bestaudio/best[height<=${height}]/best`;
}

// Sanitize a title for use as a download filename.
function safeName(title) {
  return (title || 'video').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120).trim() || 'video';
}

// Run a download. onProgress({percent, speed, eta}) is called as it streams.
// Resolves with { id, filepath, downloadName }.
async function download(url, height, title, onProgress) {
  const id = crypto.randomBytes(8).toString('hex');
  const outTemplate = path.join(DOWNLOADS_DIR, `${id}.%(ext)s`);

  const args = [
    ...baseArgs,
    '--format', formatFor(height),
    '--merge-output-format', 'mp4',
    '--ffmpeg-location', ffmpegPath,
    '--newline', // emit progress one line at a time
    '-o', outTemplate,
    url,
  ];

  const onLine = (text) => {
    // Example: "[download]  42.3% of 10.00MiB at 2.00MiB/s ETA 00:03"
    const m = text.match(/\[download\]\s+([\d.]+)%(?:\s+of\s+~?\s*([\d.]+\w+))?(?:\s+at\s+([\d.]+\w+\/s))?(?:\s+ETA\s+([\d:]+))?/);
    if (m && onProgress) {
      onProgress({
        percent: parseFloat(m[1]),
        size: m[2] || null,
        speed: m[3] || null,
        eta: m[4] || null,
      });
    }
  };

  const { code, stderr } = await runYtDlp(args, onLine);
  if (code !== 0) throw new Error(friendlyError(stderr) || 'Download failed.');

  const file = fs.readdirSync(DOWNLOADS_DIR).find((f) => f.startsWith(id + '.'));
  if (!file) throw new Error('Download finished but the file could not be found.');

  const ext = path.extname(file);
  return {
    id,
    filepath: path.join(DOWNLOADS_DIR, file),
    downloadName: safeName(title) + ext,
  };
}

module.exports = { getInfo, download, DOWNLOADS_DIR };
