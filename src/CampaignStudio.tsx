import React, { useEffect, useMemo, useState } from 'react';
import { CafeProfile, CampaignMessage, Customer } from './types';

interface CampaignPreset {
  id: string;
  title: string;
  tagline: string;
  badge: string;
  image: string;
  audience: 'all' | 'regular' | 'inactive14' | 'inactive30' | 'manual';
  triggerType: CampaignMessage['triggerType'];
  greeting: string;
  offerCode: string;
  condition: string;
  isCustom?: boolean;
}

const BUILTIN_PRESETS: CampaignPreset[] = [
  {
    id: 'summer-time',
    title: 'Summer Time',
    tagline: 'Have chill with cold coffee',
    badge: 'Seasonal',
    image: '/campaigns/vip_combo.jpg',
    audience: 'all',
    triggerType: 'festival',
    greeting: 'Hi {Name}! Beat the heat at {CafeName} — have chill with cold coffee today.',
    offerCode: '{Name}-10% off',
    condition: 'Valid on all iced drinks & cold coffees this week'
  },
  {
    id: 'birthday-treat',
    title: 'Birthday Treat',
    tagline: 'Free signature coffee + brownie',
    badge: 'High Redemption',
    image: '/campaigns/birthday_coffee.jpg',
    audience: 'all',
    triggerType: 'birthday',
    greeting: 'Happy Birthday Week from {CafeName}, {Name}! Bring 2 friends for a special treat.',
    offerCode: 'BDAY-FREE',
    condition: 'Valid during birthday week. Show Card #{CardID}.'
  },
  {
    id: 'winback-14',
    title: 'We Miss You (₹100 OFF)',
    tagline: 'Bring back inactive guests',
    badge: '14d+ Inactive',
    image: '/campaigns/winback_offer.jpg',
    audience: 'inactive14',
    triggerType: 'winback',
    greeting: 'We miss you at {CafeName}, {Name}! Drop in soon for a flat comeback reward.',
    offerCode: 'COMEBACK100',
    condition: 'Flat ₹100 OFF orders above ₹299. Valid until Sunday.'
  },
  {
    id: 'vip-regular',
    title: 'Weekly Regular VIP',
    tagline: 'Free size upgrade for regulars',
    badge: 'Margin-Safe',
    image: '/campaigns/vip_combo.jpg',
    audience: 'regular',
    triggerType: 'regular',
    greeting: 'Thank you for being a regular at {CafeName}, {Name}! Enjoy a VIP perk on us.',
    offerCode: 'VIP-UPGRADE',
    condition: 'Show Card #{CardID} at the counter.'
  }
];

interface CampaignStudioProps {
  cafe: CafeProfile;
  customers: Customer[];
  busy: boolean;
  isCafePaused: boolean;
  aiBusy: boolean;
  isAgencyAdmin: boolean;
  getIdToken: () => Promise<string | null>;
  onGenerateAi: (
    triggerType: 'birthday' | 'winback' | 'regular' | 'festival',
    customHint: string
  ) => Promise<{ message: string; source: 'gemini' | 'template' } | null>;
  onLaunchCampaign: (
    targetSegment: 'all' | 'birthday' | 'inactive' | 'regular',
    triggerType: CampaignMessage['triggerType'],
    label: string,
    buildBody: (c: Customer, cafeName: string) => string,
    overrideTargets?: Customer[]
  ) => Promise<void>;
  getSegmentKey: (c: Customer) => 'birthday' | 'inactive' | 'regular' | 'new';
}

type SegmentOption = 'manual' | 'regular' | 'inactive14' | 'inactive30' | 'all';

function daysSinceLastVisit(c: Customer): number {
  const ts = new Date(c.lastVisitAt || c.createdAt).getTime();
  if (Number.isNaN(ts)) return 0;
  return Math.max(0, Math.floor((Date.now() - ts) / 86400000));
}

function resizeImageToDataUrl(file: File, maxWidth = 640, quality = 0.72): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Could not process image'));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = () => reject(new Error('Invalid image file'));
      img.src = String(reader.result || '');
    };
    reader.onerror = () => reject(new Error('Could not read file'));
    reader.readAsDataURL(file);
  });
}

