export type NoteTarget = 'daily' | 'inbox';

export interface NoteBridgePayload {
  title: string;
  content: string;
  tags?: string[];
  target?: NoteTarget;
  source?: string;
  url?: string | null;
  createdAt?: string;
}

export type NoteBridgeResult =
  | { ok: true; path?: string }
  | { ok: false; unconfigured?: boolean; error: string };

function getNotesBridgeUrl(): string {
  return (process.env.NOTES_BRIDGE_URL || '').trim().replace(/\/+$/, '');
}

function getNotesBridgeToken(): string {
  return (process.env.NOTES_BRIDGE_TOKEN || process.env.API_SECRET_KEY || '').trim();
}

/** Returns true when NOTES_BRIDGE_URL is configured. */
export function isNotesBridgeConfigured(): boolean {
  return Boolean(getNotesBridgeUrl());
}

/**
 * Forwards a note capture to the companion Go service (`alekssro/notes-bridge`).
 * Never throws on network or HTTP errors so callers can cleanly fall back to Needs Review.
 */
export async function sendNoteToBridge(payload: NoteBridgePayload): Promise<NoteBridgeResult> {
  const baseUrl = getNotesBridgeUrl();
  if (!baseUrl) {
    return {
      ok: false,
      unconfigured: true,
      error: 'NOTES_BRIDGE_URL is not configured',
    };
  }

  const token = getNotesBridgeToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const body: NoteBridgePayload = {
    ...payload,
    target: payload.target || 'daily',
    createdAt: payload.createdAt || new Date().toISOString(),
  };

  try {
    const res = await fetch(`${baseUrl}/notes`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) {
      let detail = '';
      try {
        detail = await res.text();
      } catch {
        // ignore
      }
      return {
        ok: false,
        error: `notes-bridge returned HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`,
      };
    }

    let path: string | undefined;
    try {
      const data = await res.json();
      if (data && typeof data.path === 'string' && data.path.trim()) {
        path = data.path.trim();
      }
    } catch {
      // response may be empty 200/204
    }

    return { ok: true, path };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Network error reaching notes-bridge';
    return { ok: false, error: message };
  }
}

/**
 * Combines Android Web Share Target query params (`title`, `text`, `url`)
 * without duplicating the URL or title when Android embeds the URL inside `text`.
 */
export function formatSharedCaptureText(params: {
  title?: string | null;
  text?: string | null;
  url?: string | null;
}): { text: string; url: string | null } {
  const title = (params.title || '').trim();
  const rawText = (params.text || '').trim();
  const url = (params.url || '').trim() || null;

  const parts: string[] = [];

  if (title) {
    const textStartsWithTitle =
      rawText.toLowerCase().startsWith(title.toLowerCase()) ||
      rawText.toLowerCase().includes(title.toLowerCase());
    if (!textStartsWithTitle) {
      parts.push(title);
    }
  }

  if (rawText) {
    parts.push(rawText);
  }

  if (url) {
    const combinedLower = parts.join('\n').toLowerCase();
    if (!combinedLower.includes(url.toLowerCase())) {
      parts.push(url);
    }
  }

  return {
    text: parts.join('\n').trim(),
    url,
  };
}
