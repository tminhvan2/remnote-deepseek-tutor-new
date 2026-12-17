import type {
  DeepSeekSettings,
  ExplanationLanguage,
  ExtractedContext,
  FlashcardDraft,
  TutorAction,
  TutorChatMessage,
} from './types';

export interface OpenAIChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface StreamDeepSeekOptions {
  settings: DeepSeekSettings;
  messages: OpenAIChatMessage[];
  signal?: AbortSignal;
  onDelta?: (delta: { content?: string; reasoning?: string }) => void;
}

export interface DeepSeekResult {
  content: string;
  reasoning: string;
}

function getLanguageInstruction(language: ExplanationLanguage): string {
  switch (language) {
    case 'vi':
      return 'Respond entirely in clear, natural Vietnamese (Tiếng Việt).';
    case 'en':
      return 'Respond entirely in clear, concise English.';
    case 'vi_en':
    default:
      return (
        'Explain in clear, natural Vietnamese (Tiếng Việt). ' +
        'When the selected text is English vocabulary, an idiom, or an English sentence, keep examples in natural English accompanied by concise Vietnamese translations.'
      );
  }
}

export function buildSystemPrompt(settings: DeepSeekSettings): string {
  const parts = [
    'You are DeepSeek Tutor, an expert study assistant embedded inside RemNote.',
    'Your goal is to help learners deeply understand highlighted passages, vocabulary, and study notes quickly and memorably.',
    getLanguageInstruction(settings.language),
    'Formatting guidelines: use concise markdown (bullet points, bold key terms). Avoid verbose filler or repetitive intros.',
  ];

  if (settings.customSystemPrompt.trim()) {
    parts.push(`Additional user instructions:\n${settings.customSystemPrompt.trim()}`);
  }

  return parts.join('\n\n');
}

function formatContextBlock(context: ExtractedContext): string {
  const lines: string[] = [];
  if (context.sourceTitle) {
    const pagePart = context.pageNumber ? ` (Page ${context.pageNumber})` : '';
    lines.push(`Source: ${context.sourceTitle}${pagePart}`);
  }
  lines.push(`Selected text:\n"""\n${context.selectedText}\n"""`);
  if (context.surroundingText && context.surroundingText.trim() !== context.selectedText.trim()) {
    lines.push(`Surrounding context:\n"""\n${context.surroundingText}\n"""`);
  }
  return lines.join('\n\n');
}

export function buildActionPrompt(action: TutorAction, context: ExtractedContext): string {
  const ctxBlock = formatContextBlock(context);

  switch (action) {
    case 'explain':
      return [
        ctxBlock,
        'Task: Focus strictly on explaining the **Selected text** (the exact word, phrase, or excerpt highlighted by the user). Use the Surrounding context ONLY to understand how the selected text functions in that sentence — do NOT drift into explaining unrelated sentences from the surrounding context.',
        '- If the selected text is a word, collocation, idiom, or short phrase: give its core meaning in this exact context, part of speech / nuance (formal/informal/positive/negative), how it works in the surrounding sentence, and 1–2 short memorable examples.',
        '- If the selected text is a full sentence, concept, formula, or paragraph: summarize its core idea clearly, break down key points, and explain why it matters.',
      ].join('\n\n');

    case 'explain_deeper':
      return [
        ctxBlock,
        'Task: Explain this much more deeply.',
        '- Unpack nuances, underlying logic/mechanism or etymology, and subtle implications.',
        '- Compare or contrast with easily confused terms/concepts.',
        '- Highlight 1–2 common misconceptions or pitfalls to watch out for.',
      ].join('\n\n');

    case 'examples':
      return [
        ctxBlock,
        'Task: Provide 4 practical, vivid examples showing how this word/concept is used in real contexts (from everyday life to academic/professional use). Include brief explanations or translations for each example.',
      ].join('\n\n');

    case 'quiz':
      return [
        ctxBlock,
        'Task: Quiz me with 3 short active-recall questions (mix of multiple-choice and quick fill-in/short-answer) to test my real understanding of the selected text.',
        'Format the quiz clearly, and put the **Answer Key & Brief Explanations** together at the very bottom under a `### Đáp án / Answer Key` heading so I can try answering first.',
      ].join('\n\n');

    case 'flashcard':
      return [
        ctxBlock,
        'Task: Create 1 to 3 high-quality spaced-repetition flashcards (RemNote style: atomic, clear, active-recall friendly) based on the selected text.',
        'IMPORTANT: Return ONLY a valid JSON array with no extra prose outside the JSON block, using this exact schema:',
        '```json',
        '[',
        '  {',
        '    "front": "Concise prompt or term (e.g., abandon (v))",',
        '    "back": "Clear, concise answer (e.g., từ bỏ, bỏ lại hoàn toàn — e.g. He abandoned his car on the road.)",',
        '    "extra": "Optional brief nuance, mnemonic, or extra note",',
        '    "direction": "forward"',
        '  }',
        ']',
        '```',
        'Use `"direction": "both"` only when bidirectional recall makes sense (like vocabulary term ↔ meaning); otherwise use `"forward"`.',
      ].join('\n\n');

    case 'chat':
    default:
      return ctxBlock;
  }
}

