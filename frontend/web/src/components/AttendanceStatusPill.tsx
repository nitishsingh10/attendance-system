'use client';

import React from 'react';
import { motion } from 'motion/react';
import { Check, X } from 'lucide-react';

interface AttendanceStatusPillProps {
  /** Unique identifier per student/record so spring layoutId animates locally per card */
  pillId: string;
  /** Current status: 'approved' (Present), 'rejected' (Absent), 'flagged'/'pending'/null */
  status: string | null | undefined;
  disabled?: boolean;
  compact?: boolean;
  onChange: (decision: 'approved' | 'rejected') => void;
}

/**
 * ReactBits-inspired spring-animated segmented pill switch for Present / Absent.
 * - Solid emerald pill slides to "Present" when status === 'approved'
 * - Solid crimson pill slides to "Absent" when status === 'rejected'
 * - Unselected neutral track when 'flagged', 'pending', or unmarked
 */
export function AttendanceStatusPill({
  pillId,
  status,
  disabled = false,
  compact = false,
  onChange,
}: AttendanceStatusPillProps) {
  const isPresent = status === 'approved';
  const isAbsent = status === 'rejected';

  const padY = compact ? 'py-1' : 'py-2';
  const textSize = compact ? 'text-[11px]' : 'text-xs';

  return (
    <div
      role="group"
      aria-label="Attendance status toggle"
      className={`relative grid grid-cols-2 rounded-full border border-slate-200 bg-slate-100 p-1 ${
        disabled ? 'opacity-60' : ''
      }`}
    >
      {/* Present Segment */}
      <button
        type="button"
        disabled={disabled}
        onClick={() => onChange('approved')}
        className={`relative z-10 flex items-center justify-center gap-1.5 rounded-full px-3 ${padY} ${textSize} font-semibold transition-colors ${
          isPresent ? 'text-white' : 'text-slate-600 hover:text-slate-900'
        }`}
      >
        {isPresent && (
          <motion.span
            layoutId={`pill-indicator-${pillId}`}
            transition={{ type: 'spring', stiffness: 460, damping: 34 }}
            className="absolute inset-0 rounded-full bg-emerald-600 shadow-xs"
          />
        )}
        <span className="relative z-10 flex items-center gap-1">
          <Check className="h-3.5 w-3.5" />
          Present
        </span>
      </button>

      {/* Absent Segment */}
      <button
        type="button"
        disabled={disabled}
        onClick={() => onChange('rejected')}
        className={`relative z-10 flex items-center justify-center gap-1.5 rounded-full px-3 ${padY} ${textSize} font-semibold transition-colors ${
          isAbsent ? 'text-white' : 'text-slate-600 hover:text-slate-900'
        }`}
      >
        {isAbsent && (
          <motion.span
            layoutId={`pill-indicator-${pillId}`}
            transition={{ type: 'spring', stiffness: 460, damping: 34 }}
            className="absolute inset-0 rounded-full bg-red-600 shadow-xs"
          />
        )}
        <span className="relative z-10 flex items-center gap-1">
          <X className="h-3.5 w-3.5" />
          Absent
        </span>
      </button>
    </div>
  );
}
