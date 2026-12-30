import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DictationPractice } from '../src/components/DictationPractice';
import {
  ASR_SAMPLE_RATE, audioChunkRanges, buildAsrUrl, buildDictationExercises, buildDictationUnits, encodeMonoWav, getAudioUrls,
  getBlankWordTiming, normalizeDictation, parseAsrResponse, parseTimestampJson, scoreDictation, transcriptStorageKey,
  transcriptSyncedKey, formatDictationTime, TRANSCRIPT_REQUEST_KEY,
  type TranscriptRecord,
} from '../src/lib/transcript';
import { requestAsr, transcribeAudio } from '../src/lib/audioTranscription';
import { loadTranscriptionSettings, registerPluginSettings, SETTING_IDS, STORAGE_KEYS } from '../src/lib/settings';
import {
  loadSyncedTranscript, openTranscriptCommand, readRemAudioUrls, rememberActiveCursorRem,
  resolveTranscriptSource, saveTranscriptToRem, TRANSCRIPT_ACTIVE_CURSOR_KEY, TRANSCRIPT_RESOLUTION_KEY,
} from '../src/lib/transcriptRem';
import { parseSavedTranscript, serializeTranscript } from '../src/lib/transcriptPortable';
import { selectVocabularyGaps, IELTS_STUDY_ENTRY_COUNT, IELTS_VOCABULARY_SOURCE_COUNTS } from '../src/lib/ieltsVocabulary';
import { IELTS_STUDY_PHRASES, IELTS_VOCABULARY_FAMILIES } from '../src/data/ieltsVocabulary';

const fixture = (): TranscriptRecord => ({
  version: 1, sourceRemId: 'audio', targetRemId: 'command', audioUrl: 'https://files.example/test.wav',
  duration: 8, text: 'Please open the window. Thank you!',
  chunks: [{ start: 0, end: 8, text: 'Please open the window. Thank you!' }], complete: true, updatedAt: 1,
});

function deepgramResponse(text = 'Test.', duration = 1) {
  const words = text ? [{ word: text.toLowerCase().replace(/[.!]/g, ''), punctuated_word: text, start: .1, end: .5 }] : [];
  return { metadata: { duration }, results: {
    channels: [{ alternatives: [{ transcript: text, words }] }],
    utterances: text ? [{ transcript: text, start: .1, end: .5 }] : [],
  } };
}

test('finds embedded audio on front/back, ignores plain text links, and does not duplicate urls', () => {
  assert.deepEqual(getAudioUrls(['https://a.wav', { i: 'i', url: 'image.png' }, { i: 'a', url: 'https://a.wav' }],
    [{ i: 'a', url: 'https://a.wav' }, { i: 'a', url: 'https://b.wav' }]), ['https://a.wav', 'https://b.wav']);
});

test('long recordings have contiguous bounded chunks and valid PCM16 WAV', () => {
  const ranges = audioChunkRanges(241.125);
  assert.deepEqual(ranges, [{ start: 0, end: 110 }, { start: 110, end: 220 }, { start: 220, end: 241.125 }]);
  for (const range of ranges) {
    assert.ok(range.end - range.start <= 120);
    assert.ok(44 + Math.ceil((range.end - range.start) * ASR_SAMPLE_RATE) * 2 < 8 * 1024 * 1024);
  }
  const bytes = encodeMonoWav(new Float32Array([-2, -1, 0, 1, 2, NaN]));
  const view = new DataView(bytes.buffer);
  assert.equal(new TextDecoder().decode(bytes.slice(0, 4)), 'RIFF');
  assert.equal(view.getUint32(4, true), bytes.length - 8);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 16000);
  assert.equal(view.getUint16(34, true), 16);
  assert.deepEqual(Array.from({ length: 6 }, (_, i) => view.getInt16(44 + i * 2, true)), [-32768, -32768, 0, 32767, 32767, 0]);
  assert.throws(() => audioChunkRanges(NaN));
});

test('Deepgram endpoint requests Nova-3 word timing and utterances independently of chat', () => {
  for (const base of ['https://api.deepgram.com', 'https://api.deepgram.com/v1/', 'https://api.deepgram.com/v1/listen']) {
    const url = new URL(buildAsrUrl(base));
    assert.equal(url.origin + url.pathname, 'https://api.deepgram.com/v1/listen');
    assert.deepEqual(Object.fromEntries(url.searchParams), { model: 'nova-3', language: 'en', punctuate: 'true', utterances: 'true' });
  }
  assert.equal(new URL(buildAsrUrl(undefined, 'vi')).searchParams.get('language'), 'vi');
  assert.equal(new URL(buildAsrUrl(undefined, 'multi')).searchParams.get('language'), 'multi');
  assert.throws(() => buildAsrUrl('https://key:secret@api.example.com'));
  assert.throws(() => buildAsrUrl('https://api.example.com?key=secret'));
});

test('Deepgram uploads binary WAV with Token authentication and parses word/utterance times', async () => {
  const result = await requestAsr(encodeMonoWav(new Float32Array(160)), ' test-key ', buildAsrUrl(), new AbortController().signal,
    (async (url, init) => {
      assert.equal(new URL(String(url)).pathname, '/v1/listen');
      assert.deepEqual(init?.headers, { Authorization: 'Token test-key', 'Content-Type': 'audio/wav' });
      assert.ok(init?.body instanceof Blob);
      assert.equal(new TextDecoder().decode((await (init!.body as Blob).arrayBuffer()).slice(0, 4)), 'RIFF');
      return Response.json(deepgramResponse());
    }) as typeof fetch);
  assert.deepEqual(result, { text: 'Test.', durationMs: 1000,
    words: [{ text: 'Test.', start: .1, end: .5 }], segments: [{ text: 'Test.', start: .1, end: .5 }] });
  assert.deepEqual(parseAsrResponse(deepgramResponse('', 0)), { text: '', durationMs: 0, words: [], segments: [] });
  assert.throws(() => parseAsrResponse({ text: 'missing duration' }));
  await assert.rejects(requestAsr(new Uint8Array(), 'test-key', buildAsrUrl(), new AbortController().signal,
    (async () => new Response('echoed test-key', { status: 401 })) as typeof fetch), /401.*không hợp lệ/);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(requestAsr(new Uint8Array(), 'key', buildAsrUrl(), abort.signal,
    (() => { throw new Error('must not fetch'); }) as typeof fetch), { name: 'AbortError' });
  await assert.rejects(requestAsr(new Uint8Array(), '', buildAsrUrl(), new AbortController().signal), /Deepgram API Key/);
});

