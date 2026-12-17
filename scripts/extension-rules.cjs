const { writeFileSync } = require('node:fs');
const { resolve } = require('node:path');

const resourceTypes = ['sub_frame', 'script', 'xmlhttprequest', 'stylesheet', 'image', 'font', 'other'];
const initiatorDomains = ['remnote.com', 'remnoteplugins.com', 'remnote-deepseek-tutor.vercel.app', 'localhost-remnote-deepseek-tutor.vercel.app', 'localhost'];
const transform = { scheme: 'https', host: 'remnote-deepseek-tutor.vercel.app', port: '' };

function createRules() {
  const rules = [{
    id: 1,
    priority: 1,
    action: { type: 'redirect', redirect: { regexSubstitution: 'https://remnote-deepseek-tutor.vercel.app/\\3' } },
    condition: {
      regexFilter: '^https://(www\\.)?remnoteplugins\\.com/(deepseek_explain_tutor|deepseek_explain_tutor_online)/1\\.0\\.0/(.*)$',
      isUrlFilterCaseSensitive: true,
      initiatorDomains,
      requestMethods: ['get', 'head', 'options'],
      resourceTypes,
    },
  }];
  const files = ['', 'manifest.json', 'index.html', 'App.css', 'snippet.css', 'icon-deepseek.svg'];
  for (const widget of ['index', 'deepseek_tutor', 'selected_text_explain', 'pdf_highlight_toolbar', 'floating_explain_btn']) {
    for (const suffix of ['', '-sandbox']) {
      for (const extension of ['js', 'css']) files.push(`${widget}${suffix}.${extension}`);
    }
  }
  // Keep each expression small. Chrome rejected the former combined filename
  // alternation because its compiled RE2 representation exceeded 2 KB.
  for (const file of files) {
    const escaped = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    rules.push({
      id: rules.length + 1,
      priority: 1,
      action: { type: 'redirect', redirect: { transform } },
      condition: {
        regexFilter: `^http://localhost:8080/${escaped}([?].*)?$`,
        isUrlFilterCaseSensitive: true,
        initiatorDomains,
        requestMethods: ['get', 'head', 'options'],
        resourceTypes,
      },
    });
  }
  rules.push({
    id: rules.length + 1,
    priority: 1,
    action: { type: 'redirect', redirect: { transform } },
    condition: {
      regexFilter: '^http://localhost:8080/manifest\\.json([?].*)?$',
      isUrlFilterCaseSensitive: true,
      requestMethods: ['get', 'head'],
      resourceTypes: ['main_frame'],
    },
  });
  return rules;
}

if (require.main === module) {
  writeFileSync(resolve(__dirname, '../extension/remnote-vercel-bridge/rules.json'), JSON.stringify(createRules(), null, 2) + '\n');
}

module.exports = { createRules };
