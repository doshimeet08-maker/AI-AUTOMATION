import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { readFileSync } from 'fs';
import { initializeApp, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const firebaseConfig = JSON.parse(
  readFileSync(path.join(__dirname, 'firebase-applet-config.json'), 'utf-8')
);

if (getApps().length === 0) {
  initializeApp({ projectId: firebaseConfig.projectId });
}

const adminAuth = getAuth();
const PYTHON_ANALYTICS_URL =
  process.env.PYTHON_ANALYTICS_URL ||
  'https://brewloop-python-analytics-968490601437.asia-southeast1.run.app';

const app = express();
const PORT = Number(process.env.PORT) || 8080;
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'brewloop-cafe-loyalty' });
});

app.post('/api/analytics', async (req, res) => {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    res.status(401).json({ error: 'Missing Authorization Bearer token' });
    return;
  }

  try {
    await adminAuth.verifyIdToken(token);
  } catch (err) {
    res.status(401).json({ error: 'Invalid or expired Firebase ID token' });
    return;
  }

  try {
    const response = await fetch(`${PYTHON_ANALYTICS_URL}/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body || {})
    });
    const data = await response.json();
    res.status(response.status).json(data);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Python analytics service unreachable'
    });
  }
});

const distDir = path.join(__dirname, 'dist');
app.use(express.static(distDir));

app.get('*', (_req, res) => {
  res.sendFile(path.join(distDir, 'index.html'));
});

app.listen(PORT, host, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});
