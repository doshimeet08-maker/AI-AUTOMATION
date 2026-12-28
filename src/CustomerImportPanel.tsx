import { useState } from 'react';
import { collection, doc, writeBatch } from 'firebase/firestore';
import { db } from './firebase';
import { CafeProfile, Customer } from './types';

interface CustomerImportPanelProps {
  activeCafe: CafeProfile;
  existingCustomers: Customer[];
  isAgencyAdmin: boolean;
  onSuccess: (msg: string) => void;
  onError: (msg: string) => void;
}

interface ParsedImportRow {
  rowNum: number;
  name: string;
  phone: string;
  dob: string;
  loyaltyId: string;
  visits: number;
  totalSpentInr: number;
  status: 'ready' | 'duplicate' | 'invalid';
  reason?: string;
}

function cleanPhone(raw: unknown): string {
  let s = String(raw ?? '').trim();
  // Remove leading formula wrapper ="..." if present
  s = s.replace(/^="?/, '').replace(/"?$/, '');
  const digits = s.replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) {
    return digits.slice(2);
  }
  if (digits.length > 10 && digits.startsWith('0')) {
    return digits.slice(-10);
  }
  return digits;
}

function normalizeDob(raw: unknown): string {
  if (raw === null || raw === undefined || raw === '') return '2000-01-01';
  if (typeof raw === 'number' && raw > 1000 && raw < 80000) {
    // Excel serial date
    const utcDays = Math.floor(raw - 25569);
    const d = new Date(utcDays * 86400 * 1000);
    if (!Number.isNaN(d.getTime())) {
      return d.toISOString().slice(0, 10);
    }
  }
  let s = String(raw).trim().replace(/^="?/, '').replace(/"?$/, '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return s.slice(0, 10);
  // DD/MM/YYYY or DD-MM-YYYY
  const m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (m) {
    const dd = m[1].padStart(2, '0');
    const mm = m[2].padStart(2, '0');
    const yyyy = m[3];
    if (Number(mm) >= 1 && Number(mm) <= 12 && Number(dd) >= 1 && Number(dd) <= 31) {
      return `${yyyy}-${mm}-${dd}`;
    }
  }
  return '2000-01-01';
}

function pickField(obj: Record<string, unknown>, aliases: string[]): unknown {
  const entries = Object.entries(obj);
  for (const alias of aliases) {
    const found = entries.find(
      ([k]) => k.toLowerCase().replace(/[^a-z0-9]/g, '') === alias
    );
    if (found && found[1] !== undefined && String(found[1]).trim() !== '') {
      return found[1];
    }
  }
  return '';
}

function generateUniqueCardId(used: Set<string>): string {
  let id = '';
  let attempts = 0;
  do {
    id = String(Math.floor(1000 + Math.random() * 9000));
    attempts++;
  } while (used.has(id) && attempts < 2000);
  used.add(id);
  return id;
}

export default function CustomerImportPanel({
  activeCafe,
  existingCustomers,
  isAgencyAdmin,
  onSuccess,
  onError,
}: CustomerImportPanelProps) {
  const [mode, setMode] = useState<'none' | 'manual' | 'import'>('none');

  // Manual entry state
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [dob, setDob] = useState('2000-01-01');
  const [cardId, setCardId] = useState('');
  const [billInr, setBillInr] = useState('0');
  const [optIn, setOptIn] = useState(true);
  const [saving, setSaving] = useState(false);

  // Import state
  const [parsedRows, setParsedRows] = useState<ParsedImportRow[]>([]);
  const [fileName, setFileName] = useState('');
  const [importing, setImporting] = useState(false);

  async function downloadTemplate() {
    const XLSX = await import('xlsx');
    const sample = [
      {
        Name: 'Riya Sharma',
        Phone: '9876543210',
        DOB: '1998-05-14',
        LoyaltyID: '',
        Visits: 1,
        TotalSpentINR: 450,
      },
      {
        Name: 'Arjun Patel',
        Phone: '9820012345',
        DOB: '1995-11-22',
        LoyaltyID: '',
        Visits: 1,
        TotalSpentINR: 750,
      },
    ];
    const ws = XLSX.utils.json_to_sheet(sample, {
      header: ['Name', 'Phone', 'DOB', 'LoyaltyID', 'Visits', 'TotalSpentINR'],
    });
    for (let r = 1; r <= sample.length; r++) {
      for (const c of [1, 2, 3]) {
        const addr = XLSX.utils.encode_cell({ r, c });
        if (ws[addr]) {
          ws[addr].t = 's';
          ws[addr].z = '@';
        }
      }
    }
    ws['!cols'] = [
      { wch: 20 },
      { wch: 15 },
      { wch: 14 },
      { wch: 12 },
      { wch: 9 },
      { wch: 15 },
    ];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Customers');
    XLSX.writeFile(wb, 'sugar_rocktech_customer_template.xlsx');
  }

  async function handleFileSelect(file: File | null) {
    if (!file) return;
    setFileName(file.name);
    try {
      const XLSX = await import('xlsx');
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const sheetName = wb.SheetNames[0];
      if (!sheetName) {
        onError('No sheet found in this file.');
        return;
      }
      const ws = wb.Sheets[sheetName];
      const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, {
        defval: '',
      });

      const existingPhones = new Set(existingCustomers.map((c) => c.phone));
      const seenPhones = new Set<string>();
      const usedCards = new Set(existingCustomers.map((c) => c.loyaltyId));

      const rows: ParsedImportRow[] = rawRows.map((row, idx) => {
        const rawName = String(
          pickField(row, ['name', 'customername', 'customer', 'fullname', 'guest']) || ''
        )
          .trim()
          .slice(0, 80);
        const ph = cleanPhone(
          pickField(row, ['phone', 'mobile', 'mobilenumber', 'phonenumber', 'whatsapp', 'contact', 'number'])
        );
        const dobVal = normalizeDob(
          pickField(row, ['dob', 'birthdate', 'dateofbirth', 'birthday'])
        );
        const rawCard = String(
          pickField(row, ['loyaltyid', 'cardid', 'card', 'id']) || ''
        )
          .trim()
          .replace(/^="?/, '')
          .replace(/"?$/, '');
        const rawVisits = Number(pickField(row, ['visits', 'visitcount', 'totalvisits']) || 1);
        const visits = isAgencyAdmin
          ? Math.max(1, Math.min(100000, Math.floor(rawVisits) || 1))
          : 1;
        const rawSpend = Number(
          pickField(row, ['totalspent', 'totalspentinr', 'spend', 'bill', 'amount', 'totalspend']) || 0
        );
        const totalSpentInr = Math.max(0, Math.min(1000000, Number.isFinite(rawSpend) ? rawSpend : 0));

        if (!rawName) {
          return {
            rowNum: idx + 2,
            name: '(empty)',
            phone: ph,
            dob: dobVal,
            loyaltyId: '',
            visits,
            totalSpentInr,
            status: 'invalid',
            reason: 'Missing name',
          };
        }
        if (!/^[0-9]{10}$/.test(ph)) {
          return {
            rowNum: idx + 2,
            name: rawName,
            phone: ph || '(invalid)',
            dob: dobVal,
            loyaltyId: '',
            visits,
            totalSpentInr,
            status: 'invalid',
            reason: 'Phone must be 10 digits',
          };
        }
        if (existingPhones.has(ph) || seenPhones.has(ph)) {
          return {
            rowNum: idx + 2,
            name: rawName,
            phone: ph,
            dob: dobVal,
            loyaltyId: '',
            visits,
            totalSpentInr,
            status: 'duplicate',
            reason: existingPhones.has(ph) ? 'Already in café' : 'Duplicate in file',
          };
        }
        seenPhones.add(ph);
        let lid = /^[0-9]{4}$/.test(rawCard) && !usedCards.has(rawCard) ? rawCard : '';
        if (lid) {
          usedCards.add(lid);
        } else {
          lid = generateUniqueCardId(usedCards);
        }

        return {
          rowNum: idx + 2,
          name: rawName,
          phone: ph,
          dob: dobVal,
          loyaltyId: lid,
          visits,
          totalSpentInr,
          status: 'ready',
        };
      });

      setParsedRows(rows);
    } catch {
      onError('Could not read file. Please upload a valid .xlsx, .xls, or .csv file.');
    }
  }

  async function handleConfirmImport() {
    const readyRows = parsedRows.filter((r) => r.status === 'ready');
    if (readyRows.length === 0) {
      onError('No valid new customers to import.');
      return;
    }
    setImporting(true);
    try {
      const nowIso = new Date().toISOString();
      const CHUNK = 200; // 2 writes per row -> 400 writes per batch (< 500 Firestore limit)
      for (let i = 0; i < readyRows.length; i += CHUNK) {
        const slice = readyRows.slice(i, i + CHUNK);
        const batch = writeBatch(db);
        for (const r of slice) {
          const docRef = doc(collection(db, 'customers'));
          const visitRef = doc(collection(db, 'visits'));
          const payload: Omit<Customer, 'id'> = {
            ownerId: activeCafe.ownerId,
            ownerEmail: activeCafe.ownerEmail,
            cafeId: activeCafe.id,
            loyaltyId: r.loyaltyId,
            name: r.name,
            phone: r.phone,
            dob: r.dob,
            cardType: 'physical',
            visits: r.visits,
            totalSpentInr: r.totalSpentInr,
            lastVisitAt: nowIso,
            pendingCheckIn: false,
            activeOffer: 'Welcome back! Show your card on your next visit.',
            offerRedeemed: false,
            optedInWhatsApp: true,
            createdAt: nowIso,
          };
          batch.set(docRef, payload);
          batch.set(visitRef, {
            ownerId: activeCafe.ownerId,
            ownerEmail: activeCafe.ownerEmail,
            cafeId: activeCafe.id,
            customerId: docRef.id,
            customerName: r.name,
            loyaltyId: r.loyaltyId,
            grossAmountInr: r.totalSpentInr,
            discountAmountInr: 0,
            netAmountInr: r.totalSpentInr,
            couponId: '',
            isFirstVisit: true,
            visitedAt: nowIso,
            createdAt: nowIso,
          });
        }
        await batch.commit();
      }
      setParsedRows([]);
      setFileName('');
      setMode('none');
      onSuccess(`Imported ${readyRows.length} customer${readyRows.length === 1 ? '' : 's'} into ${activeCafe.name}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Import failed. Please check file values and try again.');
    } finally {
      setImporting(false);
    }
  }

  async function handleManualSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleanName = name.trim().slice(0, 80);
    const ph = cleanPhone(phone);
    if (!cleanName) {
      onError('Enter customer name.');
      return;
    }
    if (!/^[0-9]{10}$/.test(ph)) {
      onError('Enter a valid 10-digit mobile number.');
      return;
    }
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dob)) {
      onError('Select a valid date of birth.');
      return;
    }
    if (existingCustomers.some((c) => c.phone === ph)) {
      onError(`A customer with phone ${ph} is already registered in ${activeCafe.name}.`);
      return;
    }
    const usedCards = new Set(existingCustomers.map((c) => c.loyaltyId));
    let lid = cardId.trim();
    if (lid) {
      if (!/^[0-9]{4}$/.test(lid)) {
        onError('Card ID must be 4 digits (or leave blank to auto-generate).');
        return;
      }
      if (usedCards.has(lid)) {
        onError(`Card ID #${lid} is already used in ${activeCafe.name}.`);
        return;
      }
    } else {
      lid = generateUniqueCardId(usedCards);
    }
    const spend = Math.max(0, Math.min(1000000, Number(billInr) || 0));

    setSaving(true);
    try {
      const nowIso = new Date().toISOString();
      const docRef = doc(collection(db, 'customers'));
      const visitRef = doc(collection(db, 'visits'));
      const batch = writeBatch(db);
      const payload: Omit<Customer, 'id'> = {
        ownerId: activeCafe.ownerId,
        ownerEmail: activeCafe.ownerEmail,
        cafeId: activeCafe.id,
        loyaltyId: lid,
        name: cleanName,
        phone: ph,
        dob,
        cardType: 'physical',
        visits: 1,
        totalSpentInr: spend,
        lastVisitAt: nowIso,
        pendingCheckIn: false,
        activeOffer: 'Welcome back! Show your card on your next visit.',
        offerRedeemed: false,
        optedInWhatsApp: optIn,
        createdAt: nowIso,
      };
      batch.set(docRef, payload);
      batch.set(visitRef, {
        ownerId: activeCafe.ownerId,
        ownerEmail: activeCafe.ownerEmail,
        cafeId: activeCafe.id,
        customerId: docRef.id,
        customerName: cleanName,
        loyaltyId: lid,
        grossAmountInr: spend,
        discountAmountInr: 0,
        netAmountInr: spend,
        couponId: '',
        isFirstVisit: true,
        visitedAt: nowIso,
        createdAt: nowIso,
      });
      await batch.commit();
      setName('');
      setPhone('');
      setDob('2000-01-01');
      setCardId('');
      setBillInr('0');
      setMode('none');
      onSuccess(`Added ${cleanName} (Card #${lid}) to ${activeCafe.name}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to save customer.');
    } finally {
      setSaving(false);
    }
  }

  const readyCount = parsedRows.filter((r) => r.status === 'ready').length;
  const dupCount = parsedRows.filter((r) => r.status === 'duplicate').length;
  const invCount = parsedRows.filter((r) => r.status === 'invalid').length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
        <button
          type="button"
          className={`btn btn-sm ${mode === 'manual' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => setMode((m) => (m === 'manual' ? 'none' : 'manual'))}
        >
          + Manual Entry
        </button>
        <button
          type="button"
          className={`btn btn-sm ${mode === 'import' ? 'btn-primary' : 'btn-secondary'}`}
          onClick={() => setMode((m) => (m === 'import' ? 'none' : 'import'))}
        >
          ⬆ Import Data (.xlsx / .csv)
        </button>
      </div>

      {mode === 'manual' && (
        <form
          className="card"
          onSubmit={handleManualSubmit}
          style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h3 style={{ margin: 0, fontSize: '0.98rem' }}>Manual Customer Entry</h3>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setMode('none')}>
              Close
            </button>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.8rem' }}>
              Full Name *
              <input type="text" required value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Riya Sharma" />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.8rem' }}>
              10-Digit Mobile Number *
              <input type="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="9876543210" />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.8rem' }}>
              Date of Birth *
              <input type="date" required value={dob} onChange={(e) => setDob(e.target.value)} />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.8rem' }}>
              4-Digit Card ID (optional)
              <input type="text" maxLength={4} value={cardId} onChange={(e) => setCardId(e.target.value.replace(/\D/g, ''))} placeholder="Auto if blank" />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.8rem' }}>
              First Bill (₹)
              <input type="number" min={0} max={1000000} value={billInr} onChange={(e) => setBillInr(e.target.value)} />
            </label>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', cursor: 'pointer' }}>
              <input type="checkbox" checked={optIn} onChange={(e) => setOptIn(e.target.checked)} />
              Opted in for WhatsApp offers
            </label>
            <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
              {saving ? 'Saving...' : 'Save Customer'}
            </button>
          </div>
        </form>
      )}

      {mode === 'import' && (
        <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <div>
              <h3 style={{ margin: 0, fontSize: '0.98rem' }}>Import Customers from Excel / CSV</h3>
              <p className="muted" style={{ margin: '2px 0 0', fontSize: '0.78rem' }}>
                Columns supported: <strong>Name</strong>, <strong>Phone</strong> (10 digits), <strong>DOB</strong> (YYYY-MM-DD or DD/MM/YYYY), <strong>LoyaltyID</strong>, <strong>TotalSpentINR</strong>.
              </p>
            </div>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void downloadTemplate()}>
                ⬇ Sample Template (.xlsx)
              </button>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setMode('none')}>
                Close
              </button>
            </div>
          </div>

          <input
            type="file"
            accept=".xlsx,.xls,.csv"
            onChange={(e) => void handleFileSelect(e.target.files?.[0] || null)}
          />

          {parsedRows.length > 0 && (
            <>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'center', fontSize: '0.82rem' }}>
                <span><strong>{fileName}</strong>:</span>
                <span className="badge badge-accent">{readyCount} ready to import</span>
                {dupCount > 0 && <span className="muted">{dupCount} duplicate (skipped)</span>}
                {invCount > 0 && <span style={{ color: '#f87171' }}>{invCount} invalid (skipped)</span>}
              </div>

              <div className="table-wrap" style={{ maxHeight: '240px', overflowY: 'auto' }}>
                <table>
                  <thead>
                    <tr>
                      <th>Row</th>
                      <th>Name</th>
                      <th>Phone</th>
                      <th>DOB</th>
                      <th>Card ID</th>
                      <th>Spend (₹)</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsedRows.slice(0, 50).map((r) => (
                      <tr key={`${r.rowNum}-${r.phone}`}>
                        <td className="tabular">{r.rowNum}</td>
                        <td>{r.name}</td>
                        <td className="tabular">{r.phone}</td>
                        <td className="tabular">{r.dob}</td>
                        <td className="tabular">{r.loyaltyId ? `#${r.loyaltyId}` : '—'}</td>
                        <td className="tabular">₹{r.totalSpentInr.toLocaleString('en-IN')}</td>
                        <td style={{ fontSize: '0.76rem' }}>
                          {r.status === 'ready' ? '✅ Ready' : `⚠️ ${r.reason}`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setParsedRows([]);
                    setFileName('');
                  }}
                >
                  Clear
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={importing || readyCount === 0}
                  onClick={() => void handleConfirmImport()}
                >
                  {importing ? 'Importing...' : `Import ${readyCount} Customer${readyCount === 1 ? '' : 's'}`}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
