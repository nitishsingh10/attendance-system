'use client';

import React, { useState } from 'react';
import { AlertTriangle, Bell, ChevronDown, ChevronUp, Megaphone, Pin } from 'lucide-react';

export interface CampusAnnouncement {
  id: string;
  title: string;
  message: string;
  priority: 'normal' | 'important' | 'urgent';
  targetAudience: string;
  targetBatchCode?: string | null;
  isPinned: boolean;
  expiresAt?: string | null;
  createdAt: string;
}

export function AnnouncementBanner({
  announcements,
}: {
  announcements: CampusAnnouncement[];
}) {
  const [expanded, setExpanded] = useState(false);

  if (!announcements || announcements.length === 0) return null;

  const visible = expanded ? announcements : announcements.slice(0, 2);

  const styleMap: Record<
    string,
    { container: string; badge: string; badgeText: string; icon: React.ReactNode }
  > = {
    urgent: {
      container: 'border-red-200 bg-red-50 text-red-950',
      badge: 'bg-red-700 text-white',
      badgeText: 'URGENT',
      icon: <AlertTriangle className="h-4 w-4 text-red-700" />,
    },
    important: {
      container: 'border-amber-200 bg-amber-50 text-amber-950',
      badge: 'bg-amber-700 text-white',
      badgeText: 'IMPORTANT',
      icon: <Megaphone className="h-4 w-4 text-amber-700" />,
    },
    normal: {
      container: 'border-slate-200 bg-white text-slate-900',
      badge: 'bg-blue-700 text-white',
      badgeText: 'NOTICE',
      icon: <Bell className="h-4 w-4 text-blue-700" />,
    },
  };

  return (
    <div className="mb-6 space-y-2.5">
      {visible.map((item) => {
        const theme = styleMap[item.priority] || styleMap.normal;
        return (
          <div
            key={item.id}
            className={`rounded-xl border px-4 py-3.5 ${theme.container}`}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                {theme.icon}
                <span
                  className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${theme.badge}`}
                >
                  {theme.badgeText}
                </span>
                {item.isPinned && (
                  <span className="inline-flex items-center gap-1 rounded bg-slate-900/10 px-2 py-0.5 text-[10px] font-semibold uppercase text-slate-700">
                    <Pin className="h-2.5 w-2.5" />
                    Pinned
                  </span>
                )}
                {item.targetBatchCode && (
                  <span className="rounded bg-slate-900/10 px-2 py-0.5 text-[10px] font-semibold uppercase text-slate-700">
                    {item.targetBatchCode}
                  </span>
                )}
                <h3 className="text-sm font-bold">{item.title}</h3>
              </div>
              <span className="text-[11px] font-medium opacity-70">
                {new Date(item.createdAt).toLocaleString([], {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                })}
              </span>
            </div>
            <p className="mt-1.5 whitespace-pre-line text-xs leading-relaxed opacity-90 sm:text-sm">
              {item.message}
            </p>
          </div>
        );
      })}

      {announcements.length > 2 && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-blue-700 hover:text-blue-800"
        >
          {expanded ? (
            <>
              <ChevronUp className="h-3.5 w-3.5" />
              Show fewer announcements
            </>
          ) : (
            <>
              <ChevronDown className="h-3.5 w-3.5" />
              View {announcements.length - 2} more announcement
              {announcements.length - 2 === 1 ? '' : 's'}
            </>
          )}
        </button>
      )}
    </div>
  );
}
