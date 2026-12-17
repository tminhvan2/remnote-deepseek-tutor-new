export interface OutlineNode {
  text: string;
  kind: 'paragraph' | 'heading' | 'list_item' | 'quote' | 'code' | 'table';
  headingLevel?: 1 | 2 | 3;
  codeLanguage?: string;
  tableHeaders?: string[];
  tableRows?: string[][];
  children: OutlineNode[];
}

interface HeadingFrame {
  level: number;
  node: OutlineNode;
}

interface ListFrame {
  indent: number;
  ordered: boolean;
  node: OutlineNode;
}

/**
 * Detect a Markdown table delimiter row such as:
 *   |---|---|
 *   | :--- | :---: | ---: |
 *   --- | ---
 */
export function isMarkdownTableSeparatorLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.includes('-')) return false;
  if (!trimmed.includes('|')) return false;
  const inner = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  const cells = inner.split('|').map((c) => c.trim());
  if (cells.length < 2) return false;
  return cells.every((cell) => /^:?-{2,}:?$/.test(cell));
}

/**
 * Split a Markdown table row into cell strings, respecting escaped pipes (`\|`).
 */
export function parseMarkdownTableRow(line: string, expectedCols?: number): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      current += '|';
      i++;
    } else if (trimmed[i] === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += trimmed[i];
    }
  }
  cells.push(current.trim());

  if (expectedCols && expectedCols > 0) {
    while (cells.length < expectedCols) cells.push('');
    if (cells.length > expectedCols) {
      const head = cells.slice(0, expectedCols - 1);
      const tail = cells.slice(expectedCols - 1).join(' | ');
      return [...head, tail];
    }
  }
  return cells;
}

/**
 * Detect if lines[startIndex] starts a valid GFM Markdown table (header + separator).
 */
export function isMarkdownTableStart(lines: string[], startIndex: number): boolean {
  if (startIndex + 1 >= lines.length) return false;
  const headerLine = lines[startIndex].trim();
  const sepLine = lines[startIndex + 1].trim();
  if (!headerLine || !headerLine.includes('|')) return false;
  if (!isMarkdownTableSeparatorLine(sepLine)) return false;
  const headerCells = parseMarkdownTableRow(headerLine);
  return headerCells.length >= 2 && headerCells.some((c) => c.length > 0);
}

/**
 * Detect a standalone lead-in / bold section header line such as:
 *   **Ví dụ:**
 *   **Vì sao quan trọng ở đây**
 *   **Nghĩa trong ngữ cảnh này**
 *   **Ví dụ ngắn**
 *   Ví dụ:
 * so following bullet/numbered items or tables nest cleanly under it.
 */
