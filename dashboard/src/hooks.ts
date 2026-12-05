import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from './api';

/** Fetch JSON; refetches when `path` changes; optional polling. */
export function useApi<T = any>(path: string | null, { poll }: { poll?: number } = {}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!path);
  const seq = useRef(0);

  const load = useCallback(
    async (quiet = false) => {
      if (!path) return;
      const my = ++seq.current;
      if (!quiet) setLoading(true);
      try {
        const d = await api<T>(path);
        if (my === seq.current) {
          setData(d);
          setError(null);
        }
      } catch (e: any) {
        if (my === seq.current) setError(e.message);
      } finally {
        if (my === seq.current) setLoading(false);
      }
    },
    [path],
  );

  useEffect(() => {
    load();
    if (!poll) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') load(true);
    }, poll);
    return () => clearInterval(t);
  }, [load, poll]);

  return { data, error, loading, reload: () => load(true), setData };
}

/** A query-string backed state value (keeps filters in the URL so links are shareable). */
export function useParam(name: string, fallback: string): [string, (v: string) => void] {
  const [params, setParams] = useSearchParams();
  const value = params.get(name) ?? fallback;
  const set = useCallback(
    (v: string) => {
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (v === '' || v === fallback) next.delete(name);
          else next.set(name, v);
          return next;
        },
        { replace: true },
      );
    },
    [name, fallback, setParams],
  );
  return [value, set];
}
