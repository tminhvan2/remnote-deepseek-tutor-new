import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseFlashcardsFromResponse,
  parseSseDataLine,
  buildActionPrompt,
  buildConversationMessages,
} from '../src/lib/deepseek';
import {
  extractRemIdFromArgs,
  parsePdfHighlightData,
  buildSurroundingSnippet,
  hasImageRichTextElement,
} from '../src/lib/extractHelpers';
import { shouldConsumeIncomingRequest } from '../src/lib/dispatchHelpers';
import {
  buildSimpleTableHtml,
  isSectionLeadInLine,
  parseMarkdownToOutlineTree,
  sanitizeExplanationLineForRemNote,
} from '../src/lib/markdownOutline';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MarkdownContent } from '../src/components/MarkdownContent';
import type { DeepSeekSettings, ExtractedContext } from '../src/lib/types';

test('extractRemIdFromArgs handles all RemNote menu callback shapes', () => {
  assert.equal(extractRemIdFromArgs('rem_123'), 'rem_123');
  assert.equal(extractRemIdFromArgs({ remId: 'rem_abc' }), 'rem_abc');
  assert.equal(extractRemIdFromArgs({ highlightRemId: 'hl_456' }), 'hl_456');
  assert.equal(extractRemIdFromArgs({ rem: { _id: 'rem_obj' } }), 'rem_obj');
  assert.equal(extractRemIdFromArgs({ remIds: ['rem_first', 'rem_second'] }), 'rem_first');
  assert.equal(extractRemIdFromArgs(undefined), undefined);
  assert.equal(extractRemIdFromArgs({}), undefined);
});

test('parsePdfHighlightData parses text highlight and surrounding context', () => {
  const raw = JSON.stringify({
    content: {
      text: 'abandon means to leave someone behind',
      textBefore: 'The word',
      textAfter: 'permanently, often without intending to return.',
    },
    position: {
      pageNumber: 12,
      boundingRect: { pageNumber: 12, width: 580, height: 837 },
    },
  });

  const parsed = parsePdfHighlightData(raw);
  assert.equal(parsed.text, 'abandon means to leave someone behind');
  assert.equal(parsed.textBefore, 'The word');
  assert.equal(parsed.textAfter, 'permanently, often without intending to return.');
  assert.equal(parsed.pageNumber, 12);
  assert.equal(parsed.imageUrl, undefined);

  const snippet = buildSurroundingSnippet(parsed.text!, parsed.textBefore, parsed.textAfter);
  assert.equal(
    snippet,
    'The word abandon means to leave someone behind permanently, often without intending to return.'
  );
});

test('parsePdfHighlightData detects area image highlights and invalid JSON safely', () => {
  const areaRaw = JSON.stringify({
    content: { imageUrl: 'https://example.com/area.png' },
    position: { boundingRect: { pageNumber: 7 } },
  });
  const parsedArea = parsePdfHighlightData(areaRaw);
  assert.equal(parsedArea.imageUrl, 'https://example.com/area.png');
  assert.equal(parsedArea.pageNumber, 7);
  assert.equal(parsedArea.text, undefined);

  assert.deepEqual(parsePdfHighlightData('{bad json'), {});
  assert.equal(hasImageRichTextElement([{ i: 'i', url: 'https://example.com/a.png' } as any]), true);
  assert.equal(hasImageRichTextElement(['plain text']), false);
});

test('parseSseDataLine parses DeepSeek chat & reasoner streaming chunks', () => {
  const contentLine =
    'data: {"choices":[{"delta":{"content":"Abandon nghĩa là từ bỏ"}}]}';
  assert.deepEqual(parseSseDataLine(contentLine), {
    content: 'Abandon nghĩa là từ bỏ',
    reasoning: undefined,
  });

  const reasonerLine =
    'data: {"choices":[{"delta":{"reasoning_content":"Thinking step 1..."}}]}';
  assert.deepEqual(parseSseDataLine(reasonerLine), {
    content: undefined,
    reasoning: 'Thinking step 1...',
  });

  assert.deepEqual(parseSseDataLine('data: [DONE]'), { done: true });
  assert.equal(parseSseDataLine(': keep-alive'), null);
});

