'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import {
  BookOpen,
  Brain,
  Building2,
  CalendarClock,
  ClipboardList,
  GraduationCap,
  LayoutDashboard,
  MapPin,
  Megaphone,
  Plus,
  QrCode,
  RotateCcw,
  Sliders,
  Smartphone,
  Trash2,
  Upload,
  UserPlus,
  Volume2,
} from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { AppShell } from '@/components/AppShell';
import {
  AdminScheduleTab,
  ScheduledClassRow,
} from '@/components/admin/AdminScheduleTab';
import {
  AdminAnnouncementsTab,
  AdminAnnouncementRow,
} from '@/components/admin/AdminAnnouncementsTab';
import {
  AdminStudentsTab,
  AdminStudentRow,
} from '@/components/admin/AdminStudentsTab';

interface TeacherRow {
  id: string;
  email: string;
  fullName: string;
  employeeId: string;
  department: string;
  designation: string | null;
  isActive: boolean;
  calendarConnected: boolean;
}

interface BatchRow {
  id: string;
  code: string;
  name: string;
  program: string;
  academicYear: string;
  semester: number;
  isActive: boolean;
}

interface SubjectRow {
  id: string;
  code: string;
  name: string;
  credits: number;
  minAttendancePercent: number;
}

interface BatchSubjectRow {
  id: string;
  batchId: string;
  batchCode: string;
  subjectId: string;
  subjectCode: string;
  subjectName: string;
  teacherId: string | null;
  teacherName: string | null;
  academicTerm: string | null;
}

interface ClassroomRow {
  id: string;
  code: string;
  name: string;
  building: string | null;
  latitude: number | null;
  longitude: number | null;
  geofenceRadiusMeters: number;
  referencePhotoCount: number;
  mlProfileReady: boolean;
}

interface DeviceRequestRow {
  id: string;
  studentName: string;
  studentEmail: string;
  reason: string;
  status: string;
  createdAt: string;
}

interface AuditLogRow {
  id: string;
  actorEmail: string | null;
  actorRole: string | null;
  action: string;
  entityType: string;
  createdAt: string;
}

interface MlSettings {
  mlVerificationEnabled: boolean;
  mlSelfTrainingEnabled: boolean;
  rotatingQrRequired: boolean;
  geofenceRequired: boolean;
  ultrasonicRequired: boolean;
  campusLatitude: number | null;
  campusLongitude: number | null;
  campusRadiusMeters: number;
  faceStrongThreshold: number;
  faceBorderlineThreshold: number;
  faceHardMismatchThreshold: number;
  envContextThreshold: number;
  livenessPassThreshold: number;
  lastCalibratedAt: string | null;
  updatedAt: string;
}

interface MlFeedbackStats {
  totalEvents: number;
  approvedByFaculty: number;
  rejectedByFaculty: number;
  falseAccepts: number;
  recoveredBorderlines: number;
  templatesAdapted: number;
  classroomRefsAdded: number;
  avgReward: number;
  enrolledTemplates: number;
}

interface MlFeedbackEventRow {
  id: string;
  studentName: string | null;
  studentEmail: string | null;
  initialStatus: string;
  facultyDecision: string;
  reward: number;
  faceConfidence: number | null;
  environmentConfidence: number | null;
  livenessScore: number | null;
  templateUpdated: boolean;
  classroomUpdated: boolean;
  createdAt: string;
}

