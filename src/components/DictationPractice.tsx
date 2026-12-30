import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildDictationUnits, formatAudioTime, parseTimestampJson, scoreDictation,
  type DictationMode, type TranscriptRecord,
} from '../lib/transcript';

export function DictationPractice({ record, audioUrl, onAlignmentChange }: {
  record: TranscriptRecord;
  audioUrl: string;
  onAlignmentChange: (alignment: ReturnType<typeof parseTimestampJson>) => Promise<void>;
}) {
  const [mode, setMode] = useState<DictationMode>('sentence');
  const [phraseWords, setPhraseWords] = useState(5);
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState('');
  const [checked, setChecked] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const [error, setError] = useState('');
  const [json, setJson] = useState('');
  const [importing, setImporting] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const stopTimer = useRef<ReturnType<typeof setTimeout>>();
  const replayTimer = useRef<ReturnType<typeof setTimeout>>();
  const endRef = useRef<number | undefined>();
  const startRef = useRef(0);
  const loopRef = useRef(false);
  const speedRef = useRef(speed);
  loopRef.current = loop;
  speedRef.current = speed;
  const playGeneration = useRef(0);
  const units = useMemo(() => buildDictationUnits(record, mode, phraseWords), [record, mode, phraseWords]);
  const unit = units[Math.min(index, units.length - 1)];
  const result = checked && unit ? scoreDictation(answer, unit.text) : null;

  function pause() {
    playGeneration.current++;
    clearTimeout(stopTimer.current);
    clearTimeout(replayTimer.current);
    endRef.current = undefined;
    audio.current?.pause();
    setPlaying(false);
  }

  function scheduleStop() {
    clearTimeout(stopTimer.current);
    const player = audio.current;
    if (!player || player.paused || endRef.current === undefined) return;
    const remaining = endRef.current - player.currentTime;
    if (remaining <= .015) { finishClip(); return; }
    // Recheck the media clock: a network stall must not truncate a clip in wall-clock time.
    stopTimer.current = setTimeout(scheduleStop, Math.max(15, Math.min(100, remaining / player.playbackRate * 1000)));
  }

  function finishClip() {
    const player = audio.current;
    endRef.current = undefined;
    player?.pause();
    clearTimeout(stopTimer.current);
    clearTimeout(replayTimer.current);
    setPlaying(false);
    if (loopRef.current && player) {
      replayTimer.current = setTimeout(() => { void play(); }, 700);
    }
  }

  async function play() {
    pause();
    if (!unit || !audio.current) return;
    const player = audio.current;
    const generation = playGeneration.current;
    setError('');
    try {
      if (player.readyState < 1) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => { cleanup(); reject(new Error('Chưa tải được audio.')); }, 15000);
          const loaded = () => { cleanup(); resolve(); };
          const failed = () => { cleanup(); reject(new Error('Không phát được audio.')); };
          const cleanup = () => {
            clearTimeout(timer);
            player.removeEventListener('loadedmetadata', loaded);
            player.removeEventListener('error', failed);
          };
          player.addEventListener('loadedmetadata', loaded, { once: true });
          player.addEventListener('error', failed, { once: true });
          player.load();
        });
      }
      if (generation !== playGeneration.current) return;
      startRef.current = Math.max(0, (unit.start || 0) - .08);
      endRef.current = Math.min(record.duration, (unit.end ?? record.duration) + .12);
      player.playbackRate = speedRef.current;
      player.currentTime = startRef.current;
      await player.play();
      if (generation !== playGeneration.current) return;
      setPlaying(true);
      scheduleStop();
      input.current?.focus();
    } catch (err: any) {
      if (generation === playGeneration.current) setError(`${err?.message || 'Không phát được audio.'} Có thể chọn File thay thế ở tab Transcript.`);
    }
  }

  useEffect(() => {
    pause(); setIndex(0); setAnswer(''); setChecked(false); setRevealed(false);
  }, [record, mode, phraseWords, audioUrl]);
  useEffect(() => {
    pause(); setAnswer(''); setChecked(false); setRevealed(false); setError('');
  }, [index]);
  useEffect(() => {
    if (audio.current) audio.current.playbackRate = speed;
  }, [speed]);
  useEffect(() => () => {
    playGeneration.current++;
    clearTimeout(stopTimer.current); clearTimeout(replayTimer.current);
    audio.current?.pause();
  }, []);

  async function importAlignment() {
    if (importing) return;
    setImporting(true); setError('');
    try { await onAlignmentChange(parseTimestampJson(json, record.duration)); setJson(''); }
    catch (err: any) { setError(err?.message || 'Không nhập được timestamp.'); }
    finally { setImporting(false); }
  }

  return <section aria-label="Luyện dictation" className="at-practice">
    <div className="at-row">
      <label className="at-field">Đơn vị luyện<select value={mode} onChange={e => setMode(e.target.value as DictationMode)}>
        <option value="word">Từ</option><option value="phrase">Cụm từ</option><option value="sentence">Câu</option>
      </select></label>
      <label className="at-field">Tốc độ<select value={speed} onChange={e => setSpeed(Number(e.target.value))}>
        {[.5, .75, 1, 1.25].map(value => <option key={value} value={value}>{value}×</option>)}
      </select></label>
    </div>
    {mode === 'phrase' && <label className="at-field">Số từ tối đa mỗi cụm<select value={phraseWords} onChange={e => setPhraseWords(Number(e.target.value))}>
      {[3, 5, 8, 10].map(value => <option key={value} value={value}>{value} từ</option>)}
    </select></label>}
    {!record.words?.length && <p className="at-notice">{record.segments?.length
      ? 'Có mốc theo đoạn. Bài theo từ/cụm/câu sẽ phát đoạn chứa đáp án; cần mốc từng từ để cắt sát hơn.'
      : 'Transcript này chưa có mốc từng từ/câu. Bài luyện phát đoạn gốc chứa đáp án (tối đa 110 giây). Nhận diện lại bằng Deepgram hoặc nhập timestamp bên dưới để nghe đúng từ hoặc cụm.'}</p>}
    {!!record.words?.length && <p className="at-meta">Đã có timestamp từng từ · {record.words.length} từ. Bài luyện dùng mốc của từ đầu và từ cuối trong mỗi cụm/câu.</p>}
    {unit ? <>
      <div className="at-row at-between"><h2>Bài {Math.min(index + 1, units.length)} / {units.length}</h2>
        <span className="at-meta">{formatAudioTime(unit.start || 0)}–{formatAudioTime(unit.end || record.duration)}</span></div>
      <div className="at-row">
        <button className="at-primary" onClick={() => { if (playing) pause(); else void play(); }}>{playing ? 'Dừng' : unit.timing === 'word' ? 'Nghe đoạn luyện' : 'Nghe đoạn chứa đáp án'}</button>
        <label className="at-check"><input type="checkbox" checked={loop} onChange={e => { setLoop(e.target.checked); if (!e.target.checked) clearTimeout(replayTimer.current); }} />Lặp lại</label>
      </div>
      <audio ref={audio} src={audioUrl} preload="none" onEnded={finishClip} onTimeUpdate={() => {
        if (endRef.current !== undefined && audio.current && audio.current.currentTime >= endRef.current) finishClip();
      }} onError={() => { pause(); setError('Không mở được audio. Chọn File thay thế ở tab Transcript.'); }} />
      <form onSubmit={e => { e.preventDefault(); setChecked(true); }}>
        <label className="at-field" htmlFor="at-answer">Gõ nội dung bạn nghe được</label>
        <textarea id="at-answer" ref={input} value={answer} onChange={e => { setAnswer(e.target.value); setChecked(false); }}
          autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} rows={3} maxLength={5000}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); setChecked(true); } }} />
        <div className="at-row"><button type="submit" disabled={!answer.trim()}>Kiểm tra</button>
          <button type="button" onClick={() => setRevealed(!revealed)}>{revealed ? 'Ẩn đáp án' : 'Xem đáp án'}</button></div>
      </form>
      {(result || revealed) && <div className="at-feedback" aria-live="polite">
        {result && <p>{result.correct ? 'Chính xác.' : `${result.accuracy}% · ${result.errors} lỗi thêm, thiếu hoặc sai từ.`}</p>}
        <p><strong>Đáp án: </strong>{unit.text}</p>
      </div>}
      <p className="at-meta">Bỏ qua viết hoa và dấu câu; vẫn kiểm tra dấu tiếng Việt. Enter: kiểm tra · Shift+Enter: xuống dòng.</p>
      <div className="at-row at-between"><button disabled={index <= 0} onClick={() => setIndex(i => i - 1)}>Bài trước</button>
        <button disabled={index >= units.length - 1} onClick={() => setIndex(i => i + 1)}>Bài tiếp</button></div>
    </> : <p>Không có lời nói để tạo bài luyện.</p>}
    <details className="at-import"><summary>Nhập timestamp thật (JSON)</summary>
      <p className="at-meta">Dùng đúng audio này. Thời gian tính bằng giây. Nhận words[] (word/start/end), segments[] (text/start/end), hoặc JSON WhisperX.</p>
      <label className="at-field" htmlFor="at-timestamps">Dữ liệu timestamp</label>
      <textarea id="at-timestamps" value={json} onChange={e => setJson(e.target.value)} rows={5} spellCheck={false} />
      <button disabled={!json.trim() || importing} onClick={() => void importAlignment()}>{importing ? 'Đang lưu…' : 'Dùng timestamp này'}</button>
    </details>
    {error && <p role="alert" className="at-error">{error}</p>}
  </section>;
}
