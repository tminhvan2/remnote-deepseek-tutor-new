import {
  ASR_SAMPLE_RATE, MAX_ASR_BYTES, audioChunkRanges, buildAsrUrl, encodeMonoWav,
  parseAsrResponse, type AsrResult, type TimedText, type TranscriptionLanguage, type TranscriptRecord, type TranscriptSource,
} from './transcript';

export function checkAudioAbort(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('Đã dừng nhận diện.', 'AbortError');
}

/** Each network operation has its own deadline and shares the user's cancellation. */
async function withDeadline<T>(signal: AbortSignal, ms: number, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
  checkAudioAbort(signal);
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, ms);
  try {
    return await action(controller.signal);
  } catch (error) {
    if (signal.aborted) throw new DOMException('Đã dừng nhận diện.', 'AbortError');
    if (timedOut) throw new Error('Hết thời gian chờ. Bấm Tiếp tục để thử lại từ đoạn chưa xong.');
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

export async function fetchAudioBlob(url: string, signal: AbortSignal): Promise<Blob> {
  const parsed = new URL(url);
  if (!['http:', 'https:', 'blob:', 'data:'].includes(parsed.protocol)) {
    throw new Error('Không đọc được URL audio này. Hãy tải lên file audio thay thế trong sidebar.');
  }
  try {
    return await withDeadline(signal, 120000, async requestSignal => {
      // No API key or cross-origin cookies are sent to the audio host.
      const response = await fetch(url, { signal: requestSignal });
      if (!response.ok) throw new Error(`Không tải được audio (${response.status}).`);
      const maxBytes = 100 * 1024 * 1024;
      if (Number(response.headers.get('content-length')) > maxBytes) throw new Error('Audio vượt 100 MiB. Hãy dùng file nhỏ hơn.');
      const blob = await response.blob();
      if (blob.size > maxBytes) throw new Error('Audio vượt 100 MiB. Hãy dùng file nhỏ hơn.');
      if (!blob.size) throw new Error('File audio trống.');
      return blob;
    });
  } catch (error: any) {
    if (error?.name === 'AbortError') throw error;
    if (error instanceof TypeError) throw new Error('Không tải được audio từ Rem (mạng, CORS hoặc URL riêng tư). Chọn đúng file audio ở mục File thay thế để tiếp tục.');
    throw error;
  }
}

/** Browser codecs decode MP3/M4A/WebM/etc.; OfflineAudioContext mixes channels and resamples. */
export async function decodeAudio(blob: Blob, signal: AbortSignal): Promise<AudioBuffer> {
  checkAudioAbort(signal);
  if (typeof AudioContext === 'undefined' || typeof OfflineAudioContext === 'undefined') {
    throw new Error('Trình duyệt này chưa hỗ trợ giải mã audio. Thử RemNote trên Chrome/Edge.');
  }
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    checkAudioAbort(signal);
    if (!Number.isFinite(decoded.duration) || decoded.duration <= 0) throw new Error('Audio không có thời lượng hợp lệ.');
    const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * ASR_SAMPLE_RATE), ASR_SAMPLE_RATE);
    // Explicit average, rather than speaker downmix rules (which can drop channels).
    const mono = offline.createBuffer(1, decoded.length, decoded.sampleRate);
    const samples = mono.getChannelData(0);
    for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
      const input = decoded.getChannelData(channel);
      for (let i = 0; i < samples.length; i++) samples[i] += input[i] / decoded.numberOfChannels;
    }
    const source = offline.createBufferSource();
    source.buffer = mono;
    source.connect(offline.destination);
    source.start();
    const result = await offline.startRendering();
    checkAudioAbort(signal);
    return result;
  } catch (error: any) {
    if (error?.name === 'EncodingError' || error?.name === 'NotSupportedError') {
      throw new Error('Không giải mã được định dạng audio. Hãy thử file WAV, MP3 hoặc Ogg được trình duyệt hỗ trợ.');
    }
    throw error;
  } finally {
    await context.close().catch(() => undefined);
  }
}

