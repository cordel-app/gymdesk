'use client';

import { useEffect, useId, useRef, useState, useCallback } from 'react';
import { useSearchParams, useRouter, usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { MEMBER_PLAN_STATUS_FILTER_VALUES, memberPlanStatusLabelKey } from '@/lib/memberPlanStatus';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { canAccessModule, canWriteFeature, canWriteModule, gymRoles } from '@/config/permissions';
import { useCenter, type CenterOption } from '@/context/CenterContext';
import { useToast } from '@/components/Toast';
import { StatusBadge } from '@/components/StatusBadge';
import { StatusFilter } from '@/components/StatusFilter';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import {
  LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS, LIST_PADDING_X, type ListGridColumn, listCellClasses,
  listCellStyle, listExpandedStyle, listHeaderCellStyle, listHeaderRowStyle,
  listNameBadgeAccentStyle, listRowDividerStyle, listScrollerClass, listSurfaceStyle,
  listTruncatedCellStyle, listMutedCellTextStyle
} from '@/components/listChrome';
import { primaryBtnStyle, readOnlyStyle } from '@/components/ui';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDateTime } from '@/lib/gymFormat';
import { ContextMenu, ContextMenuItem } from '@/components/ContextMenu';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { MemberExpandedRow } from './MemberExpandedRow';
import { MemberDetailModal } from './MemberDetailModal';
import { MemberProfileModal } from './MemberProfileModal';
import { MemberCommunicationModal } from './MemberCommunicationModal';
import { useFeatureFlags } from '@/context/FeatureFlagsContext';
import { StaffMultiSelect } from '@/components/StaffMultiSelect';
import type { StaffOption } from '@/lib/staffMultiSelect';
import { MemberEditForm, MemberProfileFieldControl, documentIdShowsError } from './MemberEditForm';
import { DefaultPaymentMethodChange } from './MemberDefaultPaymentMethod';
import {
  defaultPaymentMethodConfirmation, defaultPaymentMethodLabel, needsDefaultPaymentMethodConfirmation, optionFor, type DefaultPaymentMethodView,
} from './defaultPaymentMethod';
import { MemberImageField } from '@/components/MemberImageField';
import { MemberAvatar } from '@/components/MemberAvatar';
import {
  emptyMemberEditForm,
  MEMBER_ADD_NAME_FIELDS,
  MEMBER_ADD_PROFILE_FIELDS,
  toMemberEditFormValues,
  toMemberProfileBody,
  hiddenProfileFields,
  type MemberEditFormValues,
  type MemberProfile,
} from './memberProfile';
import {
  memberTabFromParam,
  resolveMemberTab,
  visibleMemberTabs,
  type MemberTabId,
} from './memberTabs';
import { useImpersonation } from '@/context/ImpersonationContext';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { Tabs } from '@/components/Tabs';
import { NavPageTabs } from '@/components/NavPageTabs';
import { validateDocumentId } from '@/lib/documentId';
import { EventLocationRadios } from '@/components/EventLocationRadios';
import { isMemberFieldRequired, missingMemberFields, requiredLabel } from '@/lib/memberRequiredFields';
import { defaultCenterForLocation, defaultCenterRequired, isOnlineMember, memberCreationLocationBody, missingDefaultCenter, type MemberLocationType } from './memberLocation';
import { innerCardStyle, inlineActionsRowStyle, formControlStyle, cardMutedTextStyle, secondaryBtnStyle } from '@/components/formChrome';
import { profileGridStyle, profileFieldLabelStyle, PROFILE_ROW_GAP } from './MemberProfileLayout';
import { INVITATION_ACTION_LABEL_KEYS, initialInvitationState, invitationMenu, type InvitationActionId } from './membersAppInvitation';
import {
  inviteConfirmationKeys, inviteRequestPath, type InviteKind, type PendingInvite,
} from './memberInviteFlow';
import { hasRevokeWarning } from '@/lib/invitationResendWarning';
import { AddPersonalDataButton } from './PersonalDataFields';
import { invitationShowsPersonalData, personalDataNeedsNotice } from './memberPersonalData';
import { MemberAccountLinkDialog } from './MemberAccountLinkDialog';
import { API_MUTATION_EVENT, affectsMemberProducts, type ApiMutationDetail } from '@/lib/apiMutations';
import { tabCountsRequest } from '@/lib/memberTabBadges';

interface Plan {
  id: number;
  name: string;
  base_price: string;
}

// #797: the Profile half of the row is MemberProfile, the one definition the
// read-only PROFILE section and the Edit form both build on.
interface Member extends MemberProfile {
  id: number;
  /** #3832: `physical` or `online`; an Online Member holds no center. */
  location_type?: string | null;
  email: string;
  created_at: string;
  clerk_user_id: string | null;
  invitation_id: string | null;
  account_status: 'active' | 'invited' | 'not_enrolled';
  enrollment_status: string | null;
  payment_status: string | null;
  access_rights?: 'granted' | 'to_be_reviewed' | 'revoked';
  access_rights_stored?: 'granted' | 'revoked';
}

// #4026: the Add form is the whole editable Profile plus the email. #4788: it asks for
// the name and the email, and for the rest once staff open the personal data.
const emptyForm: MemberEditFormValues & { email: string } = { ...emptyMemberEditForm, email: '' };

// #2574: the Normalized Payment Status vocabulary of the latest unsettled Billing Event.
const PAYMENT_STATUSES = ['pending', 'completed', 'failed', 'expired', 'canceled', 'refunded', 'partially_refunded'] as const;
const ACCESS_RIGHTS = ['granted', 'to_be_reviewed', 'revoked'] as const;

// ─── List columns (#928, the #637/#724 column rule) ──────────────────────────
// The column titles and every collapsed row are laid out from this one
// definition, so a long name or a long email can never push a row's values out
// of line with its header. Every track has a deliberate minimum: the name
// cannot take over the viewport, while email has enough room to remain useful.
// When the viewport is narrower than their sum the list scrolls horizontally.
//
// #4469: above that minimum the list fills the content width. A column with a
// `share` is `minmax(width, share·fr)`, so the extra space is handed out in
// proportion to the shares — roughly each column's own width, with the name and
// the email given a little more — and no single column runs away with it. The
// avatar and the actions keep a fixed track, so the ⋮ menu stays the rightmost
// column, flush with the list's right edge.

interface ListColumn extends ListGridColumn {
  /** Column title, a key in the `members` namespace. */
  labelKey: string;
  /** Minimum track width in px (the whole track, for a fixed column). */
  width: number;
  /** #4469: the column's share of the width above the minimum (`fr`); none = fixed. */
  share?: number;
}

// #1011 stage 2: `mobile` says what each column is on a phone, in the one
// vocabulary `listChrome` declares — the Member's name is the row's identity,
// their standing with the gym is the status that rides beside it, and the rest
// are read in the expanded card (`⋮ → Details` carries the email, the Profile
// tab the document). Payment status is the state of a payment request rather
// than of the Member, so it is the one of the two badges that gives way: two
// of them plus the name leave a phone row with nothing legible in it.
const LIST_COLUMNS: ListColumn[] = [
  // #1376: the profile photo, first; it has no title and stays beside the name on a phone.
  { key: 'avatar', labelKey: 'col_name'/* header is blank */, width: 44, mobile: 'keep' },
  { key: 'name', labelKey: 'col_name', width: 240, share: 2.8, mobile: 'name' },
  { key: 'email', labelKey: 'col_email', width: 280, share: 3, mobile: 'secondary' },
  // #4396: the Member's phone, readable without expanding the row.
  { key: 'phone', labelKey: 'col_phone', width: 140, share: 1.4, mobile: 'secondary' },
  { key: 'document', labelKey: 'col_document', width: 150, share: 1.5, mobile: 'secondary' },
  // #4469: immediately before the payment status.
  { key: 'created_at', labelKey: 'col_created_at', width: 170, share: 1.7, mobile: 'secondary' },
  { key: 'payment_status', labelKey: 'col_payment_status', width: 110, share: 1.1, mobile: 'secondary' },
  // #2803: wide enough for the longest plan status ("Cancels at End Date" and
  // its translations), which a 110px track pushed into the next column.
  { key: 'enrollment_status', labelKey: 'col_enrollment_status', width: 220, share: 2.2, mobile: 'keep' },
  // #2550: the Member's access rights, a column rather than a chip by the name.
  { key: 'access_rights', labelKey: 'col_access_rights', width: 110, share: 1.1, mobile: 'secondary' },
  // Wide enough for the longest translated title ("ACCIONES") next to the
  // chevron and the ⋮ menu the cell also holds. Fixed, and last (#4469).
  { key: 'actions', labelKey: 'col_actions', width: 84, mobile: 'actions' },
];

