import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { readFileSync } from 'fs';
import crypto from 'crypto';
import nodemailer from 'nodemailer';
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
app.use(
  express.json({
    limit: '1mb',
    verify: (req, _res, buf) => {
      if (req.originalUrl && req.originalUrl.startsWith('/api/webhooks/whatsapp/')) {
        req.rawBody = Buffer.from(buf);
      }
    }
  })
);

const EMAIL_PATTERN = /^[a-z0-9_%+-]+(\.[a-z0-9_%+-]+)*@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/;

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
    let role = 'cafe_owner';
    let memberCanApproveDelete = false;
    if (emailVerified && email === AGENCY_ADMIN_EMAIL) {
      role = 'admin';
    } else if (emailVerified && email && EMAIL_PATTERN.test(email)) {
      const memberSnap = await adminDb.collection('agency_members').doc(email).get();
      if (memberSnap.exists) {
        const mData = memberSnap.data() || {};
        const memberRole = String(mData.role || '').trim().toLowerCase();
        if (memberRole === 'manager' || memberRole === 'employee') {
          role = memberRole;
          memberCanApproveDelete = mData.canApproveDelete === true;
        }
      }
    }
    const isAdmin = role === 'admin';
    const isManager = role === 'manager';
    const isEmployee = role === 'employee';
    const isAgencyStaff = isAdmin || isManager || isEmployee;
    const canManageCafes = isAdmin || isManager;
    const canApproveDelete = isAdmin || isManager || (isEmployee && memberCanApproveDelete);
    return {
      caller: {
        token,
        uid: decoded.uid,
        email,
        emailVerified,
        role,
        isAdmin,
        isManager,
        isEmployee,
        isAgencyStaff,
        canManageCafes,
        canApproveDelete
      }
    };
  } catch {
    return { error: 'Invalid or expired Firebase ID token' };
  }
}

function canAccessCafeData(caller, cafeData) {
  if (!cafeData || typeof cafeData !== 'object') return false;
  if (caller.isAgencyStaff) return true;
  if (!caller.emailVerified) return false;
  const ownerEmail = String(cafeData.ownerEmail || '').trim().toLowerCase();
  return Boolean(ownerEmail && ownerEmail === caller.email);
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
  if (!caller.isAgencyStaff) {
    res.status(403).json({ error: 'Forbidden: agency staff access required' });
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

function buildTemplateMessage(cafeName, triggerType, customerName, loyaltyId, festival) {
  const first = (customerName || 'Guest').split(' ')[0];
  const card = loyaltyId ? `Card #${loyaltyId}` : 'your Card ID';
  switch (triggerType) {
    case 'birthday':
      return `Happy Birthday Week from ${cafeName}, ${first}! Bring 2 friends for a FREE signature coffee. Show ${card} at reception.`;
    case 'winback':
      return `We miss you at ${cafeName}, ${first}! Drop in this weekend for flat ₹100 OFF on orders above ₹299. Show ${card}.`;
    case 'regular':
      return `VIP Regular Perk at ${cafeName}, ${first}! Enjoy a FREE drink size upgrade today. Show ${card} at the counter.`;
    case 'referral':
      return `Invite from ${cafeName}! Bring a friend for their first coffee and enjoy 15% OFF both bills. Share ${card} at the counter.`;
    case 'festival': {
      const map = {
        diwali: `Happy Diwali from ${cafeName}, ${first}! Buy 1 Latte & get a Brownie 50% off. Show ${card}.`,
        ipl: `Match Night at ${cafeName}! Cold Coffee + Fries ₹249 from 7:30 PM. Show ${card}.`,
        rainy: `Rainy craving? Hot Masala Chai + Bun Maska ₹149 till 8 PM at ${cafeName}! Show ${card}.`,
        newyear: `20% OFF your New Year group bill this week at ${cafeName}! Show ${card}.`
      };
      return map[festival] || map.diwali;
    }
    default:
      return `Hello ${first} from ${cafeName}! Visit us today for a special loyalty perk with ${card}.`;
  }
}

app.post('/api/generate-message', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }

  const cafeId = req.body?.cafeId;
  const triggerType = String(req.body?.triggerType || 'regular').slice(0, 32);
  const festival = String(req.body?.festival || 'diwali').slice(0, 32);
  const customHint = String(req.body?.customHint || '').slice(0, 200);

  if (!cafeId || typeof cafeId !== 'string' || !ID_PATTERN.test(cafeId)) {
    res.status(400).json({ error: 'Valid cafeId is required' });
    return;
  }

  let cafeName = 'our cafe';
  try {
    const cafeSnap = await adminDb.collection('cafes').doc(cafeId).get();
    if (!cafeSnap.exists) {
      res.status(404).json({ error: 'Cafe not found' });
      return;
    }
    const cafeData = cafeSnap.data() || {};
    if (!canAccessCafeData(caller, cafeData)) {
      res.status(403).json({ error: 'Forbidden: you do not own this cafe' });
      return;
    }
    cafeName = String(cafeData.name || 'our cafe');
  } catch (err) {
    res.status(500).json({ error: 'Failed to verify cafe access' });
    return;
  }

  const fallback = buildTemplateMessage(
    cafeName,
    triggerType,
    '{FirstName}',
    '{CardID}',
    festival
  );

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    res.json({
      source: 'template',
      message: fallback,
      note: 'GEMINI_API_KEY is not configured yet; using smart template.'
    });
    return;
  }

  try {
    const prompt = [
      `Write ONE short, warm WhatsApp loyalty message (max 280 characters) for "${cafeName}".`,
      `Campaign type: ${triggerType}${triggerType === 'festival' ? ` (${festival})` : ''}.`,
      customHint ? `Extra instruction: ${customHint}` : '',
      'Include placeholders {FirstName} and {CardID} where appropriate. Output ONLY the message text, no quotes or markdown.'
    ]
      .filter(Boolean)
      .join(' ');

    const geminiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens: 140, temperature: 0.7 }
        })
      }
    );
    const geminiJson = await geminiRes.json();
    const text = geminiJson?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!geminiRes.ok || !text) {
      res.json({
        source: 'template',
        message: fallback,
        note: 'Gemini API unavailable; using smart template fallback.'
      });
      return;
    }
    res.json({ source: 'gemini', message: text.slice(0, 480) });
  } catch {
    res.json({
      source: 'template',
      message: fallback,
      note: 'Gemini request failed; using smart template fallback.'
    });
  }
});

app.post('/api/campaigns/recommend-schedule', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }

  const cafeId = req.body?.cafeId;
  if (!cafeId || typeof cafeId !== 'string' || !ID_PATTERN.test(cafeId)) {
    res.status(400).json({ error: 'Valid cafeId is required' });
    return;
  }

  let bundle;
  try {
    bundle = await loadAuthorizedCafeBundle(cafeId, caller, res);
  } catch (err) {
    res.status(500).json({ error: 'Failed to load cafe data for scheduling' });
    return;
  }
  if (!bundle) return;

  const hourCounts = new Array(24).fill(0);
  const dayCounts = new Array(7).fill(0);
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  for (const v of bundle.visits) {
    const dt = new Date(v.visitedAt || v.createdAt);
    if (Number.isNaN(dt.getTime())) continue;
    const ist = new Date(dt.getTime() + 330 * 60 * 1000);
    hourCounts[ist.getUTCHours()] += 1;
    dayCounts[ist.getUTCDay()] += 1;
  }

  let peakHour = 17; // 5 PM IST default
  if (bundle.visits.length > 0) {
    let bestH = 17;
    let bestC = -1;
    for (let h = 7; h <= 22; h++) {
      if (hourCounts[h] > bestC) {
        bestC = hourCounts[h];
        bestH = h;
      }
    }
    peakHour = bestH;
  }

  let bestDay = 'Friday';
  if (bundle.visits.length > 0) {
    let bestD = 5;
    let bestC = -1;
    for (let d = 0; d < 7; d++) {
      if (dayCounts[d] > bestC) {
        bestC = dayCounts[d];
        bestD = d;
      }
    }
    bestDay = dayNames[bestD];
  }

  const sendHour = Math.max(9, peakHour - 2);
  const formatHour = (h) => `${h > 12 ? h - 12 : h}:00 ${h >= 12 ? 'PM' : 'AM'} IST`;

  res.json({
    cafeId,
    basedOnVisits: bundle.visits.length,
    peakVisitHourIst: formatHour(peakHour),
    bestDay,
    recommendations: [
      {
        triggerType: 'birthday',
        recommendedTimeIst: '10:00 AM IST',
        cadence: 'Daily check (3 days before birthday)',
        reason: 'Morning wishes get opened before lunch plans are made.'
      },
      {
        triggerType: 'winback',
        recommendedTimeIst: formatHour(sendHour),
        cadence: `Weekly on ${bestDay}`,
        reason: `2 hours before your busiest hour (${formatHour(peakHour)}) on ${bestDay}.`
      },
      {
        triggerType: 'regular',
        recommendedTimeIst: formatHour(sendHour),
        cadence: 'Every Wednesday & Friday',
        reason: 'Mid-week & pre-weekend boost for 3+ visit regulars.'
      }
    ]
  });
});

