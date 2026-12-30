import type { PluginRem, RNPlugin } from '@remnote/plugin-sdk';
import {
  TRANSCRIPT_LAST_KEY, TRANSCRIPT_REQUEST_KEY, TRANSCRIPT_WIDGET, getAudioUrls,
  transcriptStorageKey, transcriptSyncedKey, type TranscriptRecord, type TranscriptRequest, type TranscriptSource,
} from './transcript';
import { parseSavedTranscript, serializeTranscript, TRANSCRIPT_FORMAT } from './transcriptPortable';

export const TRANSCRIPT_RESOLUTION_KEY = 'deepseek_transcript_resolution_v1';
export const TRANSCRIPT_ACTIVE_CURSOR_KEY = 'deepseek_transcript_active_cursor_v1';

interface SavedCursorLocation {
  remId: string;
  portalId?: string;
  updatedAt: number;
}

const SAVED_CURSOR_MAX_AGE_MS = 30 * 60 * 1000;

function extractSelectionRemId(selection: any): string | undefined {
  if (!selection || typeof selection !== 'object') return undefined;
  if (selection.type === 'Text' && typeof selection.remId === 'string' && selection.remId) {
    return selection.remId;
  }
  if (
    selection.type === 'Rem' &&
    Array.isArray(selection.remIds) &&
    selection.remIds.length === 1 &&
    typeof selection.remIds[0] === 'string' &&
    selection.remIds[0]
  ) {
    return selection.remIds[0];
  }
  return undefined;
}

/** Remember the last active editor Rem so clicking a sidebar button never loses cursor context. */
export async function rememberActiveCursorRem(plugin: RNPlugin): Promise<string | undefined> {
  const selection = await plugin.editor?.getSelection().catch(() => undefined);
  const selectedId = extractSelectionRemId(selection);
  const focused = selectedId ? undefined : await plugin.focus?.getFocusedRem().catch(() => undefined);
  const remId = selectedId || focused?._id;
  if (!remId) return undefined;
  const portal = await plugin.focus?.getFocusedPortal().catch(() => undefined);
  const payload: SavedCursorLocation = {
    remId,
    ...(portal?._id ? { portalId: portal._id } : {}),
    updatedAt: Date.now(),
  };
  await plugin.storage?.setSession(TRANSCRIPT_ACTIVE_CURSOR_KEY, payload).catch(() => undefined);
  return remId;
}

async function resolveActiveCursorRem(
  plugin: RNPlugin,
  lookup: RemLookup,
  useSavedCursorFallback = false
): Promise<{ focused?: PluginRem; savedPortalId?: string }> {
  const selection = await plugin.editor?.getSelection().catch(() => undefined);
  const focusedSnapshot = await plugin.focus.getFocusedRem().catch(() => undefined);
  // Slash-menu focus can lag behind the editor; prefer the editor's explicit text/Rem selection.
  const selectedId = extractSelectionRemId(selection);
  const liveFocused =
    (selectedId ? await lookup(selectedId) : undefined) ||
    (focusedSnapshot ? (await lookup(focusedSnapshot._id)) || focusedSnapshot : undefined);
  if (liveFocused) return { focused: liveFocused };
  if (!useSavedCursorFallback) return {};
  const saved = await plugin.storage
    ?.getSession<SavedCursorLocation>(TRANSCRIPT_ACTIVE_CURSOR_KEY)
    .catch(() => undefined);
  if (
    !saved ||
    typeof saved.remId !== 'string' ||
    !saved.remId ||
    typeof saved.updatedAt !== 'number' ||
    Date.now() - saved.updatedAt > SAVED_CURSOR_MAX_AGE_MS
  ) {
    return {};
  }
  const restored = await lookup(saved.remId);
  return restored ? { focused: restored, savedPortalId: saved.portalId } : {};
}

function sameAudioFile(left: string, right: string): boolean {
  try { const a = new URL(left); const b = new URL(right); return a.origin === b.origin && a.pathname === b.pathname; }
  catch { return left === right; }
}

