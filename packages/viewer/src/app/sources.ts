/** The two data sources behind the same UI: a live preview server, or bundled replay files. */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { LiveClient, type LiveDeps, type LiveState, type SocketLike } from "../model/liveClient.js";
import { AUTOPLAY_INTERVAL_MS, EMPTY_PLAYER, playerReducer } from "../model/replayPlayer.js";
import { parseReplay, type ReplayDocument, type ReplayMeta, type TraceStep } from "../model/steps.js";

export function browserLiveDeps(): LiveDeps {
  return {
    pageUrl: window.location.href,
    fetch: (url, init) => window.fetch(url, init),
    openSocket: (url, protocols) => new WebSocket(url, protocols) as unknown as SocketLike,
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (h) => window.clearTimeout(h as number),
  };
}

export interface LiveSource {
  state: LiveState;
  setToken(token: string): void;
  retryNow(): void;
}

export function useLive(deps: LiveDeps | null): LiveSource {
  const [state, setState] = useState<LiveState>({ status: "connecting", steps: [], sessionId: null, tokenRejected: false, retryInMs: null });
  const client = useRef<LiveClient | null>(null);
  useEffect(() => {
    if (!deps) return;
    const c = new LiveClient(deps, setState);
    client.current = c;
    c.start();
    return () => { c.stop(); client.current = null; };
  }, [deps]);
  return {
    state,
    setToken: useCallback((t: string) => client.current?.setToken(t), []),
    retryNow: useCallback(() => client.current?.retryNow(), []),
  };
}