const CAFE_AI_CREDITS_LIMIT = 50;

app.post('/api/ai-chat', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }

  const message = String(req.body?.message || '').trim().slice(0, 1500);
  const cafeId = typeof req.body?.cafeId === 'string' ? req.body.cafeId : '';
  const contextSummary = String(req.body?.contextSummary || '').slice(0, 2500);

  if (!message) {
    res.status(400).json({ error: 'Message is required' });
    return;
  }

  const isAgency = Boolean(caller.isAgencyStaff);
  let cafeName = 'your café';
  let creditsUsed = 0;

  if (!isAgency) {
    if (!cafeId || !ID_PATTERN.test(cafeId)) {
      res.status(400).json({ error: 'Valid cafeId is required' });
      return;
    }
    try {
      const cafeRef = adminDb.collection('cafes').doc(cafeId);
      const cafeSnap = await cafeRef.get();
      if (!cafeSnap.exists) {
        res.status(404).json({ error: 'Cafe not found' });
        return;
      }
      const cafeData = cafeSnap.data() || {};
      if (!canAccessCafeData(caller, cafeData)) {
        res.status(403).json({ error: 'Forbidden: you do not own this cafe' });
        return;
      }
      cafeName = String(cafeData.name || 'your café');
      creditsUsed = Number(cafeData.aiCreditsUsed || 0);
      if (creditsUsed >= CAFE_AI_CREDITS_LIMIT) {
        res.status(429).json({
          error: `You have used all ${CAFE_AI_CREDITS_LIMIT} AI message credits for ${cafeName}.`,
          creditsUsed,
          creditsLimit: CAFE_AI_CREDITS_LIMIT
        });
        return;
      }
    } catch (err) {
      res.status(500).json({ error: 'Failed to verify cafe credits' });
      return;
    }
  }

  // Block image generation requests for cafe owners
  if (!isAgency && /\b(generate|create|make|draw)\s+(an?\s+)?(image|photo|picture|logo|poster|banner)\b/i.test(message)) {
    res.json({
      source: 'policy',
      reply: 'I cannot generate images. For campaign visuals, please pick one of the built-in presets in Campaigns or paste your own image URL.',
      creditsUsed,
      creditsLimit: CAFE_AI_CREDITS_LIMIT
    });
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    const fallbackReply = isAgency
      ? 'GEMINI_API_KEY is not configured yet on the server. Once set, I can help you format Excel/CSV data, guide you through Sugar RockTech, and draft campaigns.'
      : `GEMINI_API_KEY is not configured yet on the server. Meanwhile, for ${cafeName}, you can use the smart templates in Campaigns or ask your Admin to enable the Gemini API key.`;
    res.json({
      source: 'fallback',
      reply: fallbackReply,
      creditsUsed,
      creditsLimit: isAgency ? null : CAFE_AI_CREDITS_LIMIT
    });
    return;
  }

  const systemInstruction = isAgency
    ? [
        'You are the Sugar RockTech All-Rounder Agency AI Assistant.',
        'You help the Admin, Manager, and agency team with:',
        '1. Excel / CSV Data Maker: When asked to format or export data into Excel/CSV, output a clean, valid CSV inside a ```csv ... ``` code block so the user can download it with one click.',
        '2. Website & Dashboard Direction: Explain how to use Home, Cafés, Customers, Reception Register, Campaigns, and Advanced Analysis.',
        '3. Campaign Strategy & Copywriting: Write WhatsApp loyalty messages and suggest segments.',
        'Keep answers concise, practical, and easy for non-technical users.'
      ].join('\n')
    : [
        `You are the Sugar RockTech Café Assistant for "${cafeName}".`,
        'STRICT RULES:',
        '1. You ONLY help with: (a) writing WhatsApp/loyalty campaign messages (use {FirstName}, {CafeName}, {CardID} placeholders where helpful), and (b) giving simple step-by-step directions on how to use the Sugar RockTech website (Home, Reception Register, Customers, Campaigns, Analysis).',
        '2. You MUST NOT generate images or image prompts. If asked for an image, politely say image generation is not available and suggest picking a preset or pasting an image URL.',
        'Keep responses short, friendly, and easy for café staff.'
      ].join('\n');

  const fullPrompt = [
    systemInstruction,
    contextSummary ? `\nContext from dashboard:\n${contextSummary}` : '',
    `\nUser message:\n${message}`
  ]
    .filter(Boolean)
    .join('\n');

  try {
    const modelsToTry = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];
    let geminiRes = null;
    let geminiJson = null;
    let reply = '';

    for (const modelName of modelsToTry) {
      geminiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: fullPrompt }] }],
            generationConfig: { maxOutputTokens: isAgency ? 900 : 350, temperature: 0.6 }
          })
        }
      );
      geminiJson = await geminiRes.json();
      reply = geminiJson?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
      if (geminiRes.ok && reply) {
        break;
      }
      const errMsg = String(geminiJson?.error?.message || '');
      const isTransient = geminiRes.status === 429 || geminiRes.status === 503 || /high demand|unavailable|overloaded/i.test(errMsg);
      if (!isTransient) {
        break;
      }
    }

    if (!geminiRes || !geminiRes.ok || !reply) {
      res.status(502).json({
        error: geminiJson?.error?.message || 'AI service returned an empty response.'
      });
      return;
    }

    if (!isAgency && cafeId) {
      creditsUsed += 1;
      await adminDb.collection('cafes').doc(cafeId).set({ aiCreditsUsed: creditsUsed }, { merge: true });
    }

    res.json({
      source: 'gemini',
      reply,
      creditsUsed: isAgency ? null : creditsUsed,
      creditsLimit: isAgency ? null : CAFE_AI_CREDITS_LIMIT
    });
  } catch (err) {
    res.status(502).json({ error: 'Failed to reach AI service.' });
  }
});

app.get('/api/presets', async (req, res) => {
  const { error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }
  try {
    const snap = await adminDb.collection('campaign_presets').get();
    const presets = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    res.json({ presets });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load campaign presets.' });
  }
});

app.post('/api/presets', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }
  if (!caller.canManageCafes) {
    res.status(403).json({ error: 'Only an Admin or Manager can upload presets.' });
    return;
  }

  const title = String(req.body?.title || '').trim().slice(0, 80);
  const tagline = String(req.body?.tagline || '').trim().slice(0, 140);
  const badge = String(req.body?.badge || 'Agency Preset').trim().slice(0, 40);
  const image = String(req.body?.image || '').trim();
  const greeting = String(req.body?.greeting || '').trim().slice(0, 300);
  const offerCode = String(req.body?.offerCode || '').trim().slice(0, 80);
  const condition = String(req.body?.condition || '').trim().slice(0, 200);
  const triggerTypeRaw = String(req.body?.triggerType || 'festival');
  const triggerType = ['birthday', 'winback', 'regular', 'festival'].includes(triggerTypeRaw)
    ? triggerTypeRaw
    : 'festival';
  const audienceRaw = String(req.body?.audience || 'all');
  const audience = ['all', 'regular', 'inactive14', 'inactive30', 'manual'].includes(audienceRaw)
    ? audienceRaw
    : 'all';

  if (!title) {
    res.status(400).json({ error: 'Preset title is required.' });
    return;
  }
  if (image.length > 600000) {
    res.status(400).json({ error: 'Preset image is too large. Please upload a smaller image.' });
    return;
  }
  const safeImage =
    !image ||
    image.startsWith('/') ||
    image.startsWith('https://') ||
    image.startsWith('http://') ||
    image.startsWith('data:image/')
      ? image
      : '';

  try {
    const ref = adminDb.collection('campaign_presets').doc();
    const docData = {
      title,
      tagline,
      badge,
      image: safeImage,
      greeting,
      offerCode,
      condition,
      triggerType,
      audience,
      createdAt: new Date().toISOString(),
      createdBy: caller.email || ''
    };
    await ref.set(docData);
    res.status(201).json({ preset: { id: ref.id, ...docData } });
  } catch (err) {
    res.status(500).json({ error: 'Failed to save preset.' });
  }
});

app.delete('/api/presets/:id', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }
  if (!caller.canManageCafes) {
    res.status(403).json({ error: 'Only an Admin or Manager can delete presets.' });
    return;
  }
  const id = String(req.params.id || '');
  if (!ID_PATTERN.test(id)) {
    res.status(400).json({ error: 'Invalid preset id.' });
    return;
  }
  try {
    await adminDb.collection('campaign_presets').doc(id).delete();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete preset.' });
  }
});

app.get('/api/me', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }
  res.json({
    email: caller.email,
    role: caller.role,
    isAdmin: caller.isAdmin,
    isManager: caller.isManager,
    isEmployee: caller.isEmployee,
    isAgencyStaff: caller.isAgencyStaff,
    canManageCafes: caller.canManageCafes,
    canApproveDelete: caller.canApproveDelete
  });
});

