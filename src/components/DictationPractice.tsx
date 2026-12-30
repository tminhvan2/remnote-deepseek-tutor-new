import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildDictationExercises, formatDictationTime, normalizeDictation, parseTimestampJson, scoreDictation,
  type TranscriptRecord,
} from '../lib/transcript';

export function DictationPractice({ record, audioUrl, onAlignmentChange }: {
  record: TranscriptRecord;
  audioUrl: string;
  onAlignmentChange: (alignment: ReturnType<typeof parseTimestampJson>) => Promise<void>;
}) {
  const [type, setType] = useState<'cloze' | 'sentence'>('cloze');
  const [gapSize, setGapSize] = useState(1);
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<string[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const [checked, setChecked] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const [error, setError] = useState('');
  const [json, setJson] = useState('');
  const [importing, setImporting] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const inputs = useRef<Array<HTMLInputElement | null>>([]);
  const section = useRef<HTMLElement>(null);
  const stopTimer = useRef<ReturnType<typeof setTimeout>>();
  const replayTimer = useRef<ReturnType<typeof setTimeout>>();
  const endRef = useRef<number | undefined>();
  const startRef = useRef(0);
  const loopRef = useRef(false);
  const speedRef = useRef(speed);
  loopRef.current = loop;
  speedRef.current = speed;
  const playGeneration = useRef(0);
  const units = useMemo(() => buildDictationExercises(record, type, gapSize), [record, type, gapSize]);
  const unit = units[Math.min(index, units.length - 1)];
  const result = checked && unit ? scoreDictation(answers.join(' '), unit.text) : null;
  const blankWords = unit?.context.slice(unit.blankStart, unit.blankEnd) || [];
  const clipDuration = Math.max(0, (unit?.end ?? record.duration) - (unit?.start || 0));
  const ratio = Math.min(1, elapsed / Math.max(.01, clipDuration));

  function focusInput(index = 0, preventScroll = false) { inputs.current[index]?.focus({ preventScroll }); }
  function move(step: number) { setIndex(i => Math.max(0, Math.min(units.length - 1, i + step))); }
  function shortcuts(e: React.KeyboardEvent) {
    if (e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) return;
    const command = e.ctrlKey || e.metaKey;
    if (e.key === 'F2' || (command && (e.code === 'Space' || e.key === ' '))) { e.preventDefault(); void play(); }
    else if (e.key === 'Escape') { e.preventDefault(); pause(); }
    else if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); move(1); }
    else if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); move(-1); }
    else if (command && e.key === 'Enter') { e.preventDefault(); move(1); }
  }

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
      focusInput();
    } catch (err: any) {
      if (generation === playGeneration.current) setError(`${err?.message || 'Không phát được audio.'} Có thể chọn File thay thế ở tab Transcript.`);
    }
  }

  useEffect(() => {
    setIndex(0);
  }, [record, audioUrl]);
  useEffect(() => {
    pause(); setAnswers(Array.from({ length: blankWords.length }, () => '')); setElapsed(0);
    setChecked(false); setRevealed(false); setError('');
    focusInput(0, true);
  }, [unit, audioUrl]);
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

  return <section ref={section} aria-label="Luyện dictation" className="at-practice" onKeyDown={shortcuts}>
    <div className="at-exercise-types" aria-label="Kiểu bài luyện">
      <button aria-pressed={type === 'cloze'} onClick={() => { setType('cloze'); setIndex(0); }}>Điền từ / cụm</button>
      <button aria-pressed={type === 'sentence'} onClick={() => { setType('sentence'); setIndex(0); }}>Toàn bộ câu</button>
    </div>
    {type === 'cloze' && <label className="at-field at-gap-size">Độ dài chỗ trống<select aria-label="Độ dài chỗ trống" value={gapSize} onChange={e => { setGapSize(Number(e.target.value)); setIndex(0); }}>
      {[1, 3, 5, 8].map(value => <option key={value} value={value}>{value === 1 ? 'Một từ' : `Cụm tối đa ${value} từ`}</option>)}
    </select></label>}
    {!record.words?.length && <p className="at-notice">{record.segments?.length
      ? 'Có mốc theo đoạn. Bài theo từ/cụm/câu sẽ phát đoạn chứa đáp án; cần mốc từng từ để cắt sát hơn.'
      : 'Transcript này chưa có mốc từng từ/câu. Bài luyện phát đoạn gốc chứa đáp án (tối đa 110 giây). Nhận diện lại bằng Deepgram hoặc nhập timestamp bên dưới để nghe đúng từ hoặc cụm.'}</p>}
    {unit ? <div className="at-player-card">
      <div className="at-player-bar">
        <button className="at-play" aria-label={playing ? 'Dừng audio' : 'Phát audio'} title="Ctrl/⌘ + Space: nghe lại" onClick={() => { if (playing) pause(); else void play(); }}>
          <svg viewBox="0 0 24 24" aria-hidden="true">{playing ? <path d="M7 5h4v14H7zm6 0h4v14h-4z" /> : <path d="m8 4 12 8-12 8z" />}</svg>
        </button>
        <button className="at-round" aria-label="Nghe lại" onClick={() => void play()}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M20 7v5h-5M20 12a8 8 0 1 0-2.3 5.7" /></svg></button>
        <div className="at-play-progress" role="progressbar" aria-label="Tiến độ đoạn nghe" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)}><span style={{ width: `${ratio * 100}%` }} /></div>
        <span className="at-meta at-play-time">{formatDictationTime(elapsed)}/{formatDictationTime(clipDuration)}</span>
        <label className="at-speed"><span className="at-sr-only">Tốc độ</span><select aria-label="Tốc độ" value={speed} onChange={e => setSpeed(Number(e.target.value))}>{[.5, .75, 1, 1.25].map(value => <option key={value} value={value}>{value}×</option>)}</select></label>
        <button className="at-round" aria-label="Lặp lại audio" aria-pressed={loop} onClick={() => { setLoop(!loop); if (loop) clearTimeout(replayTimer.current); }}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m17 2 4 4-4 4M3 11V8a2 2 0 0 1 2-2h16M7 22l-4-4 4-4m14-1v3a2 2 0 0 1-2 2H3" /></svg></button>
      </div>
      <div className="at-exercise-nav"><button className="at-round" aria-label="Bài trước" disabled={index <= 0} onClick={() => move(-1)}>‹</button>
        <h2>Bài {Math.min(index + 1, units.length)} / {units.length}</h2>
        <button className="at-round" aria-label="Bài tiếp" disabled={index >= units.length - 1} onClick={() => move(1)}>›</button></div>
      <audio ref={audio} src={audioUrl} preload="none" onEnded={finishClip} onTimeUpdate={() => {
        if (audio.current) setElapsed(Math.max(0, Math.min(clipDuration, audio.current.currentTime - (unit.start || 0))));
        if (endRef.current !== undefined && audio.current && audio.current.currentTime >= endRef.current) finishClip();
      }} onError={() => { pause(); setError('Không mở được audio. Chọn File thay thế ở tab Transcript.'); }} />
      <form onSubmit={e => { e.preventDefault(); setChecked(true); }} aria-label="Gõ nội dung bạn nghe được">
        <div className="at-word-line">{unit.context.map((word, position) => {
          if (position < unit.blankStart || position >= unit.blankEnd) return <span className="at-context-word" key={position}>{word}</span>;
          const blank = position - unit.blankStart;
          const correct = checked ? normalizeDictation(answers[blank] || '') === normalizeDictation(word) : undefined;
          return <input key={position} id={blank === 0 ? 'at-answer' : undefined} ref={element => { inputs.current[blank] = element; }}
            className={`at-word-input${correct === true ? ' is-correct' : correct === false ? ' is-wrong' : ''}`}
            aria-label={`Từ cần điền ${blank + 1}`} aria-invalid={correct === false} value={answers[blank] || ''}
            style={{ width: `${Math.max(3, Math.min(16, Math.max(word.length, (answers[blank] || '').length) + 1))}ch` }}
            autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} maxLength={100}
            onChange={e => { const text = e.target.value; setAnswers(previous => { const next = [...previous]; next[blank] = text; return next; }); setChecked(false); }}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
              if (e.key === ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
                e.preventDefault(); focusInput(Math.min(blankWords.length - 1, blank + 1));
              } else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); setChecked(true);
              } else if (e.key === 'Backspace' && !(answers[blank] || '') && blank > 0) { e.preventDefault(); focusInput(blank - 1); }
            }} />;
        })}</div>
        <div className="at-row at-between"><span className="at-meta">Space: sang từ · Enter: kiểm tra</span><button className="at-check-answer" type="submit" disabled={!answers.some(answer => answer.trim())}>Kiểm tra</button></div>
        <div className="at-row">
          <button type="button" onClick={() => setRevealed(!revealed)}>{revealed ? 'Ẩn đáp án' : 'Xem đáp án'}</button></div>
      </form>
      {(result || revealed) && <div className="at-feedback" aria-live="polite">
        {result && <p>{result.correct ? 'Chính xác.' : `${result.accuracy}% · ${result.errors} lỗi thêm, thiếu hoặc sai từ.`}</p>}
        <p><strong>Đáp án: </strong>{unit.text}</p>
      </div>}
      <p className="at-meta">F2 hoặc Ctrl/⌘ + Space: nghe lại · Esc: dừng · Alt + ←/→: đổi bài · Ctrl/⌘ + Enter: bài tiếp. Tab/Shift+Tab để chuyển ô. Bỏ qua viết hoa, dấu câu; giữ dấu tiếng Việt.</p>
    </div> : <p>Không có lời nói để tạo bài luyện.</p>}
    <details className="at-import"><summary>Nhập timestamp thật (JSON)</summary>
      <p className="at-meta">Dùng đúng audio này. Thời gian tính bằng giây. Nhận words[] (word/start/end), segments[] (text/start/end), hoặc JSON WhisperX.</p>
      <label className="at-field" htmlFor="at-timestamps">Dữ liệu timestamp</label>
      <textarea id="at-timestamps" value={json} onChange={e => setJson(e.target.value)} rows={5} spellCheck={false} />
      <button disabled={!json.trim() || importing} onClick={() => void importAlignment()}>{importing ? 'Đang lưu…' : 'Dùng timestamp này'}</button>
    </details>
    {error && <p role="alert" className="at-error">{error}</p>}
  </section>;
}
