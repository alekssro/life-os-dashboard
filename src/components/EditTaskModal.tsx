'use client';

import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { EditTaskPanel } from '@/components/EditTaskPanel';
import { Task, Domain } from '@/types';

interface EditTaskModalProps {
  task: Task | null;
  domains: Domain[];
  isOpen: boolean;
  onClose: () => void;
  onSave: (taskId: string, updates: any) => void | Promise<string | void>;
  /** Deletes the task (locally and in Superlist when it came from there). */
  onDelete?: (taskId: string) => void;
  title?: string;
  requireDomain?: boolean;
  saveLabel?: string;
}

export function EditTaskModal({
  task,
  domains,
  isOpen,
  onClose,
  onSave,
  onDelete,
  title,
  requireDomain,
  saveLabel,
}: EditTaskModalProps) {
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    setError(null);
    setIsSaving(false);
  }, [isOpen, task?.id]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen || !task) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs animate-in fade-in duration-150"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-xl max-h-[90vh] overflow-y-auto bg-[var(--paper-card)] border border-[var(--paper-border-strong)] rounded-2xl p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-3 mb-4 border-b border-[var(--paper-border)]">
          <h2 className="text-base font-bold text-[var(--paper-text)]">{title || 'Edit Task'}</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-[var(--paper-muted)] hover:text-[var(--paper-text)] hover:bg-[var(--paper-card-subtle)] transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <EditTaskPanel
          task={task}
          domains={domains}
          requireDomain={requireDomain}
          saveLabel={saveLabel}
          error={error}
          isSaving={isSaving}
          onSave={async (updates) => {
            setIsSaving(true);
            setError(null);
            try {
              const err = await onSave(task.id, updates);
              if (typeof err === 'string' && err) {
                setError(err);
                return;
              }
              onClose();
            } finally {
              setIsSaving(false);
            }
          }}
          onCancel={onClose}
          onDelete={onDelete ? () => onDelete(task.id) : undefined}
        />
      </div>
    </div>
  );
}
