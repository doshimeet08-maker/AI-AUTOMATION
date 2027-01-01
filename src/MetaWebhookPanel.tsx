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
  lastVerifiedAt: string | null;
  lastEventAt: string | null;
  lastEventType: string | null;
  lastPhoneNumberId: string | null;
  lastWabaId: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  recentEvents: WebhookEventItem[];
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
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<'url' | 'token' | null>(null);

  const [appId, setAppId] = useState('');
  const [phoneNumberId, setPhoneNumberId] = useState('');
  const [wabaId, setWabaId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [accessToken, setAccessToken] = useState('');

  const applyResponse = useCallback((data: CafeMetaConfigResponse) => {
    setConfig(data);
    setAppId(data.appId || '');
    setPhoneNumberId(data.phoneNumberId || '');
    setWabaId(data.wabaId || '');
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
        wabaId: wabaId.trim()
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
      setNotice('Meta App webhook settings saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save Meta App settings.');
    } finally {
      setSaving(false);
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
          <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Meta App Webhook Setup (Per-Café)</h2>
          <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.82rem' }}>
            Paste the unique Callback URL and Verify Token below into <strong>{cafe.name}&apos;s</strong> Meta App Dashboard under{' '}
            <strong>WhatsApp → Configuration → Webhook</strong>.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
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
                <label className="field-label" htmlFor={`meta-phoneid-${cafe.id}`}>Phone Number ID</label>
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
                  Permanent Access Token {config.hasAccessToken ? '(saved — leave blank to keep)' : '(optional for sending)'}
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

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '12px', gap: '10px', flexWrap: 'wrap' }}>
              <span className="muted" style={{ fontSize: '0.75rem' }}>
                Secrets are stored server-side only (never returned to the browser) and verify <code>X-Hub-Signature-256</code> on every webhook POST.
              </span>
              <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
                {saving ? 'Saving...' : 'Save Meta Settings'}
              </button>
            </div>
          </form>

          <div className="divider" style={{ marginTop: '14px', paddingTop: '12px' }}>
            <div style={{ fontSize: '0.8rem', fontWeight: 600, marginBottom: '6px' }}>
              Steps for {cafe.name}&apos;s Meta App Dashboard
            </div>
            <ol className="muted" style={{ margin: 0, paddingLeft: '18px', fontSize: '0.78rem', lineHeight: 1.55 }}>
              <li>Save the café&apos;s <strong>Meta App Secret</strong> above (from <strong>App Settings → Basic</strong>).</li>
              <li>Open <strong>WhatsApp → Configuration → Webhook → Edit</strong> in Meta.</li>
              <li>Paste the <strong>Callback URL</strong> and <strong>Verify Token</strong> above, then click <strong>Verify and save</strong>.</li>
              <li>Click <strong>Manage</strong> under Webhook fields and subscribe to <strong>messages</strong>.</li>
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