export async function requestAsr(
  wav: Uint8Array,
  apiKey: string,
  endpoint: string,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch
): Promise<AsrResult> {
  if (!apiKey.trim()) throw new Error('Chưa có Deepgram API Key. Nhập key trong mục Deepgram của Audio & Dictation hoặc Settings của plugin.');
  if (wav.byteLength > MAX_ASR_BYTES) throw new Error('Đoạn audio vượt giới hạn xử lý 8 MiB của plugin.');
  return withDeadline(signal, 180000, async requestSignal => {
    let response: Response;
    try {
      response = await fetcher(endpoint, {
        method: 'POST', headers: { Authorization: `Token ${apiKey.trim()}`, 'Content-Type': 'audio/wav' },
        body: new Blob([wav], { type: 'audio/wav' }), signal: requestSignal,
      });
    } catch (error: any) {
      if (error?.name === 'AbortError') throw error;
      throw new Error('Không kết nối được Deepgram. Kiểm tra mạng, CORS hoặc Deepgram Base URL.');
    }
    if (!response.ok) {
      const messages: Record<number, string> = {
        400: 'API không nhận định dạng audio hoặc request.', 401: 'API Key không hợp lệ.',
        402: 'Tài khoản API không đủ số dư.', 403: 'Tài khoản không có quyền gọi Speech-to-Text.',
        404: 'Không tìm thấy Speech-to-Text endpoint; kiểm tra Base URL và quyền truy cập API.',
        413: 'Đoạn audio vượt giới hạn dung lượng.', 429: 'Đang vượt giới hạn API. Thử lại sau.',
        503: 'Dịch vụ đang bận. Thử lại sau.', 504: 'API nhận diện hết thời gian chờ.',
      };
      // Do not expose raw upstream bodies that could echo request credentials.
      throw new Error(`Deepgram (${response.status}): ${messages[response.status] || 'Không nhận diện được audio. Thử lại sau.'}`);
    }
    return parseAsrResponse(await response.json());
  });
}

