import { addMonthsClamped, parseFlexibleDate, toISODate } from '../date';

export type CaptureAction = 'CREATE_TASK' | 'CREATE_EVENT' | 'CREATE_NOTE' | 'INBOX_TRIAGE';

export interface ParseContext {
  now?: Date;
  tz?: string;
  domains?: string[];
}

export interface ParsedCapture {
  action: CaptureAction;
  title: string;
  notes?: string;
  due_date?: string; // YYYY-MM-DD
  due_time?: string; // HH:MM (24h)
  end_time?: string; // HH:MM (24h)
  location?: string;
  priority?: 'TOP_3' | 'HIGH' | 'NORMAL' | 'LOW';
  domain_hint?: string;
  domain_confidence: number;
  tags?: string[];
  note_target?: 'daily' | 'inbox';
  recurrence?: 'DAILY' | 'WEEKLY' | 'MONTHLY' | null;
  confidence: number;
  requires_triage: boolean;
  provider_used: string;
}

export interface DomainCandidate {
  id: string;
  name: string;
}

export interface DomainResolution {
  domain: DomainCandidate | null;
  suggestedDomain: string | null;
  confident: boolean;
}

export const AUTO_FILE_CONFIDENCE_THRESHOLD = 0.72;
export const DOMAIN_CONFIDENCE_THRESHOLD = 0.85;

/**
 * Resolves a parsed domain hint to a real Domain ONLY when:
 *   1. It matches an existing Domain by exact case-insensitive name, AND
 *   2. `domain_confidence` meets or exceeds the threshold.
 * Otherwise `domain` is null (never auto-assigned) while `suggestedDomain`
 * preserves the hint for display in Needs Review.
 */
export function resolveConfidentDomain(
  parsed: Pick<ParsedCapture, 'domain_hint' | 'domain_confidence'> | null | undefined,
  domains: DomainCandidate[],
  threshold: number = DOMAIN_CONFIDENCE_THRESHOLD
): DomainResolution {
  const rawHint = parsed?.domain_hint?.trim();
  if (!rawHint) {
    return { domain: null, suggestedDomain: null, confident: false };
  }

  const q = rawHint.toLowerCase();
  const exact = domains.find((d) => d.name.trim().toLowerCase() === q) ?? null;
  const partial =
    exact ??
    domains.find((d) => {
      const nameLower = d.name.trim().toLowerCase();
      return nameLower.includes(q) || q.includes(nameLower);
    }) ??
    null;

  const suggestedDomain = partial?.name ?? rawHint;
  const conf = typeof parsed?.domain_confidence === 'number' ? parsed.domain_confidence : 0;

  if (exact && conf >= threshold) {
    return { domain: exact, suggestedDomain: exact.name, confident: true };
  }

  return { domain: null, suggestedDomain, confident: false };
}

const WEEKDAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEKDAYS_ES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

const AI_DEBUG = process.env.AI_DEBUG === 'true';

function formatNowInTz(
  now: Date,
  tz: string
): {
  isoDate: string;
  timeHHMM: string;
  weekdayEn: string;
  weekdayEs: string;
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
} {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      weekday: 'short',
    }).formatToParts(now);

    const get = (type: string) => parts.find((p) => p.type === type)?.value || '';
    const year = Number(get('year'));
    const month = Number(get('month'));
    const day = Number(get('day'));
    const rawHour = Number(get('hour'));
    const hour = rawHour === 24 ? 0 : rawHour;
    const minute = Number(get('minute'));
    const isoDate = `${get('year')}-${get('month')}-${get('day')}`;
    const timeHHMM = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    const localDate = new Date(year, month - 1, day);
    const idx = localDate.getDay();
    return {
      isoDate,
      timeHHMM,
      weekdayEn: WEEKDAYS_EN[idx],
      weekdayEs: WEEKDAYS_ES[idx],
      year,
      month,
      day,
      hour,
      minute,
    };
  } catch {
    const idx = now.getDay();
    const hour = now.getHours();
    const minute = now.getMinutes();
    return {
      isoDate: toISODate(now),
      timeHHMM: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
      weekdayEn: WEEKDAYS_EN[idx],
      weekdayEs: WEEKDAYS_ES[idx],
      year: now.getFullYear(),
      month: now.getMonth() + 1,
      day: now.getDate(),
      hour,
      minute,
    };
  }
}

function getReferenceDate(context?: ParseContext): Date {
  const now = context?.now ?? new Date();
  if (context?.tz) {
    const parts = formatNowInTz(now, context.tz);
    if (parts.year && parts.month && parts.day) {
      return new Date(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, 0, 0);
    }
  }
  return now;
}

function buildUpcomingCalendarLine(baseDate: Date): string {
  const entries: string[] = [];
  for (let i = 0; i <= 7; i++) {
    const d = addDays(baseDate, i);
    const idx = d.getDay();
    entries.push(`${toISODate(d)} (${WEEKDAYS_EN[idx]} / ${WEEKDAYS_ES[idx]})`);
  }
  return entries.join(', ');
}

