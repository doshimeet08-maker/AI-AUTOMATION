import React, { useEffect, useMemo, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  User
} from 'firebase/auth';
import {
  addDoc,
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
  CafeProfile,
  CafeStatus,
  CampaignMessage,
  Customer,
  PythonAnalyticsReport
} from './types';
import LandingPage from './LandingPage';

type TabId = 'agency' | 'reception' | 'stats';
type SegmentFilter = 'all' | 'regular' | 'birthday' | 'inactive';

const AGENCY_ADMIN_EMAIL = 'doshimeet08@gmail.com';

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
  const [pythonReport, setPythonReport] = useState<PythonAnalyticsReport | null>(null);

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
  const [festival, setFestival] = useState('diwali');

  const [busy, setBusy] = useState(false);
  const [pythonBusy, setPythonBusy] = useState(false);
  const [bannerMsg, setBannerMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isAgencyAdmin = (user?.email || '').toLowerCase() === AGENCY_ADMIN_EMAIL;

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

    const unsubAuth = onAuthStateChanged(auth, (currentUser) => {
      unsubCafes?.();
      unsubCusts?.();
      unsubMsgs?.();
      unsubCafes = null;
      unsubCusts = null;
      unsubMsgs = null;

      setUser(currentUser);
      setAuthReady(true);

      if (!currentUser) {
        setCafes([]);
        setCustomers([]);
        setMessages([]);
        setPythonReport(null);
        setActiveTab('agency');
        return;
      }

      const email = (currentUser.email || '').toLowerCase();
      const admin = email === AGENCY_ADMIN_EMAIL;
      setActiveTab(admin ? 'agency' : 'reception');

      const cafesQ = admin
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

      const custsQ = admin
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

      const msgsQ = admin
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
    });

    return () => {
      unsubAuth();
      unsubCafes?.();
      unsubCusts?.();
      unsubMsgs?.();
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

  const activeCustomer = useMemo(
    () => cafeCustomers.find((c) => c.id === activeCustomerId) || null,
    [cafeCustomers, activeCustomerId]
  );

  const filteredCustomers = useMemo(
    () =>
      cafeCustomers.filter(
        (c) => segmentFilter === 'all' || getSegment(c).key === segmentFilter
      ),
    [cafeCustomers, segmentFilter]
  );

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
      const nowIso = new Date().toISOString();
      const payload: Omit<Customer, 'id'> = {
        ownerId: activeCafe.ownerId,
        ownerEmail: activeCafe.ownerEmail,
        cafeId: activeCafe.id,
        loyaltyId,
        name: custName.trim(),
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

      const docRef = await addDoc(collection(db, 'customers'), payload);
      setActiveCustomerId(docRef.id);
      setLookupQuery(loyaltyId);

      if (custOptIn) {
        await addDoc(collection(db, 'messages'), {
          ownerId: activeCafe.ownerId,
          ownerEmail: activeCafe.ownerEmail,
          cafeId: activeCafe.id,
          customerId: docRef.id,
          customerName: payload.name,
          loyaltyId,
          category: 'Utility',
          triggerType: 'verification',
          costInr: 0.14,
          body: `Welcome to ${activeCafe.name}! Your Physical Card ID is ${loyaltyId}. Visit #1 (₹${initialBill}) recorded. Next: ${payload.activeOffer}`,
          createdAt: nowIso
        });
      }

      setCustName('');
      setCustPhone('');
      setCustDob('');
      setCardIdInput('');
      setBannerMsg(`Registered ${payload.name} with Card ID #${loyaltyId} and logged Visit #1 (₹${initialBill}).`);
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
      const nextVisits = activeCustomer.visits + 1;
      const nextOffer = computeNextOffer(nextVisits);
      const nowIso = new Date().toISOString();

      await updateDoc(doc(db, 'customers', activeCustomer.id), {
        visits: nextVisits,
        totalSpentInr: activeCustomer.totalSpentInr + bill,
        lastVisitAt: nowIso,
        activeOffer: nextOffer,
        offerRedeemed: redeemOffer ? false : activeCustomer.offerRedeemed
      });

      const body = redeemOffer
        ? `Visit #${nextVisits} logged at ${activeCafe.name} (Bill ₹${bill}) & offer redeemed! Next: ${nextOffer}`
        : `Visit #${nextVisits} logged at ${activeCafe.name} (Bill ₹${bill}). Next: ${nextOffer}`;

      await addDoc(collection(db, 'messages'), {
        ownerId: activeCafe.ownerId,
        ownerEmail: activeCafe.ownerEmail,
        cafeId: activeCafe.id,
        customerId: activeCustomer.id,
        customerName: activeCustomer.name,
        loyaltyId: activeCustomer.loyaltyId,
        category: 'Utility',
        triggerType: 'verification',
        costInr: 0.14,
        body,
        createdAt: nowIso
      });

      setBannerMsg(`Logged Visit #${nextVisits} for ${activeCustomer.name} (Card #${activeCustomer.loyaltyId}).`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to log visit.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRunPythonAnalytics(targetCafe?: CafeProfile) {
    const cafeToAnalyze = targetCafe || activeCafe;
    if (!cafeToAnalyze) return;
    const u = await ensureSignedIn();
    if (!u) return;

    setPythonBusy(true);
    setErrorMsg(null);
    try {
      const idToken = await u.getIdToken();
      const targetCusts = customers.filter((c) => c.cafeId === cafeToAnalyze.id);
      const targetMsgs = messages.filter((m) => m.cafeId === cafeToAnalyze.id);

      const res = await fetch('/api/analytics', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({
          cafeName: cafeToAnalyze.name,
          avgOrderInr: cafeToAnalyze.avgOrderInr,
          customers: targetCusts,
          messages: targetMsgs
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Python analytics failed');
      setPythonReport(data as PythonAnalyticsReport);
      setBannerMsg(`Python statistical report ready for ${cafeToAnalyze.name}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Python analytics error.');
    } finally {
      setPythonBusy(false);
    }
  }

  async function handleRunAiTrigger(
    targetSegment: 'all' | 'birthday' | 'inactive' | 'regular',
    triggerType: CampaignMessage['triggerType'],
    label: string,
    buildBody: (c: Customer, cafeName: string) => string,
    overrideCafe?: CafeProfile
  ) {
    const targetCafe = overrideCafe || activeCafe;
    if (!targetCafe) return;
    if (isCafePaused) {
      setErrorMsg('This cafe account is paused.');
      return;
    }
    const u = await ensureSignedIn();
    if (!u) return;

    const scopeCustomers = customers.filter((c) => c.cafeId === targetCafe.id);
    const targets = scopeCustomers.filter(
      (c) => c.optedInWhatsApp && (targetSegment === 'all' || getSegment(c).key === targetSegment)
    );
    if (targets.length === 0) {
      setBannerMsg(`No opted-in customers match "${label}" in ${targetCafe.name}.`);
      return;
    }

    setBusy(true);
    setErrorMsg(null);
    try {
      const nowIso = new Date().toISOString();
      const CHUNK_SIZE = 8;

      for (let i = 0; i < targets.length; i += CHUNK_SIZE) {
        const chunk = targets.slice(i, i + CHUNK_SIZE);
        const batch = writeBatch(db);
        for (const c of chunk) {
          const body = buildBody(c, targetCafe.name);
          batch.update(doc(db, 'customers', c.id), {
            activeOffer: body,
            offerRedeemed: false
          });
          const msgRef = doc(collection(db, 'messages'));
          batch.set(msgRef, {
            ownerId: targetCafe.ownerId,
            ownerEmail: targetCafe.ownerEmail,
            cafeId: targetCafe.id,
            customerId: c.id,
            customerName: c.name,
            loyaltyId: c.loyaltyId,
            category: 'Marketing',
            triggerType,
            costInr: 1.02,
            body,
            createdAt: nowIso
          });
        }
        await batch.commit();
      }

      setBannerMsg(
        `AI queued ${targets.length} "${label}" WhatsApp message${
          targets.length > 1 ? 's' : ''
        } for ${targetCafe.name} (est. ₹${(targets.length * 1.02).toFixed(2)}).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to run AI trigger.');
    } finally {
      setBusy(false);
    }
  }

  const totalVisits = useMemo(() => cafeCustomers.reduce((s, c) => s + c.visits, 0), [cafeCustomers]);
  const totalRevenue = useMemo(() => cafeCustomers.reduce((s, c) => s + c.totalSpentInr, 0), [cafeCustomers]);
  const totalWaCost = useMemo(() => cafeMessages.reduce((s, m) => s + m.costInr, 0), [cafeMessages]);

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
  const totalNetworkWaCost = messages.reduce((s, m) => s + m.costInr, 0);
  const maxCafeMsgs = Math.max(
    1,
    ...cafes.map((c) => messages.filter((m) => m.cafeId === c.id).length)
  );

  return (
    <div className="portal-page">
      {/* Sticky Forest Emerald Topbar */}
      <header className="portal-nav">
        <div className="portal-nav-inner">
          <div className="portal-brand">
            <span className="lp-logo-badge">
              <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M18 8h1a4 4 0 010 8h-1M2 8h16v9a4 4 0 01-4 4H6a4 4 0 01-4-4V8z" />
              </svg>
            </span>
            <div className="portal-brand-text">
              <span className="portal-brand-name">
                {isAgencyAdmin ? 'BrewLoop' : activeCafe ? activeCafe.name : 'BrewLoop'}
              </span>
              <span className="portal-brand-sub">
                {isAgencyAdmin ? 'AGENCY PORTAL' : 'CAFE RECEPTION'}
              </span>
            </div>
          </div>

          <nav className="tabs" aria-label="Workspace navigation">
            {isAgencyAdmin && (
              <button
                type="button"
                className={`tab-btn ${activeTab === 'agency' ? 'active' : ''}`}
                onClick={() => setActiveTab('agency')}
              >
                Agency Accounts
                <span className="pill-count tabular">{cafes.length}</span>
              </button>
            )}
            <button
              type="button"
              className={`tab-btn ${activeTab === 'reception' ? 'active' : ''}`}
              onClick={() => setActiveTab('reception')}
            >
              Reception &amp; Customers
              <span className="pill-count tabular">{cafeCustomers.length}</span>
            </button>
            <button
              type="button"
              className={`tab-btn ${activeTab === 'stats' ? 'active' : ''}`}
              onClick={() => setActiveTab('stats')}
            >
              AI &amp; WhatsApp Stats
            </button>
          </nav>

          <div className="auth-bar">
            {isAgencyAdmin && cafes.length > 0 && activeTab !== 'agency' && (
              <select
                aria-label="Switch active cafe account"
                value={activeCafe?.id || ''}
                onChange={(e) => {
                  setSelectedCafeId(e.target.value);
                  setActiveCustomerId(null);
                  setPythonReport(null);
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
              {isAgencyAdmin ? 'Agency Owner' : user.email}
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
              Signed in as <strong>{user.email}</strong>. Ask your Agency Owner to add this email under <strong>Agency Accounts</strong> to activate your cafe dashboard.
            </p>
          </div>
        )}

        {/* ==================== AGENCY OWNER DASHBOARD ==================== */}
        {user && isAgencyAdmin && activeTab === 'agency' && (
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
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    if (inspectedCafe) handleRunPythonAnalytics(inspectedCafe);
                  }}
                  disabled={pythonBusy || !inspectedCafe}
                >
                  {pythonBusy ? 'Analyzing...' : 'Refresh Python stats'}
                </button>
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
                                      handleRunPythonAnalytics(c);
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
                                      setActiveTab('reception');
                                    }}
                                  >
                                    Open
                                  </button>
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
                              if (!pythonReport || pythonReport.cafeName !== inspectedCafe.name) {
                                handleRunPythonAnalytics(inspectedCafe);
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
                            <div className="subcard muted" style={{ textAlign: 'center' }}>Running Python analytics...</div>
                          ) : pythonReport && pythonReport.cafeName === inspectedCafe.name ? (
                            <>
                              <div className="field-group cols-2">
                                <div className="subcard">
                                  <div className="muted" style={{ fontSize: '0.72rem' }}>Repeat Rate</div>
                                  <strong className="tabular" style={{ fontSize: '1.1rem', color: 'var(--accent)' }}>
                                    {pythonReport.summary.repeatRatePct}%
                                  </strong>
                                </div>
                                <div className="subcard">
                                  <div className="muted" style={{ fontSize: '0.72rem' }}>Mean Visits</div>
                                  <strong className="tabular" style={{ fontSize: '1.1rem' }}>
                                    {pythonReport.summary.meanVisitsPerCustomer}
                                  </strong>
                                </div>
                              </div>
                              <div className="subcard muted tabular">
                                Birthdays: <strong style={{ color: 'var(--ink)' }}>{pythonReport.cohortCounts.birthday}</strong> &bull; Win-Back:{' '}
                                <strong style={{ color: 'var(--ink)' }}>{pythonReport.cohortCounts.inactive}</strong> &bull; Regulars:{' '}
                                <strong style={{ color: 'var(--ink)' }}>{pythonReport.cohortCounts.regular}</strong>
                              </div>
                            </>
                          ) : (
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleRunPythonAnalytics(inspectedCafe)}>
                              Run Python Stats
                            </button>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>

                {/* Add a Café Owner Form */}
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
              </div>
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
                    const cCost = cMsgs.reduce((s, m) => s + m.costInr, 0);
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
        )}

      {/* ==================== CAFE OWNER: RECEPTION & CUSTOMERS (NO QR) ==================== */}
      {user && activeCafe && activeTab === 'reception' && (() => {
        const todayStr = new Date().toDateString();
        const todaysVisits = cafeCustomers
          .filter((c) => new Date(c.lastVisitAt || c.createdAt).toDateString() === todayStr)
          .sort((a, b) => (b.lastVisitAt || b.createdAt).localeCompare(a.lastVisitAt || a.createdAt));

        function getLastBill(cust: Customer): number {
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
                          Card ID: <strong style={{ color: 'var(--ink)' }}>#{activeCustomer.loyaltyId}</strong> &bull; {maskPhone(activeCustomer.phone)} &bull; Visits:{' '}
                          <strong style={{ color: 'var(--ink)' }}>{activeCustomer.visits}</strong>
                        </div>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <div className="muted" style={{ fontSize: '0.72rem' }}>Total Spend</div>
                        <strong className="tabular">&#8377;{activeCustomer.totalSpentInr.toLocaleString('en-IN')}</strong>
                      </div>
                    </div>

                    <div className="record-row" style={{ fontSize: '0.8rem' }}>
                      <span>
                        <strong>Active Offer: </strong>
                        <span className="muted">{activeCustomer.activeOffer}</span>
                      </span>
                    </div>

                    <div className="field-group cols-3" style={{ alignItems: 'end' }}>
                      <div>
                        <label className="field-label" htmlFor="visitBillAmount">Bill amount (&#8377;)</label>
                        <input id="visitBillAmount" type="number" min={0} step={10} value={visitBillAmount} onChange={(e) => setVisitBillAmount(e.target.value)} />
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
              <div>
                <h2 className="lp-serif" style={{ margin: 0, fontSize: '1.5rem', lineHeight: 1.1 }}>Today&apos;s visits</h2>
                <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.78rem' }}>
                  Every visit logged at this counter.
                </p>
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

      {/* ==================== AI & WHATSAPP STATS TAB ==================== */}
      {user && activeCafe && activeTab === 'stats' && (
        <>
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

          <div className="grid-2 grid-2-rev">
            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Customer Records &amp; Segments</h2>
                  <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.8rem' }}>
                    Grouped automatically by visit frequency &amp; birthday
                  </p>
                </div>
                <div className="segmented">
                  {(
                    [
                      ['all', 'All'],
                      ['regular', 'Weekly'],
                      ['birthday', 'Birthday'],
                      ['inactive', 'Win-Back']
                    ] as const
                  ).map(([k, lbl]) => (
                    <button key={k} type="button" className={segmentFilter === k ? 'active' : ''} onClick={() => setSegmentFilter(k)}>
                      {lbl}
                    </button>
                  ))}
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
                      <th>Segment</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredCustomers.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="muted" style={{ textAlign: 'center', padding: '24px' }}>
                          No customers in this segment yet.
                        </td>
                      </tr>
                    ) : (
                      filteredCustomers.map((c) => (
                        <tr key={c.id}>
                          <td>
                            <div style={{ fontWeight: 600 }}>{c.name}</div>
                            <div className="muted tabular" style={{ fontSize: '0.76rem' }}>{maskPhone(c.phone)}</div>
                          </td>
                          <td className="tabular"><strong>#{c.loyaltyId}</strong></td>
                          <td className="tabular">{c.visits}</td>
                          <td className="tabular">&#8377;{c.totalSpentInr.toLocaleString('en-IN')}</td>
                          <td><span className="badge badge-neutral">{getSegment(c).label}</span></td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: '1.05rem' }}>AI WhatsApp Campaigns</h2>
                  <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.8rem' }}>
                    Send targeted messages or run Python stats
                  </p>
                </div>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleRunPythonAnalytics()} disabled={pythonBusy}>
                  {pythonBusy ? 'Analyzing...' : 'Python Stats'}
                </button>
              </div>

              {pythonReport && pythonReport.cafeName === activeCafe.name && (
                <div className="subcard" style={{ fontSize: '0.8rem' }}>
                  <strong>{pythonReport.summary.repeatRatePct}% Repeat Rate</strong> &bull; Mean Visits:{' '}
                  <strong>{pythonReport.summary.meanVisitsPerCustomer}</strong> &bull; Avg Ticket:{' '}
                  <strong>&#8377;{pythonReport.summary.avgTicketInr}</strong>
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
                  <span className="muted">Latest 4</span>
                </div>
                {cafeMessages.length === 0 ? (
                  <div className="subcard muted" style={{ fontSize: '0.8rem', textAlign: 'center' }}>
                    No messages sent yet.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {cafeMessages.slice(0, 4).map((m) => (
                      <div key={m.id} className="subcard" style={{ padding: '10px 12px', fontSize: '0.8rem' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '3px' }}>
                          <strong>{m.customerName} (#{m.loyaltyId})</strong>
                          <span className="muted tabular">{m.category} &bull; &#8377;{m.costInr.toFixed(2)}</span>
                        </div>
                        <div className="muted">{m.body}</div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}
      </div>

      <footer className="portal-footer">
        <span>
          &copy; {new Date().getFullYear()}{' '}
          {isAgencyAdmin && activeTab === 'agency'
            ? 'BrewLoop Agency Portal.'
            : `${activeCafe?.name || 'BrewLoop'}.`}
        </span>
        <span>Partner caf&eacute;s &amp; reception workflow synced live.</span>
      </footer>
    </div>
  );
}
