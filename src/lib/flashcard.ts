import { BuiltInPowerupCodes, type PluginRem, type RNPlugin } from '@remnote/plugin-sdk';
import {
  buildSimpleTableHtml,
  parseMarkdownToOutlineTree,
  sanitizeExplanationLineForRemNote,
  type OutlineNode,
} from './markdownOutline';
import type {
  DeepSeekSettings,
  ExtractedContext,
  FlashcardDraft,
  FlashcardTargetMode,
  TableSaveMode,
} from './types';

async function getOrCreateInboxRem(plugin: RNPlugin, inboxName: string): Promise<PluginRem | undefined> {
  const existing = await plugin.rem.findByName([inboxName], null);
  if (existing) return existing;

  const created = await plugin.rem.createRem();
  if (!created) return undefined;
  await created.setText([inboxName]);
  await created.setIsDocument(true).catch(() => undefined);
  return created;
}

async function safeRemLabel(plugin: RNPlugin, rem: PluginRem): Promise<string> {
  if (!rem.text) return 'Rem';
  try {
    const str = (await plugin.richText.toString(rem.text)).trim();
    if (!str) return 'Rem';
    return str.length > 42 ? `${str.slice(0, 41)}…` : str;
  } catch {
    return 'Rem';
  }
}

export async function resolveTargetParentRem(
  plugin: RNPlugin,
  context: ExtractedContext | null,
  settings: DeepSeekSettings,
  overrideMode?: FlashcardTargetMode
): Promise<{ parentRem: PluginRem; label: string } | undefined> {
  const mode = overrideMode || settings.flashcardTargetMode;

  if (mode === 'source_rem' && context?.sourceRemId) {
    const sourceRem = await plugin.rem.findOne(context.sourceRemId);
    if (sourceRem) {
      return {
        parentRem: sourceRem,
        label: await safeRemLabel(plugin, sourceRem),
      };
    }
  }

  if (mode === 'focused_rem') {
    const focused = await plugin.focus.getFocusedRem().catch(() => undefined);
    if (focused) {
      return {
        parentRem: focused,
        label: await safeRemLabel(plugin, focused),
      };
    }
  }

  const inbox = await getOrCreateInboxRem(plugin, settings.flashcardInboxName);
  if (!inbox) return undefined;
  return {
    parentRem: inbox,
    label: settings.flashcardInboxName,
  };
}

export async function saveFlashcardToRemNote(
  plugin: RNPlugin,
  draft: FlashcardDraft,
  context: ExtractedContext | null,
  settings: DeepSeekSettings,
  overrideMode?: FlashcardTargetMode
): Promise<{ remId: string; parentLabel: string }> {
  const target = await resolveTargetParentRem(plugin, context, settings, overrideMode);
  if (!target) {
    throw new Error('Không tìm được vị trí lưu flashcard trong RemNote.');
  }

  const cardRem = await plugin.rem.createRem();
  if (!cardRem) {
    throw new Error('Không thể tạo Rem mới. Hãy kiểm tra quyền ReadCreateModify của plugin.');
  }

  const frontRichText = await plugin.richText
    .parseFromMarkdown(draft.front.trim())
    .catch(() => [draft.front.trim()]);
  const backRichText = await plugin.richText
    .parseFromMarkdown(draft.back.trim())
    .catch(() => [draft.back.trim()]);

  await cardRem.setText(frontRichText);
  await cardRem.setBackText(backRichText);
  await cardRem.setParent(target.parentRem._id);
  await cardRem.setEnablePractice(true).catch(() => undefined);
  await cardRem.setPracticeDirection(draft.direction).catch(() => undefined);

  if (draft.extra && draft.extra.trim()) {
    const extraRem = await plugin.rem.createRem();
    if (extraRem) {
      const extraRichText = await plugin.richText
        .parseFromMarkdown(draft.extra.trim())
        .catch(() => [draft.extra!.trim()]);
      await extraRem.setText(extraRichText);
      await extraRem.setParent(cardRem._id);
      await extraRem.addPowerup(BuiltInPowerupCodes.ExtraCardDetail).catch(() => undefined);
    }
  }

  return {
    remId: cardRem._id,
    parentLabel: target.label,
  };
}

async function parseSafeRichText(plugin: RNPlugin, text: string) {
  const safeLine = sanitizeExplanationLineForRemNote(text);
  return plugin.richText.parseFromMarkdown(safeLine).catch(() => [safeLine]);
}

