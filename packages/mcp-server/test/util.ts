import { WebSocket } from "ws";

/** Open a WebSocket and collect JSON messages; `next()` resolves with the next unread one. */
export function openSocket(url: string, headers: Record<string, string> = {}) {
  const ws = new WebSocket(url, { headers });
  const queue: any[] = [];
  const waiters: ((m: any) => void)[] = [];
  ws.on("message", (data) => {
    const msg = JSON.parse(String(data));
    const w = waiters.shift();
    if (w) w(msg); else queue.push(msg);
  });
  const opened = new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); ws.once("unexpected-response", () => reject(new Error("rejected"))); });
  return {
    ws, opened,
    next(timeoutMs = 4000): Promise<any> {
      if (queue.length) return Promise.resolve(queue.shift());
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("timed out waiting for a WebSocket message")), timeoutMs);
        waiters.push((m) => { clearTimeout(t); resolve(m); });
      });
    },
    pending: () => queue.length,
    close: () => ws.terminate(),
  };
}

/** Resolves true if the socket was refused (handshake failed), false if it opened. */
export function socketRefused(url: string, headers: Record<string, string> = {}): Promise<boolean> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers });
    const done = (v: boolean) => { try { ws.terminate(); } catch { /* already gone */ } resolve(v); };
    ws.once("open", () => done(false));
    ws.once("error", () => done(true));
    ws.once("unexpected-response", () => done(true));
    ws.once("close", () => done(true));
  });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