function fillPlaceholders(template: string, c: { name: string; loyaltyId: string }, cafeName: string): string {
  const firstName = (c.name || 'Guest').split(' ')[0] || 'Guest';
  return template
    .replace(/\{Name\}/gi, c.name || 'Guest')
    .replace(/\{FirstName\}/gi, firstName)
    .replace(/\{CafeName\}/gi, cafeName)
    .replace(/\{CardID\}/gi, c.loyaltyId || '0000');
}

export default function CampaignStudio({
  cafe,
  customers,
  busy,
  isCafePaused,
  aiBusy,
  isAgencyAdmin,
  getIdToken,
  onGenerateAi,
  onLaunchCampaign,
  getSegmentKey
}: CampaignStudioProps) {
  // Step 1: Event offer title
  const [offerTitle, setOfferTitle] = useState('');
  // Step 2: Image upload / selection
  const [headerImage, setHeaderImage] = useState('');
  const [imageUrlInput, setImageUrlInput] = useState('');
  const [imageError, setImageError] = useState('');
  // Step 3: Greeting, Offer code, Optional condition
  const [greetingText, setGreetingText] = useState('Hi {Name}! Special treat waiting for you at {CafeName}.');
  const [offerCode, setOfferCode] = useState('{Name}-10% off');
  const [conditionText, setConditionText] = useState('');
  const [triggerType, setTriggerType] = useState<CampaignMessage['triggerType']>('festival');
  // Step 4: Segmentation
  const [segmentOption, setSegmentOption] = useState<SegmentOption>('regular');
  const [pickedIds, setPickedIds] = useState<Set<string>>(new Set());
  const [pickSearch, setPickSearch] = useState('');
  // Presets (built-in + agency-uploaded)
  const [customPresets, setCustomPresets] = useState<CampaignPreset[]>([]);
  const [presetMsg, setPresetMsg] = useState('');
  const [presetError, setPresetError] = useState('');
  const [showUploadPreset, setShowUploadPreset] = useState(false);
  const [newPresetTitle, setNewPresetTitle] = useState('');
  const [newPresetTagline, setNewPresetTagline] = useState('');
  const [newPresetImage, setNewPresetImage] = useState('');
  const [newPresetGreeting, setNewPresetGreeting] = useState('');
  const [newPresetOfferCode, setNewPresetOfferCode] = useState('');
  const [newPresetCondition, setNewPresetCondition] = useState('');
  const [savingPreset, setSavingPreset] = useState(false);

  const optedIn = useMemo(() => customers.filter((c) => c.optedInWhatsApp), [customers]);

  const regularCustomers = useMemo(
    () => optedIn.filter((c) => c.visits >= 2 || getSegmentKey(c) === 'regular'),
    [optedIn, getSegmentKey]
  );

  const inactive14Customers = useMemo(
    () => optedIn.filter((c) => daysSinceLastVisit(c) >= 14),
    [optedIn]
  );

  const inactive30Customers = useMemo(
    () => optedIn.filter((c) => daysSinceLastVisit(c) >= 30),
    [optedIn]
  );

  const filteredPickList = useMemo(() => {
    const q = pickSearch.trim().toLowerCase();
    if (!q) return optedIn;
    return optedIn.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.phone.toLowerCase().includes(q) ||
        c.loyaltyId.toLowerCase().includes(q)
    );
  }, [optedIn, pickSearch]);

  const targetCustomers = useMemo(() => {
    if (segmentOption === 'manual') {
      return optedIn.filter((c) => pickedIds.has(c.id));
    }
    if (segmentOption === 'regular') return regularCustomers;
    if (segmentOption === 'inactive14') return inactive14Customers;
    if (segmentOption === 'inactive30') return inactive30Customers;
    return optedIn;
  }, [segmentOption, optedIn, pickedIds, regularCustomers, inactive14Customers, inactive30Customers]);

  const effectiveImage = imageUrlInput.trim() || headerImage;

  const sampleCustomer = useMemo(
    () =>
      targetCustomers[0] ||
      optedIn[0] || {
        name: 'Riya',
        loyaltyId: '8989'
      },
    [targetCustomers, optedIn]
  );

  function buildFullMessage(c: { name: string; loyaltyId: string }, cafeName: string): string {
    const parts: string[] = [];
    if (greetingText.trim()) {
      parts.push(fillPlaceholders(greetingText.trim(), c, cafeName));
    }
    if (offerCode.trim()) {
      parts.push(`Offer Code: ${fillPlaceholders(offerCode.trim(), c, cafeName)}`);
    }
    if (conditionText.trim()) {
      parts.push(`Note: ${fillPlaceholders(conditionText.trim(), c, cafeName)}`);
    }
    return parts.join('\n');
  }

  const previewText = useMemo(
    () => buildFullMessage(sampleCustomer, cafe.name),
    [greetingText, offerCode, conditionText, sampleCustomer, cafe.name]
  );

  const estCostInr = (targetCustomers.length * 0.86).toFixed(2);

  useEffect(() => {
    let active = true;
    async function loadPresets() {
      try {
        const token = await getIdToken();
        if (!token) return;
        const res = await fetch('/api/presets', {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (!res.ok) return;
        const data = await res.json();
        if (active && Array.isArray(data.presets)) {
          setCustomPresets(
            data.presets.map((p: Record<string, unknown>) => ({
              id: String(p.id || ''),
              title: String(p.title || 'Preset'),
              tagline: String(p.tagline || ''),
              badge: String(p.badge || 'Agency Preset'),
              image: String(p.image || ''),
              audience: (['all', 'regular', 'inactive14', 'inactive30', 'manual'].includes(String(p.audience))
                ? String(p.audience)
                : 'all') as CampaignPreset['audience'],
              triggerType: (['birthday', 'winback', 'regular', 'festival'].includes(String(p.triggerType))
                ? String(p.triggerType)
                : 'festival') as CampaignMessage['triggerType'],
              greeting: String(p.greeting || ''),
              offerCode: String(p.offerCode || ''),
              condition: String(p.condition || ''),
              isCustom: true
            }))
          );
        }
      } catch {
        // Non-blocking: built-in presets still show
      }
    }
    void loadPresets();
    return () => {
      active = false;
    };
  }, [getIdToken]);

  async function handleCampaignImageUpload(file: File | null) {
    if (!file) return;
    setImageError('');
    try {
      const dataUrl = await resizeImageToDataUrl(file);
      setHeaderImage(dataUrl);
      setImageUrlInput('');
    } catch (err) {
      setImageError(err instanceof Error ? err.message : 'Failed to load image.');
    }
  }

  async function handlePresetImageUpload(file: File | null) {
    if (!file) return;
    setPresetError('');
    try {
      const dataUrl = await resizeImageToDataUrl(file);
      setNewPresetImage(dataUrl);
    } catch (err) {
      setPresetError(err instanceof Error ? err.message : 'Failed to load preset image.');
    }
  }

  function applyPreset(preset: CampaignPreset) {
    setOfferTitle(preset.title);
    setHeaderImage(preset.image);
    setImageUrlInput('');
    setGreetingText(preset.greeting);
    setOfferCode(preset.offerCode);
    setConditionText(preset.condition);
    setTriggerType(preset.triggerType);
    setSegmentOption(preset.audience);
    requestAnimationFrame(() => {
      const el = document.getElementById('step1OfferTitle');
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el?.focus();
    });
  }

  async function handleAiDraft() {
    const res = await onGenerateAi(
      triggerType === 'verification' ? 'regular' : triggerType,
      offerTitle || conditionText || ''
    );
    if (res?.message) {
      setGreetingText(res.message);
    }
  }

  async function handleSavePreset(e: React.FormEvent) {
    e.preventDefault();
    if (!isAgencyAdmin) return;
    setPresetError('');
    setPresetMsg('');
    if (!newPresetTitle.trim()) {
      setPresetError('Preset title is required.');
      return;
    }
    setSavingPreset(true);
    try {
      const token = await getIdToken();
      const res = await fetch('/api/presets', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        body: JSON.stringify({
          title: newPresetTitle.trim(),
          tagline: newPresetTagline.trim(),
          badge: 'Agency Preset',
          image: newPresetImage || '/campaigns/vip_combo.jpg',
          greeting: newPresetGreeting.trim() || `Hi {Name}! Check out our ${newPresetTitle.trim()} offer at {CafeName}.`,
          offerCode: newPresetOfferCode.trim(),
          condition: newPresetCondition.trim(),
          triggerType: 'festival',
          audience: 'all'
        })
      });
      const data = await res.json();
      if (!res.ok) {
        setPresetError(data.error || 'Failed to upload preset.');
        return;
      }
      if (data.preset) {
        setCustomPresets((prev) => [{ ...data.preset, isCustom: true }, ...prev]);
      }
      setNewPresetTitle('');
      setNewPresetTagline('');
      setNewPresetImage('');
      setNewPresetGreeting('');
      setNewPresetOfferCode('');
      setNewPresetCondition('');
      setShowUploadPreset(false);
      setPresetMsg('Preset uploaded and now visible to all cafés.');
    } catch {
      setPresetError('Network error while uploading preset.');
    } finally {
      setSavingPreset(false);
    }
  }

  async function handleDeletePreset(id: string) {
    if (!isAgencyAdmin) return;
    setPresetError('');
    setPresetMsg('');
    try {
      const token = await getIdToken();
      const res = await fetch(`/api/presets/${id}`, {
        method: 'DELETE',
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setPresetError(data.error || 'Failed to delete preset.');
        return;
      }
      setCustomPresets((prev) => prev.filter((p) => p.id !== id));
      setPresetMsg('Preset deleted.');
    } catch {
      setPresetError('Network error while deleting preset.');
    }
  }

  async function handleSend() {
    if (targetCustomers.length === 0 || isCafePaused || busy) return;
    const legacySeg: 'all' | 'birthday' | 'inactive' | 'regular' =
      segmentOption === 'regular'
        ? 'regular'
        : segmentOption === 'inactive14' || segmentOption === 'inactive30'
          ? 'inactive'
          : 'all';
    await onLaunchCampaign(
      legacySeg,
      triggerType,
      offerTitle.trim() || 'Café Offer',
      (c, cn) => buildFullMessage(c, cn),
      targetCustomers
    );
  }

  const allPresets = [...customPresets, ...BUILTIN_PRESETS];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
      {/* ==================== STEP 1 TO 5: MANUAL CAMPAIGN MAKING ==================== */}
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '1.15rem' }}>Following Steps for Making Campaign</h2>
            <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.82rem' }}>
              Complete steps 1 to 5 to send a WhatsApp offer to your customers — or pick a Preset below.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              setOfferTitle('');
              setHeaderImage('');
              setImageUrlInput('');
              setGreetingText('');
              setOfferCode('');
              setConditionText('');
              setSegmentOption('manual');
              setPickedIds(new Set());
              document.getElementById('step1OfferTitle')?.focus();
            }}
          >
            Reset Form
          </button>
        </div>

        {/* 1. Event Offer Title */}
        <section className="cs-step-block">
          <label className="field-label" htmlFor="step1OfferTitle" style={{ fontSize: '0.92rem', fontWeight: 700 }}>
            1. Event Offer Title
          </label>
          <input
            id="step1OfferTitle"
            type="text"
            placeholder="e.g. Summer Cold Coffee Offer"
            value={offerTitle}
            onChange={(e) => setOfferTitle(e.target.value)}
            style={{ width: '100%' }}
          />
        </section>

        {/* 2. Image Upload (Selection of Image) */}
        <section className="cs-step-block">
          <div style={{ fontSize: '0.92rem', fontWeight: 700, marginBottom: '6px' }}>
            2. Image Upload (Selection of Image)
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
            <label className="btn btn-secondary btn-sm" style={{ cursor: 'pointer', margin: 0 }}>
              Upload Image
              <input
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={(e) => void handleCampaignImageUpload(e.target.files?.[0] || null)}
              />
            </label>
            <input
              type="url"
              placeholder="Or paste image URL (https://...)"
              value={imageUrlInput}
              onChange={(e) => setImageUrlInput(e.target.value)}
              style={{ flex: '1 1 220px' }}
            />
            {effectiveImage && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setHeaderImage('');
                  setImageUrlInput('');
                }}
              >
                Remove Image
              </button>
            )}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '8px' }}>
            {[
              { label: 'Cold Coffee / VIP', src: '/campaigns/vip_combo.jpg' },
              { label: 'Birthday', src: '/campaigns/birthday_coffee.jpg' },
              { label: 'Comeback', src: '/campaigns/winback_offer.jpg' }
            ].map((img) => (
              <button
                key={img.src}
                type="button"
                className={`btn btn-sm ${effectiveImage === img.src ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => {
                  setHeaderImage(img.src);
                  setImageUrlInput('');
                }}
              >
                {img.label}
              </button>
            ))}
          </div>
          {imageError && <div style={{ color: '#f87171', fontSize: '0.78rem', marginTop: '4px' }}>{imageError}</div>}
          {effectiveImage && (
            <img
              src={effectiveImage}
              alt="Selected campaign visual"
              style={{ marginTop: '10px', maxWidth: '220px', maxHeight: '140px', borderRadius: '10px', objectFit: 'cover', border: '1px solid rgba(167,243,208,0.2)' }}
            />
          )}
        </section>

        {/* 3. Greeting, Offer Code, Condition (optional) */}
        <section className="cs-step-block" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <div style={{ fontSize: '0.92rem', fontWeight: 700 }}>
              3. Message Details
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              disabled={aiBusy}
              onClick={() => void handleAiDraft()}
            >
              {aiBusy ? 'Drafting...' : '✨ Help Write Greeting (AI)'}
            </button>
          </div>

          <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.82rem' }}>
            <span>Text for greeting (use <code>{'{Name}'}</code> for customer name, <code>{'{CafeName}'}</code> for café)</span>
            <textarea
              rows={2}
              placeholder="e.g. Hi {Name}, have chill with cold coffee at {CafeName}!"
              value={greetingText}
              onChange={(e) => setGreetingText(e.target.value)}
            />
          </label>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.82rem' }}>
              <span>Offer code (e.g. 10% off or <code>{'{Name}-10% off'}</code>)</span>
              <input
                type="text"
                placeholder="e.g. {Name}-10% off"
                value={offerCode}
                onChange={(e) => setOfferCode(e.target.value)}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.82rem' }}>
              <span>Condition (optional)</span>
              <input
                type="text"
                placeholder="e.g. Valid on orders above ₹299"
                value={conditionText}
                onChange={(e) => setConditionText(e.target.value)}
              />
            </label>
          </div>
        </section>

        {/* 4. Segmentation of Customer (with counts) */}
        <section className="cs-step-block" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div style={{ fontSize: '0.92rem', fontWeight: 700 }}>
            4. Segmentation of Customer <span className="muted" style={{ fontWeight: 400, fontSize: '0.8rem' }}>(count = number of opted-in customers)</span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '8px' }}>
            {[
              { id: 'manual' as SegmentOption, label: 'Manually', count: pickedIds.size },
              { id: 'regular' as SegmentOption, label: 'Regular customer', count: regularCustomers.length },
              { id: 'inactive14' as SegmentOption, label: '14 Days inactive', count: inactive14Customers.length },
              { id: 'inactive30' as SegmentOption, label: '30 Days inactive', count: inactive30Customers.length },
              { id: 'all' as SegmentOption, label: 'All opted-in', count: optedIn.length }
            ].map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`btn btn-sm ${segmentOption === opt.id ? 'btn-primary' : 'btn-secondary'}`}
                style={{ justifyContent: 'space-between', display: 'flex', padding: '10px 12px' }}
                onClick={() => setSegmentOption(opt.id)}
              >
                <span>{opt.label}</span>
                <span className="tabular" style={{ fontWeight: 700 }}>({opt.count})</span>
              </button>
            ))}
          </div>

          {segmentOption === 'manual' && (
            <div style={{ border: '1px solid rgba(167,243,208,0.18)', borderRadius: '10px', padding: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                <input
                  type="text"
                  placeholder="Search name, phone or card ID"
                  value={pickSearch}
                  onChange={(e) => setPickSearch(e.target.value)}
                  style={{ flex: '1 1 200px' }}
                />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setPickedIds(new Set(filteredPickList.map((c) => c.id)))}
                >
                  Select All
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setPickedIds(new Set())}
                >
                  Clear
                </button>
              </div>
              <div style={{ maxHeight: '200px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                {filteredPickList.length === 0 ? (
                  <div className="muted" style={{ fontSize: '0.8rem', padding: '8px' }}>No opted-in customers found.</div>
                ) : (
                  filteredPickList.map((c) => {
                    const checked = pickedIds.has(c.id);
                    return (
                      <label
                        key={c.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          padding: '6px 8px',
                          borderRadius: '6px',
                          background: checked ? 'rgba(16,185,129,0.15)' : 'transparent',
                          cursor: 'pointer',
                          fontSize: '0.82rem'
                        }}
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              setPickedIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(c.id)) next.delete(c.id);
                                else next.add(c.id);
                                return next;
                              });
                            }}
                          />
                          <strong>{c.name}</strong>
                          <span className="muted tabular">{c.phone}</span>
                        </span>
                        <span className="muted tabular">#{c.loyaltyId} &bull; {c.visits} visits</span>
                      </label>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </section>

        {/* 5. Send Message to Customer (with live WhatsApp preview) */}
        <section
          className="cs-step-block"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
            gap: '16px',
            alignItems: 'start',
            borderTop: '1px solid rgba(167,243,208,0.16)',
            paddingTop: '14px'
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ fontSize: '0.92rem', fontWeight: 700 }}>
              5. Send Message to Customer
            </div>
            <div style={{ fontSize: '0.84rem', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <div><strong>Campaign:</strong> {offerTitle.trim() || 'Untitled Campaign'}</div>
              <div><strong>Recipients:</strong> <span className="tabular">{targetCustomers.length}</span> opted-in customer{targetCustomers.length === 1 ? '' : 's'}</div>
              <div><strong>Est. Meta WhatsApp cost:</strong> <span className="tabular">₹{estCostInr}</span></div>
            </div>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || isCafePaused || targetCustomers.length === 0}
              onClick={() => void handleSend()}
              style={{ alignSelf: 'flex-start' }}
            >
              {busy ? 'Sending...' : `5. Send Message to ${targetCustomers.length} Customer${targetCustomers.length === 1 ? '' : 's'}`}
            </button>
            <div className="muted" style={{ fontSize: '0.75rem' }}>
              — Completion of manual campaign making —
            </div>
          </div>

          <div
            style={{
              background: '#0b141a',
              borderRadius: '14px',
              padding: '12px',
              border: '1px solid rgba(167,243,208,0.18)',
              maxWidth: '340px'
            }}
          >
            <div style={{ fontSize: '0.72rem', color: '#a7f3d0', marginBottom: '8px', fontWeight: 600 }}>
              Live WhatsApp Preview ({sampleCustomer.name})
            </div>
            <div style={{ background: '#005c4b', color: '#e9edef', borderRadius: '10px', overflow: 'hidden', fontSize: '0.82rem' }}>
              {effectiveImage && (
                <img
                  src={effectiveImage}
                  alt="Preview"
                  style={{ width: '100%', maxHeight: '140px', objectFit: 'cover', display: 'block' }}
                />
              )}
              <div style={{ padding: '9px 11px', whiteSpace: 'pre-wrap', lineHeight: 1.4 }}>
                {previewText || 'Your campaign message will appear here...'}
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* ==================== PRESETS SECTION (BELOW 1-5) ==================== */}
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '1.15rem' }}>Presets</h2>
            <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.82rem' }}>
              Tap any preset card to fill steps 1–3 automatically.
            </p>
          </div>
          {isAgencyAdmin && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setShowUploadPreset((v) => !v)}
            >
              {showUploadPreset ? 'Close Upload' : '+ Upload New Preset'}
            </button>
          )}
        </div>

        {!isAgencyAdmin && (
          <div className="muted" style={{ fontSize: '0.76rem' }}>
            New presets can only be uploaded by the agency owner or manager.
          </div>
        )}

        {presetError && <div style={{ color: '#f87171', fontSize: '0.82rem' }}>{presetError}</div>}
        {presetMsg && <div style={{ color: '#6ee7b7', fontSize: '0.82rem' }}>{presetMsg}</div>}

        {/* Agency Owner / Manager Upload Form */}
        {isAgencyAdmin && showUploadPreset && (
          <form
            onSubmit={handleSavePreset}
            style={{
              border: '1px solid rgba(16,185,129,0.35)',
              borderRadius: '12px',
              padding: '14px',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px',
              background: 'rgba(16,185,129,0.06)'
            }}
          >
            <div style={{ fontWeight: 700, fontSize: '0.92rem' }}>Upload New Agency Preset (Agency Owner / Manager Only)</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.8rem' }}>
                Preset Title *
                <input
                  type="text"
                  required
                  placeholder="e.g. Summer Time"
                  value={newPresetTitle}
                  onChange={(e) => setNewPresetTitle(e.target.value)}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.8rem' }}>
                Short Caption
                <input
                  type="text"
                  placeholder="e.g. Have chill with cold coffee"
                  value={newPresetTagline}
                  onChange={(e) => setNewPresetTagline(e.target.value)}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.8rem' }}>
                Offer Code
                <input
                  type="text"
                  placeholder="e.g. {Name}-10% off"
                  value={newPresetOfferCode}
                  onChange={(e) => setNewPresetOfferCode(e.target.value)}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.8rem' }}>
                Optional Condition
                <input
                  type="text"
                  placeholder="e.g. Valid on cold coffees"
                  value={newPresetCondition}
                  onChange={(e) => setNewPresetCondition(e.target.value)}
                />
              </label>
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.8rem' }}>
              Greeting Text
              <textarea
                rows={2}
                placeholder="e.g. Hi {Name}! Have chill with cold coffee at {CafeName}."
                value={newPresetGreeting}
                onChange={(e) => setNewPresetGreeting(e.target.value)}
              />
            </label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center' }}>
              <label className="btn btn-secondary btn-sm" style={{ cursor: 'pointer', margin: 0 }}>
                Upload Preset Image
                <input
                  type="file"
                  accept="image/*"
                  style={{ display: 'none' }}
                  onChange={(e) => void handlePresetImageUpload(e.target.files?.[0] || null)}
                />
              </label>
              {newPresetImage && (
                <img
                  src={newPresetImage}
                  alt="New preset preview"
                  style={{ width: '64px', height: '48px', borderRadius: '6px', objectFit: 'cover' }}
                />
              )}
              <button type="submit" className="btn btn-primary btn-sm" disabled={savingPreset} style={{ marginLeft: 'auto' }}>
                {savingPreset ? 'Uploading...' : 'Save Preset'}
              </button>
            </div>
          </form>
        )}

        {/* Preset Cards Grid */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: '12px' }}>
          {allPresets.map((preset) => (
            <div
              key={preset.id}
              style={{
                border: '1px solid rgba(167,243,208,0.18)',
                borderRadius: '12px',
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
                background: 'rgba(255,255,255,0.02)'
              }}
            >
              {preset.image && (
                <img
                  src={preset.image}
                  alt={preset.title}
                  style={{ width: '100%', height: '120px', objectFit: 'cover' }}
                />
              )}
              <div style={{ padding: '10px', display: 'flex', flexDirection: 'column', gap: '4px', flex: 1 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                  <strong style={{ fontSize: '0.9rem' }}>{preset.title}</strong>
                  <span className="badge badge-accent" style={{ fontSize: '0.66rem' }}>{preset.badge}</span>
                </div>
                <div className="muted" style={{ fontSize: '0.78rem', flex: 1 }}>
                  {preset.tagline || preset.offerCode}
                </div>
                <div style={{ display: 'flex', gap: '6px', marginTop: '6px' }}>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    style={{ flex: 1 }}
                    onClick={() => applyPreset(preset)}
                  >
                    Use Preset
                  </button>
                  {isAgencyAdmin && preset.isCustom && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void handleDeletePreset(preset.id)}
                      title="Delete preset"
                    >
                      ✕
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