async function insertTableAsOutlineBullets(
  plugin: RNPlugin,
  headers: string[],
  rows: string[][],
  parentId: string,
  startIndex: number
): Promise<number> {
  let cursor = startIndex;
  for (const row of rows) {
    const firstVal = (row[0] || '').trim();
    if (!firstVal && row.every((c) => !c.trim())) continue;

    if (headers.length === 2) {
      const secondVal = (row[1] || '').trim();
      const line = secondVal ? `**${firstVal}**: ${secondVal}` : `**${firstVal}**`;
      const rowRem = await plugin.rem.createRem();
      if (rowRem) {
        await rowRem.setText(await parseSafeRichText(plugin, line));
        await rowRem.setParent(parentId, cursor++);
        await rowRem.setEnablePractice(false).catch(() => undefined);
      }
      continue;
    }

    // 3+ columns: first column as parent bullet, remaining columns as labeled children
    const rowRem = await plugin.rem.createRem();
    if (!rowRem) continue;
    await rowRem.setText(await parseSafeRichText(plugin, `**${firstVal || '—'}**`));
    await rowRem.setParent(parentId, cursor++);
    await rowRem.setEnablePractice(false).catch(() => undefined);

    let childIdx = 0;
    for (let c = 1; c < headers.length; c++) {
      const val = (row[c] || '').trim();
      if (!val) continue;
      const colLabel = (headers[c] || '').trim();
      const childRem = await plugin.rem.createRem();
      if (childRem) {
        const line = colLabel ? `**${colLabel}:** ${val}` : val;
        await childRem.setText(await parseSafeRichText(plugin, line));
        await childRem.setParent(rowRem._id, childIdx++);
        await childRem.setEnablePractice(false).catch(() => undefined);
      }
    }
  }
  return cursor - startIndex;
}

async function insertTableViaRemNoteCreateTable(
  plugin: RNPlugin,
  headers: string[],
  rows: string[][],
  parentId: string,
  startIndex: number
): Promise<number> {
  const tableRem = await plugin.rem.createTable();
  if (!tableRem) {
    return insertTableAsOutlineBullets(plugin, headers, rows, parentId, startIndex);
  }

  await tableRem.setParent(parentId, startIndex);

  // Set primary column header & best-effort mark as Simple Table tag if supported by host
  if (headers[0]?.trim()) {
    await tableRem
      .setPowerupProperty(BuiltInPowerupCodes.UsedAsTag, 'PrimaryColumnName', [headers[0].trim()])
      .catch(() => undefined);
  }
  await (tableRem as any)
    .setPowerupProperty(BuiltInPowerupCodes.UsedAsTag, 'IsSimpleTableTag', ['true'])
    .catch(() => undefined);

  // Create column property Rems for columns 1..N-1
  const propertyIds: string[] = [];
  for (let c = 1; c < headers.length; c++) {
    const colRem = await plugin.rem.createRem();
    if (!colRem) continue;
    await colRem.setText([headers[c]?.trim() || `Column ${c + 1}`]);
    await colRem.setParent(tableRem._id, c - 1);
    await colRem.setIsProperty(true).catch(() => undefined);
    propertyIds.push(colRem._id);
  }

  // Create rows tagged with tableRem and populate each column cell
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    const rowRem = await plugin.rem.createRem();
    if (!rowRem) continue;
    await rowRem.setText(await parseSafeRichText(plugin, row[0] || ''));
    await rowRem.setParent(tableRem._id, propertyIds.length + r);
    await rowRem.addTag(tableRem._id).catch(() => undefined);
    await rowRem.setEnablePractice(false).catch(() => undefined);

    for (let c = 1; c < headers.length; c++) {
      const propId = propertyIds[c - 1];
      const cellText = (row[c] || '').trim();
      if (propId && cellText) {
        const cellRichText = await parseSafeRichText(plugin, cellText);
        await rowRem.setTagPropertyValue(propId, cellRichText).catch(() => undefined);
      }
    }
  }

  return 1;
}

