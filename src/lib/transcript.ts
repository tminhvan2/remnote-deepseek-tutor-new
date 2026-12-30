import { selectVocabularyGaps, type VocabularyGap, type VocabularySourceFilter } from './ieltsVocabulary';

/** Times are seconds relative to the original audio, never inferred from text length. */
export interface TimedText {
  start: number;
  end: number;
  text: string;
}

export interface TranscriptSource {
  sourceRemId: string;
  targetRemId: string;
  audioUrl: string;
}

export interface TranscriptRecord extends TranscriptSource {
  version: 1;
  provider?: 'deepgram';
  /** Non-secret request configuration; prevents resuming a different recognition job. */
  transcriptionConfig?: string;
  duration: number;
  text: string;
  chunks: Array<TimedText & { words?: TimedText[]; segments?: TimedText[] }>;
  /** Deepgram timing or alignment imported explicitly by the user. */
  words?: TimedText[];
  segments?: TimedText[];
  complete: boolean;
  updatedAt: number;
  savedRemId?: string;
  savedTextRemId?: string;
  savedDataRemId?: string;
  saveFormat?: 2;
  savedChunkCount?: number;
  saveComplete?: boolean;
}

export interface TranscriptRequest extends TranscriptSource {
  requestId: number;
  createdAt: number;
  action: 'transcribe' | 'practice';
}

export const TRANSCRIPT_REQUEST_KEY = 'deepseek_transcript_request_v1';
export const TRANSCRIPT_CONSUMED_KEY = 'deepseek_transcript_consumed_v1';
export const TRANSCRIPT_LAST_KEY = 'deepseek_transcript_last_source_v1';
export const TRANSCRIPT_WIDGET = 'audio_transcript';
export const ASR_CHUNK_SECONDS = 110;
export const ASR_SAMPLE_RATE = 16000;
export const MAX_ASR_BYTES = 8 * 1024 * 1024;
export const transcriptStorageKey = (remId: string) => `deepseek_transcript_v1_${remId}`;
export const transcriptSyncedKey = (remId: string) => `dictation_data_rem_v1_${remId}`;

export function getAudioUrls(...richTexts: unknown[]): string[] {
  const urls: string[] = [];
  for (const richText of richTexts) {
    if (!Array.isArray(richText)) continue;
    for (const item of richText) {
      if (item && typeof item === 'object' && item.i === 'a' && typeof item.url === 'string' && item.url.trim()) {
        urls.push(item.url.trim());
      }
    }
  }
  return [...new Set(urls)];
}

export type TranscriptionLanguage = 'en' | 'vi' | 'multi';
export const DEFAULT_TRANSCRIPTION_BASE_URL = 'https://api.deepgram.com';

export function buildAsrUrl(baseUrl = DEFAULT_TRANSCRIPTION_BASE_URL, language: TranscriptionLanguage = 'en'): string {
  const url = new URL(baseUrl.trim());
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Deepgram Base URL không hợp lệ.');
  }
  const clean = url.href.replace(/\/+$/, '');
  const endpoint = new URL(clean.endsWith('/v1/listen') ? clean : `${clean}${clean.endsWith('/v1') ? '' : '/v1'}/listen`);
  endpoint.search = new URLSearchParams({ model: 'nova-3', language, punctuate: 'true', utterances: 'true' }).toString();
  return endpoint.href;
}

export function audioChunkRanges(duration: number): Array<{ start: number; end: number }> {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('Audio không có thời lượng hợp lệ.');
  const ranges: Array<{ start: number; end: number }> = [];
  for (let start = 0; start < duration; start += ASR_CHUNK_SECONDS) {
    ranges.push({ start, end: Math.min(duration, start + ASR_CHUNK_SECONDS) });
  }
  return ranges;
}

/** PCM16 mono WAV. Short chunks keep browser memory and retries manageable. */
export function encodeMonoWav(samples: Float32Array, sampleRate = ASR_SAMPLE_RATE): Uint8Array {
  if (!Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 48000) throw new Error('Invalid sample rate.');
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const write = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i++) bytes[offset + i] = value.charCodeAt(i);
  };
  write(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); write(8, 'WAVE');
  write(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  write(36, 'data'); view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const value = Number.isFinite(samples[i]) ? Math.max(-1, Math.min(1, samples[i])) : 0;
    view.setInt16(44 + i * 2, Math.round(value * (value < 0 ? 32768 : 32767)), true);
  }
  return bytes;
}