test('Deepgram rejects missing, invalid, unordered or out-of-recording word timing', () => {
  for (const words of [undefined, [], [{ word: 'X', start: NaN, end: 1 }], [{ word: 'X', start: -1, end: .5 }],
    [{ word: 'X', start: .1, end: 2 }], [{ word: 'X', start: .6, end: .8 }, { word: 'Y', start: .2, end: .5 }]]) {
    const response = deepgramResponse();
    response.results.channels[0].alternatives[0].words = words as any;
    assert.throws(() => parseAsrResponse(response), /Deepgram/);
  }
  const unpunctuated = deepgramResponse();
  delete (unpunctuated.results.channels[0].alternatives[0].words[0] as any).punctuated_word;
  assert.equal(parseAsrResponse(unpunctuated).words[0].text, 'test');
});

test('Deepgram parser normalizes real Nova-3 quirks (zero-width spelled letters, small overlaps, multi-speaker utterances, chunk edges)', () => {
  const response = {
    metadata: { duration: 110.0 },
    results: {
      channels: [{
        alternatives: [{
          transcript: 'C A M Oh yes acting',
          words: [
            { word: 'c', punctuated_word: '', start: 10.0, end: 10.0 },
            { word: 'a', punctuated_word: 'A', start: 10.0, end: 10.0 },
            { word: 'm', punctuated_word: 'M', start: 10.0, end: 10.12 },
            { word: 'oh', punctuated_word: 'Oh', start: 20.0, end: 20.45 },
            { word: 'yes', punctuated_word: 'yes', start: 20.33, end: 20.70 },
            // Real Nova-3 ~14s acoustic-window boundary overlap (e.g. 0.785s tail padding on "three" before "abuthnot")
            { word: 'three', punctuated_word: 'three', start: 41.805, end: 43.565 },
            { word: 'abuthnot', punctuated_word: 'Abuthnot', start: 42.78, end: 43.74 },
            // Real Nova-3 trailing window-padding at the end of a 110s chunk (>0.5s past duration)
            { word: 'acting', punctuated_word: 'acting', start: 109.98, end: 111.75 },
          ],
        }],
      }],
      utterances: [
        { transcript: '   ', start: 1.0, end: 1.5 },
        { transcript: 'Speaker one talks.', start: 10.0, end: 20.45 },
        { transcript: 'Oh yes.', start: 20.10, end: 20.70 },
        { transcript: 'Clipped end', start: 109.98, end: 111.75 },
      ],
    },
  };
  const parsed = parseAsrResponse(response);
  assert.equal(parsed.words.length, 8);
  assert.equal(parsed.words[0].text, 'c');
  assert.deepEqual([parsed.words[5].start, parsed.words[5].end], [41.805, 42.78]);
  assert.deepEqual([parsed.words[6].start, parsed.words[6].end], [42.78, 43.74]);
  assert.equal(parsed.segments.length, 3);
  for (let i = 0; i < parsed.words.length; i++) {
    assert.ok(parsed.words[i].start < parsed.words[i].end);
    assert.ok(parsed.words[i].end <= 110.0);
    if (i > 0) assert.ok(parsed.words[i].start >= parsed.words[i - 1].end);
  }
  for (let i = 0; i < parsed.segments.length; i++) {
    assert.ok(parsed.segments[i].start < parsed.segments[i].end);
    assert.ok(parsed.segments[i].end <= 110.0);
    if (i > 0) assert.ok(parsed.segments[i].start >= parsed.segments[i - 1].end);
  }
  // Normalized result must roundtrip cleanly through portable serialization/validation.
  const record: TranscriptRecord = {
    ...fixture(), duration: 110.0, text: parsed.text,
    chunks: [{ start: 0, end: 110.0, text: parsed.text }],
    words: parsed.words, segments: parsed.segments, provider: 'deepgram',
  };
  const roundtripped = parseSavedTranscript(serializeTranscript(record));
  assert.equal(roundtripped.words?.length, 8);
  assert.equal(roundtripped.segments?.length, 3);
});

test('Deepgram settings use a separate key and ignore legacy DeepSeek ASR configuration', async () => {
  const values = new Map<string, unknown>([
    [SETTING_IDS.API_KEY, 'chat-key'], ['deepseek-transcription-base-url', 'https://old-asr.example'],
  ]);
  const local = new Map<string, string>([[STORAGE_KEYS.LOCAL_API_KEY, 'local-chat-key']]);
  const plugin: any = {
    settings: { getSetting: async (id: string) => values.get(id) },
    storage: { getLocal: async (id: string) => local.get(id) },
  };
  assert.deepEqual(await loadTranscriptionSettings(plugin), {
    apiKey: '', apiKeySource: 'none', baseUrl: 'https://api.deepgram.com', language: 'en',
  });
  values.set(SETTING_IDS.TRANSCRIPTION_API_KEY, ' dg-settings ');
  values.set(SETTING_IDS.TRANSCRIPTION_LANGUAGE, 'vi');
  assert.equal((await loadTranscriptionSettings(plugin)).apiKey, 'dg-settings');
  local.set(STORAGE_KEYS.LOCAL_TRANSCRIPTION_API_KEY, ' dg-local ');
  assert.deepEqual(await loadTranscriptionSettings(plugin), {
    apiKey: 'dg-local', apiKeySource: 'local', baseUrl: 'https://api.deepgram.com', language: 'vi',
  });
  const registered = new Map<string, any>();
  for (const method of ['registerStringSetting', 'registerDropdownSetting', 'registerNumberSetting', 'registerBooleanSetting']) {
    plugin.settings[method] = async (setting: any) => { registered.set(setting.id, setting); };
  }
  await registerPluginSettings(plugin);
  assert.equal(registered.get(SETTING_IDS.TRANSCRIPTION_BASE_URL).defaultValue, 'https://api.deepgram.com');
  assert.equal(registered.get(SETTING_IDS.TRANSCRIPTION_API_KEY).defaultValue, '');
});

function remFixture() {
  const rems = new Map<string, any>();
  const local = new Map<string, any>();
  const synced = new Map<string, any>();
  let created = 0;
  const make = (id: string, text: any[] = [], parent?: string) => {
    const rem: any = {
      _id: id, text, parent, children: [] as string[],
      setText: async (text: any[]) => { rem.text = text; },
      setIsCode: async (value: boolean) => { rem.code = value; },
      getParentRem: async () => rems.get(rem.parent),
      getChildrenRem: async () => rem.children.map((id: string) => rems.get(id)),
      getSources: async () => [],
      visibleSiblingRem: async () => rems.get(rem.parent)?.getChildrenRem() || [],
      setParent: async (parent: string, position = 0) => {
        const previous = rems.get(rem.parent);
        if (previous) previous.children = previous.children.filter((id: string) => id !== rem._id);
        rem.parent = parent; rems.get(parent).children.splice(position, 0, rem._id);
      },
      expand: async () => {},
      remove: async () => { rems.delete(id); },
    };
    rems.set(id, rem);
    if (parent) rems.get(parent).children.push(id);
    return rem;
  };
  make('parent');
  make('audio', [{ i: 'a', url: fixture().audioUrl }], 'parent');
  make('command', ['Notes typed while the API was running.'], 'parent');
  const plugin: any = {
    focus: { getFocusedRem: async () => rems.get('command'), getFocusedPortal: async () => undefined },
    rem: { findOne: async (id: string) => rems.get(id), createRem: async () => make(`new${++created}`) },
    storage: {
      setLocal: async (key: string, value: any) => { local.set(key, structuredClone(value)); },
      getLocal: async (key: string) => structuredClone(local.get(key)),
      setSynced: async (key: string, value: any) => { synced.set(key, structuredClone(value)); },
      getSynced: async (key: string) => structuredClone(synced.get(key)),
    },
  };
  return { plugin, rems, local, synced, make };
}

