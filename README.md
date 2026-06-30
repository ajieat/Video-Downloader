# Video Downloader

A small local web app to download video from almost any link — YouTube, TikTok,
Instagram, X, Facebook, and 1000+ sites supported by **yt-dlp**. Paste a link,
pick a quality, download. Everything runs on your own machine.

## Engines (bundled — no system installs)

- **yt-dlp** via the `youtube-dl-exec` npm package (downloads the yt-dlp binary on install)
- **ffmpeg** via `ffmpeg-static` (used to merge HD video + audio)

No Python, no admin, no PATH setup required.

## Setup

```bash
npm install
```

## Run

```bash
npm start
```

Then open <http://localhost:5178> in your browser.

## How it works

1. Paste a link → **Get options** fetches title, thumbnail, and available qualities.
2. Pick a quality → **Download**. Progress streams live.
3. Click **Save file** — the finished MP4 is saved to your computer.

Downloaded files also collect in the `downloads/` folder.

## Notes

- For personal use. Respect each site's terms of service and copyright.
- Playlists download only the first video for now.
- Want audio-only (MP3)? The `downloader.js` wrapper is built so it's a few lines
  to add — ask and it can be wired in.

## Project layout

| File | Purpose |
|------|---------|
| `server.js` | Express app: serves UI, `/info`, `/download` (SSE), `/file` |
| `downloader.js` | yt-dlp wrapper — info extraction + download with progress |
| `public/` | Frontend (HTML/CSS/JS, no build step) |
| `downloads/` | Where finished files land |
