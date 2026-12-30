import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildDictationExercises, buildDictationUnits, formatDictationTime, getBlankWordTiming, normalizeDictation,
  parseTimestampJson, scoreDictation, type TranscriptRecord,
} from '../lib/transcript';
import {
  ALL_VOCABULARY_SOURCES,
  IELTS_STUDY_ENTRY_COUNT,
  IELTS_VOCABULARY_SOURCE_COUNTS,
  type VocabularySourceFilter,
} from '../lib/ieltsVocabulary';

const VOCAB_SOURCE_BADGES: Array<{
  id: VocabularySourceFilter;
  label: string;
  count: number;
  title: string;
}> = [
  {
    id: 'academic',
    label: 'NAWL 1.2',
    count: IELTS_VOCABULARY_SOURCE_COUNTS.academic,
    title: '957 từ học thuật từ NAWL 1.2 (Charles Browne, Brent Culligan & Joseph Phillips — CC BY-SA 4.0)',
  },
  {
    id: 'general',
    label: 'NGSL 1.2',
    count: IELTS_VOCABULARY_SOURCE_COUNTS.general,
    title: '843 từ nội dung từ NGSL 1.2 (Charles Browne, Brent Culligan & Joseph Phillips — CC BY-SA 4.0)',
  },
  {
    id: 'phrase',
    label: 'Cụm luyện',
    count: IELTS_VOCABULARY_SOURCE_COUNTS.phrase,
    title: '200 cụm từ được biên soạn cho bài luyện nghe chép',
  },
];