app.get('/api/team', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }
  if (!caller.isAgencyStaff) {
    res.status(403).json({ error: 'Forbidden: agency staff access required' });
    return;
  }
  try {
    const snap = await adminDb.collection('agency_members').get();
    const members = snap.docs
      .map((d) => {
        const role = d.data()?.role === 'manager' ? 'manager' : 'employee';
        return {
          email: d.id,
          name: String(d.data()?.name || ''),
          role,
          canApproveDelete: role === 'manager' ? true : d.data()?.canApproveDelete === true,
          addedBy: String(d.data()?.addedBy || ''),
          createdAt: String(d.data()?.createdAt || '')
        };
      })
      .sort((a, b) => a.role.localeCompare(b.role) || a.email.localeCompare(b.email));
    res.json({ members, adminEmail: AGENCY_ADMIN_EMAIL });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load team members.' });
  }
});

app.post('/api/team', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }
  if (!caller.canManageCafes) {
    res.status(403).json({ error: 'Only an Admin or Manager can add team members.' });
    return;
  }

  const email = String(req.body?.email || '').trim().toLowerCase();
  const name = String(req.body?.name || '').trim().slice(0, 80);
  const role = String(req.body?.role || '').trim().toLowerCase();
  const canApproveDelete = role === 'manager' ? true : req.body?.canApproveDelete === true;

  if (!email || email.length > 320 || !EMAIL_PATTERN.test(email)) {
    res.status(400).json({ error: 'Please enter a valid Google email address.' });
    return;
  }
  if (email === AGENCY_ADMIN_EMAIL) {
    res.status(400).json({ error: 'That email is already the primary Admin.' });
    return;
  }
  if (role !== 'manager' && role !== 'employee') {
    res.status(400).json({ error: 'Role must be manager or employee.' });
    return;
  }
  if (role === 'manager' && !caller.isAdmin) {
    res.status(403).json({ error: 'Only the Admin can add or promote Managers.' });
    return;
  }

  try {
    const docRef = adminDb.collection('agency_members').doc(email);
    const existing = await docRef.get();
    if (existing.exists && existing.data()?.role === 'manager' && !caller.isAdmin) {
      res.status(403).json({ error: 'Only the Admin can change a Manager account.' });
      return;
    }
    const member = {
      email,
      name: name || email.split('@')[0],
      role,
      canApproveDelete,
      addedBy: caller.email || '',
      createdAt: new Date().toISOString()
    };
    await docRef.set(member);
    res.status(201).json({ member });
  } catch (err) {
    res.status(500).json({ error: 'Failed to save team member.' });
  }
});

app.patch('/api/team/:email', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }
  if (!caller.canManageCafes) {
    res.status(403).json({ error: 'Only an Admin or Manager can update team permissions.' });
    return;
  }

  const email = decodeURIComponent(String(req.params.email || '')).trim().toLowerCase();
  if (!email || !EMAIL_PATTERN.test(email)) {
    res.status(400).json({ error: 'Invalid email address.' });
    return;
  }
  if (email === AGENCY_ADMIN_EMAIL) {
    res.status(400).json({ error: 'The primary Admin always has Delete OTP permission.' });
    return;
  }

  try {
    const docRef = adminDb.collection('agency_members').doc(email);
    const existing = await docRef.get();
    if (!existing.exists) {
      res.status(404).json({ error: 'Team member not found.' });
      return;
    }
    const current = existing.data() || {};
    if (current.role === 'manager' && !caller.isAdmin) {
      res.status(403).json({ error: 'Only the Admin can modify a Manager account.' });
      return;
    }
    const nextCanApprove = current.role === 'manager' ? true : req.body?.canApproveDelete === true;
    await docRef.set({ canApproveDelete: nextCanApprove }, { merge: true });
    res.json({
      member: {
        email,
        name: String(current.name || ''),
        role: current.role === 'manager' ? 'manager' : 'employee',
        canApproveDelete: nextCanApprove,
        addedBy: String(current.addedBy || ''),
        createdAt: String(current.createdAt || '')
      }
    });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update team permissions.' });
  }
});

app.delete('/api/team/:email', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }
  if (!caller.canManageCafes) {
    res.status(403).json({ error: 'Only an Admin or Manager can remove team members.' });
    return;
  }

  const email = decodeURIComponent(String(req.params.email || '')).trim().toLowerCase();
  if (!email || !EMAIL_PATTERN.test(email)) {
    res.status(400).json({ error: 'Invalid email address.' });
    return;
  }
  if (email === AGENCY_ADMIN_EMAIL) {
    res.status(400).json({ error: 'The primary Admin cannot be removed.' });
    return;
  }

  try {
    const docRef = adminDb.collection('agency_members').doc(email);
    const existing = await docRef.get();
    if (!existing.exists) {
      res.status(404).json({ error: 'Team member not found.' });
      return;
    }
    if (existing.data()?.role === 'manager' && !caller.isAdmin) {
      res.status(403).json({ error: 'Only the Admin can remove a Manager.' });
      return;
    }
    await docRef.delete();
    res.json({ ok: true, email });
  } catch (err) {
    res.status(500).json({ error: 'Failed to remove team member.' });
  }
});

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;

function hashOtp(otp, salt) {
  return crypto.createHash('sha256').update(`${salt}:${otp}`).digest('hex');
}

function isEmailConfigured() {
  return Boolean(process.env.RESEND_API_KEY || (process.env.SMTP_USER && process.env.SMTP_PASS));
}

async function sendDeleteOtpEmail({ toEmail, cafeName, requestedBy, otp }) {
  const subject = `Sugar RockTech Delete OTP for "${cafeName}": ${otp}`;
  const text = [
    `Hello,`,
    ``,
    `${requestedBy} requested to permanently delete the cafe "${cafeName}" in Sugar RockTech.`,
    ``,
    `Your 6-digit Delete Approval OTP is: ${otp}`,
    ``,
    `This code expires in 10 minutes and can be used only once.`,
    `If you did not authorize this deletion, ignore this email.`
  ].join('\n');

  const html = `
    <div style="font-family:Inter,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;background:#0f172a;color:#f8fafc;border-radius:12px;">
      <h2 style="margin:0 0 10px;font-size:18px;color:#f8fafc;">Delete Cafe Approval OTP</h2>
      <p style="margin:0 0 14px;font-size:14px;color:#cbd5e1;">
        <strong>${requestedBy}</strong> requested to permanently delete <strong>${cafeName}</strong> (and all its customers, visits, messages, and coupons).
      </p>
      <div style="background:#1e293b;border:1px solid #334155;border-radius:10px;padding:16px;text-align:center;margin:16px 0;">
        <div style="font-size:12px;color:#94a3b8;text-transform:uppercase;letter-spacing:0.08em;">6-Digit OTP</div>
        <div style="font-size:32px;font-weight:700;letter-spacing:0.25em;color:#6ee7b7;margin-top:6px;">${otp}</div>
      </div>
      <p style="margin:0;font-size:12px;color:#94a3b8;">
        Expires in <strong>10 minutes</strong>. One-time use only. If you didn&apos;t request this, ignore this email.
      </p>
    </div>
  `;

  if (process.env.RESEND_API_KEY) {
    const fromAddr = process.env.OTP_FROM_EMAIL || 'Sugar RockTech <onboarding@resend.dev>';
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: fromAddr,
        to: [toEmail],
        subject,
        text,
        html
      })
    });
    if (!resp.ok) {
      const errBody = await resp.text().catch(() => '');
      throw new Error(`Resend API error (${resp.status}): ${errBody.slice(0, 200)}`);
    }
    return;
  }

  if (process.env.SMTP_USER && process.env.SMTP_PASS) {
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST || 'smtp.gmail.com',
      port: Number(process.env.SMTP_PORT || 465),
      secure: (process.env.SMTP_SECURE || 'true') !== 'false',
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS
      }
    });
    await transporter.sendMail({
      from: process.env.OTP_FROM_EMAIL || `"Sugar RockTech" <${process.env.SMTP_USER}>`,
      to: toEmail,
      subject,
      text,
      html
    });
    return;
  }

  throw new Error('EMAIL_NOT_CONFIGURED');
}

async function resolveEligibleApprover(email) {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean || !EMAIL_PATTERN.test(clean)) return null;
  if (clean === AGENCY_ADMIN_EMAIL) {
    return { email: clean, name: 'Primary Admin', role: 'admin' };
  }
  const snap = await adminDb.collection('agency_members').doc(clean).get();
  if (!snap.exists) return null;
  const data = snap.data() || {};
  if (data.role === 'manager') {
    return { email: clean, name: String(data.name || clean), role: 'manager' };
  }
  if (data.role === 'employee' && data.canApproveDelete === true) {
    return { email: clean, name: String(data.name || clean), role: 'employee' };
  }
  return null;
}

