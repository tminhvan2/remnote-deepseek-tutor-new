import type { RNPlugin } from '@remnote/plugin-sdk';
import {
  TRANSCRIPT_LAST_KEY, TRANSCRIPT_REQUEST_KEY, TRANSCRIPT_WIDGET, getAudioUrls,
  formatAudioTime, transcriptStorageKey, type TranscriptRecord, type TranscriptRequest, type TranscriptSource,
} from './transcript';

/** A slash command below an audio Rem addresses the previous visible sibling, never unrelated ancestors. */
export async function resolveTranscriptSource(plugin: RNPlugin): Promise<TranscriptSource> {
  const focused = await plugin.focus.getFocusedRem();
  if (!focused) throw new Error('Đặt con trỏ ở Rem chứa audio hoặc Rem ngay bên dưới audio.');
  let source = focused;
  let urls = getAudioUrls(source.text, source.backText);
  if (!urls.length) {
    const portal = await plugin.focus.getFocusedPortal();
    const siblings = portal
      ? await focused.visibleSiblingRem(portal._id)
      : await (await focused.getParentRem())?.getChildrenRem() || [];
    const index = siblings.findIndex(rem => rem._id === focused._id);
    if (index < 1) throw new Error('Không có Rem audio ngay phía trước cùng cấp. Đặt con trỏ dưới audio rồi chạy lại.');
    source = siblings[index - 1];
    urls = getAudioUrls(source.text, source.backText);
  }
  if (!urls.length) throw new Error('Rem ngay phía trước không chứa audio nhúng. Lệnh hỗ trợ audio thêm bằng /audio.');
  if (urls.length > 1) throw new Error('Rem có nhiều audio. Hãy tách mỗi audio sang một Rem để chọn đúng bản cần chép lời.');
  return { sourceRemId: source._id, targetRemId: focused._id, audioUrl: urls[0] };
}

export async function openTranscriptCommand(plugin: RNPlugin, action: TranscriptRequest['action']): Promise<void> {
  try {
    const source = await resolveTranscriptSource(plugin);
    const request: TranscriptRequest = {
      ...source, action, requestId: Date.now() * 1000 + Math.floor(Math.random() * 1000), createdAt: Date.now(),
    };
    await plugin.storage.setSession(TRANSCRIPT_REQUEST_KEY, request);
    await plugin.storage.setLocal(TRANSCRIPT_LAST_KEY, source);
    await plugin.window.openWidgetInRightSidebar(TRANSCRIPT_WIDGET);
  } catch (error: any) {
    await plugin.app.toast(error?.message || 'Không mở được audio transcript.');
  }
}

/** Insert below the original command Rem; never overwrite notes typed while ASR was running. */
export async function saveTranscriptToRem(plugin: RNPlugin, record: TranscriptRecord): Promise<string> {
  if (!record.complete || !record.text.trim()) throw new Error('Chưa có transcript hoàn chỉnh để chèn.');
  const audioRem = await plugin.rem.findOne(record.sourceRemId);
  if (!audioRem || !getAudioUrls(audioRem.text, audioRem.backText).includes(record.audioUrl)) {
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
