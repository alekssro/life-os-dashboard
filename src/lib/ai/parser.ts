import { parseFlexibleDate, toISODate } from '../date';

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
  tags?: string[];
  note_target?: 'daily' | 'inbox';
  recurrence?: 'DAILY' | 'WEEKLY' | 'MONTHLY' | null;
  confidence: number;
  requires_triage: boolean;
  provider_used: string;
}

export const AUTO_FILE_CONFIDENCE_THRESHOLD = 0.72;

const WEEKDAYS_EN = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const WEEKDAYS_ES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

const AI_DEBUG = process.env.AI_DEBUG === 'true';

function formatNowInTz(now: Date, tz: string): { isoDate: string; weekdayEn: string; weekdayEs: string } {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      weekday: 'short',
    }).formatToParts(now);

    const get = (type: string) => parts.find((p) => p.type === type)?.value || '';
    const isoDate = `${get('year')}-${get('month')}-${get('day')}`;
    const localDate = new Date(Number(get('year')), Number(get('month')) - 1, Number(get('day')));
    const idx = localDate.getDay();
    return {
      isoDate,
      weekdayEn: WEEKDAYS_EN[idx],
      weekdayEs: WEEKDAYS_ES[idx],
    };
  } catch {
    const idx = now.getDay();
    return {
      isoDate: toISODate(now),
      weekdayEn: WEEKDAYS_EN[idx],
      weekdayEs: WEEKDAYS_ES[idx],
    };
  }
}