app.post('/api/cafes/:cafeId/delete-otp', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }
  if (!caller.canManageCafes && !caller.canApproveDelete) {
    res.status(403).json({ error: 'Only an Admin, Manager, or authorized Employee can request a Delete OTP.' });
    return;
  }

  const cafeId = String(req.params.cafeId || '').trim();
  if (!ID_PATTERN.test(cafeId)) {
    res.status(400).json({ error: 'Invalid cafe id.' });
    return;
  }

  const approverEmail = String(req.body?.approverEmail || caller.email || '').trim().toLowerCase();
  const approver = await resolveEligibleApprover(approverEmail);
  if (!approver) {
    res.status(400).json({
      error: 'Selected email is not an authorized Delete OTP approver (Admin, Manager, or enabled Employee).'
    });
    return;
  }

  if (!isEmailConfigured()) {
    res.status(503).json({
      error:
        'Email OTP sender is not configured yet on the server. Add SMTP_USER & SMTP_PASS (Gmail App Password) or RESEND_API_KEY in Cloud Run environment variables.'
    });
    return;
  }

  try {
    const cafeSnap = await adminDb.collection('cafes').doc(cafeId).get();
    if (!cafeSnap.exists) {
      res.status(404).json({ error: 'Cafe not found.' });
      return;
    }
    const cafeName = String(cafeSnap.data()?.name || cafeId);

    const otp = String(crypto.randomInt(100000, 1000000));
    const salt = crypto.randomBytes(16).toString('hex');
    const otpHash = hashOtp(otp, salt);
    const expiresAt = Date.now() + OTP_TTL_MS;

    await sendDeleteOtpEmail({
      toEmail: approver.email,
      cafeName,
      requestedBy: caller.email,
      otp
    });

    await adminDb.collection('delete_otps').doc(cafeId).set({
      cafeId,
      cafeName,
      requestedBy: caller.email,
      approverEmail: approver.email,
      approverRole: approver.role,
      salt,
      otpHash,
      attempts: 0,
      expiresAt,
      createdAt: new Date().toISOString()
    });

    res.json({
      ok: true,
      approverEmail: approver.email,
      expiresInMinutes: 10
    });
  } catch (err) {
    console.error('Failed to send delete OTP:', err instanceof Error ? err.message : err);
    res.status(502).json({
      error: 'Failed to send OTP email. Check SMTP/Resend credentials and try again.'
    });
  }
});

async function deleteQueryInBatches(colName, cafeId) {
  const snap = await adminDb.collection(colName).where('cafeId', '==', cafeId).get();
  if (snap.empty) return 0;
  let deleted = 0;
  const docs = snap.docs;
  for (let i = 0; i < docs.length; i += 400) {
    const batch = adminDb.batch();
    for (const d of docs.slice(i, i + 400)) {
      batch.delete(d.ref);
      deleted += 1;
    }
    await batch.commit();
  }
  return deleted;
}

app.delete('/api/cafes/:cafeId', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }
  if (!caller.canManageCafes && !caller.canApproveDelete) {
    res.status(403).json({ error: 'Only an Admin, Manager, or authorized Employee can delete cafes.' });
    return;
  }

  const cafeId = String(req.params.cafeId || '').trim();
  if (!ID_PATTERN.test(cafeId)) {
    res.status(400).json({ error: 'Invalid cafe id.' });
    return;
  }

  const otpInput = String(req.body?.otp || req.headers['x-delete-otp'] || '').trim();
  if (!/^\d{6}$/.test(otpInput)) {
    res.status(400).json({ error: 'Enter the 6-digit Delete OTP sent to the approver email.' });
    return;
  }

  try {
    const otpRef = adminDb.collection('delete_otps').doc(cafeId);
    const otpSnap = await otpRef.get();
    if (!otpSnap.exists) {
      res.status(403).json({ error: 'No active Delete OTP found. Click "Send 6-Digit OTP" first.' });
      return;
    }

    const otpData = otpSnap.data() || {};
    if (Date.now() > Number(otpData.expiresAt || 0)) {
      await otpRef.delete();
      res.status(403).json({ error: 'Delete OTP has expired. Please request a new OTP.' });
      return;
    }
    if (Number(otpData.attempts || 0) >= OTP_MAX_ATTEMPTS) {
      await otpRef.delete();
      res.status(403).json({ error: 'Too many wrong OTP attempts. Please request a new OTP.' });
      return;
    }

    const expectedBuf = Buffer.from(String(otpData.otpHash || ''), 'hex');
    const actualBuf = Buffer.from(hashOtp(otpInput, String(otpData.salt || '')), 'hex');
    const matches =
      expectedBuf.length === actualBuf.length &&
      expectedBuf.length > 0 &&
      crypto.timingSafeEqual(expectedBuf, actualBuf);

    if (!matches) {
      const nextAttempts = Number(otpData.attempts || 0) + 1;
      if (nextAttempts >= OTP_MAX_ATTEMPTS) {
        await otpRef.delete();
        res.status(403).json({ error: 'Wrong OTP. Maximum attempts reached — please request a new OTP.' });
      } else {
        await otpRef.set({ attempts: nextAttempts }, { merge: true });
        res.status(403).json({
          error: `Incorrect OTP. ${OTP_MAX_ATTEMPTS - nextAttempts} attempt(s) remaining.`
        });
      }
      return;
    }

    const cafeRef = adminDb.collection('cafes').doc(cafeId);
    const cafeSnap = await cafeRef.get();
    if (!cafeSnap.exists) {
      await otpRef.delete();
      res.status(404).json({ error: 'Cafe not found.' });
      return;
    }

    await otpRef.delete();
    const [customers, messages, visits, coupons, webhookEvents] = await Promise.all([
      deleteQueryInBatches('customers', cafeId),
      deleteQueryInBatches('messages', cafeId),
      deleteQueryInBatches('visits', cafeId),
      deleteQueryInBatches('coupons', cafeId),
      deleteQueryInBatches('whatsapp_webhook_events', cafeId)
    ]);
    await adminDb.collection('cafe_meta_configs').doc(cafeId).delete().catch(() => {});
    await cafeRef.delete();

    res.json({
      ok: true,
      approvedBy: otpData.approverEmail || caller.email,
      deletedCounts: { cafe: 1, customers, messages, visits, coupons, webhookEvents }
    });
  } catch (err) {
    console.error('Failed to delete cafe:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'Failed to delete cafe and its records.' });
  }
});

// ==================== PER-CAFE META APP / WHATSAPP WEBHOOKS (OPTION 2) ====================

const META_NUMERIC_ID_PATTERN = /^\d{5,32}$/;
const VERIFY_TOKEN_PATTERN = /^[a-zA-Z0-9._-]{8,128}$/;
const HOST_HEADER_PATTERN = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/;
const META_TEMPLATE_NAME_PATTERN = /^[a-z0-9_]{1,512}$/;
const META_LANG_CODE_PATTERN = /^[a-z]{2}(?:_[A-Z]{2})?$/;
const META_GRAPH_VERSION = /^v\d{2}\.\d$/.test(String(process.env.META_GRAPH_API_VERSION || '').trim())
  ? String(process.env.META_GRAPH_API_VERSION).trim()
  : 'v22.0';

const WA_STATUS_RANK = {
  failed: 0,
  queued: 1,
  sent: 2,
  delivered: 3,
  read: 4
};

function normalizeWhatsAppRecipient(rawPhone, defaultCountryCode = '91') {
  const digits = String(rawPhone || '').replace(/\D+/g, '');
  if (!digits) return '';
  if (digits.length === 11 && digits.startsWith('0')) {
    return `${defaultCountryCode}${digits.slice(1)}`;
  }
  if (digits.length === 10) {
    return `${defaultCountryCode}${digits}`;
  }
  if (digits.length >= 11 && digits.length <= 15) {
    return digits;
  }
  return '';
}

function parseFlatDiscountInrServer(text) {
  const str = String(text || '');
  const m =
    str.match(/(?:₹|rs\.?|inr)\s*(\d{1,6})/i) ||
    str.match(/flat\s*(\d{1,6})\s*off/i);
  if (!m) return 0;
  const val = Number(m[1]);
  return Number.isFinite(val) && val > 0 && val <= 1000000 ? val : 0;
}