test('parseFlashcardsFromResponse parses fenced JSON and Q/A fallback', () => {
  const fenced = [
    '```json',
    '[{"front":"abandon (v)","back":"từ bỏ, bỏ lại hoàn toàn","extra":"Sắc thái tiêu cực","direction":"both"}]',
    '```',
  ].join('\n');

  const cards = parseFlashcardsFromResponse(fenced);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].front, 'abandon (v)');
  assert.equal(cards[0].back, 'từ bỏ, bỏ lại hoàn toàn');
  assert.equal(cards[0].extra, 'Sắc thái tiêu cực');
  assert.equal(cards[0].direction, 'both');

  const fallbackText = 'Front: What does abandon mean?\nBack: To leave behind permanently.';
  const fbCards = parseFlashcardsFromResponse(fallbackText);
  assert.equal(fbCards.length, 1);
  assert.equal(fbCards[0].front, 'What does abandon mean?');
  assert.equal(fbCards[0].back, 'To leave behind permanently.');
});

test('buildActionPrompt & buildConversationMessages include source metadata and surrounding context', () => {
  const settings: DeepSeekSettings = {
    apiKey: 'sk-test',
    apiKeySource: 'local',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
    customModel: '',
    language: 'vi_en',
    flashcardTargetMode: 'source_rem',
    flashcardInboxName: 'DeepSeek Flashcards',
    tableSaveMode: 'html_simple_table',
    customSystemPrompt: 'Keep it concise.',
    temperature: 0.4,
  };

  const ctx: ExtractedContext = {
    sourceKind: 'pdf_highlight',
    selectedText: 'abandon',
    surroundingText: 'The word abandon means to leave someone behind permanently.',
    sourceTitle: '504 Absolutely Essential Words',
    pageNumber: 1,
    diagnostics: { trigger: 'PDFHighlightToolbarLocation' },
  };

  const prompt = buildActionPrompt('explain', ctx);
  assert.match(prompt, /504 Absolutely Essential Words \(Page 1\)/);
  assert.match(prompt, /Surrounding context/);

  const msgs = buildConversationMessages(settings, ctx, [], prompt);
  assert.equal(msgs[0].role, 'system');
  assert.match(msgs[0].content, /Tiếng Việt/);
  assert.match(msgs[0].content, /Keep it concise\./);
  assert.equal(msgs[1].role, 'user');
});

test('parseMarkdownToOutlineTree nests bullets under bold section headers like Ví dụ:', () => {
  const md = [
    '**"doctor worked round"** — phần đầu của thành ngữ **"work round the clock"**.',
    '',
    '- **Cụm đầy đủ:** *work round the clock*',
    '- **Nghĩa trong ngữ cảnh:** làm việc suốt ngày đêm',
    '',
    '**Ví dụ:**',
    '- *Nurses worked round the clock to save the injured children.*',
    '- *The hospital provides round-the-clock emergency care.*',
  ].join('\n');

  assert.equal(isSectionLeadInLine('**Ví dụ:**'), true);
  assert.equal(isSectionLeadInLine('Sentence one. Sentence two:'), false);

  const tree = parseMarkdownToOutlineTree(md);
  assert.equal(tree.length, 4);
  assert.match(tree[0].text, /doctor worked round/);
  assert.match(tree[1].text, /Cụm đầy đủ/);
  assert.match(tree[2].text, /Nghĩa trong ngữ cảnh/);
  assert.equal(tree[3].text, '**Ví dụ:**');
  assert.equal(tree[3].children.length, 2);
  assert.match(tree[3].children[0].text, /Nurses worked round the clock/);
  assert.match(tree[3].children[1].text, /The hospital provides/);
});

