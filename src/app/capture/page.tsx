'use client';

import React, { Suspense, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  ArrowLeft,
  CalendarPlus,
  Check,
  CheckSquare,
  FileText,
  Loader2,
  Send,
  Sparkles,
} from 'lucide-react';
import { CalendarDateInput } from '@/components/CalendarDateInput';
import { formatSharedCaptureText } from '@/lib/notesBridge';

type QuickMode = 'AUTO' | 'TASK' | 'EVENT' | 'NOTE';

interface CaptureResult {
  routedTo: string;
  summary: string;
}

function CapturePageInner() {
  const searchParams = useSearchParams();
  const sharedTitle = searchParams.get('title');
  const sharedText = searchParams.get('text');
  const sharedUrl = searchParams.get('url');
  const requestedType = (searchParams.get('type') || '').toUpperCase();

  const hasShareParams = Boolean(sharedTitle || sharedText || sharedUrl);

  const [mode, setMode] = useState<QuickMode>(
    requestedType === 'TASK' || requestedType === 'EVENT' || requestedType === 'NOTE'
      ? requestedType
      : 'AUTO'
  );
  const [text, setText] = useState('');
  const [domains, setDomains] = useState<Array<{ id: string; name: string }>>([]);
  const [domainId, setDomainId] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [eventDate, setEventDate] = useState('');
  const [eventStart, setEventStart] = useState('');
  const [noteTarget, setNoteTarget] = useState<'daily' | 'inbox'>('daily');
  const [tags, setTags] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<CaptureResult | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const formatted = formatSharedCaptureText({
      title: sharedTitle,
      text: sharedText,
      url: sharedUrl,
    });
    if (formatted.text) {
      setText(formatted.text);
    }
    if (formatted.url && !requestedType) {
      setNoteTarget('inbox');
    }
  }, [sharedTitle, sharedText, sharedUrl, requestedType]);

  useEffect(() => {
    fetch('/api/domains')
      .then((r) => (r.ok ? r.json() : []))
      .then((data) => setDomains(Array.isArray(data) ? data : []))
      .catch(() => {});
    setTimeout(() => textareaRef.current?.focus(), 60);
  }, []);

  const submitCapture = async () => {
    const trimmed = text.trim();
    if (!trimmed || isSubmitting) return;

    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      const res = await fetch('/api/capture', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: trimmed,
          targetType: mode,
          details: {
            source: hasShareParams ? 'SHARE_TARGET' : 'QUICK_CAPTURE',
            url: sharedUrl || null,
            title: sharedTitle || null,
            domainId: domainId || null,
            dueDate: dueDate || null,
            eventDate: eventDate || null,
            startTime: eventStart || null,
            noteTarget,
            tags: tags || null,
          },
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.error || 'Capture failed');
        return;
      }

      setResult({
        routedTo: data.routedTo || data.type || mode,
        summary: data.summary || 'Captured',
      });
    } catch {
      setErrorMsg('Network error while capturing');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitCapture();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void submitCapture();
    }
  };

  const resetForAnother = () => {
    setText('');
    setDueDate('');
    setEventDate('');
    setEventStart('');
    setTags('');
    setErrorMsg(null);
    setResult(null);
    setTimeout(() => textareaRef.current?.focus(), 40);
  };

  const modePills: Array<{ id: QuickMode; label: string; icon: React.ElementType }> = [
    { id: 'AUTO', label: 'Auto', icon: Sparkles },
    { id: 'TASK', label: 'Task', icon: CheckSquare },
    { id: 'EVENT', label: 'Event', icon: CalendarPlus },
    { id: 'NOTE', label: 'Note', icon: FileText },
  ];

  return (
    <div className="min-h-screen bg-[var(--paper-bg)] text-[var(--paper-text)] flex flex-col">
      {/* Compact top bar */}
      <header className="border-b border-[var(--paper-border)] bg-[var(--paper-card)] px-4 py-3 flex items-center justify-between gap-2">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-sm font-serif font-semibold text-[var(--paper-text)] hover:text-[var(--paper-accent)]"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Life OS</span>
        </Link>

        <div className="flex items-center gap-1 overflow-x-auto">
          {modePills.map((pill) => {
            const Icon = pill.icon;
            const active = mode === pill.id;
            return (
              <button
                key={pill.id}
                type="button"
                onClick={() => {
                  setMode(pill.id);
                  setErrorMsg(null);
                }}
                className={`flex items-center gap-1 px-2.5 py-1 rounded text-xs font-mono uppercase whitespace-nowrap transition-colors ${
                  active
                    ? 'bg-[var(--paper-accent)] text-white font-semibold'
                    : 'border border-[var(--paper-border)] text-[var(--paper-muted)] hover:text-[var(--paper-text)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{pill.label}</span>
              </button>
            );
          })}
        </div>
      </header>

      <main className="flex-1 w-full max-w-xl mx-auto p-4 flex flex-col justify-center">
        {result ? (
          <div className="bg-[var(--paper-card)] border border-[var(--paper-border-strong)] rounded-xl p-6 shadow-sm space-y-5 text-center">
            <div className="w-11 h-11 rounded-full bg-[var(--paper-accent)]/15 text-[var(--paper-accent)] flex items-center justify-center mx-auto">
              <Check className="w-6 h-6" />
            </div>
            <div className="space-y-1">
              <div className="text-[11px] font-mono uppercase tracking-wider text-[var(--paper-muted)]">
                Routed to {result.routedTo}
              </div>
              <h1 className="font-serif text-xl font-semibold text-[var(--paper-text)]">
                {result.summary}
              </h1>
            </div>
            <div className="flex flex-col sm:flex-row gap-2 pt-2">
              <button
                type="button"
                onClick={resetForAnother}
                className="flex-1 py-2.5 px-4 rounded-lg bg-[var(--paper-accent)] text-white text-sm font-mono font-medium hover:opacity-90"
              >
                Capture another
              </button>
              <Link
                href="/"
                className="flex-1 py-2.5 px-4 rounded-lg border border-[var(--paper-border-strong)] text-sm font-mono text-[var(--paper-text)] hover:bg-[var(--paper-card-subtle)] text-center"
              >
                Open Today
              </Link>
            </div>
          </div>
        ) : (
          <form
            onSubmit={handleSubmit}
            className="bg-[var(--paper-card)] border border-[var(--paper-border-strong)] rounded-xl p-4 shadow-sm space-y-4"
          >
            {hasShareParams && (
              <div className="text-[11px] font-mono uppercase tracking-wider text-[var(--paper-accent)]">
                Shared to Life OS
              </div>
            )}

            <textarea
              ref={textareaRef}
              rows={5}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                mode === 'AUTO'
                  ? 'Type or paste anything (ES / EN)…\n• Check oil Friday #Home\n• Dentista jueves 17:00\n• nota: idea para el homelab'
                  : mode === 'TASK'
                    ? 'Task title...'
                    : mode === 'EVENT'
                      ? 'Event title...'
                      : 'Markdown note for Obsidian...'
              }
              className="w-full bg-[var(--paper-card-subtle)] text-[var(--paper-text)] placeholder-[var(--paper-muted)] p-3 rounded-lg border border-[var(--paper-border)] text-base focus:outline-none focus:border-[var(--paper-accent)] resize-none"
            />

            {mode === 'TASK' && (
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={domainId}
                  onChange={(e) => setDomainId(e.target.value)}
                  className="bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-2 rounded border border-[var(--paper-border)] text-xs font-mono"
                >
                  <option value="">No Domain</option>
                  {domains.map((d) => (
                    <option key={d.id} value={d.id}>{d.name}</option>
                  ))}
                </select>
                <CalendarDateInput
                  value={dueDate}
                  onChange={setDueDate}
                  className="bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-2 rounded border border-[var(--paper-border)] text-xs font-mono"
                />
              </div>
            )}

            {mode === 'EVENT' && (
              <div className="grid grid-cols-2 gap-2">
                <CalendarDateInput
                  value={eventDate}
                  onChange={setEventDate}
                  className="bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-2 rounded border border-[var(--paper-border)] text-xs font-mono"
                />
                <input
                  type="time"
                  value={eventStart}
                  onChange={(e) => setEventStart(e.target.value)}
                  className="bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-2 rounded border border-[var(--paper-border)] text-xs font-mono"
                />
              </div>
            )}

            {mode === 'NOTE' && (
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={noteTarget}
                  onChange={(e) => setNoteTarget(e.target.value as 'daily' | 'inbox')}
                  className="bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-2 rounded border border-[var(--paper-border)] text-xs font-mono"
                >
                  <option value="daily">Daily Note</option>
                  <option value="inbox">Inbox Note</option>
                </select>
                <input
                  type="text"
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                  placeholder="tags (comma separated)"
                  className="bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-2 rounded border border-[var(--paper-border)] text-xs"
                />
              </div>
            )}

            {errorMsg && (
              <div className="p-2.5 rounded border border-red-500/40 bg-red-500/5 text-xs font-mono text-red-600">
                {errorMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={isSubmitting || !text.trim()}
              className="w-full py-3 px-4 rounded-lg bg-[var(--paper-accent)] text-white font-mono text-sm font-medium flex items-center justify-center gap-2 hover:opacity-90 disabled:opacity-50 transition-opacity"
            >
              {isSubmitting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Send className="w-4 h-4" />
              )}
              <span>{isSubmitting ? 'Saving...' : 'Save'}</span>
            </button>
          </form>
        )}
      </main>
    </div>
  );
}

export default function CapturePage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[var(--paper-bg)] flex items-center justify-center text-xs font-mono text-[var(--paper-muted)]">
          Loading capture…
        </div>
      }
    >
      <CapturePageInner />
    </Suspense>
  );
}
