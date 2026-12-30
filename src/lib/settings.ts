import type { RNPlugin } from '@remnote/plugin-sdk';
import { DEFAULT_TRANSCRIPTION_BASE_URL, type TranscriptionLanguage } from './transcript';
import type {
  DeepSeekSettings,
  ExplanationLanguage,
  FlashcardTargetMode,
} from './types';

export const SETTING_IDS = {
  API_KEY: 'deepseek-api-key',
  BASE_URL: 'deepseek-base-url',
  MODEL: 'deepseek-model',
  CUSTOM_MODEL: 'deepseek-custom-model',
  LANGUAGE: 'deepseek-explanation-language',
  FLASHCARD_TARGET_MODE: 'deepseek-flashcard-target-mode',
  FLASHCARD_INBOX_NAME: 'deepseek-flashcard-inbox-name',
  TABLE_SAVE_MODE: 'deepseek-table-save-mode',
  CUSTOM_SYSTEM_PROMPT: 'deepseek-custom-system-prompt',
  TEMPERATURE: 'deepseek-temperature',
  SHOW_FLOATING_BUTTON: 'deepseek-show-floating-button',
  AUTO_EXPLAIN_POPUP: 'deepseek-auto-explain-popup',
  TRANSCRIPTION_API_KEY: 'deepgram-api-key',
  TRANSCRIPTION_BASE_URL: 'deepgram-transcription-base-url',
  TRANSCRIPTION_LANGUAGE: 'deepgram-transcription-language',
} as const;

export const STORAGE_KEYS = {
  ACTIVE_REQUEST: 'deepseek_tutor_active_request',
  LAST_CONSUMED_REQUEST_ID: 'deepseek_tutor_last_consumed_request_id',
  LOCAL_API_KEY: 'deepseek_tutor_local_api_key',
  LOCAL_TRANSCRIPTION_API_KEY: 'deepgram_local_api_key',
  HISTORY: 'deepseek_tutor_history_v1',
  FLOATING_SELECTION_CTX: 'deepseek_floating_selection_ctx',
  FLOATING_WIDGET_ID: 'deepseek_floating_widget_id',
  LAST_TEXT_SELECTION: 'deepseek_last_text_selection',
} as const;

export const WIDGET_IDS = {
  TUTOR_SIDEBAR: 'deepseek_tutor',
  SELECTED_TEXT_MENU: 'selected_text_explain',
  PDF_HIGHLIGHT_TOOLBAR: 'pdf_highlight_toolbar',
  FLOATING_EXPLAIN_BTN: 'floating_explain_btn',
} as const;

export const DEFAULT_BASE_URL = 'https://api.deepseek.com';
export const DEFAULT_INBOX_NAME = 'DeepSeek Flashcards';

