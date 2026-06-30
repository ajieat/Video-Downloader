// server.js
// Tiny Express app: serves the UI and exposes /info, /download (SSE), /file.

const path = require('path');
const fs = require('fs');
const express = require('express');
const { getInfo, download, DOWNLOADS_DIR } = require('./downloader');

const app = express();
const PORT = process.env.PORT || 5178;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// In-memory map of finished jobs: id -> { filepath, downloadName }.
const jobs = new Map();

// POST /info { url } -> metadata + available qualities
app.post('/info', async (req, res) => {
  const { url } = req.body || {};
  if (!url || !/^https?:\/\//i.test(url)) {
    return res.status(400).json({ error: 'Please paste a valid http(s) link.' });
  }
  try {
    const info = await getInfo(url.trim());
    res.json(info);
  } catch (err) {
    res.status(422).json({ error: err.message });
  }
});

// GET /download?url=..&height=..&title=..  (Server-Sent Events stream)
// Uses GET because the browser's EventSource only supports GET.
app.get('/download', async (req, res) => {
  const { url, height, title } = req.query;
  if (!url || !/^https?:\/\//i.test(url)) {
    return res.status(400).end('Invalid URL');
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  try {
    const result = await download(
      url,
      height ? parseInt(height, 10) : null,
      title || 'video',
      (p) => send('progress', p)
    );
    jobs.set(result.id, { filepath: result.filepath, downloadName: result.downloadName });
    send('done', { id: result.id, name: result.downloadName });
  } catch (err) {
    send('error', { message: err.message });
  } finally {
    res.end();
  }
});

// GET /file/:id -> stream the finished file to the browser as a download
app.get('/file/:id', (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job || !fs.existsSync(job.filepath)) {
    return res.status(404).send('File not found or expired.');
  }
  res.download(job.filepath, job.downloadName);
});

// GET /health -> confirm engines are wired up
app.get('/health', (_req, res) => {
  const ffmpeg = require('ffmpeg-static');
  res.json({ ok: true, ffmpeg: Boolean(ffmpeg) });
});

if (!fs.existsSync(DOWNLOADS_DIR)) fs.mkdirSync(DOWNLOADS_DIR, { recursive: true });

app.listen(PORT, () => {
  console.log(`\n  Video Downloader running:  http://localhost:${PORT}\n`);
});
