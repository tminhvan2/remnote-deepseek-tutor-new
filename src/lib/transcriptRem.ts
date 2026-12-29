import type { PluginRem, RNPlugin } from '@remnote/plugin-sdk';
import {
  TRANSCRIPT_LAST_KEY, TRANSCRIPT_REQUEST_KEY, TRANSCRIPT_WIDGET, getAudioUrls,
  formatAudioTime, transcriptStorageKey, type TranscriptRecord, type TranscriptRequest, type TranscriptSource,
} from './transcript';

export const TRANSCRIPT_RESOLUTION_KEY = 'deepseek_transcript_resolution_v1';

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
export async function resolveTranscriptSource(plugin: RNPlugin, diagnostics: AudioResolutionDiagnostics = { error: '', inspected: [] }): Promise<TranscriptSource> {
  const cache = new Map<string, Promise<PluginRem | undefined>>();
  const lookup: RemLookup = id => {
    if (!cache.has(id)) cache.set(id, plugin.rem.findOne(id).catch(() => undefined));
    return cache.get(id)!;
  };
  const selection = await plugin.editor?.getSelection().catch(() => undefined);
  const focusedSnapshot = await plugin.focus.getFocusedRem();
  // Slash-menu focus can lag behind the editor; prefer the editor's explicit text Rem.
  const selectedId = selection?.type === 'Text' && typeof selection.remId === 'string' ? selection.remId : undefined;
  const focused = (selectedId ? await lookup(selectedId) : undefined) ||
    (focusedSnapshot ? await lookup(focusedSnapshot._id) || focusedSnapshot : undefined);
  if (!focused) throw new Error('Đặt con trỏ ở Rem chứa audio hoặc Rem ngay bên dưới audio.');
  diagnostics.focusedRemId = focused._id;
  const own = selectAudio(await findAudioInContainer(focused, lookup, diagnostics), focused._id);
  if (own) return own;

  const parent = await focused.getParentRem().catch(() => undefined) || (focused.parent ? await lookup(focused.parent) : undefined);
  const portal = await plugin.focus.getFocusedPortal().catch(() => undefined);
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

export async function openTranscriptCommand(plugin: RNPlugin, action: TranscriptRequest['action']): Promise<void> {
  const diagnostics: AudioResolutionDiagnostics = { error: '', inspected: [] };
  try {
    const source = await resolveTranscriptSource(plugin, diagnostics);
    await plugin.storage.setSession(TRANSCRIPT_RESOLUTION_KEY, null);
    const request: TranscriptRequest = {
      ...source, action, requestId: Date.now() * 1000 + Math.floor(Math.random() * 1000), createdAt: Date.now(),
    };
    await plugin.storage.setSession(TRANSCRIPT_REQUEST_KEY, request);
    await plugin.storage.setLocal(TRANSCRIPT_LAST_KEY, source);
    await plugin.window.openWidgetInRightSidebar(TRANSCRIPT_WIDGET);
  } catch (error: any) {
    diagnostics.error = error?.message || 'Không tìm được audio.';
    await plugin.storage.setSession(TRANSCRIPT_RESOLUTION_KEY, diagnostics).catch(() => undefined);
    await plugin.window.openWidgetInRightSidebar(TRANSCRIPT_WIDGET).catch(() => undefined);
    await plugin.app.toast(error?.message || 'Không mở được audio transcript.');
  }
}

/** Insert below the original command Rem; never overwrite notes typed while ASR was running. */
export async function saveTranscriptToRem(plugin: RNPlugin, record: TranscriptRecord): Promise<string> {
  if (!record.complete || !record.text.trim()) throw new Error('Chưa có transcript hoàn chỉnh để chèn.');
  const audioRem = await plugin.rem.findOne(record.sourceRemId);
  if (!audioRem || !(await readRemAudioUrls(audioRem)).includes(record.audioUrl)) {
    throw new Error('Audio gốc đã bị xóa hoặc thay đổi. Transcript vẫn ở sidebar; có thể sao chép nội dung.');
  }
  const existingHeader = record.savedRemId ? await plugin.rem.findOne(record.savedRemId) : undefined;
  if (record.saveComplete && existingHeader) return existingHeader._id;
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
      record.savedChunkCount = 0;
      record.saveComplete = false;
    } catch (error) {
      await header.remove().catch(() => undefined);
      throw error;
    }
  }
  await plugin.storage.setLocal(transcriptStorageKey(record.sourceRemId), record);
  for (let i = record.savedChunkCount || 0; i < record.chunks.length; i++) {
    const chunk = record.chunks[i];
    if (!chunk.text.trim()) {
      record.savedChunkCount = i + 1;
      continue;
    }
    const child = await plugin.rem.createRem();
    if (!child) throw new Error('Không tạo được Rem chứa transcript.');
    try {
      await child.setText([`[${formatAudioTime(chunk.start)}] ${chunk.text}`]);
      await child.setParent(header._id, i);
    } catch (error) {
      await child.remove().catch(() => undefined);
      throw error;
    }
    record.savedChunkCount = i + 1;
    await plugin.storage.setLocal(transcriptStorageKey(record.sourceRemId), record);
  }
  record.saveComplete = true;
  await plugin.storage.setLocal(transcriptStorageKey(record.sourceRemId), record);
  await header.expand(undefined, false).catch(() => undefined);
  return header._id;
}
