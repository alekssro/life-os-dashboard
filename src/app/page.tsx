'use client';

import React, { useState, useEffect } from 'react';
import { Sidebar, NavItem } from '@/components/Sidebar';
import { BottomNav } from '@/components/BottomNav';
import { TodayDashboard } from '@/components/views/TodayDashboard';
import { TasksView } from '@/components/views/TasksView';
import { RoutinesView } from '@/components/views/RoutinesView';
import { DomainsView } from '@/components/views/DomainsView';
import { CaptureModal, CaptureType } from '@/components/CaptureModal';
import { SettingsModal } from '@/components/SettingsModal';
import { useSuperlistSync } from '@/hooks/useSuperlistSync';

const VALID_VIEWS: NavItem[] = ['today', 'tasks', 'routines', 'domains'];

export default function HomePage() {
  const [currentView, setCurrentView] = useState<NavItem>('today');
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isCaptureOpen, setIsCaptureOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);

  // Initialize background polling & visibility management
  const { syncNow } = useSuperlistSync();

  // Global keyboard shortcut (⌘J or ⌘K)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 'j' || e.key === 'k')) {
        e.preventDefault();
        setIsCaptureOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Support URL query params (?view=..., ?capture=true, ?superlist=...)
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);

    const viewParam = params.get('view') as NavItem | null;
    if (viewParam && VALID_VIEWS.includes(viewParam)) {
      setCurrentView(viewParam);
    }

    if (params.get('capture') === 'true') {
      setIsCaptureOpen(true);
    }

    if (params.has('superlist') || params.has('gcal')) {
      setIsSettingsOpen(true);
    }
  }, []);

  const handleCaptured = () => {
    syncNow();
  };

  // The capture opens on the object of the current view: creating a task from
  // the Tasks view, a habit from the Habits view, auto everywhere else.
  const captureType: CaptureType =
    currentView === 'tasks'
      ? 'TASK'
      : currentView === 'routines'
      ? 'ROUTINE'
      : 'AUTO';

  return (
    <div className="flex min-h-screen bg-[var(--paper-bg)] text-[var(--paper-text)]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col justify-between border-r border-[var(--paper-border)] bg-[var(--paper-card)] select-none transition-all duration-150 w-56 px-4 py-6 h-screen sticky top-0">
        <Sidebar
          currentView={currentView}
          onSelectView={(v) => setCurrentView(v)}
          onOpenCapture={() => setIsCaptureOpen(true)}
          onOpenSettings={() => setIsSettingsOpen(true)}
          isCollapsed={isSidebarCollapsed}
          onToggleCollapse={() => setIsSidebarCollapsed((prev) => !prev)}
        />
      </aside>

      {/* Main View Area */}
      <div className="flex-1 flex flex-col min-w-0">
        <main className="flex-1 overflow-y-auto lg:pb-0 pb-28">
          {currentView === 'today' && (
            <TodayDashboard onNavigate={(v) => setCurrentView(v)} />
          )}
          {currentView === 'tasks' && <TasksView />}
          {currentView === 'routines' && <RoutinesView />}
          {currentView === 'domains' && <DomainsView />}
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <BottomNav
        currentView={currentView}
        onSelectView={(v) => setCurrentView(v)}
        onOpenCapture={() => setIsCaptureOpen(true)}
        onOpenSettings={() => setIsSettingsOpen(true)}
      />

      {/* Modals */}
      <CaptureModal
        isOpen={isCaptureOpen}
        initialType={captureType}
        onClose={() => setIsCaptureOpen(false)}
        onCaptured={handleCaptured}
      />

      <SettingsModal
        isOpen={isSettingsOpen}
        onClose={() => setIsSettingsOpen(false)}
      />
    </div>
  );
}
