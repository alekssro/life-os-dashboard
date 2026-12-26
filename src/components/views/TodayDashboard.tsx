'use client';

import {
  Bell,
  Calendar,
  Check,
  CheckSquare,
  FileText,
  Inbox,
  Loader2,
  Pencil,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { NavItem } from '../Sidebar';
import {
  appDayStart,
  formatDateDDMMYYYY,
  formatTimeHHMM,
  formatWeekday,
} from '@/lib/date';
import { TaskHub } from '@/components/TaskHub';
import { CalendarView } from '@/components/CalendarView';
import { HabitTracker } from '@/components/HabitTracker';
import { EditTaskModal } from '@/components/EditTaskModal';
import { TriageDomainModal } from '@/components/TriageDomainModal';
import { useDashboardStore } from '@/store/useDashboardStore';
import { useDeleteTask } from '@/hooks/useDeleteTask';

interface TodayDashboardProps {
  onNavigate?: (view: NavItem) => void;
}

interface InboxMetadata {
  dueDate?: string | null;
  superlistId?: string | null;
  listId?: string | null;
  url?: string | null;
  reminderAt?: string | null;
  kind?: string | null;
  date?: string | null;
  startTime?: string | null;
  notePath?: string | null;
}

function isUuid(value?: string | null): boolean {
  if (!value) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function inboxItemToDraftTask(item: any, domains: Array<{ id: string; name: string }>) {
  const meta = parseInboxMetadata(item.metadata);
  const matchedDomainId =
    item.suggestedDomain && domains.some((d) => d.id === item.suggestedDomain)
      ? item.suggestedDomain
      : '';
  return {
    id: item.id,
    title: item.title,
    notes: item.rawContent || '',
    domainId: matchedDomainId,
    dueDate: meta.dueDate || meta.date || null,
    reminderAt: meta.reminderAt || 'MORNING',
    isTop3: false,
    recurrenceRule: '',
    superlistId: item.superlistId || meta.superlistId || null,
    superlistListId: meta.listId || null,
    superlistUrl: meta.url || '',
    source: item.source,
  };
}

function parseInboxMetadata(raw: any): InboxMetadata {
  if (!raw) return {};
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function sourceBadgeLabel(source?: string | null): string {
  switch (source) {
    case 'SUPERLIST':
      return 'Superlist';
    case 'NOTE_INGEST':
      return 'Note';
    case 'EMAIL_WEBHOOK':
      return 'Email';
    case 'SHARE_TARGET':
      return 'Share';
    case 'REMARKABLE':
      return 'reMarkable';
    case 'HOME_ASSISTANT':
      return 'Voice';
    default:
      return 'Capture';
  }
}

export function TodayDashboard(_props: TodayDashboardProps) {
  const [inboxItems, setInboxItems] = useState<any[]>([]);
  const [showAllInbox, setShowAllInbox] = useState(false);
  const [triageError, setTriageError] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [showAllNotifications, setShowAllNotifications] = useState(false);
  const [isDismissingNotifs, setIsDismissingNotifs] = useState(false);
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [editingInboxItem, setEditingInboxItem] = useState<any | null>(null);
  const [triageItem, setTriageItem] = useState<{
    id: string;
    title: string;
    source?: string | null;
    superlistId?: string | null;
  } | null>(null);

  // Inline Quick Capture bar state
  const [quickText, setQuickText] = useState('');
  const [isQuickSaving, setIsQuickSaving] = useState(false);
  const [quickToast, setQuickToast] = useState<string | null>(null);

  const fetchDashboardData = useDashboardStore((s) => s.fetchDashboardData);
  const { confirmAndDelete } = useDeleteTask();
  const tasks = useDashboardStore((s) => s.tasks);
  const domains = useDashboardStore((s) => s.domains);

  const loadSecondaryData = async () => {
    try {
      const [inboxRes, notificationsRes] = await Promise.all([
        fetch('/api/inbox'),
        fetch('/api/notifications'),
      ]);

      if (inboxRes.ok) setInboxItems(await inboxRes.json());
      if (notificationsRes.ok) setNotifications(await notificationsRes.json());
    } catch (err) {
      console.error('Error loading secondary dashboard data:', err);
    }
  };

  useEffect(() => {
    loadSecondaryData();
  }, []);

  const handleQuickSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickText.trim();
    if (!trimmed || isQuickSaving) return;

    setIsQuickSaving(true);
    setQuickToast(null);
    try {
      const res = await fetch('/api/capture', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: trimmed,
          targetType: 'AUTO',
        }),
      });

      const data = await res.json();
      if (res.ok) {
        setQuickText('');
        setQuickToast(`✓ ${data.summary || 'Captured'}`);
        setTimeout(() => setQuickToast(null), 3500);
        await Promise.all([fetchDashboardData(), loadSecondaryData()]);
      } else {
        setQuickToast(data.error || 'Capture failed');
      }
    } catch {
      setQuickToast('Network error capturing');
    } finally {
      setIsQuickSaving(false);
    }
  };

  // Inbox triage action
  const handleTriageAction = async (itemId: string, action: string) => {
    setTriageError(null);
    const res = await fetch('/api/inbox', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: itemId, action }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setTriageError(data.error || 'Could not triage item');
      return;
    }
    setInboxItems((prev) => prev.filter((item) => item.id !== itemId));
    await Promise.all([loadSecondaryData(), fetchDashboardData()]);
  };

  const openTriage = (item: any) => {
    setTriageError(null);
    setTriageItem({
      id: item.id,
      title: item.title,
      source: item.source,
      superlistId: item.superlistId,
    });
  };

  const handleDeleteTask = async (taskId: string) => {
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return;
    const error = await confirmAndDelete(task);
    setEditingTaskId(null);
    if (error) alert(error);
  };

  const handleTriageAssigned = async (_domainId?: string, warning?: string) => {
    setTriageItem(null);
    if (warning) {
      console.warn('Triage warning:', warning);
    }
    loadSecondaryData();
    fetchDashboardData();
  };

  const saveTask = async (id: string, updates: any) => {
    setEditingTaskId(null);
    const res = await fetch('/api/tasks', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...updates }),
    });
    if (res.ok) fetchDashboardData();
  };

  const handleSaveInboxAsTask = async (inboxItemId: string, updates: any): Promise<string | void> => {
    const res = await fetch('/api/inbox', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: inboxItemId,
        action: 'OWN',
        targetDomainId: updates.domainId || null,
        taskUpdates: updates,
      }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      return data.error || 'Could not save task';
    }
    setInboxItems((prev) => prev.filter((item) => item.id !== inboxItemId));
    await Promise.all([loadSecondaryData(), fetchDashboardData()]);
  };

  const handleDeleteInboxItem = async (inboxItemId: string) => {
    const item = inboxItems.find((i) => i.id === inboxItemId);
    if (!item) return;

    const hasSuperlist = Boolean(
      item.superlistId || parseInboxMetadata(item.metadata).superlistId
    );
    const confirmed = confirm(
      `Delete "${item.title}"?` +
        (hasSuperlist
          ? '\n\nIt will also be deleted in Superlist (moved to the Superlist trash).'
          : '\n\nThis cannot be undone.')
    );
    if (!confirmed) return;

    const res = await fetch(`/api/inbox?id=${encodeURIComponent(inboxItemId)}`, {
      method: 'DELETE',
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      alert(data.error || 'Could not delete the item');
      return;
    }

    setEditingInboxItem(null);
    setInboxItems((prev) => prev.filter((i) => i.id !== inboxItemId));
    await Promise.all([loadSecondaryData(), fetchDashboardData()]);
  };

  const handleToggleAllNotifications = async () => {
    const next = !showAllNotifications;
    setShowAllNotifications(next);
    if (next) {
      try {
        const res = await fetch('/api/notifications?all=true');
        if (res.ok) setNotifications(await res.json());
      } catch (err) {
        console.error('Error loading all notifications:', err);
      }
    }
  };

  const handleDismissNotification = async (id: string) => {
    setNotifications((prev) => prev.filter((n) => n.id !== id));
    try {
      await fetch(`/api/notifications?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch (err) {
      console.error('Error dismissing notification:', err);
    }
  };

  const handleDismissAllNotifications = async () => {
    if (isDismissingNotifs || notifications.length === 0) return;
    setIsDismissingNotifs(true);
    try {
      const res = await fetch('/api/notifications?all=true', { method: 'DELETE' });
      if (res.ok) {
        setNotifications([]);
        setShowAllNotifications(false);
      }
    } catch (err) {
      console.error('Error dismissing all notifications:', err);
    } finally {
      setIsDismissingNotifs(false);
    }
  };

  const todayDate = appDayStart();
  const taskBeingEdited = tasks.find((t) => t.id === editingTaskId);
  const visibleInboxItems = showAllInbox ? inboxItems : inboxItems.slice(0, 5);
  const visibleNotifications = showAllNotifications ? notifications : notifications.slice(0, 3);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-8 py-8 space-y-6">
      {/* Top Banner */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between pb-5 border-b border-[var(--paper-border)] gap-4">
        <div>
          <h1 className="font-serif text-3xl font-bold tracking-tight text-[var(--paper-text)]">
            Today Briefing
          </h1>
          <p
            className="text-xs font-mono text-[var(--paper-muted)] mt-1 uppercase tracking-wider"
            title="The day rolls over at 05:00"
          >
            {formatWeekday(todayDate)}, {formatDateDDMMYYYY(todayDate)}
          </p>
        </div>
      </div>

      {/* Zero-friction Inline Quick Capture Bar */}
      <form
        onSubmit={handleQuickSubmit}
        className="bg-[var(--paper-card)] border border-[var(--paper-border-strong)] rounded-xl p-2.5 shadow-sm flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
      >
        <div className="flex items-center gap-2 flex-1 min-w-0 px-1">
          <Sparkles className="w-4 h-4 text-[var(--paper-accent)] shrink-0" />
          <input
            type="text"
            value={quickText}
            onChange={(e) => setQuickText(e.target.value)}
            placeholder="Capture task, event, or note… (ES / EN)"
            className="w-full bg-transparent text-sm text-[var(--paper-text)] placeholder:text-[var(--paper-muted)] outline-none py-1"
          />
        </div>

        <div className="flex items-center justify-end gap-2">
          {quickToast && (
            <span className="text-[11px] font-mono text-[var(--paper-accent)] px-2 py-0.5 rounded bg-[var(--paper-highlight)] border border-[var(--paper-border)] flex items-center gap-1">
              <Check className="w-3 h-3 shrink-0" />
              <span className="truncate max-w-[220px]">{quickToast.replace(/^✓\s*/, '')}</span>
            </span>
          )}
          <button
            type="submit"
            disabled={!quickText.trim() || isQuickSaving}
            className="flex items-center justify-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[var(--paper-accent)] text-white text-xs font-mono font-medium hover:opacity-90 transition disabled:opacity-40"
          >
            {isQuickSaving ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
            <span>Capture</span>
          </button>
        </div>
      </form>

      {/* Main 2-Column Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* LEFT / CENTER COLUMN (7 cols) */}
        <div className="lg:col-span-7 space-y-6">
          {/* 1. Task Hub */}
          <TaskHub
            title="Task Hub"
            onEditTask={(id) => setEditingTaskId(id)}
            defaultCollapsed
          />

          {/* 2. Habits */}
          <HabitTracker
            title="Habits"
            isTodayOnly={true}
            allowYearlyView={false}
            showControls={false}
          />

          {/* Edit Task Pop-up Modal */}
          <EditTaskModal
            task={taskBeingEdited || null}
            domains={domains}
            isOpen={Boolean(editingTaskId)}
            onClose={() => setEditingTaskId(null)}
            onSave={(id, updates) => saveTask(id, updates)}
            onDelete={handleDeleteTask}
          />
        </div>

        {/* RIGHT RAIL COLUMN (5 cols) */}
        <div className="lg:col-span-5 space-y-6">
          {/* 1. Needs Review — hidden entirely when the inbox is clear */}
          {inboxItems.length > 0 && (
            <div className="bg-[var(--paper-card)] border border-[var(--paper-border-strong)] rounded-xl p-4 shadow-sm space-y-3">
              <div className="flex items-center justify-between border-b border-[var(--paper-border)] pb-2.5">
                <div className="flex items-center gap-2">
                  <Inbox className="w-4 h-4 text-[var(--paper-accent)]" />
                  <h2 className="font-bold text-sm text-[var(--paper-text)]">Needs Review</h2>
                  <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-[var(--paper-card-subtle)] text-[var(--paper-muted)]">
                    {inboxItems.length}
                  </span>
                </div>
                {inboxItems.length > 5 && (
                  <button
                    onClick={() => setShowAllInbox((prev) => !prev)}
                    className="text-[10px] font-mono uppercase text-[var(--paper-accent)] hover:underline"
                  >
                    {showAllInbox ? 'Show less' : `Show all (${inboxItems.length})`}
                  </button>
                )}
              </div>

              {triageError && (
                <div className="p-2 rounded border border-red-500/40 bg-red-500/5 text-[11px] font-mono text-red-600">
                  {triageError}
                </div>
              )}

              <div className="space-y-2">
                {visibleInboxItems.map((item) => {
                  const meta = parseInboxMetadata(item.metadata);
                  const isSuperlist = item.source === 'SUPERLIST' || !!item.superlistId;
                  const isNoteIngest = item.source === 'NOTE_INGEST';
                  const isLikelyEvent =
                    item.suggestedType === 'EVENT' || meta.kind === 'event';
                  const dateLabel = meta.dueDate || meta.date;

                  return (
                    <div
                      key={item.id}
                      className="p-2.5 rounded-lg border border-[var(--paper-border)] bg-[var(--paper-card-subtle)] space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingInboxItem(item)}
                          className="text-left text-xs font-semibold text-[var(--paper-text)] hover:text-[var(--paper-accent)] transition-colors"
                          title="Edit as task"
                        >
                          {item.title}
                        </button>
                        <span className="shrink-0 text-[9px] font-mono uppercase px-1.5 py-0.5 rounded border border-[var(--paper-border-strong)] text-[var(--paper-muted)]">
                          {sourceBadgeLabel(item.source)}
                        </span>
                      </div>

                      {(dateLabel || meta.startTime || meta.notePath || (item.suggestedDomain && !isUuid(item.suggestedDomain))) && (
                        <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono uppercase text-[var(--paper-muted)]">
                          {dateLabel && (
                            <span>
                              {isLikelyEvent ? 'On' : 'Due'} {formatDateDDMMYYYY(dateLabel)}
                              {meta.startTime ? ` · ${meta.startTime}` : ''}
                            </span>
                          )}
                          {!dateLabel && meta.startTime && <span>{meta.startTime}</span>}
                          {item.suggestedDomain && !isUuid(item.suggestedDomain) && (
                            <span className="normal-case opacity-80">
                              Suggested: {item.suggestedDomain}
                            </span>
                          )}
                          {meta.notePath && (
                            <span className="normal-case truncate max-w-[220px]" title={meta.notePath}>
                              {meta.notePath}
                            </span>
                          )}
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          onClick={() => openTriage(item)}
                          className="flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono uppercase rounded border border-[var(--paper-border-strong)] hover:border-[var(--paper-accent)] text-[var(--paper-text)]"
                        >
                          <CheckSquare className="w-3 h-3" />
                          <span>{isSuperlist ? 'Assign domain' : 'Task'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingInboxItem(item)}
                          className="flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono uppercase rounded border border-[var(--paper-border-strong)] hover:border-[var(--paper-accent)] text-[var(--paper-text)]"
                          title="Edit and save as task"
                        >
                          <Pencil className="w-3 h-3" />
                          <span>Edit</span>
                        </button>
                        {!isSuperlist && (
                          <button
                            onClick={() => handleTriageAction(item.id, 'MEETING')}
                            className={`flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono uppercase rounded border transition-colors ${
                              isLikelyEvent
                                ? 'border-[var(--paper-accent)] bg-[var(--paper-accent)]/10 text-[var(--paper-accent)] font-semibold'
                                : 'border-[var(--paper-border-strong)] hover:border-[var(--paper-accent)] text-[var(--paper-text)]'
                            }`}
                          >
                            <Calendar className="w-3 h-3" />
                            <span>Event</span>
                          </button>
                        )}
                        {!isSuperlist && !isNoteIngest && (
                          <button
                            onClick={() => handleTriageAction(item.id, 'NOTE')}
                            className="flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono uppercase rounded border border-[var(--paper-border-strong)] hover:border-[var(--paper-accent)] text-[var(--paper-text)]"
                          >
                            <FileText className="w-3 h-3" />
                            <span>Note</span>
                          </button>
                        )}
                        <button
                          onClick={() => handleTriageAction(item.id, 'CLEAR')}
                          className="px-2 py-0.5 text-[10px] font-mono uppercase rounded border border-[var(--paper-border-strong)] text-[var(--paper-muted)] hover:text-[var(--paper-text)]"
                        >
                          Clear
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 2. Calendar (Google Calendar feeds filtered by active focus mode) */}
          <CalendarView />

          {/* 3. Notifications — hidden entirely when there is nothing new */}
          {notifications.length > 0 && (
            <div className="bg-[var(--paper-card)] border border-[var(--paper-border-strong)] rounded-xl p-4 shadow-sm space-y-3">
              <div className="flex items-center justify-between gap-2 border-b border-[var(--paper-border)] pb-2.5">
                <div className="flex items-center gap-2 min-w-0">
                  <Bell className="w-4 h-4 text-[var(--paper-accent)] shrink-0" />
                  <h2 className="font-bold text-sm text-[var(--paper-text)]">Notifications</h2>
                  <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-[var(--paper-card-subtle)] text-[var(--paper-muted)]">
                    {notifications.length}
                  </span>
                </div>
                <div className="flex items-center gap-2.5 shrink-0">
                  {notifications.length > 3 && (
                    <button
                      type="button"
                      onClick={handleToggleAllNotifications}
                      className="text-[10px] font-mono uppercase text-[var(--paper-accent)] hover:underline"
                    >
                      {showAllNotifications ? 'Show less' : `Show all (${notifications.length})`}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleDismissAllNotifications}
                    disabled={isDismissingNotifs}
                    className="text-[10px] font-mono uppercase text-[var(--paper-muted)] hover:text-[var(--paper-text)] disabled:opacity-50"
                  >
                    Dismiss all
                  </button>
                </div>
              </div>

              <div
                className={`space-y-1.5 ${showAllNotifications ? 'max-h-96 overflow-y-auto pr-1' : ''}`}
              >
                {visibleNotifications.map((notif) => (
                  <div
                    key={notif.id}
                    className="p-2 rounded-lg border border-[var(--paper-border)] bg-[var(--paper-card-subtle)] text-xs flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-[var(--paper-text)] truncate">{notif.title}</p>
                      {notif.message && notif.message !== notif.title && (
                        <p className="text-[11px] text-[var(--paper-muted)] mt-0.5 break-words">
                          {notif.message}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[10px] font-mono text-[var(--paper-muted)]">
                        {formatDateDDMMYYYY(notif.createdAt)} {formatTimeHHMM(notif.createdAt)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleDismissNotification(notif.id)}
                        className="p-0.5 rounded text-[var(--paper-muted)] hover:text-[var(--paper-text)] transition-colors"
                        title="Dismiss notification"
                        aria-label="Dismiss notification"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Triage an Inbox item under a Domain */}
      <TriageDomainModal
        item={triageItem}
        isOpen={!!triageItem}
        onClose={() => setTriageItem(null)}
        onAssigned={handleTriageAssigned}
      />

      {/* Edit a Needs Review item and save it directly as a Task */}
      <EditTaskModal
        key={editingInboxItem?.id || 'inbox-draft'}
        title="Edit Task"
        task={editingInboxItem ? (inboxItemToDraftTask(editingInboxItem, domains) as any) : null}
        domains={domains}
        isOpen={Boolean(editingInboxItem)}
        requireDomain={Boolean(
          editingInboxItem &&
            (editingInboxItem.superlistId || parseInboxMetadata(editingInboxItem.metadata).superlistId)
        )}
        saveLabel="Save Task"
        onClose={() => setEditingInboxItem(null)}
        onSave={handleSaveInboxAsTask}
        onDelete={handleDeleteInboxItem}
      />
    </div>
  );
}
