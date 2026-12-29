// The server address comes from mobile/.env.local (EXPO_PUBLIC_API_URL), not from the sign-in screen.
const serverUrl = (process.env.EXPO_PUBLIC_API_URL ?? "").trim().replace(/\/+$/, "");

export const getServerUrl = () => serverUrl;

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
/** No signal, server down, or timed out. The entry stays on the phone and is sent later. */
export class OfflineError extends Error {}

/** Answers that mean "not now": too many requests, or the server starting up, restarting or busy. Worth a second try. */
const TRY_AGAIN = new Set([429, 502, 503, 504]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** What to show for a failed answer, in plain words. The server's own message when it sent one. */
function plainError(status: number, json: any): string {
  if (typeof json?.error === "string") return json.error;
  if (status === 429) return "The server is busy. Try again in a moment.";
  if (status >= 500) return "The server is starting up or busy. Try again in a moment.";
  return "The server refused this. Try again.";
}

/**
 * One call to the server. A dropped connection is tried once more, and a "not now" answer (429, 502, 503, 504) up to
 * twice more, after a short wait, so a server that is waking up or restarting does not show as an error. Saving is safe
 * to repeat: every entry is saved by its id. A call that runs out of time is not repeated (the wait would double).
 * If the server still cannot be reached it is an OfflineError: entries stay on the phone, and sign-in can use the PIN kept here.
 */
export async function api<T>(path: string, opts: { method?: string; body?: unknown; token?: string | null; timeoutMs?: number } = {}): Promise<T> {
  if (!serverUrl) throw new OfflineError("Server address is not set");
  for (let attempt = 0; ; attempt++) {
    const ctl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ctl.abort(); }, opts.timeoutMs ?? 15_000);
    let res: Response;
    try {
      res = await fetch(serverUrl + path, {
        method: opts.method ?? (opts.body ? "POST" : "GET"),
        headers: { "content-type": "application/json", ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: ctl.signal,
      });
    } catch {
      clearTimeout(timer);
      if (!timedOut && attempt < 1) { await sleep(1000); continue; }
      throw new OfflineError("Cannot reach the server");
    }
    clearTimeout(timer);
    if (TRY_AGAIN.has(res.status) && attempt < 2) {
      const after = Number(res.headers.get("retry-after"));
      await sleep(Math.min(after > 0 ? after * 1000 : 1500 * (attempt + 1), 5000));
      continue;
    }
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      // Still starting up or restarting after the tries: treat it like no connection, so nothing is lost or refused.
      if (res.status >= 502 && res.status <= 504) throw new OfflineError(plainError(res.status, json));
      throw new ApiError(res.status, plainError(res.status, json));
    }
    return json as T;
  }
}
