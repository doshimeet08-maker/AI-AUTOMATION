import React, { useCallback, useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import type { CafeProfile } from './types';

interface WebhookEventItem {
  id: string;
  type: 'message' | 'status';
  waMessageId?: string;
  from?: string;
  profileName?: string;
  messageType?: string;
  textBody?: string;
  recipientId?: string;
  status?: string;
  errorTitle?: string;
  receivedAt?: string;
}

interface CafeMetaConfigResponse {
  cafeId: string;
  callbackUrl: string;
  verifyToken: string;
  appId: string;
  phoneNumberId: string;
  wabaId: string;
  hasAppSecret: boolean;
  hasAccessToken: boolean;
  canSendOutbound: boolean;
  defaultSendMode: 'template' | 'text';
  defaultTemplateName: string;
  defaultTemplateLanguage: string;
  defaultTemplateParamMode: 'single_body' | 'none';
  lastVerifiedAt: string | null;
  lastEventAt: string | null;
  lastEventType: string | null;
  lastPhoneNumberId: string | null;
  lastWabaId: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  recentEvents: WebhookEventItem[];
}

interface PhoneVerifyResult {
  ok: boolean;
  verifiedName?: string;
  displayPhoneNumber?: string;
  qualityRating?: string;
  codeVerificationStatus?: string;
  nameStatus?: string;
  messagingLimitTier?: string;
  error?: string;
  errorCode?: number;
}

interface MetaWebhookPanelProps {
  cafe: CafeProfile;
  user: User;
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return 'Not yet';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Not yet';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export function MetaWebhookPanel({ cafe, user }: MetaWebhookPanelProps) {
  const [config, setConfig] = useState<CafeMetaConfigResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rotating, setRotating] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [testing, setTesting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<'url' | 'token' | null>(null);
  const [verifyResult, setVerifyResult] = useState<PhoneVerifyResult | null>(null);
  const [testNotice, setTestNotice] = useState<string | null>(null);
  const [testError, setTestError] = useState<string | null>(null);

  const [appId, setAppId] = useState('');
  const [phoneNumberId, setPhoneNumberId] = useState('');
  const [wabaId, setWabaId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [defaultSendMode, setDefaultSendMode] = useState<'template' | 'text'>('template');
  const [defaultTemplateName, setDefaultTemplateName] = useState('');
  const [defaultTemplateLanguage, setDefaultTemplateLanguage] = useState('en_US');
  const [defaultTemplateParamMode, setDefaultTemplateParamMode] = useState<'single_body' | 'none'>('single_body');

  const [testTo, setTestTo] = useState('');
  const [testMode, setTestMode] = useState<'template' | 'text'>('template');
  const [testTemplateName, setTestTemplateName] = useState('hello_world');
  const [testMessage, setTestMessage] = useState('');

  const applyResponse = useCallback((data: CafeMetaConfigResponse) => {
    setConfig(data);
    setAppId(data.appId || '');
    setPhoneNumberId(data.phoneNumberId || '');
    setWabaId(data.wabaId || '');
    setDefaultSendMode(data.defaultSendMode === 'text' ? 'text' : 'template');
    setDefaultTemplateName(data.defaultTemplateName || '');
    setDefaultTemplateLanguage(data.defaultTemplateLanguage || 'en_US');
    setDefaultTemplateParamMode(data.defaultTemplateParamMode === 'none' ? 'none' : 'single_body');
    setTestTemplateName(data.defaultTemplateName || 'hello_world');
  }, []);

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/cafes/${encodeURIComponent(cafe.id)}/whatsapp-config`, {
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed to load Meta App webhook settings.');
      }
      applyResponse(data as CafeMetaConfigResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Meta App webhook settings.');
    } finally {
      setLoading(false);
    }
  }, [cafe.id, user, applyResponse]);

  useEffect(() => {
    setAppSecret('');
    setAccessToken('');
    setNotice(null);
    setVerifyResult(null);
    setTestNotice(null);
    setTestError(null);
    loadConfig();
  }, [loadConfig]);

  async function handleCopy(kind: 'url' | 'token', value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(kind);
      window.setTimeout(() => setCopiedField((prev) => (prev === kind ? null : prev)), 2000);
    } catch {
      setError('Could not copy automatically. Select the field and copy it manually.');
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const token = await user.getIdToken();
      const payload: Record<string, string> = {
        appId: appId.trim(),
        phoneNumberId: phoneNumberId.trim(),
        wabaId: wabaId.trim(),
        defaultSendMode,
        defaultTemplateName: defaultTemplateName.trim().toLowerCase(),
        defaultTemplateLanguage: defaultTemplateLanguage.trim() || 'en_US',
        defaultTemplateParamMode
      };
      if (appSecret.trim()) payload.appSecret = appSecret.trim();
      if (accessToken.trim()) payload.accessToken = accessToken.trim();

      const res = await fetch(`/api/cafes/${encodeURIComponent(cafe.id)}/whatsapp-config`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed to save Meta App settings.');
      }
      applyResponse(data as CafeMetaConfigResponse);
      setAppSecret('');
      setAccessToken('');
      setVerifyResult(null);
      setNotice('Meta WhatsApp settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save Meta App settings.');
    } finally {
      setSaving(false);
    }
  }

  async function handleVerifyPhone() {
    setVerifying(true);
    setError(null);
    setVerifyResult(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/cafes/${encodeURIComponent(cafe.id)}/whatsapp/verify-phone`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` }
      });
      const data = (await res.json().catch(() => ({}))) as PhoneVerifyResult;
      if (!res.ok || !data.ok) {
        setVerifyResult({
          ok: false,
          errorCode: data.errorCode,
          error: data.error || 'Could not verify token and Phone Number ID with Meta.'
        });
        return;
      }
      setVerifyResult(data);
    } catch (err) {
      setVerifyResult({
        ok: false,
        error: err instanceof Error ? err.message : 'Network error verifying with Meta.'
      });
    } finally {
      setVerifying(false);
    }
  }

  async function handleSendTest(e: React.FormEvent) {
    e.preventDefault();
    setTesting(true);
    setTestNotice(null);
    setTestError(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch(`/api/cafes/${encodeURIComponent(cafe.id)}/whatsapp/test`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          to: testTo.trim(),
          mode: testMode,
          templateName: testTemplateName.trim().toLowerCase() || 'hello_world',
          templateLanguage: defaultTemplateLanguage.trim() || 'en_US',
          message: testMessage.trim() || undefined
        })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        setTestError(
          `${data.errorCode ? `[Meta #${data.errorCode}] ` : ''}${data.error || 'Failed to send test WhatsApp message.'}`
        );
        return;
      }
      setTestNotice(
        `Sent to +${data.to} via ${data.mode}${data.templateName ? ` (${data.templateName})` : ''}! Message ID: ${data.waMessageId || 'accepted'}`
      );
    } catch (err) {
      setTestError(err instanceof Error ? err.message : 'Network error sending test message.');
    } finally {
      setTesting(false);
    }
  }

  async function handleRotateToken() {
    setRotating(true);
    setError(null);
    setNotice(null);
    try {
      const token = await user.getIdToken();
      const res = await fetch(
        `/api/cafes/${encodeURIComponent(cafe.id)}/whatsapp-config/rotate-verify-token`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` }
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || 'Failed to rotate Verify Token.');
      }
      applyResponse(data as CafeMetaConfigResponse);
      setNotice('Verify Token rotated. Paste the new token in this cafe’s Meta App Dashboard and click Verify and save.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to rotate Verify Token.');
    } finally {
      setRotating(false);
    }
  }

  return (
    <div className="card" style={{ marginTop: '16px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Meta WhatsApp Setup (Per-Café — Send &amp; Receive)</h2>
          <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.82rem' }}>
            Configure <strong>{cafe.name}&apos;s</strong> Meta Cloud API credentials to send real WhatsApp campaigns and receive delivery receipts &amp; replies.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <span className={config?.canSendOutbound ? 'badge badge-success' : 'badge badge-neutral'}>
            {config?.canSendOutbound ? 'Ready to send' : 'Sending not set up'}
          </span>
          <span className={config?.lastVerifiedAt ? 'badge badge-success' : 'badge badge-neutral'}>
            {config?.lastVerifiedAt ? 'Webhook verified' : 'Awaiting verification'}
          </span>
          <span className={config?.hasAppSecret ? 'badge badge-success' : 'badge badge-neutral'}>
            {config?.hasAppSecret ? 'App Secret saved' : 'App Secret missing'}
          </span>
          <button type="button" className="btn btn-sm" onClick={loadConfig} disabled={loading}>
            {loading ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {error && (
        <div className="subcard" role="alert" style={{ marginTop: '12px', borderColor: '#ef4444', color: '#b91c1c', fontSize: '0.82rem' }}>
          {error}
        </div>
      )}
      {notice && (
        <div className="subcard" style={{ marginTop: '12px', borderColor: '#10b981', color: '#047857', fontSize: '0.82rem' }}>
          {notice}
        </div>
      )}

      {config && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '12px', marginTop: '14px' }}>
            <div className="subcard" style={{ padding: '12px' }}>
              <label className="field-label" htmlFor={`meta-callback-${cafe.id}`}>
                Callback URL (unique for {cafe.name})
              </label>
              <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
                <input
                  id={`meta-callback-${cafe.id}`}
                  type="text"
                  readOnly
                  value={config.callbackUrl}
                  style={{ flex: 1, fontSize: '0.78rem', fontFamily: 'monospace' }}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => handleCopy('url', config.callbackUrl)}
                >
                  {copiedField === 'url' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div className="muted" style={{ fontSize: '0.72rem', marginTop: '6px' }}>
                Last verified: {formatDateTime(config.lastVerifiedAt)}
              </div>
            </div>

            <div className="subcard" style={{ padding: '12px' }}>
              <label className="field-label" htmlFor={`meta-verify-${cafe.id}`}>
                Verify Token
              </label>
              <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
                <input
                  id={`meta-verify-${cafe.id}`}
                  type="text"
                  readOnly
                  value={config.verifyToken}
                  style={{ flex: 1, fontSize: '0.78rem', fontFamily: 'monospace' }}
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => handleCopy('token', config.verifyToken)}
                >
                  {copiedField === 'token' ? 'Copied' : 'Copy'}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={handleRotateToken}
                  disabled={rotating}
                >
                  {rotating ? 'Rotating...' : 'Rotate'}
                </button>
              </div>
              <div className="muted" style={{ fontSize: '0.72rem', marginTop: '6px' }}>
                Last webhook event: {formatDateTime(config.lastEventAt)}
                {config.lastEventType ? ` (${config.lastEventType})` : ''}
              </div>
            </div>
          </div>

          <form onSubmit={handleSave} className="divider" style={{ marginTop: '14px', paddingTop: '14px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '12px' }}>
              <div>
                <label className="field-label" htmlFor={`meta-appid-${cafe.id}`}>Meta App ID</label>
                <input
                  id={`meta-appid-${cafe.id}`}
                  type="text"
                  placeholder="e.g. 123456789012345"
                  value={appId}
                  onChange={(e) => setAppId(e.target.value)}
                  style={{ width: '100%' }}
                />
              </div>
              <div>
                <label className="field-label" htmlFor={`meta-phoneid-${cafe.id}`}>Phone Number ID (for sending)</label>
                <input
                  id={`meta-phoneid-${cafe.id}`}
                  type="text"
                  placeholder="e.g. 987654321098765"
                  value={phoneNumberId}
                  onChange={(e) => setPhoneNumberId(e.target.value)}
                  style={{ width: '100%' }}
                />
              </div>
              <div>
                <label className="field-label" htmlFor={`meta-wabaid-${cafe.id}`}>WhatsApp Business Account ID</label>
                <input
                  id={`meta-wabaid-${cafe.id}`}
                  type="text"
                  placeholder="e.g. 112233445566778"
                  value={wabaId}
                  onChange={(e) => setWabaId(e.target.value)}
                  style={{ width: '100%' }}
                />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '12px', marginTop: '12px' }}>
              <div>
                <label className="field-label" htmlFor={`meta-secret-${cafe.id}`}>
                  Meta App Secret {config.hasAppSecret ? '(saved — leave blank to keep)' : '(required to accept webhooks)'}
                </label>
                <input
                  id={`meta-secret-${cafe.id}`}
                  type="password"
                  autoComplete="new-password"
                  placeholder={config.hasAppSecret ? '••••••••••••••••' : 'Paste App Secret from App Settings → Basic'}
                  value={appSecret}
                  onChange={(e) => setAppSecret(e.target.value)}
                  style={{ width: '100%' }}
                />
              </div>
              <div>
                <label className="field-label" htmlFor={`meta-token-${cafe.id}`}>
                  Permanent Access Token {config.hasAccessToken ? '(saved — leave blank to keep)' : '(required to send messages)'}
                </label>
                <input
                  id={`meta-token-${cafe.id}`}
                  type="password"
                  autoComplete="new-password"
                  placeholder={config.hasAccessToken ? '••••••••••••••••' : 'Paste System User token'}
                  value={accessToken}
                  onChange={(e) => setAccessToken(e.target.value)}
                  style={{ width: '100%' }}
                />
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '12px', marginTop: '12px' }}>
              <div>
                <label className="field-label" htmlFor={`meta-sendmode-${cafe.id}`}>Default Campaign Mode</label>
                <select
                  id={`meta-sendmode-${cafe.id}`}
                  value={defaultSendMode}
                  onChange={(e) => setDefaultSendMode(e.target.value === 'text' ? 'text' : 'template')}
                  style={{ width: '100%' }}
                >
                  <option value="template">Approved Template (recommended)</option>
                  <option value="text">Free-form Text (24h window only)</option>
                </select>
              </div>
              <div>
                <label className="field-label" htmlFor={`meta-tplname-${cafe.id}`}>Default Approved Template Name</label>
                <input
                  id={`meta-tplname-${cafe.id}`}
                  type="text"
                  placeholder="e.g. cafe_offer or hello_world"
                  value={defaultTemplateName}
                  onChange={(e) => setDefaultTemplateName(e.target.value)}
                  style={{ width: '100%', fontFamily: 'monospace', fontSize: '0.82rem' }}
                />
              </div>
              <div>
                <label className="field-label" htmlFor={`meta-tpllang-${cafe.id}`}>Template Language</label>
                <input
                  id={`meta-tpllang-${cafe.id}`}
                  type="text"
                  placeholder="en_US"
                  value={defaultTemplateLanguage}
                  onChange={(e) => setDefaultTemplateLanguage(e.target.value)}
                  style={{ width: '100%', fontFamily: 'monospace', fontSize: '0.82rem' }}
                />
              </div>
              <div>
                <label className="field-label" htmlFor={`meta-tplparam-${cafe.id}`}>Template Body Variables</label>
                <select
                  id={`meta-tplparam-${cafe.id}`}
                  value={defaultTemplateParamMode}
                  onChange={(e) => setDefaultTemplateParamMode(e.target.value === 'none' ? 'none' : 'single_body')}
                  style={{ width: '100%' }}
                >
                  <option value="single_body">Pass offer text as {'{{1}}'}</option>
                  <option value="none">No variables (static template)</option>
                </select>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '12px', gap: '10px', flexWrap: 'wrap' }}>
              <span className="muted" style={{ fontSize: '0.75rem' }}>
                Secrets are stored server-side only (never returned to the browser) and verify <code>X-Hub-Signature-256</code> on every webhook POST.
              </span>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={handleVerifyPhone}
                  disabled={verifying || !config.canSendOutbound}
                >
                  {verifying ? 'Checking...' : 'Verify Phone & Token'}
                </button>
                <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
                  {saving ? 'Saving...' : 'Save Meta Settings'}
                </button>
              </div>
            </div>
          </form>

          {verifyResult && (
            <div
              className="subcard"
              role={verifyResult.ok ? 'status' : 'alert'}
              style={{
                marginTop: '12px',
                fontSize: '0.8rem',
                borderColor: verifyResult.ok ? '#10b981' : '#ef4444',
                color: verifyResult.ok ? '#047857' : '#b91c1c'
              }}
            >
              {verifyResult.ok ? (
                <div>
                  <strong>Connected to Meta:</strong> {verifyResult.verifiedName || 'Unnamed'} ({verifyResult.displayPhoneNumber || 'No number'}) &bull; Quality: {verifyResult.qualityRating || 'UNKNOWN'} &bull; Verification: {verifyResult.codeVerificationStatus || 'UNKNOWN'}
                  {verifyResult.messagingLimitTier ? ` • Tier: ${verifyResult.messagingLimitTier}` : ''}
                </div>
              ) : (
                <div>
                  <strong>Meta check failed{verifyResult.errorCode ? ` (#${verifyResult.errorCode})` : ''}:</strong> {verifyResult.error}
                </div>
              )}
            </div>
          )}

          {config.canSendOutbound && (
            <form onSubmit={handleSendTest} className="divider" style={{ marginTop: '14px', paddingTop: '14px' }}>
              <div style={{ fontSize: '0.88rem', fontWeight: 600, marginBottom: '8px' }}>
                Send Test WhatsApp Message from {cafe.name}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '10px', alignItems: 'end' }}>
                <div>
                  <label className="field-label" htmlFor={`meta-test-to-${cafe.id}`}>Your WhatsApp Number</label>
                  <input
                    id={`meta-test-to-${cafe.id}`}
                    type="tel"
                    placeholder="10-digit mobile (e.g. 9876543210)"
                    value={testTo}
                    onChange={(e) => setTestTo(e.target.value)}
                    required
                    style={{ width: '100%' }}
                  />
                </div>
                <div>
                  <label className="field-label" htmlFor={`meta-test-mode-${cafe.id}`}>Test Mode</label>
                  <select
                    id={`meta-test-mode-${cafe.id}`}
                    value={testMode}
                    onChange={(e) => setTestMode(e.target.value === 'text' ? 'text' : 'template')}
                    style={{ width: '100%' }}
                  >
                    <option value="template">Template (recommended first test)</option>
                    <option value="text">Free-form Text (24h reply window)</option>
                  </select>
                </div>
                {testMode === 'template' ? (
                  <div>
                    <label className="field-label" htmlFor={`meta-test-tpl-${cafe.id}`}>Template Name</label>
                    <input
                      id={`meta-test-tpl-${cafe.id}`}
                      type="text"
                      placeholder="hello_world"
                      value={testTemplateName}
                      onChange={(e) => setTestTemplateName(e.target.value)}
                      style={{ width: '100%', fontFamily: 'monospace', fontSize: '0.82rem' }}
                    />
                  </div>
                ) : (
                  <div>
                    <label className="field-label" htmlFor={`meta-test-msg-${cafe.id}`}>Test Text</label>
                    <input
                      id={`meta-test-msg-${cafe.id}`}
                      type="text"
                      placeholder={`Hello from ${cafe.name}!`}
                      value={testMessage}
                      onChange={(e) => setTestMessage(e.target.value)}
                      style={{ width: '100%' }}
                    />
                  </div>
                )}
                <div>
                  <button type="submit" className="btn btn-primary btn-sm" disabled={testing || !testTo.trim()} style={{ width: '100%' }}>
                    {testing ? 'Sending test...' : 'Send Test Message'}
                  </button>
                </div>
              </div>
              {testNotice && (
                <div className="subcard" style={{ marginTop: '10px', borderColor: '#10b981', color: '#047857', fontSize: '0.78rem' }}>
                  {testNotice}
                </div>
              )}
              {testError && (
                <div className="subcard" role="alert" style={{ marginTop: '10px', borderColor: '#ef4444', color: '#b91c1c', fontSize: '0.78rem' }}>
                  {testError}
                </div>
              )}
            </form>
          )}

          <div className="divider" style={{ marginTop: '14px', paddingTop: '12px' }}>
            <div style={{ fontSize: '0.8rem', fontWeight: 600, marginBottom: '6px' }}>
              Steps for {cafe.name}&apos;s Meta App Dashboard
            </div>
            <ol className="muted" style={{ margin: 0, paddingLeft: '18px', fontSize: '0.78rem', lineHeight: 1.55 }}>
              <li>Save the café&apos;s <strong>Phone Number ID</strong>, <strong>Meta App Secret</strong>, and a <strong>Permanent System User Access Token</strong> (with <code>whatsapp_business_messaging</code> permission) above.</li>
              <li>Click <strong>Verify Phone &amp; Token</strong> to confirm the token is active and not expired.</li>
              <li>Open <strong>WhatsApp → Configuration → Webhook → Edit</strong> in Meta, paste the <strong>Callback URL</strong> &amp; <strong>Verify Token</strong>, click <strong>Verify and save</strong>, and subscribe to <strong>messages</strong>.</li>
              <li>For campaigns to customers who haven&apos;t messaged you in the last 24 hours, approve a Meta Message Template (e.g. Marketing template with <code>{'{{1}}'}</code> body variable), enter its name above, and send a test message first.</li>
            </ol>
          </div>

          {config.recentEvents.length > 0 && (
            <div className="divider" style={{ marginTop: '14px', paddingTop: '12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', marginBottom: '8px' }}>
                <strong>Recent Webhook Events</strong>
                <span className="muted">Latest {config.recentEvents.length}</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {config.recentEvents.map((ev) => (
                  <div key={ev.id} className="subcard" style={{ padding: '8px 10px', fontSize: '0.76rem' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                      <strong>
                        {ev.type === 'message'
                          ? `Incoming message from ${ev.profileName || ev.from || 'Customer'}`
                          : `Status: ${ev.status || 'update'} (${ev.recipientId || ''})`}
                      </strong>
                      <span className="muted">{formatDateTime(ev.receivedAt)}</span>
                    </div>
                    {ev.type === 'message' && ev.textBody && (
                      <div className="muted" style={{ marginTop: '2px' }}>{ev.textBody}</div>
                    )}
                    {ev.type === 'status' && ev.errorTitle && (
                      <div style={{ marginTop: '2px', color: '#b91c1c' }}>{ev.errorTitle}</div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
