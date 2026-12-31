import { useState } from 'react';
import { CafeProfile, Customer } from './types';

interface AiChatWidgetProps {
  isAgencyAdmin: boolean;
  activeCafe: CafeProfile | null;
  cafes: CafeProfile[];
  customers: Customer[];
  getIdToken: () => Promise<string | null>;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
}

function extractCsvBlock(text: string): string | null {
  const match = text.match(/```csv\s*\n([\s\S]*?)```/i);
  return match ? match[1].trim() : null;
}

function downloadCsv(csvText: string, filename = 'sugar_rocktech_export.csv') {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function downloadCustomersExcel(exportList: Customer[], cafeName: string) {
  const XLSX = await import('xlsx');
  const rows = exportList.map((c) => ({
    Name: String(c.name || ''),
    Phone: String(c.phone || ''),
    DOB: String(c.dob || ''),
    LoyaltyID: String(c.loyaltyId || ''),
    Visits: Number(c.visits ?? 0),
    TotalSpentINR: Number(c.totalSpentInr ?? 0),
    LastVisit: String(c.lastVisitAt || '').slice(0, 10),
    CafeID: String(c.cafeId || ''),
  }));
  const ws = XLSX.utils.json_to_sheet(rows, {
    header: ['Name', 'Phone', 'DOB', 'LoyaltyID', 'Visits', 'TotalSpentINR', 'LastVisit', 'CafeID'],
  });
  // Force Phone, DOB, LoyaltyID, LastVisit as plain text so Excel/GridCraft never uses 4.5E+09 or ########
  const textCols = [1, 2, 3, 6];
  for (let r = 1; r <= rows.length; r++) {
    for (const c of textCols) {
      const addr = XLSX.utils.encode_cell({ r, c });
      if (ws[addr]) {
        ws[addr].t = 's';
        ws[addr].z = '@';
      }
    }
  }
  ws['!cols'] = [
    { wch: 22 }, // Name
    { wch: 16 }, // Phone
    { wch: 14 }, // DOB
    { wch: 12 }, // LoyaltyID
    { wch: 9 },  // Visits
    { wch: 15 }, // TotalSpentINR
    { wch: 14 }, // LastVisit
    { wch: 22 }, // CafeID
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Customers');
  const safeName = (cafeName || 'customers').replace(/[^a-z0-9]+/gi, '_').toLowerCase();
  XLSX.writeFile(wb, `${safeName}_customers.xlsx`);
}

export default function AiChatWidget({
  isAgencyAdmin,
  activeCafe,
  cafes,
  customers,
  getIdToken,
}: AiChatWidgetProps) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [creditsUsed, setCreditsUsed] = useState<number>(
    Number((activeCafe as (CafeProfile & { aiCreditsUsed?: number }) | null)?.aiCreditsUsed || 0)
  );
  const creditsLimit = 50;

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      text: isAgencyAdmin
        ? 'Hi! I am your Sugar RockTech All-Rounder AI. Ask me to format data into Excel/CSV, guide you through the dashboard, or draft campaigns.'
        : `Hi! I am your Café AI Helper for ${activeCafe?.name || 'your café'}. I can write WhatsApp campaign messages (up to 50 credits) and guide you around the website. (Image generation is not enabled.)`,
    },
  ]);

  const quickPrompts = isAgencyAdmin
    ? [
        'Make an Excel/CSV of my top customers',
        'How do I compare all cafés?',
        'How do I onboard a new café owner?',
      ]
    : [
        'Write a weekend win-back WhatsApp message',
        'Write a Diwali offer message',
        'How do I launch a campaign?',
      ];

  function buildContextSummary(): string {
    if (isAgencyAdmin) {
      const cafeLines = cafes
        .slice(0, 15)
        .map((c) => `${c.name} (${c.city || 'India'}, owner: ${c.ownerEmail})`)
        .join('; ');
      const custSample = customers
        .slice(0, 20)
        .map(
          (c) =>
            `${c.name} | visits:${c.visits} | spend:₹${c.totalSpentInr} | card:${c.loyaltyId}`
        )
        .join('\n');
      return `Role: Admin / Manager\nCafes (${cafes.length}): ${cafeLines}\nSample Customers (${customers.length} total):\n${custSample}`;
    }
    return `Role: Cafe Owner\nActive Cafe: ${activeCafe?.name || 'Cafe'} (${activeCafe?.city || ''})\nTotal Customers: ${customers.length}`;
  }

  async function sendMessage(textToSend?: string) {
    const text = (textToSend ?? input).trim();
    if (!text || busy) return;

    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text,
    };
    setMessages((prev) => [...prev, userMsg]);
    if (!textToSend) setInput('');
    setBusy(true);

    try {
      const token = await getIdToken();
      const res = await fetch('/api/ai-chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          message: text,
          cafeId: activeCafe?.id || '',
          contextSummary: buildContextSummary(),
        }),
      });
      const data = await res.json();
      if (typeof data.creditsUsed === 'number') {
        setCreditsUsed(data.creditsUsed);
      }
      const replyText = res.ok
        ? data.reply || 'Done.'
        : data.error || 'Could not get a response from AI.';
      setMessages((prev) => [
        ...prev,
        {
          id: `a_${Date.now()}`,
          role: 'assistant',
          text: replyText,
        },
      ]);
    } catch {
      setMessages((prev) => [
        ...prev,
        {
          id: `e_${Date.now()}`,
          role: 'assistant',
          text: 'Network error while reaching AI helper. Please try again.',
        },
      ]);
    } finally {
      setBusy(false);
    }
  }

  const remaining = Math.max(0, creditsLimit - creditsUsed);

  return (
    <div className="ai-chat-root">
      {open && (
        <div className="ai-chat-panel" role="dialog" aria-label="AI Assistant">
          <div className="ai-chat-header">
            <div>
              <div className="ai-chat-title">
                {isAgencyAdmin ? 'Agency All-Rounder AI' : 'Café Campaign & Guide AI'}
              </div>
              <div className="ai-chat-subtitle">
                {isAgencyAdmin
                  ? 'Excel/CSV Maker • Website Guide • Strategy'
                  : `${remaining}/${creditsLimit} message credits left`}
              </div>
            </div>
            <button
              type="button"
              className="ai-chat-close"
              onClick={() => setOpen(false)}
              aria-label="Close AI chat"
            >
              ✕
            </button>
          </div>

          <div className="ai-chat-messages">
            {messages.map((m) => {
              const csv = m.role === 'assistant' ? extractCsvBlock(m.text) : null;
              return (
                <div key={m.id} className={`ai-chat-bubble ${m.role}`}>
                  <div style={{ whiteSpace: 'pre-wrap' }}>{m.text}</div>
                  {csv && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{ marginTop: '8px' }}
                      onClick={() => downloadCsv(csv)}
                    >
                      ⬇ Download Excel (.csv)
                    </button>
                  )}
                </div>
              );
            })}
            {busy && <div className="ai-chat-bubble assistant">Thinking...</div>}
          </div>

          <div className="ai-chat-chips">
            <button
              type="button"
              className="ai-chat-chip"
              onClick={() => {
                const exportList =
                  !isAgencyAdmin && activeCafe?.id
                    ? customers.filter((c) => c.cafeId === activeCafe.id)
                    : customers;
                void downloadCustomersExcel(exportList, activeCafe?.name || 'customers');
              }}
            >
              ⬇ Export Customers (.xlsx)
            </button>
            {quickPrompts.map((q) => (
              <button
                key={q}
                type="button"
                className="ai-chat-chip"
                disabled={busy}
                onClick={() => void sendMessage(q)}
              >
                {q}
              </button>
            ))}
          </div>

          <form
            className="ai-chat-input-row"
            onSubmit={(e) => {
              e.preventDefault();
              void sendMessage();
            }}
          >
            <input
              type="text"
              className="ai-chat-input"
              placeholder={
                isAgencyAdmin
                  ? 'Ask for Excel/CSV, website help, or ideas...'
                  : 'Ask for a campaign message or website help...'
              }
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={busy}
            />
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !input.trim()}>
              Send
            </button>
          </form>
        </div>
      )}

      <button
        type="button"
        className="ai-chat-fab"
        onClick={() => setOpen((v) => !v)}
        aria-label="Open AI Assistant"
      >
        ✨ {isAgencyAdmin ? 'Agency AI' : 'AI Helper'}
      </button>
    </div>
  );
}
