import React, { useEffect, useMemo, useRef, useState } from 'react';
import AiChatWidget from './AiChatWidget';
import CustomerImportPanel from './CustomerImportPanel';
import { MetaWebhookPanel } from './MetaWebhookPanel';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  User
} from 'firebase/auth';
import {
  collection,
  doc,
  onSnapshot,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch
} from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType
} from './firebase';
import {
  AgencyAnalyticsReport,
  AgencyMember,
  AgencyRole,
  CafeAnalyticsReport,
  CafeProfile,
  CafeStatus,
  CampaignMessage,
  CouponRecord,
  Customer,
  RfmSegmentKey,
  VisitRecord
} from './types';
import LandingPage from './LandingPage';
import CafeHomeCharts from './CafeHomeCharts';
import CampaignStudio from './CampaignStudio';

type TabId =
  | 'agency'
  | 'home'
  | 'reception'
  | 'campaigns'
  | 'customers'
  | 'analysis'
  | 'referrals'
  | 'payment';
type SegmentFilter = 'all' | 'regular' | 'birthday' | 'inactive';
type SalesGranularity = 'daily' | 'weekly' | 'monthly';

const AGENCY_ADMIN_EMAIL = 'doshimeet08@gmail.com';

const RFM_SEGMENTS_ORDER: { key: RfmSegmentKey; label: string; shortLabel: string; css: string }[] = [
  { key: 'champions', label: 'Champions', shortLabel: 'Champions', css: 'rfm-champions' },
  { key: 'loyal', label: 'Loyal', shortLabel: 'Loyal', css: 'rfm-loyal' },
  { key: 'potential_loyalists', label: 'Potential loyalists', shortLabel: 'Potential', css: 'rfm-potential' },
  { key: 'at_risk', label: 'At risk', shortLabel: 'At risk', css: 'rfm-at-risk' },
  { key: 'lost', label: 'Lost', shortLabel: 'Lost', css: 'rfm-lost' }
];

function getRfmCss(seg: RfmSegmentKey): string {
  return RFM_SEGMENTS_ORDER.find((s) => s.key === seg)?.css || 'rfm-all';
}

function getTrendBadge(status: AgencyAnalyticsReport['cafes'][number]['trendStatus']): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'growing':
      return { label: 'Growing', className: 'badge badge-success' };
    case 'stable':
      return { label: 'Stable', className: 'badge badge-neutral' };
    case 'declining':
      return { label: 'Declining', className: 'badge badge-danger' };
    default:
      return { label: 'Needs more days', className: 'badge badge-warn' };
  }
}

function formatInr(amount: number): string {
  return `₹${Math.round(amount).toLocaleString('en-IN')}`;
}

function formatDateTimeIst(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return `${new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata'
  }).format(dt)} IST`;
}

function formatSalesBucketLabel(raw: string, granularity: SalesGranularity): string {
  if (granularity === 'daily') {
    const dt = new Date(`${raw}T00:00:00+05:30`);
    if (Number.isNaN(dt.getTime())) return raw;
    return new Intl.DateTimeFormat('en-IN', {
      day: 'numeric',
      month: 'short',
      timeZone: 'Asia/Kolkata'
    }).format(dt);
  }
  if (granularity === 'monthly') {
    const dt = new Date(`${raw}-01T00:00:00+05:30`);
    if (Number.isNaN(dt.getTime())) return raw;
    return new Intl.DateTimeFormat('en-IN', {
      month: 'short',
      year: '2-digit',
      timeZone: 'Asia/Kolkata'
    }).format(dt);
  }
  return raw.replace(/^\d{4}-/, '');
}

function formatTriggerLabel(trigger: string): string {
  switch (trigger) {
    case 'birthday':
      return 'Birthday';
    case 'winback':
      return 'Win-Back';
    case 'regular':
      return 'Regular VIP';
    case 'festival':
      return 'Festival';
    case 'welcome':
      return 'Welcome';
    default:
      return trigger;
  }
}

function parseFlatDiscountInr(offerText: string): number {
  const match = offerText.match(/₹\s*([0-9]+(?:\.[0-9]+)?)\s*off/i);
  if (!match) return 0;
  const val = Number(match[1]);
  if (!Number.isFinite(val) || val < 0 || val > 100000) return 0;
  return val;
}

function getCohortCellStyle(pct: number): React.CSSProperties {
  const clamped = Math.max(0, Math.min(100, pct));
  const alpha = 0.08 + (clamped / 100) * 0.42;
  return {
    background: `rgba(110, 231, 183, ${alpha.toFixed(2)})`,
    color: clamped >= 50 ? '#ecfdf5' : 'var(--ink)'
  };
}

function getSegment(c: Customer): {
  key: 'birthday' | 'inactive' | 'regular' | 'new';
  label: string;
} {
  const today = new Date();
  const [, m, d] = (c.dob || '2000-01-01').split('-').map(Number);
  const bdayThisYear = new Date(today.getFullYear(), (m || 1) - 1, d || 1);
  const diffDays = Math.round((bdayThisYear.getTime() - today.getTime()) / 86400000);
  if (diffDays >= -2 && diffDays <= 7) return { key: 'birthday', label: 'Birthday Week' };

  const lastVisitMs = new Date(c.lastVisitAt || c.createdAt).getTime();
  const daysSince = Math.floor((today.getTime() - lastVisitMs) / 86400000);
  if (daysSince >= 21) return { key: 'inactive', label: 'Inactive (Win-Back)' };
  if (c.visits >= 3) return { key: 'regular', label: 'Weekly Regular' };
  return { key: 'new', label: 'New Visitor' };
}

function computeNextOffer(visits: number): string {
  const mod = visits % 5;
  if (visits >= 5 && mod === 0) return 'Milestone Reward: 1 Free Artisanal Coffee!';
  if (visits === 3) return 'Visit #3 Perk: Free Brownie / Add-on!';
  if (visits === 1) return 'Visit #2 Bonus: 15% Off on your next order';
  return `${5 - mod} more visit${5 - mod === 1 ? '' : 's'} to Free Coffee`;
}

function maskPhone(phone: string): string {
  if (phone.length < 6) return phone;
  return `${phone.slice(0, 2)}••••${phone.slice(-4)}`;
}

function formatRelativeDay(iso: string): string {
  const diffDays = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000));
  if (diffDays === 0) return 'Last: Today';
  if (diffDays === 1) return 'Last: Yesterday';
  if (diffDays < 14) return `Last: ${diffDays} days ago`;
  return `Last: ${Math.floor(diffDays / 7)} weeks ago`;
}