test('slash command resolves current or immediately previous audio, including portal order', async () => {
  const { plugin, rems, make } = remFixture();
  assert.deepEqual(await resolveTranscriptSource(plugin), {
    sourceRemId: 'audio', targetRemId: 'command', audioUrl: fixture().audioUrl,
  });
  plugin.focus.getFocusedPortal = async () => ({ _id: 'portal' });
  assert.equal((await resolveTranscriptSource(plugin)).sourceRemId, 'audio');
  plugin.focus.getFocusedRem = async () => rems.get('audio');
  assert.equal((await resolveTranscriptSource(plugin)).targetRemId, 'audio');
  make('other', ['not audio'], 'parent');
  plugin.focus.getFocusedRem = async () => rems.get('other');
  await assert.rejects(resolveTranscriptSource(plugin), /không chứa audio/);
  rems.get('audio').backText = [{ i: 'a', url: 'https://files.example/second.wav' }];
  plugin.focus.getFocusedRem = async () => rems.get('audio');
  await assert.rejects(resolveTranscriptSource(plugin), /nhiều audio/);
});

test('recording child: indented blank Rem resolves its audio parent instead of requiring a previous sibling', async () => {
  const { plugin, rems } = remFixture();
  await rems.get('command').setParent('audio');
  const source = await resolveTranscriptSource(plugin);
  assert.equal(source.sourceRemId, 'audio');
  assert.equal(source.targetRemId, 'command');
});

test('empty or self-excluding visible siblings fall back to ordered parent children', async () => {
  for (const visibleResult of [[], ['audio']]) {
    const { plugin, rems } = remFixture();
    plugin.focus.getFocusedPortal = async () => ({ _id: 'parent' });
    rems.get('command').visibleSiblingRem = async () => visibleResult.map(id => rems.get(id));
    // getChildrenRem may return a different order; parent.children is the SDK's ordered list.
    rems.get('parent').getChildrenRem = async () => [rems.get('command'), rems.get('audio')];
    assert.equal((await resolveTranscriptSource(plugin)).sourceRemId, 'audio');
  }
});

test('a newly created command Rem can use SDK sibling position before parent children contain it', async () => {
  const { plugin, rems } = remFixture();
  rems.get('parent').children = ['audio'];
  rems.get('command').positionAmongstSiblings = async () => 1;
  assert.equal((await resolveTranscriptSource(plugin)).sourceRemId, 'audio');
});

test('self-excluding portal siblings use visible position instead of selecting an unrelated natural sibling', async () => {
  const { plugin, rems, make } = remFixture();
  const portalAudio = make('portal-audio', [{ i: 'a', url: 'https://files.example/portal.wav' }]);
  plugin.focus.getFocusedPortal = async () => ({ _id: 'portal' });
  rems.get('command').visibleSiblingRem = async () => [portalAudio, rems.get('audio')];
  rems.get('command').positionAmongstVisibleSiblings = async () => 1;
  assert.equal((await resolveTranscriptSource(plugin)).sourceRemId, 'portal-audio');
});

test('audio clip containers resolve their player child and file reference', async () => {
  const { plugin, rems, make } = remFixture();
  rems.get('audio').text = ['Audio Clip: December 29th 2026'];
  make('player', [{ i: 'a', url: fixture().audioUrl }], 'audio');
  assert.equal((await resolveTranscriptSource(plugin)).sourceRemId, 'player');
  rems.get('audio').children = [];
  rems.get('audio').text = [{ i: 'q', _id: 'player' }];
  assert.equal((await resolveTranscriptSource(plugin)).sourceRemId, 'player');
  // Blank child under the clip title; its parent points to the recording's file.
  await rems.get('command').setParent('audio');
  assert.equal((await resolveTranscriptSource(plugin)).sourceRemId, 'player');
});

test('uploaded-file powerup is accepted for audio MIME or an audio filename, and supports saving', async () => {
  const { plugin, rems } = remFixture();
  const audio = rems.get('audio');
  audio.text = ['Audio Clip: uploaded file'];
  audio.hasPowerup = async (code: string) => code === 'f';
  const properties: Record<string, string> = { Type: 'audio/webm', Name: 'recording.webm', URL: fixture().audioUrl };
  audio.getPowerupProperty = async (_: string, key: string) => properties[key];
  assert.deepEqual(await readRemAudioUrls(audio), [fixture().audioUrl]);
  assert.equal((await resolveTranscriptSource(plugin)).sourceRemId, 'audio');
  assert.ok(await saveTranscriptToRem(plugin, fixture()));
  properties.Type = 'application/pdf'; properties.Name = 'document.pdf'; properties.URL = 'https://files.example/document.pdf';
  assert.deepEqual(await readRemAudioUrls(audio), []);
  // Non-extension display name with empty type still resolves when URL has an audio extension.
  properties.Type = ''; properties.Name = '2 Min Recording'; properties.URL = 'https://remnote-user-data.s3.amazonaws.com/clip-123.mp3';
  assert.deepEqual(await readRemAudioUrls(audio), ['https://remnote-user-data.s3.amazonaws.com/clip-123.mp3']);
});

