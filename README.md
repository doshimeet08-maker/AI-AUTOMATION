# Sugar RockTech — Cafe Loyalty & WhatsApp Automation

Multi-tenant Agency & Cafe Loyalty platform built on Google Cloud Run, Firebase Auth, Firestore, and a Python statistical analytics microservice.

## Live Services
- **Web App:** https://sugarrocktech.cloud.run
- **Python Analytics Engine:** `python-analytics/` (Cloud Run `python313`, FastAPI + Pandas/NumPy)

## Architecture
- **Agency Portal (`src/App.tsx`):** Agency Admin (`doshimeet08@gmail.com`) creates cafe owner accounts, manages account status (`pilot` / `active` / `paused`), inspects customer records, and runs A–F analytics.
- **Cafe Owner Portal (`src/App.tsx`, `src/CafeHomeCharts.tsx`):** Sidebar workspace (`Home`, `Reception Register`, `Campaigns`, `Customer Data`, `Advanced Analysis`, `Referral Program`, `Payment`) with Quick Access actions, 2×2 real-data charts, zero-QR counter registration, and AI WhatsApp campaigns.
- **Backend Proxy (`server.js`):** Serves the production Vite React bundle, verifies Firebase Auth ID tokens and tenant ownership against Firestore (`brewloop-db`), and forwards authoritative data to the Python service.
- **Database & Security (`firestore.rules`, `firebase-blueprint.json`):** Multi-tenant Firestore rules isolating `cafes`, `customers`, `messages`, `visits`, and `coupons` per cafe account and Agency Admin.

## Local Development
```bash
npm install
npm run build
npm start
```
