import React, { useCallback, useEffect, useRef, useState } from 'react';
import { renderWidget, usePlugin, useTrackerPlugin } from '@remnote/plugin-sdk';
import '../style.css';
import '../index.css';
import { DictationPractice } from '../components/DictationPractice';
import { checkAudioAbort, transcribeAudio } from '../lib/audioTranscription';
import { copyTextReliably } from '../lib/clipboard';
import { loadTranscriptionSettings, STORAGE_KEYS } from '../lib/settings';
import { saveTranscriptToRem, TRANSCRIPT_RESOLUTION_KEY, type AudioResolutionDiagnostics } from '../lib/transcriptRem';
import {
  TRANSCRIPT_CONSUMED_KEY, TRANSCRIPT_LAST_KEY, TRANSCRIPT_REQUEST_KEY,
  formatAudioTime, transcriptStorageKey, type TranscriptRecord, type TranscriptRequest, type TranscriptSource,
} from '../lib/transcript';

export function AudioTranscriptWidget() {
  const plugin = usePlugin();
  const request = useTrackerPlugin(p => p.storage.getSession<TranscriptRequest>(TRANSCRIPT_REQUEST_KEY), []);
  const resolution = useTrackerPlugin(p => p.storage.getSession<AudioResolutionDiagnostics>(TRANSCRIPT_RESOLUTION_KEY), []);
  const [source, setSource] = useState<TranscriptSource | null>(null);
  const [record, setRecord] = useState<TranscriptRecord | null>(null);
  const [tab, setTab] = useState<'transcript' | 'practice'>('transcript');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [fileUrl, setFileUrl] = useState('');
  const [deepgramKey, setDeepgramKey] = useState('');
  const [keySource, setKeySource] = useState<'local' | 'settings' | 'none'>('none');
  const [savingKey, setSavingKey] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  const savingRef = useRef(false);
  const sourceRef = useRef<TranscriptSource | null>(null);
  const mounted = useRef(true);
  const handled = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);

  const checkpoint = useCallback(async (next: TranscriptRecord) => {
    await plugin.storage.setLocal(transcriptStorageKey(next.sourceRemId), next);
    if (mounted.current) setRecord({ ...next, chunks: [...next.chunks] });
  }, [plugin]);

  const insert = useCallback(async (next: TranscriptRecord) => {
    if (savingRef.current) return;
    savingRef.current = true;
    if (mounted.current) setSaving(true);
    try {
      await saveTranscriptToRem(plugin, next);
      await checkpoint(next);
      if (mounted.current) setStatus('Đã chèn transcript vào Rem bên dưới.');
    } finally {
      savingRef.current = false;
      if (mounted.current) setSaving(false);
    }
  }, [plugin, checkpoint]);

  const run = useCallback(async (target: TranscriptSource, previous: TranscriptRecord | null, selectedFile?: File) => {
    if (busyRef.current || savingRef.current) return;
    busyRef.current = true;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true); setError('');
    try {
      const settings = await loadTranscriptionSettings(plugin);
      checkAudioAbort(abort.signal);
      const next = await transcribeAudio({
        source: target, previous, file: selectedFile, apiKey: settings.apiKey, baseUrl: settings.baseUrl, language: settings.language,
        signal: abort.signal, onCheckpoint: checkpoint,
        onProgress: message => { if (mounted.current) setStatus(message); },
      });
      checkAudioAbort(abort.signal);
      if (!next.text.trim()) { setStatus('Đã xử lý audio nhưng không nhận diện được lời nói.'); return; }
      await insert(next);
    } catch (err: any) {
      if (!mounted.current) return;
      if (err?.name === 'AbortError') setStatus('Đã dừng. Các đoạn hoàn thành được giữ để tiếp tục.');
      else { setStatus(''); setError(err?.message || 'Không nhận diện được audio.'); }
    } finally {
      busyRef.current = false;
      if (controller.current === abort) controller.current = null;
      if (mounted.current) setBusy(false);
    }
  }, [plugin, checkpoint, insert]);

  useEffect(() => {
    mounted.current = true;
    void loadTranscriptionSettings(plugin).then(settings => {
      if (mounted.current) setKeySource(settings.apiKeySource);
    }).catch(() => { if (mounted.current) setError('Không đọc được cấu hình Deepgram.'); });
    void (async () => {
      const last = await plugin.storage.getLocal<TranscriptSource>(TRANSCRIPT_LAST_KEY);
      if (!last || !mounted.current || sourceRef.current) return;
      const cached = await plugin.storage.getLocal<TranscriptRecord>(transcriptStorageKey(last.sourceRemId));
      if (!mounted.current || sourceRef.current) return;
      sourceRef.current = last; setSource(last);
      setRecord(cached?.audioUrl === last.audioUrl ? cached : null);
    })().catch(() => { if (mounted.current) setError('Không đọc được transcript đã lưu trên thiết bị.'); });
    return () => { mounted.current = false; controller.current?.abort(); };
  }, [plugin]);

  useEffect(() => {
    if (!request || handled.current === request.requestId) return;
    handled.current = request.requestId;
    void (async () => {
      const consumed = await plugin.storage.getSession<number>(TRANSCRIPT_CONSUMED_KEY);
      if (!mounted.current || handled.current !== request.requestId || consumed === request.requestId || Date.now() - request.createdAt > 60000 || request.createdAt > Date.now() + 5000) return;
      // Consume before any API request. Reopening a sidebar never bills another transcription.
      await plugin.storage.setSession(TRANSCRIPT_CONSUMED_KEY, request.requestId);
      if (!mounted.current || handled.current !== request.requestId) return;
      if (busyRef.current || savingRef.current) {
        await plugin.app.toast('Đang xử lý audio. Dừng hoặc đợi hoàn thành trước khi mở audio khác.');
        return;
      }
      sourceRef.current = request;
      setSource(request); setFile(null); setRecord(null); setError(''); setStatus('');
      if (fileInput.current) fileInput.current.value = '';
      setTab(request.action === 'practice' ? 'practice' : 'transcript');
      const cached = await plugin.storage.getLocal<TranscriptRecord>(transcriptStorageKey(request.sourceRemId));
      if (!mounted.current || handled.current !== request.requestId) return;
      const valid = cached?.audioUrl === request.audioUrl ? { ...cached, targetRemId: request.targetRemId } : null;
      setRecord(valid);
      if (request.action === 'practice') {
        if (!valid?.complete) setStatus('Chạy /deepseek-transcript trước để tạo bản chép lời cho audio này.');
      } else if (valid?.complete) {
        setStatus('Đã mở transcript có sẵn; không gọi lại API.');
        if (valid.text.trim()) await insert(valid);
      } else {
        await run(request, valid);
      }
    })().catch((err: any) => { if (mounted.current) setError(err?.message || 'Không mở được transcript.'); });
  }, [request, plugin, run, insert]);

  useEffect(() => {
    if (!file) { setFileUrl(''); return; }
    const url = URL.createObjectURL(file); setFileUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  function download() {
    if (!record) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = 'audio-transcript.json'; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const disabled = busy || saving;
  async function saveKey(remove = false) {
    if (savingKey || disabled) return;
    setSavingKey(true); setError('');
    try {
      await plugin.storage.setLocal(STORAGE_KEYS.LOCAL_TRANSCRIPTION_API_KEY, remove ? '' : deepgramKey.trim());
      const settings = await loadTranscriptionSettings(plugin);
      if (!mounted.current) return;
      setDeepgramKey(''); setKeySource(settings.apiKeySource);
      setStatus(remove ? 'Đã xóa Deepgram key trên thiết bị. Key trong Settings (nếu có) sẽ được dùng.' : 'Đã lưu Deepgram key trên thiết bị này.');
    } catch { if (mounted.current) setError('Không lưu được Deepgram key.'); }
    finally { if (mounted.current) setSavingKey(false); }
  }
  return <main className="at-root">
    <header className="at-header"><span className="at-brand">DeepSeek Tutor</span><h1>Audio &amp; Dictation</h1></header>
    <details className="at-import"><summary>Deepgram API Key</summary>
      <p className="at-meta">Nhận diện và timestamp dùng Deepgram Nova-3. {keySource === 'local' ? 'Đang dùng key trên thiết bị.' : keySource === 'settings' ? 'Đang dùng key trong Settings.' : 'Chưa có Deepgram key.'} Chọn ngôn ngữ audio trong Settings → Deepgram Audio Language (mặc định English).</p>
      <label className="at-field" htmlFor="at-deepgram-key">Deepgram key riêng cho thiết bị này</label>
      <input id="at-deepgram-key" type="password" autoComplete="off" value={deepgramKey} disabled={disabled || savingKey} onChange={e => setDeepgramKey(e.target.value)} />
      <div className="at-row"><button disabled={disabled || savingKey || !deepgramKey.trim()} onClick={() => void saveKey()}>Lưu key trên thiết bị</button>
        {keySource === 'local' && <button disabled={disabled || savingKey} onClick={() => void saveKey(true)}>Xóa key trên thiết bị</button>}</div>
    </details>
    {status && <p role="status">{status}</p>}
    {error && <p className="at-error" role="alert">{error}</p>}
    {resolution?.error && <section aria-label="Lỗi tìm audio">
      <p role="alert" className="at-error">{resolution.error}</p>
      <details className="at-import"><summary>Chi tiết lỗi tìm audio</summary>
        <p className="at-meta">Thông tin cấu trúc Rem để kiểm tra lỗi. Không chứa API key, URL file hay nội dung ghi âm.</p>
        <pre style={{ whiteSpace: 'pre-wrap', fontSize: 12 }}>{JSON.stringify(resolution, null, 2)}</pre>
        <button onClick={() => void copyTextReliably(JSON.stringify(resolution, null, 2)).catch(() => undefined)}>Sao chép chi tiết lỗi</button>
      </details>
    </section>}
    {!source || resolution?.error ? <div className="at-empty">
      <p>Đặt con trỏ ở Rem ngay dưới audio, rồi chạy <strong>/deepseek-transcript</strong>.</p>
      <p className="at-meta">Dùng /deepseek-dictation để mở bài luyện từ bản chép lời có sẵn.</p>
    </div> : <>
      <div className="at-row at-between"><button onClick={() => void plugin.rem.findOne(source.sourceRemId).then(rem => rem?.openRemInContext()).catch(() => setError('Không mở được Rem audio gốc.'))}>Mở Rem audio</button>
        {record && <span className="at-meta">{formatAudioTime(record.duration)} · {record.chunks.length} đoạn{!record.complete ? ' · chưa xong' : ''}</span>}</div>
      <nav className="at-tabs" aria-label="Audio"><button aria-pressed={tab === 'transcript'} onClick={() => setTab('transcript')}>Transcript</button>
        <button aria-pressed={tab === 'practice'} onClick={() => setTab('practice')}>Dictation</button></nav>
      {record && record.provider !== 'deepgram' && <p className="at-notice">Transcript cũ vẫn dùng được. Chọn Nhận diện lại để lấy timestamp từng từ bằng Deepgram (gọi API).</p>}
      {busy && <button disabled={saving} onClick={() => controller.current?.abort()}>Dừng nhận diện</button>}
      {tab === 'transcript' ? <section aria-label="Bản chép lời">
        <div className="at-row">
          <button className="at-primary" disabled={disabled} onClick={() => void run(source, record?.complete ? null : record, file || undefined)}>
            {disabled ? saving ? 'Đang chèn…' : 'Đang nhận diện…' : record?.complete ? 'Nhận diện lại (gọi API)' : record?.chunks.length ? 'Tiếp tục nhận diện' : 'Nhận diện audio'}
          </button>
          {record?.complete && !!record.text.trim() && <button disabled={disabled || record.saveComplete} onClick={() => {
            setError(''); void insert(record).catch((err: any) => setError(err?.message || 'Không chèn được transcript.'));
          }}>{record.saveComplete ? 'Đã chèn vào Rem' : 'Chèn vào Rem'}</button>}
        </div>
        <p className="at-meta">Nhận diện gửi audio tới Deepgram bằng Deepgram key của bạn và lưu timestamp từng từ. Mở tab hoặc luyện dictation không gọi API.</p>
        <details className="at-import"><summary>File thay thế khi không đọc được audio</summary>
          <p className="at-meta">Chọn đúng bản audio trong Rem. File chỉ dùng trên thiết bị này; nhận diện bằng file thay thế sẽ bắt đầu lại từ đầu.</p>
          <label className="at-field" htmlFor="at-audio-file">File audio thay thế</label>
          <input ref={fileInput} id="at-audio-file" type="file" accept="audio/*,.mp4,.webm" disabled={disabled} onChange={e => {
            const selected = e.target.files?.[0] || null;
            if (selected && selected.size > 100 * 1024 * 1024) { setError('Audio vượt 100 MiB. Hãy dùng file nhỏ hơn.'); e.target.value = ''; return; }
            setFile(selected); setError('');
          }} />
          {file && <button disabled={disabled} onClick={() => { setFile(null); if (fileInput.current) fileInput.current.value = ''; }}>Dùng lại URL trong Rem</button>}
        </details>
        {record && <>
          <div className="at-row"><button disabled={!record.text} onClick={() => void copyTextReliably(record.text).then(ok => {
            if (!ok) setError('Không sao chép được. Hãy chọn văn bản rồi sao chép thủ công.'); else setStatus('Đã sao chép transcript.');
          }).catch(() => setError('Không sao chép được transcript.'))}>Sao chép</button><button onClick={download}>Xuất JSON</button></div>
          <div className="at-transcript">{(record.segments?.length ? record.segments : record.chunks).map((chunk, index) => <article key={index}>
            <span className="at-meta">{formatAudioTime(chunk.start)}–{formatAudioTime(chunk.end)} · {record.segments?.length ? 'mốc lời nói' : 'mốc đoạn xử lý'}</span>
            <p>{chunk.text || '(Không nhận diện được lời nói trong đoạn này.)'}</p>
          </article>)}</div>
        </>}
      </section> : record?.complete ? <DictationPractice key={record.sourceRemId} record={record} audioUrl={fileUrl || record.audioUrl}
        onAlignmentChange={async alignment => { await checkpoint({ ...record, ...alignment, updatedAt: Date.now() }); setStatus('Đã lưu timestamp cho audio này trên thiết bị.'); }} />
        : <p className="at-empty">Chưa có bản chép lời hoàn chỉnh. Mở tab Transcript để nhận diện audio.</p>}
    </>}
  </main>;
}

renderWidget(AudioTranscriptWidget);