test('parseMarkdownToOutlineTree preserves headings, ordered+unordered nesting, and multi-level indents', () => {
  const md = [
    '### Phân tích từng phần',
    '',
    '1. **"The doctor worked round the clock."**',
    '- Câu hoàn chỉnh',
    '- **round the clock** = suốt ngày đêm',
    '  - Dùng như trạng ngữ',
    '',
    '2. **"Operating on the boy."**',
    '- Fragment',
    '- Cách sửa:',
    '  - Nối vào câu trước',
    '  - Dùng mệnh đề quan hệ',
    '',
    '### Vì sao quan trọng',
    'Trong IELTS Writing, tránh lỗi fragment.',
  ].join('\n');

  const tree = parseMarkdownToOutlineTree(md);
  assert.equal(tree.length, 2);
  assert.equal(tree[0].kind, 'heading');
  assert.equal(tree[0].text, 'Phân tích từng phần');
  assert.equal(tree[0].children.length, 2);

  const item1 = tree[0].children[0];
  assert.match(item1.text, /^1\./);
  assert.equal(item1.children.length, 2);
  assert.equal(item1.children[0].text, 'Câu hoàn chỉnh');
  assert.equal(item1.children[1].children.length, 1);
  assert.equal(item1.children[1].children[0].text, 'Dùng như trạng ngữ');

  const item2 = tree[0].children[1];
  assert.match(item2.text, /^2\./);
  assert.equal(item2.children.length, 2);
  assert.equal(item2.children[1].children.length, 2);

  assert.equal(tree[1].text, 'Vì sao quan trọng');
  assert.equal(tree[1].children.length, 1);
});

test('buildConversationMessages enforces strict alternating user/assistant turns for Explain deeper', () => {
  const settings: DeepSeekSettings = {
    apiKey: 'sk-test',
    apiKeySource: 'local',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-reasoner',
    customModel: '',
    language: 'vi_en',
    flashcardTargetMode: 'source_rem',
    flashcardInboxName: 'DeepSeek Flashcards',
    tableSaveMode: 'html_simple_table',
    customSystemPrompt: '',
    temperature: 0.4,
  };
  const ctx: ExtractedContext = {
    sourceKind: 'editor_text',
    selectedText: 'round the clock',
    diagnostics: { trigger: 'test' },
  };

  const brokenHistory = [
    { id: 'u1', role: 'user' as const, content: 'Explain round the clock', createdAt: 1 },
    { id: 'a1', role: 'assistant' as const, content: 'Nghĩa là suốt ngày đêm.', createdAt: 2 },
    // Simulated failed/aborted previous follow-up that left an orphan user + errored assistant
    { id: 'u2', role: 'user' as const, content: 'Explain deeper', createdAt: 3 },
    { id: 'a2', role: 'assistant' as const, content: '', error: '429', createdAt: 4 },
  ];

  const msgs = buildConversationMessages(
    settings,
    ctx,
    brokenHistory,
    buildActionPrompt('explain_deeper', ctx)
  );

  // Roles must strictly alternate: system -> user -> assistant -> ... -> user
  assert.equal(msgs[0].role, 'system');
  for (let i = 1; i < msgs.length; i++) {
    const expectedRole = i % 2 === 1 ? 'user' : 'assistant';
    assert.equal(msgs[i].role, expectedRole, `Role mismatch at index ${i}`);
  }
  assert.equal(msgs[msgs.length - 1].role, 'user');
});

test('parseMarkdownToOutlineTree nests bullets under standalone bold headers without colons & sanitizes arrows', () => {
  const md = [
    '**"doctor worked"** — cụm từ được trích trong câu *"The doctor worked round the clock."*',
    '',
    '**Nghĩa trong ngữ cảnh này**',
    '- **doctor** = bác sĩ',
    '- **worked** = đã làm việc',
    '',
    '**Vì sao quan trọng ở đây**',
    '- Trong câu gốc → câu đúng ngữ pháp.',
    '- Đối chiếu với câu lỗi → đây là fragment.',
    '',
    '**Ví dụ ngắn**',
    '- *The doctor worked through the night.* → Bác sĩ làm việc suốt đêm.',
  ].join('\n');

  const tree = parseMarkdownToOutlineTree(md);
  assert.equal(tree.length, 4);
  assert.equal(tree[1].text, '**Nghĩa trong ngữ cảnh này**');
  assert.equal(tree[1].children.length, 2);
  assert.equal(tree[2].text, '**Vì sao quan trọng ở đây**');
  assert.equal(tree[2].children.length, 2);
  assert.equal(tree[3].text, '**Ví dụ ngắn**');
  assert.equal(tree[3].children.length, 1);

  assert.equal(
    sanitizeExplanationLineForRemNote('động từ hữu hạn → câu đúng ngữ pháp.'),
    'động từ hữu hạn ➜ câu đúng ngữ pháp.'
  );
});