export interface AsrResult {
  text: string;
  durationMs: number;
  words: TimedText[];
  segments: TimedText[];
}

function normalizeAsrTimedItems(
  items: unknown,
  duration: number,
  options: { word: boolean }
): TimedText[] {
  const invalid = (reason: string) =>
    new Error(`Deepgram trả về transcript hoặc timestamp không hợp lệ (${reason}).`);
  if (!Array.isArray(items)) throw invalid(options.word ? 'thiếu danh sách từ' : 'utterances không hợp lệ');

  const result: TimedText[] = [];
  const minSpan = duration > 0 ? Math.min(0.001, duration / 2) : 0;
  let previousRawStart = 0;

  for (const raw of items) {
    const item = raw as any;
    const rawText = options.word
      ? (typeof item?.punctuated_word === 'string' && item.punctuated_word.trim() ? item.punctuated_word : item?.word)
      : item?.transcript;
    if (typeof rawText !== 'string') throw invalid(options.word ? 'từ không hợp lệ' : 'đoạn lời nói không hợp lệ');
    const text = rawText.trim();
    if (!text) continue;

    const rawStart = item?.start;
    const rawEnd = item?.end;
    if (typeof rawStart !== 'number' || typeof rawEnd !== 'number' ||
        !Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) {
      throw invalid('timestamp không phải số');
    }
    if (rawStart < -0.02) throw invalid(`start < 0 (${rawStart.toFixed(2)}s)`);
    if (duration <= 0) throw invalid('thời lượng bằng 0 nhưng có lời nói');
    const maxStartOvershoot = Math.min(1.5, Math.max(0.25, duration * 0.25));
    const maxEndOvershoot = Math.min(3.0, Math.max(0.5, duration * 0.5));
    if (rawStart > duration + maxStartOvershoot || rawEnd > duration + maxEndOvershoot) {
      throw invalid(`timestamp vượt thời lượng đoạn audio: start=${rawStart.toFixed(2)}s, end=${rawEnd.toFixed(2)}s, duration=${duration.toFixed(2)}s`);
    }
    if (rawEnd < rawStart - 0.02) throw invalid(`end < start (${rawStart.toFixed(2)}s..${rawEnd.toFixed(2)}s)`);

    const clampedRawStart = Math.max(0, Math.min(rawStart, duration));
    const clampedRawEnd = Math.max(clampedRawStart, Math.min(rawEnd, duration));

    if (result.length > 0 && options.word && clampedRawStart < previousRawStart - 0.05) {
      throw invalid('thứ tự thời gian bị đảo ngược');
    }
    previousRawStart = Math.max(previousRawStart, clampedRawStart);

    let start = clampedRawStart;
    let end = clampedRawEnd;

    if (result.length > 0) {
      const prev = result[result.length - 1];
      if (start < prev.end) {
        if (start > prev.start + minSpan) {
          // Deepgram Nova-3 internal ~14s acoustic windows can pad a trailing word's end past the next word's start.
          // Trimming the previous tail to this item's start preserves accurate chronological timing with zero overlap.
          prev.end = start;
        } else {
          start = prev.end;
        }
      }
    }

    if (start >= duration) {
      if (result.length > 0) {
        const prev = result[result.length - 1];
        if (!options.word) {
          prev.text = `${prev.text} ${text}`.trim();
          prev.end = duration;
          continue;
        }
        if (prev.end - prev.start > minSpan * 2) {
          prev.end = Math.max(prev.start + minSpan, duration - minSpan);
          start = prev.end;
        } else {
          prev.text = `${prev.text} ${text}`.trim();
          prev.end = duration;
          continue;
        }
      } else {
        start = Math.max(0, duration - minSpan);
      }
    }

    if (end <= start) end = Math.min(duration, start + minSpan);
    if (end <= start) {
      if (result.length > 0) {
        result[result.length - 1].text = `${result[result.length - 1].text} ${text}`.trim();
        result[result.length - 1].end = duration;
      }
      continue;
    }

    result.push({ text, start, end });
  }

  return result;
}

