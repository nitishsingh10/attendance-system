'use client';

import React, { useState } from 'react';
import { Archive, Megaphone, Pin, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { apiFetch } from '@/lib/api';

export interface AdminAnnouncementRow {
  id: string;
  title: string;
  message: string;
  priority: 'normal' | 'important' | 'urgent';
  targetAudience: 'all' | 'students' | 'teachers';
  targetBatchId: string | null;
  targetBatchCode: string | null;
  targetBatchName: string | null;
  isPinned: boolean;
  isActive: boolean;
  expiresAt: string | null;
  createdAt: string;
  createdByName: string | null;
}

interface Props {
  announcements: AdminAnnouncementRow[];
  batches: Array<{ id: string; code: string; name: string }>;
  onReload: () => Promise<void>;
  onFeedback: (err: string | null, notice: string | null) => void;
}

export function AdminAnnouncementsTab({
  announcements,
  batches,
  onReload,
  onFeedback,
}: Props) {
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [priority, setPriority] = useState<'normal' | 'important' | 'urgent'>('normal');
  const [targetAudience, setTargetAudience] = useState<'all' | 'students' | 'teachers'>('all');
  const [targetBatchId, setTargetBatchId] = useState('');
  const [isPinned, setIsPinned] = useState(false);
  const [expiresAt, setExpiresAt] = useState('');
  const [busy, setBusy] = useState(false);

  const publish = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    onFeedback(null, null);
    try {
      await apiFetch('/api/v1/admin/announcements', {
        method: 'POST',
        body: JSON.stringify({
          title: title.trim(),
          message: message.trim(),
          priority,
          targetAudience,
          targetBatchId: targetAudience === 'teachers' ? null : targetBatchId || null,
          isPinned,
          expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
        }),
      });
      setTitle('');
      setMessage('');
      setPriority('normal');
      setTargetAudience('all');
      setTargetBatchId('');
      setIsPinned(false);
      setExpiresAt('');
      onFeedback(null, 'Announcement published immediately to selected portals.');
      await onReload();
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : 'Failed to publish announcement', null);
    } finally {
      setBusy(false);
    }
  };

  const patchAnnouncement = async (
    id: string,
    payload: Record<string, unknown>,
    successMsg: string
  ) => {
    setBusy(true);
    onFeedback(null, null);
    try {
      await apiFetch(`/api/v1/admin/announcements/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      onFeedback(null, successMsg);
      await onReload();
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : 'Update failed', null);
    } finally {
      setBusy(false);
    }
  };

  const removeAnnouncement = async (id: string) => {
    setBusy(true);
    onFeedback(null, null);
    try {
      await apiFetch(`/api/v1/admin/announcements/${id}`, { method: 'DELETE' });
      onFeedback(null, 'Announcement permanently deleted.');
      await onReload();
    } catch (err) {
      onFeedback(err instanceof Error ? err.message : 'Delete failed', null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      {/* Left: Publish Composer */}
      <form
        onSubmit={publish}
        className="lg:col-span-4 rounded-xl border border-slate-200 bg-white p-5 space-y-4 self-start"
      >
        <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
          <Plus className="h-4 w-4 text-blue-700" />
          <h2 className="text-base font-bold text-slate-900">Publish Announcement</h2>
        </div>

        <div>
          <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Headline
          </label>
          <input
            type="text"
            required
            placeholder="e.g., Afternoon Lab Shifted to Room C-4"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Announcement Body
          </label>
          <textarea
            rows={4}
            required
            placeholder="Share clear timing, venue, or academic instructions..."
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <div>
          <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Priority Level
          </label>
          <div className="mt-1.5 grid grid-cols-3 gap-2">
            {(['normal', 'important', 'urgent'] as const).map((p) => {
              const activeColors: Record<string, string> = {
                normal: 'bg-blue-700 text-white border-blue-700',
                important: 'bg-amber-700 text-white border-amber-700',
                urgent: 'bg-red-700 text-white border-red-700',
              };
              return (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPriority(p)}
                  className={`rounded-lg border py-1.5 text-xs font-bold capitalize ${
                    priority === p
                      ? activeColors[p]
                      : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {p}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              Audience
            </label>
            <select
              value={targetAudience}
              onChange={(e) =>
                setTargetAudience(e.target.value as 'all' | 'students' | 'teachers')
              }
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="all">All Campus</option>
              <option value="students">Students Only</option>
              <option value="teachers">Faculty Only</option>
            </select>
          </div>

          {targetAudience !== 'teachers' && (
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Specific Batch
              </label>
              <select
                value={targetBatchId}
                onChange={(e) => setTargetBatchId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">All Batches</option>
                {batches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
          <div>
            <p className="text-xs font-semibold text-slate-900">Pin to top</p>
            <p className="text-[11px] text-slate-500">Keep above regular notices</p>
          </div>
          <button
            type="button"
            onClick={() => setIsPinned((v) => !v)}
            className={`relative h-6 w-11 rounded-full transition-colors ${
              isPinned ? 'bg-slate-900' : 'bg-slate-300'
            }`}
          >
            <span
              className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                isPinned ? 'translate-x-5' : 'translate-x-0.5'
              }`}
            />
          </button>
        </div>

        <div>
          <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Auto-Expire At (Optional)
          </label>
          <input
            type="datetime-local"
            value={expiresAt}
            onChange={(e) => setExpiresAt(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>

        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-lg bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {busy ? 'Publishing...' : 'Publish Announcement'}
        </button>
      </form>

      {/* Right: Announcement Feed */}
      <div className="lg:col-span-8 rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex items-center justify-between border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2">
            <Megaphone className="h-5 w-5 text-slate-700" />
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Campus Broadcasts ({announcements.length})
              </h2>
              <p className="text-xs text-slate-500">
                Active announcements appear live in Teacher &amp; Student web + mobile apps.
              </p>
            </div>
          </div>
        </div>

        {announcements.length === 0 ? (
          <div className="py-12 text-center">
            <Megaphone className="mx-auto h-8 w-8 text-slate-300" />
            <p className="mt-2 text-sm font-semibold text-slate-700">No announcements published</p>
            <p className="mt-1 text-xs text-slate-500">
              Post campus updates, class venue shifts, or holiday notices from the left form.
            </p>
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            {announcements.map((item) => {
              const priorityPill =
                item.priority === 'urgent'
                  ? 'bg-red-700 text-white'
                  : item.priority === 'important'
                    ? 'bg-amber-700 text-white'
                    : 'bg-blue-700 text-white';

              return (
                <div
                  key={item.id}
                  className={`rounded-xl border p-4 ${
                    item.isActive
                      ? 'border-slate-200 bg-white'
                      : 'border-slate-200 bg-slate-50 opacity-70'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${priorityPill}`}
                        >
                          {item.priority}
                        </span>
                        <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-bold uppercase text-slate-700">
                          {item.targetAudience === 'all'
                            ? 'All Campus'
                            : item.targetAudience === 'students'
                              ? 'Students'
                              : 'Faculty'}
                        </span>
                        {item.targetBatchCode && (
                          <span className="rounded bg-slate-900 px-2 py-0.5 text-[10px] font-bold uppercase text-white">
                            {item.targetBatchCode}
                          </span>
                        )}
                        {item.isPinned && (
                          <span className="inline-flex items-center gap-1 rounded bg-emerald-50 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-700">
                            <Pin className="h-2.5 w-2.5" />
                            Pinned
                          </span>
                        )}
                        {!item.isActive && (
                          <span className="rounded bg-slate-200 px-2 py-0.5 text-[10px] font-bold uppercase text-slate-600">
                            Archived
                          </span>
                        )}
                      </div>
                      <h3 className="mt-2 text-sm font-bold text-slate-900">{item.title}</h3>
                      <p className="mt-1 whitespace-pre-line text-xs leading-relaxed text-slate-600">
                        {item.message}
                      </p>
                      <p className="mt-2 text-[11px] text-slate-400">
                        Posted {new Date(item.createdAt).toLocaleString()}
                        {item.expiresAt
                          ? ` • Expires ${new Date(item.expiresAt).toLocaleString()}`
                          : ''}
                      </p>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          patchAnnouncement(
                            item.id,
                            { isPinned: !item.isPinned },
                            item.isPinned ? 'Unpinned announcement.' : 'Pinned to top.'
                          )
                        }
                        className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
                          item.isPinned
                            ? 'border-slate-900 bg-slate-900 text-white'
                            : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <Pin className="h-3.5 w-3.5" />
                        {item.isPinned ? 'Unpin' : 'Pin'}
                      </button>

                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          patchAnnouncement(
                            item.id,
                            { isActive: !item.isActive },
                            item.isActive ? 'Announcement archived.' : 'Announcement re-activated.'
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                      >
                        {item.isActive ? (
                          <>
                            <Archive className="h-3.5 w-3.5" />
                            Archive
                          </>
                        ) : (
                          <>
                            <RotateCcw className="h-3.5 w-3.5" />
                            Restore
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => removeAnnouncement(item.id)}
                        className="rounded-lg border border-red-200 bg-white p-1.5 text-red-600 hover:bg-red-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
