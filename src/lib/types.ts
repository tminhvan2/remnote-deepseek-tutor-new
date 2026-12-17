export type TutorAction =
  | 'explain'
  | 'explain_deeper'
  | 'examples'
  | 'quiz'
  | 'flashcard'
  | 'chat';

export type ContextSourceKind =
  | 'editor_text'
  | 'editor_rem'
  | 'pdf_highlight'
  | 'pdf_area_highlight'
  | 'html_highlight'
  | 'manual';

export interface ContextDiagnostics {
  trigger: string;
  rawArgsSummary?: string;
  remId?: string;
  hasPdfHighlightPowerup?: boolean;
  hasHtmlHighlightPowerup?: boolean;
  textFromRem?: boolean;
  textFromDataSlot?: boolean;
  hasSurroundingContext?: boolean;
  isAreaImageHighlight?: boolean;
  pageNumber?: number;
  pdfRemId?: string;
}

export interface ExtractedContext {
  sourceKind: ContextSourceKind;
  selectedText: string;
  surroundingText?: string;
  sourceTitle?: string;
  sourceRemId?: string;
  parentDocumentId?: string;
  pageNumber?: number;
  isAreaHighlight?: boolean;
  diagnostics: ContextDiagnostics;
}

export interface TutorRequestPayload {
  requestId: number;
  action: TutorAction;
  context: ExtractedContext;
  createdAt: number;
}

export interface TutorChatMessage {
  id: string;
  role: 'user' | 'assistant';
  action?: TutorAction;
  label?: string;
  content: string;
  reasoning?: string;
  createdAt: number;
  error?: string;
}

export interface FlashcardDraft {
  id: string;
  front: string;
  back: string;
  extra?: string;
  direction: 'forward' | 'both';
  saved?: boolean;
  savedRemId?: string;
}

export interface TutorHistoryItem {
  id: string;
  context: ExtractedContext;
  messages: TutorChatMessage[];
  flashcards: FlashcardDraft[];
  updatedAt: number;
}

export type DeepSeekModel = 'deepseek-chat' | 'deepseek-reasoner' | string;

export type ExplanationLanguage = 'vi' | 'en' | 'vi_en';

export type FlashcardTargetMode = 'source_rem' | 'inbox_rem' | 'focused_rem';

export type TableSaveMode = 'html_simple_table' | 'remnote_table' | 'outline';

export interface DeepSeekSettings {
  apiKey: string;
  apiKeySource: 'local' | 'settings' | 'none';
  baseUrl: string;
  model: DeepSeekModel;
  customModel: string;
  language: ExplanationLanguage;
  flashcardTargetMode: FlashcardTargetMode;
  flashcardInboxName: string;
  tableSaveMode: TableSaveMode;
  customSystemPrompt: string;
  temperature: number;
}
