const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const { createApp } = require('../server.cjs');

test('production hosting serves RemNote widgets without exposing the source tree', async (t) => {
  const server = createApp().listen(0, '127.0.0.1');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;

  const manifest = await fetch(`${base}/manifest.json`);
  assert.equal(manifest.status, 200);
  assert.equal((await manifest.json()).id, process.env.EXPECTED_PLUGIN_ID || 'deepseek_explain_tutor');
  assert.equal(manifest.headers.get('access-control-allow-origin'), '*');
  assert.match(manifest.headers.get('cache-control'), /no-cache/);

  const widget = await fetch(`${base}/?widgetName=deepseek_tutor`);
  assert.equal(widget.status, 200);
  const widgetHtml = await widget.text();
  assert.match(widgetHtml, /widgetName/);
  assert.match(widgetHtml, /href="App\.css"/);
  assert.equal(widget.headers.get('x-frame-options'), null);

  for (const file of ['index.js', 'index-sandbox.js', 'deepseek_tutor-sandbox.js', 'audio_transcript.js', 'audio_transcript-sandbox.js']) {
    const asset = await fetch(`${base}/${file}`, { method: 'HEAD' });
    assert.equal(asset.status, 200, file);
    assert.match(asset.headers.get('content-type'), /javascript/);
  }

  for (const file of ['App.css', 'deepseek_tutor.css', 'deepseek_tutor-sandbox.css']) {
    const cssRes = await fetch(`${base}/${file}`);
    assert.equal(cssRes.status, 200, file);
    assert.match(cssRes.headers.get('content-type'), /text\/css/);
    const cssText = await cssRes.text();
    assert.match(cssText, /\.ds-root\b/, file);
    assert.match(cssText, /\.ds-accent-badge\b/, file);
    assert.doesNotMatch(cssText, /IMPORT_META/, file);
    assert.match(cssText, /\.at-root\b/, 'The shared App.css must style audio widgets in sandboxed RemNote.');
  }

  const preflight = await fetch(`${base}/manifest.json`, { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-methods'), /GET/);

  for (const file of ['package.json', 'server.cjs', '.env', '.git/config', '%2e%2e%2fpackage.json', 'missing.js']) {
    const response = await fetch(`${base}/${file}`);
    assert.equal(response.status, 404, file);
    await response.text();
  }
});
