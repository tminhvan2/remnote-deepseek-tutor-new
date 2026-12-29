import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DictationPractice } from '../src/components/DictationPractice';
import {
  ASR_SAMPLE_RATE, audioChunkRanges, buildAsrUrl, buildDictationUnits, encodeMonoWav, getAudioUrls,
  normalizeDictation, parseAsrResponse, parseTimestampJson, scoreDictation, transcriptStorageKey,
  type TranscriptRecord,
} from '../src/lib/transcript';
import { requestAsr, transcribeAudio } from '../src/lib/audioTranscription';
import { resolveTranscriptSource, saveTranscriptToRem } from '../src/lib/transcriptRem';

const fixture = (): TranscriptRecord => ({
  version: 1, sourceRemId: 'audio', targetRemId: 'command', audioUrl: 'https://files.example/test.wav',
  duration: 8, text: 'Please open the window. Thank you!',
  chunks: [{ start: 0, end: 8, text: 'Please open the window. Thank you!' }], complete: true, updatedAt: 1,
});

test('finds embedded audio on front/back, ignores plain text links, and does not duplicate urls', () => {
  assert.deepEqual(getAudioUrls(['https://a.wav', { i: 'i', url: 'image.png' }, { i: 'a', url: 'https://a.wav' }],
    [{ i: 'a', url: 'https://a.wav' }, { i: 'a', url: 'https://b.wav' }]), ['https://a.wav', 'https://b.wav']);
});

test('long recordings have contiguous chunks within DeepSeek limits and valid PCM16 WAV', () => {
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

test('ASR endpoint is separate from chat; normalizes /v1 and rejects credentials/query strings', () => {
  for (const base of ['https://api.deepseek.com', 'https://api.deepseek.com/v1/', 'https://api.deepseek.com/v1/tools/asr']) {
    assert.equal(buildAsrUrl(base), 'https://api.deepseek.com/v1/tools/asr');
  }
  assert.throws(() => buildAsrUrl('https://key:secret@api.example.com'));
  assert.throws(() => buildAsrUrl('https://api.example.com?key=secret'));
});

test('ASR uploads multipart WAV and authenticates only the transcription request', async () => {
  const result = await requestAsr(encodeMonoWav(new Float32Array(160)), ' test-key ', buildAsrUrl(), new AbortController().signal,
    (async (url, init) => {
      assert.equal(url, 'https://api.deepseek.com/v1/tools/asr');
      assert.deepEqual(init?.headers, { Authorization: 'Bearer test-key' });
      assert.ok(init?.body instanceof FormData);
      assert.equal((init!.body as FormData).get('file') instanceof Blob, true);
      return Response.json({ text: ' Test. ', duration_ms: 10, request_id: 'r1' });
    }) as typeof fetch);
  assert.deepEqual(result, { text: 'Test.', durationMs: 10 });
  assert.deepEqual(parseAsrResponse({ text: '', duration_ms: 0 }), { text: '', durationMs: 0 });
  assert.throws(() => parseAsrResponse({ text: 'missing duration' }));
  await assert.rejects(requestAsr(new Uint8Array(), 'test-key', buildAsrUrl(), new AbortController().signal,
    (async () => new Response('echoed test-key', { status: 401 })) as typeof fetch), /401.*không hợp lệ/);
  const abort = new AbortController(); abort.abort();
  await assert.rejects(requestAsr(new Uint8Array(), 'key', buildAsrUrl(), abort.signal,
    (() => { throw new Error('must not fetch'); }) as typeof fetch), { name: 'AbortError' });
});

function remFixture() {
  const rems = new Map<string, any>();
  const local = new Map<string, any>();
  let created = 0;
  const make = (id: string, text: any[] = [], parent?: string) => {
    const rem: any = {
      _id: id, text, parent, children: [] as string[],
      setText: async (text: any[]) => { rem.text = text; },
      getParentRem: async () => rems.get(rem.parent),
      getChildrenRem: async () => rem.children.map((id: string) => rems.get(id)),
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
    storage: { setLocal: async (key: string, value: any) => { local.set(key, structuredClone(value)); } },
  };
  return { plugin, rems, local, make };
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

test('insertion preserves user notes, inserts immediately below command, and is idempotent', async () => {
  const { plugin, rems } = remFixture();
  const record = fixture();
  const id = await saveTranscriptToRem(plugin, record);
  assert.deepEqual(rems.get('parent').children, ['audio', 'command', id]);
  assert.deepEqual(rems.get('command').text, ['Notes typed while the API was running.']);
  assert.equal(rems.get(rems.get(id).children[0]).text[0], `[00:00] ${record.text}`);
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
  assert.equal(partial.savedChunkCount, 1);
  plugin.rem.createRem = create;
  const id = await saveTranscriptToRem(plugin, partial);
  assert.equal(rems.get(id).children.length, 2);
  assert.equal(rems.get('parent').children.length, 3);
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
    return Response.json({ text: `Chunk ${calls}.`, duration_ms: 110000 });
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
    source: fixture(), apiKey: 'test-key', baseUrl: 'https://api.deepseek.com', signal: new AbortController().signal,
    onProgress() {}, onCheckpoint: async (r: TranscriptRecord) => { checkpoint = structuredClone(r); },
  };
  await assert.rejects(transcribeAudio(options), /503/);
  assert.equal((checkpoint as TranscriptRecord | null)?.chunks.length, 1);
  const record = await transcribeAudio({ ...options, previous: checkpoint });
  assert.equal(calls, 4); // 1 success + 1 failure + 2 remaining successes.
  assert.equal(record.complete, true);
  assert.deepEqual(record.chunks.map(c => c.start), [0, 110, 220]);
  assert.match(record.text, /^Chunk 1\./);
});

test('dictation retains accents, tolerates case/punctuation, and counts missing/extra words', () => {
  assert.equal(normalizeDictation('  ĐỪNG, mở cửa! '), 'đừng mở cửa');
  assert.equal(scoreDictation('ĐỪNG mở cửa.', 'Đừng mở cửa!').correct, true);
  assert.equal(scoreDictation('Dung mo cua', 'Đừng mở cửa').correct, false);
  assert.equal(scoreDictation('open window', 'open the window').errors, 1);
  assert.equal(scoreDictation('open the big window', 'open the window').errors, 1);
});

test('DeepSeek text never invents word timings; aligned words support phrase and sentence ranges', () => {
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
  const html = renderToStaticMarkup(React.createElement(DictationPractice, {
    record: fixture(), audioUrl: fixture().audioUrl, onAlignmentChange: async () => {},
  }));
  assert.ok(html.includes('Luyện dictation'));
  assert.ok(html.includes('at-answer'));
  assert.ok(!html.includes('Please open the window'));
  assert.ok(html.includes('110 giây'));
});
