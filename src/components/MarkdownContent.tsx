import React, { useState } from 'react';
import {
  isMarkdownTableSeparatorLine,
  isMarkdownTableStart,
  parseMarkdownTableRow,
} from '../lib/markdownOutline';

interface MarkdownContentProps {
  content: string;
  compact?: boolean;
}

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const regex = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={`b_${keyIdx++}`} className="font-semibold">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={`c_${keyIdx++}`}
          className="px-1 py-0.5 rounded text-[12px] font-mono ds-inline-code"
        >
          {token.slice(1, -1)}
        </code>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={`i_${keyIdx++}`} className="italic">
          {token.slice(1, -1)}
        </em>
      );
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function renderBlocks(markdown: string, compact: boolean): React.ReactNode[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const elements: React.ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trim().startsWith('```')) {
      const lang = line.trim().slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // skip closing fence
      elements.push(
        <div key={`code_${key++}`} className="my-2 rounded-md overflow-hidden ds-code-block">
          {lang && <div className="px-2.5 py-1 text-[10px] uppercase tracking-wider opacity-70">{lang}</div>}
          <pre className="p-2.5 text-[12px] font-mono overflow-x-auto leading-relaxed">
            <code>{codeLines.join('\n')}</code>
          </pre>
        </div>
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Markdown table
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

      elements.push(
        <div key={`tbl_${key++}`} className="my-2 overflow-x-auto rounded-md border ds-border">
          <table className="w-full border-collapse text-left text-[12px]">
            <thead>
              <tr className="ds-elevated">
                {headers.map((header, hIdx) => (
                  <th
                    key={hIdx}
                    className="px-2 py-1.5 font-semibold border-b border-r last:border-r-0 ds-border align-top"
                  >
                    {renderInline(header)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rIdx) => (
                <tr key={rIdx} className="border-b last:border-b-0 ds-border">
                  {row.map((cell, cIdx) => (
                    <td
                      key={cIdx}
                      className="px-2 py-1.5 border-r last:border-r-0 ds-border align-top leading-snug"
                    >
                      {renderInline(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    // Headings (# through ######, including mid-stream "### " before title arrives)
    const headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1].length);
      const headingText = headingMatch[2].trim();
      if (headingText) {
        const headingClass =
          level === 1
            ? 'text-[14px] font-bold mt-2.5 mb-1'
            : level === 2
              ? 'text-[13.5px] font-semibold mt-2 mb-1'
              : 'text-[13px] font-semibold mt-2 mb-0.5';
        elements.push(
          <div key={`h_${key++}`} className={headingClass}>
            {renderInline(headingText)}
          </div>
        );
      }
      i++;
      continue;
    }

    // Blockquote
    if (line.trim().startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      elements.push(
        <blockquote
          key={`q_${key++}`}
          className="my-1.5 pl-2.5 border-l-2 ds-blockquote text-[12.5px] opacity-90"
        >
          {quoteLines.map((ql, idx) => (
            <div key={idx}>{renderInline(ql)}</div>
          ))}
        </blockquote>
      );
      continue;
    }

    // Unordered list (also handles mid-stream "- " safely)
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        const itemText = lines[i].replace(/^\s*[-*•]\s+/, '').trim();
        if (itemText) items.push(itemText);
        i++;
      }
      if (items.length > 0) {
        elements.push(
          <ul key={`ul_${key++}`} className="my-1.5 pl-4 list-disc space-y-1">
            {items.map((item, idx) => (
              <li key={idx} className={compact ? 'text-[12.5px] leading-snug' : 'text-[13px] leading-relaxed'}>
                {renderInline(item)}
              </li>
            ))}
          </ul>
        );
      }
      continue;
    }

    // Ordered list (also handles mid-stream "1. " safely)
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        const itemText = lines[i].replace(/^\s*\d+[.)]\s+/, '').trim();
        if (itemText) items.push(itemText);
        i++;
      }
      if (items.length > 0) {
        elements.push(
          <ol key={`ol_${key++}`} className="my-1.5 pl-4 list-decimal space-y-1">
            {items.map((item, idx) => (
              <li key={idx} className={compact ? 'text-[12.5px] leading-snug' : 'text-[13px] leading-relaxed'}>
                {renderInline(item)}
              </li>
            ))}
          </ol>
        );
      }
      continue;
    }

    // Paragraph (combine contiguous normal lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('```') &&
      !lines[i].trim().startsWith('>') &&
      !isMarkdownTableStart(lines, i) &&
      !/^#{1,6}\s+/.test(lines[i]) &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    // Mathematical progress guard: never allow an infinite loop on any unexpected line
    if (paraLines.length === 0) {
      paraLines.push(lines[i]);
      i++;
    }
    elements.push(
      <p
        key={`p_${key++}`}
        className={compact ? 'my-1 text-[12.5px] leading-snug' : 'my-1.5 text-[13px] leading-relaxed'}
      >
        {paraLines.map((pl, idx) => (
          <React.Fragment key={idx}>
            {idx > 0 && <br />}
            {renderInline(pl)}
          </React.Fragment>
        ))}
      </p>
    );
  }

  return elements;
}

export const MarkdownContent: React.FC<MarkdownContentProps> = ({ content, compact = false }) => {
  const [showAnswerKey, setShowAnswerKey] = useState(false);

  // Split out quiz Answer Key so learners can test themselves before revealing!
  const answerKeyRegex = /\n#{2,3}\s+(?:Đáp án|Answer Key)[^\n]*\n/i;
  const match = content.match(answerKeyRegex);

  if (match && match.index !== undefined) {
    const mainPart = content.slice(0, match.index).trim();
    const answerPart = content.slice(match.index + match[0].length).trim();

    return (
      <div className="ds-markdown">
        {renderBlocks(mainPart, compact)}
        <div className="mt-2.5 pt-2 border-t ds-border">
          <button
            type="button"
            onClick={() => setShowAnswerKey((v) => !v)}
            className="text-[12px] font-medium px-2.5 py-1 rounded-md ds-chip-btn transition-colors"
          >
            {showAnswerKey ? '🙈 Ẩn đáp án / Hide Answer Key' : '👀 Xem đáp án / Show Answer Key'}
          </button>
          {showAnswerKey && <div className="mt-2">{renderBlocks(answerPart, compact)}</div>}
        </div>
      </div>
    );
  }

  return <div className="ds-markdown">{renderBlocks(content, compact)}</div>;
};