export default function AdminDashboardPage() {
  const { user, loading } = useAuth();
  const router = useRouter();

  const [tab, setTab] = useState<
    | 'overview'
    | 'schedules'
    | 'announcements'
    | 'students'
    | 'teachers'
    | 'curriculum'
    | 'classrooms'
    | 'ml_training'
    | 'devices'
    | 'audit'
  >('overview');

  const [counts, setCounts] = useState<Record<string, number>>({});
  const [schedules, setSchedules] = useState<ScheduledClassRow[]>([]);
  const [announcements, setAnnouncements] = useState<AdminAnnouncementRow[]>([]);
  const [studentsList, setStudentsList] = useState<AdminStudentRow[]>([]);
  const [teachers, setTeachers] = useState<TeacherRow[]>([]);
  const [batches, setBatches] = useState<BatchRow[]>([]);
  const [subjects, setSubjects] = useState<SubjectRow[]>([]);
  const [batchSubjects, setBatchSubjects] = useState<BatchSubjectRow[]>([]);
  const [classrooms, setClassrooms] = useState<ClassroomRow[]>([]);
  const [deviceRequests, setDeviceRequests] = useState<DeviceRequestRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);
  const [mlSettings, setMlSettings] = useState<MlSettings | null>(null);
  const [mlStats, setMlStats] = useState<MlFeedbackStats | null>(null);
  const [mlEvents, setMlEvents] = useState<MlFeedbackEventRow[]>([]);
  const [mlBusy, setMlBusy] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Forms
  const [tEmail, setTEmail] = useState('');
  const [tName, setTName] = useState('');
  const [tEmpId, setTEmpId] = useState('');
  const [tDept, setTDept] = useState('');
  const [tDesig, setTDesig] = useState('');

  const [bCode, setBCode] = useState('');
  const [bName, setBName] = useState('');
  const [bProgram, setBProgram] = useState('');
  const [bYear, setBYear] = useState('2025-2026');
  const [bSem, setBSem] = useState(1);

  const [sCode, setSCode] = useState('');
  const [sName, setSName] = useState('');
  const [sCredits, setSCredits] = useState(4);
  const [sMinPct, setSMinPct] = useState(75);

  const [mapBatchId, setMapBatchId] = useState('');
  const [mapSubjectId, setMapSubjectId] = useState('');
  const [mapTeacherId, setMapTeacherId] = useState('');

  const [cCode, setCCode] = useState('');
  const [cName, setCName] = useState('');
  const [cBuilding, setCBuilding] = useState('');
  const [cLat, setCLat] = useState('');
  const [cLng, setCLng] = useState('');
  const [cRadius, setCRadius] = useState('150');
  const [refClassroomId, setRefClassroomId] = useState('');
  const [refAngle, setRefAngle] = useState('front-center');
  const [refLighting, setRefLighting] = useState('daylight');

  const [campusLatInput, setCampusLatInput] = useState('');
  const [campusLngInput, setCampusLngInput] = useState('');
  const [campusRadiusInput, setCampusRadiusInput] = useState('500');
  const [locationQuery, setLocationQuery] = useState('');
  const [locationResults, setLocationResults] = useState<
    Array<{ label: string; latitude: number; longitude: number }>
  >([]);
  const [searchingLocation, setSearchingLocation] = useState(false);
  const [roomLocationQuery, setRoomLocationQuery] = useState('');

  const loadData = useCallback(async () => {
    try {
      const [ov, schedRes, annRes, stuRes, tRes, bRes, sRes, bsRes, cRes, dRes, aRes, mlRes] =
        await Promise.all([
          apiFetch<{ counts: Record<string, number> }>('/api/v1/admin/overview'),
          apiFetch<{ schedules: ScheduledClassRow[] }>('/api/v1/admin/schedules'),
          apiFetch<{ announcements: AdminAnnouncementRow[] }>('/api/v1/admin/announcements'),
          apiFetch<{ students: AdminStudentRow[] }>('/api/v1/admin/students'),
          apiFetch<{ teachers: TeacherRow[] }>('/api/v1/admin/teachers'),
          apiFetch<{ batches: BatchRow[] }>('/api/v1/admin/batches'),
          apiFetch<{ subjects: SubjectRow[] }>('/api/v1/admin/subjects'),
          apiFetch<{ batchSubjects: BatchSubjectRow[] }>('/api/v1/admin/batch-subjects'),
          apiFetch<{ classrooms: ClassroomRow[] }>('/api/v1/admin/classrooms'),
          apiFetch<{ requests: DeviceRequestRow[] }>('/api/v1/admin/device-requests'),
          apiFetch<{ logs: AuditLogRow[] }>('/api/v1/admin/audit-logs?limit=50'),
          apiFetch<{
            settings: MlSettings;
            stats: MlFeedbackStats;
            recentEvents: MlFeedbackEventRow[];
          }>('/api/v1/admin/ml-settings'),
        ]);
      setCounts(ov.counts);
      setSchedules(schedRes.schedules || []);
      setAnnouncements(annRes.announcements || []);
      setStudentsList(stuRes.students || []);
      setTeachers(tRes.teachers);
      setBatches(bRes.batches);
      setSubjects(sRes.subjects);
      setBatchSubjects(bsRes.batchSubjects);
      setClassrooms(cRes.classrooms);
      setDeviceRequests(dRes.requests);
      setAuditLogs(aRes.logs);
      setMlSettings(mlRes.settings);
      setMlStats(mlRes.stats);
      setMlEvents(mlRes.recentEvents);
      if (mlRes.settings.campusLatitude !== null) {
        setCampusLatInput(String(mlRes.settings.campusLatitude));
      }
      if (mlRes.settings.campusLongitude !== null) {
        setCampusLngInput(String(mlRes.settings.campusLongitude));
      }
      setCampusRadiusInput(String(mlRes.settings.campusRadiusMeters ?? 500));

      if (bRes.batches[0] && !mapBatchId) setMapBatchId(bRes.batches[0].id);
      if (sRes.subjects[0] && !mapSubjectId) setMapSubjectId(sRes.subjects[0].id);
      if (tRes.teachers[0] && !mapTeacherId) setMapTeacherId(tRes.teachers[0].id);
      if (cRes.classrooms[0] && !refClassroomId) setRefClassroomId(cRes.classrooms[0].id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load admin console');
    }
  }, [mapBatchId, mapSubjectId, mapTeacherId, refClassroomId]);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      router.replace('/');
      return;
    }
    if (user.role !== 'admin') {
      router.replace(user.role === 'teacher' ? '/teacher' : '/student');
      return;
    }
    loadData();
  }, [user, loading, router, loadData]);

  const addTeacher = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/v1/admin/teachers', {
        method: 'POST',
        body: JSON.stringify({
          email: tEmail,
          fullName: tName,
          employeeId: tEmpId,
          department: tDept,
          designation: tDesig || null,
        }),
      });
      setTEmail('');
      setTName('');
      setTEmpId('');
      setTDept('');
      setTDesig('');
      setNotice('Teacher added to @pw.live allowlist.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add teacher');
    }
  };

  const toggleTeacherActive = async (teacher: TeacherRow) => {
    try {
      await apiFetch(`/api/v1/admin/teachers/${teacher.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !teacher.isActive }),
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Update failed');
    }
  };

  const addBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/v1/admin/batches', {
        method: 'POST',
        body: JSON.stringify({
          code: bCode,
          name: bName,
          program: bProgram,
          academicYear: bYear,
          semester: bSem,
        }),
      });
      setBCode('');
      setBName('');
      setBProgram('');
      setNotice('Batch created.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create batch');
    }
  };

  const addSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/v1/admin/subjects', {
        method: 'POST',
        body: JSON.stringify({
          code: sCode,
          name: sName,
          credits: sCredits,
          minAttendancePercent: sMinPct,
        }),
      });
      setSCode('');
      setSName('');
      setNotice('Subject created.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create subject');
    }
  };

  const assignSubjectToBatch = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/v1/admin/batch-subjects', {
        method: 'POST',
        body: JSON.stringify({
          batchId: mapBatchId,
          subjectId: mapSubjectId,
          teacherId: mapTeacherId || null,
        }),
      });
      setNotice('Subject assigned to batch.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to assign subject');
    }
  };

  const updateBatchSubjectTeacher = async (id: string, teacherId: string | null) => {
    try {
      await apiFetch(`/api/v1/admin/batch-subjects/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ teacherId }),
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update assignment');
    }
  };

  const removeBatchSubject = async (id: string) => {
    try {
      await apiFetch(`/api/v1/admin/batch-subjects/${id}`, { method: 'DELETE' });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove subject from batch');
    }
  };

  const addClassroom = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiFetch('/api/v1/admin/classrooms', {
        method: 'POST',
        body: JSON.stringify({
          code: cCode,
          name: cName,
          building: cBuilding || null,
          latitude: cLat.trim() ? Number(cLat) : null,
          longitude: cLng.trim() ? Number(cLng) : null,
          geofenceRadiusMeters: cRadius.trim() ? Number(cRadius) : 150,
        }),
      });
      setCCode('');
      setCName('');
      setCBuilding('');
      setCLat('');
      setCLng('');
      setCRadius('150');
      setNotice('Classroom created.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add classroom');
    }
  };

  const handleUploadClassroomPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !refClassroomId) return;
    setError(null);
    setNotice(null);

    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const imageBase64 = String(reader.result || '');
        const res = await apiFetch<{ totalReferences: number }>(
          `/api/v1/admin/classrooms/${refClassroomId}/references`,
          {
            method: 'POST',
            body: JSON.stringify({
              imageBase64,
              angleLabel: refAngle,
              lightingCondition: refLighting,
            }),
          }
        );
        setNotice(`Uploaded classroom reference. Total references: ${res.totalReferences}`);
        await loadData();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Upload failed');
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const reviewDeviceRequest = async (id: string, decision: 'approved' | 'rejected') => {
    try {
      await apiFetch(`/api/v1/admin/device-requests/${id}/review`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to review device request');
    }
  };

  const toggleMlSetting = async (
    key:
      | 'mlVerificationEnabled'
      | 'mlSelfTrainingEnabled'
      | 'rotatingQrRequired'
      | 'geofenceRequired'
      | 'ultrasonicRequired'
  ) => {
    if (!mlSettings) return;
    setError(null);
    setNotice(null);
    setMlBusy(true);
    try {
      const nextVal = !mlSettings[key];
      const res = await apiFetch<{ settings: MlSettings }>('/api/v1/admin/ml-settings', {
        method: 'PATCH',
        body: JSON.stringify({ [key]: nextVal }),
      });
      setMlSettings(res.settings);
      if (key === 'mlVerificationEnabled') {
        setNotice(
          res.settings.mlVerificationEnabled
            ? 'Live ML Verification enabled. Students now require facial biometric verification.'
            : 'ML Verification disabled. Running in Manual Photo Gallery review mode.'
        );
      } else if (key === 'mlSelfTrainingEnabled') {
        setNotice(
          res.settings.mlSelfTrainingEnabled
            ? 'RL Self-Training enabled. Faculty review decisions will adapt templates & thresholds.'
            : 'RL Self-Training paused. Faculty decisions will not modify ML models.'
        );
      } else if (key === 'rotatingQrRequired') {
        setNotice(
          res.settings.rotatingQrRequired
            ? 'Strict Rotating QR Security (1s rotation, 1.8s TTL) enabled.'
            : 'Rotating QR disabled. Projector will display a static session QR.'
        );
      } else if (key === 'geofenceRequired') {
        setNotice(
          res.settings.geofenceRequired
            ? 'Campus GPS Geofence enforcement enabled.'
            : 'Campus GPS Geofence check relaxed (mocked GPS locations remain blocked).'
        );
      } else {
        setNotice(
          res.settings.ultrasonicRequired
            ? 'Near-Ultrasonic 18.2–19.6 kHz Acoustic Challenge enabled.'
            : 'Near-Ultrasonic Acoustic Challenge paused.'
        );
      }
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update settings');
    } finally {
      setMlBusy(false);
    }
  };

  const parseCoordsFromText = (raw: string): { latitude: number; longitude: number } | null => {
    const m =
      raw.match(/@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/) ||
      raw.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/) ||
      raw.match(/[?&](?:q|ll|center)=(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/) ||
      raw.match(/^\s*(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)\s*$/);
    if (!m) return null;
    const latitude = Number(m[1]);
    const longitude = Number(m[2]);
    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < -90 ||
      latitude > 90 ||
      longitude < -180 ||
      longitude > 180
    ) {
      return null;
    }
    return { latitude, longitude };
  };

  const searchLocation = async (queryText: string, target: 'campus' | 'classroom') => {
    const q = queryText.trim();
    if (!q) return;
    setError(null);
    setNotice(null);

    // Fast path: instant extraction for Google Maps URLs or "lat, lng"
    const direct = parseCoordsFromText(q);
    if (direct) {
      if (target === 'campus') {
        setCampusLatInput(direct.latitude.toFixed(6));
        setCampusLngInput(direct.longitude.toFixed(6));
        setLocationResults([]);
        setNotice('Coordinates extracted from link. Choose approximate zone radius and click Add / Save Zone.');
      } else {
        setCLat(direct.latitude.toFixed(6));
        setCLng(direct.longitude.toFixed(6));
        setNotice('Room coordinates extracted from link.');
      }
      return;
    }

    setSearchingLocation(true);
    try {
      const res = await apiFetch<{
        results: Array<{ label: string; latitude: number; longitude: number }>;
      }>(`/api/v1/admin/geocode?q=${encodeURIComponent(q)}`);
      if (res.results.length === 0) {
        setError('No matching place found. Try a broader area name or paste a Google Maps URL.');
      } else if (target === 'classroom') {
        setCLat(res.results[0].latitude.toFixed(6));
        setCLng(res.results[0].longitude.toFixed(6));
        setNotice(`Selected room location: ${res.results[0].label}`);
      } else {
        setLocationResults(res.results);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Location lookup failed');
    } finally {
      setSearchingLocation(false);
    }
  };

  const saveCampusGeofence = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setMlBusy(true);
    try {
      const lat = Number(campusLatInput);
      const lng = Number(campusLngInput);
      const radius = Number(campusRadiusInput);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        throw new Error('Enter valid numeric latitude and longitude coordinates.');
      }
      const res = await apiFetch<{ settings: MlSettings }>('/api/v1/admin/ml-settings', {
        method: 'PATCH',
        body: JSON.stringify({
          campusLatitude: lat,
          campusLongitude: lng,
          campusRadiusMeters: Number.isFinite(radius) ? Math.round(radius) : 400,
        }),
      });
      setMlSettings(res.settings);
      setNotice(`Campus GPS geofence saved (${lat.toFixed(5)}, ${lng.toFixed(5)}, ${res.settings.campusRadiusMeters}m radius).`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save campus geofence');
    } finally {
      setMlBusy(false);
    }
  };

  const runCalibrationNow = async () => {
    setError(null);
    setNotice(null);
    setMlBusy(true);
    try {
      const res = await apiFetch<{
        calibrated: boolean;
        reason?: string;
        eventsProcessed?: number;
      }>('/api/v1/admin/ml-settings/calibrate', { method: 'POST' });
      setNotice(
        res.calibrated
          ? `Calibrated ML thresholds from ${res.eventsProcessed || 0} faculty RL feedback events.`
          : 'No faculty RL feedback events available yet for calibration.'
      );
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Calibration failed');
    } finally {
      setMlBusy(false);
    }
  };

  const resetMlThresholds = async () => {
    setError(null);
    setNotice(null);
    setMlBusy(true);
    try {
      await apiFetch('/api/v1/admin/ml-settings/reset-thresholds', { method: 'POST' });
      setNotice('ML policy thresholds restored to baseline defaults.');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to reset thresholds');
    } finally {
      setMlBusy(false);
    }
  };

  const handleFeedback = useCallback((err: string | null, msg: string | null) => {
    setError(err);
    setNotice(msg);
  }, []);

  type AdminTab =
    | 'overview'
    | 'schedules'
    | 'announcements'
    | 'students'
    | 'teachers'
    | 'curriculum'
    | 'classrooms'
    | 'ml_training'
    | 'devices'
    | 'audit';

  interface NavItem {
    id: AdminTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badge: number | null;
  }

  const navGroups: Array<{ heading: string; items: NavItem[] }> = [
    {
      heading: 'Operations',
      items: [
        { id: 'overview', label: 'Overview', icon: LayoutDashboard, badge: null },
        {
          id: 'schedules',
          label: 'Class Schedule',
          icon: CalendarClock,
          badge: counts.scheduledClasses ? counts.scheduledClasses : null,
        },
        {
          id: 'announcements',
          label: 'Announcements',
          icon: Megaphone,
          badge: counts.activeAnnouncements ? counts.activeAnnouncements : null,
        },
      ],
    },
    {
      heading: 'Directory & Academics',
      items: [
        { id: 'students', label: 'Students', icon: GraduationCap, badge: null },
        { id: 'teachers', label: 'Teachers (@pw.live)', icon: UserPlus, badge: null },
        { id: 'curriculum', label: 'Batches & Subjects', icon: BookOpen, badge: null },
        { id: 'classrooms', label: 'Classrooms & ML Refs', icon: Building2, badge: null },
      ],
    },
    {
      heading: 'Security & AI',
      items: [
        { id: 'ml_training', label: 'ML & Anti-Proxy', icon: Brain, badge: null },
        {
          id: 'devices',
          label: 'Device Resets',
          icon: Smartphone,
          badge: counts.pendingDeviceResets ? counts.pendingDeviceResets : null,
        },
        { id: 'audit', label: 'Audit Logs', icon: ClipboardList, badge: null },
      ],
    },
  ];

  const flatNavItems: NavItem[] = navGroups.flatMap((g) => g.items);

  return (
    <AppShell
      title="Administrator Control Plane"
      subtitle="Authorized exclusively for connect@nitishsingh.in"
    >
      {/* Mobile Compact Horizontal Nav */}
      <div className="mb-5 flex gap-2 overflow-x-auto pb-2 lg:hidden">
        {flatNavItems.map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold ${
                tab === item.id
                  ? 'bg-slate-900 text-white'
                  : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {item.label}
              {item.badge !== null && (
                <span
                  className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                    tab === item.id ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="grid gap-6 lg:grid-cols-[240px_1fr]">
        {/* Desktop Grouped Sidebar */}
        <aside className="hidden lg:block">
          <nav className="sticky top-24 rounded-xl border border-slate-200 bg-white p-3 space-y-5">
            {navGroups.map((group) => (
              <div key={group.heading}>
                <p className="px-2.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  {group.heading}
                </p>
                <div className="mt-1.5 space-y-1">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const active = tab === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => setTab(item.id)}
                        className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-semibold transition-colors ${
                          active
                            ? 'bg-slate-900 text-white'
                            : 'text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        <span className="flex items-center gap-2.5 truncate">
                          <Icon className="h-4 w-4 shrink-0" />
                          <span className="truncate">{item.label}</span>
                        </span>
                        {item.badge !== null && (
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                              active
                                ? 'bg-white/20 text-white'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {item.badge}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>
        </aside>

        {/* Main Workspace */}
        <div className="min-w-0">
          {error && (
            <div className="mb-5 rounded-xl border border-red-200 bg-red-50 p-3.5 text-sm font-medium text-red-700">
              {error}
            </div>
          )}
          {notice && (
            <div className="mb-5 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm font-medium text-emerald-700">
              {notice}
            </div>
          )}

          {/* TAB 1: Overview */}
          {tab === 'overview' && (
            <div className="space-y-6">
              {/* Quick Actions Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
                <div>
                  <h2 className="text-sm font-bold text-slate-900">Quick Administration</h2>
                  <p className="text-xs text-slate-500">
                    Schedule classes, change timings, or broadcast campus notices immediately.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setTab('schedules')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Schedule Class
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('announcements')}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800"
                  >
                    <Megaphone className="h-3.5 w-3.5" />
                    Post Announcement
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('teachers')}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    Add Faculty
                  </button>
                  {(counts.pendingDeviceResets ?? 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => setTab('devices')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-800 hover:bg-amber-100"
                    >
                      <Smartphone className="h-3.5 w-3.5" />
                      {counts.pendingDeviceResets} Device Reset
                      {counts.pendingDeviceResets === 1 ? '' : 's'}
                    </button>
                  )}
                </div>
              </div>

              {/* KPI Grid */}
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
                {[
                  { label: 'Upcoming Classes', value: counts.scheduledClasses ?? 0 },
                  { label: 'Active Notices', value: counts.activeAnnouncements ?? 0 },
                  { label: 'Teachers (@pw.live)', value: counts.teachers ?? 0 },
                  { label: 'Students (@pwioi.com)', value: counts.students ?? 0 },
                  { label: 'Active Batches', value: counts.batches ?? 0 },
                  { label: 'Subjects', value: counts.subjects ?? 0 },
                  { label: 'Classrooms', value: counts.classrooms ?? 0 },
                  { label: 'Active QR Sessions', value: counts.activeSessions ?? 0 },
                  { label: 'Flagged Attendance', value: counts.flaggedAttendance ?? 0 },
                  {
                    label: 'ML / RL Mode',
                    value: mlSettings?.mlVerificationEnabled
                      ? mlSettings.mlSelfTrainingEnabled
                        ? 'ML + RL'
                        : 'LIVE ML'
                      : 'PHOTO REVIEW',
                  },
                ].map((stat) => (
                  <div key={stat.label} className="rounded-xl border border-slate-200 bg-white p-4">
                    <p className="text-xs font-medium text-slate-500">{stat.label}</p>
                    <p className="mt-1.5 text-xl font-bold tabular-nums text-slate-900">
                      {stat.value}
                    </p>
                  </div>
                ))}
              </div>

              {/* Live Operations Snapshot */}
              <div className="grid gap-6 lg:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                    <h3 className="text-sm font-bold text-slate-900">Next Scheduled Classes</h3>
                    <button
                      type="button"
                      onClick={() => setTab('schedules')}
                      className="text-xs font-semibold text-blue-700 hover:text-blue-800"
                    >
                      Manage Timetable →
                    </button>
                  </div>
                  {schedules.length === 0 ? (
                    <p className="py-8 text-center text-xs text-slate-500">
                      No upcoming classes scheduled yet.
                    </p>
                  ) : (
                    <div className="mt-3 divide-y divide-slate-100">
                      {schedules.slice(0, 5).map((sc) => (
                        <div key={sc.id} className="flex items-center justify-between gap-3 py-2.5">
                          <div className="min-w-0">
                            <p className="truncate text-xs font-bold text-slate-900">
                              {sc.subjectCode} — {sc.title || sc.subjectName}
                            </p>
                            <p className="text-[11px] text-slate-500">
                              {sc.batchCode} • {sc.classroomCode || 'Room TBD'} •{' '}
                              {new Date(sc.startTime).toLocaleString([], {
                                dateStyle: 'short',
                                timeStyle: 'short',
                              })}
                            </p>
                          </div>
                          <span
                            className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                              sc.status === 'cancelled'
                                ? 'bg-red-50 text-red-700'
                                : sc.status === 'rescheduled'
                                  ? 'bg-amber-50 text-amber-800'
                                  : 'bg-emerald-50 text-emerald-700'
                            }`}
                          >
                            {sc.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-5">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                    <h3 className="text-sm font-bold text-slate-900">Recent Announcements</h3>
                    <button
                      type="button"
                      onClick={() => setTab('announcements')}
                      className="text-xs font-semibold text-blue-700 hover:text-blue-800"
                    >
                      Manage Notices →
                    </button>
                  </div>
                  {announcements.length === 0 ? (
                    <p className="py-8 text-center text-xs text-slate-500">
                      No announcements published yet.
                    </p>
                  ) : (
                    <div className="mt-3 divide-y divide-slate-100">
                      {announcements.slice(0, 5).map((ann) => (
                        <div key={ann.id} className="py-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <p className="truncate text-xs font-bold text-slate-900">{ann.title}</p>
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                                ann.priority === 'urgent'
                                  ? 'bg-red-700 text-white'
                                  : ann.priority === 'important'
                                    ? 'bg-amber-700 text-white'
                                    : 'bg-blue-700 text-white'
                              }`}
                            >
                              {ann.priority}
                            </span>
                          </div>
                          <p className="mt-0.5 line-clamp-1 text-[11px] text-slate-600">
                            {ann.message}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* TAB: Class Schedule & Time Changes */}
          {tab === 'schedules' && (
            <AdminScheduleTab
              schedules={schedules}
              batches={batches}
              batchSubjects={batchSubjects}
              classrooms={classrooms}
              onReload={loadData}
              onFeedback={handleFeedback}
            />
          )}

          {/* TAB: Campus Announcements */}
          {tab === 'announcements' && (
            <AdminAnnouncementsTab
              announcements={announcements}
              batches={batches}
              onReload={loadData}
              onFeedback={handleFeedback}
            />
          )}

          {/* TAB: Enrolled Students Directory */}
          {tab === 'students' && (
            <AdminStudentsTab
              students={studentsList}
              batches={batches}
              onReload={loadData}
              onFeedback={handleFeedback}
            />
          )}

      {/* TAB 2: Teachers */}
      {tab === 'teachers' && (
        <div className="grid gap-6 lg:grid-cols-3">
          <form
            onSubmit={addTeacher}
            className="rounded-xl border border-slate-200 bg-white p-6 space-y-4"
          >
            <h2 className="text-base font-bold text-slate-900">Add Faculty Member</h2>
            <input
              type="email"
              required
              placeholder="faculty@pw.live"
              value={tEmail}
              onChange={(e) => setTEmail(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              required
              placeholder="Full Name"
              value={tName}
              onChange={(e) => setTName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              required
              placeholder="Employee ID (e.g., PW-FAC-104)"
              value={tEmpId}
              onChange={(e) => setTEmpId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              required
              placeholder="Department (e.g., Computer Science)"
              value={tDept}
              onChange={(e) => setTDept(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              placeholder="Designation (optional)"
              value={tDesig}
              onChange={(e) => setTDesig(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <button
              type="submit"
              className="w-full rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800"
            >
              Add Teacher
            </button>
          </form>

          <div className="rounded-xl border border-slate-200 bg-white p-6 lg:col-span-2">
            <h2 className="text-base font-bold text-slate-900">Registered Teachers</h2>
            {teachers.length === 0 ? (
              <p className="mt-4 text-sm text-slate-500">No teachers added yet.</p>
            ) : (
              <div className="mt-4 divide-y divide-slate-100">
                {teachers.map((t) => (
                  <div key={t.id} className="flex items-center justify-between gap-3 py-3 text-sm">
                    <div>
                      <p className="font-semibold text-slate-900">
                        {t.fullName} ({t.employeeId})
                      </p>
                      <p className="text-xs text-slate-500">
                        {t.email} • {t.department}
                        {t.calendarConnected ? ' • Calendar Connected' : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleTeacherActive(t)}
                      className={`rounded-lg px-3 py-1 text-xs font-semibold ${
                        t.isActive
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-red-50 text-red-700'
                      }`}
                    >
                      {t.isActive ? 'Active' : 'Inactive'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Batches & Subjects */}
      {tab === 'curriculum' && (
        <div className="space-y-6">
          <div className="grid gap-6 lg:grid-cols-3">
            {/* Create Batch */}
            <form
              onSubmit={addBatch}
              className="rounded-xl border border-slate-200 bg-white p-5 space-y-3"
            >
              <h3 className="text-sm font-bold text-slate-900">Create Batch</h3>
              <input
                type="text"
                required
                placeholder="Batch Code (e.g., PWIOI-25-A)"
                value={bCode}
                onChange={(e) => setBCode(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <input
                type="text"
                required
                placeholder="Batch Name"
                value={bName}
                onChange={(e) => setBName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <input
                type="text"
                required
                placeholder="Program (e.g., B.Tech CS & AI)"
                value={bProgram}
                onChange={(e) => setBProgram(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  required
                  placeholder="2025-2026"
                  value={bYear}
                  onChange={(e) => setBYear(e.target.value)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <input
                  type="number"
                  min={1}
                  max={12}
                  value={bSem}
                  onChange={(e) => setBSem(Number(e.target.value) || 1)}
                  className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <button
                type="submit"
                className="w-full rounded-lg bg-slate-900 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                Create Batch
              </button>
            </form>

            {/* Create Subject */}
            <form
              onSubmit={addSubject}
              className="rounded-xl border border-slate-200 bg-white p-5 space-y-3"
            >
              <h3 className="text-sm font-bold text-slate-900">Add Subject</h3>
              <input
                type="text"
                required
                placeholder="Subject Code (e.g., 301ADS)"
                value={sCode}
                onChange={(e) => setSCode(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <input
                type="text"
                required
                placeholder="Subject Name"
                value={sName}
                onChange={(e) => setSName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[11px] text-slate-500">Credits</label>
                  <input
                    type="number"
                    min={1}
                    max={12}
                    value={sCredits}
                    onChange={(e) => setSCredits(Number(e.target.value) || 4)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="text-[11px] text-slate-500">Min Attendance %</label>
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={sMinPct}
                    onChange={(e) => setSMinPct(Number(e.target.value) || 75)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <button
                type="submit"
                className="w-full rounded-lg bg-slate-900 py-2 text-xs font-semibold text-white hover:bg-slate-800"
              >
                Create Subject
              </button>
            </form>

            {/* Assign Subject to Batch */}
            <form
              onSubmit={assignSubjectToBatch}
              className="rounded-xl border border-slate-200 bg-white p-5 space-y-3"
            >
              <h3 className="text-sm font-bold text-slate-900">Assign Subject to Batch</h3>
              <select
                required
                value={mapBatchId}
                onChange={(e) => setMapBatchId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Select Batch...</option>
                {batches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.code} — {b.name}
                  </option>
                ))}
              </select>
              <select
                required
                value={mapSubjectId}
                onChange={(e) => setMapSubjectId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Select Subject...</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.code} — {s.name}
                  </option>
                ))}
              </select>
              <select
                value={mapTeacherId}
                onChange={(e) => setMapTeacherId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Assign Teacher (optional)</option>
                {teachers.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.fullName} ({t.email})
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="w-full rounded-lg bg-blue-700 py-2 text-xs font-semibold text-white hover:bg-blue-800"
              >
                Assign to Batch
              </button>
            </form>
          </div>

          {/* Batch-Subject Mapping Table */}
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h3 className="text-base font-bold text-slate-900">
              Active Batch-Subject Allocations
            </h3>
            {batchSubjects.length === 0 ? (
              <p className="mt-3 text-sm text-slate-500">No subjects assigned to batches yet.</p>
            ) : (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                      <th className="py-2 pr-4">Batch</th>
                      <th className="py-2 pr-4">Subject</th>
                      <th className="py-2 pr-4">Assigned Teacher</th>
                      <th className="py-2 text-right">Remove</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {batchSubjects.map((bs) => (
                      <tr key={bs.id}>
                        <td className="py-2.5 pr-4 font-semibold text-slate-900">{bs.batchCode}</td>
                        <td className="py-2.5 pr-4 text-slate-700">
                          {bs.subjectCode} — {bs.subjectName}
                        </td>
                        <td className="py-2.5 pr-4">
                          <select
                            value={bs.teacherId || ''}
                            onChange={(e) =>
                              updateBatchSubjectTeacher(bs.id, e.target.value || null)
                            }
                            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs"
                          >
                            <option value="">Unassigned</option>
                            {teachers.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.fullName}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() => removeBatchSubject(bs.id)}
                            className="rounded p-1.5 text-red-600 hover:bg-red-50"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: Classrooms & ML References */}
      {tab === 'classrooms' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <form
            onSubmit={addClassroom}
            className="rounded-xl border border-slate-200 bg-white p-6 space-y-4"
          >
            <h2 className="text-base font-bold text-slate-900">Add Classroom</h2>
            <input
              type="text"
              required
              placeholder="Room Code (e.g., LH-101)"
              value={cCode}
              onChange={(e) => setCCode(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              required
              placeholder="Classroom Name (e.g., Turing Lecture Hall)"
              value={cName}
              onChange={(e) => setCName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="text"
              placeholder="Building / Floor"
              value={cBuilding}
              onChange={(e) => setCBuilding(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <div className="space-y-2 rounded-lg border border-slate-100 bg-slate-50 p-3">
              <p className="text-[11px] font-semibold uppercase text-slate-500">
                Add Room Location (Optional Approximate Zone)
              </p>
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder="Search place or paste Google Maps link"
                  value={roomLocationQuery}
                  onChange={(e) => setRoomLocationQuery(e.target.value)}
                  className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
                />
                <button
                  type="button"
                  disabled={searchingLocation}
                  onClick={() => searchLocation(roomLocationQuery, 'classroom')}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  Find
                </button>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <input
                  type="number"
                  step="any"
                  placeholder="Lat (opt)"
                  value={cLat}
                  onChange={(e) => setCLat(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                />
                <input
                  type="number"
                  step="any"
                  placeholder="Lng (opt)"
                  value={cLng}
                  onChange={(e) => setCLng(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                />
                <input
                  type="number"
                  min={50}
                  max={3000}
                  placeholder="Radius (m)"
                  value={cRadius}
                  onChange={(e) => setCRadius(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                />
              </div>
            </div>
            <button
              type="submit"
              className="w-full rounded-lg bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-slate-800"
            >
              Add Classroom
            </button>
          </form>

          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <h2 className="text-base font-bold text-slate-900">
              Upload Classroom Environment Reference Photo
            </h2>
            <p className="text-xs text-slate-500">
              Photos are converted into scene descriptors by the isolated Python ML service for
              classroom environment verification.
            </p>
            <select
              value={refClassroomId}
              onChange={(e) => setRefClassroomId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="">Select Classroom...</option>
              {classrooms.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.code} — {c.name} ({c.referencePhotoCount} refs)
                </option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-3">
              <input
                type="text"
                value={refAngle}
                onChange={(e) => setRefAngle(e.target.value)}
                placeholder="Angle label (e.g. front-left)"
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <input
                type="text"
                value={refLighting}
                onChange={(e) => setRefLighting(e.target.value)}
                placeholder="Lighting (e.g. daylight)"
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-sm font-medium text-slate-700 hover:bg-slate-100">
              <Upload className="h-4 w-4 text-blue-700" />
              Select Reference Photo to Enroll
              <input
                type="file"
                accept="image/*"
                onChange={handleUploadClassroomPhoto}
                className="hidden"
                disabled={!refClassroomId}
              />
            </label>
          </div>
        </div>
      )}

      {/* TAB 5: ML, Anti-Proxy & RL Self-Training Controls */}
      {tab === 'ml_training' && (
        <div className="space-y-6">
          {/* Anti-Proxy Physical Verification Section (GPS Geofence + Ultrasonic 18.2–19.6 kHz) */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Anti-Video-Call Proxy Enforcement (GPS + Ultrasonic)
                </h2>
                <p className="mt-0.5 text-xs text-slate-600">
                  Stops off-campus and remote video-call proxy attempts using physical room acoustics
                  and mock-resistant GPS geofencing.
                </p>
              </div>
              {mlSettings?.geofenceRequired &&
                (mlSettings.campusLatitude === null || mlSettings.campusLongitude === null) && (
                  <span className="rounded-md bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700">
                    Campus GPS Coordinates Required
                  </span>
                )}
            </div>

            <div className="grid gap-4 lg:grid-cols-3">
              <div className="flex items-start justify-between gap-4 rounded-xl border border-slate-100 bg-slate-50 p-4">
                <div>
                  <div className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                    <QrCode className="h-4 w-4 text-blue-700" />
                    Strict Rotating QR (1s / 1.8s TTL)
                  </div>
                  <p className="mt-1 text-xs text-slate-600">
                    Version 5 QR with subtle fade on changed cubes every 1s (1.8s server expiry) to
                    block photo/WhatsApp forwards.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={mlBusy || !mlSettings}
                  onClick={() => toggleMlSetting('rotatingQrRequired')}
                  aria-label="Toggle Strict Rotating QR"
                  className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
                    mlSettings?.rotatingQrRequired ? 'bg-emerald-600' : 'bg-slate-300'
                  } disabled:opacity-50`}
                >
                  <span
                    className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                      mlSettings?.rotatingQrRequired ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-start justify-between gap-4 rounded-xl border border-slate-100 bg-slate-50 p-4">
                <div>
                  <div className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                    <Volume2 className="h-4 w-4 text-blue-700" />
                    Near-Ultrasonic Challenge (18.2–19.6 kHz)
                  </div>
                  <p className="mt-1 text-xs text-slate-600">
                    Projector transmits rotating 3s HMAC tones stripped by Zoom/Meet/WhatsApp audio
                    codecs.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={mlBusy || !mlSettings}
                  onClick={() => toggleMlSetting('ultrasonicRequired')}
                  aria-label="Toggle Ultrasonic Challenge"
                  className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
                    mlSettings?.ultrasonicRequired ? 'bg-emerald-600' : 'bg-slate-300'
                  } disabled:opacity-50`}
                >
                  <span
                    className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                      mlSettings?.ultrasonicRequired ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-start justify-between gap-4 rounded-xl border border-slate-100 bg-slate-50 p-4">
                <div>
                  <div className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                    <MapPin className="h-4 w-4 text-blue-700" />
                    Mandatory Campus GPS Geofence
                  </div>
                  <p className="mt-1 text-xs text-slate-600">
                    Rejects mocked GPS fixes and blocks submissions outside the campus or classroom
                    radius.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={mlBusy || !mlSettings}
                  onClick={() => toggleMlSetting('geofenceRequired')}
                  aria-label="Toggle Campus Geofence"
                  className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
                    mlSettings?.geofenceRequired ? 'bg-emerald-600' : 'bg-slate-300'
                  } disabled:opacity-50`}
                >
                  <span
                    className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                      mlSettings?.geofenceRequired ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </div>

            {/* Add Location & Approximate Campus Zone Setup */}
            <div className="space-y-4 border-t border-slate-100 pt-4">
              <div>
                <p className="text-xs font-bold text-slate-900">
                  Add Location &amp; Approximate Zone
                </p>
                <p className="mt-0.5 text-xs text-slate-600">
                  GPS indoors is approximate—pick your campus location (search by name, paste a
                  Google Maps link, or enter coordinates) to define an approximate zone. Students
                  found outside this range are rejected.
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  placeholder="Search campus name / area OR paste Google Maps URL"
                  value={locationQuery}
                  onChange={(e) => setLocationQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      searchLocation(locationQuery, 'campus');
                    }
                  }}
                  className="min-w-[240px] flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <button
                  type="button"
                  disabled={searchingLocation || !locationQuery.trim()}
                  onClick={() => searchLocation(locationQuery, 'campus')}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
                >
                  {searchingLocation ? 'Searching...' : 'Add Location'}
                </button>
              </div>

              {locationResults.length > 0 && (
                <div className="divide-y divide-slate-100 rounded-lg border border-slate-200 bg-slate-50">
                  {locationResults.map((res, idx) => (
                    <button
                      key={`${res.latitude}-${res.longitude}-${idx}`}
                      type="button"
                      onClick={() => {
                        setCampusLatInput(res.latitude.toFixed(6));
                        setCampusLngInput(res.longitude.toFixed(6));
                        setLocationResults([]);
                        setNotice(`Selected location: ${res.label}`);
                      }}
                      className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-xs hover:bg-slate-100"
                    >
                      <span className="font-medium text-slate-800">{res.label}</span>
                      <span className="shrink-0 font-mono text-[11px] text-slate-500">
                        {res.latitude.toFixed(4)}, {res.longitude.toFixed(4)}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              <form onSubmit={saveCampusGeofence} className="grid gap-3 sm:grid-cols-4 sm:items-end">
                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-500">
                    Campus Latitude
                  </label>
                  <input
                    type="number"
                    step="any"
                    required
                    placeholder="12.971600"
                    value={campusLatInput}
                    onChange={(e) => setCampusLatInput(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-500">
                    Campus Longitude
                  </label>
                  <input
                    type="number"
                    step="any"
                    required
                    placeholder="77.594600"
                    value={campusLngInput}
                    onChange={(e) => setCampusLngInput(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold uppercase text-slate-500">
                    Approx Zone Radius (m)
                  </label>
                  <input
                    type="number"
                    min={50}
                    max={5000}
                    required
                    value={campusRadiusInput}
                    onChange={(e) => setCampusRadiusInput(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                  />
                </div>
                <button
                  type="submit"
                  disabled={mlBusy}
                  className="rounded-lg bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  Save Zone
                </button>
              </form>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-medium text-slate-500">Zone Presets:</span>
                {[
                  { label: '300m (Building)', value: '300' },
                  { label: '500m (Campus)', value: '500' },
                  { label: '1000m (Large Zone)', value: '1000' },
                ].map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    onClick={() => setCampusRadiusInput(preset.value)}
                    className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                      campusRadiusInput === preset.value
                        ? 'bg-slate-900 text-white'
                        : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
                {mlSettings?.campusLatitude !== null && mlSettings?.campusLongitude !== null && (
                  <span className="ml-auto rounded-md bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">
                    Active Zone: {mlSettings?.campusLatitude?.toFixed(4)},{' '}
                    {mlSettings?.campusLongitude?.toFixed(4)} (~{mlSettings?.campusRadiusMeters}m)
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Runtime Mode Switches */}
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <span
                    className={`inline-block rounded px-2 py-0.5 text-[11px] font-bold uppercase ${
                      mlSettings?.mlVerificationEnabled
                        ? 'bg-emerald-50 text-emerald-700'
                        : 'bg-amber-50 text-amber-700'
                    }`}
                  >
                    {mlSettings?.mlVerificationEnabled ? 'Active' : 'Testing Mode (Off)'}
                  </span>
                  <h2 className="mt-2 text-base font-bold text-slate-900">
                    ML Facial &amp; Classroom Verification
                  </h2>
                  <p className="mt-1 text-xs text-slate-600">
                    When disabled, students mark attendance with 1s rotating QR + live photo
                    submission without face enrollment. Faculty review all photos in the gallery.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={mlBusy || !mlSettings}
                  onClick={() => toggleMlSetting('mlVerificationEnabled')}
                  aria-label="Toggle ML Verification"
                  className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
                    mlSettings?.mlVerificationEnabled ? 'bg-emerald-600' : 'bg-slate-300'
                  } disabled:opacity-50`}
                >
                  <span
                    className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                      mlSettings?.mlVerificationEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <span
                    className={`inline-block rounded px-2 py-0.5 text-[11px] font-bold uppercase ${
                      mlSettings?.mlSelfTrainingEnabled
                        ? 'bg-blue-50 text-blue-700'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {mlSettings?.mlSelfTrainingEnabled ? 'Learning Active' : 'Paused'}
                  </span>
                  <h2 className="mt-2 text-base font-bold text-slate-900">
                    Human-in-the-Loop RL Self-Training
                  </h2>
                  <p className="mt-1 text-xs text-slate-600">
                    Uses faculty Present / Absent gallery reviews as RL rewards to adapt student
                    face embeddings (beard/hair drift), expand classroom scene refs, and calibrate
                    thresholds.
                  </p>
                  {!mlSettings?.mlVerificationEnabled && (
                    <p className="mt-2 text-[11px] font-semibold text-amber-700">
                      Turn on ML Verification first to enable RL training.
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  disabled={mlBusy || !mlSettings || !mlSettings.mlVerificationEnabled}
                  onClick={() => toggleMlSetting('mlSelfTrainingEnabled')}
                  aria-label="Toggle RL Self-Training"
                  className={`relative inline-flex h-7 w-12 shrink-0 items-center rounded-full transition-colors ${
                    mlSettings?.mlSelfTrainingEnabled ? 'bg-blue-600' : 'bg-slate-300'
                  } disabled:opacity-40`}
                >
                  <span
                    className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
                      mlSettings?.mlSelfTrainingEnabled ? 'translate-x-6' : 'translate-x-1'
                    }`}
                  />
                </button>
              </div>
            </div>
          </div>

          {/* RL Metrics & Live Calibrated Thresholds */}
          <div className="grid gap-6 lg:grid-cols-3">
            <div className="rounded-xl border border-slate-200 bg-white p-6 lg:col-span-2">
              <h3 className="text-sm font-bold text-slate-900">RL Feedback &amp; Adaptation Metrics</h3>
              <div className="mt-4 grid gap-3 sm:grid-cols-4">
                {[
                  { label: 'Total Reviews', value: mlStats?.totalEvents ?? 0 },
                  { label: 'Templates Adapted', value: mlStats?.templatesAdapted ?? 0 },
                  { label: 'Classroom Refs Added', value: mlStats?.classroomRefsAdded ?? 0 },
                  { label: 'Enrolled Face Templates', value: mlStats?.enrolledTemplates ?? 0 },
                  { label: 'Faculty Approved', value: mlStats?.approvedByFaculty ?? 0 },
                  { label: 'Faculty Rejected', value: mlStats?.rejectedByFaculty ?? 0 },
                  { label: 'False Accepts Caught', value: mlStats?.falseAccepts ?? 0 },
                  {
                    label: 'Mean RL Reward',
                    value: Number(mlStats?.avgReward ?? 0).toFixed(2),
                  },
                ].map((m) => (
                  <div
                    key={m.label}
                    className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-3"
                  >
                    <p className="text-[11px] font-medium text-slate-500">{m.label}</p>
                    <p className="mt-1 text-lg font-bold tabular-nums text-slate-900">{m.value}</p>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-6">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900">Calibrated Thresholds</h3>
                <Sliders className="h-4 w-4 text-slate-400" />
              </div>
              <div className="mt-4 space-y-2.5 text-xs">
                <div className="flex justify-between border-b border-slate-100 pb-1.5">
                  <span className="text-slate-600">Face Strong Match</span>
                  <span className="font-mono font-bold text-slate-900">
                    {mlSettings?.faceStrongThreshold.toFixed(3) ?? '0.440'}
                  </span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-1.5">
                  <span className="text-slate-600">Face Borderline</span>
                  <span className="font-mono font-bold text-slate-900">
                    {mlSettings?.faceBorderlineThreshold.toFixed(3) ?? '0.340'}
                  </span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-1.5">
                  <span className="text-slate-600">Hard Mismatch Cutoff</span>
                  <span className="font-mono font-bold text-slate-900">
                    {mlSettings?.faceHardMismatchThreshold.toFixed(3) ?? '0.200'}
                  </span>
                </div>
                <div className="flex justify-between border-b border-slate-100 pb-1.5">
                  <span className="text-slate-600">Classroom Scene Match</span>
                  <span className="font-mono font-bold text-slate-900">
                    {mlSettings?.envContextThreshold.toFixed(3) ?? '0.520'}
                  </span>
                </div>
                <div className="flex justify-between pb-1">
                  <span className="text-slate-600">Liveness Pass</span>
                  <span className="font-mono font-bold text-slate-900">
                    {mlSettings?.livenessPassThreshold.toFixed(3) ?? '0.600'}
                  </span>
                </div>
              </div>

              <div className="mt-5 flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={mlBusy}
                  onClick={runCalibrationNow}
                  className="flex-1 rounded-lg bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  Calibrate Now
                </button>
                <button
                  type="button"
                  disabled={mlBusy}
                  onClick={resetMlThresholds}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Reset
                </button>
              </div>
              {mlSettings?.lastCalibratedAt && (
                <p className="mt-2 text-[11px] text-slate-500">
                  Last calibrated: {new Date(mlSettings.lastCalibratedAt).toLocaleString()}
                </p>
              )}
            </div>
          </div>

          {/* Recent RL Feedback Events */}
          <div className="rounded-xl border border-slate-200 bg-white p-6">
            <h3 className="text-sm font-bold text-slate-900">Recent Faculty RL Feedback Events</h3>
            {mlEvents.length === 0 ? (
              <p className="mt-3 text-xs text-slate-500">
                No RL feedback events recorded yet. Events appear when RL Self-Training is enabled
                and faculty review student photos.
              </p>
            ) : (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 uppercase text-slate-500">
                      <th className="py-2 pr-4">Time</th>
                      <th className="py-2 pr-4">Student</th>
                      <th className="py-2 pr-4">ML Status</th>
                      <th className="py-2 pr-4">Faculty Decision</th>
                      <th className="py-2 pr-4">Reward</th>
                      <th className="py-2 pr-4">Face Score</th>
                      <th className="py-2">Model Updates</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {mlEvents.map((ev) => (
                      <tr key={ev.id}>
                        <td className="py-2 pr-4 text-slate-500">
                          {new Date(ev.createdAt).toLocaleString()}
                        </td>
                        <td className="py-2 pr-4 font-medium text-slate-900">
                          {ev.studentName || ev.studentEmail || 'Student'}
                        </td>
                        <td className="py-2 pr-4 uppercase text-slate-600">{ev.initialStatus}</td>
                        <td className="py-2 pr-4 font-semibold uppercase text-slate-900">
                          {ev.facultyDecision === 'approved' ? 'Present' : 'Absent'}
                        </td>
                        <td
                          className={`py-2 pr-4 font-mono font-bold ${
                            ev.reward >= 0 ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {ev.reward >= 0 ? `+${ev.reward.toFixed(1)}` : ev.reward.toFixed(1)}
                        </td>
                        <td className="py-2 pr-4 font-mono text-slate-700">
                          {ev.faceConfidence !== null
                            ? `${Math.round(ev.faceConfidence * 100)}%`
                            : '—'}
                        </td>
                        <td className="py-2 text-slate-600">
                          {[
                            ev.templateUpdated ? 'Face EMA' : null,
                            ev.classroomUpdated ? 'Classroom Ref' : null,
                          ]
                            .filter(Boolean)
                            .join(', ') || 'Reward Logged'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 6: Device Reset Requests */}
      {tab === 'devices' && (
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="text-base font-bold text-slate-900">Device Replacement Requests</h2>
          {deviceRequests.length === 0 ? (
            <p className="mt-4 text-sm text-slate-500">No device replacement requests.</p>
          ) : (
            <div className="mt-4 divide-y divide-slate-100">
              {deviceRequests.map((req) => (
                <div key={req.id} className="flex items-center justify-between gap-4 py-3 text-sm">
                  <div>
                    <p className="font-semibold text-slate-900">
                      {req.studentName} ({req.studentEmail})
                    </p>
                    <p className="text-xs text-slate-600">Reason: {req.reason}</p>
                  </div>
                  {req.status === 'pending' ? (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => reviewDeviceRequest(req.id, 'approved')}
                        className="rounded-lg bg-emerald-600 px-3 py-1 text-xs font-semibold text-white"
                      >
                        Approve Reset
                      </button>
                      <button
                        type="button"
                        onClick={() => reviewDeviceRequest(req.id, 'rejected')}
                        className="rounded-lg bg-red-600 px-3 py-1 text-xs font-semibold text-white"
                      >
                        Reject
                      </button>
                    </div>
                  ) : (
                    <span className="rounded bg-slate-100 px-2.5 py-1 text-xs font-semibold uppercase text-slate-600">
                      {req.status}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 6: Audit Logs */}
      {tab === 'audit' && (
        <div className="rounded-xl border border-slate-200 bg-white p-6">
          <h2 className="text-base font-bold text-slate-900">Security &amp; Compliance Audit Log</h2>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 uppercase text-slate-500">
                  <th className="py-2 pr-4">Timestamp</th>
                  <th className="py-2 pr-4">Actor</th>
                  <th className="py-2 pr-4">Role</th>
                  <th className="py-2 pr-4">Action</th>
                  <th className="py-2">Entity</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.map((l) => (
                  <tr key={l.id}>
                    <td className="py-2 pr-4 text-slate-500">
                      {new Date(l.createdAt).toLocaleString()}
                    </td>
                    <td className="py-2 pr-4 text-slate-800">{l.actorEmail || 'system'}</td>
                    <td className="py-2 pr-4 uppercase text-slate-600">{l.actorRole || '—'}</td>
                    <td className="py-2 pr-4 font-semibold text-slate-900">{l.action}</td>
                    <td className="py-2 text-slate-600">{l.entityType}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
        </div>
      </div>
    </AppShell>
  );
}
