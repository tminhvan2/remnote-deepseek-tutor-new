import type { ExtractedContext } from '../lib/types';

export function parseRemReference(value: string): string {
  const input = value.trim();
  if (!input) return '';
  if (!input.includes('://')) {
    if (!/^[\w-]{8,}$/.test(input)) throw new Error('Nhập ID hoặc đường dẫn của một Rem.');
    return input;
  }
  const url = new URL(input);
  if (url.protocol !== 'https:' || !/^(www\.)?remnote\.com$/.test(url.hostname)) {
    throw new Error('Đường dẫn phải thuộc remnote.com.');
  }
  const explicit = url.searchParams.get('remId') || url.searchParams.get('id');
  if (explicit) return parseRemReference(explicit);
  const path = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');
  if (/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(path)) return path;
  const suffix = path.match(/([A-Za-z0-9_]{16,})$/);
  if (!suffix) throw new Error('Không tìm được ID Rem trong đường dẫn này.');
  return suffix[1];
}

export function manualContext(text: string): ExtractedContext {
  return {
    selectedText: text.trim(),
    sourceKind: 'manual',
    sourceTitle: 'Run JS',
    diagnostics: { trigger: 'RunJS:manual' },
  };
}

export function redactError(error: unknown, apiKey: string): string {
  const message = error instanceof Error ? error.message : String(error);
  return apiKey ? message.split(apiKey).join('[API key]') : message;
}
