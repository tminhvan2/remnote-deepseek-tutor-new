/** Offline UI fixture: no RemNote connection, API key or paid request. */
import React, { useEffect, useState } from 'react';
import ReactDOM from 'react-dom';
import { buildDictationExercises, encodeMonoWav, TRANSCRIPT_LAST_KEY, TRANSCRIPT_REQUEST_KEY, transcriptStorageKey } from '../../src/lib/transcript';

const long = new URLSearchParams(location.search).has('long');
const duration = long ? 120 : 8;
const audioUrl = URL.createObjectURL(new Blob([encodeMonoWav(new Float32Array(duration * 16000))], { type: 'audio/wav' }));
const source = { sourceRemId: 'audio-fixture', targetRemId: 'command-fixture', audioUrl };
const aligned = !new URLSearchParams(location.search).has('unaligned');
const ielts = new URLSearchParams(location.search).has('ielts');
const text = ielts ? 'Researchers conducted research on climate change in the city. Renewable energy improves public health.' : 'Please open the window. Thank you!';
const words = ielts ? [
  { text: 'Researchers', start: .2, end: .5 }, { text: 'conducted', start: .6, end: 1 },
  { text: 'research', start: 1.1, end: 1.5 }, { text: 'on', start: 1.6, end: 1.8 },
  { text: 'climate', start: 1.9, end: 2.2 }, { text: 'change', start: 2.3, end: 2.6 },
  { text: 'in', start: 2.7, end: 2.85 }, { text: 'the', start: 2.9, end: 3.05 },
  { text: 'city.', start: 3.1, end: 3.5 }, { text: 'Renewable', start: 4.2, end: 4.5 },
  { text: 'energy', start: 4.6, end: 5 }, { text: 'improves', start: 5.1, end: 5.5 },
  { text: 'public', start: 5.6, end: 6 }, { text: 'health.', start: 6.1, end: 6.5 },
] : [
  { text: 'Please', start: .2, end: .5 }, { text: 'open', start: .6, end: 1 },
  { text: 'the', start: 1.1, end: 1.3 }, { text: 'window.', start: 1.4, end: 2 },
  { text: 'Thank', start: 3, end: 3.4 }, { text: 'you!', start: 3.5, end: 3.9 },
];
const segments = long ? Array.from({ length: 30 }, (_, i) => ({ text, start: i * 4, end: i * 4 + 3.9 })) : undefined;
const cached = { ...source, version: 1, provider: 'deepgram', text, duration, complete: true, updatedAt: Date.now(),
  chunks: [{ text, start: 0, end: duration }], segments, ...(aligned ? { words } : {}), savedRemId: 'saved-fixture', saveComplete: true };
const local = new Map([[TRANSCRIPT_LAST_KEY, source], [transcriptStorageKey(source.sourceRemId), cached]]);
const session = new Map([[TRANSCRIPT_REQUEST_KEY, { ...source, action: 'practice', createdAt: Date.now(), requestId: Date.now() }]]);
const counts = { fetch: 0, opens: 0 };
const originalFetch = window.fetch;
window.fetch = (...args) => { counts.fetch++; return originalFetch(...args); };
const plugin = {
  settings: { getSetting: async () => undefined },
  storage: {
    getLocal: async (key: string) => structuredClone(local.get(key)),
    setLocal: async (key: string, value: any) => { local.set(key, structuredClone(value)); },
    getSession: async (key: string) => session.get(key),
    setSession: async (key: string, value: any) => { session.set(key, value); },
    getSynced: async () => undefined,
    setSynced: async () => {},
  },
  rem: { findOne: async (id: string) => ({ _id: id, text: [], getParentRem: async () => undefined,
    getChildrenRem: async () => [], openRemInContext: async () => { counts.opens++; } }) },
  app: { toast: async () => {} },
};
(window as any).__audioPreview = { counts, cached, session, local, source, sentences: buildDictationExercises(cached as any, 'sentence') };
export function usePlugin() { return plugin; }
export function useTrackerPlugin(get: (p: typeof plugin) => Promise<any>) {
  const [value, setValue] = useState<any>();
  useEffect(() => {
    const update = () => { void get(plugin).then(setValue); };
    update(); window.addEventListener('audio-test-request', update);
    return () => window.removeEventListener('audio-test-request', update);
  }, []);
  return value;
}
export function renderWidget(Component: React.ComponentType) {
  ReactDOM.render(<Component />, document.getElementById('root'));
}
