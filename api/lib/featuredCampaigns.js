// Fast "Aktuelle kampanjer"-blokk (Trumf + SAS) som legges i alle varsler (e-post + Telegram).
// Kilde: api/data/featured-campaigns.json. Utløpte kampanjer filtreres bort automatisk.
// Sendes KUN hvis env FEATURED_BLOCK_ENABLED=true (standard: av).
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FILE = process.env.FEATURED_CAMPAIGNS_FILE || path.join(__dirname, '..', 'data', 'featured-campaigns.json');
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function isEnabled() {
  return process.env.FEATURED_BLOCK_ENABLED === 'true';
}

export function loadActive(now = new Date(), max = 6) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return []; }
  const items = Array.isArray(raw?.items) ? raw.items : [];
  const today = now.toISOString().slice(0, 10);
  return items
    .filter((i) => i && i.title && i.program && i.active !== false)
    .filter((i) => !i.validFrom || i.validFrom <= today)
    .filter((i) => !i.validUntil || i.validUntil >= today)
    .slice(0, max);
}

const PROG = { trumf: 'Trumf', sas: 'SAS EuroBonus' };
const untilTxt = (i) => (i.validUntil ? ` (til ${i.validUntil.slice(8, 10)}.${i.validUntil.slice(5, 7)}.)` : '');

export function telegramBlock(now = new Date()) {
  if (!isEnabled()) return '';
  const items = loadActive(now);
  if (!items.length) return '';
  const lines = items.map((i) => {
    const t = `${esc(i.title)}${i.detail ? ': ' + esc(i.detail) : ''}${untilTxt(i)}`;
    return `• ${i.url ? `<a href="${esc(i.url)}">${t}</a>` : t} <i>(${PROG[i.program] || esc(i.program)})</i>`;
  });
  return `\n\n📌 <b>Aktuelle Trumf- og SAS-kampanjer</b>\n${lines.join('\n')}`;
}

export function emailBlock(now = new Date()) {
  if (!isEnabled()) return '';
  const items = loadActive(now);
  if (!items.length) return '';
  const rows = items.map((i) => {
    const t = `<b>${esc(i.title)}</b>${i.detail ? ' – ' + esc(i.detail) : ''}${esc(untilTxt(i))}`;
    return `<li style="margin:6px 0;">${i.url ? `<a href="${esc(i.url)}" style="color:#0F2340;">${t}</a>` : t} <span style="color:#6b7280;font-size:12px;">${PROG[i.program] || esc(i.program)}</span></li>`;
  }).join('');
  return `<div style="background:#F1F5F9;border-radius:10px;padding:14px 18px;margin:20px 0;font-family:Arial,sans-serif;"><div style="font-weight:700;color:#0F2340;margin-bottom:6px;">📌 Aktuelle Trumf- og SAS-kampanjer</div><ul style="margin:0;padding-left:18px;font-size:14px;color:#111;">${rows}</ul></div>`;
}
