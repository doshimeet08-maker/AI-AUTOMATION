# BrewLoop Agency — Cafe Loyalty & WhatsApp Automation

Multi-tenant Agency & Cafe Loyalty platform built on Google Cloud Run, Firebase Auth, Firestore, and a Python statistical analytics microservice.

## Live Services
- **Web App:** https://brewloop-cafe.cloud.run
- **Python Analytics Engine:** `python-analytics/` (Cloud Run `python313`)

## Architecture
- **Agency Portal (`src/App.tsx`):** Agency Admin (`doshimeet08@gmail.com`) creates cafe owner accounts, manages account status (`pilot` / `active` / `paused`), inspects customer records, and runs Python analytics.
- **Cafe Owner / Reception Desk (`src/App.tsx`):** Zero-QR counter registration with 4-digit Physical Card IDs, WhatsApp numbers, birthdates, repeat visit logging, and AI WhatsApp campaign triggers.
- **Backend Proxy (`server.js`):** Serves the production Vite React bundle and verifies Firebase Auth ID tokens before forwarding analytics requests to the Python service.
- **Database & Security (`firestore.rules`, `firebase-blueprint.json`):** Multi-tenant Firestore rules isolating `cafes`, `customers`, and `messages` per cafe account and Agency Admin.

## Local Development
```bash
npm install
npm run build
npm start
```
