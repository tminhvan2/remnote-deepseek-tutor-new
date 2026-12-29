// Build an offline fixture for browser/UI checks. Never connects to RemNote or paid ASR.
const esbuild = require('esbuild');
const fs = require('node:fs');
const path = require('node:path');
const out = path.resolve(__dirname, '../.taste-skill/transcript/preview');
fs.mkdirSync(out, { recursive: true });
esbuild.build({
  entryPoints: [path.resolve(__dirname, '../src/widgets/audio_transcript.tsx')],
  bundle: true, platform: 'browser', format: 'iife', outfile: path.join(out, 'app.js'),
  plugins: [{ name: 'offline-remnote', setup(build) {
    build.onResolve({ filter: /^@remnote\/plugin-sdk$/ }, () => ({ path: path.resolve(__dirname, '../tests/fixtures/audio-preview-sdk.tsx') }));
  } }],
  define: { 'process.env.NODE_ENV': '"production"' },
}).then(() => {
  fs.writeFileSync(path.join(out, 'index.html'), '<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Audio UI test fixture</title><link rel="stylesheet" href="app.css"><div id="root"></div><script src="app.js"></script></html>');
  console.log('Offline UI fixture: ' + path.join(out, 'index.html'));
}).catch(error => { console.error(error.message); process.exitCode = 1; });