export async function transcribeAudio(options: {
  source: TranscriptSource;
  apiKey: string;
  baseUrl: string;
  language?: TranscriptionLanguage;
  signal: AbortSignal;
  file?: Blob;
  previous?: TranscriptRecord | null;
  onProgress: (message: string) => void;
  onCheckpoint: (record: TranscriptRecord) => Promise<void>;
}): Promise<TranscriptRecord> {
  const { source, apiKey, signal, onProgress, onCheckpoint } = options;
  if (!apiKey.trim()) throw new Error('Chưa có Deepgram API Key. Nhập key trong mục Deepgram của Audio & Dictation hoặc Settings của plugin.');
  const endpoint = buildAsrUrl(options.baseUrl, options.language);
  onProgress(options.file ? 'Đang giải mã file audio…' : 'Đang tải audio từ Rem…');
  const file = options.file || await fetchAudioBlob(source.audioUrl, signal);
  onProgress('Đang giải mã và chuyển audio sang WAV mono 16 kHz…');
  const audio = await decodeAudio(file, signal);
  const ranges = audioChunkRanges(audio.duration);
  // Reuse only completed contiguous chunks from this exact source and duration.
  // A manually selected file starts a fresh job because it may contain different audio.
  const previous = !options.file && options.previous?.provider === 'deepgram' && options.previous.transcriptionConfig === endpoint &&
    options.previous.sourceRemId === source.sourceRemId && options.previous.audioUrl === source.audioUrl &&
    Math.abs(options.previous.duration - audio.duration) < .05 ? options.previous : undefined;
  const chunks = [] as TranscriptRecord['chunks'];
  if (previous) {
    for (const chunk of previous.chunks) {
      const range = ranges[chunks.length];
      if (!range || Math.abs(range.start - chunk.start) > .01 || Math.abs(range.end - chunk.end) > .01) break;
      chunks.push(chunk);
    }
  }
  const record: TranscriptRecord = {
    ...source, version: 1, provider: 'deepgram', transcriptionConfig: endpoint,
    duration: audio.duration, chunks, text: chunks.map(c => c.text).filter(Boolean).join('\n\n'),
    words: chunks.flatMap(c => c.words || []), segments: chunks.flatMap(c => c.segments || []),
    complete: false, updatedAt: Date.now(),
  };
  for (let i = chunks.length; i < ranges.length; i++) {
    checkAudioAbort(signal);
    onProgress(`Đang nhận diện đoạn ${i + 1}/${ranges.length}…`);
    const { start, end } = ranges[i];
    const samples = audio.getChannelData(0).subarray(Math.round(start * ASR_SAMPLE_RATE), Math.round(end * ASR_SAMPLE_RATE));
    const result = await requestAsr(encodeMonoWav(samples), apiKey, endpoint, signal);
    checkAudioAbort(signal);
    // Deepgram reports times relative to the uploaded chunk. Store original-recording seconds
    // clamped cleanly to [start, end] so saved JSON always satisfies strict monotonic bounds.
    const chunkDuration = end - start;
    const minSpan = Math.min(0.001, chunkDuration / 2);
    const maxStartOvershoot = Math.min(1.5, Math.max(0.25, chunkDuration * 0.25));
    const maxEndOvershoot = Math.min(3.0, Math.max(0.5, chunkDuration * 0.5));
    const offset = (items: TimedText[]) => {
      const shifted: TimedText[] = [];
      for (const item of items) {
        if (item.start < -0.02 || item.start > chunkDuration + maxStartOvershoot || item.end > chunkDuration + maxEndOvershoot) {
          throw new Error(`Timestamp Deepgram nằm ngoài đoạn audio đã gửi (start=${item.start.toFixed(2)}s, end=${item.end.toFixed(2)}s, đoạn=${chunkDuration.toFixed(2)}s).`);
        }
        let itemStart = start + Math.max(0, Math.min(item.start, chunkDuration));
        let itemEnd = start + Math.max(0, Math.min(item.end, chunkDuration));
        if (shifted.length > 0) {
          const prev = shifted[shifted.length - 1];
          if (itemStart < prev.end) {
            if (itemStart > prev.start + minSpan) prev.end = itemStart;
            else itemStart = prev.end;
          }
        }
        if (itemStart >= end) {
          if (shifted.length > 0) {
            const prev = shifted[shifted.length - 1];
            if (prev.end - prev.start > minSpan * 2) {
              prev.end = Math.max(prev.start + minSpan, end - minSpan);
              itemStart = prev.end;
            } else {
              prev.text = `${prev.text} ${item.text}`.trim();
              prev.end = end;
              continue;
            }
          } else {
            itemStart = Math.max(start, end - minSpan);
          }
        }
        if (itemEnd <= itemStart) itemEnd = Math.min(end, itemStart + minSpan);
        if (itemEnd <= itemStart) {
          if (shifted.length > 0) {
            shifted[shifted.length - 1].text = `${shifted[shifted.length - 1].text} ${item.text}`.trim();
            shifted[shifted.length - 1].end = end;
          }
          continue;
        }
        shifted.push({ text: item.text, start: itemStart, end: itemEnd });
      }
      return shifted;
    };
    const words = offset(result.words);
    const segments = offset(result.segments);
    chunks.push({ start, end, text: result.text, words, segments });
    record.words = [...(record.words || []), ...words];
    record.segments = [...(record.segments || []), ...segments];
    record.text = chunks.map(c => c.text).filter(Boolean).join('\n\n');
    record.updatedAt = Date.now();
    await onCheckpoint({ ...record, chunks: [...chunks] });
  }
  checkAudioAbort(signal);
  record.complete = true;
  await onCheckpoint({ ...record, chunks: [...chunks] });
  return record;
}
