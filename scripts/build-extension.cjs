const { resolve } = require('node:path');
const { rm, copyFile } = require('node:fs/promises');
const zip = require('bestzip');
const { version } = require('../extension/remnote-vercel-bridge/manifest.json');

async function main() {
  const destination = resolve(__dirname, `../DeepSeekRemNoteBridge-v${version}.zip`);
  await rm(destination, { force: true });
  await zip({
    cwd: resolve(__dirname, '../extension/remnote-vercel-bridge'),
    source: ['manifest.json', 'rules.json', 'dock-explain-button.js', 'README.md'],
    destination,
  });
  await copyFile(destination, resolve(__dirname, '../DeepSeekRemNoteBridge.zip'));
  console.log(`Created ${destination}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