function sanitizeTemplateParamText(text) {
  return String(text || '')
    .replace(/[\r\n\t]+/g, ' — ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 1024);
}

function extractMetaError(payload, fallbackMessage) {
  const err = payload && typeof payload === 'object' ? payload.error : null;
  if (!err || typeof err !== 'object') {
    return { code: 0, message: fallbackMessage };
  }
  const code = Number(err.code || 0);
  const subcode = err.error_subcode ? ` (subcode ${err.error_subcode})` : '';
  const details =
    err.error_data && typeof err.error_data.details === 'string'
      ? ` — ${err.error_data.details}`
      : '';
  const msg = String(err.message || fallbackMessage);
  return {
    code,
    message: truncateText(`${msg}${subcode}${details}`, 400)
  };
}

async function sendViaMetaCloudApi({
  phoneNumberId,
  accessToken,
  to,
  mode,
  textBody,
  templateName,
  templateLanguage,
  templateParamMode
}) {
  const cleanPhoneId = String(phoneNumberId || '').trim();
  const cleanToken = String(accessToken || '').trim();
  const cleanTo = normalizeWhatsAppRecipient(to);
  if (!META_NUMERIC_ID_PATTERN.test(cleanPhoneId)) {
    return { ok: false, httpStatus: 400, errorCode: 0, errorMessage: 'Invalid Meta Phone Number ID.' };
  }
  if (!cleanToken) {
    return { ok: false, httpStatus: 400, errorCode: 0, errorMessage: 'Permanent Access Token is missing.' };
  }
  if (!cleanTo) {
    return { ok: false, httpStatus: 400, errorCode: 0, errorMessage: 'Invalid recipient WhatsApp phone number.' };
  }

  let bodyPayload;
  if (mode === 'text') {
    const cleanText = String(textBody || '').trim().slice(0, 4096);
    if (!cleanText) {
      return { ok: false, httpStatus: 400, errorCode: 0, errorMessage: 'Message text cannot be empty.' };
    }
    bodyPayload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: cleanTo,
      type: 'text',
      text: {
        preview_url: false,
        body: cleanText
      }
    };
  } else {
    const cleanTemplate = String(templateName || '').trim().toLowerCase();
    const cleanLang = META_LANG_CODE_PATTERN.test(String(templateLanguage || '').trim())
      ? String(templateLanguage).trim()
      : 'en_US';
    if (!META_TEMPLATE_NAME_PATTERN.test(cleanTemplate)) {
      return {
        ok: false,
        httpStatus: 400,
        errorCode: 0,
        errorMessage: 'Template name must use lowercase letters, numbers, and underscores only.'
      };
    }
    const templateObj = {
      name: cleanTemplate,
      language: { code: cleanLang }
    };
    if (templateParamMode === 'single_body' && cleanTemplate !== 'hello_world') {
      const paramText = sanitizeTemplateParamText(textBody);
      if (paramText) {
        templateObj.components = [
          {
            type: 'body',
            parameters: [{ type: 'text', text: paramText }]
          }
        ];
      }
    }
    bodyPayload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: cleanTo,
      type: 'template',
      template: templateObj
    };
  }

  const endpoint = `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(cleanPhoneId)}/messages`;
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(bodyPayload),
      signal: AbortSignal.timeout(15000)
    });
    const text = await response.text();
    let parsed = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = {};
    }
    if (!response.ok) {
      const metaErr = extractMetaError(parsed, `Meta Graph API returned HTTP ${response.status}.`);
      return {
        ok: false,
        httpStatus: response.status,
        errorCode: metaErr.code,
        errorMessage: metaErr.message
      };
    }
    const waMessageId =
      Array.isArray(parsed?.messages) && parsed.messages[0]?.id
        ? String(parsed.messages[0].id)
        : '';
    return {
      ok: true,
      httpStatus: response.status,
      waMessageId,
      to: cleanTo
    };
  } catch (err) {
    return {
      ok: false,
      httpStatus: 502,
      errorCode: 0,
      errorMessage: err instanceof Error ? err.message : 'Failed to reach Meta WhatsApp API.'
    };
  }
}

function buildPublicBaseUrl(req) {
  const configured = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (configured && /^https?:\/\//i.test(configured)) {
    return configured;
  }
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  const proto = forwardedProto === 'https' || forwardedProto === 'http' ? forwardedProto : req.protocol || 'https';
  const rawHost = String(req.headers['x-forwarded-host'] || req.get('host') || '')
    .split(',')[0]
    .trim();
  const hostValue = HOST_HEADER_PATTERN.test(rawHost) ? rawHost : 'sugarrocktech.cloud.run';
  return `${proto}://${hostValue}`;
}

function safeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || b.length === 0) {
    return false;
  }
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function verifyMetaSignature(rawBody, signatureHeader, appSecret) {
  if (!Buffer.isBuffer(rawBody) || !appSecret || typeof signatureHeader !== 'string') {
    return false;
  }
  if (!signatureHeader.startsWith('sha256=')) {
    return false;
  }
  const expected =
    'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  return safeEqualString(expected, signatureHeader.trim());
}

function generateVerifyToken() {
  return crypto.randomBytes(24).toString('base64url');
}

function truncateText(val, maxLen) {
  return String(val ?? '').slice(0, maxLen);
}

function makeWebhookEventId(cafeId, type, waMessageId, extraKey = '') {
  const seed = `${cafeId}:${type}:${waMessageId || 'unknown'}:${extraKey}`;
  return crypto.createHash('sha256').update(seed).digest('hex').slice(0, 40);
}

async function loadAuthorizedCafeMetaDoc(cafeId, caller, res) {
  const cafeSnap = await adminDb.collection('cafes').doc(cafeId).get();
  if (!cafeSnap.exists) {
    res.status(404).json({ error: 'Cafe not found.' });
    return null;
  }
  const cafeData = cafeSnap.data() || {};
  if (!canAccessCafeData(caller, cafeData)) {
    res.status(403).json({ error: 'Forbidden: you do not have access to this cafe.' });
    return null;
  }
  return cafeData;
}

async function loadOrCreateCafeMetaConfig(cafeId) {
  const ref = adminDb.collection('cafe_meta_configs').doc(cafeId);
  const snap = await ref.get();
  const now = new Date().toISOString();
  if (!snap.exists) {
    const initial = {
      cafeId,
      verifyToken: generateVerifyToken(),
      appId: '',
      phoneNumberId: '',
      wabaId: '',
      appSecret: '',
      accessToken: '',
      defaultSendMode: 'template',
      defaultTemplateName: '',
      defaultTemplateLanguage: 'en_US',
      defaultTemplateParamMode: 'single_body',
      lastVerifiedAt: null,
      lastEventAt: null,
      lastEventType: null,
      lastPhoneNumberId: null,
      lastWabaId: null,
      createdAt: now,
      updatedAt: now,
      updatedBy: null
    };
    await ref.set(initial);
    return initial;
  }
  const data = snap.data() || {};
  if (!data.verifyToken) {
    data.verifyToken = generateVerifyToken();
    data.updatedAt = now;
    await ref.set({ verifyToken: data.verifyToken, updatedAt: now }, { merge: true });
  }
  return data;
}

async function listRecentWebhookEvents(cafeId, limitCount = 10) {
  const snap = await adminDb
    .collection('whatsapp_webhook_events')
    .where('cafeId', '==', cafeId)
    .get();
  return snap.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => String(b.receivedAt || '').localeCompare(String(a.receivedAt || '')))
    .slice(0, limitCount);
}

function serializeCafeMetaConfig(cafeId, cfg, req, recentEvents = []) {
  const cleanPhoneId = String(cfg.phoneNumberId || '').trim();
  const hasToken = Boolean(String(cfg.accessToken || '').trim());
  const defaultTemplateName = String(cfg.defaultTemplateName || '').trim();
  const defaultTemplateLanguage = META_LANG_CODE_PATTERN.test(
    String(cfg.defaultTemplateLanguage || '').trim()
  )
    ? String(cfg.defaultTemplateLanguage).trim()
    : 'en_US';
  const defaultSendMode =
    cfg.defaultSendMode === 'text' ? 'text' : 'template';
  const defaultTemplateParamMode =
    cfg.defaultTemplateParamMode === 'none' ? 'none' : 'single_body';
  return {
    cafeId,
    callbackUrl: `${buildPublicBaseUrl(req)}/api/webhooks/whatsapp/${encodeURIComponent(cafeId)}`,
    verifyToken: String(cfg.verifyToken || ''),
    appId: String(cfg.appId || ''),
    phoneNumberId: cleanPhoneId,
    wabaId: String(cfg.wabaId || ''),
    hasAppSecret: Boolean(String(cfg.appSecret || '').trim()),
    hasAccessToken: hasToken,
    canSendOutbound: Boolean(cleanPhoneId && hasToken),
    defaultSendMode,
    defaultTemplateName,
    defaultTemplateLanguage,
    defaultTemplateParamMode,
    lastVerifiedAt: cfg.lastVerifiedAt || null,
    lastEventAt: cfg.lastEventAt || null,
    lastEventType: cfg.lastEventType || null,
    lastPhoneNumberId: cfg.lastPhoneNumberId || null,
    lastWabaId: cfg.lastWabaId || null,
    updatedAt: cfg.updatedAt || null,
    updatedBy: cfg.updatedBy || null,
    recentEvents
  };
}