async function insertTableViaParseAndInsertHtml(
  plugin: RNPlugin,
  headers: string[],
  rows: string[][],
  parentId: string,
  startIndex: number
): Promise<number> {
  const holderRem = await plugin.rem.createRem();
  if (!holderRem) {
    return insertTableViaRemNoteCreateTable(plugin, headers, rows, parentId, startIndex);
  }

  try {
    const html = buildSimpleTableHtml(headers, rows);
    await plugin.richText.parseAndInsertHtml(html, holderRem._id);

    const holderIsTable = await holderRem.isTable().catch(() => false);
    if (holderIsTable) {
      await holderRem.setParent(parentId, startIndex);
      return 1;
    }

    const insertedChildren = await holderRem.getChildrenRem().catch(() => []);
    if (insertedChildren.length > 0) {
      for (let k = 0; k < insertedChildren.length; k++) {
        await insertedChildren[k].setParent(parentId, startIndex + k);
      }
      await holderRem.remove().catch(() => undefined);
      return insertedChildren.length;
    }

    // parseAndInsertHtml produced no children; remove empty holder and fall back
    await holderRem.remove().catch(() => undefined);
    return insertTableViaRemNoteCreateTable(plugin, headers, rows, parentId, startIndex);
  } catch {
    await holderRem.remove().catch(() => undefined);
    return insertTableViaRemNoteCreateTable(plugin, headers, rows, parentId, startIndex);
  }
}

async function createOutlineNodesRecursively(
  plugin: RNPlugin,
  nodes: OutlineNode[],
  parentId: string,
  tableSaveMode: TableSaveMode
): Promise<void> {
  let cursor = 0;

  for (const node of nodes) {
    if (node.kind === 'table' && node.tableHeaders && node.tableHeaders.length > 0) {
      const headers = node.tableHeaders;
      const rows = node.tableRows || [];
      let insertedCount = 0;

      if (tableSaveMode === 'outline') {
        insertedCount = await insertTableAsOutlineBullets(plugin, headers, rows, parentId, cursor);
      } else if (tableSaveMode === 'remnote_table') {
        insertedCount = await insertTableViaRemNoteCreateTable(
          plugin,
          headers,
          rows,
          parentId,
          cursor
        );
      } else {
        insertedCount = await insertTableViaParseAndInsertHtml(
          plugin,
          headers,
          rows,
          parentId,
          cursor
        );
      }

      cursor += Math.max(1, insertedCount);
      continue;
    }

    const rem = await plugin.rem.createRem();
    if (!rem) continue;

    if (node.kind === 'code') {
      const richCode = await plugin.richText
        .code(node.text, node.codeLanguage || 'text')
        .value()
        .catch(() => [node.text]);
      await rem.setText(richCode);
      await rem.setIsCode(true).catch(() => undefined);
    } else {
      const richText = await parseSafeRichText(plugin, node.text);
      await rem.setText(richText);
      await rem.setEnablePractice(false).catch(() => undefined);
    }

    // Pass explicit index so RemNote preserves exact top-to-bottom outline order
    await rem.setParent(parentId, cursor++);

    if (node.kind === 'heading' && node.headingLevel) {
      const size = node.headingLevel === 1 ? 'H2' : node.headingLevel === 2 ? 'H3' : undefined;
      if (size) {
        await rem.setFontSize(size).catch(() => undefined);
      }
    } else if (node.kind === 'quote') {
      await rem.setIsQuote(true).catch(() => undefined);
    }

    if (node.children.length > 0) {
      await createOutlineNodesRecursively(plugin, node.children, rem._id, tableSaveMode);
    }
  }
}

export async function saveExplanationToRemNote(
  plugin: RNPlugin,
  markdown: string,
  context: ExtractedContext | null,
  settings: DeepSeekSettings,
  overrideMode?: FlashcardTargetMode
): Promise<{ remId: string; parentLabel: string }> {
  const target = await resolveTargetParentRem(plugin, context, settings, overrideMode);
  if (!target) {
    throw new Error('Không tìm được vị trí lưu ghi chú trong RemNote.');
  }

  const shortTitle = context?.selectedText
    ? context.selectedText.replace(/\s+/g, ' ').slice(0, 64)
    : 'DeepSeek Note';

  const headerRem = await plugin.rem.createRem();
  if (!headerRem) {
    throw new Error('Không thể tạo Rem ghi chú.');
  }

  await headerRem.setText([`DeepSeek: ${shortTitle}`]);
  await headerRem.setParent(target.parentRem._id);

  const outline = parseMarkdownToOutlineTree(markdown);
  if (outline.length > 0) {
    await createOutlineNodesRecursively(plugin, outline, headerRem._id, settings.tableSaveMode);
    await headerRem.expand(undefined, true).catch(() => undefined);
  } else {
    const childRem = await plugin.rem.createRem();
    if (childRem) {
      await childRem.setText([markdown.trim()]);
      await childRem.setParent(headerRem._id, 0);
    }
  }

  return {
    remId: headerRem._id,
    parentLabel: target.label,
  };
}
