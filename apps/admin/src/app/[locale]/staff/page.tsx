'use client';

import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { useCenter } from '@/context/CenterContext';
import { CenterScopePicker } from '@/components/CenterScopePicker';
import { EMPTY_MASS_SELECTION, type MassScopeSelection } from '@/lib/massCommunication';
import {
  missingDefaultCenter, nextDefaultCenter, staffLocationLabels, staffSelectionFrom, staffSpecificCenterIds,
  staffLocationChanged, toStaffLocationPayload, type StaffLocationPayload,
} from '@/lib/staffLocations';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ContextMenu, ContextMenuItem } from '@/components/ContextMenu';
import {
  LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS, type ListGridColumn,
  listCellClasses, listScrollerClass,
} from '@/components/listChrome';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { StatusBadge } from '@/components/StatusBadge';
import { cardSurfaceStyle, readOnlyStyle, primaryBtnStyle } from '@/components/ui';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { SortableHeaderLabel, headerAriaSort, sortableHeaderBandStyle } from '@/components/SortableHeader';
import type { ListSort } from '@/lib/listSort';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { NavPageTabs } from '@/components/NavPageTabs';
import { StaffAssignedMembers } from './StaffAssignedMembers';
import { PROFILE_ROLE_MAP } from '@/config/permissions';
import {
  CONTRACT_OPEN_ENDED_KEY,
  EMPTY_VALUE,
  STAFF_PROFILE_SECTIONS,
  STAFF_PROFILES,
  staffProfileLabel,
  staffProfilesLabel,
  staffProfilesOf,
  toggleStaffProfile,
  contractExpiry,
  StaffProfile,
  formatStaffField,
  toStaffEditFormValues,
} from './staffProfile';
import {
  STAFF_ACCESS_ACTION_LABEL_KEYS, afterStaffInviteAttempt, initialStaffAccessState, showFirstInvite, staffAccessMenu,
  type CreatedStaff,
} from './staffAccessActions';
import { inlineActionsRowStyle, secondaryBtnSmall, secondaryBtnStyle, alertTextColor, inputControlColors } from '@/components/formChrome';
import { MemberAvatar } from '@/components/MemberAvatar';
import { MemberImageField, MemberImagePreview, memberImagePreviewSrc } from '@/components/MemberImageField';
import { ProfessionalServiceImageModal } from '@/components/professionalServices/ProfessionalServiceImageModal';
import { CardGrid, CardSquareImage } from '@/components/CardGrid';
import { ExerciseViewToggle, useExerciseViewMode } from '@/components/exercises/ExerciseViewToggle';
import { formatGymDateOnly, formatGymDateTime } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { hasRevokeWarning } from '@/lib/invitationResendWarning';

/**
 * #798: the columns the Edit form manages are declared once, in
 * `staffProfile.ts`, and the read-only expanded view renders the same list —
 * the two cannot drift apart. What is left here is what the list row carries
 * beyond that field set.
 */
export interface StaffMember extends StaffProfile {
  id: number;
  gym_id: string;
  /** #592: the gym_memberships row (login) this record owns, if any. */
  gym_membership_id: number | null;
  profile_photo_url: string | null;
  /** #2262: the 1080 x 1080 master and 256 x 256 thumbnail WebP; null = no image. */
  image_url: string | null;
  image_thumbnail_url: string | null;
  direct_manager_id: number | null;
  direct_manager_name: string | null;
  contract_days_remaining: number | null;
  created_at: string;
  modified_at: string;
  created_by: string | null;
  modified_by: string | null;
  /** #3739: assigned to every center (no specific rows) and to Online. */
  all_centers?: number | boolean;
  online_access?: number | boolean;
}

const PROFILES = STAFF_PROFILES;

const EMPLOYMENT_STATUSES = ['active', 'inactive'] as const;

const CURRENT_STATUSES = [
  'available',
  'on_vacation',
  'sick_leave',
  'maternity_leave',
  'paternity_leave',
  'training',
  'suspended',
  'other',
] as const;

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

/** #3858: a pending invitation sent to an address the record no longer holds. */
function invitedElsewhere(invitedEmail: string | null | undefined, currentEmail: string | null | undefined): boolean {
  if (!invitedEmail || !currentEmail) return false;
  return invitedEmail.trim().toLowerCase() !== currentEmail.trim().toLowerCase();
}

interface ClerkStatus {
  status: 'not_enrolled' | 'invited' | 'active' | 'suspended' | 'error';
  userId: string | null;
  /** #3858: where a pending invitation went, so Resend Invite can say when it differs. */
  invited_email?: string | null;
}

interface StaffCenterAssignment {
  center_id: number;
  name: string;
  is_default: boolean;
}

const emptyForm = (): Partial<StaffMember> => ({
  first_name: '',
  last_name: '',
  email: '',
  mobile_phone: null,
  date_of_birth: null,
  national_id: null,
  profile: PROFILES[0],
  profiles: [PROFILES[0]],
  employment_status: 'active',
  current_status: 'available',
  hire_date: new Date().toISOString().slice(0, 10),
  contract_end_date: null,
  termination_date: null,
  direct_manager_id: null,
  employee_number: null,
  company_email: null,
  company_phone: null,
  personal_phone: null,
  emergency_contact: null,
  emergency_phone: null,
  working_days: 'Mon,Tue,Wed,Thu,Fri',
  work_start_time: null,
  work_end_time: null,
  break_duration_minutes: null,
  notes: null,
});

/**
 * #3830 — the contract's end beside its date, from `contractExpiry()`: a contract
 * with no end date reads as open-ended (never "Expires in 0 days").
 */
