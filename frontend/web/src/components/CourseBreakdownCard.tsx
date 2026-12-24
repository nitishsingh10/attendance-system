'use client';

import React from 'react';
import { AlertCircle, ArrowRight } from 'lucide-react';
import type { CourseBreakdownItem } from '@/lib/api';

/**
 * Course Breakdown Card matching the reference student attendance dashboard:
 * - Solid white card with crisp border
 * - Subject title + alert icon when below threshold
 * - Course code pill + percentage pill
 * - Standing label + attended/total fraction + solid progress bar
 * - Side-by-side Attended (emerald) and Missed (crimson) summary tiles
 * - "Click to view details ->" drill-down trigger
 */
export function CourseBreakdownCard({
  course,
  onViewDetails,
}: {
  course: CourseBreakdownItem;
  onViewDetails: (course: CourseBreakdownItem) => void;
}) {
  const isPoor = course.standing === 'Poor';
  const isWarning = course.standing === 'Warning';
  const isGood = course.standing === 'Good';

  const badgeStyle = isGood
    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
    : isWarning
      ? 'bg-amber-50 text-amber-700 border-amber-200'
      : isPoor
        ? 'bg-red-50 text-red-600 border-red-200'
        : 'bg-slate-100 text-slate-600 border-slate-200';

  const barColor = isGood
    ? 'bg-emerald-600'
    : isWarning
      ? 'bg-amber-500'
      : isPoor
        ? 'bg-red-500'
        : 'bg-slate-300';

  const standingTextColor = isGood
    ? 'text-emerald-700'
    : isWarning
      ? 'text-amber-600'
      : isPoor
        ? 'text-red-600'
        : 'text-slate-500';

  return (
    <div className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-6 shadow-xs transition-colors hover:border-slate-300">
      <div>
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-base font-semibold text-slate-900">{course.subjectName}</h3>
          {(isPoor || isWarning) && (
            <AlertCircle
              className={`h-5 w-5 shrink-0 ${isPoor ? 'text-red-500' : 'text-amber-500'}`}
              aria-label="Below required attendance threshold"
            />
          )}
        </div>

        <div className="mt-2.5 flex items-center gap-2">
          <span className="rounded-md border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700">
            {course.subjectCode}
          </span>
          <span className={`rounded-md border px-2.5 py-0.5 text-xs font-semibold ${badgeStyle}`}>
            {course.percentage.toFixed(1)}%
          </span>
        </div>

        <div className="mt-5 flex items-center justify-between text-xs font-medium">
          <span className={standingTextColor}>{course.standing}</span>
          <span className="tabular-nums text-slate-600">
            {course.attended}/{course.totalSessions}
          </span>
        </div>

        <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-100">
          <div
            className={`h-full rounded-full transition-all duration-300 ${barColor}`}
            style={{ width: `${Math.min(100, Math.max(0, course.percentage))}%` }}
          />
        </div>

        <div className="mt-5 grid grid-cols-2 gap-3">
          <div className="rounded-lg bg-emerald-50 px-4 py-3 text-center">
            <p className="text-xl font-bold tabular-nums text-emerald-700">{course.attended}</p>
            <p className="mt-0.5 text-xs font-medium text-emerald-700">Attended</p>
          </div>
          <div className="rounded-lg bg-red-50 px-4 py-3 text-center">
            <p className="text-xl font-bold tabular-nums text-red-600">{course.missed}</p>
            <p className="mt-0.5 text-xs font-medium text-red-600">Missed</p>
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={() => onViewDetails(course)}
        className="mt-5 flex w-full items-center justify-center gap-1.5 border-t border-slate-100 pt-4 text-xs font-medium text-slate-600 hover:text-slate-900"
      >
        Click to view details
        <ArrowRight className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
