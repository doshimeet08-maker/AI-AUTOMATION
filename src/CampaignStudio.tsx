import React, { useMemo, useState } from 'react';
import { CafeProfile, CampaignMessage, Customer } from './types';

interface CampaignPreset {
  id: string;
  title: string;
  badge: string;
  image: string;
  audience: 'all' | 'birthday' | 'inactive' | 'regular';
  triggerType: CampaignMessage['triggerType'];
  discountInr: number;
  validityNote: string;
  body: string;
}

const CAMPAIGN_PRESETS: CampaignPreset[] = [
  {
    id: 'birthday-treat',
    title: 'Birthday Treat',
    badge: 'High Redemption',
    image: '/campaigns/birthday_coffee.jpg',
    audience: 'birthday',
    triggerType: 'birthday',
    discountInr: 0,
    validityNote: 'Valid during birthday week',
    body: 'Happy Birthday Week from {CafeName}, {FirstName}! Bring 2 friends & enjoy a FREE signature coffee + brownie. Show Card #{CardID} at reception.'
  },
  {
    id: 'winback-100',
    title: 'We Miss You (₹100 OFF)',
    badge: '21d+ Inactive',
    image: '/campaigns/winback_offer.jpg',
    audience: 'inactive',
    triggerType: 'winback',
    discountInr: 100,
    validityNote: 'Valid until Sunday',
    body: 'We miss you at {CafeName}, {FirstName}! Drop in this weekend for flat ₹100 OFF orders above ₹299. Show Card #{CardID} at the counter.'
  },
  {
    id: 'vip-regular',
    title: 'Weekly Regular VIP',
    badge: 'Margin-Safe',
    image: '/campaigns/vip_combo.jpg',
    audience: 'regular',
    triggerType: 'regular',
    discountInr: 0,
    validityNote: 'Valid today & tomorrow',
    body: 'VIP Regular Perk at {CafeName}, {FirstName}! Enjoy a FREE drink size upgrade or butter croissant add-on on your next visit. Card #{CardID}.'
  }
];