test('native RemNote Audio Recording powerup (au/a) resolves S3 keys from Sources and validates on save', async () => {
  const { plugin, rems, make } = remFixture();
  const clip = rems.get('audio');
  clip.text = ['Audio Clip: December 29th 2026, 20:16:50 '];
  const recording = make('recording-au', ['Audio Clip: December 29th 2026, 20:16:50']);
  let rawSlotA = JSON.stringify(['sample-recording-key_123.mp3']);
  recording.hasPowerup = async (code: string) => code === 'au' || code === 'o';
  recording.getPowerupProperty = async (code: string, slot: string) => (code === 'au' && slot === 'a' ? rawSlotA : '');
  clip.getSources = async () => [recording];

  const expectedUrl = 'https://remnote-user-data.s3.amazonaws.com/sample-recording-key_123.mp3';
  // Works from the blank Rem below the Audio Clip...
  const below = await resolveTranscriptSource(plugin);
  assert.deepEqual(below, { sourceRemId: 'recording-au', targetRemId: 'command', audioUrl: expectedUrl });
  // ...and directly from the Audio Clip Rem itself (when it is the first child with no previous sibling).
  plugin.focus.getFocusedRem = async () => clip;
  const onClip = await resolveTranscriptSource(plugin);
  assert.deepEqual(onClip, { sourceRemId: 'recording-au', targetRemId: 'audio', audioUrl: expectedUrl });
  // Saving transcript verifies against the same `au` powerup URL.
  assert.ok(await saveTranscriptToRem(plugin, { ...fixture(), ...below }));

  // Full URLs are kept intact; path-traversal keys are rejected; multiple recordings fail as ambiguous.
  rawSlotA = JSON.stringify(['https://cdn.example/recording.mp3']);
  assert.deepEqual(await readRemAudioUrls(recording), ['https://cdn.example/recording.mp3']);
  rawSlotA = JSON.stringify(['../escape.mp3']);
  assert.deepEqual(await readRemAudioUrls(recording), []);
  rawSlotA = JSON.stringify(['part1.mp3', 'part2.mp3']);
  await assert.rejects(resolveTranscriptSource(plugin), /nhiều audio/);
});

test('source-list Audio Clip resolves its attached recording without inline audio or hierarchy children', async () => {
  const { plugin, rems, make } = remFixture();
  const clip = rems.get('audio');
  clip.text = ['Audio Clip: uploaded recording'];
  assert.equal(clip.children.length, 0);
  const file = make('recording-source', ['25 Sec Recording']);
  file.hasPowerup = async (code: string) => code === 'f';
  file.getPowerupProperty = async (_: string, slot: string) => ({
    Type: 'audio/webm', Name: 'recording.webm', URL: fixture().audioUrl,
  }[slot] || '');
  clip.getSources = async () => [file];
  const diagnostics = { error: '', inspected: [] } as Parameters<typeof resolveTranscriptSource>[1];
  const source = await resolveTranscriptSource(plugin, diagnostics);
  assert.equal(source.sourceRemId, 'recording-source');
  assert.equal(source.targetRemId, 'command');
  assert.equal(source.audioUrl, fixture().audioUrl);
  const clipDiagnostic = diagnostics!.inspected.find(rem => rem.remId === 'audio');
  assert.equal(clipDiagnostic?.sourceCount, 1);
  assert.deepEqual(clipDiagnostic?.sourceRemIds, ['recording-source']);
  assert.ok(!JSON.stringify(diagnostics).includes(fixture().audioUrl));
  assert.ok(await saveTranscriptToRem(plugin, { ...fixture(), ...source }));
  // A command on the title itself or inside its blank child addresses the same source.
  plugin.focus.getFocusedRem = async () => clip;
  assert.equal((await resolveTranscriptSource(plugin)).sourceRemId, file._id);
  await rems.get('command').setParent('audio');
  plugin.focus.getFocusedRem = async () => rems.get('command');
  assert.equal((await resolveTranscriptSource(plugin)).sourceRemId, file._id);
});

test('source traversal ignores non-audio sources, handles cycles and refuses multiple audio attachments', async () => {
  const { plugin, rems, make } = remFixture();
  const clip = rems.get('audio');
  clip.text = ['Audio Clip'];
  const pdf = make('pdf-source', ['Lecture slides']);
  pdf.hasPowerup = async () => true;
  pdf.getPowerupProperty = async (_: string, slot: string) => ({ Type: 'application/pdf', Name: 'slides.pdf', URL: 'https://files.example/slides.pdf' }[slot] || '');
  const recording = make('recording-source', [{ i: 'a', url: fixture().audioUrl }]);
  clip.getSources = async () => [clip, pdf, recording];
  assert.equal((await resolveTranscriptSource(plugin)).sourceRemId, recording._id);
  const other = make('other-recording-source', [{ i: 'a', url: 'https://files.example/other.webm' }]);
  clip.getSources = async () => [recording, other];
  await assert.rejects(resolveTranscriptSource(plugin), /nhiều audio/);
});

test('a document-level audio Source cannot override the immediately preceding Audio Clip', async () => {
  const { plugin, rems, make } = remFixture();
  const unrelated = make('document-recording', [{ i: 'a', url: 'https://files.example/document-recording.wav' }]);
  rems.get('parent').getSources = async () => [unrelated];
  const source = await resolveTranscriptSource(plugin);
  assert.equal(source.sourceRemId, 'audio');
  assert.equal(source.audioUrl, fixture().audioUrl);
});

test('a failed Sources lookup is shown in diagnostics and does not hide an available inline player child', async () => {
  const { plugin, rems, make } = remFixture();
  const clip = rems.get('audio');
  clip.text = ['Audio Clip'];
  clip.getSources = async () => { throw new Error('SDK source lookup failed'); };
  make('player', [{ i: 'a', url: fixture().audioUrl }], 'audio');
  const diagnostics = { error: '', inspected: [] } as Parameters<typeof resolveTranscriptSource>[1];
  assert.equal((await resolveTranscriptSource(plugin, diagnostics)).sourceRemId, 'player');
  assert.equal(diagnostics!.inspected.find(rem => rem.remId === 'audio')?.sourceLookupFailed, true);
});

test('editor selection wins over stale focus and an unrelated parent document does not supply another recording', async () => {
  const { plugin, rems, make } = remFixture();
  plugin.editor = { getSelection: async () => ({ type: 'Text', remId: 'command' }) };
  plugin.focus.getFocusedRem = async () => rems.get('parent');
  assert.equal((await resolveTranscriptSource(plugin)).sourceRemId, 'audio');
  make('first-child', [], 'parent');
  rems.get('parent').children = ['first-child', 'audio', 'command'];
  plugin.editor.getSelection = async () => ({ type: 'Text', remId: 'first-child' });
  await assert.rejects(resolveTranscriptSource(plugin), /Chưa xác định/);
});

test('ambiguous container with two recordings fails instead of silently choosing one', async () => {
  const { plugin, rems, make } = remFixture();
  rems.get('audio').text = ['Audio clips'];
  make('clip-one', [{ i: 'a', url: fixture().audioUrl }], 'audio');
  make('clip-two', [{ i: 'a', url: 'https://files.example/other.wav' }], 'audio');
  await assert.rejects(resolveTranscriptSource(plugin), /nhiều audio/);
});

