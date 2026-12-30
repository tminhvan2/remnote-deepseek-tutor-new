import { IELTS_PHRASE_WORD_FORMS, IELTS_STUDY_ENTRY_COUNT, IELTS_STUDY_PHRASES, IELTS_VOCABULARY_FAMILIES } from '../data/ieltsVocabulary';

export { IELTS_STUDY_ENTRY_COUNT };
export type VocabularySourceFilter = 'academic' | 'general' | 'phrase';

export const ALL_VOCABULARY_SOURCES: readonly VocabularySourceFilter[] = ['academic', 'general', 'phrase'];

export const IELTS_VOCABULARY_SOURCE_COUNTS = {
  academic: IELTS_VOCABULARY_FAMILIES.filter(([, , source]) => source === 'academic').length,
  general: IELTS_VOCABULARY_FAMILIES.filter(([, , source]) => source === 'general').length,
  phrase: IELTS_STUDY_PHRASES.length,
} as const;

export interface VocabularyGap {
  start: number;
  end: number;
  term: string;
  source: 'phrase' | 'academic' | 'general' | 'fallback' | 'sentence';
}

export const normalizeVocabularyToken = (text: string) => text.normalize('NFC').toLowerCase().replace(/’/g, "'")
  .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

const functionWords = new Set(`a an the am is are was were be been being have has had having do does did done
i me my mine myself you your yours he him his she her hers it its we us our ours they them their theirs
this that these those who whom whose which what when where why how of to in on at by for from with without
into onto upon over under above below and or but nor if so than then as because though although while until
unless whether not no yes all any some each every both either neither other another such same
can could may might must shall should will would ought also just very quite too only even ever never
always often sometimes already yet still again once here there now ago much many more most less least
few little first second third next last own well about after before through between among during along
across around toward towards up down out off back away else otherwise really almost rather`.split(/\s+/));

type PhrasePattern = { term: string; tokens: Set<string>[] };
let cachedIndex: {
  academicVocabulary: Map<string, string>;
  generalVocabulary: Map<string, string>;
  phrasesByFirstWord: Map<string, PhrasePattern[]>;
} | undefined;

function vocabularyIndex() {
  if (cachedIndex) return cachedIndex;
  const families = new Map(IELTS_VOCABULARY_FAMILIES.map(([term, forms]) => [term, new Set(forms.map(normalizeVocabularyToken))]));
  for (const [term, forms] of Object.entries(IELTS_PHRASE_WORD_FORMS)) families.set(term, new Set(forms.map(normalizeVocabularyToken)));
  const academicVocabulary = new Map<string, string>();
  const generalVocabulary = new Map<string, string>();
  for (const [term, forms, source] of IELTS_VOCABULARY_FAMILIES) {
    const target = source === 'academic' ? academicVocabulary : generalVocabulary;
    for (const form of forms) {
      const key = normalizeVocabularyToken(form);
      if (!target.has(key)) target.set(key, term);
    }
  }
  const phrasesByFirstWord = new Map<string, PhrasePattern[]>();
  for (const term of IELTS_STUDY_PHRASES) {
    const tokens = term.split(' ').map(token => families.get(token) || new Set([token]));
    const pattern = { term, tokens };
    for (const form of tokens[0]) phrasesByFirstWord.set(form, [...(phrasesByFirstWord.get(form) || []), pattern]);
  }
  return cachedIndex = { academicVocabulary, generalVocabulary, phrasesByFirstWord };
}

/** Seeded only to keep a session stable while typing; this is not security randomness. */
export function selectVocabularyGaps(
  context: string[],
  maxWords: number,
  maxBlanks: number,
  seed: number,
  enabledSources?: readonly VocabularySourceFilter[],
  allowFallback = true
): VocabularyGap[] {
  const { academicVocabulary, generalVocabulary, phrasesByFirstWord } = vocabularyIndex();
  const activeSources = new Set<VocabularySourceFilter>(
    enabledSources && enabledSources.length > 0 ? enabledSources : ALL_VOCABULARY_SOURCES
  );
  let state = seed >>> 0;
  const random = () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const tokens = context.map(normalizeVocabularyToken);
  const candidates: Array<VocabularyGap & { priority: number; order: number }> = [];
  for (let start = 0; start < tokens.length; start++) {
    if (activeSources.has('phrase') && maxWords > 1) {
      for (const phrase of phrasesByFirstWord.get(tokens[start]) || []) {
        if (phrase.tokens.length > maxWords || start + phrase.tokens.length > tokens.length) continue;
        if (phrase.tokens.every((forms, offset) => forms.has(tokens[start + offset]))) {
          candidates.push({ start, end: start + phrase.tokens.length, term: phrase.term, source: 'phrase', priority: 3, order: random() });
        }
      }
    }
    if (!functionWords.has(tokens[start]) && tokens[start].length >= 3) {
      const academicTerm = activeSources.has('academic') ? academicVocabulary.get(tokens[start]) : undefined;
      if (academicTerm) {
        candidates.push({ start, end: start + 1, term: academicTerm, source: 'academic', priority: 2, order: random() });
      } else {
        const generalTerm = activeSources.has('general') ? generalVocabulary.get(tokens[start]) : undefined;
        if (generalTerm) {
          candidates.push({ start, end: start + 1, term: generalTerm, source: 'general', priority: 1, order: random() });
        }
      }
    }
  }
  if (!candidates.length) {
    if (!allowFallback) return [];
    let eligible = tokens.map((token, index) => ({ token, index })).filter(({ token }) => token.length >= 3 && !functionWords.has(token) && /\p{L}/u.test(token));
    if (!eligible.length) eligible = tokens.map((token, index) => ({ token, index })).filter(({ token }) => /[\p{L}\p{N}]/u.test(token));
    for (const { token, index } of eligible) candidates.push({ start: index, end: index + 1, term: token, source: 'fallback', priority: 0, order: random() });
  }
  const limit = Math.min(Math.max(1, Math.floor(maxBlanks) || 1), Math.max(1, Math.floor(context.length / 4)));
  const selected: VocabularyGap[] = [];
  for (const candidate of candidates.sort((a, b) => b.priority - a.priority || a.order - b.order)) {
    if (selected.some(gap => candidate.start < gap.end && candidate.end > gap.start)) continue;
    const { priority, order, ...gap } = candidate;
    selected.push(gap);
    if (selected.length >= limit) break;
  }
  return selected.sort((a, b) => a.start - b.start);
}
