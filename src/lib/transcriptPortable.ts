import { parseTimestampJson, type TranscriptRecord } from './transcript';

export const TRANSCRIPT_FORMAT = 'remnote-audio-dictation';
const MAX_DATA_LENGTH = 4 * 1024 * 1024;

/** Data only: credentials, API endpoints and local save/checkpoint state never sync. */
export function serializeTranscript(record: TranscriptRecord): string {
  if (!record.complete || !record.text.trim()) throw new Error('Cần transcript hoàn chỉnh để lưu dữ liệu dictation.');
  const json = JSON.stringify({
    format: TRANSCRIPT_FORMAT, version: 1, sourceRemId: record.sourceRemId, targetRemId: record.targetRemId,
    audioUrl: record.audioUrl, duration: record.duration, text: record.text,
    chunks: record.chunks.map(({ text, start, end }) => ({ text, start, end })),
    words: record.words, segments: record.segments, provider: record.provider, updatedAt: record.updatedAt,
  }, null, 2);
  if (json.length > MAX_DATA_LENGTH) throw new Error('Dữ liệu dictation quá lớn để lưu trong một code block. Hãy chia nhỏ bản ghi.');
  return json;
}

export function parseSavedTranscript(json: string): TranscriptRecord {
  if (json.length > MAX_DATA_LENGTH) throw new Error('Code block dictation quá lớn.');
  let data: any;
  try { data = JSON.parse(json); } catch { throw new Error('Code block dictation không phải JSON hợp lệ.'); }
  const invalid = () => new Error('Dữ liệu dictation không hợp lệ hoặc phiên bản chưa được hỗ trợ.');
  if (data?.format !== TRANSCRIPT_FORMAT || data.version !== 1 || typeof data.sourceRemId !== 'string' || !data.sourceRemId ||
      typeof data.targetRemId !== 'string' || !data.targetRemId || typeof data.text !== 'string' || !data.text.trim() ||
      typeof data.duration !== 'number' || !Number.isFinite(data.duration) || data.duration <= 0 ||
      typeof data.audioUrl !== 'string' || !/^https?:\/\//i.test(data.audioUrl) || !Array.isArray(data.chunks) || !data.chunks.length) throw invalid();
  if ((data.words !== undefined && !Array.isArray(data.words)) || (data.segments !== undefined && !Array.isArray(data.segments))) throw invalid();
  const chunks = parseTimestampJson(JSON.stringify({ segments: data.chunks.map((chunk: any) => ({
    text: typeof chunk?.text === 'string' && !chunk.text.trim() ? '(Không có lời nói)' : chunk?.text,
    start: chunk?.start, end: chunk?.end,
  })) }), data.duration).segments!;
  chunks.forEach((chunk, index) => { chunk.text = data.chunks[index].text; });
  const alignment = data.words?.length || data.segments?.length ? parseTimestampJson(JSON.stringify({
    words: data.words?.length ? data.words : undefined, segments: data.segments?.length ? data.segments : undefined,
  }), data.duration) : {};
  return { version: 1, sourceRemId: data.sourceRemId, targetRemId: data.targetRemId, audioUrl: data.audioUrl,
    duration: data.duration, text: data.text, chunks, ...alignment, provider: data.provider === 'deepgram' ? 'deepgram' : undefined,
    complete: true, updatedAt: typeof data.updatedAt === 'number' && Number.isFinite(data.updatedAt) ? data.updatedAt : 0 };
}
