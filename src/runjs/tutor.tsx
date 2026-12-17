import React, { useEffect, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import type { RNPlugin } from '@remnote/plugin-sdk';
import { MarkdownContent } from '../components/MarkdownContent';
import { buildActionPrompt, buildConversationMessages, parseFlashcardsFromResponse, streamDeepSeekChat } from '../lib/deepseek';
import { extractContextFromRemId, resolveBestSelectionContext } from '../lib/extractContext';
import { saveExplanationToRemNote, saveFlashcardToRemNote } from '../lib/flashcard';
import type { DeepSeekSettings, ExtractedContext, FlashcardDraft, TutorAction, TutorChatMessage } from '../lib/types';
import { manualContext, parseRemReference, redactError } from './helpers';
import { tutorCss } from './style';

const KEY_STORAGE = 'deepseek-runjs-api-key-v1';
const HISTORY_STORAGE = 'deepseek-runjs-draft-v1';
const ROOT_ID = 'deepseek-runjs-tutor';
const VERSION = '1.0.0';
const actionLabels: Partial<Record<TutorAction, string>> = {
  explain: 'Giải thích đoạn đã chọn', examples: 'Cho ví dụ', quiz: 'Kiểm tra kiến thức',
  flashcard: 'Tạo flashcard', explain_deeper: 'Giải thích sâu hơn',
};
const defaults: DeepSeekSettings = {
  apiKey: '', apiKeySource: 'none', baseUrl: 'https://api.deepseek.com', model: 'deepseek-chat',
  customModel: '', language: 'vi_en', flashcardTargetMode: 'inbox_rem', flashcardInboxName: 'DeepSeek Inbox',
  tableSaveMode: 'outline', customSystemPrompt: '', temperature: 0.4,
};

interface Props { plugin: RNPlugin; scriptRemId?: string }
interface Draft { text: string; messages: TutorChatMessage[]; cards: FlashcardDraft[]; model: string }

export function Tutor({ plugin, scriptRemId }: Props) {
  const [apiKey, setApiKey] = useState('');
  const [remember, setRemember] = useState(false);
  const [model, setModel] = useState('deepseek-chat');
  const [text, setText] = useState('');
  const [reference, setReference] = useState('');
  const [context, setContext] = useState<ExtractedContext | null>(null);
  const [messages, setMessages] = useState<TutorChatMessage[]>([]);
  const [cards, setCards] = useState<FlashcardDraft[]>([]);
  const [followup, setFollowup] = useState('');
  const [busy, setBusy] = useState(false);
  const [operation, setOperation] = useState('');
  const [status, setStatus] = useState('Đang kết nối RemNote…');
  const [error, setError] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const busyRef = useRef(false);
  const operationRef = useRef(false);
  const controller = useRef<AbortController>();
  const savedCards = useRef(new Set<string>());
  const savedMessages = useRef(new Set<string>());
  const transcript = useRef<HTMLDivElement>(null);
  const settings: DeepSeekSettings = { ...defaults, apiKey: apiKey.trim(), apiKeySource: apiKey ? 'local' : 'none', model };

  useEffect(() => {
    let disposed = false;
    Promise.all([
      plugin.storage.getLocal<string>(KEY_STORAGE),
      plugin.storage.getSynced<Draft>(HISTORY_STORAGE),
    ]).then(([key, draft]) => {
      if (disposed) return;
      if (key) { setApiKey(key); setRemember(true); } else setConfigOpen(true);
      if (draft) {
        setText(draft.text || ''); setMessages(draft.messages || []); setCards(draft.cards || []);
        if (draft.model) setModel(draft.model);
        (draft.cards || []).filter(c => c.saved).forEach(c => savedCards.current.add(c.id));
      }
      setStatus('Đã kết nối RemNote.'); setLoaded(true);
    }).catch(err => { if (!disposed) { setError(redactError(err, '')); setLoaded(true); } });
    return () => { disposed = true; controller.current?.abort(); };
  }, [plugin]);

  useEffect(() => {
    if (!loaded || busy) return;
    const timeout = setTimeout(() => {
      // The API key is deliberately excluded from synced drafts.
      plugin.storage.setSynced(HISTORY_STORAGE, { text, messages, cards, model }).catch(() => undefined);
    }, 650);
    return () => clearTimeout(timeout);
  }, [loaded, busy, text, messages, cards, model, plugin]);

  useEffect(() => {
    const pane = transcript.current;
    if (pane) pane.scrollTop = pane.scrollHeight;
  }, [messages]);

  async function runOperation(name: string, action: () => Promise<void>) {
    if (operationRef.current || busyRef.current) return;
    operationRef.current = true; setOperation(name); setError('');
    try { await action(); } catch (err) { setError(redactError(err, apiKey)); }
    finally { operationRef.current = false; setOperation(''); }
  }

  async function readSource() {
    await runOperation('Đọc Rem', async () => {
      const remId = parseRemReference(reference);
      if (remId === scriptRemId) throw new Error('Đây là Rem chứa script. Hãy chọn Rem có nội dung cần học.');
      const source = remId
        ? await extractContextFromRemId(plugin, remId, 'RunJS:reference')
        : await resolveBestSelectionContext(plugin, 'RunJS:selection');
      if (!source || !source.selectedText.trim() || source.sourceRemId === scriptRemId) {
        throw new Error('Chưa đọc được nguồn. Dán nội dung vào ô bên dưới, hoặc nhập đường dẫn của Rem/PDF highlight.');
      }
      setContext(source); setText(source.selectedText); setMessages([]); setCards([]);
      setStatus('Đã đọc nội dung Rem.');
    });
  }

  async function request(action: TutorAction, question?: string) {
    if (busyRef.current || operationRef.current || !loaded) return;
    if (!settings.apiKey) { setConfigOpen(true); setError('Nhập DeepSeek API key trước khi gửi.'); return; }
    const source = context?.selectedText === text.trim() ? context : manualContext(text);
    if (!source.selectedText) { setError('Nhập một đoạn văn hoặc câu hỏi vào ô nội dung.'); return; }
    if (action === 'chat' && !question?.trim()) return;
    busyRef.current = true; setBusy(true); setError(''); setStatus('DeepSeek đang trả lời…');
    controller.current = new AbortController();
    const prompt = question?.trim() || buildActionPrompt(action, source);
    const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const stamp = Date.now();
    const userMessage: TutorChatMessage = { id: `${id}-user`, role: 'user', action, content: prompt, createdAt: stamp };
    const reply: TutorChatMessage = { id, role: 'assistant', action, content: '', reasoning: '', createdAt: stamp };
    const history = messages;
    setMessages([...history, userMessage, reply]); setFollowup('');
    try {
      const result = await streamDeepSeekChat({ settings, messages: buildConversationMessages(settings, source, history, prompt),
        signal: controller.current.signal,
        onDelta: delta => setMessages(previous => previous.map(m => m.id === id ? {
          ...m, content: m.content + (delta.content || ''), reasoning: (m.reasoning || '') + (delta.reasoning || ''),
        } : m)),
      });
      if (!result.content.trim()) throw new Error('DeepSeek chưa trả về nội dung. Hãy thử lại.');
      if (action === 'flashcard') {
        const parsed = parseFlashcardsFromResponse(result.content);
        setCards(parsed);
        if (!parsed.length) throw new Error('Chưa đọc được flashcard từ câu trả lời. Bạn có thể thử tạo lại.');
      }
      setStatus('Đã trả lời.');
    } catch (err) {
      const aborted = err instanceof Error && err.name === 'AbortError';
      const message = aborted ? 'Đã dừng trả lời.' : redactError(err, apiKey);
      setStatus(message);
      if (!aborted) setError(message);
      setMessages(previous => previous.map(m => m.id === id ? { ...m, error: message } : m));
    } finally { busyRef.current = false; setBusy(false); }
  }

  const disabled = !loaded || busy || Boolean(operation);
  const latest = [...messages].reverse().find(m => m.role === 'assistant' && m.content.trim() && !m.error);

  return <main className="tutor" data-ui>
    <header><div><h1>DeepSeek Tutor</h1><small>Học và lưu vào RemNote</small></div><span className="connected">Run JS · {VERSION}</span></header>
    <details open={configOpen} onToggle={e => setConfigOpen(e.currentTarget.open)}>
      <summary>DeepSeek API key {apiKey ? '· đã nhập' : '· chưa nhập'}</summary>
      <div className="config">
        <div><label htmlFor="ds-key">API key</label><input id="ds-key" type="password" autoComplete="off" value={apiKey} disabled={disabled} placeholder="sk-…" onChange={e => setApiKey(e.target.value)} /></div>
        <div><label htmlFor="ds-model">Model</label><select id="ds-model" value={model} disabled={disabled} onChange={e => setModel(e.target.value)}><option value="deepseek-chat">DeepSeek Chat</option><option value="deepseek-reasoner">DeepSeek Reasoner</option></select></div>
        <div className="full"><label className="check"><input type="checkbox" checked={remember} disabled={disabled} onChange={e => setRemember(e.target.checked)} />Nhớ API key trên máy này</label>
          <div className="actions"><button disabled={disabled} onClick={() => runOperation('Lưu key', async () => {
            await plugin.storage.setLocal(KEY_STORAGE, remember ? apiKey.trim() : undefined);
            setStatus(remember ? 'Đã lưu key trên máy này; key không đồng bộ.' : 'Key chỉ dùng trong phiên này.'); setConfigOpen(false);
          })}>Áp dụng</button><button disabled={disabled} onClick={() => runOperation('Xóa key', async () => {
            await plugin.storage.setLocal(KEY_STORAGE, undefined); setApiKey(''); setRemember(false); setStatus('Đã xóa key trên máy này.');
          })}>Xóa key</button></div>
          <small>Key chỉ gửi trực tiếp tới api.deepseek.com. Đoạn cần học và lịch sử sẽ được đồng bộ trong RemNote; API key không nằm trong lịch sử.</small>
        </div>
      </div>
    </details>
    <section className="section">
      <div className="row"><div className="grow"><label htmlFor="ds-source">Rem hoặc PDF highlight (tùy chọn)</label><input id="ds-source" value={reference} disabled={disabled} placeholder="Dán đường dẫn hoặc ID Rem" onChange={e => setReference(e.target.value)} /></div><button disabled={disabled} onClick={readSource}>Đọc Rem</button></div>
      <div style={{ marginTop: 12 }}><label htmlFor="ds-text">Đoạn cần học</label><textarea id="ds-text" value={text} disabled={disabled} placeholder="Dán từ, câu, đoạn văn hoặc nội dung highlight…" onChange={e => { setText(e.target.value); setContext(null); setMessages([]); setCards([]); }} /></div>
      {context && <div className="context">{context.sourceTitle || 'Đã đọc Rem'}{context.pageNumber ? ` · Trang ${context.pageNumber}` : ''}</div>}
      <small>Nội dung chỉ được gửi tới DeepSeek khi bạn bấm một tác vụ hoặc gửi câu hỏi.</small>
      <div className="actions"><button className="primary" disabled={disabled || !text.trim()} onClick={() => request('explain')}>Giải thích</button><button disabled={disabled || !text.trim()} onClick={() => request('examples')}>Ví dụ</button><button disabled={disabled || !text.trim()} onClick={() => request('quiz')}>Quiz</button><button disabled={disabled || !text.trim()} onClick={() => request('flashcard')}>Tạo flashcard</button>{busy && <button onClick={() => controller.current?.abort()}>Dừng</button>}</div>
    </section>
    <div className="status" role="status">{operation || status}</div>{error && <p className="error" role="alert">{error}</p>}
    <section className="section">
      <div className="transcript" ref={transcript} aria-label="Hội thoại DeepSeek">
        {!messages.length && <div className="empty">Câu trả lời sẽ xuất hiện ở đây. Bạn có thể hỏi tiếp hoặc tạo thẻ từ cùng một đoạn.</div>}
        {messages.map(m => <article key={m.id} className={`message ${m.role}`}><small>{m.role === 'user' ? 'Bạn' : 'DeepSeek'}</small>
          {m.role === 'user' ? <div>{actionLabels[m.action || 'chat'] || m.content}</div> : <>
            {m.reasoning && <details><summary>Suy luận</summary><div className="reasoning">{m.reasoning}</div></details>}
            <div className="markdown"><MarkdownContent content={m.content || (m.error ? m.error : 'Đang suy nghĩ…')} /></div></>}
        </article>)}
      </div>
      <form className="inline" style={{ marginTop: 12 }} onSubmit={e => { e.preventDefault(); request('chat', followup); }}><input aria-label="Hỏi tiếp" value={followup} disabled={disabled} placeholder="Hỏi tiếp về đoạn đang học…" onChange={e => setFollowup(e.target.value)} /><button type="submit" disabled={disabled || !followup.trim()}>Gửi</button></form>
      <div className="actions"><button disabled={disabled || !latest || savedMessages.current.has(latest.id)} onClick={() => latest && runOperation('Lưu ghi chú', async () => {
        if (savedMessages.current.has(latest.id)) return;
        await saveExplanationToRemNote(plugin, latest.content, context || manualContext(text), settings);
        savedMessages.current.add(latest.id); setStatus('Đã lưu vào DeepSeek Inbox.');
      })}>Lưu câu trả lời vào RemNote</button><button disabled={disabled || !messages.length} onClick={() => { setMessages([]); setCards([]); setStatus('Đã bắt đầu hội thoại mới.'); }}>Hội thoại mới</button></div>
    </section>
    {cards.length > 0 && <section className="section" aria-label="Flashcards"><label>Flashcards · {cards.length}</label>{cards.map((card, index) => <div className="card" key={card.id}>
      <h3>Thẻ {index + 1}</h3><div className="card-grid">{(['front', 'back'] as const).map(field => <div key={field}><label htmlFor={`${card.id}-${field}`}>{field === 'front' ? 'Mặt trước' : 'Mặt sau'}</label><textarea id={`${card.id}-${field}`} value={card[field]} disabled={disabled || card.saved} onChange={e => setCards(previous => previous.map(c => c.id === card.id ? { ...c, [field]: e.target.value } : c))} /></div>)}</div>
      <div style={{ marginTop: 10 }}><label htmlFor={`${card.id}-extra`}>Chi tiết thêm</label><input id={`${card.id}-extra`} value={card.extra || ''} disabled={disabled || card.saved} onChange={e => setCards(previous => previous.map(c => c.id === card.id ? { ...c, extra: e.target.value } : c))} /></div>
      <div className="save-row"><select aria-label={`Chiều học thẻ ${index + 1}`} value={card.direction} disabled={disabled || card.saved} onChange={e => setCards(previous => previous.map(c => c.id === card.id ? { ...c, direction: e.target.value as 'forward' | 'both' } : c))}><option value="forward">Một chiều</option><option value="both">Hai chiều</option></select><button disabled={disabled || card.saved || !card.front.trim() || !card.back.trim()} onClick={() => runOperation('Lưu flashcard', async () => {
        if (savedCards.current.has(card.id)) return;
        const result = await saveFlashcardToRemNote(plugin, card, context || manualContext(text), settings);
        savedCards.current.add(card.id); setCards(previous => previous.map(c => c.id === card.id ? { ...c, saved: true, savedRemId: result.remId } : c));
        setStatus('Đã lưu flashcard vào DeepSeek Inbox.');
      })}>{card.saved ? 'Đã lưu' : 'Lưu thẻ'}</button></div>
    </div>)}</section>}
    <footer>Lưu vào DeepSeek Inbox. Sau khi mở lại trang chứa code, bấm ▶ Run JS để mở Tutor.</footer>
  </main>;
}

export async function mount(plugin: RNPlugin, options: { scriptRemId?: string } = {}) {
  if (!plugin?.storage || !plugin?.rem || !plugin?.richText) {
    throw new Error('Không tìm thấy RemNote API. Chạy launcher bên trong code block Run JS.');
  }
  const previous = document.getElementById(ROOT_ID);
  if (previous) {
    const container = previous.shadowRoot?.getElementById('app');
    if (container) ReactDOM.unmountComponentAtNode(container);
    previous.remove();
  }
  const root = document.createElement('div'); root.id = ROOT_ID;
  const shadow = root.attachShadow({ mode: 'open' });
  const style = document.createElement('style'); style.textContent = tutorCss;
  const target = document.createElement('div'); target.id = 'app';
  shadow.append(style, target); document.body.appendChild(root);
  ReactDOM.render(<Tutor plugin={plugin} scriptRemId={options.scriptRemId} />, target);
}

(globalThis as any).DeepSeekRunJS = { mount, version: VERSION };