export interface ReplayEntry {
  id: string;
  title: string;
  description?: string;
  /** Path relative to the replays/ folder. */
  file: string;
  fixture: boolean;
  label?: string;
  recordedBy?: string;
  prompt?: string;
  recordedAt?: string;
}
export interface ReplayLoader {
  catalog(): Promise<ReplayEntry[]>;
  load(entry: ReplayEntry): Promise<unknown>;
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { cache: "no-cache", credentials: "omit" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
/** Replays sit next to the page (relative URLs, so any sub-path works). */
export const staticReplayLoader: ReplayLoader = {
  async catalog() {
    const body = (await getJson("./replays/index.json")) as { replays?: ReplayEntry[] };
    return Array.isArray(body?.replays) ? body.replays.filter((r) => r && typeof r.id === "string" && /^[\w.-]+\.json$/.test(String(r.file))) : [];
  },
  load: (entry) => getJson(`./replays/${entry.file}`),
};

export interface ReplaySource {
  entries: ReplayEntry[];
  currentId: string | null;
  meta: ReplayMeta | null;
  steps: TraceStep[];
  index: number;
  playing: boolean;
  loading: boolean;
  error: string | null;
  select(id: string): void;
  next(): void; prev(): void; seek(i: number): void; toggle(): void;
}

export interface InitialReplayParams {
  caseId: string | null;
  /** 0-based initial step index when `?step=N` or `#step=N` (1-based) is provided. */
  stepIndex: number | null;
}

/** Parse optional `?case=<id>&step=<1-based>` (or `#case=...&step=...`) parameters safely. */
export function parseReplayUrlParams(search: string, hash: string): InitialReplayParams {
  const merge = (raw: string) => new URLSearchParams(raw.replace(/^[?#]/, ""));
  const q = merge(search);
  const h = merge(hash);
  const rawCase = (q.get("case") ?? h.get("case") ?? "").trim();
  const caseId = /^[\w.-]+$/.test(rawCase) ? rawCase : null;
  const rawStep = (q.get("step") ?? h.get("step") ?? "").trim();
  const stepNum = /^\d+$/.test(rawStep) ? Number.parseInt(rawStep, 10) : Number.NaN;
  const stepIndex = Number.isInteger(stepNum) && stepNum >= 1 ? stepNum - 1 : null;
  return { caseId, stepIndex };
}

export function useReplay(loader: ReplayLoader | null): ReplaySource {
  const [entries, setEntries] = useState<ReplayEntry[]>([]);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [doc, setDoc] = useState<ReplayDocument | null>(null);
  const [loading, setLoading] = useState(!!loader);
  const [error, setError] = useState<string | null>(null);
  const [player, dispatch] = useReducer(playerReducer, EMPTY_PLAYER);
  const initialParams = useRef<InitialReplayParams | null>(null);
  const usedInitialStep = useRef(false);

  if (initialParams.current === null) {
    initialParams.current = typeof window !== "undefined"
      ? parseReplayUrlParams(window.location.search, window.location.hash)
      : { caseId: null, stepIndex: null };
  }

  useEffect(() => {
    if (!loader) return;
    let cancelled = false;
    loader.catalog().then((list) => {
      if (cancelled) return;
      setEntries(list);
      const wanted = initialParams.current?.caseId;
      const picked = (wanted && list.find((e) => e.id === wanted)) || list[0];
      if (picked) setCurrentId(picked.id); else { setLoading(false); setError("No replays are bundled with this page."); }
    }).catch(() => { if (!cancelled) { setLoading(false); setError("Could not load the list of replays."); } });
    return () => { cancelled = true; };
  }, [loader]);

  useEffect(() => {
    const entry = entries.find((e) => e.id === currentId);
    if (!loader || !entry) return;
    let cancelled = false;
    setLoading(true); setError(null);
    loader.load(entry).then((raw) => {
      if (cancelled) return;
      const parsed = parseReplay(raw);
      setDoc(parsed);
      const stepOverride = !usedInitialStep.current ? initialParams.current?.stepIndex ?? null : null;
      usedInitialStep.current = true;
      dispatch({ type: "load", length: parsed.steps.length, ...(stepOverride !== null ? { initialIndex: stepOverride } : {}) });
      setLoading(false);
    }).catch((e: unknown) => {
      if (cancelled) return;
      setDoc(null);
      dispatch({ type: "load", length: 0 });
      setLoading(false);
      setError(e instanceof Error && e.name !== "TypeError" && e.message && !e.message.startsWith("HTTP") ? e.message : "Could not load this replay.");
    });
    return () => { cancelled = true; };
  }, [loader, entries, currentId]);

  useEffect(() => {
    if (!player.playing) return;
    const t = window.setInterval(() => dispatch({ type: "tick" }), AUTOPLAY_INTERVAL_MS);
    return () => window.clearInterval(t);
  }, [player.playing]);

  const entry = entries.find((e) => e.id === currentId);
  const meta = useMemo<ReplayMeta | null>(() => {
    if (!entry) return null;
    // A replay is treated as a development fixture if either the catalogue or the file says so.
    const fixture = entry.fixture || !!doc?.meta?.fixture;
    const label = doc?.meta?.label ?? entry.label;
    const description = doc?.meta?.description ?? entry.description;
    // A source line is only ever shown for real recordings; a fixture never gets one.
    const recordedBy = fixture ? undefined : doc?.meta?.recordedBy ?? entry.recordedBy;
    const prompt = fixture ? undefined : doc?.meta?.prompt ?? entry.prompt;
    const recordedAt = fixture ? undefined : doc?.meta?.recordedAt ?? entry.recordedAt;
    return {
      fixture, title: doc?.meta?.title ?? entry.title, ...(label ? { label } : {}), ...(description ? { description } : {}),
      ...(recordedBy ? { recordedBy } : {}), ...(prompt ? { prompt } : {}), ...(recordedAt ? { recordedAt } : {}),
    };
  }, [entry, doc]);

  return {
    entries, currentId, meta, steps: doc?.steps ?? [], index: player.index, playing: player.playing, loading, error,
    select: useCallback((id: string) => setCurrentId(id), []),
    next: useCallback(() => dispatch({ type: "next" }), []),
    prev: useCallback(() => dispatch({ type: "prev" }), []),
    seek: useCallback((i: number) => dispatch({ type: "seek", index: i }), []),
    toggle: useCallback(() => dispatch({ type: "toggle" }), []),
  };
}