function contractBadge(
  member: Pick<StaffMember, 'contract_end_date' | 'contract_days_remaining'>,
  t: (key: string, values?: Record<string, string | number>) => string,
): React.ReactNode {
  const expiry = contractExpiry(member.contract_end_date, member.contract_days_remaining);
  if (!expiry) return null;
  if (expiry.kind === 'open_ended') {
    return <span style={{ color: '#888', whiteSpace: 'nowrap' }}>{t(CONTRACT_OPEN_ENDED_KEY)}</span>;
  }
  if (expiry.kind === 'expired') {
    return (
      <span style={{ background: '#fdeaea', color: '#c0392b', borderRadius: 999, padding: '2px 8px', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>
        {t('contract_expired')}
      </span>
    );
  }
  return (
    <span style={{ background: '#fff4e0', color: '#b26a00', borderRadius: 999, padding: '2px 8px', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>
      {t('contract_expires_in', { days: expiry.days })}
    </span>
  );
}

function avatar(member: StaffMember) {
  // #2262: the uploaded thumbnail, in a circle; without one the existing initials avatar stays.
  const thumb = member.image_thumbnail_url ?? member.image_url;
  if (thumb) {
    return <MemberAvatar name={`${member.first_name} ${member.last_name}`} imageUrl={thumb} stamp={member.modified_at} size={36} />;
  }
  if (member.profile_photo_url) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={member.profile_photo_url} alt={member.first_name} style={{ width: 36, height: 36, borderRadius: '50%', objectFit: 'cover' }} />;
  }
  const initials = `${member.first_name[0] ?? ''}${member.last_name[0] ?? ''}`.toUpperCase();
  return (
    <div style={{ width: 36, height: 36, borderRadius: '50%', background: '#e0e7ff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 700, color: '#4c6ef5', flexShrink: 0 }}>
      {initials}
    </div>
  );
}

function FormRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
      <label style={{ fontSize: 12, color: '#888', fontWeight: 500 }}>{label}</label>
      {children}
    </div>
  );
}

const inputStyle: React.CSSProperties = {
  ...inputControlColors,
  padding: '7px 10px',
  fontSize: 14,
  width: '100%',
  boxSizing: 'border-box',
};

const selectStyle: React.CSSProperties = { ...inputStyle };

const subsectionLabelStyle: React.CSSProperties = {
  margin: '0 0 12px 0',
  fontSize: 11,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.06em',
  color: '#aaa',
};

// ─── List columns ─────────────────────────────────────────────────────────────

/**
 * #1011 stage 3 — the row and the header band are laid out from one declaration
 * rather than restating widths at each other (#637's shape). The header had two
 * spacer cells (36px, 40px) standing in for the row's avatar, chevron and `⋮`,
 * which is three cells against two: every title after Name sat off its values.
 *
 * `mobile` says what each column is on a phone. The staff member's name is the
 * row's identity — it carries the employee number under it — and of its two
 * badges the **employment** status is the one that says whether this person
 * works here, so it rides beside the name while Current status (available, on
 * vacation) is read in the expanded profile, for the reason Members keeps one
 * of its two (stage 2). The avatar goes with them: 36px of a 390px row is the
 * difference between a readable name and a truncated one.
 */
interface ListColumn extends ListGridColumn {
  /** Header label, a key in the `staff` namespace. Absent = no title. */
  labelKey?: string;
  /** Selecting the title sorts by this key. Absent = not sortable. */
  sortKey?: string;
  /** Fixed track width in px — also the minimum for a flexible column. */
  width: number;
  /** Set on a flexible column: it becomes minmax(width, growfr). */
  grow?: number;
}

const LIST_COLUMNS: ListColumn[] = [
  { key: 'avatar', width: 36, mobile: 'secondary' },
  { key: 'name', labelKey: 'col_name', sortKey: 'name', width: 160, grow: 2, mobile: 'name' },
  { key: 'hire_date', labelKey: 'col_hire_date', sortKey: 'hire_date', width: 110, mobile: 'secondary' },
  { key: 'contract_end', labelKey: 'col_contract_end', sortKey: 'contract_end_date', width: 160, mobile: 'secondary' },
  { key: 'profile', labelKey: 'col_profile', sortKey: 'profile', width: 180, mobile: 'secondary' },
  { key: 'employment', labelKey: 'col_employment', sortKey: 'employment_status', width: 90, mobile: 'keep' },
  { key: 'current_status', labelKey: 'col_current_status', sortKey: 'current_status', width: 110, grow: 1, mobile: 'secondary' },
  // The chevron is the row's own affordance rather than a value, so it stays.
  { key: 'expand', width: 14, mobile: 'keep' },
  { key: 'actions', width: 44, mobile: 'actions' },
];

/** The mobile class a column's header cell and its row cells share (#1011). */
const CELL_CLASS = listCellClasses(LIST_COLUMNS);

const LIST_COLUMN_GAP = 12;
/** This list's own horizontal inset — a card row. */
const ROW_PADDING_X = 16;

const LIST_GRID_COLUMNS = LIST_COLUMNS
  .map((c) => (c.grow ? `minmax(${c.width}px, ${c.grow}fr)` : `${c.width}px`))
  .join(' ');

/** #4781 — contract data, which the API gives the Gym Manager only: no column for anyone else. */
const PERSONAL_COLUMNS = ['hire_date', 'contract_end', 'employment'];
const COLUMNS_WITHOUT_PERSONAL = LIST_COLUMNS.filter((c) => !PERSONAL_COLUMNS.includes(c.key));
const GRID_WITHOUT_PERSONAL: React.CSSProperties = {
  gridTemplateColumns: COLUMNS_WITHOUT_PERSONAL
    .map((c) => (c.grow ? `minmax(${c.width}px, ${c.grow}fr)` : `${c.width}px`))
    .join(' '),
};

/** Tracks + gaps + a row's horizontal padding: below this the list scrolls. */
const LIST_MIN_WIDTH =
  LIST_COLUMNS.reduce((sum, c) => sum + c.width, 0)
  + LIST_COLUMN_GAP * (LIST_COLUMNS.length - 1)
  + ROW_PADDING_X * 2;

const listRowStyle = (editing: boolean): React.CSSProperties => ({
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center', padding: `12px ${ROW_PADDING_X}px`, gap: LIST_COLUMN_GAP,
  cursor: editing ? 'default' : 'pointer',
});

// #3932: the Nutrition Plan Templates header band — its type and hairline
// (`sortableHeaderBandStyle`) over this list's own grid geometry.
const colHeaderStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center', gap: LIST_COLUMN_GAP, padding: `8px ${ROW_PADDING_X}px`,
  ...sortableHeaderBandStyle,
};

export default function StaffPage() {
  const t = useTranslations('staff');
  // #3956: a profile is shown by its localized label; the canonical value is never rendered.
  const profileLabel = (profile: string | null | undefined) => staffProfileLabel(profile, (key) => t(key as any));
  // #4060: a record's whole profile selection, each by its localized label.
  const profilesLabel = (row: { profile?: string | null; profiles?: string[] | null }) =>
    staffProfilesLabel(staffProfilesOf(row), (key) => t(key as any));
  const gymFmt = useGymFormatSettings();
  const locale = useLocale();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const { activeGymId, activeGym, loading: gymLoading } = useGym();
  const { centers } = useCenter();
  const { toast } = useToast();

  const [rows, setRows] = useState<StaffMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchInput, setSearchInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [profileFilter, setProfileFilter] = useState('');
  const [empStatusFilter, setEmpStatusFilter] = useState('');
  const [currentStatusFilter, setCurrentStatusFilter] = useState('');
  const [sortKey, setSortKey] = useState('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  // #798: expanding a card and editing it are two separate interactions.
  // `expandedId` is the strictly read-only view; `editingId` is the form, which
  // is reachable only through ⋮ → Edit (or 'new'). Never both at once.
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [editingId, setEditingId] = useState<number | 'new' | null>(null);
  const [form, setForm] = useState<Partial<StaffMember>>(emptyForm());
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  /** #3739: the Assigned Centers picker, in the mass communication selector's shape. */
  const [locationSel, setLocationSel] = useState<MassScopeSelection>(EMPTY_MASS_SELECTION);
  const [defaultCenterId, setDefaultCenterId] = useState<number | null>(null);
  /** #4133: the assignment the Edit form opened with; null while it loads or for a new record. */
  const [initialLocation, setInitialLocation] = useState<StaffLocationPayload | null>(null);
  /** #798: the expanded card's own centers, with their names, for the read-only view. */
  const [expandedCenters, setExpandedCenters] = useState<StaffCenterAssignment[] | null>(null);

  const [clerkStatus, setClerkStatus] = useState<ClerkStatus | null>(null);
  const [clerkLoading, setClerkLoading] = useState(false);

  const [detailsMember, setDetailsMember] = useState<StaffMember | null>(null);
  // #4487: the one profile-image modal, opened from the list thumbnail, the
  // read-only view and the Edit view alike, always on the 1080 x 1080 master.
  const [imagePreview, setImagePreview] = useState<StaffMember | null>(null);
  const [detailsCenters, setDetailsCenters] = useState<StaffCenterAssignment[]>([]);
  const [deleting, setDeleting] = useState<StaffMember | null>(null);
  const [deactivating, setDeactivating] = useState<StaffMember | null>(null);
  const [revokingAccess, setRevokingAccess] = useState<StaffMember | null>(null);
  const [accessBusy, setAccessBusy] = useState(false);
  // #3953: each record's login state as the API reports it, read when its ⋮ menu opens
  // (`null` = the read failed), and the record the open creation form already saved.
  const [accessReads, setAccessReads] = useState<Record<number, ClerkStatus | null>>({});
  const [created, setCreated] = useState<CreatedStaff | null>(null);
  // #3858: Invite / Resend Invite open a confirmation naming the destination first.
  const [inviting, setInviting] = useState<{ member: Pick<StaffMember, 'id' | 'first_name' | 'last_name' | 'email'>; resend: boolean; invitedEmail?: string | null } | null>(null);

  const firstNameRef = useRef<HTMLInputElement>(null);
  // #613: read-only roles see every control, disabled — the API rejects their writes.
  const { canWrite, readOnlyTitle } = useModuleAccess('ORGANIZATION');
  // #4781: the API gives a colleague's personal and contract data to the role that
  // writes Staff (the Gym Manager) and to nobody else; columns and filters follow it.
  const showPersonal = canWrite;
  const listColumns = showPersonal ? LIST_COLUMNS : COLUMNS_WITHOUT_PERSONAL;
  const listGrid = showPersonal ? undefined : GRID_WITHOUT_PERSONAL;
  const [view, setView] = useExerciseViewMode();

  // Debounce search
  useEffect(() => {
    const id = setTimeout(() => setSearchQuery(searchInput.trim()), 300);
    return () => clearTimeout(id);
  }, [searchInput]);

  // Redirect non-admins (read-only for others)
  useEffect(() => {
    if (!gymLoading && !activeGym) router.replace(`/${locale}`);
  }, [gymLoading, activeGym]);

  const load = useCallback(async () => {
    if (!activeGymId) { setLoading(false); return; }
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (searchQuery) params.set('q', searchQuery);
      if (profileFilter) params.set('profile', profileFilter);
      if (showPersonal && empStatusFilter) params.set('employment_status', empStatusFilter);
      if (currentStatusFilter) params.set('current_status', currentStatusFilter);
      params.set('sort', sortKey);
      params.set('dir', sortDir);
      const data = await apiFetch<StaffMember[]>(`/staff?${params}`);
      setRows(data);
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setLoading(false);
    }
  }, [activeGymId, showPersonal, searchQuery, profileFilter, empStatusFilter, currentStatusFilter, sortKey, sortDir]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!detailsMember) { setDetailsCenters([]); return; }
    apiFetch<StaffCenterAssignment[]>(`/staff/${detailsMember.id}/centers`)
      .then(setDetailsCenters)
      .catch(() => setDetailsCenters([]));
  }, [detailsMember]);

  // #4840: a link to one staff member (`?staff=<id>`) opens their card, once.
  const linkedStaffId = useRef(Number(useSearchParams().get('staff')) || null);
  useEffect(() => {
    const linked = rows.find((r) => r.id === linkedStaffId.current);
    if (!linked) return;
    linkedStaffId.current = null;
    openExpand(linked);
    setTimeout(() => document.getElementById(`staff-row-${linked.id}`)?.scrollIntoView({ block: 'center' }), 0);
  }, [rows]); // eslint-disable-line react-hooks/exhaustive-deps

  function openNew() {
    setForm(emptyForm());
    setExpandedId(null);
    setEditingId('new');
    setCreated(null);
    setFormError(null);
    setLocationSel(staffSelectionFrom(false, false, centers.length === 1 ? [centers[0].id] : []));
    setDefaultCenterId(centers.length === 1 ? centers[0].id : null);
    setInitialLocation(null);
    setTimeout(() => firstNameRef.current?.focus(), 50);
  }

  function loadClerkStatus(staffId: number) {
    setClerkStatus(null);
    setClerkLoading(true);
    apiFetch<ClerkStatus>(`/staff/${staffId}/clerk-status`)
      .then(setClerkStatus)
      .catch(() => setClerkStatus({ status: 'error', userId: null }))
      .finally(() => setClerkLoading(false));
  }

  /** #798: expanding a card only reads. It never seeds the form and never enables editing. */
  function openExpand(member: StaffMember) {
    if (expandedId === member.id) { setExpandedId(null); setClerkStatus(null); setExpandedCenters(null); return; }
    setEditingId(null);
    setFormError(null);
    setExpandedId(member.id);
    loadClerkStatus(member.id);
    setExpandedCenters(null);
    apiFetch<StaffCenterAssignment[]>(`/staff/${member.id}/centers`)
      .then(setExpandedCenters)
      .catch(() => setExpandedCenters([]));
  }

  /** #798: ⋮ → Edit is the only way into the form. */
  function startEdit(member: StaffMember) {
    setExpandedId(null);
    setExpandedCenters(null);
    setForm(toStaffEditFormValues(member));
    setEditingId(member.id);
    setFormError(null);
    loadClerkStatus(member.id);
    setLocationSel(staffSelectionFrom(member.all_centers, member.online_access, []));
    setDefaultCenterId(null);
    setInitialLocation(null);
    apiFetch<StaffCenterAssignment[]>(`/staff/${member.id}/centers`)
      .then((assignments) => {
        // #4133: the picker offers the active centers only, so it is seeded with the held
        // ones among them; a held center no longer active stays as it is unless edited.
        const activeIds = new Set(centers.map((c) => c.id));
        const held = assignments.map((a) => a.center_id).filter((id) => activeIds.has(id));
        const sel = staffSelectionFrom(member.all_centers, member.online_access, held);
        const def = assignments.find((a) => a.is_default && activeIds.has(a.center_id))?.center_id ?? null;
        setLocationSel(sel);
        setDefaultCenterId(def);
        setInitialLocation(toStaffLocationPayload(sel, def));
      })
      .catch(() => { setLocationSel(staffSelectionFrom(member.all_centers, member.online_access, [])); setDefaultCenterId(null); setInitialLocation(null); });
    setTimeout(() => firstNameRef.current?.focus(), 50);
  }

  function cancelEdit() {
    setEditingId(null);
    // #3953: leaving the creation flow after its first Save deletes nothing — the record is saved.
    setCreated(null);
    setFormError(null);
    setClerkStatus(null);
    setLocationSel(EMPTY_MASS_SELECTION);
    setDefaultCenterId(null);
    setInitialLocation(null);
  }

  /** #3739: a picker change, keeping the Default Center only while it is still a held center. */
  function changeLocations(update: (s: MassScopeSelection) => MassScopeSelection) {
    const next = update(locationSel);
    setLocationSel(next);
    setDefaultCenterId(nextDefaultCenter(next, defaultCenterId));
  }

  async function handleSave() {
    if (!form.first_name || !form.last_name || !form.email || staffProfilesOf(form).length === 0 || !form.hire_date) {
      setFormError(t('error_required'));
      return;
    }
    // #4133: an existing record writes its centers only when the picker changed them,
    // and not at all while its saved assignment could not be read.
    const writeCenters = editingId === 'new' && !created
      ? true
      : initialLocation !== null && staffLocationChanged(initialLocation, locationSel, defaultCenterId);
    if (writeCenters && missingDefaultCenter(locationSel, defaultCenterId)) {
      setFormError(t('error_default_not_assigned'));
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      // #3953: after its first Save the creation form stays open on the record it created,
      // so a second Save updates that record instead of creating another.
      const savedId = editingId === 'new' ? created?.id ?? null : editingId;
      if (savedId === null) {
        const body: Record<string, unknown> = { ...form };
        Object.assign(body, toStaffLocationPayload(locationSel, defaultCenterId));
        // #3858: creating the record sends no invitation. #3953: the form stays open and
        // offers Send Invite as the next step, for the email as saved.
        const row = await apiFetch<{ id: number; first_name?: string; last_name?: string; email?: string }>('/staff', { method: 'POST', body: JSON.stringify(body) });
        toast(t('created'), 'success');
        setInitialLocation(toStaffLocationPayload(locationSel, defaultCenterId));
        setCreated({
          id: row.id,
          first_name: row.first_name ?? form.first_name ?? '',
          last_name: row.last_name ?? form.last_name ?? '',
          email: row.email ?? form.email ?? '',
          inviteSent: false,
        });
        load();
        return;
      } else {
        await apiFetch(`/staff/${savedId}`, { method: 'PUT', body: JSON.stringify(form) });
        if (writeCenters) {
          await apiFetch(`/staff/${savedId}/centers`, {
            method: 'PUT',
            body: JSON.stringify(toStaffLocationPayload(locationSel, defaultCenterId)),
          });
          setInitialLocation(toStaffLocationPayload(locationSel, defaultCenterId));
        }
        // #3858: saving never sends an invitation (a changed email cancels a pending one).
        toast(t('saved'), 'success');
        if (editingId === 'new' && created) {
          // Still the creation flow: the saved values are what a later Send Invite names.
          setCreated({ ...created, first_name: form.first_name ?? '', last_name: form.last_name ?? '', email: form.email ?? '' });
          load();
          return;
        }
      }
      setEditingId(null);
      load();
    } catch (err: any) {
      setFormError(err.message ?? t('error_generic'));
    } finally {
      setSaving(false);
    }
  }

  async function handleDeactivate(member: StaffMember) {
    try {
      await apiFetch(`/staff/${member.id}/deactivate`, { method: 'PATCH' });
      toast(t('deactivated'), 'success');
      load();
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    }
    setDeactivating(null);
  }

  /**
   * #3858: the confirmed Invite / Resend Invite. The body names the address the
   * dialog showed, so the API refuses (409 `email_changed`) rather than send to
   * one the admin did not see.
   */
  async function handleGrantAccess(member: Pick<StaffMember, 'id' | 'email'>) {
    setAccessBusy(true);
    let sent = false;
    try {
      const res = await apiFetch<{ status: string; warning?: string }>(`/staff/${member.id}/access`, {
        method: 'POST',
        body: JSON.stringify({ email: member.email }),
      });
      sent = true;
      // #3964 follow-up: the replacement was sent but a previous invitation is still live.
      if (hasRevokeWarning(res)) toast(t('access_reinvited_revoke_warning', { email: member.email }), 'warning');
      else toast(t(res.status === 'granted' || res.status === 'already_granted' ? 'access_granted_toast' : 'access_invited_toast', { email: member.email }), 'success');
    } catch (err: any) {
      toast(err?.body?.code === 'email_changed'
        ? t('access_email_changed', { email: err.body.email ?? '' })
        : (err.message ?? t('access_error')));
    } finally {
      setAccessBusy(false);
      setInviting(null);
      // #3953: a success hides the creation flow's Send Invite for good; a failure leaves it.
      setCreated((c) => afterStaffInviteAttempt(c, member.id, sent));
      forgetAccessRead(member.id);
      if (expandedId === member.id || editingId === member.id) loadClerkStatus(member.id);
      load();
    }
  }

  /** #3953: the record's login state, read when its ⋮ menu opens. */
  function readAccess(member: StaffMember) {
    apiFetch<ClerkStatus>(`/staff/${member.id}/clerk-status`)
      .then((status) => setAccessReads((prev) => ({ ...prev, [member.id]: status })))
      .catch(() => setAccessReads((prev) => ({ ...prev, [member.id]: null })));
  }

  function forgetAccessRead(staffId: number) {
    setAccessReads((prev) => {
      if (!(staffId in prev)) return prev;
      const next = { ...prev };
      delete next[staffId];
      return next;
    });
  }

  async function handleRevokeAccess(member: StaffMember) {
    setAccessBusy(true);
    try {
      await apiFetch(`/staff/${member.id}/access`, { method: 'DELETE' });
      toast(t('access_revoked_toast'), 'success');
      forgetAccessRead(member.id);
      if (expandedId === member.id || editingId === member.id) loadClerkStatus(member.id);
      load();
    } catch (err: any) {
      toast(err.message ?? t('access_error'));
    } finally {
      setAccessBusy(false);
      setRevokingAccess(null);
    }
  }

  async function handleDuplicate(member: StaffMember) {
    try {
      await apiFetch(`/staff/${member.id}/duplicate`, { method: 'POST' });
      toast(t('duplicated'), 'success');
      load();
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    }
  }

  async function handleDelete(member: StaffMember) {
    try {
      await apiFetch(`/staff/${member.id}`, { method: 'DELETE' });
      toast(t('deleted'), 'success');
      if (expandedId === member.id) { setExpandedId(null); setExpandedCenters(null); }
      if (editingId === member.id) setEditingId(null);
      load();
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    }
    setDeleting(null);
  }

  function toggleSort(key: string) {
    if (sortKey === key) setSortDir((d) => d === 'asc' ? 'desc' : 'asc');
    else { setSortKey(key); setSortDir('asc'); }
  }

  // #3932: the shared sortable header (#3697) reads the page's own sort state.
  const listSort: ListSort<string> = { key: sortKey, direction: sortDir };

  function patchForm(patch: Partial<StaffMember>) {
    setForm((f) => ({ ...f, ...patch }));
  }

  function toggleWorkingDay(day: string) {
    const current = (form.working_days ?? '').split(',').filter(Boolean);
    const next = current.includes(day)
      ? current.filter((d) => d !== day)
      : [...current, day];
    patchForm({ working_days: next.join(',') });
  }

  // ---- Inline editor sections ----

  function renderGeneral() {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
        {/* Personal information */}
        <div>
          <p style={subsectionLabelStyle}>{t('subsection_personal')}</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 16 }}>
            <FormRow label={t('label_first_name') + ' *'}>
              <input ref={firstNameRef} style={inputStyle} value={form.first_name ?? ''} onChange={(e) => patchForm({ first_name: e.target.value })} />
            </FormRow>
            <FormRow label={t('label_last_name') + ' *'}>
              <input style={inputStyle} value={form.last_name ?? ''} onChange={(e) => patchForm({ last_name: e.target.value })} />
            </FormRow>
            <FormRow label={t('label_email') + ' *'}>
              <input style={inputStyle} type="email" value={form.email ?? ''} onChange={(e) => patchForm({ email: e.target.value })} />
            </FormRow>
            <FormRow label={t('label_mobile_phone')}>
              <input style={inputStyle} value={form.mobile_phone ?? ''} onChange={(e) => patchForm({ mobile_phone: e.target.value || null })} />
            </FormRow>
            <FormRow label={t('label_date_of_birth')}>
              <input style={inputStyle} type="date" value={form.date_of_birth ?? ''} onChange={(e) => patchForm({ date_of_birth: e.target.value || null })} />
            </FormRow>
            <FormRow label={t('label_national_id')}>
              <input style={inputStyle} value={form.national_id ?? ''} onChange={(e) => patchForm({ national_id: e.target.value || null })} />
            </FormRow>
          </div>
        </div>

        {/* Contact information */}
        <div>
          <p style={subsectionLabelStyle}>{t('subsection_contact')}</p>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 16 }}>
            <FormRow label={t('label_company_email')}>
              <input style={inputStyle} type="email" value={form.company_email ?? ''} onChange={(e) => patchForm({ company_email: e.target.value || null })} />
            </FormRow>
            <FormRow label={t('label_company_phone')}>
              <input style={inputStyle} value={form.company_phone ?? ''} onChange={(e) => patchForm({ company_phone: e.target.value || null })} />
            </FormRow>
            <FormRow label={t('label_personal_phone')}>
              <input style={inputStyle} value={form.personal_phone ?? ''} onChange={(e) => patchForm({ personal_phone: e.target.value || null })} />
            </FormRow>
            <FormRow label={t('label_emergency_contact')}>
              <input style={inputStyle} value={form.emergency_contact ?? ''} onChange={(e) => patchForm({ emergency_contact: e.target.value || null })} />
            </FormRow>
            <FormRow label={t('label_emergency_phone')}>
              <input style={inputStyle} value={form.emergency_phone ?? ''} onChange={(e) => patchForm({ emergency_phone: e.target.value || null })} />
            </FormRow>
          </div>
        </div>

        {/* Profile */}
        <div>
          <p style={subsectionLabelStyle}>{t('subsection_profile')}</p>
          <div style={{ color: '#555', fontSize: 14 }}>
            <p style={{ margin: '0 0 8px 0' }}><strong>{t('label_profiles')}:</strong> {profilesLabel(form)}</p>
            <p style={{ margin: 0, color: '#888', fontSize: 13 }}>{t('permissions_note')}</p>
          </div>
        </div>
      </div>
    );
  }

  function renderEmployment() {
    return (
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 16 }}>
        {/* #4060: a staff member holds one or more profiles; their access is the union. */}
        <FormRow label={t('label_profiles') + ' *'}>
          <div role="group" aria-label={t('label_profiles')} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {PROFILES.map((p) => {
              const selected = staffProfilesOf(form);
              const checked = selected.includes(p);
              return (
                <label key={p} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    value={p}
                    checked={checked}
                    onChange={(e) => {
                      const next = toggleStaffProfile(selected, p, e.target.checked);
                      patchForm({ profiles: next, profile: next[0] ?? '' });
                    }}
                  />
                  {profileLabel(p)}
                </label>
              );
            })}
          </div>
          {staffProfilesOf(form).some((p) => PROFILE_ROLE_MAP[p]) && (
            <div style={{ fontSize: 12, color: '#888', marginTop: 4 }}>
              {t('access_role_hint', {
                role: staffProfilesOf(form).filter((p) => PROFILE_ROLE_MAP[p]).map((p) => t(`role_${PROFILE_ROLE_MAP[p]}` as any)).join(', '),
              })}
            </div>
          )}
        </FormRow>
        <FormRow label={t('label_employment_status')}>
          <select style={selectStyle} value={form.employment_status ?? 'active'} onChange={(e) => patchForm({ employment_status: e.target.value as any })}>
            {EMPLOYMENT_STATUSES.map((s) => <option key={s} value={s}>{t(`employment_status_${s}`)}</option>)}
          </select>
        </FormRow>
        <FormRow label={t('label_current_status')}>
          <select style={selectStyle} value={form.current_status ?? 'available'} onChange={(e) => patchForm({ current_status: e.target.value })}>
            {CURRENT_STATUSES.map((s) => <option key={s} value={s}>{t(`current_status_${s}`)}</option>)}
          </select>
        </FormRow>
        <FormRow label={t('label_hire_date') + ' *'}>
          <input style={inputStyle} type="date" value={form.hire_date ?? ''} onChange={(e) => patchForm({ hire_date: e.target.value })} />
        </FormRow>
        <FormRow label={t('label_contract_end_date')}>
          <input style={inputStyle} type="date" value={form.contract_end_date ?? ''} onChange={(e) => patchForm({ contract_end_date: e.target.value || null })} />
        </FormRow>
        <FormRow label={t('label_termination_date')}>
          <input style={inputStyle} type="date" value={form.termination_date ?? ''} onChange={(e) => patchForm({ termination_date: e.target.value || null })} />
        </FormRow>
        <FormRow label={t('label_employee_number')}>
          <input style={inputStyle} value={form.employee_number ?? ''} onChange={(e) => patchForm({ employee_number: e.target.value || null })} />
        </FormRow>
      </div>
    );
  }


  function renderSchedule() {
    const selectedDays = (form.working_days ?? '').split(',').filter(Boolean);
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
        <FormRow label={t('label_working_days')}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {WEEKDAYS.map((day) => {
              const active = selectedDays.includes(day);
              return (
                <button
                  key={day}
                  onClick={() => toggleWorkingDay(day)}
                  style={{
                    padding: '5px 12px',
                    borderRadius: 20,
                    border: active ? '2px solid #4c6ef5' : '2px solid #d0d0d8',
                    background: active ? '#e0e7ff' : '#fff',
                    color: active ? '#4c6ef5' : '#555',
                    fontWeight: 600,
                    fontSize: 13,
                    cursor: 'pointer',
                  }}
                >
                  {day}
                </button>
              );
            })}
          </div>
        </FormRow>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 16 }}>
          <FormRow label={t('label_work_start_time')}>
            <input style={inputStyle} type="time" value={form.work_start_time ?? ''} onChange={(e) => patchForm({ work_start_time: e.target.value || null })} />
          </FormRow>
          <FormRow label={t('label_work_end_time')}>
            <input style={inputStyle} type="time" value={form.work_end_time ?? ''} onChange={(e) => patchForm({ work_end_time: e.target.value || null })} />
          </FormRow>
          <FormRow label={t('label_break_duration')}>
            <input style={inputStyle} type="number" min={0} step={5} value={form.break_duration_minutes ?? ''} onChange={(e) => patchForm({ break_duration_minutes: e.target.value ? Number(e.target.value) : null })} placeholder="minutes" />
          </FormRow>
        </div>
      </div>
    );
  }


  function renderCenters() {
    return (
      <div>
        <p style={subsectionLabelStyle}>{t('subsection_centers')}</p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 360 }}>
          <FormRow label={t('label_assigned_centers')}>
            <CenterScopePicker
              selection={locationSel}
              onChange={changeLocations}
              centers={centers}
              testIdPrefix="staff-location"
              labels={{
                allCenters: t('location_all_centers'), specificCenters: t('location_specific_centers'),
                online: t('location_online'),
              }}
            />
          </FormRow>
          <FormRow label={t('label_default_center')}>
            <select style={selectStyle} value={defaultCenterId ?? ''} disabled={staffSpecificCenterIds(locationSel).length === 0} onChange={(e) => setDefaultCenterId(e.target.value ? Number(e.target.value) : null)}>
              <option value="">{t('default_center_none')}</option>
              {centers.filter((c) => staffSpecificCenterIds(locationSel).includes(c.id)).map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </FormRow>
        </div>
      </div>
    );
  }

  function renderNotes() {
    return (
      <FormRow label={t('label_notes')}>
        <textarea
          style={{ ...inputStyle, minHeight: 100, resize: 'vertical' }}
          value={form.notes ?? ''}
          onChange={(e) => patchForm({ notes: e.target.value || null })}
          placeholder={t('notes_placeholder')}
        />
      </FormRow>
    );
  }

  function clerkStatusLabel(status: ClerkStatus['status']): string {
    switch (status) {
      case 'not_enrolled': return t('clerk_not_enrolled');
      case 'invited': return t('clerk_invited');
      case 'active': return t('clerk_active');
      case 'suspended': return t('clerk_suspended');
      case 'error': return t('clerk_error');
    }
  }

  // #4015: the login state is a status chip like every other status, so it takes the
  // shared StatusBadge palette (active green, suspended red, invited blue, the rest grey).
  function clerkStatusBadge(status: ClerkStatus['status']) {
    return <StatusBadge status={status} label={clerkStatusLabel(status)} />;
  }

  function renderClerk() {
    const field = (label: string, value: React.ReactNode) => (
      <div style={{ marginBottom: 12 }}>
        <div style={{ fontSize: 12, color: '#888', marginBottom: 2 }}>{label}</div>
        <div style={{ fontSize: 14 }}>{value}</div>
      </div>
    );
    if (clerkLoading) {
      return <p style={{ fontSize: 14, color: '#888' }}>{t('clerk_loading')}</p>;
    }
    if (!clerkStatus) {
      return <p style={{ fontSize: 14, color: '#888' }}>{t('clerk_loading')}</p>;
    }
    // #3953: the section states the login; Invite / Resend Invite / Revoke access are the
    // row's ⋮ menu actions.
    return (
      <div>
        {field(t('clerk_status_label'), clerkStatusBadge(clerkStatus.status))}
        {clerkStatus.userId && field(t('clerk_user_id_label'), <span style={{ fontFamily: 'monospace', fontSize: 13 }}>{clerkStatus.userId}</span>)}
        <p style={{ fontSize: 12, color: '#888', margin: 0 }}>{t('access_note')}</p>
      </div>
    );
  }

  // ---- Read-only expanded view (#798) ----
  //
  // Expanding a card shows the whole Staff record and nothing writable: no
  // input, select, textarea, checkbox, Save, Cancel or Edit affordance lives
  // below this comment. Editing is ⋮ → Edit, which renders renderInlineEditor().

  function ReadRow({ label, value, multiline = false }: { label: string; value: string; multiline?: boolean }) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
        <div style={{ fontSize: 12, color: '#888', fontWeight: 500 }}>{label}</div>
        <div style={multiline
          ? { fontSize: 14, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }
          : { fontSize: 14, overflowWrap: 'anywhere' }}>{value}</div>
      </div>
    );
  }

  /** #3739: All centers / the specific centers, then Online, as one line; null when none. */
  function locationText(member: StaffMember, assignments: { name: string }[]): string | null {
    const labels = staffLocationLabels(member.all_centers, member.online_access, assignments);
    if (labels.length === 0) return null;
    return labels.map((l) => (l.key === 'center' ? l.name : t(l.key === 'all_centers' ? 'location_all_centers' : 'location_online'))).join(', ');
  }

  /** Assigned Centers + Default Center. A staff member is allowed zero centers (#440). */
  function renderReadOnlyCenters(member: StaffMember) {
    const assignments = expandedCenters;
    const defaultCenter = assignments?.find((c) => c.is_default) ?? null;
    return (
      <div>
        <p style={subsectionLabelStyle}>{t('subsection_centers')}</p>
        {assignments === null ? (
          <p style={{ fontSize: 14, color: '#888', margin: 0 }}>{t('loading')}</p>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 16 }}>
            <ReadRow
              label={t('label_assigned_centers')}
              value={locationText(member, assignments) ?? t('centers_none')}
            />
            <ReadRow label={t('label_default_center')} value={defaultCenter?.name ?? EMPTY_VALUE} />
          </div>
        )}
      </div>
    );
  }

  /** App access state only — the invite/resend/revoke actions stay in the Edit form. */
  function renderReadOnlyClerk(member: StaffMember) {
    if (clerkLoading || !clerkStatus) {
      return <p style={{ fontSize: 14, color: '#888', margin: 0 }}>{t('clerk_loading')}</p>;
    }
    return (
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 16 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0 }}>
          <div style={{ fontSize: 12, color: '#888', fontWeight: 500 }}>{t('clerk_status_label')}</div>
          <div style={{ fontSize: 14 }}>{clerkStatusBadge(clerkStatus.status)}</div>
        </div>
        <ReadRow label={t('clerk_user_id_label')} value={clerkStatus.userId ?? EMPTY_VALUE} />
      </div>
    );
  }

  /** One read-only section of `STAFF_PROFILE_SECTIONS`, by its title key. */
  function renderReadOnlySection(member: StaffMember, titleKey: string) {
    const section = STAFF_PROFILE_SECTIONS.find((s) => s.titleKey === titleKey);
    if (!section) return null;
    // #4781: a field the API did not give this reader is not drawn (nor a section left with none).
    const fields = section.fields.filter((field) => field.key in member);
    if (fields.length === 0) return null;
    return (
      <div>
        <p style={subsectionLabelStyle}>{t(section.titleKey as any)}</p>
        <div style={section.layout === 'grid'
          ? { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 16 }
          : { display: 'flex', flexDirection: 'column', gap: 16 }}>
          {fields.map((field) => (
            <ReadRow
              key={field.key}
              label={t(field.labelKey as any)}
              value={formatStaffField(member, field, (key) => t(key as any), gymFmt)}
              multiline={field.format === 'multiline'}
            />
          ))}
        </div>
      </div>
    );
  }

  /**
   * #4487: the read-only view carries what the Edit form carries, in its
   * order — Personal, Contact, Profile, Employment, Media, Centers, Schedule,
   * Notes, App access — with the profile image drawn as a value.
   */
  function renderReadOnlyProfile(member: StaffMember) {
    return (
      <div style={{ borderTop: '1px solid #e8e8ed', padding: 20 }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
          {renderReadOnlySection(member, 'subsection_personal')}
          {renderReadOnlySection(member, 'subsection_contact')}

          <div>
            <p style={subsectionLabelStyle}>{t('subsection_profile')}</p>
            <div style={{ color: '#555', fontSize: 14 }}>
              <p style={{ margin: '0 0 8px 0' }}><strong>{t('label_profiles')}:</strong> {profilesLabel(member)}</p>
              <p style={{ margin: 0, color: '#888', fontSize: 13 }}>{t('permissions_note')}</p>
            </div>
          </div>

          <StaffAssignedMembers staffId={member.id} labelStyle={subsectionLabelStyle} />

          {renderReadOnlySection(member, 'section_employment')}

          <div>
            <p style={subsectionLabelStyle}>{t('section_media')}</p>
            <MemberImagePreview
              src={memberImagePreviewSrc(member.image_url, member.modified_at)}
              emptyLabel={t('image_none')}
              openLabel={t('image_open')}
              onOpen={() => setImagePreview(member)}
            />
          </div>

          {renderReadOnlyCenters(member)}
          {renderReadOnlySection(member, 'section_schedule')}
          {renderReadOnlySection(member, 'section_notes')}

          <div>
            <p style={subsectionLabelStyle}>{t('section_clerk')}</p>
            {renderReadOnlyClerk(member)}
            <p style={{ fontSize: 12, color: '#888', margin: '12px 0 0' }}>{t('access_note')}</p>
          </div>
        </div>
      </div>
    );
  }

  /** The image routes answer the staff row: take the image fields, keep the rest of the list row. */
  function applyImageChange(next: unknown) {
    const row = next as Partial<StaffMember> & { id: number };
    setRows((list) => list.map((r) => (r.id === row.id
      ? { ...r, image_url: row.image_url ?? null, image_thumbnail_url: row.image_thumbnail_url ?? null, modified_at: row.modified_at ?? r.modified_at }
      : r)));
  }

  function renderMedia() {
    const editing = rows.find((r) => r.id === editingId);
    return (
      <div>
        <p style={subsectionLabelStyle}>{t('section_media')}</p>
        {editing ? (
          <MemberImageField
            target={{
              kind: 'immediate',
              memberId: editing.id,
              basePath: '/staff',
              imageUrl: editing.image_url ?? null,
              stamp: editing.modified_at,
              onChanged: applyImageChange,
            }}
            disabled={!canWrite}
            disabledTitle={readOnlyTitle}
            label={(key) => t(key as any)}
            onOpen={() => setImagePreview(editing)}
          />
        ) : (
          <p style={{ color: '#888', fontSize: 13, margin: 0 }}>{t('image_save_first')}</p>
        )}
      </div>
    );
  }

  function renderInlineEditor() {
    return (
      <div style={{ borderTop: '1px solid #e8e8ed', padding: 20 }}>
        {/* All sections consolidated into a single continuous scrolling view (#440) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
          {renderGeneral()}

          <div>
            <p style={subsectionLabelStyle}>{t('section_employment')}</p>
            {renderEmployment()}
          </div>

          {renderMedia()}

          {renderCenters()}

          <div>
            <p style={subsectionLabelStyle}>{t('section_schedule')}</p>
            {renderSchedule()}
          </div>

          <div>
            <p style={subsectionLabelStyle}>{t('section_notes')}</p>
            {renderNotes()}
          </div>

          {editingId !== 'new' && (
            <div>
              <p style={subsectionLabelStyle}>{t('section_clerk')}</p>
              {renderClerk()}
            </div>
          )}
        </div>

        {/* Error + actions */}
        {formError && <p style={{ color: '#c0392b', fontSize: 13, marginTop: 16 }}>{formError}</p>}
        {/*
          * #1028: the shared left-aligned form row, in the app's own
          * `Cancel` → `Save` order — this form was the one that read
          * `[Save] [Cancel]`.
          */}
        <div style={{ ...inlineActionsRowStyle, marginTop: 20 }}>
          <button onClick={cancelEdit} style={secondaryBtnSmall}>{t('cancel')}</button>
          <button onClick={handleSave} disabled={!canWrite || saving} title={readOnlyTitle} style={readOnlyStyle(primaryBtnStyle(), !canWrite)}>
            {saving ? t('saving') : t('save')}
          </button>
          {/* #3953: the first invitation, offered once the new record is saved and until it is sent. */}
          {editingId === 'new' && created && showFirstInvite(created) && (
            <button
              type="button"
              onClick={() => setInviting({ member: created, resend: false })}
              disabled={!canWrite || saving || accessBusy}
              title={readOnlyTitle}
              style={readOnlyStyle(primaryBtnStyle(), !canWrite)}
            >
              {t('access_send_invite')}
            </button>
          )}
        </div>
        {editingId === 'new' && created && (
          <p style={{ fontSize: 12, color: '#888', margin: '10px 0 0' }}>
            {t(created.inviteSent ? 'access_created_invite_sent' : 'access_created_invite_hint', { email: created.email })}
            {!created.inviteSent && invitedElsewhere(form.email, created.email) && <> {t('access_unsaved_email')}</>}
          </p>
        )}
      </div>
    );
  }

  function renderMemberRow(member: StaffMember) {
    const isExpanded = expandedId === member.id;
    const isEditing = editingId === member.id;

    // #798: Edit lives here and nowhere else — the expanded row adds no Edit
    // affordance of any kind.
    const menuItems: ContextMenuItem[] = [
      { kind: 'edit' as const, label: t('action_edit'), onClick: () => startEdit(member), disabled: !canWrite, title: readOnlyTitle },
      { kind: 'details' as const, label: t('action_details'), onClick: () => setDetailsMember(member) },
      { label: t('action_duplicate'), onClick: () => handleDuplicate(member), disabled: !canWrite, title: readOnlyTitle },
    ];
    // #3953: App Access actions, from the login state read when the menu opens.
    const access = staffAccessMenu(initialStaffAccessState(member, accessReads[member.id]));
    for (const action of access.actions) {
      menuItems.push({
        label: t(STAFF_ACCESS_ACTION_LABEL_KEYS[action] as any),
        onClick: action === 'revoke'
          ? () => setRevokingAccess(member)
          : () => setInviting({ member, resend: action === 'resend', invitedEmail: accessReads[member.id]?.invited_email ?? null }),
        disabled: !canWrite || accessBusy,
        title: readOnlyTitle,
        ...(action === 'revoke' ? { danger: true } : {}),
      });
    }
    if (access.noticeKey) menuItems.push({ label: t(access.noticeKey as any), onClick: () => {}, disabled: true });
    if (member.employment_status === 'active') {
      menuItems.push({ label: t('action_deactivate'), onClick: () => setDeactivating(member), disabled: !canWrite, title: readOnlyTitle });
    }
    menuItems.push({ kind: 'delete' as const, label: t('action_delete'), onClick: () => setDeleting(member), danger: true, disabled: !canWrite, title: readOnlyTitle });

    return (
      <div key={member.id} id={`staff-row-${member.id}`} style={{ ...cardSurfaceStyle, marginBottom: view === 'cards' ? 0 : 10, overflow: 'hidden' }}>
        {view === 'cards' ? (
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {member.image_url && (
              <CardSquareImage src={member.image_url} alt={`${member.first_name} ${member.last_name}`} version={member.modified_at} placeholder={null} />
            )}
            <div
              style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 8, cursor: isEditing ? 'default' : 'pointer' }}
              onClick={() => { if (!isEditing) openExpand(member); }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                  <div style={{ fontWeight: 600, fontSize: 16 }}>{member.first_name} {member.last_name}</div>
                  {member.employee_number && <div style={{ fontSize: 12, color: '#888' }}>{member.employee_number}</div>}
                </div>
                <div onClick={(e) => e.stopPropagation()}>
                  <ContextMenu items={menuItems} onOpen={() => readAccess(member)} />
                </div>
              </div>
              <div style={{ fontSize: 13, color: '#555' }}>{profilesLabel(member)}</div>
              {showPersonal && <div style={{ fontSize: 13, color: '#555', display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span>{member.hire_date ? formatGymDateOnly(String(member.hire_date), gymFmt) : '—'}</span>
                {contractBadge(member, t)}
              </div>}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {showPersonal && <StatusBadge status={member.employment_status} label={t(`employment_status_${member.employment_status}`)} />}
                <StatusBadge status={member.current_status === 'available' ? 'active' : 'paused'} label={t(`current_status_${member.current_status}`)} />
              </div>
            </div>
          </div>
        ) : (
        <div
          className={LIST_GRID_ROW_CLASS}
          style={{ ...listRowStyle(isEditing), ...listGrid }}
          onClick={() => { if (!isEditing) openExpand(member); }}
        >
          {/* Avatar */}
          {/* #4487: a stored image opens the shared profile-image modal. */}
          <div className={CELL_CLASS.avatar}>
            {member.image_url ? (
              <button
                type="button"
                aria-label={t('image_open')}
                title={t('image_open')}
                onClick={(e) => { e.stopPropagation(); setImagePreview(member); }}
                style={{ border: 'none', background: 'none', padding: 0, cursor: 'zoom-in', borderRadius: '50%', lineHeight: 0 }}
              >
                {avatar(member)}
              </button>
            ) : avatar(member)}
          </div>

          {/* Name */}
          <div className={CELL_CLASS.name} title={`${member.first_name} ${member.last_name}`} style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 600, fontSize: 15, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {member.first_name} {member.last_name}
            </div>
            {member.employee_number && (
              <div style={{ fontSize: 12, color: '#888' }}>{member.employee_number}</div>
            )}
          </div>

          {/* Hire date */}
          {showPersonal && <div className={CELL_CLASS.hire_date} style={{ fontSize: 13, color: '#555' }}>
            {member.hire_date ? formatGymDateOnly(String(member.hire_date), gymFmt) : '—'}
          </div>}

          {/* Contract end */}
          {showPersonal && <div className={CELL_CLASS.contract_end} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, minWidth: 0 }}>
            {member.contract_end_date && formatGymDateOnly(String(member.contract_end_date), gymFmt)}
            {contractBadge(member, t)}
          </div>}

          {/* Profile badge */}
          <div className={CELL_CLASS.profile} style={{ minWidth: 0, display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            {staffProfilesOf(member).map((p) => (
              <span key={p} style={{ background: '#f0f4ff', color: '#4c6ef5', borderRadius: 999, padding: '3px 10px', fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>
                {profileLabel(p)}
              </span>
            ))}
          </div>

          {/* Employment status */}
          {showPersonal && <div className={CELL_CLASS.employment}>
            <StatusBadge status={member.employment_status} label={t(`employment_status_${member.employment_status}`)} />
          </div>}

          {/* Current status */}
          <div className={CELL_CLASS.current_status}>
            <StatusBadge status={member.current_status === 'available' ? 'active' : 'paused'} label={t(`current_status_${member.current_status}`)} />
          </div>

          {/* Expand chevron */}
          <span className={CELL_CLASS.expand} style={{ fontSize: 14, color: '#aaa', transform: isExpanded || isEditing ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}>▾</span>

          {/* Context menu */}
          <div className={CELL_CLASS.actions} onClick={(e) => e.stopPropagation()}>
            <ContextMenu items={menuItems} onOpen={() => readAccess(member)} />
          </div>
        </div>
        )}

        {isEditing ? renderInlineEditor() : isExpanded ? renderReadOnlyProfile(member) : null}
      </div>
    );
  }

  function renderNewRow() {
    return (
      <div style={{ ...cardSurfaceStyle, border: '2px solid #4c6ef5', marginBottom: 10, overflow: 'hidden' }}>
        <div style={{ padding: '12px 16px', fontWeight: 600, fontSize: 15, color: '#4c6ef5' }}>
          {t('new_member_title')}
        </div>
        {renderInlineEditor()}
      </div>
    );
  }

  function renderDetailsModal(member: StaffMember) {
    const field = (label: string, value: string | number | null | undefined) => (
      <div style={{ marginBottom: 12 }}>
        <div style={{ fontSize: 12, color: '#888', marginBottom: 2 }}>{label}</div>
        <div style={{ fontSize: 14 }}>{value ?? '—'}</div>
      </div>
    );
    return (
      <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
        onClick={() => setDetailsMember(null)}>
        <div style={{ background: '#fff', borderRadius: 12, padding: 32, maxWidth: 520, width: '90%', maxHeight: '85vh', overflowY: 'auto' }}
          onClick={(e) => e.stopPropagation()}>
          <h2 style={{ margin: '0 0 24px 0' }}>{t('details_title')}</h2>
          <hr style={{ border: 'none', borderTop: '1px solid #e8e8ed', marginBottom: 20 }} />
          {field(t('label_first_name'), member.first_name)}
          {field(t('label_last_name'), member.last_name)}
          {field(t('label_profiles'), profilesLabel(member))}
          {showPersonal && field(t('label_employment_status'), t(`employment_status_${member.employment_status}`))}
          {field(t('label_current_status'), t(`current_status_${member.current_status}`))}
          {showPersonal && field(t('label_hire_date'), member.hire_date)}
          {showPersonal && field(t('label_contract_end_date'), member.contract_end_date || t(CONTRACT_OPEN_ENDED_KEY))}
          {showPersonal && field(t('label_termination_date'), member.termination_date)}
          {field(t('label_centers'), locationText(member, detailsCenters.map((c) => (
            c.is_default ? { name: `${c.name} (${t('default_center_badge')})` } : c))))}
          {showPersonal && field(t('label_employee_number'), member.employee_number)}
          <hr style={{ border: 'none', borderTop: '1px solid #e8e8ed', margin: '20px 0' }} />
          {field(t('label_company_email'), member.company_email)}
          {field(t('label_company_phone'), member.company_phone)}
          {showPersonal && field(t('label_personal_phone'), member.personal_phone)}
          <hr style={{ border: 'none', borderTop: '1px solid #e8e8ed', margin: '20px 0' }} />
          {field(t('label_created_at'), member.created_at ? formatGymDateTime(member.created_at, gymFmt) : null)}
          {field(t('label_updated_at'), member.modified_at ? formatGymDateTime(member.modified_at, gymFmt) : null)}
          <div style={{ marginTop: 24, display: 'flex', gap: 8 }}>
            <ViewAuditLogButton entityType="staff" entityId={member.id} onNavigate={() => setDetailsMember(null)} />
            <button onClick={() => setDetailsMember(null)} style={secondaryBtnStyle}>{t('close')}</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20, flexWrap: 'wrap', gap: 12 }}>
        <h1 style={{ margin: 0 }}>{t('title')}</h1>
        <button onClick={openNew} disabled={!canWrite} title={readOnlyTitle} style={readOnlyStyle(primaryBtnStyle(), !canWrite)}>{t('add')}</button>
      </div>
      <NavPageTabs page="staff" active="staff" />

      {/* #3932: the Nutrition Plan Templates filter bar — the same four
          filters, labelled, in the shared filter controls. */}
      <FilterBar>
        <FilterField label={t('filter_search')} htmlFor="staff-search">
          <input
            id="staff-search"
            type="search"
            style={{ ...filterControlStyle, minWidth: 220 }}
            placeholder={t('search_placeholder')}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
        </FilterField>
        <FilterField label={t('col_profile')} htmlFor="staff-profile">
          <select id="staff-profile" style={filterControlStyle} value={profileFilter} onChange={(e) => setProfileFilter(e.target.value)}>
            <option value="">{t('filter_profile_all')}</option>
            {PROFILES.map((p) => <option key={p} value={p}>{profileLabel(p)}</option>)}
          </select>
        </FilterField>
        {showPersonal && <FilterField label={t('col_employment')} htmlFor="staff-employment">
          <select id="staff-employment" style={filterControlStyle} value={empStatusFilter} onChange={(e) => setEmpStatusFilter(e.target.value)}>
            <option value="">{t('filter_emp_status_all')}</option>
            {EMPLOYMENT_STATUSES.map((s) => <option key={s} value={s}>{t(`employment_status_${s}`)}</option>)}
          </select>
        </FilterField>}
        <FilterField label={t('col_current_status')} htmlFor="staff-current-status">
          <select id="staff-current-status" style={filterControlStyle} value={currentStatusFilter} onChange={(e) => setCurrentStatusFilter(e.target.value)}>
            <option value="">{t('filter_cur_status_all')}</option>
            {CURRENT_STATUSES.map((s) => <option key={s} value={s}>{t(`current_status_${s}`)}</option>)}
          </select>
        </FilterField>
        {/* #2262: the Cards | List toggle, aligned to the right of the toolbar. */}
        <div style={{ marginLeft: 'auto' }}>
          <ExerciseViewToggle value={view} onChange={setView} />
        </div>
      </FilterBar>

      {view === 'cards' ? (
        <>
          {editingId === 'new' && renderNewRow()}
          {loading ? (
            <p style={{ color: '#888' }}>{t('loading')}</p>
          ) : rows.length === 0 ? (
            <p style={{ color: '#888' }}>{t('empty')}</p>
          ) : (
            <CardGrid>{rows.map((m) => renderMemberRow(m))}</CardGrid>
          )}
        </>
      ) : (<>

      {/* The header band and the cards share LIST_GRID_COLUMNS and scroll
          together, so they cannot fall out of line, and a narrow viewport
          scrolls the list instead of the page (#1011). */}
      <div className={listScrollerClass('collapse')} style={{ overflowX: 'auto' }}>
        <div className={LIST_MIN_WIDTH_CLASS} style={{ minWidth: LIST_MIN_WIDTH }}>
          {/* Column headers */}
          <div className={LIST_GRID_ROW_CLASS} style={{ ...colHeaderStyle, ...listGrid }}>
            {listColumns.map((col) => (
              <div
                key={col.key}
                className={CELL_CLASS[col.key]}
                role="columnheader"
                aria-sort={headerAriaSort(listSort, col.sortKey)}
              >
                {col.labelKey
                  ? <SortableHeaderLabel label={t(col.labelKey)} sortKey={col.sortKey} sort={listSort} onSort={toggleSort} />
                  : null}
              </div>
            ))}
          </div>

          {/* New row */}
          {editingId === 'new' && renderNewRow()}

          {/* Rows */}
          {loading ? (
            <p style={{ color: '#888' }}>{t('loading')}</p>
          ) : rows.length === 0 ? (
            <p style={{ color: '#888' }}>{t('empty')}</p>
          ) : (
            rows.map((m) => renderMemberRow(m))
          )}
        </div>
      </div>

      </>)}

      {/* Details modal */}
      {detailsMember && renderDetailsModal(detailsMember)}

      {/* #4487: the profile image at full size (1080 x 1080), from every entry point. */}
      <ProfessionalServiceImageModal
        target={imagePreview ? {
          name: `${imagePreview.first_name} ${imagePreview.last_name}`,
          imageUrl: imagePreview.image_url,
          description: null,
          version: imagePreview.modified_at,
        } : null}
        onClose={() => setImagePreview(null)}
        closeLabel={t('close')}
        noImageLabel={t('image_none')}
      />

      {/* Deactivate confirm */}
      <ConfirmDialog
        open={!!deactivating}
        message={deactivating ? t('confirm_deactivate_msg', { name: `${deactivating.first_name} ${deactivating.last_name}` }) : ''}
        confirmLabel={t('action_deactivate')}
        cancelLabel={t('cancel')}
        onConfirm={() => deactivating && handleDeactivate(deactivating)}
        onCancel={() => setDeactivating(null)}
      />

      {/* #3858: Invite / Resend Invite confirmation, naming the exact destination */}
      <ConfirmDialog
        open={!!inviting}
        tone="primary"
        title={inviting ? t(inviting.resend ? 'access_resend' : 'access_invite') : undefined}
        message={inviting ? t(inviting.resend ? 'access_resend_confirm' : 'access_invite_confirm', { name: `${inviting.member.first_name} ${inviting.member.last_name}` }) : ''}
        details={inviting ? (
          <div>
            <div style={{ fontSize: 12, color: '#888', marginBottom: 2 }}>{t('access_destination_label')}</div>
            <div style={{ fontSize: 15, fontWeight: 600, wordBreak: 'break-all' }}>{inviting.member.email}</div>
            {inviting.resend && invitedElsewhere(inviting.invitedEmail, inviting.member.email) && (
              <p style={{ fontSize: 13, color: alertTextColor, margin: '8px 0 0' }}>
                {t('access_resend_email_changed', { previous: inviting.invitedEmail ?? '' })}
              </p>
            )}
          </div>
        ) : undefined}
        confirmLabel={inviting ? t(inviting.resend ? 'access_resend' : 'access_invite') : undefined}
        cancelLabel={t('cancel')}
        busy={accessBusy}
        onConfirm={() => inviting && handleGrantAccess(inviting.member)}
        onCancel={() => setInviting(null)}
      />

      {/* Revoke app access confirm */}
      <ConfirmDialog
        open={!!revokingAccess}
        message={revokingAccess ? t('access_revoke_confirm', { name: `${revokingAccess.first_name} ${revokingAccess.last_name}` }) : ''}
        confirmLabel={t('access_revoke')}
        cancelLabel={t('cancel')}
        busy={accessBusy}
        onConfirm={() => revokingAccess && handleRevokeAccess(revokingAccess)}
        onCancel={() => setRevokingAccess(null)}
      />

      {/* Delete confirm */}
      <ConfirmDialog
        open={!!deleting}
        message={deleting ? t('confirm_delete_msg', { name: `${deleting.first_name} ${deleting.last_name}` }) : ''}
        confirmLabel={t('action_delete')}
        cancelLabel={t('cancel')}
        onConfirm={() => deleting && handleDelete(deleting)}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