test('failed command opens structural diagnostics without storing note text or file URLs in them', async () => {
  const { plugin, rems } = remFixture();
  rems.get('parent').children = ['command', 'audio'];
  const values = new Map<string, any>();
  let opened = false;
  plugin.storage.setSession = async (key: string, value: any) => { values.set(key, value); };
  plugin.window = { openWidgetInRightSidebar: async () => { opened = true; } };
  plugin.app = { toast: async () => {} };
  await openTranscriptCommand(plugin, 'transcribe');
  assert.equal(opened, true);
  const diagnostics = values.get(TRANSCRIPT_RESOLUTION_KEY);
  assert.equal(diagnostics.focusedRemId, 'command');
  assert.ok(diagnostics.error);
  assert.ok(!JSON.stringify(diagnostics).includes(fixture().audioUrl));
  assert.ok(!JSON.stringify(diagnostics).includes('Notes typed'));
});

test('insertion preserves user notes, inserts immediately below command, and is idempotent', async () => {
  const { plugin, rems } = remFixture();
  const record = fixture();
  const id = await saveTranscriptToRem(plugin, record);
  assert.deepEqual(rems.get('parent').children, ['audio', 'command', id]);
  assert.deepEqual(rems.get('command').text, ['Notes typed while the API was running.']);
  assert.equal(rems.get(rems.get(id).children[0]).text[0], record.text);
  const codeRem = rems.get(record.savedDataRemId!);
  assert.equal(codeRem.code, true);
  assert.deepEqual(parseSavedTranscript(codeRem.text[0]).text, record.text);
  assert.equal(record.saveFormat, 2);
  const count = rems.size;
  assert.equal(await saveTranscriptToRem(plugin, record), id);
  assert.equal(rems.size, count);
  rems.get('audio').text = [];
  await assert.rejects(saveTranscriptToRem(plugin, record), /đã bị xóa hoặc thay đổi/);
});

test('retry completes a partially written transcript without duplicating its header or earlier chunks', async () => {
  const { plugin, rems, local } = remFixture();
  const record = fixture();
  record.chunks.push({ start: 4, end: 8, text: 'Second chunk.' });
  const create = plugin.rem.createRem;
  let calls = 0;
  plugin.rem.createRem = async () => { if (++calls === 3) return undefined; return create(); };
  await assert.rejects(saveTranscriptToRem(plugin, record), /Không tạo được Rem/);
  const partial = local.get(transcriptStorageKey('audio'));
  assert.ok(partial.savedTextRemId);
  plugin.rem.createRem = create;
  const id = await saveTranscriptToRem(plugin, partial);
  assert.equal(rems.get(id).children.length, 2);
  assert.equal(rems.get('parent').children.length, 3);
});

test('portable JSON roundtrips real alignment and excludes credentials, API configuration and checkpoints', () => {
  const record = { ...fixture(), words: [{ text: 'Hello.', start: .1, end: .5 }],
    apiKey: 'private-secret', transcriptionConfig: 'https://private-endpoint.example', savedRemId: 'local-header' };
  const json = serializeTranscript(record);
  assert.ok(!json.includes('private-'));
  assert.ok(!json.includes('local-header'));
  const restored = parseSavedTranscript(json);
  assert.deepEqual(restored.words, record.words);
  assert.equal(restored.text, record.text);
  assert.equal(restored.complete, true);
  assert.throws(() => parseSavedTranscript(json.replace('"version": 1', '"version": 999')), /không hợp lệ/);
  assert.throws(() => parseSavedTranscript(json.replace('"start": 0.1', '"start": -1')), /Timestamp/);
  assert.throws(() => parseSavedTranscript('alert("must never execute")'), /JSON/);
});

test('another browser restores synced code after its local cache is cleared, even when the header moves', async () => {
  const { plugin, rems, local, make } = remFixture();
  const record = fixture();
  record.words = [{ text: 'Please', start: .1, end: .5 }];
  const id = await saveTranscriptToRem(plugin, record);
  make('other-document');
  await rems.get(id).setParent('other-document');
  local.clear();
  const restored = await loadSyncedTranscript(plugin, fixture());
  assert.deepEqual(restored?.words, record.words);
  assert.equal(restored?.savedRemId, id);
  assert.equal(restored?.savedTextRemId, record.savedTextRemId);
  assert.deepEqual(buildDictationExercises(restored!, 'cloze')[0].start, .1);
  const count = rems.size;
  await saveTranscriptToRem(plugin, restored!);
  assert.equal(rems.size, count);
});

test('nearby code works without an index; missing/corrupt indexed data and changed audio fail without an ASR call', async () => {
  const { plugin, rems, local, synced } = remFixture();
  const record = fixture();
  await saveTranscriptToRem(plugin, record);
  synced.clear(); local.clear();
  assert.equal((await loadSyncedTranscript(plugin, fixture()))?.text, record.text);
  synced.set(transcriptSyncedKey('audio'), record.savedDataRemId);
  await assert.rejects(loadSyncedTranscript(plugin, { ...fixture(), audioUrl: 'https://files.example/replaced.wav' }), /Audio đã thay đổi/);
  const code = rems.get(record.savedDataRemId!);
  code.text = ['corrupted'];
  await assert.rejects(loadSyncedTranscript(plugin, fixture()), /đã thay đổi/);
  rems.delete(record.savedDataRemId!);
  await assert.rejects(loadSyncedTranscript(plugin, fixture()), /đồng bộ/);
});

test('dictation command on the code block or readable transcript opens saved data without an API key', async () => {
  const { plugin, rems, local } = remFixture();
  const record = fixture();
  await saveTranscriptToRem(plugin, record);
  const session = new Map<string, any>();
  plugin.storage.setSession = async (key: string, value: any) => { session.set(key, value); };
  let opened = 0;
  plugin.window = { openWidgetInRightSidebar: async () => { opened++; } };
  plugin.app = { toast: async () => {} };
  for (const id of [record.savedDataRemId, record.savedTextRemId, record.savedRemId]) {
    local.clear();
    plugin.focus.getFocusedRem = async () => rems.get(id!);
    await openTranscriptCommand(plugin, 'practice');
    assert.equal(local.get(transcriptStorageKey('audio'))?.text, record.text);
    assert.equal(session.get(TRANSCRIPT_RESOLUTION_KEY), null);
  }
  assert.equal(opened, 3);
});