export async function registerPluginSettings(plugin: RNPlugin): Promise<void> {
  await plugin.settings.registerStringSetting({
    id: SETTING_IDS.TRANSCRIPTION_API_KEY,
    title: 'Deepgram API Key',
    description: 'Used only for audio transcription and word timestamps. Get a key at https://console.deepgram.com. For device-only storage, use the Deepgram key field in Audio & Dictation. Separate from your DeepSeek chat key.',
    defaultValue: '',
  });
  await plugin.settings.registerStringSetting({
    id: SETTING_IDS.TRANSCRIPTION_BASE_URL,
    title: 'Deepgram Base URL',
    description: 'Default: https://api.deepgram.com. Only change to a trusted Deepgram proxy; your Deepgram key and audio are sent here. /v1/listen is appended automatically.',
    defaultValue: DEFAULT_TRANSCRIPTION_BASE_URL,
  });
  await plugin.settings.registerDropdownSetting({
    id: SETTING_IDS.TRANSCRIPTION_LANGUAGE,
    title: 'Deepgram Audio Language',
    description: 'Language spoken in the recording, independent of the Tutor explanation language. Uses Nova-3 with word timestamps.',
    defaultValue: 'en',
    options: [
      { key: 'en', label: 'English', value: 'en' },
      { key: 'vi', label: 'Tiếng Việt', value: 'vi' },
      { key: 'multi', label: 'Multilingual (mixed languages)', value: 'multi' },
    ],
  });
  await plugin.settings.registerStringSetting({
    id: SETTING_IDS.API_KEY,
    title: 'DeepSeek API Key',
    description:
      'Your DeepSeek API key (starts with sk-...). Get one at https://platform.deepseek.com. For device-only (unsynced) storage, you can instead set it inside the DeepSeek Tutor sidebar Key menu.',
    defaultValue: '',
  });

  await plugin.settings.registerDropdownSetting({
    id: SETTING_IDS.MODEL,
    title: 'DeepSeek Model',
    description:
      'Choose deepseek-chat (fast, ideal for explanations & flashcards) or deepseek-reasoner (deep step-by-step reasoning).',
    defaultValue: 'deepseek-chat',
    options: [
      { key: 'deepseek-chat', label: 'deepseek-chat (Fast / V3)', value: 'deepseek-chat' },
      { key: 'deepseek-reasoner', label: 'deepseek-reasoner (Reasoning / R1)', value: 'deepseek-reasoner' },
      { key: 'custom', label: 'Custom model ID (set below)', value: 'custom' },
    ],
  });

  await plugin.settings.registerStringSetting({
    id: SETTING_IDS.CUSTOM_MODEL,
    title: 'Custom Model ID (Optional)',
    description:
      'Used only when DeepSeek Model is set to "Custom model ID", e.g., when using OpenRouter or another OpenAI-compatible proxy.',
    defaultValue: '',
  });

  await plugin.settings.registerDropdownSetting({
    id: SETTING_IDS.LANGUAGE,
    title: 'Explanation Language',
    description: 'Language used by DeepSeek Tutor for explanations, examples, quizzes, and flashcards.',
    defaultValue: 'vi_en',
    options: [
      {
        key: 'vi_en',
        label: 'Tiếng Việt + Ví dụ Tiếng Anh (Recommended)',
        value: 'vi_en',
      },
      {
        key: 'vi',
        label: 'Tiếng Việt hoàn toàn',
        value: 'vi',
      },
      {
        key: 'en',
        label: 'English only',
        value: 'en',
      },
    ],
  });

  await plugin.settings.registerDropdownSetting({
    id: SETTING_IDS.FLASHCARD_TARGET_MODE,
    title: 'Default Flashcard Save Location',
    description: 'Where created flashcards and saved explanations should be placed.',
    defaultValue: 'source_rem',
    options: [
      {
        key: 'source_rem',
        label: 'Under source Rem / PDF highlight (falls back to Inbox)',
        value: 'source_rem',
      },
      {
        key: 'inbox_rem',
        label: 'Always under Flashcard Inbox Rem',
        value: 'inbox_rem',
      },
      {
        key: 'focused_rem',
        label: 'Under currently focused Rem (falls back to Inbox)',
        value: 'focused_rem',
      },
    ],
  });

  await plugin.settings.registerStringSetting({
    id: SETTING_IDS.FLASHCARD_INBOX_NAME,
    title: 'Flashcard Inbox Rem Name',
    description:
      'Top-level Rem used when saving flashcards to Inbox (auto-created if it does not exist).',
    defaultValue: DEFAULT_INBOX_NAME,
  });

  await plugin.settings.registerDropdownSetting({
    id: SETTING_IDS.TABLE_SAVE_MODE,
    title: 'Table Format When Saving to Rem',
    description:
      'How Markdown tables inside explanations are saved into RemNote.',
    defaultValue: 'html_simple_table',
    options: [
      {
        key: 'html_simple_table',
        label: 'Simple Table (via RemNote HTML parser — Recommended)',
        value: 'html_simple_table',
      },
      {
        key: 'remnote_table',
        label: 'RemNote Table (Properties & Tag via createTable API)',
        value: 'remnote_table',
      },
      {
        key: 'outline',
        label: 'Structured Outline Bullets (no table)',
        value: 'outline',
      },
    ],
  });

  await plugin.settings.registerStringSetting({
    id: SETTING_IDS.BASE_URL,
    title: 'API Base URL',
    description:
      'Default: https://api.deepseek.com. Change only if using a custom proxy or OpenAI-compatible endpoint.',
    defaultValue: DEFAULT_BASE_URL,
  });

  await plugin.settings.registerNumberSetting({
    id: SETTING_IDS.TEMPERATURE,
    title: 'Temperature (0.0 – 1.5)',
    description: 'Lower = more precise & factual; higher = more creative examples. Ignored by deepseek-reasoner.',
    defaultValue: 0.4,
  });

  await plugin.settings.registerStringSetting({
    id: SETTING_IDS.CUSTOM_SYSTEM_PROMPT,
    title: 'Custom Tutor Instructions (Optional)',
    description:
      'Extra instructions appended to every DeepSeek prompt (e.g., "Focus on medical terminology" or "Explain at IELTS Band 7 level").',
    defaultValue: '',
    multiline: true,
  });

  await plugin.settings.registerBooleanSetting({
    id: SETTING_IDS.SHOW_FLOATING_BUTTON,
    title: 'Show Floating Explain Icon on Text Selection',
    description:
      'Displays a 1-click DeepSeek explain icon right next to the text formatting bar whenever you highlight text in the Editor.',
    defaultValue: true,
  });

  await plugin.settings.registerBooleanSetting({
    id: SETTING_IDS.AUTO_EXPLAIN_POPUP,
    title: 'Auto-Explain in Selected Text Menu (⚙️)',
    description:
      'Automatically start explaining as soon as you open the DeepSeek tab in the Selected Text Menu.',
    defaultValue: true,
  });
}