test('MarkdownContent never infinite-loops on partial mid-stream markdown tokens (### , - , 1. , > )', () => {
  const partialChunks = [
    '# ',
    '## ',
    '### ',
    '#### ',
    '### Deep dive\n### ',
    '- ',
    '1. ',
    '> ',
    '```',
    '```ts\nconst x = 1;',
    '| Col A | Col B |',
    '| Col A | Col B |\n|---|---|',
  ];
  for (const chunk of partialChunks) {
    const html = renderToStaticMarkup(React.createElement(MarkdownContent, { content: chunk }));
    assert.equal(typeof html, 'string');
  }
});

test('parseMarkdownToOutlineTree parses Markdown tables (including sparse rows), builds Simple Table HTML, and renders HTML table', () => {
  const md = [
    '### 2. Logic của câu',
    'Câu "The doctor worked round the clock" là một câu hoàn chỉnh:',
    '| Thành phần | Từ |',
    '|---|---|',
    '| Chủ ngữ (subject) | *The doctor* |',
    '| Động từ chia thì (finite verb) | *worked* (quá khứ đơn) |',
    '| Trạng ngữ |',
    '',
    '→ Đây chính là điểm đối chiếu.',
  ].join('\n');

  const tree = parseMarkdownToOutlineTree(md);
  assert.equal(tree.length, 1);
  assert.equal(tree[0].kind, 'heading');
  assert.equal(tree[0].children.length, 2);

  // Lead-in sentence holds the table as child
  const leadIn = tree[0].children[0];
  assert.equal(leadIn.children.length, 1);
  const tableNode = leadIn.children[0];
  assert.equal(tableNode.kind, 'table');
  assert.deepEqual(tableNode.tableHeaders, ['Thành phần', 'Từ']);
  assert.equal(tableNode.tableRows?.length, 3);
  // Sparse 3rd row padded cleanly to 2 columns
  assert.deepEqual(tableNode.tableRows?.[2], ['Trạng ngữ', '']);

  // Following paragraph sits cleanly back at heading level
  assert.match(tree[0].children[1].text, /Đây chính là điểm đối chiếu/);

  const tableHtml = buildSimpleTableHtml(tableNode.tableHeaders!, tableNode.tableRows!);
  assert.match(tableHtml, /^<table><thead><tr><th>Thành phần<\/th><th>Từ<\/th><\/tr><\/thead><tbody>/);
  assert.match(tableHtml, /<td><em>The doctor<\/em><\/td>/);

  const rendered = renderToStaticMarkup(React.createElement(MarkdownContent, { content: md }));
  assert.match(rendered, /<table/);
  assert.match(rendered, /<th>Thành phần<\/th>|<th[^>]*>Thành phần<\/th>/);
  assert.match(rendered, /<em[^>]*>The doctor<\/em>/);
});

test('shouldConsumeIncomingRequest rejects stale or already-consumed requests on sidebar open', () => {
  const now = 1_700_000_000_000;
  const freshReq = {
    requestId: 101,
    action: 'explain' as const,
    context: {
      sourceKind: 'editor_text' as const,
      selectedText: 'abandon',
      diagnostics: { trigger: 'test' },
    },
    createdAt: now - 2000,
  };

  assert.equal(shouldConsumeIncomingRequest(freshReq, 0, undefined, now), true);
  assert.equal(shouldConsumeIncomingRequest(freshReq, 101, undefined, now), false);
  assert.equal(shouldConsumeIncomingRequest(freshReq, 0, 101, now), false);

  const staleReq = { ...freshReq, requestId: 102, createdAt: now - 30_000 };
  assert.equal(shouldConsumeIncomingRequest(staleReq, 0, undefined, now), false);
  assert.equal(shouldConsumeIncomingRequest(null, 0, undefined, now), false);
});