export function parseAsrResponse(value: unknown): AsrResult {
  const data = value as any;
  const alternative = data?.results?.channels?.[0]?.alternatives?.[0];
  const duration = data?.metadata?.duration;
  const invalid = (reason: string) => new Error(`Deepgram trả về transcript hoặc timestamp không hợp lệ (${reason}).`);
  if (!alternative || typeof alternative.transcript !== 'string' || typeof duration !== 'number' ||
      !Number.isFinite(duration) || duration < 0 || !Array.isArray(alternative.words)) {
    throw invalid('thiếu cấu trúc kết quả');
  }
  const words = normalizeAsrTimedItems(alternative.words, duration, { word: true });
  const rawUtterances = data.results.utterances ?? [];
  const sortedUtterances = Array.isArray(rawUtterances)
    ? [...rawUtterances].sort((a, b) => (Number(a?.start) || 0) - (Number(b?.start) || 0))
    : rawUtterances;
  const segments = normalizeAsrTimedItems(sortedUtterances, duration, { word: false });
  const transcript = alternative.transcript.trim();
  // Silence is valid. A nonempty spoken transcript without word alignment must not look fully aligned.
  if (/[\p{L}\p{N}]/u.test(transcript) && !words.length) throw invalid('có lời nói nhưng thiếu timestamp từng từ');
  return { text: transcript, durationMs: duration * 1000, words, segments };
}

export type DictationMode = 'word' | 'phrase' | 'sentence';
export interface DictationUnit {
  text: string;
  start?: number;
  end?: number;
  timing: 'word' | 'segment' | 'chunk';
  wordTimings?: TimedText[];
}

export interface DictationExercise extends DictationUnit {
  context: string[];
  blanks: VocabularyGap[];
  sentenceText: string;
}

/** Exact spoken timing of the word at `blankIndex` (for Ctrl/⌘ + Space blank replay). */
export function getBlankWordTiming(exercise: DictationExercise, blankIndex: number): TimedText | undefined {
  if (!exercise.wordTimings?.length || blankIndex < 0) return undefined;
  let cursor = 0;
  for (const blank of exercise.blanks) {
    const len = blank.end - blank.start;
    if (blankIndex < cursor + len) {
      return exercise.wordTimings[blank.start + (blankIndex - cursor)];
    }
    cursor += len;
  }
  return undefined;
}

/** One exercise per sentence. Playback always covers the sentence, regardless of its gaps. */
export function buildDictationExercises(record: TranscriptRecord, type: 'cloze' | 'sentence', gapSize = 1,
  options: { seed?: number; maxBlanks?: number; vocabSources?: readonly VocabularySourceFilter[]; skipPlain?: boolean } = {}): DictationExercise[] {
  return buildDictationUnits(record, 'sentence').map((sentence, index) => {
    const context = sentence.text.match(/\S+/gu) || [];
    const blanks: VocabularyGap[] = type === 'sentence'
      ? [{ start: 0, end: context.length, term: sentence.text, source: 'sentence' }]
      : selectVocabularyGaps(
          context,
          gapSize,
          options.maxBlanks ?? 2,
          (options.seed ?? 1) + index * 2654435761,
          options.vocabSources,
          !options.skipPlain
        );
    return { ...sentence, context, blanks, sentenceText: sentence.text,
      text: blanks.flatMap(blank => context.slice(blank.start, blank.end)).join(' ') };
  }).filter(exercise => exercise.blanks.length > 0);
}

/** Unicode letters/numbers, preserving accents and apostrophes inside words. */
export function dictationTokens(text: string): string[] {
  return text.normalize('NFC').match(/[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu) || [];
}

export function normalizeDictation(text: string): string {
  return dictationTokens(text).join(' ').toLocaleLowerCase().replace(/’/g, "'");
}

/** A deterministic score: token edit distance, with accents retained. */
export function scoreDictation(answer: string, expected: string): { correct: boolean; accuracy: number; errors: number } {
  const a = normalizeDictation(expected).split(' ').filter(Boolean);
  const b = normalizeDictation(answer).split(' ').filter(Boolean);
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(row[j - 1] + 1, previous[j] + 1, previous[j - 1] + Number(a[i - 1] !== b[j - 1]));
    }
    previous = row;
  }
  const errors = previous[b.length];
  return { correct: errors === 0, accuracy: Math.round(Math.max(0, 1 - errors / Math.max(a.length, 1)) * 100), errors };
}