export function buildConversationMessages(
  settings: DeepSeekSettings,
  context: ExtractedContext,
  history: TutorChatMessage[],
  nextPrompt: string
): OpenAIChatMessage[] {
  const messages: OpenAIChatMessage[] = [
    { role: 'system', content: buildSystemPrompt(settings) },
  ];

  // Build strict alternating (user -> assistant) pairs from valid history turns so
  // DeepSeek (especially deepseek-reasoner) NEVER receives consecutive user/user
  // or assistant/assistant messages after a failed or aborted turn.
  const validPairs: OpenAIChatMessage[] = [];
  let pendingUser: OpenAIChatMessage | null = null;

  for (const msg of history) {
    if (msg.error || !msg.content.trim()) {
      pendingUser = null;
      continue;
    }
    if (msg.role === 'user') {
      pendingUser = { role: 'user', content: msg.content.trim() };
    } else if (msg.role === 'assistant' && pendingUser) {
      validPairs.push(pendingUser);
      validPairs.push({ role: 'assistant', content: msg.content.trim() });
      pendingUser = null;
    }
  }

  // Keep up to the last 5 complete user+assistant pairs (10 messages, always even & starts with user)
  const recentPairs = validPairs.slice(-10);

  if (recentPairs.length === 0) {
    messages.push({ role: 'user', content: nextPrompt });
    return messages;
  }

  // Anchor the selected context on the first user turn if not already present
  const firstUserAlreadyHasContext =
    recentPairs[0]?.role === 'user' &&
    recentPairs[0].content.includes(context.selectedText.slice(0, 40));

  if (!firstUserAlreadyHasContext) {
    messages.push({
      role: 'user',
      content: `We are studying this excerpt:\n\n${formatContextBlock(context)}`,
    });
    messages.push({
      role: 'assistant',
      content: 'Got it. I have the selected excerpt and context ready.',
    });
  }

  for (const msg of recentPairs) {
    messages.push(msg);
  }

  messages.push({ role: 'user', content: nextPrompt });
  return messages;
}

/**
 * Pure helper: parse a single SSE `data: ...` line from OpenAI/DeepSeek streaming responses.
 */
export function parseSseDataLine(line: string): {
  done?: boolean;
  content?: string;
  reasoning?: string;
} | null {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.startsWith('data:')) return null;
  const payload = trimmed.slice(5).trim();
  if (payload === '[DONE]') return { done: true };

  try {
    const json = JSON.parse(payload) as Record<string, any>;
    const delta = json?.choices?.[0]?.delta;
    if (!delta || typeof delta !== 'object') return null;

    const content = typeof delta.content === 'string' ? delta.content : undefined;
    const reasoning =
      typeof delta.reasoning_content === 'string' ? delta.reasoning_content : undefined;

    if (content === undefined && reasoning === undefined) return null;
    return { content, reasoning };
  } catch {
    return null;
  }
}

/**
 * Pure helper: parse FlashcardDraft items from a DeepSeek JSON or markdown-fenced response.
 */