export function buildSystemPrompt(context?: ParseContext): string {
  const now = context?.now ?? new Date();
  const tz = context?.tz || process.env.TZ || 'Europe/Madrid';
  const { isoDate, weekdayEn, weekdayEs } = formatNowInTz(now, tz);
  const domains = (context?.domains || []).map((d) => d.trim()).filter(Boolean);

  const domainsBlock =
    domains.length > 0
      ? `Available Life OS domains (pick exact match when identifiable): ${domains.join(', ')}.`
      : 'Identify a concise domain_hint if clear (e.g. Work, Homelab, Home, Health, Finance).';

  return `You are the bilingual (Spanish + English) smart capture router for a personal Life OS hub.
Current date: ${isoDate} (${weekdayEn} / ${weekdayEs}), timezone: ${tz}.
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
- Input dates written numerically by the user are day-first DD/MM/YYYY (e.g. 05/10/2026 = 5 October 2026), and relative Spanish/English dates ("hoy", "mañana", "el viernes", "tomorrow", "next Monday") must resolve to YYYY-MM-DD.`;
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

export function normalizeParsedCapture(
  raw: Record<string, unknown>,
  fallbackText: string,
  providerUsed: string
): ParsedCapture {
  const { action, coercedToTriage } = coerceAction(raw.action);

  const rawTitle = typeof raw.title === 'string' ? raw.title.trim() : '';
  const fallbackTitle = fallbackText.trim().split('\n')[0].slice(0, 120) || 'Captured item';
  const title = rawTitle || fallbackTitle;

  const notes = typeof raw.notes === 'string' && raw.notes.trim() ? raw.notes.trim() : undefined;

  let dueDate: string | undefined;
  if (typeof raw.due_date === 'string' && raw.due_date.trim()) {
    const parsedDate = parseFlexibleDate(raw.due_date.trim());
    if (parsedDate) {
      const iso = toISODate(parsedDate);
      if (iso) dueDate = iso;
    }
  }

  const dueTime = normalizeTimeHHMM(raw.due_time);
  const endTime = normalizeTimeHHMM(raw.end_time);
  const location =
    typeof raw.location === 'string' && raw.location.trim() ? raw.location.trim() : undefined;
  const domainHint =
    typeof raw.domain_hint === 'string' && raw.domain_hint.trim()
      ? raw.domain_hint.trim()
      : undefined;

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
    const res = await fetch(`${baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        prompt: `${systemPrompt}\n\nUser Input: "${text}"\n\nJSON output:`,
        stream: false,
        format: 'json',
        options: { temperature: 0.1 },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      if (AI_DEBUG) {
        let body = '';
        try { body = await res.text(); } catch {}
        console.error(`[AI] parseWithOllama: HTTP ${res.status} ${res.statusText} ${body.slice(0, 200)}`);
      }
      return null;
    }
    const data = await res.json();
    const parsed = JSON.parse(data.response);
    return normalizeParsedCapture(parsed, text, `ollama (${model})`);
  } catch (error) {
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
  const model = process.env.GEMINI_MODEL || 'gemini-1.5-flash';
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
      if (AI_DEBUG) {
        let body = '';
        try { body = await res.text(); } catch {}
        console.error(`[AI] parseWithGemini: HTTP ${res.status} ${res.statusText} ${body.slice(0, 200)}`);
      }
      return null;
    }
    const data = await res.json();
    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) return null;
    const parsed = JSON.parse(rawText);
    return normalizeParsedCapture(parsed, text, `gemini (${model})`);
  } catch (error) {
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

    const cleaned = content.replace(/^```json\s*/, '').replace(/```$/, '').trim();
    const parsed = JSON.parse(cleaned);
    return normalizeParsedCapture(parsed, text, `claude (${model})`);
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

    const parsed = JSON.parse(content);
    return normalizeParsedCapture(parsed, text, `openai (${model})`);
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

// 5. Offline Bilingual Rule-Based Engine (ES + EN zero-failure fallback)
export function parseRuleBased(text: string, context?: ParseContext): ParsedCapture {
  const trimmed = text.trim();
  const lower = trimmed.toLowerCase();
  const now = context?.now ?? new Date();
  const knownDomains = (context?.domains || []).map((d) => d.trim()).filter(Boolean);

  // Extract hashtags
  const tagMatches = Array.from(trimmed.matchAll(/#([\w-]+)/g)).map((m) => m[1]);
  let domainHint: string | undefined;
  const extraTags: string[] = [];

  for (const rawTag of tagMatches) {
    const matchedDomain = knownDomains.find(
      (d) => d.toLowerCase() === rawTag.toLowerCase()
    );
    if (!domainHint && matchedDomain) {
      domainHint = matchedDomain;
    } else if (!domainHint && knownDomains.length === 0) {
      domainHint = rawTag;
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

  // Date extraction relative to `now`
  let dueDate: string | undefined;
  const explicitDayFirst = workingText.match(/\b(\d{1,2}[/.-]\d{1,2}[/.-]\d{4})\b/);
  const explicitIso = workingText.match(/\b(\d{4}-\d{2}-\d{2})\b/);

  if (explicitDayFirst) {
    const parsed = parseFlexibleDate(explicitDayFirst[1]);
    if (parsed) dueDate = toISODate(parsed);
  } else if (explicitIso) {
    const parsed = parseFlexibleDate(explicitIso[1]);
    if (parsed) dueDate = toISODate(parsed);
  }

  const weekdayRegex =
    /\b(?:(?:el|este|pr[oó]ximo|proximo|next|on|this)\s+)?(monday|mon|tuesday|tue|wednesday|wed|thursday|thu|friday|fri|saturday|sat|sunday|sun|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)\b/i;
  const weekdayMatch = workingLower.match(weekdayRegex);

  if (!dueDate) {
    if (/\bpasado\s+ma[nñ]ana\b/i.test(workingLower)) {
      dueDate = toISODate(addDays(now, 2));
    } else if (/\b(today|hoy)\b/i.test(workingLower)) {
      dueDate = toISODate(now);
    } else if (/\b(tomorrow|ma[nñ]ana)\b/i.test(workingLower)) {
      dueDate = toISODate(addDays(now, 1));
    } else if (weekdayMatch) {
      const dow = WEEKDAY_MAP[weekdayMatch[1].toLowerCase()];
      if (dow !== undefined) {
        dueDate = toISODate(nextWeekdayDate(now, dow));
      }
    }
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
  let cleanTitle = workingText
    .replace(/#[\w-]+/g, '')
    .replace(/\b\d{1,2}[/.-]\d{1,2}[/.-]\d{4}\b/g, '')
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, '')
    .replace(/\b(?:due|para)\s+(?:today|hoy|tomorrow|ma[nñ]ana|pasado\s+ma[nñ]ana)\b/gi, '')
    .replace(/\b(?:pasado\s+ma[nñ]ana|today|hoy|tomorrow|ma[nñ]ana)\b/gi, '')
    .replace(weekdayRegex, '')
    .replace(/\b(?:a las|at|@)\s*\d{1,2}(?::[0-5]\d)?(?:\s*(?:am|pm))?\b/gi, '')
    .replace(/\b\d{1,2}(?::[0-5]\d)?\s*(?:am|pm)\b/gi, '')
    .replace(/\b([01]?\d|2[0-3]):[0-5]\d\b/g, '')
    .replace(/\b(asap|urgent|urgente|top\s*3)\b/gi, '')
    .replace(/\s+/g, ' ')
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