export function DictationPractice({ record, audioUrl, onAlignmentChange }: {
  record: TranscriptRecord;
  audioUrl: string;
  onAlignmentChange: (alignment: ReturnType<typeof parseTimestampJson>) => Promise<void>;
}) {
  const [type, setType] = useState<'cloze' | 'sentence'>('cloze');
  const [gapSize, setGapSize] = useState(1);
  const [maxBlanks, setMaxBlanks] = useState(2);
  const [vocabSources, setVocabSources] = useState<VocabularySourceFilter[]>(['academic']);
  const [seed, setSeed] = useState(() => Math.floor(Math.random() * 4294967296));
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<string[]>([]);
  const [elapsed, setElapsed] = useState(0);
  const [checked, setChecked] = useState<boolean[]>([]);
  const [activeBlank, setActiveBlank] = useState(0);
  const [finished, setFinished] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const [autoPlay, setAutoPlay] = useState(true);
  const [skipPlain, setSkipPlain] = useState(true);
  const [error, setError] = useState('');
  const [json, setJson] = useState('');
  const [importing, setImporting] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const inputs = useRef<Array<HTMLInputElement | null>>([]);
  const section = useRef<HTMLElement>(null);
  const stopTimer = useRef<ReturnType<typeof setTimeout>>();
  const replayTimer = useRef<ReturnType<typeof setTimeout>>();
  const autoPlayTimer = useRef<ReturnType<typeof setTimeout>>();
  const endRef = useRef<number | undefined>();
  const startRef = useRef(0);
  const loopRef = useRef(false);
  const autoPlayRef = useRef(true);
  const speedRef = useRef(speed);
  loopRef.current = loop;
  autoPlayRef.current = autoPlay;
  speedRef.current = speed;
  const playGeneration = useRef(0);
  const loopableRef = useRef(true);
  const activeBlankRef = useRef(0);
  const lastSentenceKeyRef = useRef('');

  const totalSentenceCount = useMemo(
    () => buildDictationUnits(record, 'sentence').length,
    [record]
  );
  const units = useMemo(
    () => buildDictationExercises(record, type, gapSize, { seed, maxBlanks, vocabSources, skipPlain: type === 'cloze' && skipPlain }),
    [record, type, gapSize, seed, maxBlanks, vocabSources, skipPlain]
  );
  const safeIndex = units.length > 0 ? Math.min(index, units.length - 1) : 0;
  const unit = units[safeIndex];
  const skippedPlainCount = type === 'cloze' && skipPlain ? Math.max(0, totalSentenceCount - units.length) : 0;
  const sentenceKey = unit ? `${audioUrl}|${safeIndex}|${unit.start ?? ''}|${unit.end ?? ''}` : '';
  const blankPositions = unit?.blanks.flatMap(blank => Array.from({ length: blank.end - blank.start }, (_, offset) => blank.start + offset)) || [];
  const blankWords = blankPositions.map(position => unit.context[position]);
  const allChecked = blankWords.length > 0 && blankWords.every((_, blank) => checked[blank]);
  const result = unit && allChecked ? scoreDictation(answers.join(' '), unit.text)
    : checked[activeBlank] ? scoreDictation(answers[activeBlank] || '', blankWords[activeBlank] || '') : null;
  const clipDuration = Math.max(0, (unit?.end ?? record.duration) - (unit?.start || 0));
  const ratio = Math.min(1, elapsed / Math.max(.01, clipDuration));

  const allSourcesSelected = ALL_VOCABULARY_SOURCES.every(source => vocabSources.includes(source));
  const activeVocabCount = vocabSources.reduce((sum, source) => sum + IELTS_VOCABULARY_SOURCE_COUNTS[source], 0);

  function toggleVocabSource(source: VocabularySourceFilter) {
    let next: VocabularySourceFilter[];
    if (allSourcesSelected) {
      next = [source];
    } else if (vocabSources.includes(source)) {
      const remaining = vocabSources.filter(item => item !== source);
      next = remaining.length > 0 ? remaining : [...ALL_VOCABULARY_SOURCES];
    } else {
      next = ALL_VOCABULARY_SOURCES.filter(item => item === source || vocabSources.includes(item));
    }
    setVocabSources(next);
    if (gapSize === 1 && next.includes('phrase') && (next.length === 1 || source === 'phrase')) {
      setGapSize(3);
    }
  }

  function selectAllVocabSources() {
    setVocabSources([...ALL_VOCABULARY_SOURCES]);
  }

  function focusInput(index = 0, preventScroll = false) { inputs.current[index]?.focus({ preventScroll }); }
  function move(step: number) {
    pause();
    if (!units.length) return;
    const next = Math.max(0, Math.min(units.length - 1, safeIndex + step));
    if (next === safeIndex && step > 0) { setFinished(true); return; }
    setIndex(next);
  }
  function checkAll() { setChecked(blankWords.map(() => true)); }
  function enterBlank(blank: number) {
    if (checked[blank]) {
      if (blank + 1 < blankWords.length) focusInput(blank + 1);
      else move(1);
    } else if (blankWords.every((_, offset) => (answers[offset] || '').trim())) checkAll();
    else setChecked(previous => { const next = [...previous]; next[blank] = true; return next; });
  }
  function shortcuts(e: React.KeyboardEvent) {
    if (e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) return;
    const command = e.ctrlKey || e.metaKey;
    if (e.key === 'F2') { e.preventDefault(); e.stopPropagation(); void play(); }
    else if (command && (e.code === 'Space' || e.key === ' ')) { e.preventDefault(); e.stopPropagation(); void playActiveBlank(); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); pause(); }
    else if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); move(1); }
    else if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); e.stopPropagation(); move(-1); }
    else if (command && e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); move(1); }
  }

  function pause() {
    playGeneration.current++;
    clearTimeout(stopTimer.current);
    clearTimeout(replayTimer.current);
    clearTimeout(autoPlayTimer.current);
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
    if (loopRef.current && loopableRef.current && player) {
      replayTimer.current = setTimeout(() => { void play(); }, 700);
    }
  }

  async function play(options: { isAuto?: boolean; range?: { start: number; end: number }; loopable?: boolean } = {}) {
    pause();
    if (!unit || !audio.current) return;
    const player = audio.current;
    const generation = playGeneration.current;
    loopableRef.current = options.loopable ?? true;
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
      startRef.current = options.range ? options.range.start : Math.max(0, (unit.start || 0) - .08);
      endRef.current = options.range ? options.range.end : Math.min(record.duration, (unit.end ?? record.duration) + .12);
      player.playbackRate = speedRef.current;
      player.currentTime = startRef.current;
      await player.play();
      if (generation !== playGeneration.current) return;
      setPlaying(true);
      scheduleStop();
      focusInput(activeBlankRef.current);
    } catch (err: any) {
      if (generation !== playGeneration.current) return;
      if (options.isAuto && err?.name === 'NotAllowedError') return;
      setError(`${err?.message || 'Không phát được audio.'} Có thể chọn File thay thế ở tab Transcript.`);
    }
  }

  async function playActiveBlank() {
    if (!unit) return;
    const blankTiming = getBlankWordTiming(unit, activeBlankRef.current);
    if (!blankTiming) {
      await play();
      return;
    }
    await play({
      range: {
        start: Math.max(0, blankTiming.start - .08),
        end: Math.min(record.duration, blankTiming.end + .10),
      },
      loopable: false,
    });
  }

  function toggleAutoPlay() {
    const next = !autoPlay;
    setAutoPlay(next);
    autoPlayRef.current = next;
    clearTimeout(autoPlayTimer.current);
    if (next && unit && !playing) {
      void play();
    }
  }

  function toggleSkipPlain() {
    const nextSkip = !skipPlain;
    const current = unit;
    const nextUnits = buildDictationExercises(record, type, gapSize, {
      seed,
      maxBlanks,
      vocabSources,
      skipPlain: type === 'cloze' && nextSkip,
    });
    if (current && nextUnits.length > 0) {
      const exact = nextUnits.findIndex(
        item => item.sentenceText === current.sentenceText && item.start === current.start
      );
      if (exact >= 0) {
        setIndex(exact);
      } else {
        const after = current.start !== undefined
          ? nextUnits.findIndex(item => (item.start ?? -1) >= current.start!)
          : -1;
        setIndex(after >= 0 ? after : 0);
      }
    } else {
      setIndex(0);
    }
    setSkipPlain(nextSkip);
  }

  useEffect(() => {
    setIndex(0);
  }, [record, audioUrl]);
  useEffect(() => {
    if (units.length > 0 && index >= units.length) setIndex(units.length - 1);
  }, [units.length, index]);
  useEffect(() => {
    pause(); setAnswers(Array.from({ length: blankWords.length }, () => '')); setElapsed(0);
    setChecked(blankWords.map(() => false)); setActiveBlank(0); activeBlankRef.current = 0;
    setRevealed(false); setError(''); setFinished(false);
    focusInput(0, true);
  }, [unit, audioUrl]);
  useEffect(() => {
    const changed = sentenceKey && sentenceKey !== lastSentenceKeyRef.current;
    lastSentenceKeyRef.current = sentenceKey;
    if (!changed || !autoPlayRef.current || !unit) return;
    clearTimeout(autoPlayTimer.current);
    autoPlayTimer.current = setTimeout(() => { void play({ isAuto: true }); }, 60);
    return () => { clearTimeout(autoPlayTimer.current); };
  }, [sentenceKey]);
  useEffect(() => {
    if (audio.current) audio.current.playbackRate = speed;
  }, [speed]);
  useEffect(() => () => {
    playGeneration.current++;
    clearTimeout(stopTimer.current); clearTimeout(replayTimer.current); clearTimeout(autoPlayTimer.current);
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
      <button type="button" aria-pressed={type === 'cloze'} onClick={() => { setType('cloze'); setIndex(0); }}>Điền từ / cụm</button>
      <button type="button" aria-pressed={type === 'sentence'} onClick={() => { setType('sentence'); setIndex(0); }}>Toàn bộ câu</button>
    </div>
    {type === 'cloze' && <label className="at-field at-gap-size">Độ dài chỗ trống<select aria-label="Độ dài chỗ trống" value={gapSize} onChange={e => { setGapSize(Number(e.target.value)); setIndex(0); }}>
      {[1, 3, 5, 8].map(value => <option key={value} value={value}>{value === 1 ? 'Một từ' : `Cụm tối đa ${value} từ`}</option>)}
    </select></label>}
    {type === 'cloze' && <div className="at-row">
      <label className="at-field">Số chỗ trống<select aria-label="Số chỗ trống" value={maxBlanks} onChange={e => setMaxBlanks(Number(e.target.value))}>
        {[1, 2, 3].map(value => <option key={value} value={value}>Tối đa {value} chỗ mỗi câu</option>)}
      </select></label>
      <button type="button" onClick={() => setSeed(previous => (previous + 1013904223) >>> 0)}>Đổi blank</button>
    </div>}
    {type === 'cloze' && <div className="at-vocab-picker">
      <div className="at-vocab-header">
        <span>Bộ từ / cụm ưu tiên</span>
        <span className="at-meta">{activeVocabCount.toLocaleString('vi-VN')} / {IELTS_STUDY_ENTRY_COUNT.toLocaleString('vi-VN')} mục</span>
      </div>
      <div className="at-vocab-badges" role="group" aria-label="Chọn bộ từ và cụm từ luyện tập">
        <button type="button" className="at-badge" aria-pressed={allSourcesSelected} onClick={selectAllVocabSources}>
          Tất cả <span className="at-badge-count">{IELTS_STUDY_ENTRY_COUNT.toLocaleString('vi-VN')}</span>
        </button>
        {VOCAB_SOURCE_BADGES.map(item => (
          <button
            key={item.id}
            type="button"
            className="at-badge"
            title={item.title}
            aria-pressed={!allSourcesSelected && vocabSources.includes(item.id)}
            onClick={() => toggleVocabSource(item.id)}
          >
            {item.label} <span className="at-badge-count">{item.count}</span>
          </button>
        ))}
      </div>
      <p className="at-meta at-vocab-attribution">
        957 từ học thuật từ <a href="https://www.newgeneralservicelist.com/new-academic-word-list" target="_blank" rel="noopener noreferrer">NAWL 1.2</a>, 843 từ nội dung từ <a href="https://www.newgeneralservicelist.com/new-general-service-list" target="_blank" rel="noopener noreferrer">NGSL 1.2</a> và 200 cụm được biên soạn cho bài luyện. NGSL/NAWL: Charles Browne, Brent Culligan và Joseph Phillips. Dữ liệu được điều chỉnh theo <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a>. Đây là bộ ôn tập, không phải danh sách chính thức của IELTS.
      </p>
    </div>}
    <p className="at-meta">Luôn nghe cả câu. {type === 'cloze' && (skipPlain
      ? `Chỉ luyện câu có từ/cụm thuộc ${activeVocabCount.toLocaleString('vi-VN')} mục đang chọn; bỏ qua câu thường không có blank phù hợp.`
      : `Blank ngẫu nhiên ưu tiên ${activeVocabCount.toLocaleString('vi-VN')} mục từ/cụm đang chọn; nếu câu không có mục phù hợp, dùng từ nội dung khác.`)}</p>
    {!record.words?.length && <p className="at-notice">{record.segments?.length
      ? 'Có mốc theo đoạn. Bài theo từ/cụm/câu sẽ phát đoạn chứa đáp án; cần mốc từng từ để cắt sát hơn.'
      : 'Transcript này chưa có mốc từng từ/câu. Bài luyện phát đoạn gốc chứa đáp án (tối đa 110 giây). Nhận diện lại bằng Deepgram hoặc nhập timestamp bên dưới để nghe đúng từ hoặc cụm.'}</p>}
    {totalSentenceCount > 0 ? <div className="at-player-card">
      {unit && <div className="at-player-bar">
        <button type="button" className="at-play" aria-label={playing ? 'Dừng audio' : 'Phát audio'} title="F2: nghe lại cả câu" onClick={() => { if (playing) pause(); else void play(); }}>
          <svg viewBox="0 0 24 24" aria-hidden="true">{playing ? <path d="M7 5h4v14H7zm6 0h4v14h-4z" /> : <path d="m8 4 12 8-12 8z" />}</svg>
        </button>
        <button type="button" className="at-round" aria-label="Nghe lại" onClick={() => void play()}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M20 7v5h-5M20 12a8 8 0 1 0-2.3 5.7" /></svg></button>
        <div className="at-play-progress" role="progressbar" aria-label="Tiến độ đoạn nghe" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)}><span style={{ width: `${ratio * 100}%` }} /></div>
        <span className="at-meta at-play-time">{formatDictationTime(elapsed)}/{formatDictationTime(clipDuration)}</span>
        <label className="at-speed"><span className="at-sr-only">Tốc độ</span><select aria-label="Tốc độ" value={speed} onChange={e => setSpeed(Number(e.target.value))}>{[.5, .75, 1, 1.25].map(value => <option key={value} value={value}>{value}×</option>)}</select></label>
        <button type="button" className="at-round" aria-label="Lặp lại audio" aria-pressed={loop} title="Lặp lại câu hiện tại" onClick={() => { setLoop(!loop); if (loop) clearTimeout(replayTimer.current); }}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m17 2 4 4-4 4M3 11V8a2 2 0 0 1 2-2h16M7 22l-4-4 4-4m14-1v3a2 2 0 0 1-2 2H3" /></svg></button>
      </div>}
      <div className="at-player-toggles">
        <button
          type="button"
          className="at-autoplay-btn"
          aria-pressed={autoPlay}
          title="Tự động phát audio mỗi khi chuyển sang câu mới"
          onClick={toggleAutoPlay}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
            <path d="M5 6.5v11l8.5-5.5L5 6.5Z" />
            <path d="M16.5 8.5a5 5 0 0 1 0 7" strokeLinecap="round" />
            <path d="M19.2 6a8.5 8.5 0 0 1 0 12" strokeLinecap="round" />
          </svg>
          <span>Tự phát audio trong câu</span>
        </button>
        {type === 'cloze' && <button
          type="button"
          className="at-autoplay-btn"
          aria-pressed={skipPlain}
          title="Bỏ qua câu thường không có từ/cụm thuộc bộ đang chọn (không next tới câu không có blank)"
          onClick={toggleSkipPlain}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
            <path d="M5 6.5v11l8-5.5-8-5.5Z" strokeLinejoin="round" />
            <path d="M17.5 6.5v11" strokeLinecap="round" />
          </svg>
          <span>Bỏ qua câu thường</span>
        </button>}
      </div>
      {unit ? <>
      <div className="at-exercise-nav">
        <button type="button" className="at-round" aria-label="Câu trước" title="Câu trước (Alt + ←)" disabled={safeIndex <= 0} onClick={() => move(-1)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m15 6-6 6 6 6" />
          </svg>
        </button>
        <div className="at-exercise-title">
          <h2>Câu {safeIndex + 1} / {units.length}</h2>
          {skippedPlainCount > 0 && <span className="at-meta">Đã bỏ qua {skippedPlainCount} câu thường</span>}
        </div>
        <button type="button" className="at-round" aria-label="Câu tiếp" title="Câu tiếp (Alt + →)" disabled={safeIndex >= units.length - 1} onClick={() => move(1)}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m9 6 6 6-6 6" />
          </svg>
        </button>
      </div>
      <audio ref={audio} src={audioUrl} preload="none" onEnded={finishClip} onTimeUpdate={() => {
        if (audio.current) setElapsed(Math.max(0, Math.min(clipDuration, audio.current.currentTime - (unit.start || 0))));
        if (endRef.current !== undefined && audio.current && audio.current.currentTime >= endRef.current) finishClip();
      }} onError={() => { pause(); setError('Không mở được audio. Chọn File thay thế ở tab Transcript.'); }} />
      <form onSubmit={e => { e.preventDefault(); e.stopPropagation(); if (allChecked) move(1); else { checkAll(); focusInput(activeBlankRef.current); } }} aria-label="Gõ nội dung bạn nghe được">
        <div className="at-word-line">{unit.context.map((word, position) => {
          const blank = blankPositions.indexOf(position);
          if (blank < 0) return <span className="at-context-word" key={position}>{word}</span>;
          const correct = checked[blank] ? normalizeDictation(answers[blank] || '') === normalizeDictation(word) : undefined;
          return <input key={position} id={blank === 0 ? 'at-answer' : undefined} ref={element => { inputs.current[blank] = element; }}
            className={`at-word-input${correct === true ? ' is-correct' : correct === false ? ' is-wrong' : ''}`}
            aria-label={`Từ cần điền ${blank + 1}`} aria-invalid={correct === false} value={answers[blank] || ''}
            style={{ width: `${Math.max(3, Math.min(16, Math.max(word.length, (answers[blank] || '').length) + 1))}ch` }}
            autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} maxLength={100}
            onFocus={() => { setActiveBlank(blank); activeBlankRef.current = blank; }}
            onChange={e => { const text = e.target.value; setAnswers(previous => { const next = [...previous]; next[blank] = text; return next; }); setChecked(previous => { const next = [...previous]; next[blank] = false; return next; }); }}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing || (e.nativeEvent as KeyboardEvent).keyCode === 229) return;
              if (e.key === ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
                e.preventDefault(); e.stopPropagation(); focusInput(Math.min(blankWords.length - 1, blank + 1));
              } else if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) { e.preventDefault(); e.stopPropagation(); if (!e.repeat) enterBlank(blank);
              } else if (e.key === 'Backspace' && !(answers[blank] || '') && blank > 0) { e.preventDefault(); e.stopPropagation(); focusInput(blank - 1); }
            }} />;
        })}</div>
        <div className="at-row at-between"><span className="at-meta">Enter: kiểm tra · Enter lần nữa: ô/câu tiếp</span><button className="at-check-answer" type="submit" disabled={!answers.some(answer => answer.trim())}>{allChecked ? 'Câu tiếp' : 'Kiểm tra'}</button></div>
        <div className="at-row">
          <button type="button" onClick={() => setRevealed(!revealed)}>{revealed ? 'Ẩn đáp án' : 'Xem đáp án'}</button></div>
      </form>
      {(result || revealed) && <div className="at-feedback" aria-live="polite">
        {result && <p>{result.correct ? 'Chính xác.' : `${result.accuracy}% · ${result.errors} lỗi thêm, thiếu hoặc sai từ.`}</p>}
        <p><strong>{revealed || allChecked ? 'Đáp án: ' : `Đáp án ô ${activeBlank + 1}: `}</strong>{revealed || allChecked ? unit.text : blankWords[activeBlank]}</p>
      </div>}
      {finished && <p role="status">Đã tới câu cuối. Dùng Câu trước để ôn lại hoặc Đổi blank để luyện bộ chỗ trống khác.</p>}
      <p className="at-meta">Space/Tab: ô tiếp · Backspace ở ô trống: ô trước. F2: nghe lại cả câu · Ctrl/⌘ + Space: nghe lại từ ở ô trống · Esc: dừng · Alt + ←/→: đổi câu · Ctrl/⌘ + Enter: câu tiếp. Bỏ qua viết hoa, dấu câu; giữ dấu tiếng Việt.</p>
      </> : <div className="at-empty at-skip-empty">
        <p>Không có câu nào khớp bộ từ/cụm đang chọn trong audio này (đã bỏ qua {skippedPlainCount} câu thường).</p>
        <button type="button" onClick={toggleSkipPlain}>Tắt &ldquo;Bỏ qua câu thường&rdquo;</button>
      </div>}
    </div> : <p>Không có lời nói để tạo bài luyện.</p>}
    <details className="at-import"><summary>Nhập timestamp thật (JSON)</summary>
      <p className="at-meta">Dùng đúng audio này. Thời gian tính bằng giây. Nhận words[] (word/start/end), segments[] (text/start/end), hoặc JSON WhisperX.</p>
      <label className="at-field" htmlFor="at-timestamps">Dữ liệu timestamp</label>
      <textarea id="at-timestamps" value={json} onChange={e => setJson(e.target.value)} rows={5} spellCheck={false} />
      <button type="button" disabled={!json.trim() || importing} onClick={() => void importAlignment()}>{importing ? 'Đang lưu…' : 'Dùng timestamp này'}</button>
    </details>
    {error && <p role="alert" className="at-error">{error}</p>}
  </section>;
}
