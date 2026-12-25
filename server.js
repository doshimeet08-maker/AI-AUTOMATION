import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { readFileSync } from 'fs';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const firebaseConfig = JSON.parse(
  readFileSync(path.join(__dirname, 'firebase-applet-config.json'), 'utf-8')
);

if (getApps().length === 0) {
  initializeApp({ projectId: firebaseConfig.projectId });
}

const adminAuth = getAuth();
const adminDb = getFirestore(getApps()[0], firebaseConfig.firestoreDatabaseId);
const AGENCY_ADMIN_EMAIL = 'doshimeet08@gmail.com';
const ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const PYTHON_ANALYTICS_URL = (
  process.env.PYTHON_ANALYTICS_URL ||
  'https://brewloop-python-analytics-wzjvb5ej3a-as.a.run.app'
).replace(/\/+$/, '');

const app = express();
const PORT = Number(process.env.PORT) || 8080;
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

async function verifyCaller(req) {
  const authHeader = req.headers.authorization || '';
  const token =
    typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim()
      : '';
  if (!token) {
    return { error: 'Missing Authorization Bearer token' };
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    const email = String(decoded.email || '').trim().toLowerCase();
    const emailVerified = decoded.email_verified === true;
    return {
      caller: {
        token,
        uid: decoded.uid,
        email,
        emailVerified,
        isAdmin: emailVerified && email === AGENCY_ADMIN_EMAIL
      }
    };
  } catch {
    return { error: 'Invalid or expired Firebase ID token' };
  }
}

function canAccessCafeData(caller, cafeData) {
  if (!cafeData || typeof cafeData !== 'object') return false;
  if (caller.isAdmin) return true;
  if (!caller.emailVerified) return false;
  const ownerId = String(cafeData.ownerId || '').trim();
  const ownerEmail = String(cafeData.ownerEmail || '').trim().toLowerCase();
  const matchesUid = Boolean(ownerId && ownerId === caller.uid);
  const matchesEmail = Boolean(ownerEmail && ownerEmail === caller.email);
  return matchesUid || matchesEmail;
}

async function readScopedCollection(colName, cafeId, expectedOwnerId, expectedOwnerEmail) {
  if (!expectedOwnerId || !expectedOwnerEmail) return [];
  const snap = await adminDb.collection(colName).where('cafeId', '==', cafeId).get();
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter(
      (rec) =>
        String(rec.ownerEmail || '').trim().toLowerCase() === expectedOwnerEmail &&
        String(rec.ownerId || '').trim() === expectedOwnerId
    );
}

async function readAllCollection(colName) {
  const snap = await adminDb.collection(colName).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

async function loadAuthorizedCafeBundle(cafeId, caller, res) {
  const cafeSnap = await adminDb.collection('cafes').doc(cafeId).get();
  if (!cafeSnap.exists) {
    res.status(404).json({ error: 'Cafe not found' });
    return null;
  }

  const cafeData = cafeSnap.data();
  if (!canAccessCafeData(caller, cafeData)) {
    res.status(403).json({ error: 'Forbidden: you do not have access to this cafe' });
    return null;
  }

  const cafeOwnerId = String(cafeData.ownerId || '').trim();
  const cafeOwnerEmail = String(cafeData.ownerEmail || '').trim().toLowerCase();

  const [customers, messages, visits, coupons] = await Promise.all([
    readScopedCollection('customers', cafeId, cafeOwnerId, cafeOwnerEmail),
    readScopedCollection('messages', cafeId, cafeOwnerId, cafeOwnerEmail),
    readScopedCollection('visits', cafeId, cafeOwnerId, cafeOwnerEmail),
    readScopedCollection('coupons', cafeId, cafeOwnerId, cafeOwnerEmail)
  ]);

  return {
    cafe: { id: cafeSnap.id, ...cafeData },
    customers,
    messages,
    visits,
    coupons
  };
}

async function proxyToPython(endpointPath, payload, callerToken, res) {
  try {
    const response = await fetch(`${PYTHON_ANALYTICS_URL}${endpointPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${callerToken}`
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(30000)
    });
    const text = await response.text();
    let data;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      res.status(502).json({ error: 'Invalid JSON response from analytics service' });
      return;
    }
    res.status(response.status).json(data);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Python analytics service unreachable'
    });
  }
}

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'brewloop-cafe-loyalty' });
});

app.post('/api/analytics/cafe', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }

  const cafeId = req.body?.cafeId;
  if (typeof cafeId !== 'string' || !ID_PATTERN.test(cafeId)) {
    res.status(400).json({ error: 'Valid cafeId is required' });
    return;
  }

  let bundle;
  try {
    bundle = await loadAuthorizedCafeBundle(cafeId, caller, res);
  } catch (err) {
    console.error('Failed to read cafe analytics data:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'Failed to load cafe analytics data' });
    return;
  }
  if (!bundle) return;

  await proxyToPython('/v1/analytics/cafe', bundle, caller.token, res);
});

app.post('/api/analytics/agency', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }
  if (!caller.isAdmin) {
    res.status(403).json({ error: 'Forbidden: agency admin access required' });
    return;
  }

  let payload;
  try {
    const [cafes, customers, messages, visits, coupons] = await Promise.all([
      readAllCollection('cafes'),
      readAllCollection('customers'),
      readAllCollection('messages'),
      readAllCollection('visits'),
      readAllCollection('coupons')
    ]);
    payload = { cafes, customers, messages, visits, coupons };
  } catch (err) {
    console.error('Failed to read agency analytics data:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'Failed to load agency analytics data' });
    return;
  }

  await proxyToPython('/v1/analytics/agency', payload, caller.token, res);
});

app.post('/api/analytics', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }

  const cafeId = req.body?.cafeId;
  if (!cafeId) {
    res.status(400).json({ error: 'cafeId is required' });
    return;
  }
  if (typeof cafeId !== 'string' || !ID_PATTERN.test(cafeId)) {
    res.status(400).json({ error: 'Valid cafeId is required' });
    return;
  }

  let bundle;
  try {
    bundle = await loadAuthorizedCafeBundle(cafeId, caller, res);
  } catch (err) {
    console.error('Failed to read legacy analytics data:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'Failed to load cafe analytics data' });
    return;
  }
  if (!bundle) return;

  await proxyToPython(
    '/analyze',
    {
      cafeId: bundle.cafe.id,
      ownerId: bundle.cafe.ownerId,
      ownerEmail: bundle.cafe.ownerEmail,
      cafeName: bundle.cafe.name,
      avgOrderInr: bundle.cafe.avgOrderInr,
      customers: bundle.customers,
      messages: bundle.messages,
      visits: bundle.visits,
      coupons: bundle.coupons
    },
    caller.token,
    res
  );
});

const distDir = path.join(__dirname, 'dist');
app.use(express.static(distDir));

app.get('*', (_req, res) => {
  res.sendFile(path.join(distDir, 'index.html'));
});

app.listen(PORT, host, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});
