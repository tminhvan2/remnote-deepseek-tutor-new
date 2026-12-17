const express = require('express');
const { existsSync } = require('node:fs');
const { resolve } = require('node:path');

const root = resolve(__dirname, 'dist');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    // RemNote fetches assets across origins and embeds widgets in an iframe.
    res.set({
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
      'Access-Control-Allow-Headers': 'baggage, sentry-trace, content-type',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
  app.use(express.static(root, { dotfiles: 'deny', redirect: false }));
  app.use((req, res) => res.sendStatus(404));
  return app;
}

if (require.main === module) {
  if (!existsSync(resolve(root, 'index.html')) || !existsSync(resolve(root, 'manifest.json'))) {
    console.error('Production files missing. Run npm run build:web first.');
    process.exit(1);
  }
  const port = process.env.PORT || 8080;
  createApp().listen(port, '0.0.0.0', () => {
    console.log(`RemNote plugin server listening on port ${port}`);
  });
}

module.exports = { createApp };