function extractWhatsAppWebhookEvents(cafeId, payload) {
  const events = [];
  if (!payload || payload.object !== 'whatsapp_business_account' || !Array.isArray(payload.entry)) {
    return events;
  }
  const receivedAt = new Date().toISOString();

  for (const entry of payload.entry) {
    const wabaId = truncateText(entry?.id || '', 64);
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      if (change?.field && change.field !== 'messages') continue;
      const value = change?.value || {};
      const phoneNumberId = truncateText(value?.metadata?.phone_number_id || '', 64);
      const contactsByWaId = new Map();
      if (Array.isArray(value?.contacts)) {
        for (const c of value.contacts) {
          if (c?.wa_id) {
            contactsByWaId.set(String(c.wa_id), truncateText(c?.profile?.name || '', 80));
          }
        }
      }

      if (Array.isArray(value?.messages)) {
        for (const msg of value.messages) {
          const waMessageId = truncateText(msg?.id || '', 128);
          const from = truncateText(msg?.from || '', 32);
          const messageType = truncateText(msg?.type || 'unknown', 32);
          let textBody = '';
          if (messageType === 'text') {
            textBody = truncateText(msg?.text?.body || '', 500);
          } else if (messageType === 'button') {
            textBody = truncateText(msg?.button?.text || '', 200);
          } else if (messageType === 'interactive') {
            textBody = truncateText(
              msg?.interactive?.button_reply?.title || msg?.interactive?.list_reply?.title || '',
              200
            );
          }
          const eventId = makeWebhookEventId(cafeId, 'message', waMessageId, String(msg?.timestamp || receivedAt));
          events.push({
            eventId,
            cafeId,
            type: 'message',
            waMessageId,
            wabaId,
            phoneNumberId,
            from,
            profileName: contactsByWaId.get(from) || '',
            messageType,
            textBody,
            eventTimestamp: truncateText(msg?.timestamp || '', 32),
            receivedAt
          });
        }
      }

      if (Array.isArray(value?.statuses)) {
        for (const st of value.statuses) {
          const waMessageId = truncateText(st?.id || '', 128);
          const status = truncateText(st?.status || '', 32);
          const firstErr = Array.isArray(st?.errors) && st.errors[0] ? st.errors[0] : null;
          const eventId = makeWebhookEventId(cafeId, 'status', waMessageId, `${status}:${st?.timestamp || ''}`);
          events.push({
            eventId,
            cafeId,
            type: 'status',
            waMessageId,
            wabaId,
            phoneNumberId,
            recipientId: truncateText(st?.recipient_id || '', 32),
            status,
            errorCode: firstErr ? Number(firstErr.code || 0) : 0,
            errorTitle: firstErr ? truncateText(firstErr.title || firstErr.message || '', 200) : '',
            eventTimestamp: truncateText(st?.timestamp || '', 32),
            receivedAt
          });
        }
      }
    }
  }
  return events;
}

// Meta App Dashboard verification challenge (GET)
app.get('/api/webhooks/whatsapp/:cafeId', async (req, res) => {
  const cafeId = String(req.params.cafeId || '').trim();
  if (!ID_PATTERN.test(cafeId)) {
    res.status(400).send('Invalid cafeId');
    return;
  }

  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (
    typeof mode !== 'string' ||
    mode !== 'subscribe' ||
    typeof token !== 'string' ||
    typeof challenge !== 'string' ||
    challenge.length === 0 ||
    challenge.length > 512
  ) {
    res.status(400).send('Invalid verification parameters');
    return;
  }

  try {
    const cfgRef = adminDb.collection('cafe_meta_configs').doc(cafeId);
    const snap = await cfgRef.get();
    if (!snap.exists) {
      res.status(404).send('Webhook not configured');
      return;
    }
    const cfg = snap.data() || {};
    if (!cfg.verifyToken || !safeEqualString(token, String(cfg.verifyToken))) {
      res.status(403).send('Verify token mismatch');
      return;
    }

    await cfgRef
      .set({ lastVerifiedAt: new Date().toISOString() }, { merge: true })
      .catch((err) => console.error('Failed to record webhook verification time:', err));

    res.status(200).type('text/plain').send(challenge);
  } catch (err) {
    console.error('Webhook verification failed:', err instanceof Error ? err.message : err);
    res.status(500).send('Verification error');
  }
});

// Meta WhatsApp incoming events (POST) — requires valid X-Hub-Signature-256 with the cafe's App Secret
app.post('/api/webhooks/whatsapp/:cafeId', async (req, res) => {
  const cafeId = String(req.params.cafeId || '').trim();
  if (!ID_PATTERN.test(cafeId)) {
    res.status(400).json({ error: 'Invalid cafeId' });
    return;
  }

  try {
    const cfgRef = adminDb.collection('cafe_meta_configs').doc(cafeId);
    const snap = await cfgRef.get();
    if (!snap.exists) {
      res.status(404).json({ error: 'Webhook not configured for this cafe.' });
      return;
    }
    const cfg = snap.data() || {};
    const appSecret = String(cfg.appSecret || '');
    if (!appSecret) {
      res.status(403).json({ error: 'Meta App Secret is not configured for this cafe.' });
      return;
    }

    const signatureHeader = req.get('x-hub-signature-256');
    if (!verifyMetaSignature(req.rawBody, signatureHeader, appSecret)) {
      res.status(403).json({ error: 'Invalid X-Hub-Signature-256 signature.' });
      return;
    }

    const events = extractWhatsAppWebhookEvents(cafeId, req.body).slice(0, 100);
    if (events.length > 0) {
      const batch = adminDb.batch();
      for (const evt of events) {
        const ref = adminDb.collection('whatsapp_webhook_events').doc(evt.eventId);
        batch.set(ref, evt, { merge: true });
      }
      const latest = events[events.length - 1];
      batch.set(
        cfgRef,
        {
          lastEventAt: latest.receivedAt,
          lastEventType: latest.type === 'message' ? 'message' : `status:${latest.status || 'update'}`,
          lastPhoneNumberId: latest.phoneNumberId || cfg.lastPhoneNumberId || null,
          lastWabaId: latest.wabaId || cfg.lastWabaId || null
        },
        { merge: true }
      );
      await batch.commit();

      // Best-effort delivery receipt sync back to outbound messages
      const statusEvents = events.filter((e) => e.type === 'status' && e.waMessageId && e.status);
      for (const st of statusEvents.slice(0, 25)) {
        try {
          const normalizedStatus = ['sent', 'delivered', 'read', 'failed'].includes(st.status)
            ? st.status
            : '';
          if (!normalizedStatus) continue;
          const msgSnap = await adminDb
            .collection('messages')
            .where('cafeId', '==', cafeId)
            .where('waMessageId', '==', st.waMessageId)
            .limit(1)
            .get();
          if (msgSnap.empty) continue;
          const msgDoc = msgSnap.docs[0];
          const existingStatus = String(msgDoc.data()?.deliveryStatus || '');
          const currentRank = WA_STATUS_RANK[existingStatus] ?? -1;
          const nextRank = WA_STATUS_RANK[normalizedStatus] ?? -1;
          if (normalizedStatus === 'failed' || nextRank >= currentRank) {
            const updatePatch = {
              deliveryStatus: normalizedStatus,
              deliveryUpdatedAt: st.receivedAt
            };
            if (normalizedStatus === 'failed') {
              updatePatch.deliveryError = st.errorTitle || `Meta status failed (code ${st.errorCode || 0})`;
            }
            await msgDoc.ref.set(updatePatch, { merge: true });
          }
        } catch (syncErr) {
          console.error('Status sync failed:', syncErr instanceof Error ? syncErr.message : syncErr);
        }
      }
    } else {
      await cfgRef.set(
        { lastEventAt: new Date().toISOString(), lastEventType: 'ping' },
        { merge: true }
      );
    }

    res.status(200).json({ ok: true, processed: events.length });
  } catch (err) {
    console.error('Webhook processing failed:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'Failed to process webhook event.' });
  }
});

// Get per-cafe Meta App webhook setup (never returns appSecret or accessToken)
app.get('/api/cafes/:cafeId/whatsapp-config', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }
  const cafeId = String(req.params.cafeId || '').trim();
  if (!ID_PATTERN.test(cafeId)) {
    res.status(400).json({ error: 'Invalid cafe id.' });
    return;
  }

  try {
    const cafeData = await loadAuthorizedCafeMetaDoc(cafeId, caller, res);
    if (!cafeData) return;
    const [cfg, recentEvents] = await Promise.all([
      loadOrCreateCafeMetaConfig(cafeId),
      listRecentWebhookEvents(cafeId, 10)
    ]);
    res.json(serializeCafeMetaConfig(cafeId, cfg, req, recentEvents));
  } catch (err) {
    console.error('Failed to load WhatsApp webhook config:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'Failed to load Meta webhook settings.' });
  }
});