export function parseFlashcardsFromResponse(raw: string): FlashcardDraft[] {
  const text = raw.trim();
  if (!text) return [];

  // Try extracting fenced JSON or raw JSON array
  const fencedMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : text;
  const arrayMatch = candidate.match(/\[[\s\S]*\]/);
  const jsonText = arrayMatch ? arrayMatch[0] : candidate;

  try {
    const parsed = JSON.parse(jsonText);
    const items = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.flashcards)
        ? parsed.flashcards
        : Array.isArray(parsed?.cards)
          ? parsed.cards
          : [];

    const drafts: FlashcardDraft[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || typeof item !== 'object') continue;
      const front = String(item.front ?? item.question ?? '').trim();
      const back = String(item.back ?? item.answer ?? '').trim();
      const extra = item.extra ? String(item.extra).trim() : undefined;
      const direction = item.direction === 'both' ? 'both' : 'forward';
      if (front && back) {
        drafts.push({
          id: `fc_${Date.now()}_${i}`,
          front,
          back,
          extra: extra || undefined,
          direction,
        });
      }
    }
    if (drafts.length > 0) return drafts;
  } catch {
    // Fall through to simple Q/A line parser
  }

  // Fallback parser for "Front: ... / Back: ..." or "Q: ... / A: ..."
  const fallbackCards: FlashcardDraft[] = [];
  const blocks = text.split(/\n{2,}/);
  for (let i = 0; i < blocks.length; i++) {
    const frontMatch = blocks[i].match(/(?:^|\n)\s*(?:\*\*?)?(?:Front|Q|Question|Mặt trước)(?:\*\*?)?\s*[:：]\s*(.+)/i);
    const backMatch = blocks[i].match(/(?:^|\n)\s*(?:\*\*?)?(?:Back|A|Answer|Mặt sau)(?:\*\*?)?\s*[:：]\s*([\s\S]+)/i);
    if (frontMatch?.[1] && backMatch?.[1]) {
      fallbackCards.push({
        id: `fc_fb_${Date.now()}_${i}`,
        front: frontMatch[1].trim(),
        back: backMatch[1].trim(),
        direction: 'forward',
      });
    }
  }
  return fallbackCards;
}

function buildChatCompletionsUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '');
  if (clean.endsWith('/chat/completions')) return clean;
  return `${clean}/chat/completions`;
}

export async function streamDeepSeekChat(options: StreamDeepSeekOptions): Promise<DeepSeekResult> {
  const { settings, messages, signal, onDelta } = options;

  if (!settings.apiKey) {
    throw new Error(
      'Chưa cấu hình DeepSeek API Key. Hãy nhập key trong Settings → Plugins → DeepSeek Explain & Tutor hoặc nhấn nút 🔑 Key ở góc trên.'
    );
  }

  const endpoint = buildChatCompletionsUrl(settings.baseUrl);
  const isReasoner = settings.model.toLowerCase().includes('reasoner');

  const body: Record<string, unknown> = {
    model: settings.model,
    messages,
    stream: true,
  };

  if (!isReasoner) {
    body.temperature = settings.temperature;
  }

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.apiKey}`,
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw err;
    }
    throw new Error(
      `Không thể kết nối đến ${endpoint}. Kiểm tra mạng hoặc CORS/Base URL (${err?.message || 'Network error'}).`
    );
  }

  if (!response.ok) {
    let errDetail = '';
    try {
      const errJson = await response.json();
      errDetail = errJson?.error?.message || JSON.stringify(errJson);
    } catch {
      errDetail = await response.text().catch(() => '');
    }

    if (response.status === 401) {
      throw new Error(`API Key không hợp lệ (401). ${errDetail}`.trim());
    }
    if (response.status === 402) {
      throw new Error(`Tài khoản DeepSeek không đủ số dư (402). ${errDetail}`.trim());
    }
    if (response.status === 429) {
      throw new Error(`Vượt giới hạn tốc độ gọi API (429). Vui lòng thử lại sau. ${errDetail}`.trim());
    }
    throw new Error(`DeepSeek API lỗi (${response.status}): ${errDetail || response.statusText}`);
  }

  const contentType = response.headers.get('content-type') || '';

  // Handle non-streaming JSON fallback gracefully
  if (contentType.includes('application/json') || !response.body) {
    const data = await response.json();
    const msg = data?.choices?.[0]?.message;
    const content = typeof msg?.content === 'string' ? msg.content : '';
    const reasoning = typeof msg?.reasoning_content === 'string' ? msg.reasoning_content : '';
    if (content || reasoning) {
      onDelta?.({ content, reasoning });
    }
    return { content, reasoning };
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let fullContent = '';
  let fullReasoning = '';

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const parsed = parseSseDataLine(line);
        if (!parsed) continue;
        if (parsed.done) break;
        if (parsed.content) {
          fullContent += parsed.content;
        }
        if (parsed.reasoning) {
          fullReasoning += parsed.reasoning;
        }
        if (parsed.content || parsed.reasoning) {
          onDelta?.({ content: parsed.content, reasoning: parsed.reasoning });
        }
      }
    }

    // Flush any remaining buffered line
    if (buffer.trim()) {
      const parsed = parseSseDataLine(buffer);
      if (parsed && !parsed.done) {
        if (parsed.content) fullContent += parsed.content;
        if (parsed.reasoning) fullReasoning += parsed.reasoning;
        if (parsed.content || parsed.reasoning) {
          onDelta?.({ content: parsed.content, reasoning: parsed.reasoning });
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  return { content: fullContent, reasoning: fullReasoning };
}