export function buildDictationUnits(record: TranscriptRecord, mode: DictationMode, phraseWords = 5): DictationUnit[] {
  const units: DictationUnit[] = [];
  if (record.words?.length) {
    const hasSentencePunctuation = record.words.some(word => /[.!?。！？]["'”’)]*$/u.test(word.text));
    let group: TimedText[] = [];
    const flush = () => {
      if (!group.length) return;
      const wordTimings = group.flatMap(w => {
        const tokens = w.text.match(/\S+/gu) || [];
        return tokens.map(token => ({ text: token, start: w.start, end: w.end }));
      });
      units.push({
        text: group.map(w => w.text).join(' '),
        start: group[0].start,
        end: group[group.length - 1].end,
        timing: 'word',
        wordTimings,
      });
      group = [];
    };
    const size = Number.isFinite(phraseWords) ? Math.max(2, Math.min(12, Math.floor(phraseWords))) : 5;
    record.words.forEach((word, index, words) => {
      group.push(word);
      const gap = words[index + 1] ? words[index + 1].start - word.end : 0;
      if (mode === 'word' || (mode === 'phrase' && (group.length >= size || /[,;:.!?。！？]$/u.test(word.text) || gap >= .6)) ||
          (mode === 'sentence' && (/[.!?。！？]["'”’)]*$/u.test(word.text) || (!hasSentencePunctuation && gap >= 1.5) || group.length >= 100))) flush();
    });
    flush();
    return units;
  }
  // With no word alignment, replay the containing real segment/chunk. Do not invent word times.
  const blocks = record.segments?.length ? record.segments : record.chunks;
  for (const block of blocks) {
    const timing = record.segments?.length ? 'segment' : 'chunk';
    const texts = mode === 'sentence'
      ? block.text.match(/[^.!?。！？]+(?:[.!?。！？]+["'”’)]*|$)/gu) || []
      : dictationTokens(block.text);
    const size = mode === 'phrase' ? Math.max(2, Math.min(12, Math.floor(phraseWords) || 5)) : 1;
    for (let i = 0; i < texts.length; i += size) {
      const text = texts.slice(i, i + size).join(' ').trim();
      if (text) units.push({ text, start: block.start, end: block.end, timing });
    }
  }
  return units;
}

/** Import real alignment, in seconds, from Whisper/WhisperX-shaped JSON. */
export function parseTimestampJson(json: string, duration: number): { words?: TimedText[]; segments?: TimedText[] } {
  const data = JSON.parse(json);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Cần JSON chứa words[] hoặc segments[].');
  const parse = (items: unknown, word: boolean): TimedText[] | undefined => {
    if (items === undefined) return undefined;
    if (!Array.isArray(items) || items.length === 0 || items.length > 100000) throw new Error('Danh sách timestamp trống hoặc quá lớn.');
    let previousEnd = 0;
    return items.map(item => {
      const text = word ? item?.word ?? item?.text : item?.text;
      if (typeof item?.start !== 'number' || typeof item?.end !== 'number' ||
          !Number.isFinite(item.start) || !Number.isFinite(item.end) || item.start < 0 || item.end <= item.start ||
          item.start < previousEnd - .02 || item.end > duration + .1 || typeof text !== 'string' || !text.trim()) {
        throw new Error('Timestamp cần start < end, theo thứ tự, không chồng lấn và nằm trong thời lượng audio (giây).');
      }
      previousEnd = item.end;
      return { text: text.trim(), start: item.start, end: Math.min(duration, item.end) };
    });
  };
  const segments = parse(data.segments, false);
  const nestedWords = Array.isArray(data.segments) ? data.segments.flatMap((s: any) => s.words || []) : [];
  const words = parse(data.words ?? (nestedWords.length ? nestedWords : undefined), true);
  if (!words && !segments) throw new Error('Không tìm thấy words[] hoặc segments[] có timestamp.');
  return { words, segments };
}

export function formatAudioTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const minutes = Math.floor(safe / 60);
  return `${String(minutes).padStart(2, '0')}:${String(Math.floor(safe % 60)).padStart(2, '0')}`;
}

export function formatDictationTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  return `${formatAudioTime(safe)}.${Math.floor((safe % 1) * 10 + 1e-6)}`;
}