export function isSectionLeadInLine(trimmedLine: string, nextIsNestedContent = false): boolean {
  if (!trimmedLine) return false;
  const plain = trimmedLine.replace(/[*_`]/g, '').trim();
  if (!plain || plain.length > 90) return false;

  // Case 1: Ends with colon ("**Ví dụ:**", "Cách sửa:")
  if (/[:：]$/.test(plain)) {
    const withoutTrailingColon = plain.slice(0, -1).trim();
    if (!withoutTrailingColon) return false;
    if (/[.!?。]/.test(withoutTrailingColon)) return false;
    return true;
  }

  // Case 2: Standalone bold-only heading line ("**Vì sao quan trọng ở đây**", "**Ví dụ ngắn**")
  // followed immediately by list items or a table.
  if (
    nextIsNestedContent &&
    /^\*\*[^*]+\*\*$/.test(trimmedLine) &&
    !/[.!?。]$/.test(plain)
  ) {
    return true;
  }

  return false;
}

/**
 * Prevent RemNote's `richText.parseFromMarkdown` from turning plain arrows (`→`, `->`)
 * inside saved explanation notes into accidental RemNote flashcard delimiters (`↔` / `>>`).
 */
export function sanitizeExplanationLineForRemNote(text: string): string {
  return text
    .replace(/\s*→\s*/g, ' ➜ ')
    .replace(/\s*↔\s*/g, ' ⇄ ')
    .replace(/\s*->\s*/g, ' ➜ ');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function inlineMarkdownToHtml(text: string): string {
  const safe = sanitizeExplanationLineForRemNote(text);
  const regex = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let result = '';
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(safe)) !== null) {
    if (match.index > lastIndex) {
      result += escapeHtml(safe.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      result += `<strong>${escapeHtml(token.slice(2, -2))}</strong>`;
    } else if (token.startsWith('`') && token.endsWith('`')) {
      result += `<code>${escapeHtml(token.slice(1, -1))}</code>`;
    } else if (token.startsWith('*') && token.endsWith('*')) {
      result += `<em>${escapeHtml(token.slice(1, -1))}</em>`;
    }
    lastIndex = regex.lastIndex;
  }
  if (lastIndex < safe.length) {
    result += escapeHtml(safe.slice(lastIndex));
  }
  return result;
}

/**
 * Build clean semantic HTML `<table>` for RemNote's `plugin.richText.parseAndInsertHtml`,
 * which imports HTML tables into native RemNote Simple Tables.
 */
export function buildSimpleTableHtml(headers: string[], rows: string[][]): string {
  const colCount = headers.length;
  const headerCells = headers
    .map((h) => `<th>${inlineMarkdownToHtml(h)}</th>`)
    .join('');

  const bodyRows = rows
    .map((row) => {
      const padded = [...row];
      while (padded.length < colCount) padded.push('');
      const tds = padded
        .slice(0, colCount)
        .map((cell) => `<td>${inlineMarkdownToHtml(cell)}</td>`)
        .join('');
      return `<tr>${tds}</tr>`;
    })
    .join('');

  return `<table><thead><tr>${headerCells}</tr></thead><tbody>${bodyRows}</tbody></table>`;
}

function normalizeIndent(leadingWhitespace: string): number {
  let count = 0;
  for (const ch of leadingWhitespace) {
    count += ch === '\t' ? 2 : 1;
  }
  return count;
}

/**
 * Parse DeepSeek Markdown into a clean hierarchical OutlineNode tree that preserves:
 * - Headings (# through ######) nesting subsequent sections, paragraphs, lists, and tables
 * - Standalone bold/plain section lead-ins (e.g., "**Ví dụ:**", "**Vì sao quan trọng ở đây**")
 * - GFM Markdown tables (header + separator + rows) as dedicated `table` nodes
 * - Indented nested bullet & numbered lists (multi-level)
 * - Numbered items followed by unordered sub-bullets (e.g., "1. ..." then "- ...")
 * - Fenced code blocks and blockquotes
 */
export function parseMarkdownToOutlineTree(markdown: string): OutlineNode[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const roots: OutlineNode[] = [];

  const headingStack: HeadingFrame[] = [];
  let sectionLeadNode: OutlineNode | null = null;
  let listStack: ListFrame[] = [];

  const currentHeadingParent = (): OutlineNode | null =>
    headingStack.length > 0 ? headingStack[headingStack.length - 1].node : null;

  const appendToContainer = (container: OutlineNode | null, node: OutlineNode) => {
    if (container) {
      container.children.push(node);
    } else {
      roots.push(node);
    }
  };

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    // Blank line: breaks immediate list continuation unless next non-blank is list or table
    if (!trimmed) {
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      const nextTrimmed = j < lines.length ? lines[j].trim() : '';
      const nextIsList = /^([-*•]|\d+[.)])\s+/.test(nextTrimmed);
      const nextIsTable = j < lines.length && isMarkdownTableStart(lines, j);
      if (!nextIsList && !nextIsTable) {
        listStack = [];
        sectionLeadNode = null;
      }
      i++;
      continue;
    }

    // Horizontal rule -> visual separator, reset current list/lead section
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      listStack = [];
      sectionLeadNode = null;
      i++;
      continue;
    }

    // 1. Fenced code block
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;

      const codeNode: OutlineNode = {
        text: codeLines.join('\n'),
        kind: 'code',
        codeLanguage: lang || undefined,
        children: [],
      };
      const parent =
        listStack.length > 0
          ? listStack[listStack.length - 1].node
          : sectionLeadNode || currentHeadingParent();
      appendToContainer(parent, codeNode);
      continue;
    }

    // 2. GFM Markdown table
    if (isMarkdownTableStart(lines, i)) {
      const headers = parseMarkdownTableRow(lines[i]);
      i += 2; // skip header + separator
      const rows: string[][] = [];
      while (i < lines.length) {
        const rowTrimmed = lines[i].trim();
        if (!rowTrimmed || !rowTrimmed.includes('|')) break;
        if (isMarkdownTableSeparatorLine(rowTrimmed)) {
          i++;
          continue;
        }
        rows.push(parseMarkdownTableRow(lines[i], headers.length));
        i++;
      }

      const tableNode: OutlineNode = {
        text: headers.join(' | '),
        kind: 'table',
        tableHeaders: headers,
        tableRows: rows,
        children: [],
      };
      const parent =
        listStack.length > 0
          ? listStack[listStack.length - 1].node
          : sectionLeadNode || currentHeadingParent();
      appendToContainer(parent, tableNode);
      // After a table completes, release section lead-in so following paragraphs sit at heading level
      sectionLeadNode = null;
      continue;
    }

    // 3. Markdown heading (# through ######)
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1].length) as 1 | 2 | 3;
      const text = headingMatch[2].trim();
      listStack = [];
      sectionLeadNode = null;

      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }

      const headingNode: OutlineNode = {
        text,
        kind: 'heading',
        headingLevel: level,
        children: [],
      };
      appendToContainer(currentHeadingParent(), headingNode);
      headingStack.push({ level, node: headingNode });
      i++;
      continue;
    }

    // 4. Blockquote (> ...)
    if (trimmed.startsWith('>')) {
      const quoteParts: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        const part = lines[i].trim().replace(/^>\s?/, '').trim();
        if (part) quoteParts.push(part);
        i++;
      }
      if (quoteParts.length > 0) {
        const quoteNode: OutlineNode = {
          text: quoteParts.join(' '),
          kind: 'quote',
          children: [],
        };
        const parent =
          listStack.length > 0
            ? listStack[listStack.length - 1].node
            : sectionLeadNode || currentHeadingParent();
        appendToContainer(parent, quoteNode);
      }
      continue;
    }

    // 5. List item (unordered: -, *, •  or ordered: 1., 1))
    const unorderedMatch = rawLine.match(/^(\s*)[-*•]\s+(.+)$/);
    const orderedMatch = !unorderedMatch ? rawLine.match(/^(\s*)(\d+[.)])\s+(.+)$/) : null;

    if (unorderedMatch || orderedMatch) {
      const indent = normalizeIndent((unorderedMatch ? unorderedMatch[1] : orderedMatch![1]) || '');
      const ordered = Boolean(orderedMatch);
      const itemText = unorderedMatch
        ? unorderedMatch[2].trim()
        : `${orderedMatch![2]} ${orderedMatch![3].trim()}`;

      const itemNode: OutlineNode = {
        text: itemText,
        kind: 'list_item',
        children: [],
      };

      const parentOrderedAtSameIndent = !ordered
        ? listStack.find((frame) => frame.ordered && frame.indent === indent)
        : undefined;
      const effectiveIndent = parentOrderedAtSameIndent ? indent + 1 : indent;

      while (listStack.length > 0 && listStack[listStack.length - 1].indent >= effectiveIndent) {
        listStack.pop();
      }

      if (listStack.length > 0) {
        listStack[listStack.length - 1].node.children.push(itemNode);
      } else {
        appendToContainer(sectionLeadNode || currentHeadingParent(), itemNode);
      }
      listStack.push({ indent: effectiveIndent, ordered, node: itemNode });
      i++;
      continue;
    }

    // 6. Normal paragraph or standalone section lead-in (e.g. "**Ví dụ:**", "**Vì sao quan trọng ở đây**")
    listStack = [];

    let nextIdx = i + 1;
    while (nextIdx < lines.length && !lines[nextIdx].trim()) nextIdx++;
    const nextNonBlankTrimmed = nextIdx < lines.length ? lines[nextIdx].trim() : '';
    const nextIsNestedContent =
      /^([-*•]|\d+[.)])\s+/.test(nextNonBlankTrimmed) ||
      (nextIdx < lines.length && isMarkdownTableStart(lines, nextIdx));

    if (isSectionLeadInLine(trimmed, nextIsNestedContent)) {
      const leadNode: OutlineNode = {
        text: trimmed,
        kind: 'paragraph',
        children: [],
      };
      appendToContainer(currentHeadingParent(), leadNode);
      sectionLeadNode = leadNode;
      i++;
      continue;
    }

    sectionLeadNode = null;
    const paraNode: OutlineNode = {
      text: trimmed,
      kind: 'paragraph',
      children: [],
    };
    appendToContainer(currentHeadingParent(), paraNode);
    i++;
  }

  return roots;
}