// Save/update per-cafe Meta App credentials and IDs (write-only secrets)
app.put('/api/cafes/:cafeId/whatsapp-config', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }
  const cafeId = String(req.params.cafeId || '').trim();
  if (!ID_PATTERN.test(cafeId)) {
    res.status(400).json({ error: 'Invalid cafe id.' });
    return;
  }

  try {
    const cafeData = await loadAuthorizedCafeMetaDoc(cafeId, caller, res);
    if (!cafeData) return;
    const current = await loadOrCreateCafeMetaConfig(cafeId);
    const body = req.body && typeof req.body === 'object' ? req.body : {};

    const next = { ...current };

    for (const field of ['appId', 'phoneNumberId', 'wabaId']) {
      if (field in body) {
        const val = String(body[field] ?? '').trim();
        if (val && !META_NUMERIC_ID_PATTERN.test(val)) {
          res.status(400).json({ error: `${field} must be a numeric Meta ID (5–32 digits).` });
          return;
        }
        next[field] = val;
      }
    }

    if ('defaultSendMode' in body) {
      const modeVal = String(body.defaultSendMode || '').trim().toLowerCase();
      if (modeVal !== 'template' && modeVal !== 'text') {
        res.status(400).json({ error: 'defaultSendMode must be "template" or "text".' });
        return;
      }
      next.defaultSendMode = modeVal;
    }

    if ('defaultTemplateName' in body) {
      const tpl = String(body.defaultTemplateName ?? '').trim().toLowerCase();
      if (tpl && !META_TEMPLATE_NAME_PATTERN.test(tpl)) {
        res.status(400).json({
          error: 'Template Name must use only lowercase letters, numbers, and underscores.'
        });
        return;
      }
      next.defaultTemplateName = tpl;
    }

    if ('defaultTemplateLanguage' in body) {
      const lang = String(body.defaultTemplateLanguage ?? '').trim() || 'en_US';
      if (!META_LANG_CODE_PATTERN.test(lang)) {
        res.status(400).json({
          error: 'Template Language must look like "en_US", "en", or "hi_IN".'
        });
        return;
      }
      next.defaultTemplateLanguage = lang;
    }

    if ('defaultTemplateParamMode' in body) {
      const pMode = String(body.defaultTemplateParamMode || '').trim();
      if (pMode !== 'single_body' && pMode !== 'none') {
        res.status(400).json({ error: 'defaultTemplateParamMode must be "single_body" or "none".' });
        return;
      }
      next.defaultTemplateParamMode = pMode;
    }

    if ('verifyToken' in body && String(body.verifyToken ?? '').trim() !== '') {
      const customToken = String(body.verifyToken).trim();
      if (!VERIFY_TOKEN_PATTERN.test(customToken)) {
        res.status(400).json({
          error: 'Verify Token must be 8–128 characters using letters, numbers, ".", "_", or "-".'
        });
        return;
      }
      if (customToken !== current.verifyToken) {
        next.verifyToken = customToken;
        next.lastVerifiedAt = null;
      }
    }

    if (body.clearAppSecret === true) {
      next.appSecret = '';
    } else if (typeof body.appSecret === 'string' && body.appSecret.trim() !== '') {
      const secret = body.appSecret.trim();
      if (secret.length < 16 || secret.length > 128) {
        res.status(400).json({ error: 'Meta App Secret must be between 16 and 128 characters.' });
        return;
      }
      next.appSecret = secret;
    }

    if (body.clearAccessToken === true) {
      next.accessToken = '';
    } else if (typeof body.accessToken === 'string' && body.accessToken.trim() !== '') {
      const tok = body.accessToken.trim();
      if (tok.length < 20 || tok.length > 1024) {
        res.status(400).json({ error: 'WhatsApp Access Token length looks invalid.' });
        return;
      }
      next.accessToken = tok;
    }

    next.cafeId = cafeId;
    next.updatedAt = new Date().toISOString();
    next.updatedBy = caller.email;

    await adminDb.collection('cafe_meta_configs').doc(cafeId).set(next, { merge: true });
    const recentEvents = await listRecentWebhookEvents(cafeId, 10);
    res.json(serializeCafeMetaConfig(cafeId, next, req, recentEvents));
  } catch (err) {
    console.error('Failed to save WhatsApp webhook config:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'Failed to save Meta webhook settings.' });
  }
});

// Rotate a cafe's Verify Token
app.post('/api/cafes/:cafeId/whatsapp-config/rotate-verify-token', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }
  const cafeId = String(req.params.cafeId || '').trim();
  if (!ID_PATTERN.test(cafeId)) {
    res.status(400).json({ error: 'Invalid cafe id.' });
    return;
  }

  try {
    const cafeData = await loadAuthorizedCafeMetaDoc(cafeId, caller, res);
    if (!cafeData) return;
    const current = await loadOrCreateCafeMetaConfig(cafeId);
    const updated = {
      ...current,
      verifyToken: generateVerifyToken(),
      lastVerifiedAt: null,
      updatedAt: new Date().toISOString(),
      updatedBy: caller.email
    };
    await adminDb.collection('cafe_meta_configs').doc(cafeId).set(updated, { merge: true });
    const recentEvents = await listRecentWebhookEvents(cafeId, 10);
    res.json(serializeCafeMetaConfig(cafeId, updated, req, recentEvents));
  } catch (err) {
    console.error('Failed to rotate verify token:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'Failed to rotate Verify Token.' });
  }
});