export function buildSystemPrompt(context?: ParseContext): string {
  const now = context?.now ?? new Date();
  const tz = context?.tz || process.env.TZ || 'Europe/Madrid';
  const { isoDate, timeHHMM, weekdayEn, weekdayEs, year, month, day } = formatNowInTz(now, tz);
  const localRef = year && month && day ? new Date(year, month - 1, day) : now;
  const upcomingCalendar = buildUpcomingCalendarLine(localRef);
  const domains = (context?.domains || []).map((domain) => domain.trim()).filter(Boolean);

  const domainsBlock =
    domains.length > 0
      ? `Available Life OS domains (pick exact match when identifiable): ${domains.join(', ')}.`
      : 'Identify a concise domain_hint if clear (e.g. Work, Homelab, Home, Health, Finance).';

  return `You are the bilingual (Spanish + English) smart capture router for a personal Life OS hub.
Current date and time: ${isoDate} ${timeHHMM} (${weekdayEn} / ${weekdayEs}), timezone: ${tz}.
Next 7 days: ${upcomingCalendar}.
${domainsBlock}

Classify the user's capture (typed, voice memo, shared link, or email) into one of 4 actions and return STRICT JSON only (no markdown codeblocks):
{
  "action": "CREATE_TASK" | "CREATE_EVENT" | "CREATE_NOTE" | "INBOX_TRIAGE",
  "title": "Clean, concise title in the original language",
  "notes": "Extra context, URL, or body text, or null",
  "due_date": "YYYY-MM-DD resolved relative to ${isoDate}, or null",
  "due_time": "24h HH:MM (e.g. '17:30') or null",
  "end_time": "24h HH:MM or null",
  "location": "Location for events or null",
  "priority": "TOP_3" | "HIGH" | "NORMAL" | "LOW",
  "domain_hint": "Exact domain name from list or null",
  "domain_confidence": 0.0 to 1.0 (0.0 if domain_hint is null),
  "tags": ["lowercase", "tags"],
  "note_target": "daily" | "inbox" | null,
  "recurrence": "DAILY" | "WEEKLY" | "MONTHLY" | null,
  "confidence": 0.0 to 1.0,
  "requires_triage": true | false
}

Routing rules:
- "CREATE_TASK": Concrete action to do, errand, call, follow-up, reminder, or chore.
- "CREATE_EVENT": Appointment, meeting, meal, or scheduled time-bound event (dentista, reunión, cita, lunch, call with X at time).
- "CREATE_NOTE": Ideas, thoughts, reference snippets, links/articles to save to Obsidian. Set "note_target" to "daily" for quick thoughts/journal lines and "inbox" for longer reference notes or saved URLs.
- "INBOX_TRIAGE": Ambiguous captures, multi-item dumps, or uncertain intent. Set "requires_triage": true whenever ambiguous, multi-action, or confidence < ${AUTO_FILE_CONFIDENCE_THRESHOLD}.
- Do NOT downgrade a clear task to "INBOX_TRIAGE" merely because the domain is unclear: return "action": "CREATE_TASK" with high "confidence", populated "due_date", and low/zero "domain_confidence" so the app sets the due date directly and leaves domain assignment in Needs Review.

Due date rules:
- Always resolve Spanish and English date expressions directly into "due_date" (YYYY-MM-DD) and "due_time" (HH:MM 24h) using the calendar above: "hoy"/"today"/"esta tarde"/"esta noche"/"tonight", "mañana"/"tomorrow", "pasado mañana"/"day after tomorrow", weekdays ("el viernes", "este jueves", "next Monday", "antes del viernes", "by Friday"), offsets ("dentro de N días", "en N días", "in N days", "dentro de N semanas", "en N semanas", "in N weeks", "dentro de N meses", "en N meses", "in N months", "la semana que viene", "next week", "este fin de semana", "this weekend", "fin de mes", "end of month"), and calendar dates ("15 de enero", "Jan 15", "el día 20", "15/01", or numeric day-first DD/MM/YYYY like 05/10/2026 = 5 October 2026).
- Resolve relative time offsets from ${isoDate} ${timeHHMM} (rolling over to the next date if past midnight): "dentro de N minutos", "en N minutos", "in N minutes", "dentro de N horas", "en N horas", "in N hours", "dentro de media hora", "en media hora", "in half an hour" — set BOTH "due_date" (YYYY-MM-DD) and "due_time" (HH:MM 24h).
- Strip extracted date/time phrases and #domain tags from "title".

Domain / List confidence rules:
- Only set "domain_confidence" >= ${DOMAIN_CONFIDENCE_THRESHOLD} when the domain is unmistakably certain (e.g., an explicit #Domain tag or unmistakable domain-specific context).
- If unsure or guessing between domains, set "domain_confidence" < ${DOMAIN_CONFIDENCE_THRESHOLD} (or set "domain_hint": null and "domain_confidence": 0.0).`;
}

