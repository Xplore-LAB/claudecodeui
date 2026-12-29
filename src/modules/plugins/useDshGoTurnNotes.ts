import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { readDshGoEvents } from '@/modules/plugins/dshGoEvents';
import { authenticatedFetch } from '@/shared/api';

type Note = { text: string; tone?: string };
type Feed = { pkg: string; id: string };
type FeedData = { rev: string; notes: Record<string, Note> };

function readNotes(data: unknown): Record<string, Note> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  return Object.fromEntries(Object.entries(data).flatMap(([key, note]) => {
    if (!/^\d{1,10}$/.test(key) || typeof note?.text !== 'string' || !note.text.trim()) return [];
    return [[key, { text: note.text, tone: typeof note.tone === 'string' ? note.tone : undefined }]];
  }));
}

export function useDshGoTurnNotes(sessionId?: string | null) {
  // The chat transcript only needs the locale, not the settings translation bundle.
  const { i18n } = useTranslation('common');
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const [state, setState] = useState<{ sessionId: string; feeds: Feed[]; data: Record<string, FeedData> }>();

  useEffect(() => {
    if (!sessionId) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const query = new URLSearchParams({ locale });
    setState({ sessionId, feeds: [], data: {} });

    async function follow(feed: Feed, delay = 1000) {
      const key = `${feed.pkg}/${feed.id}`;
      try {
        await readDshGoEvents({ pkg: feed.pkg, id: feed.id, sessionId: sessionId!, locale }, signal, event => {
          const { rev } = event;
          if (typeof rev !== 'string' || (event.t !== 'data' && event.t !== 'patch')) return;
          delay = 1000;
          setState(current => {
            if (signal.aborted || !current || current.sessionId !== sessionId) return current;
            const previous = current.data[key];
            if (event.t === 'patch' && (!previous || event.base !== previous.rev)) return current;
            const notes = event.t === 'patch' ? { ...previous.notes, ...readNotes(event.merge) } : readNotes(event.data);
            if (event.t === 'patch' && event.merge && typeof event.merge === 'object') {
              for (const [id, value] of Object.entries(event.merge)) if (value === null) delete notes[id];
            }
            return { ...current, data: { ...current.data, [key]: { rev, notes } } };
          });
        });
      } catch {
        // Resubscribe for a fresh snapshot.
      }
      if (signal.aborted) return;
      const timer = setTimeout(() => {
        timers.delete(timer);
        void follow(feed, Math.min(delay * 2, 30_000));
      }, delay);
      timers.add(timer);
    }

    void authenticatedFetch(`/api/plugins/dsh-go/contributions?${query}`, { signal }).then(async response => {
      if (!response.ok) return;
      const { plugins } = await response.json() as {
        plugins: { pkg: string; contributes?: { 'turn.note'?: { id: string; ready: boolean }[] } }[];
      };
      if (signal.aborted) return;
      const feeds = plugins.flatMap(plugin => (plugin.contributes?.['turn.note'] ?? [])
        .filter(note => note.ready).slice(0, 1).map(note => ({ pkg: plugin.pkg, id: note.id }))).slice(0, 8);
      setState({ sessionId, feeds, data: {} });
      for (const feed of feeds) void follow(feed);
    }).catch(() => undefined);
    return () => {
      controller.abort();
      for (const timer of timers) clearTimeout(timer);
    };
  }, [sessionId, locale]);

  return (turn: number): Note[] => state && state.sessionId === sessionId
    ? state.feeds.flatMap(feed => {
      const note = state.data[`${feed.pkg}/${feed.id}`]?.notes[String(turn)];
      return note ? [note] : [];
    }).slice(0, 2) : [];
}