function toSlug(input: string): string {
  const base = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 36);
  if (base.length >= 2) return base;
  return `cafe-${Math.floor(100 + Math.random() * 900)}`;
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isEmbedded, setIsEmbedded] = useState(false);
  const [standaloneUrl, setStandaloneUrl] = useState('');

  const [activeTab, setActiveTab] = useState<TabId>('agency');
  const [showLanding, setShowLanding] = useState(false);

  const [cafes, setCafes] = useState<CafeProfile[]>([]);
  const [selectedCafeId, setSelectedCafeId] = useState<string | null>(null);
  const [inspectCafeId, setInspectCafeId] = useState<string | null>(null);
  const [cafeSearch, setCafeSearch] = useState('');
  const [inspectorTab, setInspectorTab] = useState<'records' | 'stats'>('records');
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [messages, setMessages] = useState<CampaignMessage[]>([]);
  const [visits, setVisits] = useState<VisitRecord[]>([]);
  const [coupons, setCoupons] = useState<CouponRecord[]>([]);
  const [cafeReports, setCafeReports] = useState<Record<string, CafeAnalyticsReport>>({});
  const [agencyReport, setAgencyReport] = useState<AgencyAnalyticsReport | null>(null);

  // Agency: Create Cafe Owner Account form
  const [newCafeName, setNewCafeName] = useState('');
  const [newCafeCity, setNewCafeCity] = useState('Mumbai');
  const [newCafeOwnerEmail, setNewCafeOwnerEmail] = useState('');
  const [newCafeAvgOrder, setNewCafeAvgOrder] = useState('350');

  // Reception: Register customer at counter (No QR)
  const [custName, setCustName] = useState('');
  const [custPhone, setCustPhone] = useState('');
  const [custDob, setCustDob] = useState('');
  const [cardIdInput, setCardIdInput] = useState('');
  const [firstBillInput, setFirstBillInput] = useState('350');
  const [custOptIn, setCustOptIn] = useState(true);

  // Reception: Lookup existing customer by Card ID or Phone
  const [lookupQuery, setLookupQuery] = useState('');
  const [activeCustomerId, setActiveCustomerId] = useState<string | null>(null);
  const [visitBillAmount, setVisitBillAmount] = useState('350');

  // Stats & AI
  const [segmentFilter, setSegmentFilter] = useState<SegmentFilter>('all');
  const [rfmFilter, setRfmFilter] = useState<'all' | RfmSegmentKey>('all');
  const [salesGranularity, setSalesGranularity] = useState<SalesGranularity>('daily');
  const [festival, setFestival] = useState('diwali');
  const [customerSearch, setCustomerSearch] = useState('');
  const [referralOfferText, setReferralOfferText] = useState(
    'Bring a friend for their first coffee and enjoy 15% OFF both bills! Show your 4-digit Card ID at the counter.'
  );
  const [referralCopied, setReferralCopied] = useState(false);

  // AI Message Composer & Smart Schedule
  const [aiTrigger, setAiTrigger] = useState<'birthday' | 'winback' | 'regular' | 'festival'>('winback');
  const [aiCustomHint, setAiCustomHint] = useState('');
  const [aiDraftMessage, setAiDraftMessage] = useState('');
  const [aiDraftSource, setAiDraftSource] = useState<'gemini' | 'template' | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [scheduleRecs, setScheduleRecs] = useState<{
    basedOnVisits: number;
    peakVisitHourIst: string;
    bestDay: string;
    recommendations: {
      triggerType: string;
      recommendedTimeIst: string;
      cadence: string;
      reason: string;
    }[];
  } | null>(null);
  const [autoScheduleEnabled, setAutoScheduleEnabled] = useState<Record<string, boolean>>({
    birthday: true,
    winback: true,
    regular: false
  });

  const [busy, setBusy] = useState(false);
  const [pythonBusy, setPythonBusy] = useState(false);
  const [agencyBusy, setAgencyBusy] = useState(false);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const autoLoadedAnalysisRef = useRef<Set<string>>(new Set());

  const [agencyRole, setAgencyRole] = useState<AgencyRole | 'cafe_owner' | null>(null);
  const [canApproveDeleteFlag, setCanApproveDeleteFlag] = useState(false);
  const [teamMembers, setTeamMembers] = useState<AgencyMember[]>([]);
  const [teamBusy, setTeamBusy] = useState(false);
  const [showAddTeamRole, setShowAddTeamRole] = useState<'manager' | 'employee' | null>(null);
  const [teamName, setTeamName] = useState('');
  const [teamEmail, setTeamEmail] = useState('');
  const [deletingCafeId, setDeletingCafeId] = useState<string | null>(null);
  const [deleteModalCafe, setDeleteModalCafe] = useState<CafeProfile | null>(null);
  const [deleteOtpApprover, setDeleteOtpApprover] = useState(AGENCY_ADMIN_EMAIL);
  const [deleteOtpCode, setDeleteOtpCode] = useState('');
  const [deleteOtpSentTo, setDeleteOtpSentTo] = useState<string | null>(null);
  const [deleteOtpBusy, setDeleteOtpBusy] = useState(false);
  const [deleteOtpError, setDeleteOtpError] = useState<string | null>(null);

  const isPrimaryAdmin =
    Boolean(user?.emailVerified) && (user?.email || '').toLowerCase() === AGENCY_ADMIN_EMAIL;
  const isAgencyStaff =
    Boolean(user?.emailVerified) &&
    (isPrimaryAdmin || agencyRole === 'admin' || agencyRole === 'manager' || agencyRole === 'employee');
  const canManageCafes =
    Boolean(user?.emailVerified) && (isPrimaryAdmin || agencyRole === 'admin' || agencyRole === 'manager');
  const canApproveDelete = canManageCafes || (isAgencyStaff && canApproveDeleteFlag);
  // Kept named isAgencyAdmin so agency portal, Agency AI, and preset controls follow the staff/manager hierarchy cleanly
  const isAgencyAdmin = isAgencyStaff;
  const roleLabel = isPrimaryAdmin || agencyRole === 'admin'
    ? 'Admin'
    : agencyRole === 'manager'
      ? 'Manager'
      : agencyRole === 'employee'
        ? 'Employee'
        : user?.email || 'Account';

  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.hostname === '127.0.0.1') {
      url.hostname = 'localhost';
      window.location.replace(url.toString());
      return;
    }
    setStandaloneUrl(url.toString());
    try {
      setIsEmbedded(window.self !== window.top);
    } catch {
      setIsEmbedded(true);
    }
  }, []);

  useEffect(() => {
    let unsubCafes: (() => void) | null = null;
    let unsubCusts: (() => void) | null = null;
    let unsubMsgs: (() => void) | null = null;
    let unsubVisits: (() => void) | null = null;
    let unsubCoupons: (() => void) | null = null;
    let authSeq = 0;

    const cleanupSubs = () => {
      unsubCafes?.();
      unsubCusts?.();
      unsubMsgs?.();
      unsubVisits?.();
      unsubCoupons?.();
      unsubCafes = null;
      unsubCusts = null;
      unsubMsgs = null;
      unsubVisits = null;
      unsubCoupons = null;
    };

    const unsubAuth = onAuthStateChanged(auth, async (currentUser) => {
      const seq = ++authSeq;
      cleanupSubs();

      setUser(currentUser);
      setAuthReady(true);

      if (!currentUser) {
        setAgencyRole(null);
        setTeamMembers([]);
        setCafes([]);
        setCustomers([]);
        setMessages([]);
        setVisits([]);
        setCoupons([]);
        setCafeReports({});
        setAgencyReport(null);
        setAnalysisError(null);
        autoLoadedAnalysisRef.current.clear();
        setRfmFilter('all');
        setActiveTab('agency');
        return;
      }

      if (currentUser.emailVerified !== true) {
        setAgencyRole(null);
        setTeamMembers([]);
        setCafes([]);
        setCustomers([]);
        setMessages([]);
        setVisits([]);
        setCoupons([]);
        setCafeReports({});
        setAgencyReport(null);
        setAnalysisError(null);
        autoLoadedAnalysisRef.current.clear();
        setRfmFilter('all');
        setActiveTab('home');
        setErrorMsg('Please verify your Google email address before accessing your cafe dashboard.');
        return;
      }

      if (
        ['#features', '#analytics', '#how-it-works', '#pricing', '#faq', '#top'].includes(
          window.location.hash
        )
      ) {
        window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
      }

      const email = (currentUser.email || '').toLowerCase();
      let resolvedRole: AgencyRole | 'cafe_owner' = email === AGENCY_ADMIN_EMAIL ? 'admin' : 'cafe_owner';
      let resolvedCanApproveDelete = resolvedRole === 'admin';

      if (resolvedRole !== 'admin') {
        try {
          const token = await currentUser.getIdToken();
          const res = await fetch('/api/me', {
            headers: { Authorization: `Bearer ${token}` }
          });
          if (res.ok) {
            const data = await res.json();
            if (data.role === 'admin' || data.role === 'manager' || data.role === 'employee') {
              resolvedRole = data.role;
              resolvedCanApproveDelete = data.canApproveDelete === true;
            }
          }
        } catch {
          // Fall back to cafe_owner if /api/me is temporarily unreachable
        }
      }

      if (seq !== authSeq) return;

      const staff = resolvedRole === 'admin' || resolvedRole === 'manager' || resolvedRole === 'employee';
      setAgencyRole(resolvedRole);
      setCanApproveDeleteFlag(resolvedCanApproveDelete);
      setActiveTab(staff ? 'agency' : 'home');

      if (staff) {
        try {
          const token = await currentUser.getIdToken();
          const teamRes = await fetch('/api/team', {
            headers: { Authorization: `Bearer ${token}` }
          });
          if (teamRes.ok && seq === authSeq) {
            const teamData = await teamRes.json();
            setTeamMembers(Array.isArray(teamData.members) ? teamData.members : []);
          }
        } catch {
          // Non-fatal
        }
      } else {
        setTeamMembers([]);
      }

      if (seq !== authSeq) return;

      const cafesQ = staff
        ? query(collection(db, 'cafes'))
        : query(collection(db, 'cafes'), where('ownerEmail', '==', email));

      unsubCafes = onSnapshot(
        cafesQ,
        (snap) => {
          const rows = snap.docs
            .map((d) => ({
              id: d.id,
              ...(d.data() as Omit<CafeProfile, 'id'>)
            }))
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
          setCafes(rows);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'cafes')
      );

      const custsQ = staff
        ? query(collection(db, 'customers'))
        : query(collection(db, 'customers'), where('ownerEmail', '==', email));

      unsubCusts = onSnapshot(
        custsQ,
        (snap) => {
          const rows = snap.docs
            .map((d) => ({
              id: d.id,
              ...(d.data() as Omit<Customer, 'id'>)
            }))
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          setCustomers(rows);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'customers')
      );

      const msgsQ = staff
        ? query(collection(db, 'messages'))
        : query(collection(db, 'messages'), where('ownerEmail', '==', email));

      unsubMsgs = onSnapshot(
        msgsQ,
        (snap) => {
          const rows = snap.docs
            .map((d) => ({
              id: d.id,
              ...(d.data() as Omit<CampaignMessage, 'id'>)
            }))
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
          setMessages(rows);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'messages')
      );

      const visitsQ = staff
        ? query(collection(db, 'visits'))
        : query(collection(db, 'visits'), where('ownerEmail', '==', email));

      unsubVisits = onSnapshot(
        visitsQ,
        (snap) => {
          const rows = snap.docs
            .map((d) => ({
              id: d.id,
              ...(d.data() as Omit<VisitRecord, 'id'>)
            }))
            .sort((a, b) => (b.visitedAt || b.createdAt).localeCompare(a.visitedAt || a.createdAt));
          setVisits(rows);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'visits')
      );

      const couponsQ = staff
        ? query(collection(db, 'coupons'))
        : query(collection(db, 'coupons'), where('ownerEmail', '==', email));

      unsubCoupons = onSnapshot(
        couponsQ,
        (snap) => {
          const rows = snap.docs
            .map((d) => ({
              id: d.id,
              ...(d.data() as Omit<CouponRecord, 'id'>)
            }))
            .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
          setCoupons(rows);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'coupons')
      );
    });

    return () => {
      authSeq += 1;
      unsubAuth();
      cleanupSubs();
    };
  }, []);

  const activeCafe = useMemo(() => {
    if (cafes.length === 0) return null;
    if (selectedCafeId) {
      const found = cafes.find((c) => c.id === selectedCafeId);
      if (found) return found;
    }
    return cafes[0];
  }, [cafes, selectedCafeId]);

  const cafeCustomers = useMemo(() => {
    if (!activeCafe) return [];
    return customers.filter((c) => c.cafeId === activeCafe.id);
  }, [customers, activeCafe]);

  const cafeMessages = useMemo(() => {
    if (!activeCafe) return [];
    return messages.filter((m) => m.cafeId === activeCafe.id);
  }, [messages, activeCafe]);

  const cafeVisits = useMemo(() => {
    if (!activeCafe) return [];
    return visits.filter((v) => v.cafeId === activeCafe.id);
  }, [visits, activeCafe]);

  const cafeCoupons = useMemo(() => {
    if (!activeCafe) return [];
    return coupons.filter((cp) => cp.cafeId === activeCafe.id);
  }, [coupons, activeCafe]);

  const activeReport = activeCafe ? cafeReports[activeCafe.id] || null : null;

  useEffect(() => {
    if (!user?.emailVerified || !activeCafe || (activeTab !== 'analysis' && activeTab !== 'home')) {
      return;
    }
    if (cafeReports[activeCafe.id] || pythonBusy) return;
    if (autoLoadedAnalysisRef.current.has(activeCafe.id)) return;
    autoLoadedAnalysisRef.current.add(activeCafe.id);
    void handleRunCafeAnalytics(activeCafe, { silent: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, activeCafe?.id, activeTab, cafeReports, pythonBusy]);

  const rfmByCustomerId = useMemo(() => {
    const map = new Map<string, CafeAnalyticsReport['rfm']['customers'][number]>();
    if (activeReport?.rfm?.customers) {
      for (const row of activeReport.rfm.customers) {
        map.set(row.id, row);
      }
    }
    return map;
  }, [activeReport]);

  const activeCustomer = useMemo(
    () => cafeCustomers.find((c) => c.id === activeCustomerId) || null,
    [cafeCustomers, activeCustomerId]
  );

  const filteredCustomers = useMemo(() => {
    const q = customerSearch.trim().toLowerCase();
    return cafeCustomers.filter((c) => {
      const matchesSeg =
        rfmFilter !== 'all' && activeReport
          ? rfmByCustomerId.get(c.id)?.segment === rfmFilter
          : segmentFilter === 'all' || getSegment(c).key === segmentFilter;
      if (!matchesSeg) return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.loyaltyId.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q)
      );
    });
  }, [cafeCustomers, segmentFilter, rfmFilter, activeReport, rfmByCustomerId, customerSearch]);

  const filteredCafes = useMemo(() => {
    const q = cafeSearch.trim().toLowerCase();
    if (!q) return cafes;
    return cafes.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.ownerEmail.toLowerCase().includes(q) ||
        c.city.toLowerCase().includes(q)
    );
  }, [cafes, cafeSearch]);

  const inspectedCafe = useMemo(
    () => cafes.find((c) => c.id === inspectCafeId) || cafes[0] || null,
    [cafes, inspectCafeId]
  );

  const inspectedCustomers = useMemo(
    () => (inspectedCafe ? customers.filter((c) => c.cafeId === inspectedCafe.id) : []),
    [customers, inspectedCafe]
  );

  const isCafePaused = !isAgencyAdmin && activeCafe?.status === 'paused';

  async function ensureSignedIn(): Promise<User | null> {
    if (auth.currentUser) return auth.currentUser;
    setAuthError(null);
    setErrorMsg(null);
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      return cred.user;
    } catch (err: unknown) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code: string }).code)
          : '';
      if (
        code === 'auth/popup-blocked' ||
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/unauthorized-domain'
      ) {
        setAuthError(
          `Sign-in popup could not complete (${code}). Open this app in a standalone browser tab to sign in.`
        );
      } else {
        setAuthError(err instanceof Error ? err.message : 'Google Sign-In failed.');
      }
      return null;
    }
  }

  async function handleCreateCafe(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setBannerMsg(null);
    setBusy(true);

    try {
      const u = await ensureSignedIn();
      if (!u) return;

      const ownerEmail = newCafeOwnerEmail.trim().toLowerCase();
      if (!ownerEmail.includes('@') || !ownerEmail.includes('.')) {
        setErrorMsg('Enter a valid Google email for the cafe owner.');
        return;
      }

      let slug = toSlug(newCafeName);
      if (cafes.some((c) => c.slug === slug)) {
        slug = `${slug.slice(0, 32)}-${Math.floor(100 + Math.random() * 900)}`;
      }
      const cafeId = `cafe_${slug}`;
      const payload: Omit<CafeProfile, 'id'> = {
        ownerId: u.uid,
        ownerEmail,
        name: newCafeName.trim(),
        slug,
        city: newCafeCity.trim() || 'Mumbai',
        loyaltyMode: 'physical_card',
        status: isAgencyAdmin ? 'active' : 'pilot',
        avgOrderInr: Math.max(50, Number(newCafeAvgOrder) || 350),
        createdAt: new Date().toISOString()
      };

      await setDoc(doc(db, 'cafes', cafeId), payload);
      setSelectedCafeId(cafeId);
      setNewCafeName('');
      setNewCafeOwnerEmail('');
      setBannerMsg(
        `Created account for "${payload.name}" (Login email: ${ownerEmail}). They can now sign in and record visits.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to create cafe owner account.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSeedAgencyAccounts() {
    setBusy(true);
    setErrorMsg(null);
    try {
      const u = await ensureSignedIn();
      if (!u) return;

      const now = new Date();
      const inThreeDays = new Date(now.getTime() + 3 * 86400000);
      const bdayDob = `1997-${String(inThreeDays.getMonth() + 1).padStart(2, '0')}-${String(
        inThreeDays.getDate()
      ).padStart(2, '0')}`;
      const thirtyDaysAgo = new Date(now.getTime() - 28 * 86400000).toISOString();
      const twoDaysAgo = new Date(now.getTime() - 2 * 86400000).toISOString();

      const demoCafes: (Omit<CafeProfile, 'id'> & { id: string })[] = [
        {
          id: 'cafe_roast-co',
          ownerId: u.uid,
          ownerEmail: (u.email || AGENCY_ADMIN_EMAIL).toLowerCase(),
          name: 'Roast & Co. Cafe',
          slug: 'roast-co',
          city: 'Mumbai',
          loyaltyMode: 'physical_card',
          status: 'active',
          avgOrderInr: 380,
          createdAt: new Date(now.getTime() - 9000).toISOString()
        },
        {
          id: 'cafe_chai-bar',
          ownerId: u.uid,
          ownerEmail: 'chaibar.owner@example.com',
          name: 'Chai Bar & Bakery',
          slug: 'chai-bar',
          city: 'Pune',
          loyaltyMode: 'physical_card',
          status: 'pilot',
          avgOrderInr: 260,
          createdAt: new Date(now.getTime() - 6000).toISOString()
        },
        {
          id: 'cafe_brew-house',
          ownerId: u.uid,
          ownerEmail: 'brewhouse.owner@example.com',
          name: 'Brew House Roastery',
          slug: 'brew-house',
          city: 'Bengaluru',
          loyaltyMode: 'physical_card',
          status: 'pilot',
          avgOrderInr: 450,
          createdAt: new Date(now.getTime() - 3000).toISOString()
        }
      ];

      const batch = writeBatch(db);
      for (const c of demoCafes) {
        if (!cafes.some((existing) => existing.id === c.id)) {
          const { id, ...rest } = c;
          batch.set(doc(db, 'cafes', id), rest);
        }
      }

      const demoCustomers: Omit<Customer, 'id'>[] = [
        {
          ownerId: u.uid,
          ownerEmail: demoCafes[0].ownerEmail,
          cafeId: demoCafes[0].id,
          loyaltyId: '4829',
          name: 'Aarav Mehta',
          phone: '9820148290',
          dob: bdayDob,
          cardType: 'physical',
          visits: 4,
          totalSpentInr: 1640,
          lastVisitAt: twoDaysAgo,
          pendingCheckIn: false,
          activeOffer: 'Birthday Week: Free Coffee + Brownie with 2 friends',
          offerRedeemed: false,
          optedInWhatsApp: true,
          createdAt: new Date(now.getTime() - 5000).toISOString()
        },
        {
          ownerId: u.uid,
          ownerEmail: demoCafes[0].ownerEmail,
          cafeId: demoCafes[0].id,
          loyaltyId: '7310',
          name: 'Priya Nair',
          phone: '9811273104',
          dob: '1996-07-14',
          cardType: 'physical',
          visits: 6,
          totalSpentInr: 2450,
          lastVisitAt: twoDaysAgo,
          pendingCheckIn: false,
          activeOffer: 'Weekly VIP: Free Size Upgrade on any brew',
          offerRedeemed: false,
          optedInWhatsApp: true,
          createdAt: new Date(now.getTime() - 4000).toISOString()
        },
        {
          ownerId: u.uid,
          ownerEmail: demoCafes[0].ownerEmail,
          cafeId: demoCafes[0].id,
          loyaltyId: '9104',
          name: 'Kabir Joshi',
          phone: '9899091042',
          dob: '1995-11-02',
          cardType: 'physical',
          visits: 2,
          totalSpentInr: 720,
          lastVisitAt: thirtyDaysAgo,
          pendingCheckIn: false,
          activeOffer: 'Monthly Win-Back: Flat ₹100 Off on orders above ₹299',
          offerRedeemed: false,
          optedInWhatsApp: true,
          createdAt: new Date(now.getTime() - 3000).toISOString()
        },
        {
          ownerId: u.uid,
          ownerEmail: demoCafes[1].ownerEmail,
          cafeId: demoCafes[1].id,
          loyaltyId: '5521',
          name: 'Riya Deshmukh',
          phone: '9765455210',
          dob: bdayDob,
          cardType: 'physical',
          visits: 5,
          totalSpentInr: 1320,
          lastVisitAt: twoDaysAgo,
          pendingCheckIn: false,
          activeOffer: 'Free Bun Maska on Visit #5',
          offerRedeemed: false,
          optedInWhatsApp: true,
          createdAt: new Date(now.getTime() - 2000).toISOString()
        }
      ];

      for (const s of demoCustomers) {
        if (!customers.some((c) => c.cafeId === s.cafeId && c.loyaltyId === s.loyaltyId)) {
          batch.set(doc(collection(db, 'customers')), s);
        }
      }

      await batch.commit();
      setBannerMsg('Loaded 3 sample cafe accounts and customer records.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load sample accounts.');
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateCafeStatus(cafeItem: CafeProfile, status: CafeStatus) {
    try {
      await updateDoc(doc(db, 'cafes', cafeItem.id), { status });
      setBannerMsg(`${cafeItem.name} status updated to ${status}.`);
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `cafes/${cafeItem.id}`);
    }
  }

  function openDeleteCafeModal(cafeItem: CafeProfile) {
    if (!canApproveDelete || !user) return;
    setDeleteModalCafe(cafeItem);
    setDeleteOtpApprover((user.email || AGENCY_ADMIN_EMAIL).toLowerCase());
    setDeleteOtpCode('');
    setDeleteOtpSentTo(null);
    setDeleteOtpError(null);
  }

  async function handleSendDeleteOtp() {
    if (!deleteModalCafe || !user) return;
    setDeleteOtpBusy(true);
    setDeleteOtpError(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/cafes/${encodeURIComponent(deleteModalCafe.id)}/delete-otp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ approverEmail: deleteOtpApprover })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed to send Delete OTP.');
      }
      setDeleteOtpSentTo(data.approverEmail || deleteOtpApprover);
      setBannerMsg(`6-digit Delete OTP sent to ${data.approverEmail || deleteOtpApprover}.`);
    } catch (err) {
      setDeleteOtpError(err instanceof Error ? err.message : 'Failed to send Delete OTP.');
    } finally {
      setDeleteOtpBusy(false);
    }
  }

  async function handleConfirmDeleteCafe(e: React.FormEvent) {
    e.preventDefault();
    if (!deleteModalCafe || !user) return;
    const cleanOtp = deleteOtpCode.trim();
    if (!/^\d{6}$/.test(cleanOtp)) {
      setDeleteOtpError('Please enter the 6-digit OTP code.');
      return;
    }
    const targetCafe = deleteModalCafe;
    setDeletingCafeId(targetCafe.id);
    setDeleteOtpBusy(true);
    setDeleteOtpError(null);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/cafes/${encodeURIComponent(targetCafe.id)}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ otp: cleanOtp })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed to delete cafe.');
      }
      if (selectedCafeId === targetCafe.id) setSelectedCafeId(null);
      if (inspectCafeId === targetCafe.id) setInspectCafeId(null);
      setCafeReports((prev) => {
        const next = { ...prev };
        delete next[targetCafe.id];
        return next;
      });
      const counts = data.deletedCounts || {};
      setBannerMsg(
        `Deleted "${targetCafe.name}" (approved by ${data.approvedBy || deleteOtpApprover}) — ${counts.customers || 0} customers, ${counts.visits || 0} visits, ${counts.messages || 0} messages, ${counts.coupons || 0} coupons removed.`
      );
      setDeleteModalCafe(null);
      setDeleteOtpCode('');
      setDeleteOtpSentTo(null);
    } catch (err) {
      setDeleteOtpError(err instanceof Error ? err.message : 'Failed to delete cafe.');
    } finally {
      setDeletingCafeId(null);
      setDeleteOtpBusy(false);
    }
  }

  async function handleToggleDeleteOtp(member: AgencyMember) {
    if (!user || !canManageCafes || member.role !== 'employee') return;
    setTeamBusy(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const token = await user.getIdToken();
      const nextVal = !member.canApproveDelete;
      const res = await fetch(`/api/team/${encodeURIComponent(member.email)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ canApproveDelete: nextVal })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed to update Delete OTP permission.');
      }
      const updated: AgencyMember = data.member;
      setTeamMembers((prev) => prev.map((m) => (m.email === updated.email ? updated : m)));
      setBannerMsg(
        `${updated.name || updated.email}: Delete OTP approval ${updated.canApproveDelete ? 'enabled' : 'disabled'}.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update permission.');
    } finally {
      setTeamBusy(false);
    }
  }

  async function handleAddTeamMember(e: React.FormEvent) {
    e.preventDefault();
    if (!user || !showAddTeamRole || !canManageCafes) return;
    const cleanEmail = teamEmail.trim().toLowerCase();
    const cleanName = teamName.trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setErrorMsg('Please enter a valid Google email address.');
      return;
    }
    setTeamBusy(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/team', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          email: cleanEmail,
          name: cleanName,
          role: showAddTeamRole
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed to add team member.');
      }
      const added: AgencyMember = data.member;
      setTeamMembers((prev) =>
        [...prev.filter((m) => m.email !== added.email), added].sort(
          (a, b) => a.role.localeCompare(b.role) || a.email.localeCompare(b.email)
        )
      );
      setBannerMsg(
        `Added ${added.name} (${added.email}) as ${added.role === 'manager' ? 'Manager' : 'Employee'}.`
      );
      setTeamEmail('');
      setTeamName('');
      setShowAddTeamRole(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to add team member.');
    } finally {
      setTeamBusy(false);
    }
  }

  async function handleRemoveTeamMember(member: AgencyMember) {
    if (!user || !canManageCafes) return;
    const confirmed = window.confirm(
      `Remove ${member.name || member.email} (${member.role}) from the team?`
    );
    if (!confirmed) return;
    setTeamBusy(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/team/${encodeURIComponent(member.email)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed to remove team member.');
      }
      setTeamMembers((prev) => prev.filter((m) => m.email !== member.email));
      setBannerMsg(`Removed ${member.email} from the team.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to remove team member.');
    } finally {
      setTeamBusy(false);
    }
  }

  async function handleRegisterCustomerAtCounter(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setBannerMsg(null);
    setBusy(true);

    try {
      const u = await ensureSignedIn();
      if (!u) return;
      if (!activeCafe) {
        setErrorMsg('No cafe account is assigned yet. Ask your Agency Admin to create your cafe account.');
        return;
      }
      if (isCafePaused) {
        setErrorMsg('This cafe account is paused.');
        return;
      }

      const cleanPhone = custPhone.trim();
      if (!/^[0-9]{10}$/.test(cleanPhone)) {
        setErrorMsg('Enter a valid 10-digit WhatsApp mobile number.');
        return;
      }
      if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(custDob)) {
        setErrorMsg('Select a valid birthdate.');
        return;
      }

      const existing = cafeCustomers.find((c) => c.phone === cleanPhone);
      if (existing) {
        setActiveCustomerId(existing.id);
        setLookupQuery(existing.loyaltyId);
        setBannerMsg(`${existing.name} is already registered (Card ID #${existing.loyaltyId}). Ready to log visit below.`);
        return;
      }

      let loyaltyId = cardIdInput.trim();
      if (loyaltyId) {
        if (!/^[0-9]{4}$/.test(loyaltyId)) {
          setErrorMsg('Card / Loyalty ID must be 4 digits (e.g. 4829), or leave blank to auto-generate.');
          return;
        }
        if (cafeCustomers.some((c) => c.loyaltyId === loyaltyId)) {
          setErrorMsg(`Card ID #${loyaltyId} is already assigned to another guest in ${activeCafe.name}.`);
          return;
        }
      } else {
        do {
          loyaltyId = String(Math.floor(1000 + Math.random() * 9000));
        } while (cafeCustomers.some((c) => c.loyaltyId === loyaltyId));
      }

      const initialBill = Math.max(0, Number(firstBillInput) || 0);
      if (initialBill > 1000000) {
        setErrorMsg('Bill amount must be ₹10,00,000 or less.');
        return;
      }

      const nowIso = new Date().toISOString();
      const payload: Omit<Customer, 'id'> = {
        ownerId: activeCafe.ownerId,
        ownerEmail: activeCafe.ownerEmail,
        cafeId: activeCafe.id,
        loyaltyId,
        name: custName.trim().slice(0, 80),
        phone: cleanPhone,
        dob: custDob,
        cardType: 'physical',
        visits: 1,
        totalSpentInr: initialBill,
        lastVisitAt: nowIso,
        pendingCheckIn: false,
        activeOffer: computeNextOffer(1),
        offerRedeemed: false,
        optedInWhatsApp: custOptIn,
        createdAt: nowIso
      };

      const docRef = doc(collection(db, 'customers'));
      const visitRef = doc(collection(db, 'visits'));
      const batch = writeBatch(db);

      batch.set(docRef, payload);
      batch.set(visitRef, {
        ownerId: activeCafe.ownerId,
        ownerEmail: activeCafe.ownerEmail,
        cafeId: activeCafe.id,
        customerId: docRef.id,
        customerName: payload.name,
        loyaltyId,
        grossAmountInr: initialBill,
        discountAmountInr: 0,
        netAmountInr: initialBill,
        couponId: '',
        isFirstVisit: true,
        visitedAt: nowIso,
        createdAt: nowIso
      });

      if (custOptIn) {
        const msgRef = doc(collection(db, 'messages'));
        batch.set(msgRef, {
          ownerId: activeCafe.ownerId,
          ownerEmail: activeCafe.ownerEmail,
          cafeId: activeCafe.id,
          customerId: docRef.id,
          customerName: payload.name,
          loyaltyId,
          category: 'Utility',
          triggerType: 'verification',
          costInr: 0.11,
          body: `Welcome to ${activeCafe.name}! Your Physical Card ID is ${loyaltyId}. Visit #1 (₹${initialBill}) recorded. Next: ${payload.activeOffer}`.slice(0, 500),
          createdAt: nowIso
        });
      }

      await batch.commit();

      setActiveCustomerId(docRef.id);
      setLookupQuery(loyaltyId);
      setCustName('');
      setCustPhone('');
      setCustDob('');
      setCardIdInput('');
      setBannerMsg(`Registered ${payload.name} with Card ID #${loyaltyId} and logged Visit #1 (${formatInr(initialBill)}).`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to register customer.');
    } finally {
      setBusy(false);
    }
  }

  function handleLookupCustomer(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    const q = lookupQuery.trim();
    const found = cafeCustomers.find(
      (c) => c.loyaltyId === q || c.phone === q || c.phone.endsWith(q)
    );
    if (!found) {
      setErrorMsg(`No customer found for "${q}" in ${activeCafe?.name || 'this cafe'}.`);
      return;
    }
    setActiveCustomerId(found.id);
  }

  async function handleLogRepeatVisit(redeemOffer: boolean) {
    if (!activeCustomer || !activeCafe) return;
    if (isCafePaused) {
      setErrorMsg('This cafe account is paused.');
      return;
    }
    const u = await ensureSignedIn();
    if (!u) return;

    setBusy(true);
    setErrorMsg(null);
    try {
      const bill = Math.max(0, Number(visitBillAmount) || 0);
      const couponToRedeem = redeemOffer
        ? cafeCoupons.find((cp) => cp.customerId === activeCustomer.id && cp.status === 'issued') || null
        : null;
      const appliedDiscount = couponToRedeem
        ? Math.max(0, Number(couponToRedeem.discountValueInr) || 0)
        : 0;
      const grossAmountInr = bill + appliedDiscount;
      if (bill > 1000000 || grossAmountInr > 1000000) {
        setErrorMsg('Bill amount must be ₹10,00,000 or less.');
        return;
      }

      const nextVisits = Math.floor(activeCustomer.visits) + 1;
      const nextOffer = computeNextOffer(nextVisits);
      const nowIso = new Date().toISOString();
      const visitRef = doc(collection(db, 'visits'));
      const msgRef = doc(collection(db, 'messages'));
      const batch = writeBatch(db);

      batch.update(doc(db, 'customers', activeCustomer.id), {
        visits: nextVisits,
        totalSpentInr: activeCustomer.totalSpentInr + bill,
        lastVisitAt: nowIso,
        activeOffer: nextOffer,
        offerRedeemed: redeemOffer ? false : activeCustomer.offerRedeemed
      });

      batch.set(visitRef, {
        ownerId: activeCafe.ownerId,
        ownerEmail: activeCafe.ownerEmail,
        cafeId: activeCafe.id,
        customerId: activeCustomer.id,
        customerName: activeCustomer.name.slice(0, 80),
        loyaltyId: activeCustomer.loyaltyId,
        grossAmountInr,
        discountAmountInr: appliedDiscount,
        netAmountInr: bill,
        couponId: couponToRedeem ? couponToRedeem.id : '',
        isFirstVisit: false,
        visitedAt: nowIso,
        createdAt: nowIso
      });

      if (couponToRedeem) {
        batch.update(doc(db, 'coupons', couponToRedeem.id), {
          status: 'redeemed',
          redeemedAt: nowIso,
          redeemedVisitId: visitRef.id,
          redeemedBillInr: bill
        });
      }

      const body = couponToRedeem
        ? `Visit #${nextVisits} logged at ${activeCafe.name} (Bill ₹${bill}) & offer redeemed! Next: ${nextOffer}`.slice(0, 500)
        : `Visit #${nextVisits} logged at ${activeCafe.name} (Bill ₹${bill}). Next: ${nextOffer}`.slice(0, 500);

      batch.set(msgRef, {
        ownerId: activeCafe.ownerId,
        ownerEmail: activeCafe.ownerEmail,
        cafeId: activeCafe.id,
        customerId: activeCustomer.id,
        customerName: activeCustomer.name.slice(0, 80),
        loyaltyId: activeCustomer.loyaltyId,
        category: 'Utility',
        triggerType: 'verification',
        costInr: 0.11,
        body,
        createdAt: nowIso
      });

      await batch.commit();

      if (redeemOffer && couponToRedeem) {
        const discountNote = appliedDiscount > 0 ? ` (${formatInr(appliedDiscount)} discount recorded)` : '';
        setBannerMsg(
          `Logged Visit #${nextVisits} for ${activeCustomer.name} (Card #${activeCustomer.loyaltyId}) & redeemed "${couponToRedeem.campaignName}"${discountNote}.`
        );
      } else if (redeemOffer && !couponToRedeem) {
        setBannerMsg(
          `Logged Visit #${nextVisits} for ${activeCustomer.name} (${formatInr(bill)}). No active WhatsApp coupon was found to redeem, so the visit was saved cleanly without a coupon.`
        );
      } else {
        setBannerMsg(`Logged Visit #${nextVisits} for ${activeCustomer.name} (Card #${activeCustomer.loyaltyId}).`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to log visit.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRunCafeAnalytics(
    targetCafe?: CafeProfile,
    options?: { silent?: boolean }
  ) {
    const cafeToAnalyze = targetCafe || activeCafe;
    if (!cafeToAnalyze) return;
    const u = await ensureSignedIn();
    if (!u) return;

    setPythonBusy(true);
    setAnalysisError(null);
    if (!options?.silent) {
      setErrorMsg(null);
    }
    try {
      const idToken = await u.getIdToken();
      const res = await fetch('/api/analytics/cafe', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({ cafeId: cafeToAnalyze.id })
      });
      const rawText = await res.text();
      let data: Partial<CafeAnalyticsReport> & { error?: string; detail?: string } = {};
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        data = {};
      }
      if (!res.ok) {
        throw new Error(data.error || data.detail || `Analytics request failed (HTTP ${res.status})`);
      }
      const report = data as CafeAnalyticsReport;
      const cacheKey = report.cafeId || cafeToAnalyze.id;
      setCafeReports((prev) => ({ ...prev, [cacheKey]: report }));
      if (!options?.silent) {
        setBannerMsg(`Advanced analysis updated for ${cafeToAnalyze.name}.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load café analytics report.';
      setAnalysisError(msg);
      if (!options?.silent) {
        setErrorMsg(msg);
      }
    } finally {
      setPythonBusy(false);
    }
  }

  async function handleRunAgencyAnalytics() {
    if (!isAgencyAdmin) return;
    const u = await ensureSignedIn();
    if (!u) return;

    setAgencyBusy(true);
    setErrorMsg(null);
    try {
      const idToken = await u.getIdToken();
      const res = await fetch('/api/analytics/agency', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({})
      });
      const rawText = await res.text();
      let data: Partial<AgencyAnalyticsReport> & { error?: string; detail?: string } = {};
      try {
        data = rawText ? JSON.parse(rawText) : {};
      } catch {
        data = {};
      }
      if (!res.ok) {
        throw new Error(data.error || data.detail || `Agency analytics failed (HTTP ${res.status})`);
      }
      setAgencyReport(data as AgencyAnalyticsReport);
      setBannerMsg('All-café A–F overview report updated.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load agency A–F report.');
    } finally {
      setAgencyBusy(false);
    }
  }

  async function handleGenerateAiMessage() {
    if (!activeCafe) return;
    const u = await ensureSignedIn();
    if (!u) return;

    setAiBusy(true);
    setErrorMsg(null);
    try {
      const idToken = await u.getIdToken();
      const res = await fetch('/api/generate-message', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({
          cafeId: activeCafe.id,
          triggerType: aiTrigger,
          festival,
          customHint: aiCustomHint
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to generate message');
      setAiDraftMessage(String(data.message || ''));
      setAiDraftSource(data.source === 'gemini' ? 'gemini' : 'template');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'AI message generation failed.');
    } finally {
      setAiBusy(false);
    }
  }

  async function handleLoadSmartSchedule() {
    if (!activeCafe) return;
    const u = await ensureSignedIn();
    if (!u) return;

    setScheduleBusy(true);
    setErrorMsg(null);
    try {
      const idToken = await u.getIdToken();
      const res = await fetch('/api/campaigns/recommend-schedule', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({ cafeId: activeCafe.id })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to compute send schedule');
      setScheduleRecs(data);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load send-time recommendations.');
    } finally {
      setScheduleBusy(false);
    }
  }

  async function handleRunAiTrigger(
    targetSegment: 'all' | 'birthday' | 'inactive' | 'regular',
    triggerType: CampaignMessage['triggerType'],
    label: string,
    buildBody: (c: Customer, cafeName: string) => string,
    overrideCafe?: CafeProfile,
    overrideTargets?: Customer[]
  ) {
    const targetCafe = overrideCafe || activeCafe;
    if (!targetCafe) return;
    if (!isAgencyAdmin && targetCafe.status === 'paused') {
      setErrorMsg('This cafe account is paused.');
      return;
    }
    const u = await ensureSignedIn();
    if (!u) return;

    const scopeCustomers = customers.filter((c) => c.cafeId === targetCafe.id);
    const targets = overrideTargets
      ? overrideTargets.filter((c) => c.optedInWhatsApp && c.cafeId === targetCafe.id)
      : scopeCustomers.filter(
          (c) => c.optedInWhatsApp && (targetSegment === 'all' || getSegment(c).key === targetSegment)
        );
    if (targets.length === 0) {
      setBannerMsg(`No opted-in customers match "${label}" in ${targetCafe.name}.`);
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const idToken = await u.getIdToken();
      const res = await fetch(`/api/cafes/${encodeURIComponent(targetCafe.id)}/whatsapp/send`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({
          campaignName: label,
          triggerType,
          recipients: targets.map((c) => ({
            customerId: c.id,
            body: buildBody(c, targetCafe.name).slice(0, 500)
          }))
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(
          data.error ||
            `Failed to send WhatsApp campaign for ${targetCafe.name}. Check Meta App Setup below.`
        );
        return;
      }

      const sent = Number(data.sentCount || 0);
      const failed = Number(data.failedCount || 0);
      const skipped = Number(data.skippedCount || 0);
      const estCost = Number(data.estCostInr || 0);
      const firstErr = Array.isArray(data.results)
        ? data.results.find((r: { ok?: boolean; error?: string }) => r && r.ok === false)?.error
        : '';

      if (sent > 0 && failed === 0) {
        setBannerMsg(
          `Sent ${sent} "${label}" WhatsApp message${sent > 1 ? 's' : ''} for ${targetCafe.name} (est. ₹${estCost.toFixed(2)})${skipped > 0 ? ` • ${skipped} skipped` : ''}.`
        );
      } else if (sent > 0 && failed > 0) {
        setBannerMsg(
          `Sent ${sent} and failed ${failed} "${label}" WhatsApp message(s) for ${targetCafe.name} (est. ₹${estCost.toFixed(2)}).${firstErr ? ` First error: ${firstErr}` : ''}`
        );
      } else if (failed > 0) {
        setErrorMsg(
          `Failed to send ${failed} WhatsApp message(s) for ${targetCafe.name}.${firstErr ? ` Meta error: ${firstErr}` : ''}`
        );
      } else {
        setBannerMsg(`No eligible opted-in customers received "${label}" in ${targetCafe.name}.`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to send WhatsApp campaign.');
    } finally {
      setBusy(false);
    }
  }

  const totalVisits = useMemo(() => cafeCustomers.reduce((s, c) => s + c.visits, 0), [cafeCustomers]);
  const totalRevenue = useMemo(() => cafeCustomers.reduce((s, c) => s + c.totalSpentInr, 0), [cafeCustomers]);
  const totalWaCost = useMemo(
    () =>
      cafeMessages.reduce(
        (s, m) =>
          s + (m.deliveryStatus === 'failed' ? 0 : typeof m.costInr === 'number' ? m.costInr : m.category === 'Marketing' ? 0.86 : 0.11),
        0
      ),
    [cafeMessages]
  );

  if (!user || showLanding) {
    return (
      <LandingPage
        onSignIn={() => ensureSignedIn()}
        authReady={authReady}
        authError={authError}
        isEmbedded={isEmbedded}
        standaloneUrl={standaloneUrl}
        isSignedIn={Boolean(user)}
        onBackToDashboard={() => setShowLanding(false)}
      />
    );
  }

  const userInitials = (user?.email || 'AO').slice(0, 2).toUpperCase();
  const activeCafeCount = cafes.filter((c) => c.status === 'active').length;
  const totalNetworkRevenue = customers.reduce((s, c) => s + c.totalSpentInr, 0);
  const totalNetworkWaCost = messages.reduce(
    (s, m) =>
      s + (m.deliveryStatus === 'failed' ? 0 : typeof m.costInr === 'number' ? m.costInr : m.category === 'Marketing' ? 0.86 : 0.11),
    0
  );
  const maxCafeMsgs = Math.max(
    1,
    ...cafes.map((c) => messages.filter((m) => m.cafeId === c.id).length)
  );

  return (
    <div className="app-shell">
      {/* Left Sidebar Navigation (matches cafe owner wireframe) */}
      <aside className="portal-sidebar" aria-label="Primary portal navigation">
        <div className="sidebar-brand">
          <span className="lp-logo-badge">
            <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" d="M18 8h1a4 4 0 010 8h-1M2 8h16v9a4 4 0 01-4 4H6a4 4 0 01-4-4V8z" />
            </svg>
          </span>
          <div className="portal-brand-text">
            <span className="portal-brand-name">
              {isAgencyAdmin && activeTab === 'agency'
                ? 'Sugar RockTech'
                : activeCafe
                ? activeCafe.name
                : 'Sugar RockTech'}
            </span>
            <span className="portal-brand-sub">
              {isAgencyAdmin ? 'AGENCY PORTAL' : 'CAFE PORTAL'}
            </span>
          </div>
        </div>

        <nav className="sidebar-nav" aria-label="Workspace pages">
          {isAgencyAdmin && (
            <button
              type="button"
              className={`sidebar-link ${activeTab === 'agency' ? 'active' : ''}`}
              onClick={() => setActiveTab('agency')}
            >
              <span className="sidebar-link-main">
                <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.9" viewBox="0 0 24 24" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1" />
                </svg>
                <span>Agency Accounts</span>
              </span>
              <span className="pill-count tabular">{cafes.length}</span>
            </button>
          )}

          <button
            type="button"
            className={`sidebar-link ${activeTab === 'home' ? 'active' : ''}`}
            onClick={() => setActiveTab('home')}
          >
            <span className="sidebar-link-main">
              <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.9" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 10.5L12 3l9 7.5V20a1 1 0 01-1 1h-5v-6H9v6H4a1 1 0 01-1-1v-9.5z" />
              </svg>
              <span>Home</span>
            </span>
          </button>

          <button
            type="button"
            className={`sidebar-link ${activeTab === 'reception' ? 'active' : ''}`}
            onClick={() => setActiveTab('reception')}
          >
            <span className="sidebar-link-main">
              <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.9" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
              </svg>
              <span>Reception Register</span>
            </span>
            <span className="pill-count tabular">{cafeCustomers.length}</span>
          </button>

          <button
            type="button"
            className={`sidebar-link ${activeTab === 'campaigns' ? 'active' : ''}`}
            onClick={() => setActiveTab('campaigns')}
          >
            <span className="sidebar-link-main">
              <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.9" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" />
              </svg>
              <span>Campaigns</span>
            </span>
          </button>

          <button
            type="button"
            className={`sidebar-link ${activeTab === 'customers' ? 'active' : ''}`}
            onClick={() => setActiveTab('customers')}
          >
            <span className="sidebar-link-main">
              <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.9" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M17 20h5v-2a4 4 0 00-3-3.87M9 20H4v-2a4 4 0 013-3.87m6 5.87v-2a4 4 0 00-8 0m8 2a4 4 0 018 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
              <span>Customer Data</span>
            </span>
            <span className="pill-count tabular">{cafeCustomers.length}</span>
          </button>

          <button
            type="button"
            className={`sidebar-link ${activeTab === 'analysis' ? 'active' : ''}`}
            onClick={() => setActiveTab('analysis')}
          >
            <span className="sidebar-link-main">
              <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.9" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
              </svg>
              <span>Advanced Analysis</span>
            </span>
          </button>

          <button
            type="button"
            className={`sidebar-link ${activeTab === 'referrals' ? 'active' : ''}`}
            onClick={() => setActiveTab('referrals')}
          >
            <span className="sidebar-link-main">
              <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.9" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 8v13m0-13V6a2 2 0 112 2h-2zm0 0V5.5A2.5 2.5 0 109.5 8H12zm-7 4h14M5 12a2 2 0 110-4h14a2 2 0 110 4M5 12v7a2 2 0 002 2h10a2 2 0 002-2v-7" />
              </svg>
              <span>Referral Program</span>
            </span>
          </button>

          <button
            type="button"
            className={`sidebar-link ${activeTab === 'payment' ? 'active' : ''}`}
            onClick={() => setActiveTab('payment')}
          >
            <span className="sidebar-link-main">
              <svg width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.9" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
              </svg>
              <span>Payment</span>
            </span>
          </button>
        </nav>

        {activeCafe && (
          <div className="sidebar-footer">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontWeight: 600, color: 'var(--ink)' }}>{activeCafe.name}</span>
              <span
                className={`badge ${
                  activeCafe.status === 'active'
                    ? 'badge-success'
                    : activeCafe.status === 'paused'
                    ? 'badge-danger'
                    : 'badge-warn'
                }`}
                style={{ textTransform: 'capitalize' }}
              >
                {activeCafe.status}
              </span>
            </div>
            <span>{activeCafe.city} &bull; Card Loyalty</span>
          </div>
        )}
      </aside>

      {/* Main Column: Quick Access Topbar + Active Page */}
      <div className="portal-main">
        <header className="portal-topbar">
          <div className="portal-topbar-inner">
            <div className="quick-access-bar" aria-label="Quick access options">
              <span className="quick-access-label">Quick Access</span>
              <button type="button" className="qa-chip" onClick={() => setActiveTab('reception')}>
                + Log Visit
              </button>
              <button type="button" className="qa-chip" onClick={() => setActiveTab('campaigns')}>
                Send Campaign
              </button>
              <button type="button" className="qa-chip" onClick={() => setActiveTab('customers')}>
                Customer Data
              </button>
              <button type="button" className="qa-chip" onClick={() => setActiveTab('analysis')}>
                Analysis
              </button>
            </div>

            <div className="auth-bar">
              {isAgencyAdmin && cafes.length > 0 && activeTab !== 'agency' && (
                <select
                  aria-label="Switch active cafe account"
                  value={activeCafe?.id || ''}
                  onChange={(e) => {
                    setSelectedCafeId(e.target.value);
                    setActiveCustomerId(null);
                    setRfmFilter('all');
                    setSegmentFilter('all');
                  }}
                  style={{ width: 'auto', padding: '5px 9px', fontSize: '0.76rem' }}
                >
                  {cafes.map((c, idx) => (
                    <option key={c.id} value={c.id}>
                      Acc {idx + 1}: {c.name}
                    </option>
                  ))}
                </select>
              )}
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowLanding(true)}>
                Homepage
              </button>
              <span className="badge badge-neutral">
                {isAgencyAdmin ? roleLabel : user.email}
              </span>
              <span className="avatar-circle" title={user.email || 'Account'}>
                {userInitials}
              </span>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => signOut(auth)}>
                Sign Out
              </button>
            </div>
          </div>
        </header>

        <div className="shell">
        {/* Alerts */}
        {authError && (
          <div className="banner banner-error" role="alert">
            <span>{authError}</span>
            {(isEmbedded || standaloneUrl) && (
              <a href={standaloneUrl} target="_blank" rel="noopener noreferrer" className="btn btn-primary btn-sm">
                Open in Browser to Sign In
              </a>
            )}
          </div>
        )}

        {errorMsg && (
          <div className="banner banner-error" role="alert">
            <span>{errorMsg}</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setErrorMsg(null)}>
              Dismiss
            </button>
          </div>
        )}

        {bannerMsg && (
          <div className="banner banner-info">
            <span>{bannerMsg}</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setBannerMsg(null)}>
              Close
            </button>
          </div>
        )}

        {isCafePaused && (
          <div className="banner banner-error" role="alert">
            <span>This cafe account is currently paused. Contact your Agency Manager to reactivate.</span>
          </div>
        )}

        {/* ==================== NON-ADMIN WITH NO CAFE ASSIGNED YET ==================== */}
        {user && !isAgencyAdmin && cafes.length === 0 && (
          <div className="card" style={{ textAlign: 'center', padding: '32px 20px' }}>
            <h2 style={{ margin: '0 0 8px', fontSize: '1.1rem' }}>No Cafe Account Linked Yet</h2>
            <p className="muted" style={{ margin: 0, fontSize: '0.88rem' }}>
              Signed in as <strong>{user.email}</strong>. Ask your Admin to add this email under <strong>Agency Accounts</strong> to activate your cafe dashboard.
            </p>
          </div>
        )}

        {/* ==================== AGENCY OWNER DASHBOARD ==================== */}
        {user && isAgencyAdmin && activeTab === 'agency' && (() => {
          const inspectedReport = inspectedCafe ? cafeReports[inspectedCafe.id] || null : null;

          return (
          <>
            <div className="agency-hero">
              <div>
                <div className="lp-eyebrow">YOUR PARTNER CAF&Eacute;S</div>
                <h1 className="lp-serif">Every caf&eacute;, one dashboard.</h1>
                <p>
                  See each caf&eacute;&apos;s customers, revenue and WhatsApp activity, and add new caf&eacute; owners in a few clicks.
                </p>
              </div>

              {cafes.length === 0 ? (
                <button type="button" className="btn btn-secondary btn-sm" onClick={handleSeedAgencyAccounts} disabled={busy}>
                  {busy ? 'Loading...' : 'Load 3 sample cafés'}
                </button>
              ) : (
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      if (inspectedCafe) handleRunCafeAnalytics(inspectedCafe);
                    }}
                    disabled={pythonBusy || !inspectedCafe}
                  >
                    {pythonBusy ? 'Analyzing...' : 'Refresh café stats'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={handleRunAgencyAnalytics}
                    disabled={agencyBusy}
                  >
                    {agencyBusy ? 'Loading...' : agencyReport ? 'Refresh A–F report' : 'Load A–F Agency Report'}
                  </button>
                </div>
              )}
            </div>

            {/* 4 KPI Strip (3 dark + highlighted mint revenue card) */}
            <div className="kpi-grid">
              <div className="kpi-card">
                <div className="kpi-label">Partner caf&eacute;s</div>
                <div className="kpi-value tabular">{cafes.length}</div>
                <div className="kpi-sub">{activeCafeCount} active accounts</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Customers recorded</div>
                <div className="kpi-value tabular">{customers.length}</div>
                <div className="kpi-sub">Across all caf&eacute;s</div>
              </div>
              <div className="kpi-card mint">
                <div className="kpi-label">Tracked caf&eacute; revenue</div>
                <div className="kpi-value tabular">&#8377;{totalNetworkRevenue.toLocaleString('en-IN')}</div>
                <div className="kpi-sub">Logged at reception</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">WhatsApp spend</div>
                <div className="kpi-value tabular">&#8377;{totalNetworkWaCost.toFixed(2)}</div>
                <div className="kpi-sub">On all client campaigns</div>
              </div>
            </div>

            {/* Main 2-Column Asymmetric Grid */}
            <div className="grid-2 grid-agency">
              {/* Left: All Café Accounts Table */}
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                  <div>
                    <h2 style={{ margin: 0, fontSize: '1.05rem' }}>All caf&eacute; accounts</h2>
                    <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.78rem' }}>
                      Open a caf&eacute;&apos;s records or stats to see its data.
                    </p>
                  </div>
                  <input
                    type="text"
                    aria-label="Search cafés"
                    placeholder="Search by name, email or city"
                    value={cafeSearch}
                    onChange={(e) => setCafeSearch(e.target.value)}
                    style={{ width: '210px', padding: '7px 11px', fontSize: '0.8rem' }}
                  />
                </div>

                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Caf&eacute; and owner</th>
                        <th>Customers</th>
                        <th>Status</th>
                        <th style={{ textAlign: 'right' }}>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredCafes.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="muted" style={{ textAlign: 'center', padding: '26px' }}>
                            {cafes.length === 0
                              ? 'No café accounts yet. Add one on the right or load 3 sample cafés.'
                              : 'No cafés match your search.'}
                          </td>
                        </tr>
                      ) : (
                        filteredCafes.map((c) => {
                          const cCusts = customers.filter((cu) => cu.cafeId === c.id);
                          const isSelected = inspectedCafe?.id === c.id;
                          return (
                            <tr key={c.id} className={isSelected ? 'row-selected' : ''}>
                              <td>
                                <div style={{ fontWeight: 600 }}>{c.name}</div>
                                <div className="muted" style={{ fontSize: '0.75rem' }}>
                                  {c.ownerEmail} &bull; {c.city}
                                </div>
                              </td>
                              <td className="tabular" style={{ fontWeight: 600 }}>
                                {cCusts.length}
                              </td>
                              <td>
                                <select
                                  aria-label={`Status for ${c.name}`}
                                  value={c.status}
                                  disabled={!canManageCafes}
                                  onChange={(e) => handleUpdateCafeStatus(c, e.target.value as CafeStatus)}
                                  style={{ width: 'auto', padding: '4px 8px', fontSize: '0.76rem' }}
                                >
                                  <option value="pilot">Pilot</option>
                                  <option value="active">Active</option>
                                  <option value="paused">Paused</option>
                                </select>
                              </td>
                              <td style={{ textAlign: 'right' }}>
                                <div style={{ display: 'inline-flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                                  <button
                                    type="button"
                                    className="btn btn-secondary btn-sm"
                                    onClick={() => {
                                      setInspectCafeId(c.id);
                                      setInspectorTab('records');
                                    }}
                                  >
                                    Records
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-secondary btn-sm"
                                    disabled={pythonBusy}
                                    onClick={() => {
                                      setInspectCafeId(c.id);
                                      setInspectorTab('stats');
                                      handleRunCafeAnalytics(c);
                                    }}
                                  >
                                    Stats
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-primary btn-sm"
                                    onClick={() => {
                                      setSelectedCafeId(c.id);
                                      setActiveCustomerId(null);
                                      setActiveTab('home');
                                    }}
                                  >
                                    Open
                                  </button>
                                  {canApproveDelete && (
                                    <button
                                      type="button"
                                      className="btn btn-secondary btn-sm"
                                      disabled={deletingCafeId === c.id}
                                      onClick={() => openDeleteCafeModal(c)}
                                      style={{
                                        color: '#f87171',
                                        borderColor: 'rgba(248, 113, 113, 0.35)'
                                      }}
                                    >
                                      {deletingCafeId === c.id ? 'Deleting...' : 'Delete'}
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Right Column: Stacked Café Inspector + Add Café Owner */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
                {/* Selected Café Records / Stats Inspector */}
                <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  {!inspectedCafe ? (
                    <div className="muted" style={{ fontSize: '0.84rem', textAlign: 'center', padding: '18px 8px' }}>
                      Select or create a caf&eacute; to inspect its customer records and stats.
                    </div>
                  ) : (
                    <>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap' }}>
                        <div>
                          <h2 style={{ margin: 0, fontSize: '1.08rem' }}>{inspectedCafe.name}</h2>
                          <div className="muted" style={{ fontSize: '0.76rem', marginTop: '2px' }}>
                            {inspectedCafe.ownerEmail} &bull; {inspectedCafe.city}
                          </div>
                        </div>

                        <div className="segmented">
                          <button
                            type="button"
                            className={inspectorTab === 'records' ? 'active' : ''}
                            onClick={() => setInspectorTab('records')}
                          >
                            Records
                          </button>
                          <button
                            type="button"
                            className={inspectorTab === 'stats' ? 'active' : ''}
                            onClick={() => {
                              setInspectorTab('stats');
                              if (!cafeReports[inspectedCafe.id]) {
                                handleRunCafeAnalytics(inspectedCafe);
                              }
                            }}
                          >
                            Stats
                          </button>
                        </div>
                      </div>

                      {inspectorTab === 'records' ? (
                        <>
                          {inspectedCustomers.length === 0 ? (
                            <div className="subcard muted" style={{ fontSize: '0.8rem', textAlign: 'center' }}>
                              No customers recorded for {inspectedCafe.name} yet.
                            </div>
                          ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                              {inspectedCustomers.slice(0, 6).map((cu) => (
                                <div key={cu.id} className="record-row">
                                  <div>
                                    <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>{cu.name}</div>
                                    <div className="muted tabular" style={{ fontSize: '0.74rem' }}>
                                      {cu.visits} visit{cu.visits === 1 ? '' : 's'} &bull; #{cu.loyaltyId}
                                    </div>
                                  </div>
                                  <div style={{ textAlign: 'right' }}>
                                    <div className="muted" style={{ fontSize: '0.74rem' }}>
                                      {formatRelativeDay(cu.lastVisitAt || cu.createdAt)}
                                    </div>
                                    <div className="tabular" style={{ fontSize: '0.74rem', color: 'var(--accent)' }}>
                                      &#8377;{cu.totalSpentInr.toLocaleString('en-IN')}
                                    </div>
                                  </div>
                                </div>
                              ))}
                              <div className="muted" style={{ fontSize: '0.74rem' }}>
                                Showing {Math.min(6, inspectedCustomers.length)} of {inspectedCustomers.length} customers.
                              </div>
                            </div>
                          )}
                        </>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', fontSize: '0.82rem' }}>
                          {pythonBusy ? (
                            <div className="subcard muted" style={{ textAlign: 'center' }}>Loading A–E analytics...</div>
                          ) : inspectedReport ? (
                            <>
                              <div className="field-group cols-2">
                                <div className="subcard">
                                  <div className="muted" style={{ fontSize: '0.72rem' }}>Repeat Rate</div>
                                  <strong className="tabular" style={{ fontSize: '1.15rem', color: 'var(--accent)' }}>
                                    {inspectedReport.customers.repeatPurchaseRatePct}%
                                  </strong>
                                </div>
                                <div className="subcard">
                                  <div className="muted" style={{ fontSize: '0.72rem' }}>Avg Visits / Guest</div>
                                  <strong className="tabular" style={{ fontSize: '1.15rem' }}>
                                    {inspectedReport.customers.avgVisitsPerCustomer}
                                  </strong>
                                </div>
                              </div>
                              <div className="subcard" style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
                                <div className="muted" style={{ fontSize: '0.72rem' }}>Guest Groups (1–5 RFM Summary)</div>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                                  {RFM_SEGMENTS_ORDER.map((seg) => (
                                    <span key={seg.key} className={`rfm-badge tabular ${seg.css}`}>
                                      {seg.shortLabel}: {inspectedReport.rfm.segmentCounts[seg.key]}
                                    </span>
                                  ))}
                                </div>
                              </div>
                              {!inspectedReport.dataReadiness.hasVisitLedger && (
                                <div className="af-readiness-box" style={{ fontSize: '0.74rem' }}>
                                  No bill-by-bill visit records logged yet for {inspectedCafe.name}. Log visits at reception to unlock sales charts and come-back cohorts.
                                </div>
                              )}
                              <button
                                type="button"
                                className="btn btn-primary btn-sm"
                                onClick={() => {
                                  setSelectedCafeId(inspectedCafe.id);
                                  setActiveCustomerId(null);
                                  setRfmFilter('all');
                                  setSegmentFilter('all');
                                  setActiveTab('analysis');
                                }}
                              >
                                Open Advanced Analysis
                              </button>
                            </>
                          ) : (
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleRunCafeAnalytics(inspectedCafe)}>
                              Load A–E stats
                            </button>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>

                {/* Add a Café Owner Form (Admin & Manager only) */}
                {canManageCafes && (
                <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                  <div>
                    <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Add a caf&eacute; owner</h2>
                    <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.78rem' }}>
                      They get a login and their own reception workflow.
                    </p>
                  </div>

                  <form onSubmit={handleCreateCafe} style={{ display: 'flex', flexDirection: 'column', gap: '11px' }}>
                    <div>
                      <label className="field-label" htmlFor="newCafeName">Caf&eacute; name</label>
                      <input
                        id="newCafeName"
                        type="text"
                        required
                        maxLength={80}
                        placeholder="e.g. Mocha Street Cafe"
                        value={newCafeName}
                        onChange={(e) => setNewCafeName(e.target.value)}
                      />
                    </div>
                    <div>
                      <label className="field-label" htmlFor="newCafeOwnerEmail">Owner&apos;s Google email</label>
                      <input
                        id="newCafeOwnerEmail"
                        type="text"
                        required
                        maxLength={320}
                        placeholder="owner@gmail.com"
                        value={newCafeOwnerEmail}
                        onChange={(e) => setNewCafeOwnerEmail(e.target.value)}
                      />
                    </div>
                    <div className="field-group cols-2">
                      <div>
                        <label className="field-label" htmlFor="newCafeCity">City</label>
                        <input
                          id="newCafeCity"
                          type="text"
                          required
                          maxLength={60}
                          value={newCafeCity}
                          onChange={(e) => setNewCafeCity(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="field-label" htmlFor="newCafeAvgOrder">Average order (&#8377;)</label>
                        <input
                          id="newCafeAvgOrder"
                          type="number"
                          min={50}
                          value={newCafeAvgOrder}
                          onChange={(e) => setNewCafeAvgOrder(e.target.value)}
                        />
                      </div>
                    </div>
                    <button type="submit" className="btn btn-primary" disabled={busy}>
                      {busy ? 'Creating...' : 'Create café account'}
                    </button>
                  </form>
                </div>
                )}
              </div>
            </div>

            {/* Team Access: Admin, Managers & Employees */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Team Access (Admin, Manager &amp; Employees)</h2>
                  <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.78rem' }}>
                    Admin manages everything. Managers can add, edit, pause, or delete caf&eacute;s and add Employees. Employees can view caf&eacute;s and manage customer records.
                  </p>
                </div>
                {canManageCafes && (
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    {isPrimaryAdmin && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={teamBusy}
                        onClick={() => {
                          setShowAddTeamRole(showAddTeamRole === 'manager' ? null : 'manager');
                          setTeamName('');
                          setTeamEmail('');
                        }}
                      >
                        + Add Manager
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={teamBusy}
                      onClick={() => {
                        setShowAddTeamRole(showAddTeamRole === 'employee' ? null : 'employee');
                        setTeamName('');
                        setTeamEmail('');
                      }}
                    >
                      + Add Employee
                    </button>
                  </div>
                )}
              </div>

              {showAddTeamRole && canManageCafes && (
                <form
                  onSubmit={handleAddTeamMember}
                  className="subcard"
                  style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'flex-end' }}
                >
                  <div style={{ flex: '1 1 180px' }}>
                    <label style={{ display: 'block', fontSize: '0.74rem', marginBottom: '4px' }}>
                      {showAddTeamRole === 'manager' ? 'Manager Name' : 'Employee Name'}
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. Rohan Shah"
                      value={teamName}
                      onChange={(e) => setTeamName(e.target.value)}
                      maxLength={80}
                    />
                  </div>
                  <div style={{ flex: '2 1 240px' }}>
                    <label style={{ display: 'block', fontSize: '0.74rem', marginBottom: '4px' }}>
                      Google Email Address
                    </label>
                    <input
                      type="email"
                      required
                      placeholder="name@gmail.com"
                      value={teamEmail}
                      onChange={(e) => setTeamEmail(e.target.value)}
                    />
                  </div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button type="submit" className="btn btn-primary btn-sm" disabled={teamBusy}>
                      {teamBusy
                        ? 'Saving...'
                        : showAddTeamRole === 'manager'
                          ? 'Save Manager'
                          : 'Save Employee'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => {
                        setShowAddTeamRole(null);
                        setTeamName('');
                        setTeamEmail('');
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}

              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Name</th>
                      <th>Google Email</th>
                      <th>Role</th>
                      <th>Delete OTP</th>
                      <th style={{ textAlign: 'right' }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td style={{ fontWeight: 600 }}>Primary Admin</td>
                      <td>{AGENCY_ADMIN_EMAIL}</td>
                      <td>
                        <span className="badge badge-success">Admin</span>
                      </td>
                      <td>
                        <span className="badge badge-success">Always Allowed</span>
                      </td>
                      <td style={{ textAlign: 'right' }}>
                        <span className="muted" style={{ fontSize: '0.74rem' }}>Owner</span>
                      </td>
                    </tr>
                    {teamMembers.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="muted" style={{ textAlign: 'center', padding: '14px' }}>
                          No managers or employees added yet. Click <strong>+ Add Employee</strong>{isPrimaryAdmin ? <> or <strong>+ Add Manager</strong></> : ''} to invite someone.
                        </td>
                      </tr>
                    ) : (
                      teamMembers.map((m) => {
                        const canRemove = isPrimaryAdmin || (canManageCafes && m.role === 'employee');
                        return (
                          <tr key={m.email}>
                            <td style={{ fontWeight: 600 }}>{m.name || m.email.split('@')[0]}</td>
                            <td>{m.email}</td>
                            <td>
                              <span className={m.role === 'manager' ? 'badge badge-warn' : 'badge badge-neutral'}>
                                {m.role === 'manager' ? 'Manager' : 'Employee'}
                              </span>
                            </td>
                            <td>
                              {m.role === 'manager' ? (
                                <span className="badge badge-success">Always Allowed</span>
                              ) : canManageCafes ? (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  disabled={teamBusy}
                                  onClick={() => handleToggleDeleteOtp(m)}
                                  style={
                                    m.canApproveDelete
                                      ? { color: '#6ee7b7', borderColor: 'rgba(110, 231, 183, 0.4)' }
                                      : undefined
                                  }
                                >
                                  {m.canApproveDelete ? 'Allowed (Click to turn off)' : 'Off (Click to allow)'}
                                </button>
                              ) : (
                                <span className={m.canApproveDelete ? 'badge badge-success' : 'badge badge-neutral'}>
                                  {m.canApproveDelete ? 'Allowed' : 'Off'}
                                </span>
                              )}
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              {canRemove ? (
                                <button
                                  type="button"
                                  className="btn btn-secondary btn-sm"
                                  disabled={teamBusy}
                                  onClick={() => handleRemoveTeamMember(m)}
                                  style={{
                                    color: '#f87171',
                                    borderColor: 'rgba(248, 113, 113, 0.35)'
                                  }}
                                >
                                  Remove
                                </button>
                              ) : (
                                <span className="muted" style={{ fontSize: '0.74rem' }}>Admin only</span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* F · All-Café Overview */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div className="af-header">
                <div>
                  <div className="af-title-row">
                    <span className="af-letter">F</span>
                    <h2 style={{ margin: 0, fontSize: '1.08rem' }}>All-Caf&eacute; Overview</h2>
                    {agencyReport && (
                      <span className="badge badge-neutral">
                        Updated {formatDateTimeIst(agencyReport.analyzedAt)}
                      </span>
                    )}
                  </div>
                  <p className="muted" style={{ margin: '3px 0 0', fontSize: '0.79rem' }}>
                    Compare every partner caf&eacute; side by side — sales, repeat visits, coupons used, and 30-day trend.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={handleRunAgencyAnalytics}
                  disabled={agencyBusy || cafes.length === 0}
                >
                  {agencyBusy ? 'Loading report...' : agencyReport ? 'Refresh A–F Report' : 'Load A–F Agency Report'}
                </button>
              </div>

              {!agencyReport ? (
                <div className="af-empty">
                  Click <strong>Load A–F Agency Report</strong> to compare all cafés using your live Firestore visit and coupon records. No numbers are estimated or filled in.
                </div>
              ) : (
                <>
                  {agencyReport.dataReadiness.warnings.length > 0 && (
                    <div className="af-readiness-box">
                      <strong>
                        Data note ({agencyReport.dataReadiness.cafesWithVisitLedger} of {agencyReport.dataReadiness.totalCafes} cafés have bill-by-bill visit records):
                      </strong>
                      <ul>
                        {agencyReport.dataReadiness.warnings.map((w, idx) => (
                          <li key={idx}>{w}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="af-metrics-grid cols-6">
                    <div className="af-metric">
                      <span className="af-metric-label">Caf&eacute;s by status</span>
                      <span className="af-metric-val tabular">{agencyReport.portfolio.totalCafes}</span>
                      <span className="af-metric-sub tabular">
                        {agencyReport.portfolio.activeCafes} active &bull; {agencyReport.portfolio.pilotCafes} pilot &bull; {agencyReport.portfolio.pausedCafes} paused
                      </span>
                    </div>
                    <div className="af-metric highlight">
                      <span className="af-metric-label">Total Sales</span>
                      <span className="af-metric-val tabular">{formatInr(agencyReport.portfolio.totalRevenueInr)}</span>
                      <span className="af-metric-sub tabular">{agencyReport.portfolio.totalCustomers} customers</span>
                    </div>
                    <div className="af-metric">
                      <span className="af-metric-label">Avg Repeat Rate</span>
                      <span className="af-metric-val tabular">{agencyReport.portfolio.avgRepeatRatePct}%</span>
                      <span className="af-metric-sub">Across partner caf&eacute;s</span>
                    </div>
                    <div className="af-metric">
                      <span className="af-metric-label">Coupons Used / Issued</span>
                      <span className="af-metric-val tabular">
                        {agencyReport.portfolio.totalCouponsRedeemed} / {agencyReport.portfolio.totalCouponsIssued}
                      </span>
                      <span className="af-metric-sub">WhatsApp offers tracked</span>
                    </div>
                    <div className={`af-metric ${agencyReport.portfolio.decliningCafeCount > 0 ? 'negative' : ''}`}>
                      <span className="af-metric-label">Declining Caf&eacute;s</span>
                      <span className="af-metric-val tabular">{agencyReport.portfolio.decliningCafeCount}</span>
                      <span className="af-metric-sub">
                        {agencyReport.portfolio.decliningCafeCount > 0 ? 'Needs owner follow-up' : 'None flagged'}
                      </span>
                    </div>
                    <div className="af-metric">
                      <span className="af-metric-label">WhatsApp Cost</span>
                      <span className="af-metric-val tabular">&#8377;{agencyReport.portfolio.totalWhatsAppCostInr.toFixed(2)}</span>
                      <span className="af-metric-sub">All messages combined</span>
                    </div>
                  </div>

                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Caf&eacute;</th>
                          <th>Status</th>
                          <th>Sales</th>
                          <th>Repeat Rate</th>
                          <th>Coupons Issued / Used</th>
                          <th>30d vs Prior 30d</th>
                          <th>Trend</th>
                        </tr>
                      </thead>
                      <tbody>
                        {agencyReport.cafes.length === 0 ? (
                          <tr>
                            <td colSpan={7} className="muted" style={{ textAlign: 'center', padding: '22px' }}>
                              No caf&eacute;s available in report.
                            </td>
                          </tr>
                        ) : (
                          agencyReport.cafes.map((row) => {
                            const badge = getTrendBadge(row.trendStatus);
                            return (
                              <tr key={row.cafeId}>
                                <td>
                                  <div style={{ fontWeight: 600 }}>{row.cafeName}</div>
                                  <div className="muted" style={{ fontSize: '0.73rem' }}>
                                    {row.city} &bull; {row.totalCustomers} guests
                                  </div>
                                </td>
                                <td>
                                  <span className="badge badge-neutral" style={{ textTransform: 'capitalize' }}>
                                    {row.status}
                                  </span>
                                </td>
                                <td className="tabular">
                                  <div style={{ fontWeight: 600 }}>{formatInr(row.totalRevenueInr)}</div>
                                  <div className="muted" style={{ fontSize: '0.72rem' }}>
                                    Avg bill {formatInr(row.avgOrderValueInr)}
                                  </div>
                                </td>
                                <td className="tabular" style={{ fontWeight: 600 }}>{row.repeatRatePct}%</td>
                                <td className="tabular">
                                  {row.couponsIssued} sent / <strong>{row.couponsRedeemed}</strong> used
                                </td>
                                <td className="tabular" style={{ fontSize: '0.78rem' }}>
                                  <div>{formatInr(row.recent30dRevenueInr)} vs {formatInr(row.prior30dRevenueInr)}</div>
                                  {row.revenueChangePct !== null && (
                                    <div style={{ color: row.revenueChangePct >= 0 ? 'var(--success)' : 'var(--danger)', fontSize: '0.72rem' }}>
                                      {row.revenueChangePct >= 0 ? '+' : ''}{row.revenueChangePct}%
                                    </div>
                                  )}
                                </td>
                                <td>
                                  <span className={badge.className}>{badge.label}</span>
                                  {row.trendNote && (
                                    <div className="muted" style={{ fontSize: '0.7rem', marginTop: '3px', maxWidth: '185px' }}>
                                      {row.trendNote}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>

            {/* Bottom Full-Width Card: WhatsApp Activity by Café */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '1.05rem' }}>WhatsApp activity by caf&eacute;</h2>
                <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.78rem' }}>
                  Messages sent this month and what they cost.
                </p>
              </div>

              {cafes.length === 0 ? (
                <div className="muted" style={{ fontSize: '0.82rem' }}>No caf&eacute; message activity yet.</div>
              ) : (
                <div>
                  {cafes.map((c) => {
                    const cMsgs = messages.filter((m) => m.cafeId === c.id);
                    const cCost = cMsgs.reduce((s, m) => s + (m.category === 'Marketing' ? 0.86 : 0.11), 0);
                    const pct = Math.max(cMsgs.length > 0 ? 8 : 0, Math.round((cMsgs.length / maxCafeMsgs) * 100));
                    return (
                      <div key={c.id} className="activity-row">
                        <div style={{ fontWeight: 600 }}>{c.name}</div>
                        <div className="activity-track">
                          <div className="activity-fill" style={{ width: `${pct}%` }} />
                        </div>
                        <div className="tabular" style={{ textAlign: 'right', fontSize: '0.78rem' }}>
                          <span className="muted">{cMsgs.length} msgs</span>{' '}
                          <strong style={{ marginLeft: '10px' }}>&#8377;{cCost.toFixed(2)}</strong>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
          );
        })()}

      {/* ==================== CAFE OWNER: HOME PAGE (2x2 CHARTS) ==================== */}
      {user && activeCafe && activeTab === 'home' && (
        <>
          <div className="agency-hero">
            <div>
              <div className="lp-eyebrow">HOME OVERVIEW &bull; {activeCafe.city.toUpperCase()}</div>
              <h1 className="lp-serif">{activeCafe.name}, at a glance.</h1>
              <p>
                Real returning guests, average order amount, inactive rate, and regular customer ratio from your live records.
              </p>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                style={{ whiteSpace: 'nowrap' }}
                onClick={() => setActiveTab('reception')}
              >
                + Register / Log Visit
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                style={{ whiteSpace: 'nowrap' }}
                onClick={() => setActiveTab('analysis')}
              >
                Advanced Analysis &rarr;
              </button>
            </div>
          </div>

          <CafeHomeCharts
            customers={cafeCustomers}
            visits={cafeVisits}
            report={activeReport}
            avgOrderDefault={activeCafe.avgOrderInr}
            onOpenAnalysis={() => setActiveTab('analysis')}
          />

          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-label">Customers</div>
              <div className="kpi-value tabular">{cafeCustomers.length}</div>
              <div className="kpi-sub">{activeCafe.name}</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Total Visits</div>
              <div className="kpi-value tabular">{totalVisits}</div>
              <div className="kpi-sub">Recorded at reception</div>
            </div>
            <div className="kpi-card mint">
              <div className="kpi-label">Total Spend</div>
              <div className="kpi-value tabular">&#8377;{totalRevenue.toLocaleString('en-IN')}</div>
              <div className="kpi-sub">Tracked bills</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Est. WhatsApp Spend</div>
              <div className="kpi-value tabular">&#8377;{totalWaCost.toFixed(2)}</div>
              <div className="kpi-sub">Meta India rates</div>
            </div>
          </div>
        </>
      )}

      {/* ==================== CAFE OWNER: RECEPTION & CUSTOMERS (NO QR) ==================== */}
      {user && activeCafe && activeTab === 'reception' && (() => {
        const todayStr = new Date().toDateString();
        const todaysVisits = cafeCustomers
          .filter((c) => new Date(c.lastVisitAt || c.createdAt).toDateString() === todayStr)
          .sort((a, b) => (b.lastVisitAt || b.createdAt).localeCompare(a.lastVisitAt || a.createdAt));

        const todaysVisitEvents = cafeVisits.filter(
          (v) => new Date(v.visitedAt || v.createdAt).toDateString() === todayStr
        );

        const activeCustomerCoupon = activeCustomer
          ? cafeCoupons.find((cp) => cp.customerId === activeCustomer.id && cp.status === 'issued') || null
          : null;

        function getLastBill(cust: Customer): number {
          const latestVisit = cafeVisits.find((v) => v.customerId === cust.id);
          if (latestVisit) return latestVisit.netAmountInr;
          const latestMsg = cafeMessages.find(
            (m) => m.customerId === cust.id && m.triggerType === 'verification'
          );
          if (latestMsg) {
            const match = latestMsg.body.match(/₹([0-9,]+)/);
            if (match) return Number(match[1].replace(/,/g, ''));
          }
          return cust.totalSpentInr;
        }

        return (
          <>
            <div className="agency-hero">
              <div>
                <h1 className="lp-serif">Welcome in, one customer at a time.</h1>
                <p>
                  Add a new customer at the counter or find a returning one, then log the visit and the bill in one step.
                </p>
              </div>
            </div>

            <div className="grid-2">
              {/* Left: New Customer */}
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                <div>
                  <h2 className="lp-serif" style={{ margin: 0, fontSize: '1.55rem', lineHeight: 1.1 }}>New customer</h2>
                  <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.78rem' }}>
                    Enter the customer&apos;s details at the counter. Each visit is logged as they pay.
                  </p>
                </div>

                <form onSubmit={handleRegisterCustomerAtCounter} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <div>
                    <label className="field-label" htmlFor="custName">Customer name</label>
                    <input
                      id="custName"
                      type="text"
                      required
                      maxLength={80}
                      placeholder="e.g. Ananya Sharma"
                      value={custName}
                      onChange={(e) => setCustName(e.target.value)}
                    />
                  </div>

                  <div>
                    <label className="field-label" htmlFor="custPhone">WhatsApp number (10 digits)</label>
                    <input
                      id="custPhone"
                      type="tel"
                      required
                      maxLength={10}
                      placeholder="9876543210"
                      value={custPhone}
                      onChange={(e) => setCustPhone(e.target.value.replace(/\D/g, ''))}
                    />
                  </div>

                  <div className="field-group cols-2">
                    <div>
                      <label className="field-label" htmlFor="custDob">Birthday</label>
                      <input
                        id="custDob"
                        type="date"
                        required
                        value={custDob}
                        onChange={(e) => setCustDob(e.target.value)}
                      />
                    </div>
                    <div>
                      <label className="field-label" htmlFor="firstBillInput">Bill amount (&#8377;)</label>
                      <input
                        id="firstBillInput"
                        type="number"
                        min={0}
                        step={10}
                        value={firstBillInput}
                        onChange={(e) => setFirstBillInput(e.target.value)}
                      />
                    </div>
                  </div>

                  <div>
                    <label className="field-label" htmlFor="cardIdInput">Physical card ID (optional)</label>
                    <input
                      id="cardIdInput"
                      type="text"
                      maxLength={4}
                      placeholder="Auto-generated 4-digit ID"
                      value={cardIdInput}
                      onChange={(e) => setCardIdInput(e.target.value.replace(/\D/g, ''))}
                    />
                  </div>

                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.82rem', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={custOptIn}
                      onChange={(e) => setCustOptIn(e.target.checked)}
                      style={{ accentColor: 'var(--accent)', width: '16px', height: '16px' }}
                    />
                    Customer opted in for WhatsApp birthday and discount offers
                  </label>

                  <button type="submit" className="btn btn-primary" disabled={busy || isCafePaused}>
                    {busy ? 'Saving...' : 'Save customer & log visit #1'}
                  </button>
                </form>
              </div>

              {/* Right: Returning Customer */}
              <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px', alignSelf: 'start' }}>
                <div>
                  <h2 className="lp-serif" style={{ margin: 0, fontSize: '1.55rem', lineHeight: 1.1 }}>Returning customer</h2>
                  <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.78rem' }}>
                    Type their 4-digit card ID or phone number, or tap a name below.
                  </p>
                </div>

                <form onSubmit={handleLookupCustomer} style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    placeholder="Card ID (e.g. 8989) or phone number"
                    value={lookupQuery}
                    onChange={(e) => setLookupQuery(e.target.value)}
                    style={{ flex: '1 1 200px' }}
                  />
                  <button type="submit" className="btn btn-secondary">
                    Find
                  </button>
                </form>

                {cafeCustomers.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '7px' }}>
                    {cafeCustomers.slice(0, 6).map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        className="btn btn-secondary btn-sm"
                        style={{ borderRadius: '999px' }}
                        onClick={() => {
                          setActiveCustomerId(c.id);
                          setLookupQuery(c.loyaltyId);
                        }}
                      >
                        <strong>{c.name.split(' ')[0]}</strong>{' '}
                        <span className="muted tabular">(#{c.loyaltyId} &bull; {c.visits}v)</span>
                      </button>
                    ))}
                  </div>
                )}

                {activeCustomer && (
                  <div className="subcard" style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginTop: '4px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <strong style={{ fontSize: '1.02rem' }}>{activeCustomer.name}</strong>
                          <span className="badge badge-accent">{getSegment(activeCustomer).label}</span>
                        </div>
                        <div className="muted tabular" style={{ fontSize: '0.78rem', marginTop: '3px' }}>
                          Card ID: <strong style={{ color: 'var(--ink)' }}>#{activeCustomer.loyaltyId}</strong> &bull; {activeCustomer.phone}{activeCustomer.dob ? <> &bull; DOB: {activeCustomer.dob}</> : null} &bull; Visits:{' '}
                          <strong style={{ color: 'var(--ink)' }}>{activeCustomer.visits}</strong>
                        </div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div className="muted" style={{ fontSize: '0.72rem' }}>Total Spend</div>
                        <strong className="tabular">&#8377;{activeCustomer.totalSpentInr.toLocaleString('en-IN')}</strong>
                      </div>
                    </div>

                    <div className="record-row" style={{ fontSize: '0.8rem', flexDirection: 'column', alignItems: 'flex-start', gap: '4px' }}>
                      <span>
                        <strong>Active Offer: </strong>
                        <span className="muted">{activeCustomer.activeOffer}</span>
                      </span>
                      {activeCustomerCoupon ? (
                        <span className="badge badge-success" style={{ fontSize: '0.68rem' }}>
                          Tracked coupon ready: {activeCustomerCoupon.campaignName}
                          {activeCustomerCoupon.discountValueInr > 0
                            ? ` (${formatInr(activeCustomerCoupon.discountValueInr)} off)`
                            : ''}
                        </span>
                      ) : (
                        <span className="muted" style={{ fontSize: '0.72rem' }}>
                          No issued WhatsApp coupon yet — &ldquo;Add Visit + Redeem&rdquo; will still log the visit cleanly.
                        </span>
                      )}
                    </div>

                    <div className="field-group cols-3" style={{ alignItems: 'end' }}>
                      <div>
                        <label className="field-label" htmlFor="visitBillAmount">Bill amount (&#8377;)</label>
                        <input id="visitBillAmount" type="number" min={0} max={1000000} step={10} value={visitBillAmount} onChange={(e) => setVisitBillAmount(e.target.value)} />
                      </div>
                      <button type="button" className="btn btn-secondary" disabled={busy || isCafePaused} onClick={() => handleLogRepeatVisit(false)}>
                        Add Visit (+1)
                      </button>
                      <button type="button" className="btn btn-primary" disabled={busy || isCafePaused} onClick={() => handleLogRepeatVisit(true)}>
                        Add Visit + Redeem
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Bottom Full-Width Card: Today's Visits */}
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                <div>
                  <h2 className="lp-serif" style={{ margin: 0, fontSize: '1.5rem', lineHeight: 1.1 }}>Today&apos;s visits</h2>
                  <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.78rem' }}>
                    Every visit logged at this counter
                    {todaysVisitEvents.length > 0
                      ? ` (${todaysVisitEvents.length} bill${todaysVisitEvents.length === 1 ? '' : 's'} recorded in ledger today).`
                      : '.'}
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                  onClick={() => setActiveTab('analysis')}
                >
                  Open Advanced Analysis &rarr;
                </button>
              </div>

              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Customer</th>
                      <th>Card ID</th>
                      <th>Visits</th>
                      <th>Last bill</th>
                      <th>WhatsApp</th>
                    </tr>
                  </thead>
                  <tbody>
                    {todaysVisits.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="muted" style={{ textAlign: 'center', padding: '24px' }}>
                          No visits logged today yet. Add a new customer or log a returning guest above.
                        </td>
                      </tr>
                    ) : (
                      todaysVisits.map((c) => (
                        <tr key={c.id}>
                          <td>
                            <div style={{ fontWeight: 600 }}>{c.name}</div>
                            <div className="muted tabular" style={{ fontSize: '0.74rem' }}>{c.phone}</div>
                          </td>
                          <td className="tabular" style={{ fontWeight: 600 }}>{c.loyaltyId}</td>
                          <td className="tabular">{c.visits}</td>
                          <td className="tabular">&#8377;{getLastBill(c).toLocaleString('en-IN')}</td>
                          <td>
                            <span className={c.optedInWhatsApp ? 'badge badge-success' : 'badge badge-neutral'}>
                              {c.optedInWhatsApp ? 'Opted in' : 'Not opted in'}
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        );
      })()}

      {/* ==================== CAFE OWNER: ADVANCED ANALYSIS TAB (A–E) ==================== */}
      {user && activeCafe && activeTab === 'analysis' && (() => {
        const salesSeries = activeReport?.sales?.available
          ? (salesGranularity === 'daily'
              ? activeReport.sales.daily.slice(-14).map((d) => ({
                  key: d.date,
                  label: formatSalesBucketLabel(d.date, 'daily'),
                  revenueInr: d.revenueInr,
                  transactions: d.transactions
                }))
              : salesGranularity === 'weekly'
              ? activeReport.sales.weekly.slice(-12).map((w) => ({
                  key: w.week,
                  label: formatSalesBucketLabel(w.week, 'weekly'),
                  revenueInr: w.revenueInr,
                  transactions: w.transactions
                }))
              : activeReport.sales.monthly.slice(-12).map((m) => ({
                  key: m.month,
                  label: formatSalesBucketLabel(m.month, 'monthly'),
                  revenueInr: m.revenueInr,
                  transactions: m.transactions
                })))
          : [];
        const maxSalesBar = Math.max(1, ...salesSeries.map((pt) => pt.revenueInr));
        const maxBestDayRev = Math.max(
          1,
          ...(activeReport?.sales?.bestDays || []).map((d) => d.revenueInr)
        );
        const maxInactiveCount = Math.max(
          1,
          ...(activeReport?.retention?.inactiveBuckets || []).map((b) => b.count)
        );
        const maxTrendVisits = Math.max(
          1,
          ...(activeReport?.retention?.firstTimeVsRepeatTrend || []).map(
            (t) => t.firstTimeVisits + t.repeatVisits
          )
        );
        const cohortOffsets = Array.from(
          new Set(
            (activeReport?.retention?.monthlyCohorts || []).flatMap((c) =>
              c.retentionByMonth.map((cell) => cell.monthOffset)
            )
          )
        ).sort((a, b) => a - b);

        const scoringMethodBadge =
          activeReport?.rfm.scoringMethod === 'quantile_1_5'
            ? { label: 'Equal-group 1–5 score', cls: 'badge badge-success' }
            : activeReport?.rfm.scoringMethod === 'rule_1_5'
            ? { label: 'Simple starter rules (1–5)', cls: 'badge badge-warn' }
            : { label: 'More guest data needed', cls: 'badge badge-neutral' };

        const selectedRfmMeta =
          rfmFilter !== 'all'
            ? activeReport?.rfm.segmentMeta.find((m) => m.key === rfmFilter) || null
            : null;

        return (
        <>
          {/* Advanced Analysis Hero & Live Status */}
          <div className="agency-hero" style={{ marginBottom: '4px' }}>
            <div>
              <div className="lp-eyebrow">ADVANCED ANALYSIS &bull; {activeCafe.name.toUpperCase()}</div>
              <h1 className="lp-serif">Every number, explained simply.</h1>
              <p>
                Real sales, customer habits, 1–5 guest groups, repeat-visit trends, and coupon results from your live counter records (IST).
              </p>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
              onClick={() => handleRunCafeAnalytics(activeCafe)}
              disabled={pythonBusy}
            >
              {pythonBusy ? 'Analyzing...' : activeReport ? 'Refresh report' : 'Load report'}
            </button>
          </div>

          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
              <div className="lp-jump-pills" aria-label="Jump to analysis section">
                <a href="#cafe-report-a" className="lp-jump-pill"><strong>A</strong> Sales</a>
                <a href="#cafe-report-b" className="lp-jump-pill"><strong>B</strong> Customers</a>
                <a href="#cafe-report-c" className="lp-jump-pill"><strong>C</strong> Guest groups</a>
                <a href="#cafe-report-d" className="lp-jump-pill"><strong>D</strong> Come-back</a>
                <a href="#cafe-report-e" className="lp-jump-pill"><strong>E</strong> Coupons</a>
              </div>

              {activeReport && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '7px', fontSize: '0.75rem' }}>
                  <span className="badge badge-neutral">
                    Updated {formatDateTimeIst(activeReport.analyzedAt)}
                  </span>
                  <span className={`badge tabular ${activeReport.dataReadiness.hasVisitLedger ? 'badge-success' : 'badge-warn'}`}>
                    Bills logged: {activeReport.dataReadiness.visitCount}
                  </span>
                  <span className={`badge tabular ${activeReport.dataReadiness.hasCouponLedger ? 'badge-success' : 'badge-neutral'}`}>
                    Coupons tracked: {activeReport.dataReadiness.couponCount}
                  </span>
                  <span className="badge badge-neutral tabular">
                    Date span: {activeReport.dataReadiness.dateSpanDays} day{activeReport.dataReadiness.dateSpanDays === 1 ? '' : 's'}
                  </span>
                </div>
              )}
            </div>

            {!activeReport && pythonBusy && (
              <div className="af-empty">
                Analyzing live records for <strong>{activeCafe.name}</strong>&hellip;
              </div>
            )}

            {!activeReport && !pythonBusy && analysisError && (
              <div className="banner banner-error" role="alert">
                <span>Could not load analysis: {analysisError}</span>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                  onClick={() => handleRunCafeAnalytics(activeCafe)}
                >
                  Retry
                </button>
              </div>
            )}

            {!activeReport && !pythonBusy && !analysisError && (
              <div className="af-empty">
                Ready to analyze <strong>{activeCafe.name}</strong>. Click <strong>Load report</strong> to pull your latest numbers.
              </div>
            )}

            {activeReport && activeReport.dataReadiness.warnings.length > 0 && (
              <div className="af-readiness-box">
                <strong>Good to know before reading these numbers:</strong>
                <ul>
                  {activeReport.dataReadiness.warnings.map((w, idx) => (
                    <li key={idx}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {activeReport && (
            <>
              {/* A. Sales Tracking */}
              <div id="cafe-report-a" className="card" style={{ display: 'flex', flexDirection: 'column', gap: '16px', scrollMarginTop: '84px' }}>
                <div className="af-header">
                  <div>
                    <div className="af-title-row">
                      <span className="af-letter">A</span>
                      <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Sales Tracking</h2>
                    </div>
                    <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.79rem' }}>
                      Real bills logged at reception — no estimates or guesses.
                    </p>
                  </div>
                  {activeReport.sales.available && (
                    <div className="segmented" role="group" aria-label="Sales chart timeframe">
                      {(['daily', 'weekly', 'monthly'] as const).map((g) => (
                        <button
                          key={g}
                          type="button"
                          className={salesGranularity === g ? 'active' : ''}
                          onClick={() => setSalesGranularity(g)}
                        >
                          {g === 'daily' ? 'Daily' : g === 'weekly' ? 'Weekly' : 'Monthly'}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {!activeReport.sales.available ? (
                  <div className="af-empty">
                    Log visits at reception to unlock daily, weekly &amp; monthly sales charts.
                  </div>
                ) : (
                  <>
                    <div className="af-metrics-grid cols-5">
                      <div className="af-metric highlight">
                        <span className="af-metric-label">Total Sales (Net)</span>
                        <span className="af-metric-val tabular">{formatInr(activeReport.sales.totalRevenueInr)}</span>
                        <span className="af-metric-sub tabular">Gross {formatInr(activeReport.sales.totalGrossInr)}</span>
                      </div>
                      <div className="af-metric">
                        <span className="af-metric-label">Avg Bill (AOV)</span>
                        <span className="af-metric-val tabular">{formatInr(activeReport.sales.avgOrderValueInr)}</span>
                        <span className="af-metric-sub">Per visit bill</span>
                      </div>
                      <div className="af-metric">
                        <span className="af-metric-label">Bills Logged</span>
                        <span className="af-metric-val tabular">{activeReport.sales.totalTransactions}</span>
                        <span className="af-metric-sub">In visit ledger</span>
                      </div>
                      <div className={`af-metric ${activeReport.sales.salesGrowthPct !== null && activeReport.sales.salesGrowthPct < 0 ? 'negative' : ''}`}>
                        <span className="af-metric-label">Sales Growth</span>
                        <span className="af-metric-val tabular">
                          {activeReport.sales.salesGrowthPct === null
                            ? '—'
                            : `${activeReport.sales.salesGrowthPct >= 0 ? '+' : ''}${activeReport.sales.salesGrowthPct}%`}
                        </span>
                        <span className="af-metric-sub">
                          {activeReport.sales.salesGrowthPct === null ? 'Needs more days' : 'vs earlier period'}
                        </span>
                      </div>
                      <div className="af-metric">
                        <span className="af-metric-label">Discounts Given</span>
                        <span className="af-metric-val tabular">{formatInr(activeReport.sales.totalDiscountInr)}</span>
                        <span className="af-metric-sub">Recorded on coupons</span>
                      </div>
                    </div>

                    {salesSeries.length > 0 && (
                      <div className="af-bar-chart" role="img" aria-label={`${salesGranularity} sales bar chart`}>
                        {salesSeries.map((pt) => {
                          const heightPct = Math.max(pt.revenueInr > 0 ? 6 : 2, Math.round((pt.revenueInr / maxSalesBar) * 100));
                          return (
                            <div
                              key={pt.key}
                              className="af-bar-col"
                              title={`${pt.label}: ${formatInr(pt.revenueInr)} (${pt.transactions} bill${pt.transactions === 1 ? '' : 's'})`}
                            >
                              <span className="af-bar-val tabular">{formatInr(pt.revenueInr)}</span>
                              <div className="af-bar-rail">
                                <div className="af-bar-fill" style={{ height: `${heightPct}%` }} />
                              </div>
                              <span className="af-bar-lbl">{pt.label}</span>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    {activeReport.sales.bestDays.length > 0 && (
                      <div className="subcard" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        <strong style={{ fontSize: '0.84rem' }}>Best-performing days of the week</strong>
                        <div className="af-hlist">
                          {activeReport.sales.bestDays.map((d) => {
                            const pct = Math.max(d.revenueInr > 0 ? 5 : 0, Math.round((d.revenueInr / maxBestDayRev) * 100));
                            return (
                              <div key={d.day} className="af-hrow">
                                <span style={{ fontWeight: 600 }}>{d.day}</span>
                                <div className="af-htrack">
                                  <div className="af-hfill-repeat" style={{ width: `${pct}%` }} />
                                </div>
                                <span className="tabular" style={{ textAlign: 'right' }}>
                                  {formatInr(d.revenueInr)}{' '}
                                  <span className="muted">({d.transactions})</span>
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>

              {/* B. Customer Basics */}
              <div id="cafe-report-b" className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px', scrollMarginTop: '84px' }}>
                <div>
                  <div className="af-title-row">
                    <span className="af-letter">B</span>
                    <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Customer Basics</h2>
                  </div>
                  <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.79rem' }}>
                    Quick snapshot of how many guests you have and how often they come back.
                  </p>
                </div>

                <div className="af-metrics-grid cols-6">
                  <div className="af-metric">
                    <span className="af-metric-label">Total Guests</span>
                    <span className="af-metric-val tabular">{activeReport.customers.totalCustomers}</span>
                    <span className="af-metric-sub tabular">{activeReport.customers.lifetimeVisits} lifetime visits</span>
                  </div>
                  <div className="af-metric">
                    <span className="af-metric-label">New (Last 30d)</span>
                    <span className="af-metric-val tabular">{activeReport.customers.newCustomersLast30d}</span>
                    <span className="af-metric-sub">Joined recently</span>
                  </div>
                  <div className="af-metric">
                    <span className="af-metric-label">Returning Guests</span>
                    <span className="af-metric-val tabular">{activeReport.customers.returningCustomers}</span>
                    <span className="af-metric-sub">2 or more visits</span>
                  </div>
                  <div className="af-metric highlight">
                    <span className="af-metric-label">Repeat Rate</span>
                    <span className="af-metric-val tabular">{activeReport.customers.repeatPurchaseRatePct}%</span>
                    <span className="af-metric-sub">Come back at least once</span>
                  </div>
                  <div className="af-metric">
                    <span className="af-metric-label">Avg Visits</span>
                    <span className="af-metric-val tabular">{activeReport.customers.avgVisitsPerCustomer}</span>
                    <span className="af-metric-sub tabular">Median: {activeReport.customers.medianVisitsPerCustomer}</span>
                  </div>
                  <div className="af-metric">
                    <span className="af-metric-label">Avg Spend</span>
                    <span className="af-metric-val tabular">{formatInr(activeReport.customers.avgSpendPerCustomerInr)}</span>
                    <span className="af-metric-sub tabular">
                      {activeReport.customers.physicalCardMembers} card &bull; {activeReport.customers.qrMembers} QR
                    </span>
                  </div>
                </div>
              </div>

              {/* C. Guest Groups — Simple 1–5 Score (RFM) */}
              <div id="cafe-report-c" className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px', scrollMarginTop: '84px' }}>
                <div className="af-header">
                  <div>
                    <div className="af-title-row">
                      <span className="af-letter">C</span>
                      <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Guest Groups &mdash; Simple 1–5 Score (RFM)</h2>
                      <span className={scoringMethodBadge.cls}>{scoringMethodBadge.label}</span>
                    </div>
                    <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.79rem' }}>
                      {activeReport.rfm.note || 'Click any group below to filter your customer list and see what to send them next.'}
                    </p>
                  </div>
                </div>

                <div className="rfm-legend">
                  <div className="rfm-legend-item">
                    <strong>R &middot; Recency (1–5):</strong> How recently they visited. <strong>5</strong> = visited just now, <strong>1</strong> = long time ago.
                  </div>
                  <div className="rfm-legend-item">
                    <strong>F &middot; Frequency (1–5):</strong> How often they come. <strong>5</strong> = regular guest, <strong>1</strong> = visited once.
                  </div>
                  <div className="rfm-legend-item">
                    <strong>M &middot; Money (1–5):</strong> Total spend so far. <strong>5</strong> = top spender, <strong>1</strong> = lowest spend.
                  </div>
                </div>

                <div className="rfm-pills" role="group" aria-label="Filter customers by RFM guest group">
                  <button
                    type="button"
                    className={`rfm-pill rfm-all ${rfmFilter === 'all' ? 'selected' : ''}`}
                    onClick={() => setRfmFilter('all')}
                  >
                    All guests
                    <span className="rfm-pill-count tabular">{activeReport.rfm.customers.length}</span>
                  </button>
                  {RFM_SEGMENTS_ORDER.map((seg) => {
                    const count = activeReport.rfm.segmentCounts[seg.key];
                    return (
                      <button
                        key={seg.key}
                        type="button"
                        className={`rfm-pill ${seg.css} ${rfmFilter === seg.key ? 'selected' : ''}`}
                        onClick={() => {
                          setRfmFilter(seg.key);
                          setSegmentFilter('all');
                        }}
                      >
                        {seg.label}
                        <span className="rfm-pill-count tabular">{count}</span>
                      </button>
                    );
                  })}
                </div>

                {selectedRfmMeta ? (
                  <div className="subcard" style={{ fontSize: '0.8rem', display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                    <div>
                      <strong>{selectedRfmMeta.label}:</strong>{' '}
                      <span className="muted">{selectedRfmMeta.meaning}</span>{' '}
                      <span style={{ color: 'var(--accent)' }}>Next step: {selectedRfmMeta.suggestedAction}</span>
                    </div>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setRfmFilter('all')}>
                      Clear filter
                    </button>
                  </div>
                ) : activeReport.rfm.segmentMeta.length > 0 && (
                  <div className="field-group cols-3" style={{ gap: '8px' }}>
                    {activeReport.rfm.segmentMeta.map((meta) => (
                      <div key={meta.key} className="subcard" style={{ padding: '10px 12px', fontSize: '0.75rem' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '3px' }}>
                          <span className={`rfm-badge ${getRfmCss(meta.key)}`}>{meta.label}</span>
                          <span className="muted tabular">{activeReport.rfm.segmentCounts[meta.key]}</span>
                        </div>
                        <div className="muted" style={{ marginBottom: '2px' }}>{meta.meaning}</div>
                        <div style={{ color: 'var(--accent)', fontWeight: 500 }}>Try: {meta.suggestedAction}</div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Customer</th>
                        <th>Card ID</th>
                        <th>Visits</th>
                        <th>Total Spend</th>
                        <th>R / F / M</th>
                        <th>Group &amp; Next Step</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(() => {
                        const rows =
                          rfmFilter === 'all'
                            ? activeReport.rfm.customers
                            : activeReport.rfm.customers.filter((r) => r.segment === rfmFilter);
                        if (rows.length === 0) {
                          return (
                            <tr>
                              <td colSpan={6} className="muted" style={{ textAlign: 'center', padding: '20px' }}>
                                No guests in this group right now.
                              </td>
                            </tr>
                          );
                        }
                        return rows.map((rfmRow) => (
                          <tr key={rfmRow.id}>
                            <td style={{ fontWeight: 600 }}>{rfmRow.name}</td>
                            <td className="tabular"><strong>#{rfmRow.loyaltyId}</strong></td>
                            <td className="tabular">{rfmRow.visits}</td>
                            <td className="tabular">{formatInr(rfmRow.totalSpentInr)}</td>
                            <td>
                              <span
                                className="rfm-score-chip tabular"
                                title={`Recency ${rfmRow.rScore}, Frequency ${rfmRow.fScore}, Money ${rfmRow.mScore} (Total ${rfmRow.rfmTotal}/15)`}
                              >
                                {rfmRow.rScore}/{rfmRow.fScore}/{rfmRow.mScore}
                              </span>
                            </td>
                            <td>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                                <span className={`rfm-badge ${getRfmCss(rfmRow.segment)}`} style={{ alignSelf: 'flex-start' }}>
                                  {rfmRow.segmentLabel}
                                </span>
                                <span className="muted" style={{ fontSize: '0.72rem' }}>
                                  {rfmRow.suggestedAction}
                                </span>
                              </div>
                            </td>
                          </tr>
                        ));
                      })()}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* D. Come-Back Tracking */}
              <div id="cafe-report-d" className="card" style={{ display: 'flex', flexDirection: 'column', gap: '16px', scrollMarginTop: '84px' }}>
                <div>
                  <div className="af-title-row">
                    <span className="af-letter">D</span>
                    <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Come-Back Tracking</h2>
                  </div>
                  <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.79rem' }}>
                    How quickly guests return, who has gone quiet, and whether regulars are staying month after month.
                  </p>
                </div>

                <div className="af-metrics-grid cols-3">
                  <div className="af-metric highlight">
                    <span className="af-metric-label">Repeat Visit Rate</span>
                    <span className="af-metric-val tabular">{activeReport.retention.repeatVisitRatePct}%</span>
                    <span className="af-metric-sub">Guests who returned 2+ times</span>
                  </div>
                  <div className="af-metric">
                    <span className="af-metric-label">Avg Gap Between Visits</span>
                    <span className="af-metric-val tabular">
                      {activeReport.retention.avgVisitIntervalDays === null
                        ? '—'
                        : `${activeReport.retention.avgVisitIntervalDays} days`}
                    </span>
                    <span className="af-metric-sub">
                      {activeReport.retention.avgVisitIntervalDays === null ? 'Needs repeat bills' : 'Mean gap'}
                    </span>
                  </div>
                  <div className="af-metric">
                    <span className="af-metric-label">Typical (Median) Gap</span>
                    <span className="af-metric-val tabular">
                      {activeReport.retention.medianVisitIntervalDays === null
                        ? '—'
                        : `${activeReport.retention.medianVisitIntervalDays} days`}
                    </span>
                    <span className="af-metric-sub">
                      {activeReport.retention.medianVisitIntervalDays === null ? 'Needs repeat bills' : 'Middle value'}
                    </span>
                  </div>
                </div>

                {activeReport.retention.inactiveBuckets.length > 0 && (
                  <div className="subcard" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    <strong style={{ fontSize: '0.84rem' }}>Time since each guest&apos;s last visit</strong>
                    <div className="af-hlist">
                      {activeReport.retention.inactiveBuckets.map((b) => {
                        const pct = Math.max(b.count > 0 ? 6 : 0, Math.round((b.count / maxInactiveCount) * 100));
                        return (
                          <div key={b.label} className="af-hrow">
                            <span>{b.label}</span>
                            <div className="af-htrack">
                              <div className="af-hfill-repeat" style={{ width: `${pct}%` }} />
                            </div>
                            <span className="tabular" style={{ textAlign: 'right' }}>
                              <strong>{b.count}</strong> guest{b.count === 1 ? '' : 's'}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {!activeReport.retention.available ? (
                  <div className="af-empty">
                    Log more visits over time at reception to unlock visit gaps, first-time vs repeat trends, and monthly come-back cohorts.
                  </div>
                ) : (
                  <div className="grid-2">
                    <div className="subcard" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
                        <strong style={{ fontSize: '0.84rem' }}>First-time vs Repeat Visits</strong>
                        <span className="muted" style={{ fontSize: '0.72rem' }}>
                          <span className="af-legend-dot" style={{ background: 'rgba(158, 188, 176, 0.5)' }} />
                          First-time{' '}
                          <span className="af-legend-dot" style={{ background: 'var(--accent)', marginLeft: '8px' }} />
                          Repeat
                        </span>
                      </div>
                      {activeReport.retention.firstTimeVsRepeatTrend.length === 0 ? (
                        <div className="muted" style={{ fontSize: '0.78rem' }}>No monthly visit trend yet.</div>
                      ) : (
                        <div className="af-hlist">
                          {activeReport.retention.firstTimeVsRepeatTrend.map((t) => {
                            const firstPct = Math.round((t.firstTimeVisits / maxTrendVisits) * 100);
                            const repeatPct = Math.round((t.repeatVisits / maxTrendVisits) * 100);
                            return (
                              <div key={t.month} className="af-hrow">
                                <span className="tabular">{formatSalesBucketLabel(t.month, 'monthly')}</span>
                                <div className="af-htrack">
                                  <div className="af-hfill-first" style={{ width: `${firstPct}%` }} title={`First-time: ${t.firstTimeVisits}`} />
                                  <div className="af-hfill-repeat" style={{ width: `${repeatPct}%` }} title={`Repeat: ${t.repeatVisits}`} />
                                </div>
                                <span className="tabular" style={{ textAlign: 'right', fontSize: '0.74rem' }}>
                                  {t.firstTimeVisits} new / <strong>{t.repeatVisits}</strong> rep
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    <div className="subcard" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                      <strong style={{ fontSize: '0.84rem' }}>Monthly Come-Back Cohorts</strong>
                      {activeReport.retention.monthlyCohorts.length === 0 ? (
                        <div className="muted" style={{ fontSize: '0.78rem' }}>More months of visit data are needed for cohort rows.</div>
                      ) : (
                        <div className="table-wrap">
                          <table>
                            <thead>
                              <tr>
                                <th>Joined</th>
                                <th>Guests</th>
                                {cohortOffsets.map((off) => (
                                  <th key={off} style={{ textAlign: 'center' }}>
                                    {off === 0 ? 'Mo 0' : `+${off}m`}
                                  </th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {activeReport.retention.monthlyCohorts.map((coh) => (
                                <tr key={coh.cohortMonth}>
                                  <td className="tabular">{formatSalesBucketLabel(coh.cohortMonth, 'monthly')}</td>
                                  <td className="tabular" style={{ fontWeight: 600 }}>{coh.cohortSize}</td>
                                  {cohortOffsets.map((off) => {
                                    const cell = coh.retentionByMonth.find((c) => c.monthOffset === off);
                                    if (!cell) {
                                      return (
                                        <td key={off} className="muted" style={{ textAlign: 'center', fontSize: '0.72rem' }}>
                                          &mdash;
                                        </td>
                                      );
                                    }
                                    return (
                                      <td key={off} style={{ padding: '6px 4px' }}>
                                        <div
                                          className="cohort-cell tabular"
                                          style={getCohortCellStyle(cell.retentionPct)}
                                          title={`${cell.activeCustomers} of ${coh.cohortSize} guests returned`}
                                        >
                                          {cell.retentionPct}%
                                        </div>
                                      </td>
                                    );
                                  })}
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* E. Offer & Coupon Results */}
              <div id="cafe-report-e" className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px', scrollMarginTop: '84px' }}>
                <div>
                  <div className="af-title-row">
                    <span className="af-letter">E</span>
                    <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Offer &amp; Coupon Results</h2>
                  </div>
                  <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.79rem' }}>
                    See which WhatsApp offers brought guests back and what they actually spent after discounts and message cost.
                  </p>
                </div>

                {!activeReport.coupons.available ? (
                  <div className="af-empty" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px' }}>
                    <span>Send an AI WhatsApp offer to start tracking coupons sent, used at reception, bill sales, and net return.</span>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => setActiveTab('campaigns')}
                    >
                      Go to Campaigns &rarr;
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="af-metrics-grid cols-7">
                      <div className="af-metric">
                        <span className="af-metric-label">Coupons Sent</span>
                        <span className="af-metric-val tabular">{activeReport.coupons.couponsIssued}</span>
                        <span className="af-metric-sub">Offers issued</span>
                      </div>
                      <div className="af-metric">
                        <span className="af-metric-label">Coupons Used</span>
                        <span className="af-metric-val tabular">{activeReport.coupons.couponsRedeemed}</span>
                        <span className="af-metric-sub">Redeemed at counter</span>
                      </div>
                      <div className="af-metric">
                        <span className="af-metric-label">Usage Rate</span>
                        <span className="af-metric-val tabular">{activeReport.coupons.redemptionRatePct}%</span>
                        <span className="af-metric-sub">Used ÷ sent</span>
                      </div>
                      <div className="af-metric">
                        <span className="af-metric-label">Bill Sales Linked</span>
                        <span className="af-metric-val tabular">{formatInr(activeReport.coupons.redemptionRevenueInr)}</span>
                        <span className="af-metric-sub">Net bills collected</span>
                      </div>
                      <div className="af-metric">
                        <span className="af-metric-label">Discount Given</span>
                        <span className="af-metric-val tabular">{formatInr(activeReport.coupons.totalDiscountGivenInr)}</span>
                        <span className="af-metric-sub">Flat discounts recorded</span>
                      </div>
                      <div className="af-metric">
                        <span className="af-metric-label">WhatsApp Cost</span>
                        <span className="af-metric-val tabular">&#8377;{activeReport.coupons.totalMessageCostInr.toFixed(2)}</span>
                        <span className="af-metric-sub">Marketing sends</span>
                      </div>
                      <div className={`af-metric ${activeReport.coupons.netAttributedRevenueInr < 0 ? 'negative' : 'highlight'}`}>
                        <span className="af-metric-label">Net Return</span>
                        <span className="af-metric-val tabular">{formatInr(activeReport.coupons.netAttributedRevenueInr)}</span>
                        <span className="af-metric-sub">Sales minus cost &amp; disc.</span>
                      </div>
                    </div>

                    {activeReport.coupons.campaigns.length > 0 && (
                      <div className="table-wrap">
                        <table>
                          <thead>
                            <tr>
                              <th>Campaign</th>
                              <th>Sent</th>
                              <th>Used</th>
                              <th>Usage Rate</th>
                              <th>Bill Sales</th>
                              <th>Discount</th>
                              <th>WA Cost</th>
                            </tr>
                          </thead>
                          <tbody>
                            {activeReport.coupons.campaigns.map((camp) => (
                              <tr key={camp.triggerType}>
                                <td style={{ fontWeight: 600 }}>{formatTriggerLabel(camp.triggerType)}</td>
                                <td className="tabular">{camp.issued}</td>
                                <td className="tabular">{camp.redeemed}</td>
                                <td className="tabular">{camp.redemptionRatePct}%</td>
                                <td className="tabular">{formatInr(camp.revenueInr)}</td>
                                <td className="tabular">{formatInr(camp.discountInr)}</td>
                                <td className="tabular">&#8377;{camp.msgCostInr.toFixed(2)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </>
        );
      })()}

      {/* ==================== CAFE OWNER: CUSTOMER DATA PAGE ==================== */}
      {user && activeCafe && activeTab === 'customers' && (
        <>
          <div className="agency-hero">
            <div>
              <div className="lp-eyebrow">CUSTOMER DATA &bull; {activeCafe.name.toUpperCase()}</div>
              <h1 className="lp-serif">Every guest, organized.</h1>
              <p>
                Search by name, phone, or 4-digit card ID, and filter regulars, birthdays, win-back guests, or 1–5 RFM groups.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
              onClick={() => setActiveTab('reception')}
            >
              + Add Customer
            </button>
          </div>

          <CustomerImportPanel
            activeCafe={activeCafe}
            existingCustomers={cafeCustomers}
            isAgencyAdmin={isAgencyAdmin}
            onSuccess={(msg) => {
              setErrorMsg('');
              setBannerMsg(msg);
            }}
            onError={(msg) => {
              setBannerMsg('');
              setErrorMsg(msg);
            }}
          />

          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Customer Records &amp; Segments</h2>
                <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.8rem' }}>
                  {rfmFilter !== 'all' && activeReport
                    ? `Showing RFM group: ${RFM_SEGMENTS_ORDER.find((s) => s.key === rfmFilter)?.label || rfmFilter}`
                    : `${filteredCustomers.length} of ${cafeCustomers.length} guests shown`}
                </p>
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                <input
                  type="text"
                  aria-label="Search customers"
                  placeholder="Search name, phone or card ID"
                  value={customerSearch}
                  onChange={(e) => setCustomerSearch(e.target.value)}
                  style={{ width: '210px', padding: '7px 11px', fontSize: '0.8rem' }}
                />
                <div className="segmented">
                  {(
                    [
                      ['all', 'All'],
                      ['regular', 'Weekly'],
                      ['birthday', 'Birthday'],
                      ['inactive', 'Win-Back']
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      className={rfmFilter === 'all' && segmentFilter === k ? 'active' : ''}
                      onClick={() => {
                        setRfmFilter('all');
                        setSegmentFilter(k);
                      }}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
              </div>

              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Customer</th>
                      <th>Card ID</th>
                      <th>Visits</th>
                      <th>Spend</th>
                      {activeReport ? (
                        <>
                          <th>R / F / M</th>
                          <th>Group &amp; Next Step</th>
                        </>
                      ) : (
                        <th>Segment</th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredCustomers.length === 0 ? (
                      <tr>
                        <td colSpan={activeReport ? 6 : 5} className="muted" style={{ textAlign: 'center', padding: '24px' }}>
                          No customers in this segment yet.
                        </td>
                      </tr>
                    ) : (
                      filteredCustomers.map((c) => {
                        const rfmRow = rfmByCustomerId.get(c.id);
                        return (
                          <tr key={c.id}>
                            <td>
                              <div style={{ fontWeight: 600 }}>{c.name}</div>
                              <div className="muted tabular" style={{ fontSize: '0.76rem' }}>
                                {c.phone}{c.dob ? ` • DOB: ${c.dob}` : ''}
                              </div>
                            </td>
                            <td className="tabular"><strong>#{c.loyaltyId}</strong></td>
                            <td className="tabular">{c.visits}</td>
                            <td className="tabular">&#8377;{c.totalSpentInr.toLocaleString('en-IN')}</td>
                            {activeReport ? (
                              <>
                                <td>
                                  {rfmRow ? (
                                    <span className="rfm-score-chip tabular" title={`Recency ${rfmRow.rScore}, Frequency ${rfmRow.fScore}, Money ${rfmRow.mScore} (Total ${rfmRow.rfmTotal}/15)`}>
                                      {rfmRow.rScore}/{rfmRow.fScore}/{rfmRow.mScore}
                                    </span>
                                  ) : (
                                    <span className="muted">—</span>
                                  )}
                                </td>
                                <td>
                                  {rfmRow ? (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                                      <span className={`rfm-badge ${getRfmCss(rfmRow.segment)}`} style={{ alignSelf: 'flex-start' }}>
                                        {rfmRow.segmentLabel}
                                      </span>
                                      <span className="muted" style={{ fontSize: '0.72rem' }}>
                                        {rfmRow.suggestedAction}
                                      </span>
                                    </div>
                                  ) : (
                                    <span className="badge badge-neutral">{getSegment(c).label}</span>
                                  )}
                                </td>
                              </>
                            ) : (
                              <td><span className="badge badge-neutral">{getSegment(c).label}</span></td>
                            )}
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
      )}

      {/* ==================== CAFE OWNER: CAMPAIGNS PAGE ==================== */}
      {user && activeCafe && activeTab === 'campaigns' && (
        <>
          <div className="agency-hero">
            <div>
              <div className="lp-eyebrow">CAMPAIGNS &bull; {activeCafe.name.toUpperCase()}</div>
              <h1 className="lp-serif">Bring guests back on WhatsApp.</h1>
              <p>
                Send birthday, win-back, VIP regular, or festival offers. Every marketing send creates a tracked coupon automatically.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
              onClick={() => setActiveTab('analysis')}
            >
              Coupon Results (E) &rarr;
            </button>
          </div>

          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-label">Opted-in Guests</div>
              <div className="kpi-value tabular">
                {cafeCustomers.filter((c) => c.optedInWhatsApp).length}
              </div>
              <div className="kpi-sub">Can receive offers</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Coupons Issued</div>
              <div className="kpi-value tabular">{cafeCoupons.length}</div>
              <div className="kpi-sub">
                {cafeCoupons.filter((cp) => cp.status === 'redeemed').length} redeemed
              </div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Messages Logged</div>
              <div className="kpi-value tabular">{cafeMessages.length}</div>
              <div className="kpi-sub">
                {cafeMessages.filter((m) => m.category === 'Marketing').length} marketing
              </div>
            </div>
            <div className="kpi-card mint">
              <div className="kpi-label">Est. WhatsApp Spend</div>
              <div className="kpi-value tabular">&#8377;{totalWaCost.toFixed(2)}</div>
              <div className="kpi-sub">Meta India rates</div>
            </div>
          </div>

          <CampaignStudio
            cafe={activeCafe}
            customers={cafeCustomers}
            busy={busy}
            isCafePaused={isCafePaused}
            aiBusy={aiBusy}
            isAgencyAdmin={canManageCafes}
            getIdToken={async () => (user ? user.getIdToken() : null)}
            getSegmentKey={(c) => getSegment(c).key}
            onGenerateAi={async (trig, hint) => {
              const u = await ensureSignedIn();
              if (!u) return null;
              setAiBusy(true);
              setErrorMsg(null);
              try {
                const idToken = await u.getIdToken();
                const res = await fetch('/api/generate-message', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${idToken}`
                  },
                  body: JSON.stringify({
                    cafeId: activeCafe.id,
                    triggerType: trig,
                    festival,
                    customHint: hint
                  })
                });
                const data = await res.json();
                if (!res.ok) throw new Error(data.error || 'Failed to generate message');
                return {
                  message: String(data.message || ''),
                  source: data.source === 'gemini' ? 'gemini' : 'template'
                };
              } catch (err) {
                setErrorMsg(err instanceof Error ? err.message : 'AI message generation failed.');
                return null;
              } finally {
                setAiBusy(false);
              }
            }}
            onLaunchCampaign={async (seg, trig, label, buildBody, targets) => {
              await handleRunAiTrigger(seg, trig, label, buildBody, undefined, targets);
            }}
          />

          {/* AI Message Composer & Smart Send-Time Scheduler */}
          <div className="grid-2">
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: '1.05rem' }}>AI Message Composer</h2>
                  <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.79rem' }}>
                    Generate custom WhatsApp copy with Gemini AI (uses smart templates if key is not set yet).
                  </p>
                </div>
                {aiDraftSource && (
                  <span className={`badge ${aiDraftSource === 'gemini' ? 'badge-success' : 'badge-neutral'}`}>
                    {aiDraftSource === 'gemini' ? 'Gemini AI' : 'Smart Template'}
                  </span>
                )}
              </div>

              <div className="field-group cols-2">
                <div>
                  <label className="field-label" htmlFor="aiTriggerSelect">Campaign type</label>
                  <select
                    id="aiTriggerSelect"
                    value={aiTrigger}
                    onChange={(e) => setAiTrigger(e.target.value as 'birthday' | 'winback' | 'regular' | 'festival')}
                  >
                    <option value="winback">Win-Back (21d+ inactive)</option>
                    <option value="birthday">Birthday Week</option>
                    <option value="regular">Weekly Regular VIP</option>
                    <option value="festival">Festival Offer</option>
                  </select>
                </div>
                <div>
                  <label className="field-label" htmlFor="aiHintInput">Offer / tone hint (optional)</label>
                  <input
                    id="aiHintInput"
                    type="text"
                    maxLength={120}
                    placeholder="e.g. Free brownie on ₹299+"
                    value={aiCustomHint}
                    onChange={(e) => setAiCustomHint(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={handleGenerateAiMessage}
                  disabled={aiBusy || isCafePaused}
                >
                  {aiBusy ? 'Generating...' : 'Generate with AI'}
                </button>
                {aiDraftMessage && (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busy || isCafePaused}
                    onClick={() => {
                      const segMap = {
                        birthday: 'birthday',
                        winback: 'inactive',
                        regular: 'regular',
                        festival: 'all'
                      } as const;
                      handleRunAiTrigger(
                        segMap[aiTrigger],
                        aiTrigger,
                        `AI ${formatTriggerLabel(aiTrigger)}`,
                        (c) =>
                          aiDraftMessage
                            .replace(/\{FirstName\}/g, c.name.split(' ')[0])
                            .replace(/\{CardID\}/g, `#${c.loyaltyId}`)
                      );
                    }}
                  >
                    Send Draft to Matching Guests
                  </button>
                )}
              </div>

              {aiDraftMessage && (
                <textarea
                  rows={3}
                  aria-label="Generated WhatsApp message draft"
                  value={aiDraftMessage}
                  onChange={(e) => setAiDraftMessage(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '10px',
                    border: '1px solid var(--border-strong)',
                    background: 'var(--bg)',
                    color: 'var(--ink)',
                    fontFamily: 'inherit',
                    fontSize: '0.84rem'
                  }}
                />
              )}
            </div>

            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Smart Send Time &amp; Schedule</h2>
                  <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.79rem' }}>
                    Calculates best send times in IST from your real customer visit hours.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleLoadSmartSchedule}
                  disabled={scheduleBusy}
                >
                  {scheduleBusy ? 'Analyzing...' : scheduleRecs ? 'Refresh Times' : 'Analyze Best Times'}
                </button>
              </div>

              {!scheduleRecs ? (
                <div className="af-empty">
                  Click <strong>Analyze Best Times</strong> to calculate your café&apos;s peak hours and recommended auto-send schedule from real visit data.
                </div>
              ) : (
                <>
                  <div className="subcard" style={{ fontSize: '0.8rem' }}>
                    Based on <strong>{scheduleRecs.basedOnVisits}</strong> logged visit{scheduleRecs.basedOnVisits === 1 ? '' : 's'} &bull; Peak hour: <strong>{scheduleRecs.peakVisitHourIst}</strong> &bull; Best day: <strong>{scheduleRecs.bestDay}</strong>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {scheduleRecs.recommendations.map((rec) => (
                      <div key={rec.triggerType} className="record-row" style={{ alignItems: 'center', gap: '10px' }}>
                        <div>
                          <div style={{ fontWeight: 600, fontSize: '0.84rem' }}>
                            {formatTriggerLabel(rec.triggerType)} &bull; <span style={{ color: 'var(--accent)' }}>{rec.recommendedTimeIst}</span>
                          </div>
                          <div className="muted" style={{ fontSize: '0.74rem' }}>
                            {rec.cadence} &mdash; {rec.reason}
                          </div>
                        </div>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.76rem', cursor: 'pointer', flexShrink: 0 }}>
                          <input
                            type="checkbox"
                            checked={Boolean(autoScheduleEnabled[rec.triggerType])}
                            onChange={(e) =>
                              setAutoScheduleEnabled((prev) => ({
                                ...prev,
                                [rec.triggerType]: e.target.checked
                              }))
                            }
                            style={{ accentColor: 'var(--accent)', width: '15px', height: '15px' }}
                          />
                          Auto
                        </label>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: '1.05rem' }}>AI WhatsApp Campaigns</h2>
                  <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.8rem' }}>
                    Send targeted offers — each send also creates a tracked coupon
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
                  onClick={() => setActiveTab('analysis')}
                >
                  Advanced Analysis &rarr;
                </button>
              </div>

              {activeReport && (
                <div className="subcard" style={{ fontSize: '0.8rem' }}>
                  <strong>{activeReport.customers.repeatPurchaseRatePct}% Repeat Rate</strong> &bull; Avg Visits:{' '}
                  <strong>{activeReport.customers.avgVisitsPerCustomer}</strong> &bull; Avg Bill:{' '}
                  <strong>
                    {activeReport.sales.available
                      ? formatInr(activeReport.sales.avgOrderValueInr)
                      : formatInr(activeReport.customers.avgSpendPerCustomerInr)}
                  </strong>
                </div>
              )}

              <div className="field-group cols-2">
                <button
                  type="button"
                  className="subcard"
                  style={{ textAlign: 'left', cursor: 'pointer', color: 'var(--ink)' }}
                  disabled={busy || isCafePaused}
                  onClick={() =>
                    handleRunAiTrigger('birthday', 'birthday', 'Birthday Week', (c, cafeName) =>
                      `Happy Birthday Week from ${cafeName}, ${c.name.split(' ')[0]}! Bring 2 friends for a FREE coffee. Show Card #${c.loyaltyId}.`
                    )
                  }
                >
                  <div style={{ fontWeight: 700, fontSize: '0.84rem' }}>Send Birthday Offers</div>
                  <div className="muted" style={{ fontSize: '0.76rem' }}>Upcoming birthdays</div>
                </button>

                <button
                  type="button"
                  className="subcard"
                  style={{ textAlign: 'left', cursor: 'pointer', color: 'var(--ink)' }}
                  disabled={busy || isCafePaused}
                  onClick={() =>
                    handleRunAiTrigger('inactive', 'winback', 'Monthly Win-Back', (c, cafeName) =>
                      `We miss you at ${cafeName}, ${c.name.split(' ')[0]}! Take ₹100 OFF this weekend with Card #${c.loyaltyId}.`
                    )
                  }
                >
                  <div style={{ fontWeight: 700, fontSize: '0.84rem' }}>Send Win-Back Offers</div>
                  <div className="muted" style={{ fontSize: '0.76rem' }}>21+ day inactive guests</div>
                </button>

                <button
                  type="button"
                  className="subcard"
                  style={{ textAlign: 'left', cursor: 'pointer', color: 'var(--ink)' }}
                  disabled={busy || isCafePaused}
                  onClick={() =>
                    handleRunAiTrigger('regular', 'regular', 'Weekly VIP Perk', (c) =>
                      `VIP Regular Perk for ${c.name.split(' ')[0]}! Free size upgrade today with Card #${c.loyaltyId}.`
                    )
                  }
                >
                  <div style={{ fontWeight: 700, fontSize: '0.84rem' }}>Reward Regulars</div>
                  <div className="muted" style={{ fontSize: '0.76rem' }}>3+ visit VIP guests</div>
                </button>

                <div className="subcard" style={{ display: 'flex', flexDirection: 'column', gap: '6px', padding: '10px' }}>
                  <select value={festival} onChange={(e) => setFestival(e.target.value)} style={{ padding: '6px 8px', fontSize: '0.78rem' }}>
                    <option value="diwali">Diwali Combo</option>
                    <option value="ipl">IPL Match Night</option>
                    <option value="rainy">Monsoon Chai</option>
                    <option value="newyear">New Year Offer</option>
                  </select>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy || isCafePaused}
                    onClick={() => {
                      const templates: Record<string, (c: Customer, cafeName: string) => string> = {
                        diwali: (c) => `Happy Diwali, ${c.name.split(' ')[0]}! Buy 1 Latte & get a Brownie 50% off. Card #${c.loyaltyId}.`,
                        ipl: (c) => `Match Night at 7:30 PM! Cold Coffee + Fries ₹249. Show Card #${c.loyaltyId}.`,
                        rainy: (c) => `Rainy craving? Hot Masala Chai + Bun Maska ₹149 till 8 PM! Card #${c.loyaltyId}.`,
                        newyear: (c) => `20% OFF your New Year group bill this week! Show Card #${c.loyaltyId}.`
                      };
                      handleRunAiTrigger('all', 'festival', 'Festival Blast', templates[festival]);
                    }}
                  >
                    Send Festival Blast
                  </button>
                </div>
              </div>

              <div className="divider">
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', marginBottom: '8px' }}>
                  <strong>WhatsApp Outbox</strong>
                  <span className="muted">Latest {Math.min(12, cafeMessages.length)}</span>
                </div>
                {cafeMessages.length === 0 ? (
                  <div className="subcard muted" style={{ fontSize: '0.8rem', textAlign: 'center' }}>
                    No messages sent yet.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {cafeMessages.slice(0, 12).map((m) => {
                      const status = m.deliveryStatus || 'queued';
                      const cost = status === 'failed' ? 0 : typeof m.costInr === 'number' ? m.costInr : m.category === 'Marketing' ? 0.86 : 0.11;
                      const badgeCls =
                        status === 'read' || status === 'delivered' || status === 'sent'
                          ? 'badge badge-success'
                          : status === 'failed'
                            ? 'badge badge-danger'
                            : 'badge badge-neutral';
                      const statusLabel =
                        status === 'read'
                          ? 'Read'
                          : status === 'delivered'
                            ? 'Delivered'
                            : status === 'sent'
                              ? 'Sent'
                              : status === 'failed'
                                ? 'Failed'
                                : 'Logged only';
                      return (
                        <div key={m.id} className="subcard" style={{ padding: '10px 12px', fontSize: '0.8rem' }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '3px' }}>
                            <strong>{m.customerName} (#{m.loyaltyId})</strong>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                              <span className={badgeCls} style={{ fontSize: '0.7rem' }}>{statusLabel}</span>
                              <span className="muted tabular">{m.category} &bull; &#8377;{cost.toFixed(2)}</span>
                            </div>
                          </div>
                          <div className="muted">{m.body}</div>
                          {status === 'failed' && m.deliveryError && (
                            <div style={{ marginTop: '4px', fontSize: '0.74rem', color: '#b91c1c' }}>
                              Meta error: {m.deliveryError}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
          </div>
          <MetaWebhookPanel cafe={activeCafe} user={user} />
        </>
      )}

      {/* ==================== CAFE OWNER: REFERRAL PROGRAM PAGE ==================== */}
      {user && activeCafe && activeTab === 'referrals' && (
        <>
          <div className="agency-hero">
            <div>
              <div className="lp-eyebrow">REFERRAL PROGRAM &bull; {activeCafe.name.toUpperCase()}</div>
              <h1 className="lp-serif">Turn regulars into word-of-mouth.</h1>
              <p>
                Prepare a simple friend-invite offer for your loyal guests. Automated referral payout tracking can be enabled once you finalize your reward rule.
              </p>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
              onClick={() => setActiveTab('customers')}
            >
              Pick Regular Guests &rarr;
            </button>
          </div>

          <div className="grid-2">
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '1.05rem' }}>How it works</h2>
                <p className="muted" style={{ margin: '3px 0 0', fontSize: '0.82rem' }}>
                  Simple 3-step referral flow with zero app downloads or QR codes.
                </p>
              </div>
              <div className="subcard" style={{ fontSize: '0.84rem', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div><strong>1. Share invite:</strong> Hand a regular guest or message them their 4-digit Card ID invite note.</div>
                <div><strong>2. Friend visits:</strong> At the counter, the friend mentions that Card ID during Visit #1.</div>
                <div><strong>3. Both get rewarded:</strong> Reward both guests on their coffee bill and log the visit at Reception Register.</div>
              </div>
              <div className="af-readiness-box">
                <strong>Tracking note:</strong> Automated referral code attribution is not yet enabled on the database ledger, so no referral conversion numbers are shown here. Use the invite message builder on the right to start sharing manually today.
              </div>
            </div>

            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '1.05rem' }}>WhatsApp invite message builder</h2>
                <p className="muted" style={{ margin: '3px 0 0', fontSize: '0.82rem' }}>
                  Customize your friend-referral copy and copy it to share with your VIP regulars.
                </p>
              </div>
              <label className="field-label" htmlFor="referralOfferText">Offer wording</label>
              <textarea
                id="referralOfferText"
                rows={4}
                value={referralOfferText}
                onChange={(e) => {
                  setReferralOfferText(e.target.value);
                  setReferralCopied(false);
                }}
                style={{
                  width: '100%',
                  padding: '10px 12px',
                  borderRadius: '10px',
                  border: '1px solid var(--border-strong)',
                  background: 'var(--bg)',
                  color: 'var(--ink)',
                  fontFamily: 'inherit',
                  fontSize: '0.86rem',
                  resize: 'vertical'
                }}
              />
              <div className="subcard" style={{ fontSize: '0.82rem' }}>
                <div className="muted" style={{ fontSize: '0.72rem', marginBottom: '4px' }}>Preview</div>
                <div>
                  {`Invite from ${activeCafe.name}! ${referralOfferText}`}
                </div>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => {
                  const text = `Invite from ${activeCafe.name}! ${referralOfferText}`;
                  void navigator.clipboard?.writeText(text);
                  setReferralCopied(true);
                }}
              >
                {referralCopied ? 'Copied to clipboard!' : 'Copy referral message'}
              </button>
            </div>
          </div>
        </>
      )}

      {/* ==================== CAFE OWNER: PAYMENT & USAGE PAGE ==================== */}
      {user && activeCafe && activeTab === 'payment' && (() => {
        const marketingMsgs = cafeMessages.filter((m) => m.category === 'Marketing');
        const utilityMsgs = cafeMessages.filter((m) => m.category === 'Utility');
        const marketingCost = marketingMsgs.length * 0.86;
        const utilityCost = utilityMsgs.length * 0.11;
        return (
          <>
            <div className="agency-hero">
              <div>
                <div className="lp-eyebrow">PAYMENT &amp; USAGE &bull; {activeCafe.name.toUpperCase()}</div>
                <h1 className="lp-serif">Transparent plan &amp; message costs.</h1>
                <p>
                  Live breakdown of your café account status, estimated WhatsApp API fees, and tracked counter bills.
                </p>
              </div>
              <span
                className={`badge ${
                  activeCafe.status === 'active'
                    ? 'badge-success'
                    : activeCafe.status === 'paused'
                    ? 'badge-danger'
                    : 'badge-warn'
                }`}
                style={{ textTransform: 'capitalize', padding: '6px 12px', fontSize: '0.78rem' }}
              >
                Plan Status: {activeCafe.status}
              </span>
            </div>

            <div className="kpi-grid">
              <div className="kpi-card mint">
                <div className="kpi-label">Est. WhatsApp Spend</div>
                <div className="kpi-value tabular">&#8377;{totalWaCost.toFixed(2)}</div>
                <div className="kpi-sub">Meta India rates</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Marketing Messages</div>
                <div className="kpi-value tabular">&#8377;{marketingCost.toFixed(2)}</div>
                <div className="kpi-sub tabular">{marketingMsgs.length} sent (~&#8377;0.86 each)</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Utility Receipts</div>
                <div className="kpi-value tabular">&#8377;{utilityCost.toFixed(2)}</div>
                <div className="kpi-sub tabular">{utilityMsgs.length} sent (~&#8377;0.11 each)</div>
              </div>
              <div className="kpi-card">
                <div className="kpi-label">Tracked Bill Revenue</div>
                <div className="kpi-value tabular">&#8377;{totalRevenue.toLocaleString('en-IN')}</div>
                <div className="kpi-sub tabular">{totalVisits} total visits</div>
              </div>
            </div>

            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Billing details</h2>
              <div className="subcard" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', fontSize: '0.84rem' }}>
                <div>
                  <div className="muted" style={{ fontSize: '0.74rem' }}>Café Account</div>
                  <strong>{activeCafe.name}</strong>
                </div>
                <div>
                  <div className="muted" style={{ fontSize: '0.74rem' }}>Owner Email</div>
                  <strong>{activeCafe.ownerEmail}</strong>
                </div>
                <div>
                  <div className="muted" style={{ fontSize: '0.74rem' }}>City</div>
                  <strong>{activeCafe.city}</strong>
                </div>
                <div>
                  <div className="muted" style={{ fontSize: '0.74rem' }}>Default Avg Order</div>
                  <strong className="tabular">&#8377;{activeCafe.avgOrderInr.toLocaleString('en-IN')}</strong>
                </div>
              </div>
              <p className="muted" style={{ margin: 0, fontSize: '0.8rem' }}>
                No card or online checkout is connected inside this dashboard. Subscription billing and Meta WhatsApp settlement are managed directly with your Sugar RockTech agency partner (figures above reflect estimated logged message rates, not paid invoices).
              </p>
            </div>
          </>
        );
      })()}
      </div>

      <footer className="portal-footer">
        <span>
          &copy; {new Date().getFullYear()}{' '}
          {isAgencyAdmin && activeTab === 'agency'
            ? 'Sugar RockTech Agency Portal.'
            : `${activeCafe?.name || 'Sugar RockTech'}.`}
        </span>
        <span>Partner caf&eacute;s &amp; reception workflow synced live.</span>
      </footer>
      </div>
      {deleteModalCafe && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-otp-title"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1200,
            background: 'rgba(2, 6, 23, 0.78)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px'
          }}
        >
          <div
            className="card"
            style={{
              width: '100%',
              maxWidth: '460px',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
              borderColor: 'rgba(248, 113, 113, 0.45)'
            }}
          >
            <div>
              <h2 id="delete-otp-title" style={{ margin: 0, fontSize: '1.1rem', color: '#f87171' }}>
                Delete &ldquo;{deleteModalCafe.name}&rdquo; with Email OTP
              </h2>
              <p className="muted" style={{ margin: '6px 0 0', fontSize: '0.82rem' }}>
                This permanently deletes the caf&eacute; and all of its customers, visits, messages, and coupons. A 6-digit one-time code must be sent to an authorized approver&apos;s Google email.
              </p>
            </div>

            {deleteOtpError && (
              <div className="banner banner-error" role="alert" style={{ margin: 0 }}>
                <span>{deleteOtpError}</span>
              </div>
            )}

            {deleteOtpSentTo && (
              <div className="banner banner-success" style={{ margin: 0 }}>
                <span>
                  6-digit OTP sent to <strong>{deleteOtpSentTo}</strong>. Expires in 10 minutes.
                </span>
              </div>
            )}

            <div>
              <label className="field-label" htmlFor="deleteOtpApproverSelect">
                Send OTP to Approver Email
              </label>
              <select
                id="deleteOtpApproverSelect"
                value={deleteOtpApprover}
                onChange={(e) => setDeleteOtpApprover(e.target.value)}
                disabled={deleteOtpBusy}
              >
                <option value={AGENCY_ADMIN_EMAIL}>
                  Primary Admin — {AGENCY_ADMIN_EMAIL}
                </option>
                {teamMembers
                  .filter((m) => m.role === 'manager' || m.canApproveDelete)
                  .map((m) => (
                    <option key={m.email} value={m.email}>
                      {m.role === 'manager' ? 'Manager' : 'Authorized Employee'} — {m.name || m.email} ({m.email})
                    </option>
                  ))}
              </select>
            </div>

            <button
              type="button"
              className="btn btn-secondary"
              disabled={deleteOtpBusy}
              onClick={handleSendDeleteOtp}
            >
              {deleteOtpBusy && !deleteOtpSentTo
                ? 'Sending OTP...'
                : deleteOtpSentTo
                  ? 'Resend 6-Digit OTP'
                  : 'Send 6-Digit OTP'}
            </button>

            <form onSubmit={handleConfirmDeleteCafe} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <label className="field-label" htmlFor="deleteOtpCodeInput">
                  Enter 6-Digit OTP Code
                </label>
                <input
                  id="deleteOtpCodeInput"
                  type="text"
                  inputMode="numeric"
                  pattern="\d{6}"
                  maxLength={6}
                  placeholder="123456"
                  value={deleteOtpCode}
                  onChange={(e) => setDeleteOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  disabled={deleteOtpBusy}
                  style={{ letterSpacing: '0.2em', fontWeight: 700, textAlign: 'center', fontSize: '1.1rem' }}
                />
              </div>

              <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={deleteOtpBusy}
                  onClick={() => {
                    setDeleteModalCafe(null);
                    setDeleteOtpCode('');
                    setDeleteOtpSentTo(null);
                    setDeleteOtpError(null);
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn btn-primary btn-sm"
                  disabled={deleteOtpBusy || deleteOtpCode.length !== 6}
                  style={{ background: '#dc2626', borderColor: '#dc2626' }}
                >
                  {deleteOtpBusy && deleteOtpCode.length === 6 ? 'Verifying & Deleting...' : 'Confirm Permanent Delete'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <AiChatWidget
        isAgencyAdmin={isAgencyAdmin}
        activeCafe={activeCafe}
        cafes={cafes}
        customers={customers}
        getIdToken={async () => (user ? user.getIdToken() : null)}
      />
    </div>
  );
}
