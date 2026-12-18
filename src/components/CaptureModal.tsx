'use client';

import React, { useState, useEffect, useRef } from 'react';
import {
  X,
  Send,
  Sparkles,
  Check,
  Loader2,
  CheckSquare,
  Repeat,
  CalendarPlus,
  FileText,
  Layers,
  Star,
} from 'lucide-react';
import { CalendarDateInput } from '@/components/CalendarDateInput';
import { DAYS_OF_WEEK } from '@/lib/routines';

export type CaptureType = 'AUTO' | 'TASK' | 'EVENT' | 'NOTE' | 'ROUTINE' | 'DOMAIN';

interface CaptureModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCaptured: () => void;
  /** Type the menu opens on — e.g. Task in the Tasks view, Habit in Habits. */
  initialType?: CaptureType;
}

export function CaptureModal({ isOpen, onClose, onCaptured, initialType = 'AUTO' }: CaptureModalProps) {
  const [activeType, setActiveType] = useState<CaptureType>(initialType);
  const [text, setText] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Extra fields for deterministic creation without AI
  const [domains, setDomains] = useState<any[]>([]);
  const [domainId, setDomainId] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [priority, setPriority] = useState('NORMAL');
  const [isTop3, setIsTop3] = useState(false);
  const [timeOfDay, setTimeOfDay] = useState<'MORNING' | 'AFTERNOON' | 'EVENING'>('MORNING');
  const [routineIcon, setRoutineIcon] = useState('✨');
  const [frequency, setFrequency] = useState<'DAILY' | 'WEEKLY' | 'MONTHLY'>('DAILY');
  const [daysOfWeek, setDaysOfWeek] = useState<number[]>([]);
  const [dayOfMonth, setDayOfMonth] = useState('1');
  const [taskNotes, setTaskNotes] = useState('');
  const [eventDate, setEventDate] = useState('');
  const [eventStart, setEventStart] = useState('');
  const [eventEnd, setEventEnd] = useState('');
  const [eventLocation, setEventLocation] = useState('');
  const [itemTitle, setItemTitle] = useState('');
  const [noteTarget, setNoteTarget] = useState<'daily' | 'inbox'>('daily');
  const [tags, setTags] = useState('');
  const [description, setDescription] = useState('');
  const [domainColor, setDomainColor] = useState('#B84A39');

  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);

  // Load domains when opening
  useEffect(() => {
    if (isOpen) {
      fetch('/api/domains')
        .then((res) => (res.ok ? res.json() : []))
        .then((data) => setDomains(data))
        .catch(() => {});
      setTimeout(() => inputRef.current?.focus(), 50);
      setStatusMsg(null);
      setActiveType(initialType);
    }
  }, [isOpen, initialType]);

  // Global keyboard shortcuts (Cmd+J / Cmd+K / Esc)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'j' || e.key === 'k')) {
        e.preventDefault();
        if (isOpen) {
          onClose();
        }
      }
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const resetForm = () => {
    setText('');
    setDomainId('');
    setDueDate('');
    setPriority('NORMAL');
    setIsTop3(false);
    setTimeOfDay('MORNING');
    setRoutineIcon('✨');
    setFrequency('DAILY');
    setDaysOfWeek([]);
    setDayOfMonth('1');
    setTaskNotes('');
    setEventDate('');
    setEventStart('');
    setEventEnd('');
    setEventLocation('');
    setItemTitle('');
    setNoteTarget('daily');
    setTags('');
    setDescription('');
    setDomainColor('#B84A39');
    setStatusMsg(null);
  };

  const submitCapture = async () => {
    if (!text.trim() || isSubmitting) return;

    setIsSubmitting(true);
    setStatusMsg('Routing capture...');

    const payload = {
      text: text.trim(),
      targetType: activeType,
      details: {
        // Task
        domainId: domainId || null,
        dueDate: dueDate || null,
        priority,
        isTop3,
        notes: taskNotes || null,
        // Habit
        timeOfDay,
        icon: routineIcon,
        frequency,
        daysOfWeek: frequency === 'WEEKLY' ? JSON.stringify(daysOfWeek) : null,
        dayOfMonth: frequency === 'MONTHLY' ? dayOfMonth : null,
        // Event
        eventDate: eventDate || null,
        startTime: eventStart || null,
        endTime: eventEnd || null,
        location: eventLocation || null,
        // Note
        title: itemTitle || null,
        noteTarget,
        tags: tags || null,
        // Domain
        color: domainColor,
        description: description || null,
      },
    };

    try {
      const res = await fetch('/api/capture', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = await res.json();
      if (res.ok) {
        const label = data.summary || data.item?.title || data.item?.name || 'Saved';
        setStatusMsg(`✓ ${label}`);
        setTimeout(() => {
          onCaptured();
          onClose();
          resetForm();
        }, 650);
      } else {
        setStatusMsg(data.error || 'Capture failed');
      }
    } catch {
      setStatusMsg('Network error while capturing');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitCapture();
  };

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void submitCapture();
    }
  };

  if (!isOpen) return null;

  const typeTabs: Array<{ id: CaptureType; label: string; icon: any }> = [
    { id: 'AUTO', label: 'Auto (ES/EN)', icon: Sparkles },
    { id: 'TASK', label: 'Task', icon: CheckSquare },
    { id: 'EVENT', label: 'Event', icon: CalendarPlus },
    { id: 'NOTE', label: 'Note', icon: FileText },
    { id: 'ROUTINE', label: 'Habit', icon: Repeat },
    { id: 'DOMAIN', label: 'Domain', icon: Layers },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm">
      <div className="w-full max-w-xl bg-[var(--paper-card)] border border-[var(--paper-border-strong)] rounded-lg p-5 shadow-lg relative max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between pb-3 mb-3 border-b border-[var(--paper-border)]">
          <div className="flex items-center gap-2">
            <h2 className="font-serif text-lg font-medium text-[var(--paper-text)]">
              Quick Capture
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded text-[var(--paper-muted)] hover:text-[var(--paper-text)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Type / Target Selector Tabs */}
        <div className="flex items-center gap-1 overflow-x-auto pb-2 mb-4 border-b border-[var(--paper-border)]">
          {typeTabs.map((t) => {
            const Icon = t.icon;
            const isSelected = activeType === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setActiveType(t.id);
                  setStatusMsg(null);
                }}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-mono uppercase whitespace-nowrap transition-colors ${
                  isSelected
                    ? 'bg-[var(--paper-accent)] text-white font-semibold'
                    : 'border border-[var(--paper-border)] text-[var(--paper-muted)] hover:text-[var(--paper-text)] hover:bg-[var(--paper-card-subtle)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        {/* Dynamic Form based on selected Type */}
        <form onSubmit={handleSubmit} className="space-y-4">
          {activeType === 'AUTO' || activeType === 'NOTE' ? (
            <div>
              <label className="block text-xs font-mono text-[var(--paper-muted)] uppercase mb-1">
                {activeType === 'AUTO'
                  ? 'Task, event, or note (Spanish / English):'
                  : 'Markdown Note Body (Obsidian):'}
              </label>
              <textarea
                ref={inputRef as any}
                rows={4}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onKeyDown={handleTextareaKeyDown}
                placeholder={
                  activeType === 'AUTO'
                    ? 'Examples:\n• Check oil Friday #Home\n• Dentista jueves 17:00\n• nota: idea para el homelab'
                    : 'Write or paste a markdown note for Obsidian...'
                }
                className="w-full bg-[var(--paper-card-subtle)] text-[var(--paper-text)] placeholder-[var(--paper-muted)] p-3 rounded border border-[var(--paper-border)] text-sm focus:outline-none focus:border-[var(--paper-accent)] resize-none"
              />
            </div>
          ) : (
            <div>
              <label className="block text-xs font-mono text-[var(--paper-muted)] uppercase mb-1">
                {activeType === 'DOMAIN'
                  ? 'Domain Name:'
                  : activeType === 'ROUTINE'
                  ? 'Habit Title:'
                  : activeType === 'EVENT'
                  ? 'Event Title:'
                  : 'Task Title:'}
              </label>
              <input
                ref={inputRef as any}
                type="text"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={
                  activeType === 'TASK'
                    ? 'Task title (e.g. Check oil Ford Ranger)'
                    : activeType === 'EVENT'
                    ? 'Event title (e.g. Dentista)'
                    : activeType === 'ROUTINE'
                    ? 'Habit title (e.g. Morning 10-min meditation)'
                    : 'Domain Name (e.g. Homelab)'
                }
                className="w-full bg-[var(--paper-card-subtle)] text-[var(--paper-text)] placeholder-[var(--paper-muted)] px-3 py-2 rounded border border-[var(--paper-border)] text-sm focus:outline-none focus:border-[var(--paper-accent)]"
              />
            </div>
          )}

          {/* Type-Specific Fields */}
          {activeType === 'TASK' && (
            <div className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                <div>
                  <label className="block text-[10px] font-mono text-[var(--paper-muted)] uppercase mb-0.5">
                    Domain
                  </label>
                  <select
                    value={domainId}
                    onChange={(e) => setDomainId(e.target.value)}
                    className="w-full bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-1.5 rounded border border-[var(--paper-border)] text-xs font-mono"
                  >
                    <option value="">No Domain</option>
                    {domains.map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-mono text-[var(--paper-muted)] uppercase mb-0.5">
                    Due Date
                  </label>
                  <CalendarDateInput
                    value={dueDate}
                    onChange={setDueDate}
                    className="w-full bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-1.5 rounded border border-[var(--paper-border)] text-xs font-mono"
                  />
                </div>
                <div className="flex items-end">
                  <button
                    type="button"
                    onClick={() => setIsTop3(!isTop3)}
                    className={`w-full flex items-center justify-center gap-1.5 p-1.5 rounded border text-xs font-mono transition-colors ${
                      isTop3
                        ? 'border-[var(--paper-star)] bg-[var(--paper-card-subtle)] text-[var(--paper-star)] font-bold'
                        : 'border-[var(--paper-border)] text-[var(--paper-muted)] hover:text-[var(--paper-text)]'
                    }`}
                  >
                    <Star className={`w-3.5 h-3.5 ${isTop3 ? 'fill-current' : ''}`} />
                    <span>Top 3</span>
                  </button>
                </div>
                <div>
                  <label className="block text-[10px] font-mono text-[var(--paper-muted)] uppercase mb-0.5">
                    Priority
                  </label>
                  <select
                    value={priority}
                    onChange={(e) => setPriority(e.target.value)}
                    className="w-full bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-1.5 rounded border border-[var(--paper-border)] text-xs font-mono"
                  >
                    <option value="NORMAL">Normal</option>
                    <option value="HIGH">High</option>
                    <option value="LOW">Low</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-[10px] font-mono text-[var(--paper-muted)] uppercase mb-0.5">
                  Notes
                </label>
                <input
                  type="text"
                  value={taskNotes}
                  onChange={(e) => setTaskNotes(e.target.value)}
                  placeholder="Optional detail, link, or context..."
                  className="w-full bg-[var(--paper-card-subtle)] text-[var(--paper-text)] px-2 py-1.5 rounded border border-[var(--paper-border)] text-xs"
                />
              </div>
            </div>
          )}

          {activeType === 'NOTE' && (
            <div className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="sm:col-span-2">
                  <label className="block text-[10px] font-mono text-[var(--paper-muted)] uppercase mb-0.5">
                    Title (optional)
                  </label>
                  <input
                    type="text"
                    value={itemTitle}
                    onChange={(e) => setItemTitle(e.target.value)}
                    placeholder="Defaults to first line"
                    className="w-full bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-1.5 rounded border border-[var(--paper-border)] text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-mono text-[var(--paper-muted)] uppercase mb-0.5">
                    Target
                  </label>
                  <select
                    value={noteTarget}
                    onChange={(e) => setNoteTarget(e.target.value as 'daily' | 'inbox')}
                    className="w-full bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-1.5 rounded border border-[var(--paper-border)] text-xs font-mono"
                  >
                    <option value="daily">Daily Note</option>
                    <option value="inbox">Inbox Note</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-[10px] font-mono text-[var(--paper-muted)] uppercase mb-0.5">
                  Tags
                </label>
                <input
                  type="text"
                  value={tags}
                  onChange={(e) => setTags(e.target.value)}
                  placeholder="e.g. homelab, ideas"
                  className="w-full bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-1.5 rounded border border-[var(--paper-border)] text-xs"
                />
              </div>
            </div>
          )}

          {activeType === 'ROUTINE' && (
            <div className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="block text-[10px] font-mono text-[var(--paper-muted)] uppercase mb-0.5">
                    Time of Day
                  </label>
                  <select
                    value={timeOfDay}
                    onChange={(e) => setTimeOfDay(e.target.value as any)}
                    className="w-full bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-1.5 rounded border border-[var(--paper-border)] text-xs font-mono"
                  >
                    <option value="MORNING">Morning</option>
                    <option value="AFTERNOON">Afternoon</option>
                    <option value="EVENING">Evening</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-mono text-[var(--paper-muted)] uppercase mb-0.5">
                    Frequency
                  </label>
                  <select
                    value={frequency}
                    onChange={(e) => setFrequency(e.target.value as any)}
                    className="w-full bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-1.5 rounded border border-[var(--paper-border)] text-xs font-mono"
                  >
                    <option value="DAILY">Daily</option>
                    <option value="WEEKLY">Weekly</option>
                    <option value="MONTHLY">Monthly</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-mono text-[var(--paper-muted)] uppercase mb-0.5">
                    Emoji Icon
                  </label>
                  <input
                    type="text"
                    value={routineIcon}
                    onChange={(e) => setRoutineIcon(e.target.value)}
                    placeholder="✨"
                    className="w-full bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-1.5 rounded border border-[var(--paper-border)] text-xs"
                  />
                </div>
              </div>

              {frequency === 'WEEKLY' && (
                <div>
                  <label className="block text-[10px] font-mono text-[var(--paper-muted)] uppercase mb-1">
                    On these days
                  </label>
                  <div className="flex flex-wrap gap-1">
                    {DAYS_OF_WEEK.map((d) => (
                      <button
                        key={d.value}
                        type="button"
                        onClick={() =>
                          setDaysOfWeek((prev) =>
                            prev.includes(d.value)
                              ? prev.filter((x) => x !== d.value)
                              : [...prev, d.value].sort()
                          )
                        }
                        className={`px-2 py-0.5 rounded text-[10px] font-mono uppercase border transition-colors ${
                          daysOfWeek.includes(d.value)
                            ? 'bg-[var(--paper-accent)] text-white border-[var(--paper-accent)]'
                            : 'border-[var(--paper-border)] text-[var(--paper-muted)] hover:text-[var(--paper-text)]'
                        }`}
                      >
                        {d.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {frequency === 'MONTHLY' && (
                <div>
                  <label className="block text-[10px] font-mono text-[var(--paper-muted)] uppercase mb-0.5">
                    Day of month
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={31}
                    value={dayOfMonth}
                    onChange={(e) => setDayOfMonth(e.target.value)}
                    className="w-20 bg-[var(--paper-card-subtle)] text-[var(--paper-text)] px-2 py-1.5 rounded border border-[var(--paper-border)] text-xs font-mono"
                  />
                </div>
              )}
            </div>
          )}

          {activeType === 'EVENT' && (
            <div className="space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="block text-[10px] font-mono text-[var(--paper-muted)] uppercase mb-0.5">
                    Date
                  </label>
                  <CalendarDateInput
                    value={eventDate}
                    onChange={setEventDate}
                    className="w-full bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-1.5 rounded border border-[var(--paper-border)] text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-mono text-[var(--paper-muted)] uppercase mb-0.5">
                    Starts
                  </label>
                  <input
                    type="time"
                    value={eventStart}
                    onChange={(e) => setEventStart(e.target.value)}
                    className="w-full bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-1.5 rounded border border-[var(--paper-border)] text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-mono text-[var(--paper-muted)] uppercase mb-0.5">
                    Ends
                  </label>
                  <input
                    type="time"
                    value={eventEnd}
                    onChange={(e) => setEventEnd(e.target.value)}
                    className="w-full bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-1.5 rounded border border-[var(--paper-border)] text-xs font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div>
                  <label className="block text-[10px] font-mono text-[var(--paper-muted)] uppercase mb-0.5">
                    Location
                  </label>
                  <input
                    type="text"
                    value={eventLocation}
                    onChange={(e) => setEventLocation(e.target.value)}
                    placeholder="e.g. Clinic, Calle Mayor 3"
                    className="w-full bg-[var(--paper-card-subtle)] text-[var(--paper-text)] px-2 py-1.5 rounded border border-[var(--paper-border)] text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-mono text-[var(--paper-muted)] uppercase mb-0.5">
                    Domain
                  </label>
                  <select
                    value={domainId}
                    onChange={(e) => setDomainId(e.target.value)}
                    className="w-full bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-1.5 rounded border border-[var(--paper-border)] text-xs font-mono"
                  >
                    <option value="">No Domain</option>
                    {domains.map((d) => (
                      <option key={d.id} value={d.id}>{d.name}</option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          )}

          {activeType === 'DOMAIN' && (
            <div className="space-y-2">
              <div>
                <label className="block text-[10px] font-mono text-[var(--paper-muted)] uppercase mb-0.5">
                  Description
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="What belongs in this domain?"
                  className="w-full bg-[var(--paper-card-subtle)] text-[var(--paper-text)] p-1.5 rounded border border-[var(--paper-border)] text-xs"
                />
              </div>
              <div>
                <label className="block text-[10px] font-mono text-[var(--paper-muted)] uppercase mb-0.5">
                  Color Tag
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={domainColor}
                    onChange={(e) => setDomainColor(e.target.value)}
                    className="w-8 h-8 rounded border border-[var(--paper-border)] cursor-pointer"
                  />
                  <span className="text-xs font-mono text-[var(--paper-muted)]">{domainColor}</span>
                </div>
              </div>
            </div>
          )}

          {/* Status Message */}
          {statusMsg && (
            <div className="flex items-center gap-2 text-xs font-mono text-[var(--paper-accent)] bg-[var(--paper-highlight)] p-2 rounded border border-[var(--paper-border)]">
              {isSubmitting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              <span>{statusMsg}</span>
            </div>
          )}

          {/* Actions */}
          <div className="flex items-center justify-between pt-2 border-t border-[var(--paper-border)]">
            <span className="text-[11px] text-[var(--paper-muted)] font-mono">
              {activeType === 'AUTO' || activeType === 'NOTE'
                ? '⌘/Ctrl + Enter to save · Local Ollama + fallback'
                : 'Direct zero-AI creation'}
            </span>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 text-xs text-[var(--paper-muted)] hover:text-[var(--paper-text)]"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting || !text.trim()}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded text-xs font-medium bg-[var(--paper-accent)] hover:opacity-90 text-white disabled:opacity-50 transition-opacity"
              >
                {isSubmitting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>Save</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