test('sidebar cursor reload switches between multiple audios on one page even after iframe click blurs focus', async () => {
  const { plugin, rems, local, make } = remFixture();
  const audio2 = make('audio-2', [{ i: 'a', url: 'https://files.example/second.wav' }], 'parent');
  const cmd2 = make('command-2', [''], 'parent');
  const record1 = fixture();
  await saveTranscriptToRem(plugin, record1);
  const record2: TranscriptRecord = {
    version: 1, sourceRemId: audio2._id, targetRemId: cmd2._id, audioUrl: 'https://files.example/second.wav',
    duration: 24.5, text: 'Number four. Look at the picture.',
    chunks: [{ start: 0, end: 24.5, text: 'Number four. Look at the picture.' }], complete: true, updatedAt: 2,
  };
  await saveTranscriptToRem(plugin, record2);

  const session = new Map<string, any>();
  plugin.storage.setSession = async (key: string, value: any) => { session.set(key, value); };
  plugin.storage.getSession = async (key: string) => session.get(key);
  let opened = 0;
  plugin.window = { openWidgetInRightSidebar: async () => { opened++; } };
  plugin.app = { toast: async () => {} };

  // User clicks on the second Transcript header in the editor; index listener remembers cursor Rem.
  plugin.focus.getFocusedRem = async () => rems.get(record2.savedRemId!);
  assert.equal(await rememberActiveCursorRem(plugin), record2.savedRemId);
  assert.equal(session.get(TRANSCRIPT_ACTIVE_CURSOR_KEY)?.remId, record2.savedRemId);

  // Clicking the sidebar button can clear live editor selection/focus; saved cursor must not be clobbered.
  plugin.focus.getFocusedRem = async () => undefined;
  assert.equal(await rememberActiveCursorRem(plugin), undefined);
  assert.equal(session.get(TRANSCRIPT_ACTIVE_CURSOR_KEY)?.remId, record2.savedRemId);

  local.clear();
  await openTranscriptCommand(plugin, 'practice', { useSavedCursorFallback: true, openSidebar: false });
  assert.equal(opened, 0);
  assert.equal(session.get(TRANSCRIPT_RESOLUTION_KEY), null);
  assert.equal(session.get(TRANSCRIPT_REQUEST_KEY)?.sourceRemId, 'audio-2');
  assert.equal(local.get(transcriptStorageKey('audio-2'))?.text, record2.text);

  // Moving cursor onto Audio Clip 1 directly also switches back to Audio Clip 1 without calling openSidebar.
  plugin.focus.getFocusedRem = async () => rems.get('audio');
  await rememberActiveCursorRem(plugin);
  plugin.focus.getFocusedRem = async () => undefined;
  await openTranscriptCommand(plugin, 'practice', { useSavedCursorFallback: true, openSidebar: false });
  assert.equal(opened, 0);
  assert.equal(session.get(TRANSCRIPT_RESOLUTION_KEY), null);
  assert.equal(session.get(TRANSCRIPT_REQUEST_KEY)?.sourceRemId, 'audio');
});

test('alignment edits update the existing code block and readable Rem without adding duplicates', async () => {
  const { plugin, rems, local } = remFixture();
  const record = fixture();
  await saveTranscriptToRem(plugin, record);
  local.clear();
  const restored = (await loadSyncedTranscript(plugin, fixture()))!;
  const count = rems.size;
  restored.words = [{ text: 'Corrected.', start: .2, end: .8 }];
  restored.saveComplete = false;
  await saveTranscriptToRem(plugin, restored);
  assert.equal(rems.size, count);
  assert.deepEqual(parseSavedTranscript(rems.get(restored.savedDataRemId!).text[0]).words, restored.words);
  assert.equal(formatDictationTime(.3), '00:00.3');
  assert.equal(formatDictationTime(62.75), '01:02.7');
});

test('retry after a synced-pointer write failure keeps the already-created code block', async () => {
  const { plugin, rems, local } = remFixture();
  const setSynced = plugin.storage.setSynced;
  plugin.storage.setSynced = async () => { throw new Error('sync unavailable'); };
  await assert.rejects(saveTranscriptToRem(plugin, fixture()), /sync unavailable/);
  const checkpoint = local.get(transcriptStorageKey('audio'));
  assert.ok(checkpoint.savedDataRemId);
  const count = rems.size;
  plugin.storage.setSynced = setSynced;
  await saveTranscriptToRem(plugin, checkpoint);
  assert.equal(rems.size, count);
});

test('one exercise per sentence: gaps never shorten playback to the hidden word', () => {
  const record = fixture();
  record.words = [
    { text: 'Please', start: .1, end: .5 }, { text: 'open', start: .6, end: 1 },
    { text: 'it.', start: 1.1, end: 1.5 }, { text: 'Thanks!', start: 2, end: 2.5 },
  ];
  const gaps = buildDictationExercises(record, 'cloze');
  assert.equal(gaps.length, 2);
  assert.deepEqual(gaps[0].context, ['Please', 'open', 'it.']);
  assert.deepEqual([gaps[0].start, gaps[0].end], [.1, 1.5]);
  assert.equal(gaps[0].blanks.length, 1);
  const phrases = buildDictationExercises(record, 'cloze', 3);
  assert.equal(phrases.length, 2);
  assert.deepEqual([phrases[0].start, phrases[0].end], [.1, 1.5]);
  const sentences = buildDictationExercises(record, 'sentence');
  assert.equal(sentences.length, 2);
  assert.deepEqual([sentences[0].blanks[0].start, sentences[0].blanks[0].end, sentences[0].start, sentences[0].end], [0, 3, .1, 1.5]);
  // Ctrl/Cmd+Space resolves exact per-word timing for the active blank without shortening sentence bounds.
  assert.deepEqual(getBlankWordTiming(sentences[0], 0), { text: 'Please', start: .1, end: .5 });
  assert.deepEqual(getBlankWordTiming(sentences[0], 1), { text: 'open', start: .6, end: 1 });
  assert.deepEqual(getBlankWordTiming(sentences[0], 2), { text: 'it.', start: 1.1, end: 1.5 });
  const gapWord = getBlankWordTiming(gaps[0], 0);
  assert.ok(gapWord);
  assert.equal(gapWord.text, gaps[0].context[gaps[0].blanks[0].start]);
  assert.equal(getBlankWordTiming(buildDictationExercises(fixture(), 'cloze')[0], 0), undefined);
});

test('study vocabulary contains exactly 2000 distinct headwords/phrases with inflection aliases', () => {
  assert.equal(IELTS_STUDY_ENTRY_COUNT, 2000);
  assert.equal(IELTS_VOCABULARY_FAMILIES.length, 1800);
  assert.equal(IELTS_VOCABULARY_FAMILIES.filter(entry => entry[2] === 'academic').length, 957);
  assert.equal(IELTS_STUDY_PHRASES.length, 200);
  assert.equal(new Set([...IELTS_VOCABULARY_FAMILIES.map(entry => entry[0]), ...IELTS_STUDY_PHRASES]).size, 2000);
  assert.ok(IELTS_VOCABULARY_FAMILIES.some(([, forms]) => forms.includes('absorbed')));
  assert.ok(!IELTS_VOCABULARY_FAMILIES.some(([word]) => word === 'the'));
});