export async function loadTranscriptionSettings(plugin: RNPlugin): Promise<{
  apiKey: string; apiKeySource: 'local' | 'settings' | 'none'; baseUrl: string; language: TranscriptionLanguage;
}> {
  const [localKey, settingsKey, baseUrl, language] = await Promise.all([
    plugin.storage.getLocal<string>(STORAGE_KEYS.LOCAL_TRANSCRIPTION_API_KEY),
    plugin.settings.getSetting<string>(SETTING_IDS.TRANSCRIPTION_API_KEY),
    plugin.settings.getSetting<string>(SETTING_IDS.TRANSCRIPTION_BASE_URL),
    plugin.settings.getSetting<string>(SETTING_IDS.TRANSCRIPTION_LANGUAGE),
  ]);
  const local = (localKey || '').trim();
  const configured = (settingsKey || '').trim();
  return {
    apiKey: local || configured,
    apiKeySource: local ? 'local' : configured ? 'settings' : 'none',
    baseUrl: (baseUrl || DEFAULT_TRANSCRIPTION_BASE_URL).trim() || DEFAULT_TRANSCRIPTION_BASE_URL,
    language: language === 'vi' || language === 'multi' ? language : 'en',
  };
}

export async function loadDeepSeekSettings(plugin: RNPlugin): Promise<DeepSeekSettings> {
  const [
    localKey,
    settingsKey,
    baseUrl,
    modelSetting,
    customModel,
    language,
    flashcardTargetMode,
    flashcardInboxName,
    tableSaveMode,
    customSystemPrompt,
    temperature,
  ] = await Promise.all([
    plugin.storage.getLocal<string>(STORAGE_KEYS.LOCAL_API_KEY),
    plugin.settings.getSetting<string>(SETTING_IDS.API_KEY),
    plugin.settings.getSetting<string>(SETTING_IDS.BASE_URL),
    plugin.settings.getSetting<string>(SETTING_IDS.MODEL),
    plugin.settings.getSetting<string>(SETTING_IDS.CUSTOM_MODEL),
    plugin.settings.getSetting<string>(SETTING_IDS.LANGUAGE),
    plugin.settings.getSetting<string>(SETTING_IDS.FLASHCARD_TARGET_MODE),
    plugin.settings.getSetting<string>(SETTING_IDS.FLASHCARD_INBOX_NAME),
    plugin.settings.getSetting<string>(SETTING_IDS.TABLE_SAVE_MODE),
    plugin.settings.getSetting<string>(SETTING_IDS.CUSTOM_SYSTEM_PROMPT),
    plugin.settings.getSetting<number>(SETTING_IDS.TEMPERATURE),
  ]);

  const trimmedLocal = (localKey || '').trim();
  const trimmedSettings = (settingsKey || '').trim();
  const apiKey = trimmedLocal || trimmedSettings;
  const apiKeySource: DeepSeekSettings['apiKeySource'] = trimmedLocal
    ? 'local'
    : trimmedSettings
      ? 'settings'
      : 'none';

  const resolvedModel =
    modelSetting === 'custom' && customModel?.trim()
      ? customModel.trim()
      : modelSetting && modelSetting !== 'custom'
        ? modelSetting
        : 'deepseek-chat';

  const normalizedBaseUrl = (baseUrl || DEFAULT_BASE_URL).trim().replace(/\/+$/, '');
  const safeTemp =
    typeof temperature === 'number' && Number.isFinite(temperature)
      ? Math.max(0, Math.min(1.5, temperature))
      : 0.4;

  return {
    apiKey,
    apiKeySource,
    baseUrl: normalizedBaseUrl || DEFAULT_BASE_URL,
    model: resolvedModel,
    customModel: (customModel || '').trim(),
    language: (language as ExplanationLanguage) || 'vi_en',
    flashcardTargetMode: (flashcardTargetMode as FlashcardTargetMode) || 'source_rem',
    flashcardInboxName: (flashcardInboxName || DEFAULT_INBOX_NAME).trim() || DEFAULT_INBOX_NAME,
    tableSaveMode:
      tableSaveMode === 'remnote_table' || tableSaveMode === 'outline'
        ? tableSaveMode
        : 'html_simple_table',
    customSystemPrompt: (customSystemPrompt || '').trim(),
    temperature: safeTemp,
  };
}

export function getPluginIconUrl(plugin: RNPlugin): string {
  if (plugin.rootURL) {
    return `${plugin.rootURL.replace(/\/+$/, '')}/icon-deepseek.svg`;
  }
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="4" y="4" width="56" height="56" rx="16" fill="#4F46E5"/><path d="M32 15l3.6 10.4L46 29l-10.4 3.6L32 43l-3.6-10.4L18 29l10.4-3.6L32 15z" fill="#FFFFFF"/></svg>'
  );
}

export const AUDIO_ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none"><path d="M5 18v-3a11 11 0 0 1 22 0v3M5 17H3v9h6v-9H5zm22 0h2v9h-6v-9h4zM13 14v9m3-13v16m3-12v9" stroke="#247442" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
export const getAudioIconUrl = () => 'data:image/svg+xml;utf8,' + encodeURIComponent(AUDIO_ICON_SVG);
