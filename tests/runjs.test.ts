import assert from 'node:assert/strict';
import { test } from 'node:test';
import { manualContext, parseRemReference, redactError } from '../src/runjs/helpers';

test('Run JS accepts raw Rem IDs and copied RemNote links', () => {
  assert.equal(parseRemReference('  UGQemaZaVGoOXD52u  '), 'UGQemaZaVGoOXD52u');
  assert.equal(parseRemReference('https://www.remnote.com/w/kb/nam-UGQemaZaVGoOXD52u'), 'UGQemaZaVGoOXD52u');
  assert.equal(parseRemReference('https://remnote.com/notes?remId=UGQemaZaVGoOXD52u'), 'UGQemaZaVGoOXD52u');
  assert.equal(parseRemReference('https://remnote.com/w/kb/28f698e7-b64d-4276-8c11-875fcbb7c473'), '28f698e7-b64d-4276-8c11-875fcbb7c473');
  assert.equal(parseRemReference(''), '');
  assert.throws(() => parseRemReference('https://example.com/nam-UGQemaZaVGoOXD52u'));
  assert.throws(() => parseRemReference('https://remnote.com/notes'));
});

test('Run JS manual context contains only the text the learner entered', () => {
  const context = manualContext('  abandon  ');
  assert.equal(context.selectedText, 'abandon');
  assert.equal(context.sourceRemId, undefined);
  assert.equal(context.sourceKind, 'manual');
});

test('Run JS errors never print the configured key', () => {
  assert.equal(redactError(new Error('request sk-secret rejected sk-secret'), 'sk-secret'), 'request [API key] rejected [API key]');
});