export interface AudioResolutionDiagnostics {
  error: string;
  focusedRemId?: string;
  parentRemId?: string;
  portalRemId?: string;
  siblingStrategy?: string;
  inspected: Array<{
    remId: string;
    parentId: string | null;
    childCount: number;
    richTextKinds: string[];
    audioCount: number;
    sourceCount: number;
    sourceRemIds: string[];
    sourceLookupFailed?: boolean;
  }>;
}

type AudioMatch = { rem: PluginRem; urls: string[] };
type RemLookup = (id: string) => Promise<PluginRem | undefined>;

const REMNOTE_USER_DATA_BASE = 'https://remnote-user-data.s3.amazonaws.com/';
const AUDIO_EXT_RE = /\.(?:mp3|wav|m4a|aac|ogg|opus|flac|webm)(?:[?#]|$)/i;

function normalizeAudioRecordingRef(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^(?:https?|blob|data):/i.test(trimmed)) return trimmed;
  // RemNote's native Audio Recording powerup (`au`, slot `a`) stores S3 object keys like "<id>.mp3".
  const key = trimmed.replace(/^\/+/, '');
  if (!key || key.includes('..') || !/^[a-zA-Z0-9._/%+-]+$/.test(key)) return undefined;
  return `${REMNOTE_USER_DATA_BASE}${key}`;
}

function parseAudioPowerupEntries(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  let values: unknown[];
  try {
    const parsed = JSON.parse(trimmed);
    values = Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    values = [trimmed];
  }
  const urls: string[] = [];
  for (const item of values) {
    const candidate = typeof item === 'string'
      ? item
      : item && typeof item === 'object'
        ? (item as Record<string, unknown>).url ?? (item as Record<string, unknown>).key
        : undefined;
    const normalized = normalizeAudioRecordingRef(candidate);
    if (normalized) urls.push(normalized);
  }
  return [...new Set(urls)];
}

/** Uploaded or recorded audio may live in an inline element, native `au` recording powerup, or `f` file powerup. */
export async function readRemAudioUrls(rem: PluginRem): Promise<string[]> {
  const inline = getAudioUrls(rem.text, rem.backText);
  if (inline.length) return inline;
  if (await rem.hasPowerup?.('au').catch(() => false)) {
    const raw = await rem.getPowerupProperty('au', 'a').catch(() => '');
    const recorded = typeof raw === 'string' ? parseAudioPowerupEntries(raw) : [];
    if (recorded.length) return recorded;
  }
  if (!await rem.hasPowerup?.('f').catch(() => false)) return [];
  const [type, name, url] = await Promise.all([
    rem.getPowerupProperty('f', 'Type').catch(() => ''),
    rem.getPowerupProperty('f', 'Name').catch(() => ''),
    rem.getPowerupProperty('f', 'URL').catch(() => ''),
  ]);
  const cleanType = typeof type === 'string' ? type.trim() : '';
  const cleanName = typeof name === 'string' ? name.trim() : '';
  const cleanUrl = typeof url === 'string' ? url.trim() : '';
  const isAudio =
    /^audio(?:\/|$|\s|[_-])/i.test(cleanType) ||
    /^(?:mp3|wav|m4a|aac|ogg|opus|flac|webm)$/i.test(cleanType) ||
    AUDIO_EXT_RE.test(cleanName) ||
    AUDIO_EXT_RE.test(cleanUrl);
  return isAudio && cleanUrl ? [cleanUrl] : [];
}

/** Parent.children is the SDK's documented ordered list; child objects can be stale or unordered. */
async function orderedChildren(rem: PluginRem, lookup: RemLookup): Promise<PluginRem[]> {
  const children = await rem.getChildrenRem().catch(() => []);
  if (!rem.children?.length) return children;
  const byId = new Map(children.map(child => [child._id, child]));
  const ordered = await Promise.all(rem.children.map(id => byId.get(id) || lookup(id)));
  return ordered.filter((child): child is PluginRem => !!child);
}

/** Search only the explicitly addressed clip/container, never the whole document. */
async function findAudioInContainer(rem: PluginRem, lookup: RemLookup, diagnostics: AudioResolutionDiagnostics, depth = 0, seen = new Set<string>(), includeChildren = true): Promise<AudioMatch[]> {
  if (seen.has(rem._id)) return [];
  if (seen.size >= 30) throw new Error('Audio Clip chứa quá nhiều Rem con hoặc tham chiếu. Hãy chọn trực tiếp dòng chứa player audio.');
  seen.add(rem._id);
  const urls = await readRemAudioUrls(rem);
  let sources: PluginRem[] = [];
  let sourceLookupFailed = false;
  if (!urls.length && depth < 2) {
    try { sources = await rem.getSources?.() || []; }
    catch { sourceLookupFailed = true; }
  }
  if (diagnostics.inspected.length < 40) diagnostics.inspected.push({
    remId: rem._id, parentId: rem.parent, childCount: rem.children?.length || 0,
    richTextKinds: [...new Set([...(rem.text || []), ...(rem.backText || [])].map(item => typeof item === 'string' ? 'text' : item.i || 'unknown'))],
    audioCount: urls.length,
    sourceCount: sources.length,
    sourceRemIds: sources.map(source => source._id),
    ...(sourceLookupFailed ? { sourceLookupFailed: true } : {}),
  });
  if (urls.length) return [{ rem, urls }];
  if (depth >= 2) return [];
  const matches: AudioMatch[] = [];
  // Uploaded/recorded Audio Clips render the player in rn-editor__rem_sources.
  // Those files are Sources, not text references or hierarchy children.
  for (const source of sources) {
    const sourceRem = await lookup(source._id) || source;
    matches.push(...await findAudioInContainer(sourceRem, lookup, diagnostics, depth + 1, seen));
  }
  // Recording containers can put their player in a child Rem or reference a file Rem.
  const references = [...(rem.text || []), ...(rem.backText || [])]
    .filter((item): item is Extract<typeof item, { i: 'q' }> => typeof item === 'object' && item.i === 'q')
    .map(item => item._id);
  for (const id of references) {
    const referenced = await lookup(id);
    if (referenced) matches.push(...await findAudioInContainer(referenced, lookup, diagnostics, depth + 1, seen));
  }
  if (includeChildren) for (const child of await orderedChildren(rem, lookup)) {
    matches.push(...await findAudioInContainer(child, lookup, diagnostics, depth + 1, seen));
  }
  return matches;
}

function selectAudio(matches: AudioMatch[], targetRemId: string): TranscriptSource | undefined {
  const unique = new Map<string, { rem: PluginRem; url: string }>();
  for (const match of matches) for (const url of match.urls) unique.set(url, { rem: match.rem, url });
  if (unique.size > 1) throw new Error('Rem có nhiều audio. Hãy chọn Rem của đúng Audio Clip hoặc tách mỗi audio sang một Rem.');
  const selected = [...unique.values()][0];
  return selected && { sourceRemId: selected.rem._id, targetRemId, audioUrl: selected.url };
}

/** Resolve a child under an audio clip as well as an actual previous sibling. */
export async function resolveTranscriptSource(
  plugin: RNPlugin,
  diagnostics: AudioResolutionDiagnostics = { error: '', inspected: [] },
  options: { useSavedCursorFallback?: boolean } = {}
): Promise<TranscriptSource> {
  const cache = new Map<string, Promise<PluginRem | undefined>>();
  const lookup: RemLookup = id => {
    if (!cache.has(id)) cache.set(id, plugin.rem.findOne(id).catch(() => undefined));
    return cache.get(id)!;
  };
  const { focused, savedPortalId } = await resolveActiveCursorRem(plugin, lookup, options.useSavedCursorFallback);
  if (!focused) throw new Error('Đặt con trỏ ở Rem chứa audio hoặc Rem ngay bên dưới audio.');
  diagnostics.focusedRemId = focused._id;
  const own = selectAudio(await findAudioInContainer(focused, lookup, diagnostics), focused._id);
  if (own) return own;

  const parent = await focused.getParentRem().catch(() => undefined) || (focused.parent ? await lookup(focused.parent) : undefined);
  const portal = await plugin.focus.getFocusedPortal().catch(() => undefined) || (savedPortalId ? await lookup(savedPortalId) : undefined);
  diagnostics.parentRemId = parent?._id;
  diagnostics.portalRemId = portal?._id;

  let previous: PluginRem | undefined;
  let foundPosition = false;
  if (portal) {
    const visible = await focused.visibleSiblingRem(portal._id).catch(() => []);
    const index = visible.findIndex(rem => rem._id === focused._id);
    if (index >= 0) {
      foundPosition = true; previous = visible[index - 1]; diagnostics.siblingStrategy = 'visible-siblings';
    } else if (visible.length) {
      const position = await focused.positionAmongstVisibleSiblings?.(portal._id).catch(() => undefined);
      if (typeof position === 'number' && Number.isInteger(position) && position >= 0 && position <= visible.length) {
        foundPosition = true; previous = visible[position - 1]; diagnostics.siblingStrategy = 'visible-sibling-position';
      }
    }
  }
  // Some RemNote versions return visible siblings without the focused Rem (or [] for a normal document).
  if (!foundPosition && parent) {
    const siblings = await orderedChildren(parent, lookup);
    const index = siblings.findIndex(rem => rem._id === focused._id);
    if (index >= 0) {
      foundPosition = true; previous = siblings[index - 1]; diagnostics.siblingStrategy = 'parent-children';
    }
    if (!foundPosition) {
      const indexFromSdk = await focused.positionAmongstSiblings(portal?._id).catch(() => undefined);
      if (typeof indexFromSdk === 'number' && Number.isInteger(indexFromSdk) && indexFromSdk >= 0) {
        // A new blank editor Rem may not have reached parent's children yet.
        const excludesFocused = siblings.every(rem => rem._id !== focused._id);
        if (excludesFocused && indexFromSdk <= siblings.length) {
          foundPosition = true; previous = siblings[indexFromSdk - 1]; diagnostics.siblingStrategy = 'position-amongst-siblings';
        }
      }
    }
  }
  if (previous) {
    const source = selectAudio(await findAudioInContainer(previous, lookup, diagnostics), focused._id);
    if (source) return source;
  }
  // An indented blank Rem can address its containing Audio Clip. Prefer an explicit
  // preceding recording first: a document-level Source must not override that clip.
  // Do not scan the parent's other hierarchy children.
  if (parent) {
    const containing = selectAudio(await findAudioInContainer(parent, lookup, diagnostics, 0, new Set([focused._id]), false), focused._id);
    if (containing) return containing;
  }
  if (previous) {
    throw new Error('Rem ngay phía trước không chứa audio. Đặt con trỏ trên Audio Clip hoặc ngay bên dưới clip cần chép lời.');
  }
  throw new Error('Chưa xác định được audio ở vị trí con trỏ. Hãy chọn dòng Audio Clip rồi gọi lại /deepseek-transcript; chi tiết đã được mở trong sidebar.');
}

export async function openTranscriptCommand(
  plugin: RNPlugin,
  action: TranscriptRequest['action'],
  options: { useSavedCursorFallback?: boolean; openSidebar?: boolean } = {}
): Promise<void> {
  const diagnostics: AudioResolutionDiagnostics = { error: '', inspected: [] };
  const shouldOpenSidebar = options.openSidebar !== false;
  try {
    const cache = new Map<string, Promise<PluginRem | undefined>>();
    const lookup: RemLookup = id => {
      if (!cache.has(id)) cache.set(id, plugin.rem.findOne(id).catch(() => undefined));
      return cache.get(id)!;
    };
    const { focused } = await resolveActiveCursorRem(plugin, lookup, options.useSavedCursorFallback);
    const parent = await focused?.getParentRem().catch(() => undefined);
    const parentTitle = (parent?.text || []).filter((part): part is string => typeof part === 'string').join('').trim();
    const embedded = focused ? await findTranscriptInRems([focused, parentTitle === 'Transcript' ? parent : undefined], undefined, 1) : null;
    let source: TranscriptSource;
    if (embedded) {
      const audio = await plugin.rem.findOne(embedded.sourceRemId);
      const urls = audio ? await readRemAudioUrls(audio) : [];
      const audioUrl = urls.find(url => sameAudioFile(url, embedded.audioUrl));
      if (!audioUrl) throw new Error('Code block đã có transcript nhưng không tìm thấy đúng audio gốc. Hãy mở Rem audio hoặc khôi phục file gốc.');
      source = { sourceRemId: embedded.sourceRemId, targetRemId: embedded.targetRemId, audioUrl };
      await plugin.storage.setLocal(transcriptStorageKey(source.sourceRemId), { ...embedded, ...source });
    } else source = await resolveTranscriptSource(plugin, diagnostics, { useSavedCursorFallback: options.useSavedCursorFallback });
    await plugin.storage.setSession(TRANSCRIPT_RESOLUTION_KEY, null);
    const request: TranscriptRequest = {
      ...source, action, requestId: Date.now() * 1000 + Math.floor(Math.random() * 1000), createdAt: Date.now(),
    };
    await plugin.storage.setSession(TRANSCRIPT_REQUEST_KEY, request);
    await plugin.storage.setLocal(TRANSCRIPT_LAST_KEY, source);
    if (shouldOpenSidebar) await plugin.window.openWidgetInRightSidebar(TRANSCRIPT_WIDGET);
  } catch (error: any) {
    diagnostics.error = error?.message || 'Không tìm được audio.';
    await plugin.storage.setSession(TRANSCRIPT_RESOLUTION_KEY, diagnostics).catch(() => undefined);
    if (shouldOpenSidebar) await plugin.window.openWidgetInRightSidebar(TRANSCRIPT_WIDGET).catch(() => undefined);
    await plugin.app.toast(error?.message || 'Không mở được audio transcript.');
  }
}

/** Only inspect nearby Rems; never evaluate stored code or search the whole knowledge base. */
async function findTranscriptInRems(roots: Array<PluginRem | undefined>, sourceRemId?: string, depth = 2): Promise<TranscriptRecord | null> {
  const queue = roots.filter((rem): rem is PluginRem => !!rem).map(rem => ({ rem, depth: 0 }));
  const seen = new Set<string>();
  let latest: TranscriptRecord | null = null;
  while (queue.length && seen.size < 300) {
    const item = queue.shift()!;
    if (seen.has(item.rem._id)) continue;
    seen.add(item.rem._id);
    const text = (item.rem.text || []).filter((part): part is string => typeof part === 'string').join('');
    if (text.includes(`"format": "${TRANSCRIPT_FORMAT}"`) || text.includes(`"format":"${TRANSCRIPT_FORMAT}"`)) {
      let raw: any;
      try { raw = JSON.parse(text); } catch { if (!sourceRemId) throw new Error('Code block dictation bị lỗi JSON. Hãy khôi phục dữ liệu đã lưu.'); }
      if (raw && (!sourceRemId || raw.sourceRemId === sourceRemId)) {
        const parsed = parseSavedTranscript(text);
        const header = await item.rem.getParentRem();
        const siblings = await header?.getChildrenRem() || [];
        const restored = { ...parsed, savedRemId: header?._id, savedDataRemId: item.rem._id,
          savedTextRemId: siblings.find(rem => rem.text?.join('') === parsed.text)?._id, saveFormat: 2 as const, saveComplete: true };
        if (!latest || restored.updatedAt > latest.updatedAt) latest = restored;
      }
    }
    if (item.depth < depth) {
      const children = await item.rem.getChildrenRem();
      queue.push(...children.slice(0, 150).map(rem => ({ rem, depth: item.depth + 1 })));
    }
  }
  return latest;
}

export async function loadSyncedTranscript(plugin: RNPlugin, source: TranscriptSource): Promise<TranscriptRecord | null> {
  const dataRemId = await plugin.storage.getSynced<string>(transcriptSyncedKey(source.sourceRemId));
  if (dataRemId) {
    const dataRem = await plugin.rem.findOne(dataRemId);
    if (dataRem) {
      const record = await findTranscriptInRems([dataRem], source.sourceRemId, 0);
      if (!record) throw new Error('Code block dictation đã thay đổi. Hãy khôi phục JSON đã lưu hoặc chọn Nhận diện lại.');
      if (!sameAudioFile(record.audioUrl, source.audioUrl)) throw new Error('Audio đã thay đổi so với dữ liệu dictation. Chọn Nhận diện lại để tạo timestamp cho file mới.');
      return { ...record, ...source };
    }
    throw new Error('Chưa tải được code block dictation đã lưu. Đợi RemNote đồng bộ rồi chạy lại lệnh; không cần gọi API.');
  }
  const [target, audio] = await Promise.all([plugin.rem.findOne(source.targetRemId), plugin.rem.findOne(source.sourceRemId)]);
  const roots = [target, audio, await target?.getParentRem(), await audio?.getParentRem()];
  const record = await findTranscriptInRems(roots, source.sourceRemId);
  if (record && !sameAudioFile(record.audioUrl, source.audioUrl)) throw new Error('Audio đã thay đổi so với code block dictation đã lưu.');
  return record ? { ...record, ...source } : null;
}

/** Insert below the original command Rem; never overwrite notes typed while ASR was running. */
export async function saveTranscriptToRem(plugin: RNPlugin, record: TranscriptRecord): Promise<string> {
  if (!record.complete || !record.text.trim()) throw new Error('Chưa có transcript hoàn chỉnh để chèn.');
  const audioRem = await plugin.rem.findOne(record.sourceRemId);
  if (!audioRem || !(await readRemAudioUrls(audioRem)).includes(record.audioUrl)) {
    throw new Error('Audio gốc đã bị xóa hoặc thay đổi. Transcript vẫn ở sidebar; có thể sao chép nội dung.');
  }
  const existingHeader = record.savedRemId ? await plugin.rem.findOne(record.savedRemId) : undefined;
  if (record.saveComplete && record.saveFormat === 2 && existingHeader) return existingHeader._id;
  const anchor = await plugin.rem.findOne(record.targetRemId);
  if (!anchor) throw new Error('Rem gọi lệnh đã bị xóa. Transcript vẫn ở sidebar; có thể sao chép nội dung.');
  const parent = await anchor.getParentRem();
  const siblings = parent ? await parent.getChildrenRem() : [];
  const index = siblings.findIndex(rem => rem._id === anchor._id);
  const header = existingHeader || await plugin.rem.createRem();
  if (!header) throw new Error('Không tạo được Rem transcript.');
  if (!existingHeader) {
    try {
      await header.setText(['Transcript']);
      if (parent && index >= 0) await header.setParent(parent._id, index + 1);
      else await header.setParent(anchor._id);
      record.savedRemId = header._id;
      record.savedTextRemId = undefined;
      record.savedDataRemId = undefined;
      record.savedChunkCount = 0;
      record.saveComplete = false;
    } catch (error) {
      await header.remove().catch(() => undefined);
      throw error;
    }
  }
  await plugin.storage.setLocal(transcriptStorageKey(record.sourceRemId), record);
  const upsert = async (existingId: string | undefined, text: string, position: number, code: boolean) => {
    const existing = existingId ? await plugin.rem.findOne(existingId) : undefined;
    const child = existing || await plugin.rem.createRem();
    if (!child) throw new Error('Không tạo được Rem chứa transcript.');
    try {
      await child.setText([text]);
      await child.setIsCode(code);
      if (!existing) await child.setParent(header._id, position);
    } catch (error) {
      if (!existing) await child.remove().catch(() => undefined);
      throw error;
    }
    return child._id;
  };
  record.savedTextRemId = await upsert(record.savedTextRemId, record.text, 0, false);
  await plugin.storage.setLocal(transcriptStorageKey(record.sourceRemId), record);
  record.savedDataRemId = await upsert(record.savedDataRemId, serializeTranscript(record), 1, true);
  await plugin.storage.setLocal(transcriptStorageKey(record.sourceRemId), record);
  await plugin.storage.setSynced(transcriptSyncedKey(record.sourceRemId), record.savedDataRemId);
  record.saveFormat = 2;
  record.saveComplete = true;
  await plugin.storage.setLocal(transcriptStorageKey(record.sourceRemId), record);
  await header.expand(undefined, false).catch(() => undefined);
  return header._id;
}