/** The mobile class a column's header cell and its row cells share (#1011). */
const CELL_CLASS = listCellClasses(LIST_COLUMNS);

const LIST_COLUMN_GAP = 10;

const LIST_GRID_COLUMNS = LIST_COLUMNS.map((c) => (
  c.share ? `minmax(${c.width}px, ${c.share}fr)` : `${c.width}px`
)).join(' ');

/** #4781 — the same tracks for a role that does not receive the document number: no column for it. */
const COLUMNS_WITHOUT_DOCUMENT = LIST_COLUMNS.filter((c) => c.key !== 'document');
const GRID_WITHOUT_DOCUMENT: React.CSSProperties = {
  gridTemplateColumns: COLUMNS_WITHOUT_DOCUMENT.map((c) => (
    c.share ? `minmax(${c.width}px, ${c.share}fr)` : `${c.width}px`
  )).join(' '),
};

/** Tracks + gaps + a row's horizontal padding: below this the list scrolls. */
const LIST_MIN_WIDTH =
  LIST_COLUMNS.reduce((sum, c) => sum + c.width, 0)
  + LIST_COLUMN_GAP * (LIST_COLUMNS.length - 1)
  + LIST_PADDING_X * 2;

export default function MembersPage() {
  const t = useTranslations();
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { apiFetch, uploadFetch } = useApiClient();
  const gymFormat = useGymFormatSettings();
  const { activeGymId, activeGym, isSuperadmin, loading: gymLoading } = useGym();
  const { centers } = useCenter();
  const { toast } = useToast();
  const [members, setMembers] = useState<Member[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [centerFilter, setCenterFilter] = useState<string>(searchParams.get('centerId') ?? '');
  const [searchQuery, setSearchQuery] = useState<string>(searchParams.get('q') ?? '');
  const [documentFilter, setDocumentFilter] = useState<string>(searchParams.get('nif_nie_passport') ?? '');
  const [paymentStatusFilter, setPaymentStatusFilter] = useState<string>(searchParams.get('payment_status') ?? '');
  const [enrollmentStatusFilter, setEnrollmentStatusFilter] = useState<string>(searchParams.get('enrollment_status') ?? '');
  // #1367: `welcomed=false` is where the Home dashboard's "Welcome new members" task lands.
  const [welcomedFilter, setWelcomedFilter] = useState<string>(searchParams.get('welcomed') ?? '');
  // #2551: the derived Access Rights value, filtered by the API.
  const [accessRightsFilter, setAccessRightsFilter] = useState<string>(searchParams.get('access_rights') ?? '');
  const [loading, setLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  // #1374 §2: the image picked in the Add modal is held here until the Member
  // exists — the object key needs the id — and uploaded right after the POST.
  const [addImage, setAddImage] = useState<Blob | null>(null);
  // #4788: whether staff accepted the notice, for the form open now (Add or Edit); never stored.
  const [addPersonalData, setAddPersonalData] = useState(false);
  const [editPersonalData, setEditPersonalData] = useState(false);
  // #3954: the invitation waiting for the admin's confirmation of its recipient.
  const [pendingInvite, setPendingInvite] = useState<PendingInvite | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);
  // A file whose post-create upload failed: the Member was created, so the
  // modal closes, and the row opens in Edit mode showing the error and a Retry
  // rather than silently dropping either (§2 "do not silently discard").
  const [imageRetry, setImageRetry] = useState<{ file: Blob; error: string } | null>(null);
  const [form, setForm] = useState(emptyForm);
  // #4026: the Add form's Welcomed checkbox, sent with the creation.
  const [addWelcomed, setAddWelcomed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detailFor, setDetailFor] = useState<Member | null>(null);
  // #4856: the Member whose thumbnail was clicked.
  const [profileFor, setProfileFor] = useState<Member | null>(null);
  const [communicationFor, setCommunicationFor] = useState<Member | null>(null);
  // #961 — the Member card is five parallel tabs. The selected one is the
  // page's state rather than the row's, so it survives a save, an edit and a
  // re-render of the list, and several expanded Members each keep their own.
  const urlMemberId = Number(searchParams.get('member'));
  const [expandedMemberIds, setExpandedMemberIds] = useState<Set<number>>(
    () => new Set(Number.isInteger(urlMemberId) && urlMemberId > 0 ? [urlMemberId] : []),
  );
  const [memberTabs, setMemberTabs] = useState<Record<number, MemberTabId>>(
    () => (Number.isInteger(urlMemberId) && urlMemberId > 0
      ? { [urlMemberId]: memberTabFromParam(searchParams.get('tab')) }
      : {}),
  );

  // #2182 — badge counts per expanded Member, refetched when a card opens and
  // whenever its tab changes (leaving a tab is when its edits become counts).
  // #4682: a card opened by URL is expanded before the active gym is known; the
  // counts wait for it and are asked for once it is.
  const [tabCounts, setTabCounts] = useState<Record<number, Partial<Record<MemberTabId, number>>>>({});
  const countsRequest = tabCountsRequest(activeGymId, expandedMemberIds, memberTabs);
  useEffect(() => {
    let cancelled = false;
    for (const id of countsRequest.memberIds) {
      apiFetch<Partial<Record<MemberTabId, number>>>(`/members/${id}/tab-counts`)
        .then((c) => { if (!cancelled) setTabCounts((prev) => ({ ...prev, [id]: c })); })
        .catch(() => { /* a badge is a courtesy: no count is no badge */ });
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [countsRequest.key]);

  // #3243 — a write that can move the Products badge (a plan, a Product Set,
  // a purchase, a payment) re-reads the open cards' counts, so the badge follows
  // an edit made inside the tab without a page reload.
  const expandedRef = useRef<Iterable<number>>(expandedMemberIds);
  expandedRef.current = expandedMemberIds;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const onMutation = (e: Event) => {
      const detail = (e as CustomEvent<ApiMutationDetail>).detail;
      if (!detail || !affectsMemberProducts(detail.path)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        for (const id of expandedRef.current) {
          apiFetch<Partial<Record<MemberTabId, number>>>(`/members/${id}/tab-counts`)
            .then((c) => setTabCounts((prev) => ({ ...prev, [id]: c })))
            .catch(() => { /* a badge is a courtesy */ });
        }
      }, 300);
    };
    window.addEventListener(API_MUTATION_EVENT, onMutation);
    return () => { window.removeEventListener(API_MUTATION_EVENT, onMutation); if (timer) clearTimeout(timer); };
  }, [apiFetch]);

  const showCenters = centers.length > 1;
  const [defaultCenterId, setDefaultCenterId] = useState<number | null>(null);
  // #3832: the Add Member form's Physical center / Online choice.
  const [addLocation, setAddLocation] = useState<MemberLocationType>('physical');

  // Inline editing (Member is edited on the expanded row, not in a modal — #365)
  const [editingId, setEditingId] = useState<number | null>(null);
  // #4787: the staff assigned to the Member being added or edited, and who can be.
  const [addAssignedStaff, setAddAssignedStaff] = useState<number[]>([]);
  const [editAssignedStaff, setEditAssignedStaff] = useState<number[]>([]);
  const [assignableStaff, setAssignableStaff] = useState<StaffOption[]>([]);
  const assignedStaffLabelId = useId();
  const [editForm, setEditForm] = useState<MemberEditFormValues>(emptyMemberEditForm);
  const [editError, setEditError] = useState<string | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);
  const [editCenterOptions, setEditCenterOptions] = useState<CenterOption[]>([]);
  const [editDefaultCenterId, setEditDefaultCenterId] = useState<number | null>(null);
  // #3497: the persisted Default Payment Method (as the server reports it) and the selection.
  const [editPaymentMethodView, setEditPaymentMethodView] = useState<DefaultPaymentMethodView | null>(null);
  const [editPaymentMethod, setEditPaymentMethod] = useState<string | null>(null);
  const [paymentMethodConfirmOpen, setPaymentMethodConfirmOpen] = useState(false);
  // #797: a saved edit may have changed the Member's centers, and the read-only
  // PROFILE section below reads those from the API rather than from this row.
  // Bumping this is how that section re-reads them without remounting (and
  // re-fetching) every other section of the expanded row. It is page-wide, so
  // any other row left expanded repeats its own one-row centers read too —
  // cheaper than threading the edited id through every render.
  const [profileVersion, setProfileVersion] = useState(0);
  // #1326: bumped by invite / re-invite / revoke so an open row re-reads its Clerk status.
  const [accountVersion, setAccountVersion] = useState(0);
  // #2680: each Member's Members App invitation state as Clerk reports it, read when the
  // ⋮ menu opens (`null` = the read failed). The menu offers invitation actions from it,
  // never from the row's stored invitation_id alone.
  const [invitationReads, setInvitationReads] = useState<Record<number, { invitation_state?: string; account_link_created_at?: string | null } | null>>({});
  // #3859: the Member a Clerk account link is being created for (current email re-read).
  const [accountLinkFor, setAccountLinkFor] = useState<{ id: number; name: string; email: string; again: boolean } | null>(null);

  function readInvitationState(m: Member) {
    if (m.clerk_user_id) return;
    setInvitationReads((prev) => { const next = { ...prev }; delete next[m.id]; return next; });
    apiFetch<{ invitation_state?: string; account_link_created_at?: string | null }>(`/members/${m.id}/clerk-status`)
      .then((r) => setInvitationReads((prev) => ({ ...prev, [m.id]: r })))
      .catch(() => setInvitationReads((prev) => ({ ...prev, [m.id]: null })));
  }

  useEffect(() => {
    if (editingId === null) return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [editingId]);

  // #1390: its own feature key and write level (a Trainer or Nutritionist can
  // send though Members is read-only for them); the API enforces both again, so
  // hiding the item is convenience and not security.
  const { flags: featureFlags } = useFeatureFlags();
  const canSendCommunication = (isSuperadmin
    || (activeGym?.role != null && canWriteFeature(gymRoles(activeGym), 'MEMBERS', 'membership.staff_communications')))
    && featureFlags['membership.staff_communications'] !== false;
  const canWrite = isSuperadmin || (activeGym?.role != null && canWriteModule(gymRoles(activeGym), 'MEMBERS'));
  // #4781: the API gives the document number (and its filter) to the roles that write
  // Members, and to nobody else; the column and the filter follow the same answer.
  const { canWrite: showDocument, readOnlyTitle } = useModuleAccess('MEMBERS');
  // #4786: Front Desk writes Members and does not receive the Health notes; Trainers and
  // Nutritionists edit that field alone.
  const { canWrite: canEditHealthNotes } = useModuleAccess('MEMBERS', 'membership.health_notes');
  const listColumns = showDocument ? LIST_COLUMNS : COLUMNS_WITHOUT_DOCUMENT;
  const listGrid = showDocument ? undefined : GRID_WITHOUT_DOCUMENT;
  useEffect(() => {
    if (!canWrite || !activeGym?.id) return;
    apiFetch<StaffOption[]>('/members/assigned-staff-options').then(setAssignableStaff).catch(() => setAssignableStaff([]));
  }, [canWrite, activeGym?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const canManageTraining = isSuperadmin || (activeGym?.role != null && canWriteModule(gymRoles(activeGym), 'TRAINING'));
  const canManageNutrition = isSuperadmin || (activeGym?.role != null && canWriteModule(gymRoles(activeGym), 'NUTRITION'));
  const canReadPayments = isSuperadmin || (activeGym?.role != null && canAccessModule(gymRoles(activeGym), 'PAYMENTS'));
  const canManagePackages = isSuperadmin || (activeGym?.role != null && canWriteModule(gymRoles(activeGym), 'PAYMENTS'));
  // #4785: a role that cannot read these gets no tab, and the card requests nothing of them.
  const { canRead: canReadNutrition } = useModuleAccess('NUTRITION');
  const { canRead: canReadPersonalGoals } = useModuleAccess('NUTRITION', 'nutrition.personal_goals');
  // #3731 stage 2 — every Member card tab is its own child flag of
  // `membership.members`; a tab whose flag (or an ancestor) is off is neither
  // listed nor mounted, so it requests nothing. A superadmin acting as
  // themselves sees every tab, as on the sidebar.
  const { isImpersonating } = useImpersonation();
  const visibleTabs = visibleMemberTabs({
    flags: featureFlags,
    allFlagsOn: isSuperadmin && !isImpersonating,
    canReadPayments,
    canReadNutrition,
    canReadPersonalGoals,
    membersLimited: activeGym?.staff_member_access === 'assigned',
  });
  // #948 §4: the PERSONAL GOALS section writes through `/member-personal-goals`,
  // which is mounted on NUTRITION — the same module the catalogue is. #1070: and
  // behind `nutrition.personal_goals`, whose own override decides this, so the
  // section offers exactly what that route accepts.
  const canManagePersonalGoals = isSuperadmin
    || (activeGym?.role != null && canWriteFeature(gymRoles(activeGym), 'NUTRITION', 'nutrition.personal_goals'));
  const isAdmin = isSuperadmin || activeGym?.role === 'admin';

  const buildParams = useCallback(() => {
    const p = new URLSearchParams();
    if (centerFilter) p.set('centerId', centerFilter);
    if (searchQuery.trim()) p.set('q', searchQuery.trim());
    if (showDocument && documentFilter.trim()) p.set('nif_nie_passport', documentFilter.trim());
    if (paymentStatusFilter) p.set('payment_status', paymentStatusFilter);
    if (enrollmentStatusFilter) p.set('enrollment_status', enrollmentStatusFilter);
    if (welcomedFilter) p.set('welcomed', welcomedFilter);
    if (accessRightsFilter) p.set('access_rights', accessRightsFilter);
    return p;
  }, [centerFilter, searchQuery, documentFilter, showDocument, paymentStatusFilter, enrollmentStatusFilter, welcomedFilter, accessRightsFilter]);

  async function load() {
    if (!activeGymId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const params = buildParams();
      const [membersData, plansData] = await Promise.all([
        apiFetch<Member[]>(`/members${params.toString() ? `?${params}` : ''}`),
        // #3818: staff may assign any Active Membership Plan, Public or Staff
        // Only, so the new-member form's fare picker and the expanded row's
        // editor are offered every Active plan (`enrollment_status` only
        // governs the Members App's self-service enrolment).
        apiFetch<Plan[]>('/membership-plans?lifecycle_status=active').catch(() => []),
      ]);
      setMembers(membersData);
      setPlans(plansData);
    } catch (err: any) {
      setMembers([]);
      toast(err.message ?? t('members.error_generic'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!gymLoading) load();
  }, [activeGymId, gymLoading, centerFilter, searchQuery, documentFilter, showDocument, paymentStatusFilter, enrollmentStatusFilter, welcomedFilter, accessRightsFilter]);

  function syncUrl(updates: {
    centerId?: string; q?: string; nif_nie_passport?: string; payment_status?: string; enrollment_status?: string; welcomed?: string; access_rights?: string;
    /** #961: the expanded Member and the work area open on it, so a refresh, a
        back/forward and a pasted link all land on the same tab. */
    member?: string; tab?: string;
  }) {
    const p = new URLSearchParams(searchParams.toString());
    for (const [k, v] of Object.entries(updates)) {
      if (v) p.set(k, v); else p.delete(k);
    }
    const qs = p.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }

  function handleCenterFilter(v: string) {
    setCenterFilter(v);
    syncUrl({ centerId: v });
  }

  function handleSearch(v: string) {
    setSearchQuery(v);
    syncUrl({ q: v });
  }

  function handleDocumentFilter(v: string) {
    setDocumentFilter(v);
    syncUrl({ nif_nie_passport: v });
  }

  function handlePaymentFilter(v: string) {
    setPaymentStatusFilter(v);
    syncUrl({ payment_status: v });
  }

  function handleEnrollmentFilter(v: string) {
    setEnrollmentStatusFilter(v);
    syncUrl({ enrollment_status: v });
  }

  function handleAccessRightsFilter(v: string) {
    setAccessRightsFilter(v);
    syncUrl({ access_rights: v });
  }

  function handleWelcomedFilter(v: string) {
    setWelcomedFilter(v);
    syncUrl({ welcomed: v });
  }

  // #1367: the Welcomed checkbox persists at once through its own route, so a
  // tick can never blank another profile field the way a full PUT would.
  const [welcomedBusy, setWelcomedBusy] = useState(false);
  const [welcomedError, setWelcomedError] = useState<string | null>(null);
  async function setWelcomed(id: number, welcomed: boolean) {
    setWelcomedBusy(true);
    setWelcomedError(null);
    try {
      const r = await apiFetch<{ id: number; welcomed_at: string | null }>(`/members/${id}/welcomed`, {
        method: 'PUT', body: JSON.stringify({ welcomed }),
      });
      replaceMember({ id: r.id, welcomed_at: r.welcomed_at });
    } catch (err: any) {
      setWelcomedError(err.message ?? t('members.error_generic'));
    } finally {
      setWelcomedBusy(false);
    }
  }

  function openAdd() {
    setForm(emptyForm);
    setAddWelcomed(false);
    setAddImage(null);
    setAddPersonalData(false);
    setError(null);
    setDefaultCenterId(centers.length === 1 ? centers[0].id : null);
    setAddLocation('physical');
    setModalOpen(true);
  }

  // #1754 — Home's "Add Member" quick action lands here with `?add=1` and opens
  // the same form the `+ Add Member` button does, once, when the page can write.
  // The param is read in an effect, not during render: on a client-side
  // navigation from Home the URL is not committed yet at first render (#3103).
  const addRequestedRef = useRef(false);
  useEffect(() => {
    addRequestedRef.current = new URLSearchParams(window.location.search).get('add') === '1';
  }, []);
  useEffect(() => {
    if (!addRequestedRef.current || loading || !canWrite) return;
    addRequestedRef.current = false;
    openAdd();
    const p = new URLSearchParams(window.location.search);
    p.delete('add');
    window.history.replaceState(null, '', `${window.location.pathname}${p.toString() ? `?${p}` : ''}`);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  function closeModal() {
    setModalOpen(false);
    setForm(emptyForm);
    setAddWelcomed(false);
    setAddAssignedStaff([]);
    setAddImage(null);
    setAddPersonalData(false);
    setError(null);
    setDefaultCenterId(null);
  }

  async function handleAdd() {
    if (missingMemberFields(form).length > 0) {
      setError(t('members.error_required'));
      return;
    }
    if (missingDefaultCenter(addLocation, showCenters, defaultCenterId)) {
      setError(t('members.error_no_default_center')); return;
    }
    if (!validateDocumentId(form.nif_nie_passport).valid) {
      setError(t('members.error_document_invalid'));
      return;
    }
    setSaving(true);
    setError(null);

    try {
      const body: Record<string, unknown> = {
        ...toMemberProfileBody(form, canEditHealthNotes ? [] : ['health_notes']),
        email: form.email.trim(),
        welcomed: addWelcomed,
        assigned_staff_ids: addAssignedStaff,
        ...memberCreationLocationBody(addLocation, showCenters, defaultCenterId),
      };
      const createdRow = await apiFetch<{ id: number; name?: string; email?: string }>('/members', { method: 'POST', body: JSON.stringify(body) });
      const stagedImage = addImage;
      // #1374 §2: the Member exists now, so the staged image can be uploaded.
      // A failure here is not a failed creation: the row is kept, the list
      // reloads, and the new Member opens in Edit mode with the error and the
      // file still at hand for a Retry.
      let uploadFailure: { file: Blob; error: string } | null = null;
      if (stagedImage) {
        try {
          await uploadFetch(`/members/${createdRow.id}/image`, stagedImage);
        } catch (err: any) {
          uploadFailure = { file: stagedImage, error: err.message ?? t('members.image_error_upload_failed') };
        }
      }
      await load();
      // #4026: Save created the whole Profile, so the new Member opens — the only
      // card left expanded — on its Profile, read-only (#3980 opened it in Edit mode
      // to finish the profile). Only a failed photo upload opens Edit, for its Retry.
      // Saving sends no invitation (#3954): Send Invite is the Account section's.
      closeModal();
      if (uploadFailure) {
        toast(t('members.image_created_upload_failed'));
        setImageRetry(uploadFailure);
        try {
          const row = await apiFetch<Member>(`/members/${createdRow.id}`);
          await startEdit(row, { only: true });
          setEditPersonalData(true); // the photo's Retry is one of its fields
        } catch {
          // The row is in the list; the creation itself succeeded.
        }
      } else {
        toast(t('members.toast_created'), 'success');
        setExpandedMemberIds(new Set([createdRow.id]));
        selectTab(createdRow.id, 'profile');
      }
    } catch (err: any) {
      toast(err.message ?? t('members.error_generic'));
    } finally {
      setSaving(false);
    }
  }

  /** #4786 — the fields the edited row came without. A row no longer in the list falls back to the role. */
  function hiddenEditFields(m: Member | undefined) {
    return m ? hiddenProfileFields(m) : canEditHealthNotes ? [] : ['health_notes' as const];
  }

  function guardUnsaved(action: () => void) {
    if (editingId !== null) setPendingAction(() => action);
    else action();
  }

  /** `only` (#3980): collapse every other card, so the new Member is the one expanded. */
  async function startEdit(m: Member, opts: { only?: boolean } = {}) {
    setEditingId(m.id);
    setEditPersonalData(!personalDataNeedsNotice(m));
    setEditForm(toMemberEditFormValues(m));
    setEditAssignedStaff((m.assigned_staff ?? []).map((s) => s.id));
    setEditError(null);
    setExpandedMemberIds((prev) => {
      const next = new Set(opts.only ? [] : prev);
      next.add(m.id);
      return next;
    });
    // #961: the inline form is the Profile's, so `⋮ → Edit` opens that tab —
    // it must never open behind a tab the Member happens to be left on.
    selectTab(m.id, 'profile');
    setEditPaymentMethodView(null);
    setEditPaymentMethod(null);
    apiFetch<DefaultPaymentMethodView>(`/members/${m.id}/default-payment-method`)
      .then((v) => { setEditPaymentMethodView(v); setEditPaymentMethod(v.default_payment_method); })
      .catch(() => {});
    if (showCenters && !isOnlineMember(m)) {
      try {
        const [rows, options] = await Promise.all([
          apiFetch<{ center_id: number; is_default: boolean }[]>(`/members/${m.id}/centers`),
          apiFetch<{ id: number; name: string }[]>(`/members/${m.id}/centers/options`),
        ]);
        const current = rows.find((r) => r.is_default)?.center_id ?? null;
        const opts = options.map((o) => ({ id: o.id, name: o.name })) as CenterOption[];
        // A stored default the plans no longer cover stays visible rather than reading as none.
        const stored = current != null && !opts.some((o) => o.id === current)
          ? centers.filter((c) => c.id === current) : [];
        setEditCenterOptions([...stored, ...opts]);
        setEditDefaultCenterId(current);
      } catch {
        setEditCenterOptions([]);
        setEditDefaultCenterId(null);
      }
    }
  }

  function cancelEdit() {
    setEditingId(null);
    setEditForm(emptyMemberEditForm);
    setEditError(null);
    setImageRetry(null);
    setEditCenterOptions([]);
    setEditDefaultCenterId(null);
    setEditPaymentMethodView(null);
    setEditPaymentMethod(null);
    setPaymentMethodConfirmOpen(false);
  }

  /**
   * #3497: `confirmed` is true only from the confirmation's Accept. A changed
   * Default Payment Method opens the confirmation first and saves nothing;
   * Cancel there leaves the editor and every other unsaved edit as they were.
   */
  async function saveEdit(confirmed = false) {
    if (missingMemberFields(editForm).length > 0) { setEditError(t('members.error_first_name_required')); return; }
    const editedMember = members.find((x) => x.id === editingId);
    const editedIsOnline = isOnlineMember(editedMember);
    if (missingDefaultCenter(editedIsOnline ? 'online' : 'physical', showCenters, editDefaultCenterId)) {
      setEditError(t('members.error_no_default_center')); return;
    }
    if (!validateDocumentId(editForm.nif_nie_passport).valid) {
      setEditError(t('members.error_document_invalid'));
      return;
    }
    const paymentMethodChanged = needsDefaultPaymentMethodConfirmation(
      editPaymentMethodView?.default_payment_method ?? null, editPaymentMethod);
    if (paymentMethodChanged && !confirmed) { setPaymentMethodConfirmOpen(true); return; }
    setEditSaving(true);
    setEditError(null);
    try {
      const editedId = editingId!;
      const body: Record<string, unknown> = {
        ...toMemberProfileBody(editForm, hiddenEditFields(editedMember)), assigned_staff_ids: editAssignedStaff,
      };
      await apiFetch(`/members/${editedId}`, { method: 'PUT', body: JSON.stringify(body) });
      // #3832: an Online Member holds no center, so nothing is sent for one.
      if (showCenters && !editedIsOnline) {
        await apiFetch(`/members/${editedId}/centers`, {
          method: 'PUT',
          body: JSON.stringify({ default_center_id: editDefaultCenterId }),
        });
      }
      if (paymentMethodChanged) {
        await apiFetch(`/members/${editedId}/default-payment-method`, {
          method: 'PUT',
          body: JSON.stringify({ default_payment_method: editPaymentMethod }),
        });
      }
      setEditingId(null);
      setEditPaymentMethodView(null);
      setEditPaymentMethod(null);
      setImageRetry(null);
      setProfileVersion((v) => v + 1);
      load();
    } catch (err: any) {
      setEditError(err.message ?? t('members.error_generic'));
    } finally {
      setEditSaving(false);
    }
  }

  /**
   * #1374: the image control answers with the Member as `GET /:id` shapes it,
   * so the list row — which is what the read-only Profile and the Edit form
   * both read (#800) — is replaced in place rather than re-fetched.
   */
  function replaceMember(updated: unknown) {
    const row = updated as Member;
    if (!row || typeof row.id !== 'number') return;
    setMembers((prev) => prev.map((x) => (x.id === row.id ? { ...x, ...row } : x)));
  }

  const paymentMethodConfirmation = editPaymentMethodView && editPaymentMethod
    ? defaultPaymentMethodConfirmation(editPaymentMethodView, editPaymentMethod) : null;

  // #709: ConfirmDialog, not window.confirm() — like the rest of the admin
  // (confirm() is also auto-cancelled by embedded browsers).
  const [confirming, setConfirming] = useState<{ kind: 'delete' | 'revoke' | 'access_revoke'; id: number } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  function handleDelete(id: number) {
    setConfirming({ kind: 'delete', id });
  }

  async function runConfirmed() {
    if (!confirming) return;
    const { kind, id } = confirming;
    setConfirmBusy(true);
    try {
      if (kind === 'delete') {
        await apiFetch(`/members/${id}`, { method: 'DELETE' });
      } else if (kind === 'access_revoke') {
        await apiFetch(`/members/${id}/access/revoke`, { method: 'POST' });
        toast(t('members.toast_access_revoked'), 'success');
      } else {
        await apiFetch(`/members/${id}/revoke-invite`, { method: 'POST' });
        toast(t('members.toast_revoked'), 'success');
        setAccountVersion((v) => v + 1);
      }
      load();
    } catch (err: any) {
      toast(err.message ?? t('members.error_generic'), 'error');
    } finally {
      setConfirmBusy(false);
      setConfirming(null);
    }
  }

  // #3954: Invite and Resend never send on the click. The confirmation names the Member
  // and the email saved on them now (read here, never a stale list row's).
  async function requestInvite(kind: InviteKind, id: number) {
    try {
      const current = await apiFetch<Member>(`/members/${id}`);
      setPendingInvite({
        kind, memberId: id, name: current.name, email: current.email,
        showsPersonalData: invitationShowsPersonalData(current),
      });
    } catch (err: any) {
      toast(err.message ?? t('members.error_generic'), 'error');
    }
  }
  const handleInvite = (id: number) => requestInvite('invite', id);
  const handleReinvite = (id: number) => requestInvite('resend', id);

  /** The confirmed send, through the existing Members App invitation routes. */
  async function sendConfirmedInvite() {
    if (!pendingInvite) return;
    const invite = pendingInvite;
    setInviteBusy(true);
    try {
      const res = await apiFetch(inviteRequestPath(invite), { method: 'POST' });
      // #3964 follow-up: the replacement was sent but a previous invitation is still live.
      if (hasRevokeWarning(res)) toast(t('members.toast_reinvited_revoke_warning'), 'warning');
      else toast(t(`members.${inviteConfirmationKeys(invite.kind).toast}`), 'success');
    } catch (err: any) {
      toast(err.message ?? t('members.error_generic'), 'error');
    } finally {
      setInviteBusy(false);
      setPendingInvite(null);
      // #2183: a conflict may have reconciled the stored status server-side — refresh it.
      setAccountVersion((v) => v + 1);
      load();
    }
  }

  // #1238: informational only — persists the state, gates nothing.
  async function handleGrantAccess(id: number) {
    try {
      await apiFetch(`/members/${id}/access/grant`, { method: 'POST' });
      toast(t('members.toast_access_granted'), 'success');
      load();
    } catch (err: any) {
      toast(err.message ?? t('members.error_generic'), 'error');
    }
  }

  function handleRevokeInvite(id: number) {
    setConfirming({ kind: 'revoke', id });
  }

  // #3859: the confirmation names the email saved on the Member now, never a stale row's.
  async function handleAccountLink(m: Member, again: boolean) {
    try {
      const current = await apiFetch<{ id: number; name: string; email: string }>(`/members/${m.id}`);
      setAccountLinkFor({ id: m.id, name: current.name, email: current.email, again });
    } catch (err: any) {
      toast(err.message ?? t('members.error_generic'), 'error');
    }
  }

  function toggleExpand(m: Member) {
    const collapsing = expandedMemberIds.has(m.id);
    setExpandedMemberIds((prev) => {
      const next = new Set(prev);
      if (collapsing) next.delete(m.id); else next.add(m.id);
      return next;
    });
    // #961: the URL names the Member whose card is open and the tab it is open
    // on, so a refresh or a pasted link lands back on the same work area. It is
    // written outside the updater, which React may run twice.
    if (collapsing) syncUrl({ member: '', tab: '' });
    else syncUrl({ member: String(m.id), tab: tabFor(m.id) });
  }

  /** The work area open on a Member — Profile until they pick another (#961). */
  function tabFor(memberId: number): MemberTabId {
    return memberTabs[memberId] ?? memberTabFromParam(null);
  }

  function selectTab(memberId: number, tab: MemberTabId) {
    setMemberTabs((prev) => ({ ...prev, [memberId]: tab }));
    syncUrl({ member: String(memberId), tab });
  }

  function buildActions(m: Member): ContextMenuItem[] {
    const items: ContextMenuItem[] = [];
    const menu = invitationMenu(initialInvitationState(m, invitationReads[m.id]), {
      accountLinkCreated: !!invitationReads[m.id]?.account_link_created_at,
    });
    const handlers: Record<InvitationActionId, () => void> = {
      invite: () => handleInvite(m.id),
      resend: () => handleReinvite(m.id),
      cancel: () => handleRevokeInvite(m.id),
      account_link: () => handleAccountLink(m, false),
      account_link_again: () => handleAccountLink(m, true),
    };
    for (const action of menu.actions) {
      items.push({ label: t(INVITATION_ACTION_LABEL_KEYS[action]), onClick: () => guardUnsaved(handlers[action]) });
    }
    if (menu.noticeKey) items.push({ label: t(`members.${menu.noticeKey}`), onClick: () => {}, disabled: true });
    if (canSendCommunication) {
      items.push({ label: t('members.action_send_communication'), onClick: () => guardUnsaved(() => setCommunicationFor(m)) });
    }
    items.push({ kind: 'details' as const, label: t('members.action_details'), onClick: () => guardUnsaved(() => setDetailFor(m)) });
    if (canWrite) {
      if (m.access_rights_stored === 'revoked') {
        items.push({ label: t('members.action_grant_access'), onClick: () => guardUnsaved(() => handleGrantAccess(m.id)) });
      } else {
        items.push({ label: t('members.action_revoke_access'), onClick: () => guardUnsaved(() => setConfirming({ kind: 'access_revoke', id: m.id })), danger: true });
      }
    }
    items.push({ kind: 'delete' as const, label: t('members.delete'), onClick: () => guardUnsaved(() => handleDelete(m.id)), danger: true });

    return items;
  }

  /**
   * One member: the collapsed row, then — while expanded — the recessed body
   * the Edit form and the member's sections sit in.
   *
   * #928: the row is one cell per LIST_COLUMNS entry, in the same order, so a
   * title always sits over its own values. The whole row is the expand control
   * (as on Products and Training Plans), with the ⋮ menu stopping the
   * click so acting on a member never also expands it.
   */
  function renderRow(m: Member) {
    const isExpanded = expandedMemberIds.has(m.id);
    const activeTab = resolveMemberTab(tabFor(m.id), visibleTabs);
    const toggle = () => guardUnsaved(() => toggleExpand(m));

    return (
      <div key={m.id} style={listRowDividerStyle}>
        <div
          className={LIST_GRID_ROW_CLASS}
          style={{ ...headerRowStyle, ...listGrid }}
          onClick={toggle}
          role="button"
          tabIndex={0}
          aria-expanded={isExpanded}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
          }}
        >
          <div className={CELL_CLASS.avatar} style={badgeCellStyle}>
            {/* #4856: the thumbnail opens the Member's profile modal. Its click and its
                keys stay its own, so it never also expands the row; the modal is
                read-only, so an unsaved edit is left as it is. */}
            <button
              type="button"
              style={avatarButtonStyle}
              aria-haspopup="dialog"
              aria-label={t('members.profile_open', { name: m.name })}
              onClick={(e) => { e.stopPropagation(); setProfileFor(m); }}
              onKeyDown={(e) => e.stopPropagation()}
            >
              <MemberAvatar name={m.name} imageUrl={m.image_thumbnail_url ?? m.image_url} stamp={m.modified_at} />
            </button>
          </div>
          <div className={CELL_CLASS.name} style={nameCellStyle} title={m.name}>
            {m.name}
            {/* #927 §2: the calculated New Member status, so a member can be
                identified without expanding them. Read-only, and read from the
                same `is_new_member` the PROFILE section below shows (§5) —
                never from a second calculation in the page. The accent pill
                (#913), because it is the row's attention-worthy metadata
                rather than a quiet statement of what kind of row it is. */}
            {m.is_new_member && (
              <span style={listNameBadgeAccentStyle}>{t('members.new_member_badge')}</span>
            )}
          </div>
          {/* The track has a width of its own, so an over-long address ellipsises
              inside its column; `title` keeps the whole of it reachable. */}
          <div className={CELL_CLASS.email} style={cellStyle} title={m.email}>{m.email}</div>
          {/* #4396: the stored phone exactly as entered; none reads as the list's dash. */}
          <div className={CELL_CLASS.phone} style={cellStyle} title={m.phone || undefined}>{m.phone || '—'}</div>
          {showDocument && <div className={CELL_CLASS.document} style={mutedCellStyle}>{m.nif_nie_passport || '—'}</div>}
          <div className={CELL_CLASS.created_at} style={mutedCellStyle} title={formatGymDateTime(m.created_at, gymFormat)}>
            {formatGymDateTime(m.created_at, gymFormat)}
          </div>
          <div className={CELL_CLASS.payment_status} style={badgeCellStyle}>
            {m.payment_status
              ? <StatusBadge status={m.payment_status} label={t(`members.payment_status_${m.payment_status}`) || m.payment_status} />
              : <span style={noStatusStyle}>{t('members.payment_status_none')}</span>}
          </div>
          <div className={CELL_CLASS.enrollment_status} style={planStatusCellStyle}>
            {m.enrollment_status
              ? <StatusBadge status={m.enrollment_status} label={t(memberPlanStatusLabelKey(m.enrollment_status))} />
              : <span style={noStatusStyle}>{t('members.enrollment_status_none')}</span>}
          </div>
          <div className={CELL_CLASS.access_rights} style={badgeCellStyle}>
            <StatusBadge status={m.access_rights ?? 'granted'} label={t(`members.access_rights_${m.access_rights ?? 'granted'}`)} />
          </div>
          <div className={CELL_CLASS.actions} style={actionsCellStyle} onClick={(e) => e.stopPropagation()}>
            {/* Decorative: the row itself carries the expanded state and the
                keyboard affordance, so a second control would only be a nested
                button inside it. */}
            <span aria-hidden="true" style={chevronStyle(isExpanded)}>▾</span>
            <ContextMenu
              items={buildActions(m)}
              onOpen={() => readInvitationState(m)}
              ariaLabel={`${t('members.col_actions')} — ${m.name}`}
            />
          </div>
        </div>

        {isExpanded && !activeTab && (
          // #3731 stage 2 — every Member card tab is switched off.
          <div style={listExpandedStyle}>
            <div role="status" style={{ ...cardMutedTextStyle, padding: 24 }}>{t('common.feature_disabled')}</div>
          </div>
        )}
        {isExpanded && activeTab && (
          <div style={listExpandedStyle}>
            {/* #961 — the Member's five work areas. The strip is the app's one
                tab component (`components/Tabs.tsx`, promoted out of the
                Nutrition Library's own in this ticket), the tabs themselves are
                MEMBER_TABS, and only the selected one's sections render below:
                the card is a workspace rather than one very long column. */}
            <div style={tabStripWrapStyle}>
              <Tabs
                tabs={visibleTabs}
                active={activeTab}
                onChange={(tab) => selectTab(m.id, tab)}
                counts={tabCounts[m.id]}
                label={(key) => t(`members.${key}`)}
                ariaLabel={`${t('members.title')} — ${m.name}`}
              />
            </div>
            {/* The inline Edit form is the Profile's: it writes
                MEMBER_PROFILE_FIELDS and nothing another tab shows, so its
                Save/Cancel pair stays with the fields it commits (#929). A tab
                change never discards it — the draft is the page's state, and
                `⋮ → Edit` brings this tab back. */}
            {activeTab === 'profile' && editingId === m.id && (
              <MemberEditForm
                form={editForm}
                hiddenFields={hiddenEditFields(m)}
                email={m.email}
                isNewMember={m.is_new_member}
                welcomed={{
                  checked: !!m.welcomed_at,
                  busy: welcomedBusy,
                  error: welcomedError,
                  onChange: (v) => setWelcomed(m.id, v),
                }}
                error={editError}
                saving={editSaving}
                image={{
                  memberId: m.id,
                  imageUrl: m.image_url ?? null,
                  stamp: m.modified_at,
                  onChanged: replaceMember,
                  retry: imageRetry,
                  onRetryConsumed: () => setImageRetry(null),
                }}
                showCenters={showCenters}
                onlineMember={isOnlineMember(m)}
                centerOptions={editCenterOptions}
                defaultCenterId={editDefaultCenterId}
                onChange={setEditForm}
                onDefaultCenterChange={setEditDefaultCenterId}
                paymentMethod={editPaymentMethodView && editPaymentMethod ? {
                  value: editPaymentMethod,
                  options: editPaymentMethodView.options,
                  onChange: setEditPaymentMethod,
                } : null}
                assignedStaff={{
                  selected: editAssignedStaff,
                  // Someone assigned whose profile changed since is still named and can be removed.
                  options: [...assignableStaff, ...(m.assigned_staff ?? []).filter((s) => !assignableStaff.some((o) => o.id === s.id))],
                  onChange: setEditAssignedStaff,
                }}
                personalData={{ open: editPersonalData, onOpen: () => setEditPersonalData(true) }}
                onSave={() => saveEdit()}
                onCancel={cancelEdit}
              />
            )}
            <MemberExpandedRow
              memberId={m.id}
              member={m}
              tab={activeTab}
              profileVersion={profileVersion}
              accountVersion={accountVersion}
              editing={editingId === m.id}
              canManageTraining={canManageTraining}
              canManagePackages={canManagePackages}
              canWriteMembers={canWrite}
              canManagePersonalGoals={canManagePersonalGoals}
              canManageNutrition={canManageNutrition}
              canReadNutrition={canReadNutrition}
              onEditProfile={canWrite ? () => guardUnsaved(() => startEdit(m)) : undefined}
              onHealthNotesSaved={!canWrite && canEditHealthNotes ? replaceMember : undefined}
              onAssignedStaffChanged={(staff) => replaceMember({ id: m.id, assigned_staff: staff })}
              onSendInvite={canWrite ? () => handleInvite(m.id) : undefined}
              isAdmin={isAdmin}
              plans={plans}
              statuses={[
                { key: 'header_plan_status', status: m.enrollment_status, label: m.enrollment_status ? t(memberPlanStatusLabelKey(m.enrollment_status)) : t('members.enrollment_status_none') },
                { key: 'header_payment_status', status: m.payment_status, label: m.payment_status ? t(`members.payment_status_${m.payment_status}`) : t('members.payment_status_none') },
                { key: 'header_access_rights', status: m.access_rights ?? 'granted', label: t(`members.access_rights_${m.access_rights ?? 'granted'}`) },
              ]}
            />
          </div>
        )}
      </div>
    );
  }

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16, flexWrap: 'wrap', gap: 10 }}>
        <h1 style={{ margin: 0 }}>{t('members.title')}</h1>
        <button onClick={() => guardUnsaved(openAdd)} disabled={!canWrite} title={readOnlyTitle} style={readOnlyStyle(primaryBtnStyle(), !canWrite)}>{t('members.add')}</button>
      </div>
      <NavPageTabs page="members" active="members" guard={guardUnsaved} />

      {/* Filters — the same labelled bar every other list wears (#724). The
          same five filters as before, same behaviour; each one now carries its
          label instead of relying on a placeholder. */}
      <FilterBar>
        <FilterField label={t('members.filter_search')} htmlFor="members-filter-search">
          <input
            id="members-filter-search"
            type="search"
            value={searchQuery}
            onChange={(e) => handleSearch(e.target.value)}
            placeholder={t('members.placeholder_search')}
            style={{ ...filterControlStyle, minWidth: 200 }}
          />
        </FilterField>
        {showDocument && <FilterField label={t('members.filter_document')} htmlFor="members-filter-document">
          <input
            id="members-filter-document"
            type="search"
            value={documentFilter}
            onChange={(e) => handleDocumentFilter(e.target.value)}
            placeholder={t('members.placeholder_filter_document')}
            style={{ ...filterControlStyle, minWidth: 160 }}
          />
        </FilterField>}
        {showCenters && (
          <FilterField label={t('members.filter_center')} htmlFor="members-filter-center">
            <select
              id="members-filter-center"
              value={centerFilter}
              onChange={(e) => handleCenterFilter(e.target.value)}
              style={filterControlStyle}
            >
              <option value="">{t('members.all_centers')}</option>
              {centers.map((c) => (
                <option key={c.id} value={String(c.id)}>{c.name}</option>
              ))}
            </select>
          </FilterField>
        )}
        <FilterField label={t('members.filter_payment_status')} htmlFor="members-filter-payment-status">
          <StatusFilter
            id="members-filter-payment-status"
            value={paymentStatusFilter}
            onChange={handlePaymentFilter}
            allLabel={t('members.all_payment_statuses')}
            options={PAYMENT_STATUSES.map((s) => ({ value: s, label: t(`members.payment_status_${s}`) }))}
            style={filterControlStyle}
          />
        </FilterField>
        <FilterField label={t('members.filter_enrollment_status')} htmlFor="members-filter-enrollment-status">
          <StatusFilter
            id="members-filter-enrollment-status"
            value={enrollmentStatusFilter}
            onChange={handleEnrollmentFilter}
            allLabel={t('members.all_enrollment_statuses')}
            options={MEMBER_PLAN_STATUS_FILTER_VALUES.map((s) => ({ value: s, label: t(memberPlanStatusLabelKey(s)) }))}
            style={filterControlStyle}
          />
        </FilterField>
        <FilterField label={t('members.filter_access_rights')} htmlFor="members-filter-access-rights">
          <StatusFilter
            id="members-filter-access-rights"
            value={accessRightsFilter}
            onChange={handleAccessRightsFilter}
            allLabel={t('members.all_access_rights')}
            options={ACCESS_RIGHTS.map((s) => ({ value: s, label: t(`members.access_rights_${s}`) }))}
            style={filterControlStyle}
          />
        </FilterField>
        <FilterField label={t('members.filter_welcomed')} htmlFor="members-filter-welcomed">
          <StatusFilter
            id="members-filter-welcomed"
            value={welcomedFilter}
            onChange={handleWelcomedFilter}
            allLabel={t('members.all_welcomed')}
            options={[
              { value: 'false', label: t('members.welcomed_no') },
              { value: 'true', label: t('members.welcomed_yes') },
            ]}
            style={filterControlStyle}
          />
        </FilterField>
      </FilterBar>

      {/* #2363: the Add Member form is inline, in the page, never a modal (editing is inline on the expanded row — #365) */}
      {modalOpen && (
        <div style={{ ...innerCardStyle, marginBottom: 16, padding: 20 }}>
          <div>
            <h2 style={{ margin: '0 0 16px', fontSize: 18 }}>{t('members.modal_add')}</h2>

            {/* #2363 follow-up: the Edit view's grid and controls, full width. */}
            {addPersonalData && <div style={{ marginBottom: PROFILE_ROW_GAP }}>
              <label style={profileFieldLabelStyle}>{t('members.label_image')}</label>
              {/* #1374 §2: staged, not uploaded — the Member has no id yet. */}
              <MemberImageField
                target={{ kind: 'staged', file: addImage, onFile: setAddImage }}
                disabled={saving}
                label={(key) => t(`members.${key}`)}
              />
            </div>}

            <div style={profileGridStyle}>
              {/* #4451: First Name and Last Name, with the Edit form's own controls. */}
              {MEMBER_ADD_NAME_FIELDS.map((field) => (
                <div key={field.key}>
                  <label style={profileFieldLabelStyle}>{requiredLabel(t(`members.${field.editLabelKey}`), isMemberFieldRequired(field.key))}</label>
                  <MemberProfileFieldControl
                    field={field}
                    form={form}
                    onChange={(next) => setForm({ ...form, ...next })}
                  />
                </div>
              ))}
              <div>
                <label style={profileFieldLabelStyle}>{requiredLabel(t('members.label_email'), isMemberFieldRequired('email'))}</label>
                <input style={formControlStyle} type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder={t('members.placeholder_email')} />
              </div>
              {/* #4026: every other Profile field, with the Edit form's own controls. #4788: once opened. */}
              {addPersonalData && MEMBER_ADD_PROFILE_FIELDS.filter((f) => canEditHealthNotes || f.key !== 'health_notes').map((field) => (
                <div key={field.key} style={field.kind === 'multiline' ? { gridColumn: '1 / -1' } : undefined}>
                  <label style={profileFieldLabelStyle}>{requiredLabel(t(`members.${field.editLabelKey}`), isMemberFieldRequired(field.key))}</label>
                  <MemberProfileFieldControl
                    field={field}
                    form={form}
                    onChange={(next) => setForm({ ...form, ...next })}
                  />
                </div>
              ))}
              <div>
                <label style={profileFieldLabelStyle}>{t('members.label_welcomed')}</label>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 14 }}>
                  <input type="checkbox" checked={addWelcomed} disabled={saving} onChange={(e) => setAddWelcomed(e.target.checked)} />
                  {addWelcomed ? t('members.welcomed_yes') : t('members.welcomed_no')}
                </label>
              </div>
              <div>
                <label id={assignedStaffLabelId} style={profileFieldLabelStyle}>{t('members.label_assigned_staff')}</label>
                <StaffMultiSelect labelledBy={assignedStaffLabelId} options={assignableStaff} selected={addAssignedStaff}
                  onChange={setAddAssignedStaff} disabled={saving} />
              </div>
              <div>
                <label style={profileFieldLabelStyle}>{t('common.location_label')}</label>
                <EventLocationRadios
                  name="member-add-location"
                  value={addLocation}
                  onChange={(next) => {
                    setAddLocation(next);
                    setDefaultCenterId((c) => defaultCenterForLocation(next, c));
                  }}
                />
              </div>
              {showCenters && (
                <div>
                  <label style={profileFieldLabelStyle}>{requiredLabel(t('members.default_center'), defaultCenterRequired(addLocation, showCenters))}</label>
                  <select
                    style={formControlStyle}
                    value={defaultCenterId ?? ''}
                    disabled={addLocation === 'online'}
                    onChange={(e) => setDefaultCenterId(e.target.value ? Number(e.target.value) : null)}
                  >
                    <option value="">{t('members.default_center_none')}</option>
                    {centers.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {!addPersonalData && (
              <div style={{ marginTop: PROFILE_ROW_GAP }}>
                <AddPersonalDataButton onOpen={() => setAddPersonalData(true)} disabled={saving} />
              </div>
            )}

            {error && <p style={{ color: '#c0392b', margin: '8px 0 0', fontSize: 14 }}>{error}</p>}

            <div style={{ ...inlineActionsRowStyle, marginTop: 20 }}>
              <button onClick={closeModal} style={secondaryBtnStyle} disabled={saving}>{t('members.cancel')}</button>
              <button onClick={handleAdd} style={primaryBtnStyle()} disabled={saving || documentIdShowsError(form.nif_nie_passport)}>
                {saving ? t('members.saving') : t('members.modal_add')}
              </button>
            </div>
          </div>
        </div>
      )}

      {loading ? (
        <p style={mutedTextStyle}>{t('members.loading')}</p>
      ) : members.length === 0 ? (
        <p style={mutedTextStyle}>{t('members.empty')}</p>
      ) : (
        /* The header band and the rows are one list surface (#724): they share
           LIST_GRID_COLUMNS and scroll together, so they cannot fall out of
           line, and a narrow viewport scrolls the list instead of the page. */
        <div style={listSurfaceStyle}>
          <div className={listScrollerClass('collapse')} style={{ overflowX: 'auto' }}>
            <div className={LIST_MIN_WIDTH_CLASS} style={{ minWidth: LIST_MIN_WIDTH }}>
              <div className={LIST_GRID_ROW_CLASS} style={{ ...colHeaderStyle, ...listGrid }}>
                {listColumns.map((col) => (
                  <div key={col.key} className={CELL_CLASS[col.key]} style={col.key === 'actions' ? actionsHeaderCellStyle : cellStyle}>
                    {col.key === 'avatar' ? null : t(`members.${col.labelKey}`)}
                  </div>
                ))}
              </div>

              {members.map(renderRow)}
            </div>
          </div>
        </div>
      )}

      {communicationFor && (
        <MemberCommunicationModal memberId={communicationFor.id} memberName={communicationFor.name} onClose={() => setCommunicationFor(null)} />
      )}
      {profileFor && <MemberProfileModal member={profileFor} onClose={() => setProfileFor(null)} />}
      {detailFor && (
        <MemberDetailModal memberId={detailFor.id} memberName={detailFor.name} onClose={() => setDetailFor(null)} />
      )}

      {/* #3497: confirming a Default Payment Method change, against the persisted one.
          #4897: it says which Billing Events the change reaches. */}
      <ConfirmDialog
        open={paymentMethodConfirmOpen && !!editPaymentMethodView && !!editPaymentMethod}
        title={t('members.default_payment_method_confirm_title')}
        message={paymentMethodConfirmation ? t(`members.${paymentMethodConfirmation.message}`) : ''}
        details={editPaymentMethodView && editPaymentMethod ? (
          <DefaultPaymentMethodChange
            previous={optionFor(editPaymentMethodView.default_payment_method, editPaymentMethodView.options)}
            next={optionFor(editPaymentMethod, editPaymentMethodView.options)}
            previousLabel={defaultPaymentMethodLabel(editPaymentMethodView.default_payment_method, editPaymentMethodView.options, t('members.default_payment_method_automated'))}
            nextLabel={defaultPaymentMethodLabel(editPaymentMethod, editPaymentMethodView.options, t('members.default_payment_method_automated'))}
            previousCaption={t('members.default_payment_method_previous')}
            nextCaption={t('members.default_payment_method_new')}
            notes={(paymentMethodConfirmation?.notes ?? []).map((key) => t(`members.${key}`))}
          />
        ) : null}
        confirmLabel={t('members.default_payment_method_accept')}
        cancelLabel={t('members.cancel')}
        busy={editSaving}
        onConfirm={() => { setPaymentMethodConfirmOpen(false); saveEdit(true); }}
        onCancel={() => setPaymentMethodConfirmOpen(false)}
      />
      <ConfirmDialog
        open={confirming !== null}
        message={t(confirming?.kind === 'access_revoke' ? 'members.confirm_revoke_access' : confirming?.kind === 'revoke' ? 'members.confirm_revoke' : 'members.confirm_delete')}
        confirmLabel={t(confirming?.kind === 'access_revoke' ? 'members.action_revoke_access' : confirming?.kind === 'revoke' ? 'members.action_revoke' : 'members.delete')}
        cancelLabel={t('members.cancel')}
        onConfirm={runConfirmed}
        onCancel={() => setConfirming(null)}
        busy={confirmBusy}
      />

      {/* #3954: every invitation send is confirmed against the Member's saved email. */}
      <ConfirmDialog
        open={pendingInvite !== null}
        tone="primary"
        title={pendingInvite ? t(`members.${inviteConfirmationKeys(pendingInvite.kind).title}`) : undefined}
        message={pendingInvite ? t(`members.${inviteConfirmationKeys(pendingInvite.kind).message}`, { name: pendingInvite.name }) : ''}
        details={pendingInvite ? (
          <div style={{ fontSize: 14 }}>
            <div style={profileFieldLabelStyle}>{t('members.invite_confirm_recipient')}</div>
            <strong style={{ overflowWrap: 'anywhere' }}>{pendingInvite.email}</strong>
            {pendingInvite.showsPersonalData && <p style={{ margin: '12px 0 0' }}>{t('members.invite_confirm_personal_data')}</p>}
          </div>
        ) : null}
        confirmLabel={pendingInvite ? t(`members.${inviteConfirmationKeys(pendingInvite.kind).confirm}`) : ''}
        cancelLabel={t('members.cancel')}
        busy={inviteBusy}
        onConfirm={sendConfirmedInvite}
        onCancel={() => setPendingInvite(null)}
      />

      <MemberAccountLinkDialog
        member={accountLinkFor}
        again={!!accountLinkFor?.again}
        onClose={() => setAccountLinkFor(null)}
        onCreated={() => { setAccountVersion((v) => v + 1); load(); }}
      />

      <ConfirmDialog
        open={pendingAction !== null}
        message={t('members.unsaved_changes')}
        confirmLabel={t('members.unsaved_discard')}
        cancelLabel={t('members.cancel')}
        onConfirm={() => {
          const action = pendingAction!;
          setPendingAction(null);
          cancelEdit();
          action();
        }}
        onCancel={() => setPendingAction(null)}
      />
    </div>
  );
}

// ─── List styles (#928) ───────────────────────────────────────────────────────
// The surface, the header band, the cell insets and the dividers are the ones
// `DataTable` is built from (`listChrome`, #724), so this list cannot drift
// away from the tables that still use it. What belongs to this page is the
// grid its own columns describe, and nothing else.

/** The grid the column titles and every collapsed row share. */
const listGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center',
  gap: LIST_COLUMN_GAP,
};
const colHeaderStyle: React.CSSProperties = {
  ...listGridStyle, ...listHeaderRowStyle, ...listHeaderCellStyle,
};
const headerRowStyle: React.CSSProperties = {
  ...listGridStyle, ...listCellStyle, cursor: 'pointer', userSelect: 'none',
};
/** Keeps an over-long value inside its track instead of widening the row. */
const cellStyle: React.CSSProperties = listTruncatedCellStyle;
const nameCellStyle: React.CSSProperties = { ...cellStyle, fontWeight: 600, fontSize: 15 };
const mutedCellStyle: React.CSSProperties = { ...cellStyle, ...listMutedCellTextStyle };
/** #4856: the thumbnail's button adds nothing to how the thumbnail looks. */
const avatarButtonStyle: React.CSSProperties = {
  display: 'block', padding: 0, border: 'none', borderRadius: '50%', background: 'none', color: 'inherit', font: 'inherit', cursor: 'pointer',
};
/** Badges size themselves, so this cell only needs to not stretch them. */
const badgeCellStyle: React.CSSProperties = { minWidth: 0, display: 'flex', alignItems: 'center' };
/** #2803: the plan status badge never spills into the column beside it. */
const planStatusCellStyle: React.CSSProperties = { ...badgeCellStyle, overflow: 'hidden' };
/** #4469: the actions title sits over the ⋮ menu, against the list's right edge. */
const actionsHeaderCellStyle: React.CSSProperties = { ...cellStyle, textAlign: 'right' };
const actionsCellStyle: React.CSSProperties = {
  minWidth: 0, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 6,
};
/** A status column with nothing in it yet — the same grey it has always been. */
const noStatusStyle: React.CSSProperties = { color: '#bbb' };
const mutedTextStyle: React.CSSProperties = { color: 'var(--gd-text-muted, #6b7280)' };
/**
 * #961: the tab strip sits at the top of the expanded body, inset to the same
 * margin the card's sections use. It declares no colour, no type and no border
 * of its own — those are `components/Tabs.tsx`'s, which takes them from the
 * Theme.
 */
const tabStripWrapStyle: React.CSSProperties = { padding: '16px 24px 0' };

function chevronStyle(expanded: boolean): React.CSSProperties {
  return {
    fontSize: 14, color: '#aaa',
    transform: expanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s',
  };
}