test('IELTS phrase matching uses inflections, skips isolated grammar words and selects disjoint gaps', () => {
  const words = 'Researchers conducted research on climate change in the city.'.split(' ');
  const gaps = selectVocabularyGaps(words, 3, 2, 42);
  assert.deepEqual(gaps.map(gap => gap.term).sort(), ['climate change', 'conduct research']);
  assert.ok(gaps.every(gap => gap.source === 'phrase'));
  assert.ok(gaps[0].end <= gaps[1].start);
  for (const gap of selectVocabularyGaps(words, 1, 3, 42)) {
    assert.ok(!['in', 'the', 'on'].includes(words[gap.start]));
    assert.equal(gap.end - gap.start, 1);
  }
});

test('random gaps vary between seeds, remain stable during typing and fall back to content words', () => {
  const words = ['abdominal', 'absorb', 'absorption', 'accelerate', 'acceleration', 'accessory', 'accumulate', 'accuracy'];
  assert.deepEqual(selectVocabularyGaps(words, 1, 2, 99), selectVocabularyGaps(words, 1, 2, 99));
  const variants = new Set(Array.from({ length: 30 }, (_, seed) => JSON.stringify(selectVocabularyGaps(words, 1, 2, seed * 987123))));
  assert.ok(variants.size > 3);
  const fallback = selectVocabularyGaps(['the', 'xylophonist', 'in', 'a', 'glockenspiel'], 1, 1, 2);
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].source, 'fallback');
  assert.ok([1, 4].includes(fallback[0].start));
});

test('sentence playback includes an internal pause and long clauses up to their final punctuation', () => {
  const record = fixture();
  record.duration = 20;
  record.words = Array.from({ length: 46 }, (_, index) => ({ text: index === 45 ? 'evidence.' : 'analysis',
    start: index * .2 + (index >= 10 ? 2 : 0), end: index * .2 + .1 + (index >= 10 ? 2 : 0) }));
  const exercises = buildDictationExercises(record, 'cloze', 1, { seed: 5 });
  assert.equal(exercises.length, 1);
  assert.equal(exercises[0].context.length, 46);
  assert.deepEqual([exercises[0].start, exercises[0].end], [0, 11.1]);
});

test('failed ASR checkpoints can resume without paying again for completed chunks', async t => {
  const duration = 221;
  const length = duration * ASR_SAMPLE_RATE;
  const samples = new Float32Array(length);
  const buffer: any = { duration, length, sampleRate: ASR_SAMPLE_RATE, numberOfChannels: 1, getChannelData: () => samples };
  t.mock.method(globalThis, 'fetch', async (_url: any, options: any) => {
    if (!options?.method) {
      assert.equal(options?.headers, undefined);
      return new Response(new Uint8Array([1]));
    }
    calls++;
    if (calls === 2) return new Response('', { status: 503 });
    const chunkDuration = (options.body.size - 44) / (ASR_SAMPLE_RATE * 2);
    return Response.json(deepgramResponse(`Chunk ${calls}.`, chunkDuration));
  });
  const OldAudio = (globalThis as any).AudioContext;
  const OldOffline = (globalThis as any).OfflineAudioContext;
  (globalThis as any).AudioContext = class { decodeAudioData = async () => buffer; close = async () => {}; };
  (globalThis as any).OfflineAudioContext = class {
    destination = {}; createBuffer = () => buffer;
    createBufferSource = () => ({ connect() {}, start() {} });
    startRendering = async () => buffer;
  };
  t.after(() => { (globalThis as any).AudioContext = OldAudio; (globalThis as any).OfflineAudioContext = OldOffline; });
  let calls = 0;
  let checkpoint: TranscriptRecord | null = null;
  const options = {
    source: fixture(), apiKey: 'test-key', baseUrl: 'https://api.deepgram.com', signal: new AbortController().signal,
    onProgress() {}, onCheckpoint: async (r: TranscriptRecord) => { checkpoint = structuredClone(r); },
  };
  await assert.rejects(transcribeAudio(options), /503/);
  assert.equal((checkpoint as TranscriptRecord | null)?.chunks.length, 1);
  assert.deepEqual((checkpoint as TranscriptRecord | null)?.words, [{ text: 'Chunk 1.', start: .1, end: .5 }]);
  const record = await transcribeAudio({ ...options, previous: checkpoint });
  assert.equal(calls, 4); // 1 success + 1 failure + 2 remaining successes.
  assert.equal(record.complete, true);
  assert.deepEqual(record.chunks.map(c => c.start), [0, 110, 220]);
  assert.match(record.text, /^Chunk 1\./);
  assert.equal(record.provider, 'deepgram');
  assert.deepEqual(record.words?.map(w => [w.start, w.end]), [[.1, .5], [110.1, 110.5], [220.1, 220.5]]);
  assert.deepEqual(record.segments?.map(s => s.start), [.1, 110.1, 220.1]);
  assert.deepEqual(buildDictationUnits(record, 'word').map(u => u.start), [.1, 110.1, 220.1]);
  const before = calls;
  await transcribeAudio({ ...options, previous: record, language: 'vi' });
  assert.equal(calls, before + 3, 'changing language starts a fresh job');
  await transcribeAudio({ ...options, previous: { ...record, provider: undefined } });
  assert.equal(calls, before + 6, 'legacy ASR chunks never mix with Deepgram');
  await transcribeAudio({ ...options, previous: record, file: new Blob(['replacement']) });
  assert.equal(calls, before + 9, 'replacement file does not reuse another recording alignment');
});

test('dictation retains accents, tolerates case/punctuation, and counts missing/extra words', () => {
  assert.equal(normalizeDictation('  ĐỪNG, mở cửa! '), 'đừng mở cửa');
  assert.equal(scoreDictation('ĐỪNG mở cửa.', 'Đừng mở cửa!').correct, true);
  assert.equal(scoreDictation('Dung mo cua', 'Đừng mở cửa').correct, false);
  assert.equal(scoreDictation('open window', 'open the window').errors, 1);
  assert.equal(scoreDictation('open the big window', 'open the window').errors, 1);
});

test('legacy transcript text never invents timings; aligned words support phrase and sentence ranges', () => {
  const record = fixture();
  const words = buildDictationUnits(record, 'word');
  assert.equal(words[0].text, 'Please');
  assert.deepEqual([words[0].start, words[0].end, words[0].timing], [0, 8, 'chunk']);
  assert.equal(buildDictationUnits(record, 'sentence').length, 2);
  record.words = [
    { text: 'Please', start: .1, end: .5 }, { text: 'open', start: .6, end: 1 },
    { text: 'it.', start: 1.1, end: 1.5 }, { text: 'Thanks!', start: 2, end: 2.5 },
  ];
  const phrases = buildDictationUnits(record, 'phrase', 2);
  assert.deepEqual([phrases[0].text, phrases[0].start, phrases[0].end, phrases[0].timing], ['Please open', .1, 1, 'word']);
  assert.equal(buildDictationUnits(record, 'sentence')[0].text, 'Please open it.');
});