interface CampaignStudioProps {
  cafe: CafeProfile;
  customers: Customer[];
  busy: boolean;
  isCafePaused: boolean;
  aiBusy: boolean;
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

type AudienceMode = 'preset' | 'manual' | 'ai' | 'pick';

function daysSinceLastVisit(c: Customer): number {
  const ts = new Date(c.lastVisitAt || c.createdAt).getTime();
  if (Number.isNaN(ts)) return 0;
  return Math.max(0, Math.floor((Date.now() - ts) / 86400000));
}

function parseAiCondition(text: string): {
  minVisits: number;
  minSpend: number;
  minInactiveDays: number;
  maxVisits: number | null;
} {
  const lower = text.toLowerCase();
  let minVisits = 0;
  let minSpend = 0;
  let minInactiveDays = 0;
  let maxVisits: number | null = null;

  const visitMatch = lower.match(/(\d+)\s*\+?\s*(?:v\b|visit|visits)/);
  if (visitMatch) minVisits = Number(visitMatch[1]) || 0;

  if (lower.includes('new') || lower.includes('first visit') || lower.includes('1 visit')) {
    minVisits = 1;
    maxVisits = 1;
  }

  const spendMatch = lower.match(/(?:₹|rs\.?|inr)?\s*(\d+)\s*\+?\s*(?:spend|spent|bill|₹)/) || lower.match(/₹\s*(\d+)/);
  if (spendMatch) minSpend = Number(spendMatch[1]) || 0;

  const daysMatch = lower.match(/(\d+)\s*\+?\s*(?:d\b|day|days)/);
  if (daysMatch) minInactiveDays = Number(daysMatch[1]) || 0;

  return { minVisits, minSpend, minInactiveDays, maxVisits };
}

export default function CampaignStudio({
  cafe,
  customers,
  busy,
  isCafePaused,
  aiBusy,
  onGenerateAi,
  onLaunchCampaign,
  getSegmentKey
}: CampaignStudioProps) {
  const [campaignTitle, setCampaignTitle] = useState('Weekend Comeback Offer');
  const [audienceMode, setAudienceMode] = useState<AudienceMode>('preset');
  const [audience, setAudience] = useState<'all' | 'birthday' | 'inactive' | 'regular'>('inactive');
  const [minVisits, setMinVisits] = useState('2');
  const [minSpendInr, setMinSpendInr] = useState('0');
  const [minInactiveDays, setMinInactiveDays] = useState('0');
  const [aiConditionText, setAiConditionText] = useState('2+ visits & ₹500+ spend');
  const [selectedCustomerIds, setSelectedCustomerIds] = useState<string[]>([]);
  const [customerPickSearch, setCustomerPickSearch] = useState('');
  const [triggerType, setTriggerType] = useState<CampaignMessage['triggerType']>('winback');
  const [headerImage, setHeaderImage] = useState<string>('/campaigns/winback_offer.jpg');
  const [customImageUrl, setCustomImageUrl] = useState('');
  const [messageBody, setMessageBody] = useState(CAMPAIGN_PRESETS[1].body);
  const [aiHint, setAiHint] = useState('');
  const [aiSource, setAiSource] = useState<'gemini' | 'template' | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [discountInr, setDiscountInr] = useState('100');
  const [validityNote, setValidityNote] = useState('Valid until Sunday');
  const [sendTiming, setSendTiming] = useState<'now' | 'peak_ist'>('now');

  const optedInCustomers = useMemo(
    () => customers.filter((c) => c.optedInWhatsApp),
    [customers]
  );

  const matchingGuests = useMemo(() => {
    if (audienceMode === 'pick') {
      const idSet = new Set(selectedCustomerIds);
      return optedInCustomers.filter((c) => idSet.has(c.id));
    }
    if (audienceMode === 'preset') {
      return optedInCustomers.filter((c) => audience === 'all' || getSegmentKey(c) === audience);
    }
    if (audienceMode === 'manual') {
      const reqVisits = Math.max(0, Number(minVisits) || 0);
      const reqSpend = Math.max(0, Number(minSpendInr) || 0);
      const reqDays = Math.max(0, Number(minInactiveDays) || 0);
      return optedInCustomers.filter(
        (c) =>
          c.visits >= reqVisits &&
          c.totalSpentInr >= reqSpend &&
          daysSinceLastVisit(c) >= reqDays
      );
    }
    const parsed = parseAiCondition(aiConditionText);
    return optedInCustomers.filter((c) => {
      const okMinV = c.visits >= parsed.minVisits;
      const okMaxV = parsed.maxVisits === null || c.visits <= parsed.maxVisits;
      const okSpend = c.totalSpentInr >= parsed.minSpend;
      const okDays = daysSinceLastVisit(c) >= parsed.minInactiveDays;
      return okMinV && okMaxV && okSpend && okDays;
    });
  }, [
    optedInCustomers,
    audienceMode,
    selectedCustomerIds,
    audience,
    minVisits,
    minSpendInr,
    minInactiveDays,
    aiConditionText,
    getSegmentKey
  ]);

  const sampleGuest = matchingGuests[0] || customers[0] || {
    id: 'sample',
    name: 'Ananya Sharma',
    loyaltyId: '8989',
    visits: 4
  };

  function personalizeText(raw: string, guest: { name: string; loyaltyId: string; visits: number }): string {
    const first = (guest.name || 'Guest').split(' ')[0];
    return raw
      .replace(/\{FirstName\}/g, first)
      .replace(/\{CafeName\}/g, cafe.name)
      .replace(/\{CardID\}/g, guest.loyaltyId)
      .replace(/\{Visits\}/g, String(guest.visits));
  }

  function applyPreset(preset: CampaignPreset) {
    setCampaignTitle(preset.title);
    setAudience(preset.audience);
    setTriggerType(preset.triggerType);
    setHeaderImage(preset.image);
    setCustomImageUrl('');
    setMessageBody(preset.body);
    setDiscountInr(String(preset.discountInr));
    setValidityNote(preset.validityNote);
    setAiSource(null);
  }

  function insertToken(token: string) {
    setMessageBody((prev) => (prev ? `${prev} ${token}` : token));
  }

  async function handleAiClick() {
    const trig = triggerType === 'verification' ? 'regular' : triggerType;
    const res = await onGenerateAi(trig, aiHint);
    if (res) {
      setMessageBody(res.message);
      setAiSource(res.source);
    }
  }

  const previewText = personalizeText(messageBody, sampleGuest);
  const effectiveImage = customImageUrl.trim() || headerImage;
  const estCost = (matchingGuests.length * 1.02).toFixed(2);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      {/* Visual Preset Strip */}
      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
          <div>
            <h2 style={{ margin: 0, fontSize: '1.05rem' }}>1. Pick a Visual Preset (or Create Custom Below)</h2>
            <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.79rem' }}>
              Click any ready-made café campaign card to load its photo, audience, and message in one click.
            </p>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              setCampaignTitle('');
              setAudienceMode('preset');
              setAudience('all');
              setTriggerType('festival');
              setHeaderImage('');
              setCustomImageUrl('');
              setMessageBody('');
              setDiscountInr('0');
              setValidityNote('');
              setAiSource(null);
              setAiHint('');
              requestAnimationFrame(() => {
                const el = document.getElementById('campTitle');
                el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                el?.focus();
              });
            }}
          >
            + Start Blank Custom
          </button>
        </div>

        <div className="preset-grid">
          {CAMPAIGN_PRESETS.map((p) => {
            const isSelected = campaignTitle === p.title && headerImage === p.image;
            return (
              <button
                key={p.id}
                type="button"
                className={`preset-card ${isSelected ? 'selected' : ''}`}
                onClick={() => applyPreset(p)}
              >
                <div className="preset-img-wrap">
                  <img src={p.image} alt={p.title} loading="lazy" />
                  <span className="preset-badge">{p.badge}</span>
                </div>
                <div className="preset-body">
                  <strong>{p.title}</strong>
                  <span className="muted">{p.validityNote}</span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Personalized Campaign Builder + Live WhatsApp Preview */}
      <div className="grid-2">
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <div>
              <h2 style={{ margin: 0, fontSize: '1.05rem' }}>2. Personalize Campaign</h2>
              <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.79rem' }}>
                Customize audience, image, and personal guest tags.
              </p>
            </div>
            {aiSource && (
              <span className={`badge ${aiSource === 'gemini' ? 'badge-success' : 'badge-neutral'}`}>
                {aiSource === 'gemini' ? 'Gemini AI' : 'Smart Template'}
              </span>
            )}
          </div>

          <div>
            <label className="field-label" htmlFor="campTitle">Campaign name</label>
            <input
              id="campTitle"
              type="text"
              maxLength={80}
              value={campaignTitle}
              onChange={(e) => setCampaignTitle(e.target.value)}
            />
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
              <label className="field-label" style={{ margin: 0 }}>Target audience</label>
              <div className="segmented" role="group" aria-label="Target audience mode">
                <button
                  type="button"
                  className={audienceMode === 'preset' ? 'active' : ''}
                  onClick={() => setAudienceMode('preset')}
                >
                  Quick
                </button>
                <button
                  type="button"
                  className={audienceMode === 'manual' ? 'active' : ''}
                  onClick={() => setAudienceMode('manual')}
                >
                  Manual (2+v)
                </button>
                <button
                  type="button"
                  className={audienceMode === 'ai' ? 'active' : ''}
                  onClick={() => setAudienceMode('ai')}
                >
                  AI Condition
                </button>
                <button
                  type="button"
                  className={audienceMode === 'pick' ? 'active' : ''}
                  onClick={() => setAudienceMode('pick')}
                >
                  Pick Customers
                </button>
              </div>
            </div>

            {audienceMode === 'preset' && (
              <select
                id="campAudience"
                aria-label="Target audience"
                value={audience}
                onChange={(e) => {
                  const val = e.target.value as 'all' | 'birthday' | 'inactive' | 'regular';
                  setAudience(val);
                  if (val === 'birthday') setTriggerType('birthday');
                  else if (val === 'inactive') setTriggerType('winback');
                  else if (val === 'regular') setTriggerType('regular');
                  else setTriggerType('festival');
                }}
              >
                <option value="all">All Opted-In Guests</option>
                <option value="regular">Weekly Regulars (3+ visits)</option>
                <option value="birthday">Birthday Week</option>
                <option value="inactive">At-Risk / Inactive (21d+)</option>
              </select>
            )}

            {audienceMode === 'manual' && (
              <div className="field-group cols-3">
                <div>
                  <label className="field-label" htmlFor="condMinVisits">Min visits (e.g. 2+v)</label>
                  <input
                    id="condMinVisits"
                    type="number"
                    min={0}
                    max={1000}
                    value={minVisits}
                    onChange={(e) => setMinVisits(e.target.value)}
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="condMinSpend">Min spend (&#8377;)</label>
                  <input
                    id="condMinSpend"
                    type="number"
                    min={0}
                    step={50}
                    value={minSpendInr}
                    onChange={(e) => setMinSpendInr(e.target.value)}
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="condInactiveDays">Inactive days+</label>
                  <input
                    id="condInactiveDays"
                    type="number"
                    min={0}
                    max={365}
                    value={minInactiveDays}
                    onChange={(e) => setMinInactiveDays(e.target.value)}
                  />
                </div>
              </div>
            )}

            {audienceMode === 'ai' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <input
                  type="text"
                  aria-label="AI personalized condition"
                  placeholder="e.g. 2+ visits & ₹500+ spend, or 3+v 14+ days inactive"
                  value={aiConditionText}
                  onChange={(e) => setAiConditionText(e.target.value)}
                />
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                  {[
                    '2+ visits & ₹500+ spend',
                    '3+v & 14+ days inactive',
                    'New 1 visit guests',
                    '₹1500+ spend VIPs'
                  ].map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      className="qa-chip"
                      onClick={() => setAiConditionText(chip)}
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {audienceMode === 'pick' && (
              <div className="subcard" style={{ display: 'flex', flexDirection: 'column', gap: '8px', padding: '10px' }}>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                  <input
                    type="text"
                    aria-label="Search opted-in customers"
                    placeholder="Search name, card ID, or phone"
                    value={customerPickSearch}
                    onChange={(e) => setCustomerPickSearch(e.target.value)}
                    style={{ flex: '1 1 160px', padding: '6px 10px', fontSize: '0.78rem' }}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setSelectedCustomerIds(optedInCustomers.map((c) => c.id))}
                  >
                    Select All ({optedInCustomers.length})
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setSelectedCustomerIds([])}
                  >
                    Clear
                  </button>
                </div>

                {optedInCustomers.length === 0 ? (
                  <div className="muted" style={{ fontSize: '0.78rem', padding: '8px 0' }}>
                    No opted-in customers available yet.
                  </div>
                ) : (
                  <div style={{ maxHeight: '170px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    {optedInCustomers
                      .filter((c) => {
                        const q = customerPickSearch.trim().toLowerCase();
                        if (!q) return true;
                        return (
                          c.name.toLowerCase().includes(q) ||
                          c.loyaltyId.toLowerCase().includes(q) ||
                          c.phone.toLowerCase().includes(q)
                        );
                      })
                      .map((c) => {
                        const checked = selectedCustomerIds.includes(c.id);
                        return (
                          <label
                            key={c.id}
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              gap: '8px',
                              padding: '6px 8px',
                              borderRadius: '8px',
                              background: checked ? 'rgba(167, 243, 208, 0.1)' : 'transparent',
                              cursor: 'pointer',
                              fontSize: '0.8rem'
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) => {
                                  setSelectedCustomerIds((prev) =>
                                    e.target.checked
                                      ? [...prev, c.id]
                                      : prev.filter((id) => id !== c.id)
                                  );
                                }}
                                style={{ accentColor: 'var(--accent)', width: '15px', height: '15px' }}
                              />
                              <strong>{c.name}</strong>
                              <span className="muted tabular">#{c.loyaltyId}</span>
                            </span>
                            <span className="muted tabular" style={{ fontSize: '0.74rem' }}>
                              {c.visits}v &bull; &#8377;{c.totalSpentInr.toLocaleString('en-IN')}
                            </span>
                          </label>
                        );
                      })}
                  </div>
                )}
              </div>
            )}
          </div>

          <div>
            <label className="field-label">Header image (for visual WhatsApp card)</label>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
              {CAMPAIGN_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`btn btn-sm ${headerImage === p.image && !customImageUrl ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => {
                    setHeaderImage(p.image);
                    setCustomImageUrl('');
                  }}
                >
                  {p.title.split(' ')[0]} Photo
                </button>
              ))}
              <input
                type="url"
                aria-label="Custom header image URL"
                placeholder="Or paste custom image URL (https://...)"
                value={customImageUrl}
                onChange={(e) => setCustomImageUrl(e.target.value)}
                style={{ flex: '1 1 180px', padding: '6px 10px', fontSize: '0.78rem' }}
              />
            </div>
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px', flexWrap: 'wrap', gap: '6px' }}>
              <label className="field-label" htmlFor="campMessageBody" style={{ margin: 0 }}>
                Personalized message
              </label>
              <div style={{ display: 'flex', gap: '5px', flexWrap: 'wrap' }}>
                <button type="button" className="qa-chip" onClick={() => insertToken('{FirstName}')}>+ First Name</button>
                <button type="button" className="qa-chip" onClick={() => insertToken('{CardID}')}>+ Card ID</button>
                <button type="button" className="qa-chip" onClick={() => insertToken('{CafeName}')}>+ Café Name</button>
              </div>
            </div>
            <textarea
              id="campMessageBody"
              rows={4}
              maxLength={460}
              value={messageBody}
              onChange={(e) => setMessageBody(e.target.value)}
              style={{
                width: '100%',
                padding: '10px 12px',
                borderRadius: '10px',
                border: '1px solid var(--border-strong)',
                background: 'var(--bg)',
                color: 'var(--ink)',
                fontFamily: 'inherit',
                fontSize: '0.85rem'
              }}
            />
          </div>

          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <input
              type="text"
              aria-label="AI offer hint"
              placeholder="AI hint (e.g. 20% off cold brew)"
              value={aiHint}
              onChange={(e) => setAiHint(e.target.value)}
              style={{ flex: '1 1 180px', padding: '7px 10px', fontSize: '0.8rem' }}
            />
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={handleAiClick}
              disabled={aiBusy || isCafePaused}
            >
              {aiBusy ? 'Writing...' : '✨ Write with AI'}
            </button>
          </div>

          {/* Advanced Campaign Options */}
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: '10px' }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setShowAdvanced((v) => !v)}
            >
              {showAdvanced ? 'Hide Advanced Options ▲' : 'Advanced Campaign Options ▼'}
            </button>

            {showAdvanced && (
              <div className="field-group cols-3" style={{ marginTop: '10px' }}>
                <div>
                  <label className="field-label" htmlFor="advDiscount">Flat discount (₹)</label>
                  <input
                    id="advDiscount"
                    type="number"
                    min={0}
                    max={5000}
                    value={discountInr}
                    onChange={(e) => setDiscountInr(e.target.value)}
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="advValidity">Validity note</label>
                  <input
                    id="advValidity"
                    type="text"
                    maxLength={60}
                    value={validityNote}
                    onChange={(e) => setValidityNote(e.target.value)}
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor="advTiming">Send timing</label>
                  <select
                    id="advTiming"
                    value={sendTiming}
                    onChange={(e) => setSendTiming(e.target.value as 'now' | 'peak_ist')}
                  >
                    <option value="now">Send Immediately</option>
                    <option value="peak_ist">Best Peak Hour (IST)</option>
                  </select>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Live WhatsApp Phone Preview + Launch */}
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '14px', justifyContent: 'space-between' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h2 style={{ margin: 0, fontSize: '1.05rem' }}>3. Live WhatsApp Preview</h2>
              <span className="badge badge-success tabular">
                {matchingGuests.length} opted-in guest{matchingGuests.length === 1 ? '' : 's'}
              </span>
            </div>

            <div className="wa-preview-phone">
              <div className="wa-preview-header">
                <span className="lp-logo-badge" style={{ width: '24px', height: '24px', fontSize: '0.72rem' }}>
                  {cafe.name.slice(0, 1).toUpperCase()}
                </span>
                <div>
                  <div style={{ fontWeight: 600, fontSize: '0.82rem' }}>{cafe.name}</div>
                  <div style={{ fontSize: '0.68rem', color: 'var(--ink-muted)' }}>
                    Preview for {sampleGuest.name} (#{sampleGuest.loyaltyId})
                  </div>
                </div>
              </div>

              <div className="wa-preview-bubble">
                {effectiveImage && (
                  <img
                    src={effectiveImage}
                    alt="Campaign header"
                    className="wa-preview-img"
                  />
                )}
                <div style={{ fontSize: '0.84rem', lineHeight: 1.45, whiteSpace: 'pre-wrap' }}>
                  {previewText || 'Your personalized WhatsApp message will appear here...'}
                </div>
                <div className="wa-preview-meta">
                  <span>{validityNote || 'Limited time offer'}</span>
                  <span>{sendTiming === 'peak_ist' ? 'Scheduled IST' : 'Now'}</span>
                </div>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div className="subcard" style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem' }}>
              <span>Estimated Meta WhatsApp cost</span>
              <strong className="tabular">
                &#8377;{estCost} ({matchingGuests.length} &times; &#8377;1.02)
              </strong>
            </div>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || isCafePaused || matchingGuests.length === 0 || !messageBody.trim()}
              onClick={() =>
                onLaunchCampaign(
                  audience,
                  triggerType,
                  campaignTitle || 'Custom Campaign',
                  (c) => personalizeText(messageBody, c),
                  audienceMode === 'preset' ? undefined : matchingGuests
                )
              }
            >
              {busy
                ? 'Launching...'
                : matchingGuests.length === 0
                ? 'No opted-in guests match this audience'
                : `Launch Campaign to ${matchingGuests.length} Guest${matchingGuests.length === 1 ? '' : 's'}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
