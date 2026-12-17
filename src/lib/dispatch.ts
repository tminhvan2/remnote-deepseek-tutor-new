import type { RNPlugin } from '@remnote/plugin-sdk';
import { STORAGE_KEYS, WIDGET_IDS } from './settings';
import type { ExtractedContext, TutorAction, TutorRequestPayload } from './types';

export async function dispatchToTutor(
  plugin: RNPlugin,
  context: ExtractedContext,
  action: TutorAction = 'explain'
): Promise<TutorRequestPayload> {
  const payload: TutorRequestPayload = {
    requestId: Date.now() * 1000 + Math.floor(Math.random() * 1000),
    action,
    context,
    createdAt: Date.now(),
  };

  await plugin.storage.setSession(STORAGE_KEYS.ACTIVE_REQUEST, payload);
  await plugin.window.openWidgetInRightSidebar(WIDGET_IDS.TUTOR_SIDEBAR);
  return payload;
}