// Check a cafe's saved Meta Access Token and Phone Number ID live against Graph API
app.post('/api/cafes/:cafeId/whatsapp/verify-phone', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }
  const cafeId = String(req.params.cafeId || '').trim();
  if (!ID_PATTERN.test(cafeId)) {
    res.status(400).json({ error: 'Invalid cafe id.' });
    return;
  }

  try {
    const cafeData = await loadAuthorizedCafeMetaDoc(cafeId, caller, res);
    if (!cafeData) return;
    const cfg = await loadOrCreateCafeMetaConfig(cafeId);
    const cleanPhoneId = String(cfg.phoneNumberId || '').trim();
    const cleanToken = String(cfg.accessToken || '').trim();
    if (!cleanPhoneId || !cleanToken) {
      res.status(400).json({
        error: 'Save both Phone Number ID and Permanent Access Token first.'
      });
      return;
    }
    const url =
      `https://graph.facebook.com/${META_GRAPH_VERSION}/${encodeURIComponent(cleanPhoneId)}` +
      '?fields=verified_name,display_phone_number,quality_rating,code_verification_status,name_status,messaging_limit_tier';
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${cleanToken}` },
      signal: AbortSignal.timeout(12000)
    });
    const text = await response.text();
    let parsed = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = {};
    }
    if (!response.ok) {
      const metaErr = extractMetaError(parsed, `Meta Graph API returned HTTP ${response.status}.`);
      res.status(response.status === 401 ? 400 : 502).json({
        ok: false,
        errorCode: metaErr.code,
        error: metaErr.message
      });
      return;
    }
    res.json({
      ok: true,
      verifiedName: String(parsed.verified_name || ''),
      displayPhoneNumber: String(parsed.display_phone_number || ''),
      qualityRating: String(parsed.quality_rating || ''),
      codeVerificationStatus: String(parsed.code_verification_status || ''),
      nameStatus: String(parsed.name_status || ''),
      messagingLimitTier: String(parsed.messaging_limit_tier || '')
    });
  } catch (err) {
    res.status(502).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to verify phone with Meta.'
    });
  }
});

// Send a single test WhatsApp message (does NOT write fake customers/coupons/sales)
app.post('/api/cafes/:cafeId/whatsapp/test', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }
  const cafeId = String(req.params.cafeId || '').trim();
  if (!ID_PATTERN.test(cafeId)) {
    res.status(400).json({ error: 'Invalid cafe id.' });
    return;
  }

  try {
    const cafeData = await loadAuthorizedCafeMetaDoc(cafeId, caller, res);
    if (!cafeData) return;
    const cfg = await loadOrCreateCafeMetaConfig(cafeId);
    const cleanPhoneId = String(cfg.phoneNumberId || '').trim();
    const cleanToken = String(cfg.accessToken || '').trim();
    if (!cleanPhoneId || !cleanToken) {
      res.status(400).json({
        code: 'META_NOT_CONFIGURED',
        error: 'Save both Phone Number ID and Permanent Access Token before sending a test message.'
      });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const to = normalizeWhatsAppRecipient(body.to);
    if (!to) {
      res.status(400).json({ error: 'Enter a valid 10-digit WhatsApp number (or full digits with country code).' });
      return;
    }

    const mode = body.mode === 'text' ? 'text' : 'template';
    const templateName = String(body.templateName || cfg.defaultTemplateName || 'hello_world')
      .trim()
      .toLowerCase();
    const templateLanguage = String(body.templateLanguage || cfg.defaultTemplateLanguage || 'en_US').trim();
    const templateParamMode =
      body.templateParamMode === 'single_body' || body.templateParamMode === 'none'
        ? body.templateParamMode
        : templateName === 'hello_world'
          ? 'none'
          : cfg.defaultTemplateParamMode === 'none'
            ? 'none'
            : 'single_body';
    const textBody = String(
      body.message || `Hello from ${cafeData.name || 'Sugar RockTech'}! Your WhatsApp Cloud API connection is live.`
    ).trim();

    const result = await sendViaMetaCloudApi({
      phoneNumberId: cleanPhoneId,
      accessToken: cleanToken,
      to,
      mode,
      textBody,
      templateName,
      templateLanguage,
      templateParamMode
    });

    if (!result.ok) {
      res.status(400).json({
        ok: false,
        errorCode: result.errorCode,
        error: result.errorMessage
      });
      return;
    }

    res.json({
      ok: true,
      to: result.to,
      mode,
      templateName: mode === 'template' ? templateName : '',
      waMessageId: result.waMessageId
    });
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to send test WhatsApp message.'
    });
  }
});

// Real outbound campaign sender using the cafe's saved Meta Cloud API credentials
app.post('/api/cafes/:cafeId/whatsapp/send', async (req, res) => {
  const { caller, error } = await verifyCaller(req);
  if (error) {
    res.status(401).json({ error });
    return;
  }
  const cafeId = String(req.params.cafeId || '').trim();
  if (!ID_PATTERN.test(cafeId)) {
    res.status(400).json({ error: 'Invalid cafe id.' });
    return;
  }

  try {
    const cafeData = await loadAuthorizedCafeMetaDoc(cafeId, caller, res);
    if (!cafeData) return;

    if (!caller.isAgencyStaff && cafeData.status === 'paused') {
      res.status(403).json({ error: 'This cafe account is paused.' });
      return;
    }

    const cfg = await loadOrCreateCafeMetaConfig(cafeId);
    const cleanPhoneId = String(cfg.phoneNumberId || '').trim();
    const cleanToken = String(cfg.accessToken || '').trim();
    if (!cleanPhoneId || !cleanToken) {
      res.status(400).json({
        code: 'META_NOT_CONFIGURED',
        error: `WhatsApp sending isn't set up for ${cafeData.name || 'this café'} yet. Save its Phone Number ID and Permanent Access Token in Meta App Setup below.`
      });
      return;
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const campaignName = truncateText(String(body.campaignName || 'Café Offer').trim() || 'Café Offer', 80);
    const allowedTriggers = ['birthday', 'winback', 'regular', 'festival', 'verification'];
    const triggerType = allowedTriggers.includes(body.triggerType) ? body.triggerType : 'festival';
    const category = triggerType === 'verification' ? 'Utility' : 'Marketing';
    const unitCostInr = category === 'Marketing' ? 0.86 : 0.11;
    const recipients = Array.isArray(body.recipients) ? body.recipients : [];
    if (recipients.length === 0) {
      res.status(400).json({ error: 'No recipients provided.' });
      return;
    }
    if (recipients.length > 100) {
      res.status(400).json({ error: 'You can send up to 100 WhatsApp messages per batch.' });
      return;
    }

    const mode =
      body.mode === 'text' || body.mode === 'template'
        ? body.mode
        : cfg.defaultSendMode === 'text'
          ? 'text'
          : 'template';
    const templateName = String(body.templateName || cfg.defaultTemplateName || '').trim().toLowerCase();
    const templateLanguage = String(body.templateLanguage || cfg.defaultTemplateLanguage || 'en_US').trim();
    const templateParamMode =
      body.templateParamMode === 'none' || body.templateParamMode === 'single_body'
        ? body.templateParamMode
        : cfg.defaultTemplateParamMode === 'none'
          ? 'none'
          : 'single_body';

    if (mode === 'template' && !META_TEMPLATE_NAME_PATTERN.test(templateName)) {
      res.status(400).json({
        code: 'TEMPLATE_REQUIRED',
        error: `Set a valid approved Meta Template Name for ${cafeData.name || 'this café'} in Meta App Setup (or switch default mode to Free-form Text for 24h replies).`
      });
      return;
    }

    const cafeOwnerId = String(cafeData.ownerId || '').trim();
    const cafeOwnerEmail = String(cafeData.ownerEmail || '').trim().toLowerCase();
    const nowIso = new Date().toISOString();
    const couponTriggerType = triggerType === 'verification' ? 'welcome' : triggerType;

    const results = [];
    let sentCount = 0;
    let failedCount = 0;
    let skippedCount = 0;

    // Deduplicate recipients and validate ownership + opt-in on server
    const seen = new Set();
    const workItems = [];
    for (const r of recipients) {
      const customerId = String(r?.customerId || '').trim();
      const msgBody = truncateText(String(r?.body || '').trim(), 500);
      if (!ID_PATTERN.test(customerId) || !msgBody || seen.has(customerId)) {
        skippedCount += 1;
        continue;
      }
      seen.add(customerId);
      workItems.push({ customerId, msgBody });
    }

    // Load customers in parallel batches
    const CHUNK = 5;
    for (let i = 0; i < workItems.length; i += CHUNK) {
      const slice = workItems.slice(i, i + CHUNK);
      const snaps = await Promise.all(
        slice.map((item) => adminDb.collection('customers').doc(item.customerId).get())
      );

      await Promise.all(
        slice.map(async (item, idx) => {
          const snap = snaps[idx];
          if (!snap.exists) {
            skippedCount += 1;
            return;
          }
          const cust = snap.data() || {};
          if (
            String(cust.cafeId || '') !== cafeId ||
            String(cust.ownerEmail || '').trim().toLowerCase() !== cafeOwnerEmail ||
            String(cust.ownerId || '').trim() !== cafeOwnerId
          ) {
            skippedCount += 1;
            return;
          }
          if (category === 'Marketing' && cust.optedInWhatsApp !== true) {
            skippedCount += 1;
            return;
          }

          const sendRes = await sendViaMetaCloudApi({
            phoneNumberId: cleanPhoneId,
            accessToken: cleanToken,
            to: cust.phone,
            mode,
            textBody: item.msgBody,
            templateName,
            templateLanguage,
            templateParamMode
          });

          const batch = adminDb.batch();
          const msgRef = adminDb.collection('messages').doc();

          if (sendRes.ok) {
            sentCount += 1;
            batch.set(msgRef, {
              ownerId: cafeOwnerId,
              ownerEmail: cafeOwnerEmail,
              cafeId,
              customerId: item.customerId,
              customerName: truncateText(cust.name || 'Guest', 80),
              loyaltyId: String(cust.loyaltyId || '0000'),
              category,
              triggerType,
              costInr: unitCostInr,
              body: item.msgBody,
              createdAt: nowIso,
              deliveryStatus: 'sent',
              waMessageId: sendRes.waMessageId,
              sendMode: mode,
              templateName: mode === 'template' ? templateName : '',
              deliveryUpdatedAt: nowIso
            });

            if (category === 'Marketing') {
              batch.update(snap.ref, {
                activeOffer: item.msgBody,
                offerRedeemed: false
              });
              const couponRef = adminDb.collection('coupons').doc();
              batch.set(couponRef, {
                ownerId: cafeOwnerId,
                ownerEmail: cafeOwnerEmail,
                cafeId,
                customerId: item.customerId,
                customerName: truncateText(cust.name || 'Guest', 80),
                loyaltyId: String(cust.loyaltyId || '0000'),
                campaignName,
                triggerType: couponTriggerType,
                offerText: item.msgBody,
                discountValueInr: parseFlatDiscountInrServer(item.msgBody),
                msgCostInr: unitCostInr,
                status: 'issued',
                issuedAt: nowIso,
                redeemedAt: '',
                redeemedVisitId: '',
                redeemedBillInr: 0
              });
            }
            results.push({
              customerId: item.customerId,
              customerName: String(cust.name || 'Guest'),
              ok: true,
              waMessageId: sendRes.waMessageId
            });
          } else {
            failedCount += 1;
            batch.set(msgRef, {
              ownerId: cafeOwnerId,
              ownerEmail: cafeOwnerEmail,
              cafeId,
              customerId: item.customerId,
              customerName: truncateText(cust.name || 'Guest', 80),
              loyaltyId: String(cust.loyaltyId || '0000'),
              category,
              triggerType,
              costInr: 0,
              body: item.msgBody,
              createdAt: nowIso,
              deliveryStatus: 'failed',
              deliveryError: truncateText(sendRes.errorMessage, 300),
              sendMode: mode,
              templateName: mode === 'template' ? templateName : '',
              deliveryUpdatedAt: nowIso
            });
            results.push({
              customerId: item.customerId,
              customerName: String(cust.name || 'Guest'),
              ok: false,
              errorCode: sendRes.errorCode,
              error: sendRes.errorMessage
            });
          }

          await batch.commit();
        })
      );
    }

    res.json({
      ok: sentCount > 0 || failedCount === 0,
      sentCount,
      failedCount,
      skippedCount,
      estCostInr: Number((sentCount * unitCostInr).toFixed(2)),
      results: results.slice(0, 50)
    });
  } catch (err) {
    console.error('Failed to send WhatsApp campaign:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'Failed to send WhatsApp campaign.' });
  }
});

const distDir = path.join(__dirname, 'dist');
app.use(
  express.static(distDir, {
    index: false,
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html')) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      }
    }
  })
);

app.get('*', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.sendFile(path.join(distDir, 'index.html'));
});

app.listen(PORT, host, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});