function parseLLMJson(raw: string): Record<string, unknown> | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();

  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall back to extracting the outermost JSON object from surrounding prose.
  }

  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(cleaned.slice(start, end + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Normalizes 24h (`9:05`, `17:30`) or 12h (`5:30 pm`, `12am`, `12pm`) times into `HH:MM`.
 */
export function normalizeTimeHHMM(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return undefined;

  const m12 = trimmed.match(/^(\d{1,2})(?::([0-5]\d))?\s*(am|pm)$/);
  if (m12) {
    let hour = Number(m12[1]);
    const minute = m12[2] || '00';
    const meridiem = m12[3];
    if (hour < 1 || hour > 12) return undefined;
    if (meridiem === 'am') {
      hour = hour === 12 ? 0 : hour;
    } else {
      hour = hour === 12 ? 12 : hour + 12;
    }
    return `${String(hour).padStart(2, '0')}:${minute}`;
  }

  const m24 = trimmed.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (m24) {
    return `${String(Number(m24[1])).padStart(2, '0')}:${m24[2]}`;
  }

  return undefined;
}

function coerceAction(rawAction: unknown): { action: CaptureAction; coercedToTriage: boolean } {
  const value = typeof rawAction === 'string' ? rawAction.trim().toUpperCase() : '';
  if (
    value === 'CREATE_TASK' ||
    value === 'CREATE_EVENT' ||
    value === 'CREATE_NOTE' ||
    value === 'INBOX_TRIAGE'
  ) {
    return { action: value, coercedToTriage: false };
  }
  if (value === 'CREATE_LIBRARY_ITEM') {
    return { action: 'CREATE_NOTE', coercedToTriage: false };
  }
  return { action: 'INBOX_TRIAGE', coercedToTriage: true };
}

function normalizePriority(raw: unknown): 'TOP_3' | 'HIGH' | 'NORMAL' | 'LOW' {
  const value = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (value === 'TOP_3' || value === 'HIGH' || value === 'NORMAL' || value === 'LOW') {
    return value;
  }
  return 'NORMAL';
}

function normalizeRecurrence(raw: unknown): 'DAILY' | 'WEEKLY' | 'MONTHLY' | null {
  const value = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (value === 'DAILY' || value === 'WEEKLY' || value === 'MONTHLY') {
    return value;
  }
  return null;
}

function normalizeTags(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim().replace(/^#+/, '').toLowerCase();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= 5) break;
  }
  return out.length > 0 ? out : undefined;
}

function hasExplicitDomainHashtag(text: string, domainHint: string): boolean {
  const escaped = domainHint.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!escaped) return false;
  const re = new RegExp(`#${escaped}(?![\\w-])`, 'i');
  return re.test(text);
}

function stripMatchedPhraseFromTitle(title: string, matchedText: string): string {
  const escaped = matchedText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return title
    .replace(new RegExp(escaped, 'gi'), '')
    .replace(/\s+/g, ' ')
    .replace(/^(?:para(?:\s+el)?|antes\s+del|dentro\s+de|el|due|by|on)\s+/i, '')
    .replace(/\s+(?:para(?:\s+el)?|antes\s+del|dentro\s+de|el|due|by|on)$/i, '')
    .replace(/^[\s,-]+|[\s,-]+$/g, '')
    .trim();
}

export function normalizeParsedCapture(
  raw: Record<string, unknown>,
  fallbackText: string,
  providerUsed: string,
  context?: ParseContext
): ParsedCapture {
  const refNow = getReferenceDate(context);
  const { action, coercedToTriage } = coerceAction(raw.action);

  const rawTitle = typeof raw.title === 'string' ? raw.title.trim() : '';
  const fallbackTitle = fallbackText.trim().split('\n')[0].slice(0, 120) || 'Captured item';
  let title = rawTitle || fallbackTitle;

  const notes = typeof raw.notes === 'string' && raw.notes.trim() ? raw.notes.trim() : undefined;

  let dueDate: string | undefined;
  const hasExplicitRawDueDate = typeof raw.due_date === 'string' && raw.due_date.trim().length > 0;
  if (hasExplicitRawDueDate) {
    const rawDueStr = (raw.due_date as string).trim();
    const parsedDate = parseFlexibleDate(rawDueStr);
    if (parsedDate) {
      const iso = toISODate(parsedDate);
      if (iso) dueDate = iso;
    } else {
      // Only fall back for non-numeric phrases like "tomorrow" or "15 de enero".
      // Impossible numeric dates such as "2026-02-31" or "31/02/2026" stay rejected.
      const looksLikeFullNumericDate =
        /^\d{4}-\d{1,2}-\d{1,2}$/.test(rawDueStr) ||
        /^\d{1,2}[/.-]\d{1,2}[/.-]\d{4}$/.test(rawDueStr);
      if (!looksLikeFullNumericDate) {
        const extracted = extractRuleBasedDate(rawDueStr, refNow);
        if (extracted.dueDate) dueDate = extracted.dueDate;
      }
    }
  }

  let dueTime = normalizeTimeHHMM(raw.due_time);

  // Rescue fallback: when the LLM returns null/omits due_date or due_time on a task/event,
  // extract any explicit date or relative time expression directly from the original capture text.
  if (action === 'CREATE_TASK' || action === 'CREATE_EVENT') {
    const needsDateRescue = !dueDate && raw.due_date == null;
    const needsTimeRescue = !dueTime && raw.due_time == null;
    if (needsDateRescue || needsTimeRescue) {
      const rescued = extractRuleBasedDateTime(fallbackText, refNow);
      let didRescue = false;

      if (needsDateRescue && rescued.dueDate) {
        dueDate = rescued.dueDate;
        didRescue = true;
      }
      if (needsTimeRescue && rescued.dueTime) {
        dueTime = rescued.dueTime;
        // Relative time offsets (e.g. "dentro de 30 minutos") compute the exact
        // local date including midnight rollover.
        if (rescued.dueDate && (!dueDate || raw.due_date == null || dueDate !== rescued.dueDate)) {
          dueDate = rescued.dueDate;
        }
        didRescue = true;
      }

      if (didRescue && rescued.matchedText && title.toLowerCase().includes(rescued.matchedText.toLowerCase())) {
        const stripped = stripMatchedPhraseFromTitle(title, rescued.matchedText);
        if (stripped) title = stripped;
      }
    }
  }

  const endTime = normalizeTimeHHMM(raw.end_time);
  const location =
    typeof raw.location === 'string' && raw.location.trim() ? raw.location.trim() : undefined;
  const domainHint =
    typeof raw.domain_hint === 'string' && raw.domain_hint.trim()
      ? raw.domain_hint.trim()
      : undefined;

  let domainConfidence = 0;
  if (domainHint) {
    if (typeof raw.domain_confidence === 'number' && !Number.isNaN(raw.domain_confidence)) {
      domainConfidence = Math.min(1, Math.max(0, raw.domain_confidence));
    } else if (hasExplicitDomainHashtag(fallbackText, domainHint)) {
      domainConfidence = 1.0;
    } else {
      // Conservative default when an LLM omits domain_confidence: never auto-file blindly.
      domainConfidence = 0.5;
    }
  }

  const rawConfidence = typeof raw.confidence === 'number' && !Number.isNaN(raw.confidence)
    ? raw.confidence
    : 0.75;
  const confidence = Math.min(1, Math.max(0, rawConfidence));

  const rawTarget = typeof raw.note_target === 'string' ? raw.note_target.trim().toLowerCase() : '';
  const noteTarget: 'daily' | 'inbox' | undefined =
    rawTarget === 'daily' || rawTarget === 'inbox' ? rawTarget : undefined;

  const requiresTriage =
    coercedToTriage ||
    action === 'INBOX_TRIAGE' ||
    Boolean(raw.requires_triage) ||
    confidence < AUTO_FILE_CONFIDENCE_THRESHOLD;

  return {
    action,
    title,
    notes,
    due_date: dueDate,
    due_time: dueTime,
    end_time: endTime,
    location,
    priority: normalizePriority(raw.priority),
    domain_hint: domainHint,
    domain_confidence: domainConfidence,
    tags: normalizeTags(raw.tags),
    note_target: noteTarget,
    recurrence: normalizeRecurrence(raw.recurrence),
    confidence,
    requires_triage: requiresTriage,
    provider_used: providerUsed,
  };
}

// 1. Local Ollama Provider (Open Source)
async function parseWithOllama(text: string, context?: ParseContext): Promise<ParsedCapture | null> {
  const baseUrl = (process.env.OLLAMA_BASE_URL || process.env.OLLAMA_URL || 'http://localhost:11434').replace(/\/+$/, '');
  const model = process.env.OLLAMA_MODEL || 'llama3.2';
  const timeoutMs = Number(process.env.OLLAMA_TIMEOUT_MS) || 15000;
  const systemPrompt = buildSystemPrompt(context);

  try {
    const callOllama = (includeThink: boolean) =>
      fetch(`${baseUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          prompt: `${systemPrompt}\n\nUser Input: "${text}"\n\nJSON output:`,
          stream: false,
          format: 'json',
          ...(includeThink ? { think: false } : {}),
          options: { temperature: 0.1 },
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });

    let res = await callOllama(true);
    if (res.status === 400) {
      // Older / non-thinking Ollama models reject `think: false` with HTTP 400.
      res = await callOllama(false);
    }

    if (!res.ok) {
      console.warn(`[AI] parseWithOllama (${model}) HTTP ${res.status} ${res.statusText}`);
      if (AI_DEBUG) {
        let body = '';
        try { body = await res.text(); } catch {}
        console.error(`[AI] parseWithOllama body: ${body.slice(0, 200)}`);
      }
      return null;
    }
    const data = await res.json();
    const parsed = parseLLMJson(data.response);
    if (!parsed) {
      console.warn(`[AI] parseWithOllama (${model}) returned unparseable JSON`);
      return null;
    }
    return normalizeParsedCapture(parsed, text, `ollama (${model})`, context);
  } catch (error) {
    console.warn(`[AI] parseWithOllama (${model}) failed: ${(error as Error)?.message || error}`);
    if (AI_DEBUG) {
      console.error('[AI] parseWithOllama failed:', error);
    }
    return null;
  }
}

// 2. Google Gemini Provider
async function parseWithGemini(text: string, context?: ParseContext): Promise<ParsedCapture | null> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const systemPrompt = buildSystemPrompt(context);

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            parts: [{ text: `${systemPrompt}\n\nInput: "${text}"` }],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.1,
        },
      }),
      signal: AbortSignal.timeout(12000),
    });

    if (!res.ok) {
      console.warn(`[AI] parseWithGemini (${model}) HTTP ${res.status} ${res.statusText}`);
      if (AI_DEBUG) {
        let body = '';
        try { body = await res.text(); } catch {}
        console.error(`[AI] parseWithGemini body: ${body.slice(0, 200)}`);
      }
      return null;
    }
    const data = await res.json();
    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) return null;
    const parsed = parseLLMJson(rawText);
    if (!parsed) {
      console.warn(`[AI] parseWithGemini (${model}) returned unparseable JSON`);
      return null;
    }
    return normalizeParsedCapture(parsed, text, `gemini (${model})`, context);
  } catch (error) {
    console.warn(`[AI] parseWithGemini (${model}) failed: ${(error as Error)?.message || error}`);
    if (AI_DEBUG) {
      console.error('[AI] parseWithGemini failed:', error);
    }
    return null;
  }
}

// 3. Anthropic Claude Provider
async function parseWithClaude(text: string, context?: ParseContext): Promise<ParsedCapture | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return null;
  const model = process.env.ANTHROPIC_MODEL || 'claude-3-5-haiku-20241022';
  const systemPrompt = buildSystemPrompt(context);

  try {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 1024,
        system: systemPrompt,
        messages: [{ role: 'user', content: text }],
        temperature: 0.1,
      }),
      signal: AbortSignal.timeout(12000),
    });

    if (!res.ok) {
      if (AI_DEBUG) {
        let body = '';
        try { body = await res.text(); } catch {}
        console.error(`[AI] parseWithClaude: HTTP ${res.status} ${res.statusText} ${body.slice(0, 200)}`);
      }
      return null;
    }
    const data = await res.json();
    const content = data.content?.[0]?.text;
    if (!content) return null;

    const parsed = parseLLMJson(content);
    if (!parsed) return null;
    return normalizeParsedCapture(parsed, text, `claude (${model})`, context);
  } catch (error) {
    if (AI_DEBUG) {
      console.error('[AI] parseWithClaude failed:', error);
    }
    return null;
  }
}

// 4. OpenAI Provider
async function parseWithOpenAI(text: string, context?: ParseContext): Promise<ParsedCapture | null> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;
  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const systemPrompt = buildSystemPrompt(context);

  try {
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: text },
        ],
        response_format: { type: 'json_object' },
        temperature: 0.1,
      }),
      signal: AbortSignal.timeout(12000),
    });

    if (!res.ok) {
      if (AI_DEBUG) {
        let body = '';
        try { body = await res.text(); } catch {}
        console.error(`[AI] parseWithOpenAI: HTTP ${res.status} ${res.statusText} ${body.slice(0, 200)}`);
      }
      return null;
    }
    const data = await res.json();
    const content = data.choices?.[0]?.message?.content;
    if (!content) return null;

    const parsed = parseLLMJson(content);
    if (!parsed) return null;
    return normalizeParsedCapture(parsed, text, `openai (${model})`, context);
  } catch (error) {
    if (AI_DEBUG) {
      console.error('[AI] parseWithOpenAI failed:', error);
    }
    return null;
  }
}

const WEEKDAY_MAP: Record<string, number> = {
  sunday: 0, sun: 0, domingo: 0,
  monday: 1, mon: 1, lunes: 1,
  tuesday: 2, tue: 2, martes: 2,
  wednesday: 3, wed: 3, miercoles: 3, 'miércoles': 3,
  thursday: 4, thu: 4, jueves: 4,
  friday: 5, fri: 5, viernes: 5,
  saturday: 6, sat: 6, sabado: 6, 'sábado': 6,
};

const MONTH_MAP: Record<string, number> = {
  enero: 1, ene: 1, january: 1, jan: 1,
  febrero: 2, feb: 2, february: 2,
  marzo: 3, mar: 3, march: 3,
  abril: 4, abr: 4, april: 4, apr: 4,
  mayo: 5, may: 5,
  junio: 6, jun: 6, june: 6,
  julio: 7, jul: 7, july: 7,
  agosto: 8, ago: 8, august: 8, aug: 8,
  septiembre: 9, setiembre: 9, sept: 9, sep: 9, september: 9,
  octubre: 10, oct: 10, october: 10,
  noviembre: 11, nov: 11, november: 11,
  diciembre: 12, dic: 12, december: 12, dec: 12,
};

function addDays(base: Date, days: number): Date {
  const d = new Date(base);
  d.setDate(d.getDate() + days);
  return d;
}

function nextWeekdayDate(now: Date, targetDow: number): Date {
  const current = now.getDay();
  let diff = targetDow - current;
  if (diff <= 0) diff += 7;
  return addDays(now, diff);
}

function localDateStart(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function buildValidYearDate(year: number, month: number, day: number): Date | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const candidate = new Date(year, month - 1, day);
  if (
    candidate.getFullYear() !== year ||
    candidate.getMonth() !== month - 1 ||
    candidate.getDate() !== day
  ) {
    return null;
  }
  return candidate;
}

function resolveFutureMonthDay(now: Date, month: number, day: number, explicitYear?: number): string | undefined {
  const today = localDateStart(now);
  if (explicitYear) {
    const dt = buildValidYearDate(explicitYear, month, day);
    return dt ? toISODate(dt) : undefined;
  }
  const thisYear = buildValidYearDate(today.getFullYear(), month, day);
  if (thisYear && thisYear >= today) {
    return toISODate(thisYear);
  }
  const nextYear = buildValidYearDate(today.getFullYear() + 1, month, day);
  return nextYear ? toISODate(nextYear) : undefined;
}

const COUNT_WORD_MAP: Record<string, number> = {
  un: 1, una: 1, uno: 1, a: 1, an: 1, one: 1,
  dos: 2, two: 2,
  tres: 3, three: 3,
  cuatro: 4, four: 4,
  cinco: 5, five: 5,
  seis: 6, six: 6,
  siete: 7, seven: 7,
  ocho: 8, eight: 8,
  nueve: 9, nine: 9,
  diez: 10, ten: 10,
  doce: 12, twelve: 12,
  quince: 15, fifteen: 15,
  veinte: 20, twenty: 20,
  treinta: 30, thirty: 30,
  'cuarenta y cinco': 45,
  'forty-five': 45,
  'forty five': 45,
};

const COUNT_WORDS_PATTERN =
  '\\d+|cuarenta\\s+y\\s+cinco|forty[\\s-]five|treinta|thirty|veinte|twenty|quince|fifteen|doce|twelve|diez|ten|nueve|nine|ocho|eight|siete|seven|seis|six|cinco|five|cuatro|four|tres|three|dos|two|uno|una|un|one|an|a';

function parseCountToken(raw: string): number {
  const normalized = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (normalized in COUNT_WORD_MAP) return COUNT_WORD_MAP[normalized];
  const n = Number(normalized);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
}

function formatHHMMFromDate(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * Extracts a concrete YYYY-MM-DD due date and optional HH:MM due time from
 * bilingual (Spanish + English) text, supporting relative time offsets like
 * "dentro de 30 minutos", "en media hora", and "in 2 hours" with midnight rollover.
 */
export function extractRuleBasedDateTime(
  text: string,
  now: Date = new Date()
): { dueDate?: string; dueTime?: string; matchedText?: string } {
  const trimmed = text.trim();
  if (!trimmed) return {};
  const today = localDateStart(now);

  // 0. Relative time offsets (checked first so they resolve both date and time)
  const inMinutesRe = new RegExp(
    `\\b(?:para\\s+)?(?:dentro\\s+de|en|in)\\s+(${COUNT_WORDS_PATTERN})\\s+(?:minutos?|mins?|minutes?)\\b`,
    'i'
  );
  const inMinutes = trimmed.match(inMinutesRe);
  if (inMinutes) {
    const target = new Date(now.getTime() + parseCountToken(inMinutes[1]) * 60_000);
    return {
      dueDate: toISODate(target),
      dueTime: formatHHMMFromDate(target),
      matchedText: inMinutes[0],
    };
  }

  const inHalfHour = trimmed.match(
    /\b(?:para\s+)?(?:dentro\s+de|en|in)\s+(?:media\s+hora|half\s+an?\s+hour)\b/i
  );
  if (inHalfHour) {
    const target = new Date(now.getTime() + 30 * 60_000);
    return {
      dueDate: toISODate(target),
      dueTime: formatHHMMFromDate(target),
      matchedText: inHalfHour[0],
    };
  }

  const inHoursRe = new RegExp(
    `\\b(?:para\\s+)?(?:dentro\\s+de|en|in)\\s+(${COUNT_WORDS_PATTERN})\\s+(?:horas?|hrs?|hours?)\\b`,
    'i'
  );
  const inHours = trimmed.match(inHoursRe);
  if (inHours) {
    const target = new Date(now.getTime() + parseCountToken(inHours[1]) * 60 * 60_000);
    return {
      dueDate: toISODate(target),
      dueTime: formatHHMMFromDate(target),
      matchedText: inHours[0],
    };
  }

  // 1. Explicit full numeric dates: DD/MM/YYYY (day-first) and YYYY-MM-DD
  const explicitDayFirst = trimmed.match(
    /\b(?:(?:para\s+el|antes\s+del|para|el|due|by|on)\s+)?(\d{1,2}[/.-]\d{1,2}[/.-]\d{4})\b/i
  );
  if (explicitDayFirst) {
    const parsed = parseFlexibleDate(explicitDayFirst[1]);
    if (parsed) {
      return { dueDate: toISODate(parsed), matchedText: explicitDayFirst[0] };
    }
    return {};
  }

  const explicitIso = trimmed.match(
    /\b(?:(?:para\s+el|antes\s+del|para|el|due|by|on)\s+)?(\d{4}-\d{2}-\d{2})\b/i
  );
  if (explicitIso) {
    const parsed = parseFlexibleDate(explicitIso[1]);
    if (parsed) {
      return { dueDate: toISODate(parsed), matchedText: explicitIso[0] };
    }
    return {};
  }

  // 2. Named months (ES & EN)
  const esMonthMatch = trimmed.match(
    /\b(?:(?:para\s+el|antes\s+del|el)\s+)?(\d{1,2})\s+de\s+(enero|ene|febrero|feb|marzo|mar|abril|abr|mayo|may|junio|jun|julio|jul|agosto|ago|septiembre|setiembre|sept|sep|octubre|oct|noviembre|nov|diciembre|dic)(?:\s+(?:de\s+)?(\d{4}))?\b/i
  );
  if (esMonthMatch) {
    const day = Number(esMonthMatch[1]);
    const month = MONTH_MAP[esMonthMatch[2].toLowerCase()];
    const year = esMonthMatch[3] ? Number(esMonthMatch[3]) : undefined;
    const dueDate = month ? resolveFutureMonthDay(today, month, day, year) : undefined;
    if (dueDate) return { dueDate, matchedText: esMonthMatch[0] };
  }

  const enDmyMatch = trimmed.match(
    /\b(?:(?:by|on|due)\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)(?:,?\s+(\d{4}))?\b/i
  );
  if (enDmyMatch) {
    const day = Number(enDmyMatch[1]);
    const month = MONTH_MAP[enDmyMatch[2].toLowerCase()];
    const year = enDmyMatch[3] ? Number(enDmyMatch[3]) : undefined;
    const dueDate = month ? resolveFutureMonthDay(today, month, day, year) : undefined;
    if (dueDate) return { dueDate, matchedText: enDmyMatch[0] };
  }

  const enMdyMatch = trimmed.match(
    /\b(?:(?:by|on|due)\s+)?(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/i
  );
  if (enMdyMatch) {
    const month = MONTH_MAP[enMdyMatch[1].toLowerCase()];
    const day = Number(enMdyMatch[2]);
    const year = enMdyMatch[3] ? Number(enMdyMatch[3]) : undefined;
    const dueDate = month ? resolveFutureMonthDay(today, month, day, year) : undefined;
    if (dueDate) return { dueDate, matchedText: enMdyMatch[0] };
  }

  // 3. Preposition-qualified DD/MM (day-first; avoids matching ratios like 24/7)
  const shortDayMonth = trimmed.match(
    /\b(?:para\s+el|antes\s+del|para|el|due|by|on)\s+(\d{1,2})[/.-](\d{1,2})\b/i
  );
  if (shortDayMonth) {
    const day = Number(shortDayMonth[1]);
    const month = Number(shortDayMonth[2]);
    const dueDate = resolveFutureMonthDay(today, month, day);
    if (dueDate) return { dueDate, matchedText: shortDayMonth[0] };
  }

  // 4. Relative phrases
  const dayAfter = trimmed.match(
    /\b(?:(?:para|due|by|on)\s+)?(?:pasado\s+ma[nñ]ana|day\s+after\s+tomorrow)\b/i
  );
  if (dayAfter) {
    return { dueDate: toISODate(addDays(today, 2)), matchedText: dayAfter[0] };
  }

  const todayPhrase = trimmed.match(
    /\b(?:(?:para|due|by)\s+)?(?:hoy|today|esta\s+(?:tarde|noche|ma[nñ]ana)|tonight|this\s+(?:evening|afternoon|morning))\b/i
  );
  if (todayPhrase) {
    return { dueDate: toISODate(today), matchedText: todayPhrase[0] };
  }

  const tomorrowPhrase = trimmed.match(
    /\b(?:(?:para|due|by)\s+)?(?:ma[nñ]ana|tomorrow)\b/i
  );
  if (tomorrowPhrase) {
    return { dueDate: toISODate(addDays(today, 1)), matchedText: tomorrowPhrase[0] };
  }

  const inDaysRe = new RegExp(
    `\\b(?:para\\s+)?(?:dentro\\s+de|en|in)\\s+(${COUNT_WORDS_PATTERN})\\s+(?:d[ií]as?|days?)\\b`,
    'i'
  );
  const inDays = trimmed.match(inDaysRe);
  if (inDays) {
    return {
      dueDate: toISODate(addDays(today, parseCountToken(inDays[1]))),
      matchedText: inDays[0],
    };
  }

  const inWeeksRe = new RegExp(
    `\\b(?:para\\s+)?(?:dentro\\s+de|en|in)\\s+(${COUNT_WORDS_PATTERN})\\s+(?:semanas?|weeks?)\\b`,
    'i'
  );
  const inWeeks = trimmed.match(inWeeksRe);
  if (inWeeks) {
    return {
      dueDate: toISODate(addDays(today, 7 * parseCountToken(inWeeks[1]))),
      matchedText: inWeeks[0],
    };
  }

  const inMonthsRe = new RegExp(
    `\\b(?:para\\s+)?(?:dentro\\s+de|en|in)\\s+(${COUNT_WORDS_PATTERN})\\s+(?:mes(?:es)?|months?)\\b`,
    'i'
  );
  const inMonths = trimmed.match(inMonthsRe);
  if (inMonths) {
    return {
      dueDate: toISODate(addMonthsClamped(today, parseCountToken(inMonths[1]))),
      matchedText: inMonths[0],
    };
  }

  const nextWeek = trimmed.match(
    /\b(?:(?:para|by|on)\s+)?(?:la\s+semana\s+que\s+viene|(?:la\s+)?pr[oó]xima\s+semana|next\s+week)\b/i
  );
  if (nextWeek) {
    return { dueDate: toISODate(nextWeekdayDate(today, 1)), matchedText: nextWeek[0] };
  }

  const weekend = trimmed.match(
    /\b(?:(?:para|by|on)\s+)?(?:(?:este|el|this)\s+)?(?:fin\s+de\s+semana|weekend)\b/i
  );
  if (weekend) {
    const diff = (6 - today.getDay() + 7) % 7;
    return { dueDate: toISODate(addDays(today, diff)), matchedText: weekend[0] };
  }

  const endOfMonth = trimmed.match(
    /\b(?:(?:a|para|by|on)\s+)?(?:fin(?:al)?\s+de\s+mes|end\s+of(?:\s+the)?\s+month)\b/i
  );
  if (endOfMonth) {
    const lastDay = new Date(today.getFullYear(), today.getMonth() + 1, 0);
    return { dueDate: toISODate(lastDay), matchedText: endOfMonth[0] };
  }

  const weekdayRegex =
    /\b(?:(?:para\s+el|antes\s+del|el|este|pr[oó]ximo|proximo|next|on|this|by)\s+)?(monday|mon|tuesday|tue|wednesday|wed|thursday|thu|friday|fri|saturday|sat|sunday|sun|lunes|martes|mi[eé]rcoles|miercoles|jueves|viernes|s[aá]bado|sabado|domingo)\b/i;
  const weekdayMatch = trimmed.match(weekdayRegex);
  if (weekdayMatch) {
    const dow = WEEKDAY_MAP[weekdayMatch[1].toLowerCase()];
    if (dow !== undefined) {
      return { dueDate: toISODate(nextWeekdayDate(today, dow)), matchedText: weekdayMatch[0] };
    }
  }

  const dayOfMonth = trimmed.match(
    /\b(?:el\s+d[ií]a|para\s+el|antes\s+del|on\s+the)\s+(\d{1,2})(?:st|nd|rd|th)?\b/i
  );
  if (dayOfMonth) {
    const day = Number(dayOfMonth[1]);
    if (day >= 1 && day <= 31) {
      const thisMonth = buildValidYearDate(today.getFullYear(), today.getMonth() + 1, day);
      if (thisMonth && thisMonth >= today) {
        return { dueDate: toISODate(thisMonth), matchedText: dayOfMonth[0] };
      }
      for (let offset = 1; offset <= 12; offset++) {
        const probe = new Date(today.getFullYear(), today.getMonth() + offset, 1);
        const candidate = buildValidYearDate(probe.getFullYear(), probe.getMonth() + 1, day);
        if (candidate) {
          return { dueDate: toISODate(candidate), matchedText: dayOfMonth[0] };
        }
      }
    }
  }

  return {};
}

/**
 * Extracts a concrete YYYY-MM-DD due date from bilingual (Spanish + English) text.
 * Rejects impossible calendar dates and avoids false positives like "24/7" or "May be".
 */
export function extractRuleBasedDate(
  text: string,
  now: Date = new Date()
): { dueDate?: string; matchedText?: string } {
  const { dueDate, matchedText } = extractRuleBasedDateTime(text, now);
  return dueDate ? { dueDate, matchedText } : {};
}

// 5. Offline Bilingual Rule-Based Engine (ES + EN zero-failure fallback)
export function parseRuleBased(text: string, context?: ParseContext): ParsedCapture {
  const trimmed = text.trim();
  const now = getReferenceDate(context);
  const knownDomains = (context?.domains || []).map((d) => d.trim()).filter(Boolean);

  // Extract hashtags
  const tagMatches = Array.from(trimmed.matchAll(/#([\w-]+)/g)).map((m) => m[1]);
  let domainHint: string | undefined;
  let domainConfidence = 0;
  const extraTags: string[] = [];

  for (const rawTag of tagMatches) {
    const matchedDomain = knownDomains.find(
      (d) => d.toLowerCase() === rawTag.toLowerCase()
    );
    if (!domainHint && matchedDomain) {
      domainHint = matchedDomain;
      domainConfidence = 1.0;
    } else if (!domainHint && knownDomains.length === 0) {
      domainHint = rawTag;
      domainConfidence = 0.9;
    } else {
      extraTags.push(rawTag.toLowerCase());
    }
  }

  // Explicit prefixes
  const notePrefixMatch = trimmed.match(/^(note|nota|idea|obsidian)\s*:\s*([\s\S]+)$/i);
  if (notePrefixMatch) {
    const body = notePrefixMatch[2].replace(/#[\w-]+/g, '').trim() || notePrefixMatch[2].trim();
    const hasUrl = /https?:\/\/\S+/i.test(body);
    const noteTarget: 'daily' | 'inbox' = hasUrl || body.length > 240 ? 'inbox' : 'daily';
    const tags = Array.from(new Set([...(hasUrl ? ['link'] : []), ...extraTags])).slice(0, 5);
    return {
      action: 'CREATE_NOTE',
      title: body.split('\n')[0].slice(0, 80),
      notes: body,
      domain_hint: domainHint,
      domain_confidence: domainConfidence,
      tags: tags.length > 0 ? tags : undefined,
      note_target: noteTarget,
      priority: 'NORMAL',
      confidence: 0.92,
      requires_triage: false,
      provider_used: 'rule-based-offline',
    };
  }

  const eventPrefixMatch = trimmed.match(/^(event|evento)\s*:\s*([\s\S]+)$/i);
  const taskPrefixMatch = trimmed.match(/^(task|tarea)\s*:\s*([\s\S]+)$/i);
  const workingText = eventPrefixMatch
    ? eventPrefixMatch[2].trim()
    : taskPrefixMatch
      ? taskPrefixMatch[2].trim()
      : trimmed;
  const workingLower = workingText.toLowerCase();

  // Bare URL (or title + URL with no explicit task/event prefix and no action verb)
  const urlMatch = workingText.match(/https?:\/\/\S+/i);
  const hasActionVerb =
    /\b(call|email|send|buy|fix|check|pay|review|update|book|schedule|llamar|enviar|comprar|arreglar|revisar|pagar|reservar|pedir)\b/i.test(
      workingLower
    );
  if (urlMatch && !eventPrefixMatch && !taskPrefixMatch && !hasActionVerb) {
    const titleWithoutUrl = workingText.replace(urlMatch[0], '').replace(/#[\w-]+/g, '').trim();
    const tags = Array.from(new Set(['link', ...extraTags])).slice(0, 5);
    return {
      action: 'CREATE_NOTE',
      title: titleWithoutUrl || urlMatch[0],
      notes: workingText,
      domain_hint: domainHint,
      domain_confidence: domainConfidence,
      tags,
      note_target: 'inbox',
      priority: 'NORMAL',
      confidence: 0.85,
      requires_triage: false,
      provider_used: 'rule-based-offline',
    };
  }

  // Long or multi-line unprefixed dumps go safely to Needs Review
  const nonEmptyLines = workingText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (!eventPrefixMatch && !taskPrefixMatch && (nonEmptyLines.length > 2 || workingText.length > 240)) {
    return {
      action: 'INBOX_TRIAGE',
      title: nonEmptyLines[0]?.slice(0, 80) || workingText.slice(0, 80),
      notes: workingText,
      domain_hint: domainHint,
      domain_confidence: domainConfidence,
      tags: extraTags.length > 0 ? extraTags.slice(0, 5) : undefined,
      priority: 'NORMAL',
      confidence: 0.5,
      requires_triage: true,
      provider_used: 'rule-based-offline',
    };
  }

  // Event detection (EN + ES)
  const isEvent =
    Boolean(eventPrefixMatch) ||
    /\b(meeting|reuni[oó]n|cita|dentista|m[eé]dico|dinner|cena|lunch|comida|almuerzo|appointment)\b/i.test(
      workingLower
    ) ||
    /\b(call with|llamada con|coffee with|caf[eé] con)\b/i.test(workingLower);

  // Time extraction (12h or 24h)
  let dueTime: string | undefined;
  const time12Match = workingText.match(/\b(\d{1,2}(?::[0-5]\d)?\s*(?:am|pm))\b/i);
  const time24Match = workingText.match(/(?:(?:a las|at|@)\s*)?\b([01]?\d|2[0-3]):([0-5]\d)\b/i);
  const timeHourOnlyEs = workingText.match(/\ba las\s+([01]?\d|2[0-3])\b/i);

  if (time12Match) {
    dueTime = normalizeTimeHHMM(time12Match[1]);
  } else if (time24Match) {
    dueTime = normalizeTimeHHMM(`${time24Match[1]}:${time24Match[2]}`);
  } else if (timeHourOnlyEs) {
    dueTime = normalizeTimeHHMM(`${timeHourOnlyEs[1]}:00`);
  }

  // Date & relative time extraction relative to `now`
  const extractedDateTime = extractRuleBasedDateTime(workingText, now);
  let dueDate = extractedDateTime.dueDate;
  if (!dueTime && extractedDateTime.dueTime) {
    dueTime = extractedDateTime.dueTime;
  }
  if (!dueDate && dueTime) {
    dueDate = toISODate(now);
  }

  // Priority detection (EN + ES)
  let priority: 'TOP_3' | 'HIGH' | 'NORMAL' | 'LOW' = 'NORMAL';
  if (/\b(top\s*3|urgent|urgente|asap)\b/i.test(workingLower)) {
    priority = 'TOP_3';
  } else if (/\b(priority|prioridad|important|importante)\b/i.test(workingLower)) {
    priority = 'HIGH';
  }

  // Recurrence detection (EN + ES)
  let recurrence: 'DAILY' | 'WEEKLY' | 'MONTHLY' | null = null;
  if (/\b(daily|every day|cada d[ií]a|todos los d[ií]as)\b/i.test(workingLower)) {
    recurrence = 'DAILY';
  } else if (/\b(weekly|every week|cada semana|semanal)\b/i.test(workingLower)) {
    recurrence = 'WEEKLY';
  } else if (/\b(monthly|every month|cada mes|mensual)\b/i.test(workingLower)) {
    recurrence = 'MONTHLY';
  }

  // Clean title (keep event nouns & meaningful context, strip date/time/tag tokens)
  let cleanTitle = workingText.replace(/#[\w-]+/g, '');
  if (extractedDateTime.matchedText) {
    cleanTitle = stripMatchedPhraseFromTitle(cleanTitle, extractedDateTime.matchedText);
  }
  cleanTitle = cleanTitle
    .replace(/\b(?:a las|at|@)\s*\d{1,2}(?::[0-5]\d)?(?:\s*(?:am|pm))?\b/gi, '')
    .replace(/\b\d{1,2}(?::[0-5]\d)?\s*(?:am|pm)\b/gi, '')
    .replace(/\b([01]?\d|2[0-3]):[0-5]\d\b/g, '')
    .replace(/\b(asap|urgent|urgente|top\s*3)\b/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/^(?:para(?:\s+el)?|antes\s+del|dentro\s+de|el|due|by|on)\s+/i, '')
    .replace(/\s+(?:para(?:\s+el)?|antes\s+del|dentro\s+de|el|due|by|on)$/i, '')
    .replace(/^[\s,-]+|[\s,-]+$/g, '')
    .trim();

  if (!cleanTitle) {
    cleanTitle = workingText.replace(/#[\w-]+/g, '').trim() || trimmed;
  }

  return {
    action: isEvent ? 'CREATE_EVENT' : 'CREATE_TASK',
    title: cleanTitle,
    notes: trimmed,
    due_date: dueDate,
    due_time: dueTime,
    priority,
    domain_hint: domainHint,
    domain_confidence: domainConfidence,
    tags: extraTags.length > 0 ? extraTags.slice(0, 5) : undefined,
    recurrence,
    confidence: 0.8,
    requires_triage: false,
    provider_used: 'rule-based-offline',
  };
}

/**
 * Main Hybrid Ingestion Router
 * Evaluates provider preference, tries local Ollama or cloud providers, with seamless fallback.
 */
export async function parseCaptureInput(text: string, context?: ParseContext): Promise<ParsedCapture> {
  const preferred = (process.env.AI_PROVIDER || 'auto').toLowerCase();

  if (preferred === 'ollama') {
    const result = await parseWithOllama(text, context);
    if (result) return result;
  }

  if (preferred === 'gemini') {
    const result = await parseWithGemini(text, context);
    if (result) return result;
  }

  if (preferred === 'claude') {
    const result = await parseWithClaude(text, context);
    if (result) return result;
  }

  if (preferred === 'openai') {
    const result = await parseWithOpenAI(text, context);
    if (result) return result;
  }

  if (preferred === 'auto') {
    if (process.env.OLLAMA_BASE_URL || process.env.OLLAMA_URL) {
      const result = await parseWithOllama(text, context);
      if (result) return result;
    }

    if (process.env.GEMINI_API_KEY) {
      const result = await parseWithGemini(text, context);
      if (result) return result;
    }

    if (process.env.ANTHROPIC_API_KEY) {
      const result = await parseWithClaude(text, context);
      if (result) return result;
    }

    if (process.env.OPENAI_API_KEY) {
      const result = await parseWithOpenAI(text, context);
      if (result) return result;
    }
  }

  return parseRuleBased(text, context);
}