test('alignment import rejects invalid/out-of-range/overlapping times and accepts nested WhisperX words', () => {
  const parsed = parseTimestampJson(JSON.stringify({ segments: [{ text: 'Hello.', start: .1, end: 1, words: [{ word: 'Hello.', start: .1, end: .8 }] }] }), 8);
  assert.deepEqual(parsed.words, [{ text: 'Hello.', start: .1, end: .8 }]);
  for (const words of [[{ word: 'X', start: -1, end: 1 }], [{ word: 'X', start: 1, end: 9 }],
    [{ word: 'X', start: 1, end: 2 }, { word: 'Y', start: 1.5, end: 3 }]]) {
    assert.throws(() => parseTimestampJson(JSON.stringify({ words }), 8), /Timestamp/);
  }
  assert.throws(() => parseTimestampJson('{"words":[]}', 8));
});

test('practice renders accessible controls without showing answers before checking', () => {
  const academicRecord: TranscriptRecord = {
    ...fixture(),
    text: 'Researchers absorb information quickly. Thank you!',
    chunks: [{ start: 0, end: 8, text: 'Researchers absorb information quickly. Thank you!' }],
  };
  const html = renderToStaticMarkup(React.createElement(DictationPractice, {
    record: academicRecord, audioUrl: academicRecord.audioUrl, onAlignmentChange: async () => {},
  }));
  assert.ok(html.includes('Luyện dictation'));
  assert.ok(html.includes('at-answer'));
  assert.ok(!html.includes('Researchers absorb information'));
  assert.ok(html.includes('110 giây'));
  assert.ok(html.includes('Tự phát audio trong câu'));
  assert.ok(html.includes('Bỏ qua câu thường'));
  assert.ok(html.includes('F2: nghe lại cả câu · Ctrl/⌘ + Space: nghe lại từ ở ô trống'));
  assert.ok(html.includes('class="at-autoplay-btn" aria-pressed="true" title="Tự động phát audio'));
  assert.ok(html.includes('class="at-autoplay-btn" aria-pressed="true" title="Bỏ qua câu thường'));
  assert.ok(html.includes('957 / 2.000 mục'));
  assert.ok(html.includes('aria-pressed="true">NAWL 1.2'));
  assert.ok(html.includes('aria-pressed="false">NGSL 1.2'));
  assert.ok(html.includes('aria-pressed="false">Cụm luyện'));
  assert.ok(html.includes('957'));
  assert.ok(html.includes('843'));
  assert.ok(html.includes('200'));
  assert.ok(html.includes('https://www.newgeneralservicelist.com/new-academic-word-list'));
  assert.ok(html.includes('https://www.newgeneralservicelist.com/new-general-service-list'));
  assert.ok(html.includes('https://creativecommons.org/licenses/by-sa/4.0/'));
  assert.ok(html.includes('Charles Browne, Brent Culligan và Joseph Phillips'));

  // When no sentence matches the default NAWL 1.2 set, skip-plain guidance stays visible with toggles intact.
  const emptyHtml = renderToStaticMarkup(React.createElement(DictationPractice, {
    record: fixture(), audioUrl: fixture().audioUrl, onAlignmentChange: async () => {},
  }));
  assert.ok(emptyHtml.includes('Không có câu nào khớp'));
  assert.ok(emptyHtml.includes('Bỏ qua câu thường'));
  assert.ok(!emptyHtml.includes('Please open the window'));
});

test('vocabulary source filters isolate NAWL 1.2, NGSL 1.2, and curated phrases accurately', () => {
  assert.deepEqual(IELTS_VOCABULARY_SOURCE_COUNTS, { academic: 957, general: 843, phrase: 200 });
  const words = 'Researchers conducted research on climate change to absorb information in the city.'.split(' ');
  const phraseOnly = selectVocabularyGaps(words, 3, 2, 7, ['phrase']);
  assert.ok(phraseOnly.length > 0);
  assert.ok(phraseOnly.every(gap => gap.source === 'phrase'));

  const academicOnly = selectVocabularyGaps(words, 3, 2, 7, ['academic']);
  assert.ok(academicOnly.length > 0);
  assert.ok(academicOnly.every(gap => gap.source === 'academic'));

  const generalOnly = selectVocabularyGaps(words, 3, 2, 7, ['general']);
  assert.ok(generalOnly.length > 0);
  assert.ok(generalOnly.every(gap => gap.source === 'general'));

  const record = fixture();
  record.duration = 6;
  record.words = words.map((text, idx) => ({ text, start: idx * .4, end: idx * .4 + .3 }));
  const exercises = buildDictationExercises(record, 'cloze', 3, { seed: 7, maxBlanks: 2, vocabSources: ['academic'] });
  assert.equal(exercises.length, 1);
  assert.ok(exercises[0].blanks.length > 0);
  assert.ok(exercises[0].blanks.every(gap => gap.source === 'academic'));

  // skipPlain omits sentences with no match in the selected vocabulary set instead of creating fallback blanks.
  assert.deepEqual(selectVocabularyGaps(['Number', 'four.'], 3, 2, 7, ['academic'], false), []);
  const multiRecord = fixture();
  multiRecord.duration = 12;
  multiRecord.words = [
    { text: 'Number', start: .1, end: .4 },
    { text: 'four.', start: .5, end: .9 },
    { text: 'Researchers', start: 1.2, end: 1.8 },
    { text: 'conducted', start: 1.9, end: 2.4 },
    { text: 'research', start: 2.5, end: 3.0 },
    { text: 'on', start: 3.1, end: 3.3 },
    { text: 'climate', start: 3.4, end: 3.9 },
    { text: 'change.', start: 4.0, end: 4.6 },
    { text: 'Thank', start: 5.0, end: 5.3 },
    { text: 'you.', start: 5.4, end: 5.8 },
  ];
  const withPlain = buildDictationExercises(multiRecord, 'cloze', 3, { seed: 7, vocabSources: ['phrase'], skipPlain: false });
  assert.equal(withPlain.length, 3);
  const withoutPlain = buildDictationExercises(multiRecord, 'cloze', 3, { seed: 7, vocabSources: ['phrase'], skipPlain: true });
  assert.equal(withoutPlain.length, 1);
  assert.equal(withoutPlain[0].sentenceText, 'Researchers conducted research on climate change.');
  assert.ok(withoutPlain[0].blanks.every(gap => gap.source === 'phrase'));
});
