#!/usr/bin/env bash
# 917: Fast "Aktuelle Trumf- og SAS-kampanjer"-blokk i alle varsler (e-post + Telegram)
# Kjør fra rotmappen til bonusvarsel-repoet:  bash scripts/917_featured_campaigns_block.sh
set -euo pipefail
[ -f api/server.js ] || { echo "❌ Kjør fra repo-roten (der api/server.js ligger)"; exit 1; }
mkdir -p api/data api/lib

cat > api/lib/featuredCampaigns.js <<'JS_EOF'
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
JS_EOF

[ -f api/data/featured-campaigns.json ] || cat > api/data/featured-campaigns.json <<'JSON_EOF'
{
  "_comment": "Oppdateres fra Grok-mailene (Bonusvarselhub). verified=false til de er sjekket mot Trumf/SAS. Utløpte filtreres bort via validUntil.",
  "updated": "2026-11-23",
  "items": [
    { "program": "trumf", "title": "Trippel-Trumf", "detail": "3 % bonus hos KIWI, SPAR, MENY og Joker", "validFrom": "2026-12-03", "validUntil": "2026-12-03", "verified": false },
    { "program": "trumf", "title": "Gigaboks", "detail": "25 % Trumf-bonus", "validUntil": "2026-11-28", "verified": false },
    { "program": "trumf", "title": "Esso bilvask", "detail": "5 % Trumf-bonus", "validUntil": "2026-11-30", "verified": false },
    { "program": "trumf", "title": "Fjordkraft", "detail": "750 Trumf-poeng", "validUntil": "2026-12-06", "verified": false },
    { "program": "trumf", "title": "Bad.no", "detail": "5 % Trumf-bonus", "validUntil": "2026-12-13", "verified": false },
    { "program": "sas", "title": "SAS Online Shopping", "detail": "20 % nivåpoeng", "validUntil": "2026-12-30", "verified": false }
  ]
}
JSON_EOF

python3 - <<'PY_EOF'
p='api/server.js'; s=open(p).read()
if 'featuredCampaigns' in s:
    print('ℹ️ server.js er allerede patchet – hopper over')
else:
    imp="import * as telegramDeviceStore from './lib/telegramDeviceStore.js';"
    assert imp in s, 'fant ikke import-linjen'
    s=s.replace(imp, imp+"\nimport * as featuredCampaigns from './lib/featuredCampaigns.js';",1)
    s=s.replace("${BV_TG_REMINDER}","${BV_TG_REMINDER}${featuredCampaigns.telegramBlock()}")
    s=s.replace("${BV_EMAIL_REMINDER}","${BV_EMAIL_REMINDER}${featuredCampaigns.emailBlock()}")
    open(p,'w').write(s); print('✅ server.js patchet')
PY_EOF

node --check api/server.js && echo "✅ Syntaks OK"
(cd api && FEATURED_BLOCK_ENABLED=true node -e "import('./lib/featuredCampaigns.js').then(m=>console.log(m.telegramBlock()||'(ingen aktive kampanjer)'))")
echo
echo "Ferdig. Blokken er AV til du setter FEATURED_BLOCK_ENABLED=true på Railway."
echo "Neste: git add api && git commit -m 'Featured campaigns block' && git push"
