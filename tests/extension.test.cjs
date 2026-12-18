const assert = require('node:assert/strict');
const { test } = require('node:test');
const manifest = require('../extension/remnote-vercel-bridge/manifest.json');
const rules = require('../extension/remnote-vercel-bridge/rules.json');
const { createRules } = require('../scripts/extension-rules.cjs');

// Scope simulation only. Chrome's DNR parser and the RemNote SDK handshake
// still require an in-browser integration check.
function redirect(url, { initiator = 'www.remnote.com', type = 'xmlhttprequest', method = 'get' } = {}) {
  for (const rule of rules) {
    const { condition } = rule;
    const pattern = new RegExp(condition.regexFilter);
    if (!pattern.test(url)) continue;
    if (!condition.resourceTypes.includes(type) || !condition.requestMethods.includes(method)) continue;
    if (condition.initiatorDomains && !condition.initiatorDomains.some(
      (domain) => initiator === domain || initiator.endsWith('.' + domain)
    )) continue;
    const target = rule.action.redirect;
    if (target.transform) {
      const parsed = new URL(url);
      parsed.protocol = target.transform.scheme + ':';
      parsed.hostname = target.transform.host;
      parsed.port = target.transform.port;
      return parsed.href;
    }
    return url.replace(pattern, target.regexSubstitution.replace(/\\([0-9])/g, '$$$1'));
  }
  return null;
}

test('both DeepSeek IDs preserve widget context through CDN redirect', () => {
  for (const host of ['remnoteplugins.com', 'www.remnoteplugins.com']) {
    for (const id of ['deepseek_explain_tutor', 'deepseek_explain_tutor_online']) {
      const query = '?widgetName=deepseek_tutor&pluginId=' + id + '&remId=test%2Fvalue';
      assert.equal(redirect(`https://${host}/${id}/1.0.0/index.html${query}`, { type: 'sub_frame' }), `https://remnote-deepseek-tutor.vercel.app/index.html${query}`);
      assert.equal(redirect(`https://${host}/${id}/1.0.0/deepseek_tutor-sandbox.js`, { type: 'script' }), 'https://remnote-deepseek-tutor.vercel.app/deepseek_tutor-sandbox.js');
    }
  }
});

test('localhost manifest fetch, preflight and plugin entry points reach HTTPS hosting', () => {
  for (const method of ['get', 'options']) {
    assert.equal(redirect('http://localhost:8080/manifest.json', { method }), 'https://remnote-deepseek-tutor.vercel.app/manifest.json');
  }
  const query = '?widgetName=deepseek_tutor&pluginId=deepseek_explain_tutor_online&remId=test%2Fvalue';
  for (const path of ['', 'index.html']) {
    assert.equal(redirect(`http://localhost:8080/${path}${query}`, { type: 'sub_frame' }), `https://remnote-deepseek-tutor.vercel.app/${path}${query}`);
  }
  for (const widget of ['index', 'deepseek_tutor', 'selected_text_explain', 'pdf_highlight_toolbar', 'floating_explain_btn']) {
    for (const suffix of ['', '-sandbox']) {
      for (const extension of ['js', 'css']) {
        const path = `${widget}${suffix}.${extension}`;
        assert.equal(redirect(`http://localhost:8080/${path}`), `https://remnote-deepseek-tutor.vercel.app/${path}`);
      }
    }
  }
});

test('direct manifest debug tab redirects without a RemNote initiator', () => {
  assert.equal(redirect('http://localhost:8080/manifest.json', { initiator: '', type: 'main_frame' }), 'https://remnote-deepseek-tutor.vercel.app/manifest.json');
  assert.equal(redirect('http://localhost:8080/index.js', { initiator: '', type: 'main_frame' }), null);
});

test('unrelated plugins, ports, callers and writes remain untouched', () => {
  for (const url of [
    'https://www.remnoteplugins.com/runjs/0.4.0/index.js',
    'https://www.remnoteplugins.com/deepseek_explain_tutor_extra/1.0.0/index.js',
    'https://www.remnoteplugins.com/deepseek_explain_tutor/2.0.0/index.js',
    'https://www.remnoteplugins.com.evil.test/deepseek_explain_tutor/1.0.0/index.js',
    'https://evil.test/?url=https://www.remnoteplugins.com/deepseek_explain_tutor/1.0.0/index.js',
    'https://api.deepseek.com/chat/completions',
    'http://localhost:8081/manifest.json',
    'http://localhost:8080/api/notes',
    'http://localhost:8080/.env',
    'http://localhost:8080/manifest.json.extra',
    'http://localhost.evil.test:8080/manifest.json',
    'http://www.remnoteplugins.com/deepseek_explain_tutor/1.0.0/index.js',
  ]) assert.equal(redirect(url), null, url);
  assert.equal(redirect('http://localhost:8080/index.js', { initiator: 'evil.test' }), null);
  assert.equal(redirect('http://localhost:8080/index.js', { initiator: 'remnote.com.evil.test' }), null);
  for (const method of ['post', 'put', 'delete']) {
    assert.equal(redirect('http://localhost:8080/manifest.json', { method }), null);
  }
});

test('minimal permissions, valid rules, and scoped toolbar docking script only', () => {
  const { existsSync } = require('node:fs');
  const { resolve } = require('node:path');
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, '0.2.2');
  assert.equal(typeof manifest.minimum_chrome_version, 'string');
  assert.deepEqual(manifest.permissions, ['declarativeNetRequestWithHostAccess']);
  assert.equal(manifest.background, undefined);
  assert.deepEqual(manifest.content_scripts, [
    {
      matches: ['https://remnote.com/*', 'https://www.remnote.com/*'],
      js: ['dock-explain-button.js'],
      run_at: 'document_idle',
    },
  ]);
  assert.ok(existsSync(resolve(__dirname, '../extension/remnote-vercel-bridge/dock-explain-button.js')));
  assert.deepEqual(rules, createRules());
  assert.equal(new Set(rules.map((rule) => rule.id)).size, rules.length);
  for (const rule of rules) assert.equal(rule.action.type, 'redirect');
  assert.ok(manifest.host_permissions.includes('http://localhost/*'));
  assert.ok(manifest.host_permissions.every((host) => /^https:\/\/(www\.)?(remnote|remnoteplugins)\.com\/\*$/.test(host) || host === 'http://localhost/*'));
});
