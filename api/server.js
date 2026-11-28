
import dotenv from 'dotenv';
dotenv.config();

if (process.env.BREVO_API_KEY) {
  console.log('✅ Brevo klar');
}

import express from "express";
import cors from "cors";
import fetch from "node-fetch";
import * as cheerio from "cheerio";
import * as sentKeysStore from './lib/sentKeysStore.js';
import * as deviceFavoritesStore from './lib/deviceFavoritesStore.js';
import * as entitlementStore from './lib/entitlementStore.js';
// FAV_LOCK_V1
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { handleStripeWebhook } from './lib/stripeWebhook.js';
import { handleGetMe } from './lib/meHandler.js';
import * as telegramLinkStore from './lib/telegramLinkStore.js';
import * as telegramDeviceStore from './lib/telegramDeviceStore.js';
import * as featuredCampaigns from './lib/featuredCampaigns.js';
import { initMonitor, startMonitor, runMonitorCheck, monitorStatus } from './lib/monitor.js';


// ── E-post sending via Brevo (byttet fra SendGrid pga. utløpt trial) ─────────
async function sendEmail(to, subject, html) {
  if (!process.env.BREVO_API_KEY || !process.env.BREVO_FROM) {
    console.warn('Brevo ikke konfigurert');
    return false;
  }
  try {
    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': process.env.BREVO_API_KEY,
        'Content-Type': 'application/json',
        'accept': 'application/json',
      },
      body: JSON.stringify({
        sender: { email: process.env.BREVO_FROM, name: 'Bonusvarsel' },
        to: [{ email: to }],
        subject,
        htmlContent: html,
      }),
    });

    if (!response.ok) {
      const errorBody = await response.text();
      console.error('Brevo feil DETALJER:', errorBody);
      return false;
    }

    console.log(`E-post sendt til ${to}`);
    return true;
  } catch (e) {
    console.error('Brevo feil:', String(e));
    return false;
  }
}

// ── Telegram sending ─────────────────────────────────────────────────────────
const TG_BOT_TOKEN = process.env.TG_BOT_TOKEN || '';
const TG_CHAT_ID = process.env.TG_CHAT_ID || '';

async function sendTelegram(message, chatId = TG_CHAT_ID) {
  if (!TG_BOT_TOKEN || !chatId) {
    console.warn('Telegram ikke konfigurert (mangler bot-token eller chat_id)');
    return false;
  }
  try {
    const url = `https://api.telegram.org/bot${TG_BOT_TOKEN}/sendMessage`;
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text: message,
        parse_mode: 'HTML',
      }),
    });
    const data = await r.json();
    if (!data.ok) console.error('Telegram API avviste meldingen:', data);
    return data.ok;
  } catch (e) {
    console.error('Telegram feil:', e);
    return false;
  }
}

// ── Portal-hjelpefunksjoner (script 28) ──────────────────────────────────────
const SAS_BASE   = "https://onlineshopping.flysas.com/nb-NO/butikk/";
const SAS_HOME   = "https://onlineshopping.flysas.com/nb-NO";
const TRUMF_HOME = "https://trumfnetthandel.no";

function bvOfferLink(c) {
  if (c.source === 'trumf') return TRUMF_HOME;
  return SAS_HOME;
}
function bvPortalLabel(c) {
  return c.source === 'trumf' ? 'Trumf Netthandel' : 'SAS Online Shopping';
}
function bvPortalColor(c) {
  return c.source === 'trumf' ? '#1F7A4D' : '#0F2340';
}
function bvPointsText(c) { // [30] points-text
  const nok = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  if (c.source === 'trumf') {
    const m = Number(c.multiplier);
    return m > 0 ? 'opptil ' + String(m).replace('.', ',') + ' % Trumf-bonus nå' : 'ekstra Trumf-bonus nå';
  }
  if (c.source === 'sas') {
    const r = c.raw || {};
    const camp = Number(r.points_campaign);
    const ends = r.campaign_ends_date ? ' (til ' + String(r.campaign_ends_date).replace(/[^0-9.]/g, '') + ')' : '';
    if (camp > 0 && r.commission_type === 'fixed')    return nok(camp) + ' EuroBonus-poeng fast' + ends;
    if (camp > 0 && r.commission_type === 'variable') return nok(camp) + ' EuroBonus-poeng per 100 kr' + ends;
    return 'ekstra EuroBonus-poeng nå';
  }
  return 'kampanje nå';
}
function bvOfferCard(c) {
  const link  = bvOfferLink(c);
  const label = bvPortalLabel(c);
  const color = bvPortalColor(c);
  const pts   = bvPointsText(c);
  return `<div style="background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:20px 24px;margin:12px 0;font-family:Arial,sans-serif;">
  <div style="display:inline-block;background:${color};color:#fff;font-size:11px;font-weight:700;padding:3px 10px;border-radius:20px;margin-bottom:10px;letter-spacing:.5px;">${label.toUpperCase()}</div>
  <div style="font-size:17px;font-weight:700;color:#111;">${c.title}</div>
  ${pts ? `<div style="color:#555;font-size:14px;margin-top:4px;">${pts}</div>` : ''}
  <a href="${link}" style="display:inline-block;margin-top:14px;background:#D4AF37;color:#000;font-weight:700;padding:10px 22px;border-radius:8px;text-decoration:none;font-size:14px;">Handle via ${label} →</a>
</div>`;
}
function bvTelegramLine(c) {
  const link  = bvOfferLink(c);
  const label = bvPortalLabel(c);
  const pts   = bvPointsText(c);
  return `🏆 <a href="${link}">${c.title}</a>${pts ? ': ' + pts : ''} <i>via ${label}</i>`;
}
const BV_EMAIL_REMINDER = `<div style="background:#FFF8E1;border-left:4px solid #D4AF37;padding:14px 18px;margin:20px 0;border-radius:6px;font-family:Arial,sans-serif;"><b style="color:#7A5C00;">⚠️ Viktig!</b> <span style="color:#7A5C00;">Du må klikke deg inn og <b>logge inn via portalen</b> (Trumf Netthandel eller SAS Online Shopping) for å få poengene. Starter du direkte i butikken, registreres ingen bonus.</span></div>`;
const BV_TG_REMINDER = `⚠️ Husk: Klikk deg inn og logg inn via portalen for å få poengene. Starter du direkte i butikken, registreres ingen bonus.`;


const app = express();

const port = Number(process.env.PORT || 8080);
const enableDevRoutes = process.env.ENABLE_DEV_ROUTES === "true";
const appVersion = process.env.APP_VERSION || "dev-local";
const autoPipelineIntervalMs = Number(process.env.AUTO_PIPELINE_INTERVAL_MS || 60000);
let currentAutoPipelineThreshold = Number(process.env.AUTO_PIPELINE_THRESHOLD || 2);
const autoDispatchMinMultiplier = Number(process.env.AUTO_DISPATCH_MIN_MULTIPLIER || 3);
const autoDispatchMinScore = Number(process.env.AUTO_DISPATCH_MIN_SCORE || 18);
const autoDispatchMaxPerTick = Number(process.env.AUTO_DISPATCH_MAX_PER_TICK || 2);

app.use(cors());
app.use(express.json({
  limit: "256kb",
  verify: (req, res, buf) => { req.rawBody = buf; },
}));

entitlementStore.init();
app.post("/webhook/stripe", handleStripeWebhook);
app.get("/v1/me", handleGetMe);

const state = {
  tier: "premium",
  devices: [
    {
      id: "device-demo-1",
      token: "flutter-demo-token",
      platform: "web",
      createdAt: new Date().toISOString(),
    },
  ],
  activatedNotifications: [],
  seededOffers: [],
  pipeline: {
    scanStatus: "idle",
    queueStatus: "idle",
    dispatchStatus: "idle",
    scanned: 0,
    queued: 0,
    dispatched: 0,
    lastSimulationId: null,
    lastUpdated: null,
    source: "none",
    summary: "Ingen simulering kjørt ennå.",
    recentCampaigns: [],
  },
  sentCampaignKeys: new Set(),
  lastGoodCampaigns: [],
  lastGoodCampaignsAt: null,
  lastFetchMode: "none",
  lastLiveSuccessAt: null,
  lastUpstreamError: null,
  tickCount: 0,
};

function nowIso() {
  return new Date().toISOString();
}

function buildPipelineState() {
  return {
    ok: true,
    scanStatus: state.pipeline.scanStatus,
    queueStatus: state.pipeline.queueStatus,
    dispatchStatus: state.pipeline.dispatchStatus,
    pipeline: {
      scanned: state.pipeline.scanned,
      queued: state.pipeline.queued,
      dispatched: state.pipeline.dispatched,
    },
    lastSimulationId: state.pipeline.lastSimulationId,
    lastUpdated: state.pipeline.lastUpdated,
    summary: state.pipeline.summary,
    threshold: currentAutoPipelineThreshold,
    source: state.pipeline.source,
    recentCampaigns: state.pipeline.recentCampaigns,
    notifications: {
      count: state.activatedNotifications.length,
      items: state.activatedNotifications,
    },
  };
}

async function fetchCampaigns() {
  const apiUrl =
    "https://onlineshopping.loyaltykey.com/api/v1/campaigns?filter[channel]=SAS&filter[language]=nb&filter[country]=NO&filter[amount]=20";

  // LAGT TIL 2026-09-21: retry ved forbigående feil (rate-limit, kald
  // Railway-start, nettverksglipp). Bekreftet via /v1/dev/debug-loyaltykey-raw
  // at API-et og mapping-logikken er sunn - dette gjelder KUN robusthet mot
  // enkeltstående feilede kall, slik at vi ikke sender et falskt
  // "0 kampanjer / trolig nede"-varsel pga. ett glipp.
  const MAX_ATTEMPTS = 3;
  let lastError = null;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const response = await fetch(apiUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
          "Accept": "application/json, text/plain, */*",
        },
      });

      if (!response.ok) {
        throw new Error(`LoyaltyKey campaigns failed: ${response.status}`);
      }

      const payload = await response.json();
    const rawItems = Array.isArray(payload?.data) ? payload.data : [];

    const mapped = rawItems
      .map((item, index) => {
        const title = item?.name ?? item?.title ?? `campaign-${index + 1}`;
        const slug = item?.slug ?? null;

        const basePoints = Number(item?.points ?? 0);
        const campaignPoints = Number(item?.points_campaign ?? 0);

        let multiplier = null;
        if (
          Number.isFinite(basePoints) &&
          Number.isFinite(campaignPoints) &&
          basePoints > 0 &&
          campaignPoints > 0
        ) {
          multiplier = Number((campaignPoints / basePoints).toFixed(2));
        }

        if (!Number.isFinite(multiplier) || multiplier <= 0) {
          multiplier = null;
        }

        const url = slug
          ? `https://onlineshopping.flysas.com/nb-NO/butikk/${slug}`
          : null;

        return {
          id: item?.uuid ?? `campaign-${index + 1}`,
          title: String(title),
          multiplier,
          url,
          slug,
          raw: item,
        };
      })
      .filter((item) => item.title && item.multiplier != null);

      console.log("fetchCampaigns LoyaltyKey mapped:", mapped.length);

      return mapped;
    } catch (e) {
      lastError = e;
      console.error(`fetchCampaigns LoyaltyKey forsøk ${attempt}/${MAX_ATTEMPTS} feilet:`, String(e));

      if (attempt < MAX_ATTEMPTS) {
        const delayMs = 500 * attempt; // 500ms, så 1000ms
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }

  console.error("fetchCampaigns LoyaltyKey failed after retries:", String(lastError));
  return [];
}

function resetState() {
  state.activatedNotifications = [];
  state.seededOffers = [];
  state.sentCampaignKeys = new Set();
  state.lastGoodCampaigns = [];
  state.lastGoodCampaignsAt = null;
  state.lastFetchMode = "none";
  state.lastLiveSuccessAt = null;
  state.lastUpstreamError = null;
  state.tickCount = 0;
  state.pipeline = {
    scanStatus: "idle",
    queueStatus: "idle",
    dispatchStatus: "idle",
    scanned: 0,
    queued: 0,
    dispatched: 0,
    lastSimulationId: null,
    lastUpdated: nowIso(),
    source: "reset",
    summary: "Tilstand nullstilt.",
    recentCampaigns: [],
  };
}


// ── QG-START kvalitetsport (script 30) ──
const QG_MAX_MULTIPLIER = Number(process.env.QG_MAX_MULTIPLIER || 50);
const QG_MAX_DATA_AGE_MS = Number(process.env.QG_MAX_DATA_AGE_MS || 24 * 60 * 60 * 1000);

function qgNow() {
  // QG_NOW brukes kun i tester
  return process.env.QG_NOW ? new Date(process.env.QG_NOW) : new Date();
}

function qgOsloDay(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Oslo', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date); // "YYYY-MM-DD"
}

function qgEndDay(raw) {
  // LoyaltyKey: campaign_ends_date = "dd.mm.yyyy"
  const m = String((raw && raw.campaign_ends_date) || '').trim().match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  if (!m) return null;
  return m[3] + '-' + m[2] + '-' + m[1];
}

function qgReason(c) {
  if (!c || !String(c.title || '').trim()) return 'mangler tittel';
  const mult = Number(c.multiplier);
  if (!Number.isFinite(mult) || mult <= 1) return 'ugyldig multiplier';
  if (mult > QG_MAX_MULTIPLIER) return 'urimelig multiplier';
  const raw = c.raw || null;
  if (raw && raw.has_campaign !== undefined && Number(raw.has_campaign) === 0) return 'ingen aktiv kampanje';
  if (raw && raw.campaign_ends_date !== undefined) {
    const end = qgEndDay(raw);
    if (!end) return 'ugyldig sluttdato';
    if (end < qgOsloDay(qgNow())) return 'utgått';
  }
  return null;
}

function qgFilter(list, label) {
  const kept = [];
  const rejected = {};
  for (const c of list) {
    const reason = qgReason(c);
    if (reason) rejected[reason] = (rejected[reason] || 0) + 1;
    else kept.push(c);
  }
  if (Object.keys(rejected).length) {
    console.log('[QG] ' + label + ': beholdt ' + kept.length + ', forkastet ' + JSON.stringify(rejected));
  }
  return kept;
}

function qgDataFresh() {
  const at = Date.parse((state && state.lastGoodCampaignsAt) || '');
  return Number.isFinite(at) && (qgNow().getTime() - at) <= QG_MAX_DATA_AGE_MS;
}
// ── QG-END ──

function campaignKey(item) {
  return `${item.url || "no-url"}::${item.title || "untitled"}`;
}

function evaluateCampaign(item, reqBody = {}) {
  const baseRate = Number(item.multiplier || reqBody.rate || 0);
  const threshold = Number(reqBody.threshold || reqBody.alertThreshold || prefs?.alertThreshold || currentAutoPipelineThreshold || 2);

  const score = Math.round(baseRate * 7);
  const momentum =
    baseRate >= 15 ? "high" : baseRate >= 8 ? "medium" : "low";
  const timing = "now";
  const shouldNotify = baseRate >= threshold;

  const reason = shouldNotify
    ? `Rate ${baseRate} >= threshold ${threshold}`
    : `Rate ${baseRate} < threshold ${threshold}`;

  return {
    score,
    momentum,
    timing,
    shouldNotify,
    reason,
    threshold,
    rate: baseRate,
  };
}


// ── Trumf Netthandel kampanjer ────────────────────────────────────────────────
// Ekte, live skraping av https://trumfnetthandel.no/kategori/ukens-tilbud (offentlig
// side, bekreftet tilgjengelig uten innlogging). Erstatter tidligere hardkodet
// fantasidata - "multiplier" her er butikkens gjeldende Trumf-bonusprosent
// (ikke nødvendigvis "ekstra denne uken vs normalen", men ekte og ferskt tall).
async function fetchTrumfCampaigns() {
  try {
    const response = await fetch("https://trumfnetthandel.no/kategori/ukens-tilbud", {
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        "Accept": "text/html",
      },
    });

    if (!response.ok) {
      throw new Error(`Trumf Netthandel skraping feilet: ${response.status}`);
    }

    const html = await response.text();
    const $ = cheerio.load(html);

    const mapped = [];
    $("#CategoryResults a.merchant-tile").each((_, el) => {
      const $el = $(el);
      const name = $el.attr("data-name");
      const percentageRaw = $el.attr("data-percentage") || "";
      const popularity = Number($el.attr("data-popularity") || 0);
      const href = $el.attr("href");
      if (!name || !href) return;

      const pctMatch = percentageRaw.match(/^([\d,]+)\s*%$/);
      if (!pctMatch) return;
      const multiplier = parseFloat(pctMatch[1].replace(",", "."));
      if (!Number.isFinite(multiplier) || multiplier <= 0) return;

      mapped.push({
        id: href,
        title: name,
        multiplier,
        url: `https://trumfnetthandel.no${href}`,
        slug: href.replace("/cashback/", ""),
        popularity,
      });
    });

    console.log("fetchTrumfCampaigns skrapet:", mapped.length, "butikker");
    return mapped;
  } catch (e) {
    console.error("fetchTrumfCampaigns feilet:", String(e));
    return [];
  }
}


// ── SAS Holidays / Elite-tilbud ──────────────────────────────────────────────
// RYDDET 2026-09-17: forrige hardkodede kampanje ("Spar 2 000 kr", frist
// 22.06.2026) er utløpt og fjernet - vi viste en død kampanje til
// elite-brukere. Returnerer tom liste inntil en ekte kilde er på plass.
//
// TODO: elite/SkyTeam/bonusreise-varsling har INGEN egen datakilde i dag -
// dette er kun ett hardkodet element som går inn i samme
// checkFavoritesAndNotify()-favoritt-matching som Trumf/SAS. Skal dette
// faktisk fungere for elite-brukere må det bygges som egen ting (egen
// henting av SAS Holidays-tilbud + egen varslingslogikk), ikke bare fylles
// inn her igjen med et nytt hardkodet tall/dato.
async function fetchEliteCampaigns() {
  const holidays = [];
  return holidays.map((h, i) => ({
    ...h,
    id: `elite-holiday-${i}`,
    source: 'elite',
  }));
}


// ── Kombiner alle kampanjer med abonnement-filtrering ────────────────────────
async function fetchAllCampaigns(plan = 'free') {
  const [sasCampaigns, trumfCampaigns, eliteCampaigns] = await Promise.all([
    fetchCampaigns(),
    fetchTrumfCampaigns(),
    fetchEliteCampaigns(),
  ]);

  const all = [
    ...sasCampaigns.map(c => ({ ...c, source: 'sas', minPlan: 'free' })),
    ...trumfCampaigns.map(c => ({ ...c, source: 'trumf', minPlan: 'free' })),
    ...eliteCampaigns.map(c => ({ ...c, source: 'elite', minPlan: 'elite' })),
  ];

  all.splice(0, all.length, ...qgFilter(all, 'favoritter'));
  const planLevel = { free: 0, premium: 1, elite: 2 };
  const userLevel = planLevel[plan] ?? 0;

  return all
    .filter(c => (planLevel[c.minPlan] ?? 0) <= userLevel)
    .sort((a, b) => (b.multiplier ?? 0) - (a.multiplier ?? 0));
}

async function runSimulation(reqBody = {}) {
  const simulationId = `sim-${Date.now()}`;
  const campaigns = await fetchCampaigns();
  const seeded = state.seededOffers.map((offer, i) => ({
    id: `seeded-${i + 1}`,
    title: `${offer.title} (${offer.store})`,
    multiplier: offer.rate,
    url: null,
  }));

  const combined = [...seeded, ...campaigns]
    .sort((a, b) => (Number(b.multiplier || 0) - Number(a.multiplier || 0)))
    .slice(0, 20);

  const evaluated = combined.map((item) => {
    const evaluation = evaluateCampaign(item, reqBody);
    return {
      ...item,
      evaluation,
      dedupeKey: campaignKey(item),
    };
  });

  if (reqBody.devMode !== false) state.sentCampaignKeys = new Set();

  const shouldNotifyItems = evaluated.filter((item) => item.evaluation.shouldNotify);
  const deduped = shouldNotifyItems.filter((item) => !state.sentCampaignKeys.has(item.dedupeKey));

  const scanned = combined.length;
  const queued = Math.min(deduped.length, 5);
  const dispatchable = deduped.slice(0, queued);
  const dispatchedItems = dispatchable.slice(0, 3);

  state.activatedNotifications = dispatchedItems.map((item, i) => ({
    id: `${simulationId}-notification-${i + 1}`,
    title: item.title,
    rate: item.multiplier ?? reqBody.rate ?? 18,
    level: reqBody.level ?? "premium",
    campaign: reqBody.campaign ?? true,
    activatedAt: nowIso(),
    shouldNotify: item.evaluation.shouldNotify,
    reason: item.evaluation.reason,
    score: item.evaluation.score,
    momentum: item.evaluation.momentum,
    timing: item.evaluation.timing,
  }));

  for (const item of dispatchedItems) {
    state.sentCampaignKeys.add(item.dedupeKey);
  }

  const dispatched = dispatchedItems.length;

  state.pipeline = {
    scanStatus: scanned > 0 ? "healthy" : "idle",
    queueStatus: queued > 0 ? "queued" : "idle",
    dispatchStatus: dispatched > 0 ? "dispatching" : "idle",
    scanned,
    queued,
    dispatched,
    lastSimulationId: simulationId,
    lastUpdated: nowIso(),
    source: seeded.length > 0 ? "seeded+live" : "sas-live",
    summary: `scanned=${scanned} • notifyCandidates=${shouldNotifyItems.length} • queued=${queued} • dispatched=${dispatched}`,
    recentCampaigns: evaluated.slice(0, 5).map((item) => ({
      title: item.title,
      multiplier: item.multiplier,
      url: item.url,
      shouldNotify: item.evaluation.shouldNotify,
      dispatchEligible:
        String(item.raw?.commission_type || '').toLowerCase() == 'fixed' ||
        Number(item.multiplier || 0) >= autoDispatchMinMultiplier ||
        Number(item.evaluation?.score || 0) >= autoDispatchMinScore,
      reason: item.evaluation.reason,
      score: item.evaluation.score,
      commissionType: item.raw?.commission_type ?? null,
    })),
  };

  return {
    ok: true,
    id: simulationId,
    source: state.pipeline.source,
    pipeline: {
      scanned,
      queued,
      dispatched,
    },
    notifications: {
      count: state.activatedNotifications.length,
      items: state.activatedNotifications,
    },
    recentCampaigns: state.pipeline.recentCampaigns,
    summary: state.pipeline.summary,
  };
}

app.get("/health", (_, res) => {
  res.json({
    ok: true,
    api: "up",
    version: appVersion,
    devRoutesEnabled: enableDevRoutes,
    sentKeys: sentKeysStore.status(),
    monitor: monitorStatus(),
    pipeline: buildPipelineState(),
  });
});

app.get("/version", (_, res) => {
  res.json({
    ok: true,
    version: appVersion,
    devRoutesEnabled: enableDevRoutes,
  });
});

app.get("/api/campaigns", async (_, res) => {
  try {
    const campaigns = await fetchAllCampaigns('elite');
    const trumfCamps = campaigns.filter(c => c.source === 'trumf');
    const sasCamps = campaigns.filter(c => c.source === 'sas');
    const eliteCamps = campaigns.filter(c => c.source === 'elite');
    res.json({
      source: "combined",
      count: campaigns.length,
      trumfCount: trumfCamps.length,
      sasCount: sasCamps.length,
      eliteCount: eliteCamps.length,
      campaigns,
    });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});
app.get("/api/debug", async (_, res) => {
  try {
    const url = "https://onlineshopping.flysas.com/nb-NO/kampanjer/1";
    const r = await fetch(url, {
      headers: { "User-Agent": "BonusVarsel/1.0 (Codespaces)" },
    });

    const html = await r.text();
    const $ = cheerio.load(html);

    const scripts = [];
    $("script").each((_, s) => {
      const src = $(s).attr("src");
      if (src) scripts.push(src);
    });

    const links = [];
    $("link").each((_, l) => {
      const href = $(l).attr("href");
      if (href) links.push(href);
    });

    const foundKeywords = [];
    const hay = html.toLowerCase();
    const needles = ["api", "json", "graphql", "campaign", "kampanj", "offers", "prom"];
    for (const n of needles) {
      if (hay.includes(n)) foundKeywords.push(n);
    }

    res.json({
      status: r.status,
      url,
      scripts: scripts.slice(0, 80),
      links: links.slice(0, 80),
      foundKeywords,
      htmlSnippet: html.slice(0, 2000),
    });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});

// DEV_GUARD_V1: /dev og /v1/dev krever x-admin-key (BV_ADMIN_KEY)
const devGuard = (req, res, next) => {
  const adminKey = process.env.BV_ADMIN_KEY;
  if (!adminKey || req.headers['x-admin-key'] !== adminKey) {
    return res.status(401).json({ ok: false, error: 'unauthorized' });
  }
  next();
};
app.use(["/dev", "/v1/dev"], devGuard);

app.post("/dev/simulate-campaign", async (req, res) => {
  try {
    const result = await runSimulation(req.body ?? {});
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});

app.post("/v1/dev/simulate-campaign", async (req, res) => {
  try {
    const result = await runSimulation(req.body ?? {});
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});



app.post("/v1/push/simulate-alert", express.json(), (req, res) => {
  const now = new Date().toISOString();

  const rate = req.body?.rate ?? 10;

  const result = {
    simulatedAt: now,
    offer: {
      rate,
      rateText: rate + "x",
      level: rate >= 10 ? "premium" : "basic",
      campaign: "Simulated campaign"
    },
    evaluation: {
      score: Math.round(rate * 7),
      momentum: rate > 5 ? 3 : 1,
      timing: "now",
      shouldNotify: rate >= 8,
      reason: rate >= 8
        ? "High value campaign → should notify"
        : "Too low value → skip"
    }
  };

  if (result.evaluation.shouldNotify) {
    const slug = req.body?.slug || 'butikk';
    const tgMsg = `🔔 <b>${result.offer.rateText} bonus hos ${slug}</b>\n${result.evaluation.reason}\n\nScore: ${result.evaluation.score}`;
    sendTelegram(tgMsg).catch(e => console.error('Telegram feil:', e));
    state.activatedNotifications = [{
      id: `sim-${Date.now()}`,
      title: `${result.offer.rateText} bonus hos ${req.body?.slug || 'butikk'}`,
      rate: result.offer.rate,
      level: result.offer.level,
      activatedAt: result.simulatedAt,
      shouldNotify: true,
      reason: result.evaluation.reason,
      score: result.evaluation.score,
      momentum: result.evaluation.momentum,
      slug: req.body?.slug || 'outnorth',
      message: result.evaluation.reason,
    }];
  }

  res.json(result);
});


async function evaluateLivePipelineTick() {
  state.tickCount += 1;

  const simulationId = `auto-${Date.now()}`;
  let campaigns = [];
  let usedCache = false;
  let fetchError = null;

  try {
    campaigns = await fetchCampaigns();

    if (Array.isArray(campaigns) && campaigns.length > 0) {
      state.lastGoodCampaigns = campaigns;
      state.lastGoodCampaignsAt = nowIso();
      state.lastLiveSuccessAt = state.lastGoodCampaignsAt;
      state.lastUpstreamError = null;
    } else if (Array.isArray(state.lastGoodCampaigns) && state.lastGoodCampaigns.length > 0) {
      campaigns = state.lastGoodCampaigns;
      usedCache = true;
    }
  } catch (e) {
    fetchError = String(e);
    state.lastUpstreamError = fetchError;
    if (Array.isArray(state.lastGoodCampaigns) && state.lastGoodCampaigns.length > 0) {
      campaigns = state.lastGoodCampaigns;
      usedCache = true;
    } else {
      campaigns = [];
    }
  }

  if (usedCache && !qgDataFresh()) { console.log('[QG] cache for gammel, sender ingenting'); campaigns = []; }
  campaigns = qgFilter(campaigns, 'pipeline');
  const sorted = [...campaigns]
    .sort((a, b) => Number(b.multiplier || 0) - Number(a.multiplier || 0))
    .slice(0, 20);

  const evaluated = sorted.map((item) => {
    const evaluation = evaluateCampaign(item, {
      threshold: Number(currentAutoPipelineThreshold || 2),
      level: "premium",
      campaign: true,
    });

    return {
      ...item,
      evaluation,
      dedupeKey: campaignKey(item),
    };
  });

  const prioritized = [...evaluated].sort((a, b) => {
    const finalNotifyA = a.evaluation.shouldNotify == true ? 1 : 0;
    const finalNotifyB = b.evaluation.shouldNotify == true ? 1 : 0;
    if (finalNotifyB != finalNotifyA) return finalNotifyB - finalNotifyA;

    const fixedA =
      String(a.raw?.commission_type || '').toLowerCase() == 'fixed' ? 1 : 0;
    const fixedB =
      String(b.raw?.commission_type || '').toLowerCase() == 'fixed' ? 1 : 0;
    if (fixedB != fixedA) return fixedB - fixedA;

    const finalMultiplierA = Number(a.multiplier || 0);
    const finalMultiplierB = Number(b.multiplier || 0);
    if (finalMultiplierB != finalMultiplierA) return finalMultiplierB - finalMultiplierA;

    const finalScoreA = Number(a.evaluation.score || 0);
    const finalScoreB = Number(b.evaluation.score || 0);
    if (finalScoreB != finalScoreA) return finalScoreB - finalScoreA;

    return String(a.title || '').localeCompare(String(b.title || ''));
  });

  const shouldNotifyItems = prioritized.filter((item) => item.evaluation.shouldNotify);

  const dispatchCandidates = shouldNotifyItems.filter((item) => {
    const multiplier = Number(item.multiplier || 0);
    const score = Number(item.evaluation?.score || 0);
    const commissionType = String(item.raw?.commission_type || '').toLowerCase();

    return (
      commissionType == 'fixed' ||
      multiplier >= autoDispatchMinMultiplier ||
      score >= autoDispatchMinScore
    );
  });

  const deduped = dispatchCandidates.filter(
    (item) => !state.sentCampaignKeys.has(item.dedupeKey),
  );

  const seenTitles = new Set();
  const uniqueDispatchCandidates = deduped.filter((item) => {
    const titleKey = String(item.title || '').trim().toLowerCase();
    if (!titleKey) return true;
    if (seenTitles.has(titleKey)) return false;
    seenTitles.add(titleKey);
    return true;
  });

  const scanned = sorted.length;
  const queued = Math.min(uniqueDispatchCandidates.length, autoDispatchMaxPerTick);
  const dispatchable = uniqueDispatchCandidates.slice(0, queued);
  const dispatchedItems = dispatchable.slice(0, autoDispatchMaxPerTick);

  state.activatedNotifications = dispatchedItems.map((item, i) => ({
    id: `${simulationId}-notification-${i + 1}`,
    title: item.title,
    body: `${item.multiplier ?? 0}x poeng • ${item.evaluation.reason ?? 'Sterk kampanje'}`,
    rate: item.multiplier ?? 0,
    level: "premium",
    campaign: true,
    activatedAt: nowIso(),
    shouldNotify: item.evaluation.shouldNotify,
    reason: item.evaluation.reason,
    score: item.evaluation.score,
    momentum: item.evaluation.momentum,
    timing: item.evaluation.timing,
    url: item.url ?? null,
    slug: item.slug ?? null,
    commissionType: item.raw?.commission_type ?? null,
  }));

  for (const item of dispatchedItems) {
    state.sentCampaignKeys.add(item.dedupeKey);
  }

  const dispatched = dispatchedItems.length;
  const source = usedCache ? "live-feed-cache" : "live-feed-auto";
  state.lastFetchMode = source;
  if (!usedCache) {
    state.lastUpstreamError = null;
  }

  let summary = `scanned=${scanned} • notifyCandidates=${shouldNotifyItems.length} • dispatchCandidates=${dispatchCandidates.length} • uniqueDispatchCandidates=${uniqueDispatchCandidates.length} • queued=${queued} • dispatched=${dispatched}`;
  if (usedCache) {
    summary += ` • cacheAt=${state.lastGoodCampaignsAt ?? "-"}`;
  }
  if (fetchError) {
    summary += ` • upstreamError=${fetchError}`;
  }

  state.pipeline = {
    scanStatus: scanned > 0 ? "healthy" : (fetchError ? "degraded" : "idle"),
    queueStatus: queued > 0 ? "queued" : "idle",
    dispatchStatus: dispatched > 0 ? "dispatching" : "idle",
    scanned,
    queued,
    dispatched,
    lastSimulationId: simulationId,
    lastUpdated: nowIso(),
    source,
    summary,
    threshold: currentAutoPipelineThreshold,
    lastFetchMode: state.lastFetchMode,
    lastLiveSuccessAt: state.lastLiveSuccessAt,
    lastUpstreamError: state.lastUpstreamError,
    tickCount: state.tickCount,
    recentCampaigns: evaluated.slice(0, 5).map((item) => ({
      title: item.title,
      multiplier: item.multiplier,
      url: item.url,
      shouldNotify: item.evaluation.shouldNotify,
      reason: item.evaluation.reason,
      score: item.evaluation.score,
    })),
  };

  return {
    ok: fetchError == null || usedCache,
    source: state.pipeline.source,
    pipeline: {
      scanned,
      queued,
      dispatched,
    },
    usedCache,
    fetchError,
    lastGoodCampaignsAt: state.lastGoodCampaignsAt,
    threshold: currentAutoPipelineThreshold,
    lastFetchMode: state.lastFetchMode,
    lastLiveSuccessAt: state.lastLiveSuccessAt,
    lastUpstreamError: state.lastUpstreamError,
    tickCount: state.tickCount,
  };
}

function startAutoPipeline() {
  if (!enableDevRoutes) return;

  evaluateLivePipelineTick()
    .then((result) => {
      console.log("Auto pipeline initial tick:", result);
    })
    .catch((e) => {
      console.error("Auto pipeline initial tick failed:", e);
    });

  setInterval(async () => {
    try {
      const result = await evaluateLivePipelineTick();
      console.log("Auto pipeline tick:", result);
    } catch (e) {
      console.error("Auto pipeline tick failed:", e);
    }
  }, autoPipelineIntervalMs);
  // NB: checkFavoritesAndNotify() kjøres IKKE lenger herfra.
  // Den kjøres uavhengig av ENABLE_DEV_ROUTES via startFavoritesScheduler()
  // (se lenger ned i filen) - dette unngår duplikat-kjøring og sikrer at
  // favoritt-varsler går ut selv når ENABLE_DEV_ROUTES=false i produksjon.
}



if (enableDevRoutes) {
  startAutoPipeline();
}


app.get("/v1/dev/debug-campaign-fetch", async (_, res) => {
  try {
    const campaigns = await fetchCampaigns();
    res.json({
      ok: true,
      count: Array.isArray(campaigns) ? campaigns.length : 0,
      items: Array.isArray(campaigns) ? campaigns.slice(0, 10) : [],
    });
  } catch (e) {
    res.status(500).json({
      ok: false,
      error: String(e),
    });
  }
});


app.get("/v1/dev/debug-loyaltykey-raw", async (_, res) => {
  const apiUrl =
    "https://onlineshopping.loyaltykey.com/api/v1/campaigns?filter[channel]=SAS&filter[language]=nb&filter[country]=NO&filter[amount]=20";

  try {
    const response = await fetch(apiUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        "Accept": "application/json, text/plain, */*",
      },
    });

    const rawText = await response.text();

    let parsed = null;
    let parseError = null;
    try {
      parsed = JSON.parse(rawText);
    } catch (e) {
      parseError = String(e);
    }

    const rawItems = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.data)
          ? parsed.data
          : Array.isArray(parsed?.campaigns)
              ? parsed.campaigns
              : Array.isArray(parsed?.items)
                  ? parsed.items
                  : [];

    const first = rawItems[0] ?? null;

    let mappedFirst = null;
    if (first) {
      const title =
        first?.name ??
        first?.title ??
        first?.headline ??
        first?.shop_name ??
        first?.shopName ??
        "campaign-1";

      const slug = first?.slug ?? null;

      const rawUrl =
        first?.url ??
        first?.link ??
        first?.shop_url ??
        first?.shopUrl ??
        first?.tracking_url ??
        first?.trackingUrl ??
        (slug ? `https://onlineshopping.flysas.com/nb-NO/butikk/${slug}` : null);

      const basePoints = Number(first?.points ?? 0);
      const campaignPoints = Number(first?.points_campaign ?? 0);

      let multiplier = null;
      if (
        Number.isFinite(basePoints) &&
        Number.isFinite(campaignPoints) &&
        basePoints > 0 &&
        campaignPoints > 0
      ) {
        multiplier = Number((campaignPoints / basePoints).toFixed(2));
      }

      if (!Number.isFinite(multiplier) || multiplier <= 0) {
        multiplier = null;
      }

      mappedFirst = {
        title,
        slug,
        rawUrl,
        basePoints,
        campaignPoints,
        multiplier,
      };
    }

    res.json({
      ok: true,
      status: response.status,
      contentType: response.headers.get("content-type"),
      parseError,
      topLevelType: Array.isArray(parsed) ? "array" : typeof parsed,
      topLevelKeys:
        parsed && !Array.isArray(parsed) && typeof parsed === "object"
          ? Object.keys(parsed)
          : [],
      rawItemsCount: Array.isArray(rawItems) ? rawItems.length : 0,
      firstRawItem: first,
      firstMappedItem: mappedFirst,
      rawPreview: rawText.slice(0, 800),
    });
  } catch (e) {
    res.status(500).json({
      ok: false,
      error: String(e),
    });
  }
});



app.get("/v1/dev/auto-pipeline-threshold", (_, res) => {
  res.json({
    ok: true,
    threshold: currentAutoPipelineThreshold,
  });
});

app.post("/v1/dev/auto-pipeline-threshold", express.json(), (req, res) => {
  const next = Number(req.body?.threshold);

  if (!Number.isFinite(next) || next <= 0) {
    return res.status(400).json({
      ok: false,
      error: "threshold must be a positive number",
    });
  }

  currentAutoPipelineThreshold = next;

  state.pipeline = {
    ...state.pipeline,
    threshold: currentAutoPipelineThreshold,
    lastUpdated: nowIso(),
    summary: `${state.pipeline?.summary ?? "threshold updated"} • threshold=${currentAutoPipelineThreshold}`,
  };

  return res.json({
    ok: true,
    threshold: currentAutoPipelineThreshold,
  });
});



app.post("/v1/push/dispatch", express.json(), async (req, res) => {
  try {
    const { message, title, type } = req.body || {};
    const text = message || title || 'Test varsel fra Bonusvarsel';
    const ok = await sendTelegram(`🔔 <b>${title || 'Bonusvarsel'}</b>\n${text}`);
    res.json({ ok, sent: ok, channel: 'telegram' });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});

app.post("/v1/push/test", express.json(), async (req, res) => {
  try {
    const email = req.body?.email || null;
    const tgOk = await sendTelegram('🧪 <b>Test varsel</b>\nDette er en test fra Bonusvarsel Dev Hub!');
    let emailOk = false;
    if (email) {
      emailOk = await sendEmail(
        email,
        '🧪 Test varsel fra Bonusvarsel',
        '<h2>Test varsel</h2><p>Dette er en test fra Bonusvarsel Dev Hub!</p>'
      );
    }
    res.json({ ok: tgOk, sent: tgOk, emailSent: emailOk });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});


// ── Push queue endpoints ──────────────────────────────────────────────────────
const pushQueue = [];

app.get("/v1/push/queue", (req, res) => {
  res.json({ ok: true, queue: pushQueue, count: pushQueue.length });
});

app.post("/v1/push/queue/process", express.json(), async (req, res) => {
  try {
    const items = pushQueue.splice(0, pushQueue.length);
    let sent = 0;
    for (const item of items) {
      const ok = await sendTelegram(`🔔 <b>${item.title || 'Bonusvarsel'}</b>\n${item.message || ''}`);
      if (ok) sent++;
    }
    res.json({ ok: true, processed: items.length, sent, result: 'done', items });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});

app.post("/v1/push/enqueue-test", express.json(), async (req, res) => {
  try {
    const item = { title: 'Test varsel', message: 'Dette er en test fra Bonusvarsel!', ts: Date.now() };
    pushQueue.push(item);
    const ok = await sendTelegram(`🧪 <b>${item.title}</b>\n${item.message}`);
    res.json({ ok: true, sent: ok, queued: pushQueue.length });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});


// ── Devices endpoint ─────────────────────────────────────────────────────────
const registeredDevices = [];

app.get("/v1/devices", (req, res) => {
  res.json(registeredDevices);
});

app.post("/v1/devices", express.json(), (req, res) => {
  const device = req.body || {};
  device.registeredAt = new Date().toISOString();
  const existing = registeredDevices.findIndex(d => d.deviceId === device.deviceId);
  if (existing >= 0) {
    registeredDevices[existing] = device;
  } else {
    registeredDevices.push(device);
  }
  res.json({ ok: true, device });
});

// ── Send test endpoint ────────────────────────────────────────────────────────
app.post("/v1/push/send-test", express.json(), async (req, res) => {
  try {
    const { title, message, slug } = req.body || {};
    const text = `🔔 <b>${title || 'Test varsel'}</b>\n${message || 'Dette er et test-varsel fra Bonusvarsel!'}${slug ? '\n\nButikk: ' + slug : ''}`;
    const ok = await sendTelegram(text);
    res.json({ ok, sent: ok, channel: 'telegram', sentAt: new Date().toISOString() });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
});


// ── Notifications endpoint ────────────────────────────────────────────────────
app.get("/v1/notifications/activated", (req, res) => {
  const notifications = state.activatedNotifications || [];
  res.json({
    ok: true,
    count: notifications.length,
    items: notifications,
    lastUpdated: state.pipeline?.lastUpdated || null,
  });
});

app.get("/v1/notifications/activated/elite", (req, res) => {
  const notifications = state.activatedNotifications || [];
  res.json({
    ok: true,
    count: notifications.length,
    items: notifications,
  });
});

// ── Push preview endpoint ─────────────────────────────────────────────────────
app.get("/v1/push/preview", (req, res) => {
  const notifications = state.activatedNotifications || [];
  res.json({
    ok: true,
    previews: notifications.map(n => ({
      title: n.title || 'Bonusvarsel',
      message: n.message || n.reason || 'Kampanje tilgjengelig',
      slug: n.slug,
      score: n.evaluation?.score || 0,
    })),
  });
});

// ── Seed offers endpoint ──────────────────────────────────────────────────────
app.post("/v1/offers", express.json(), (req, res) => {
  const offer = req.body || {};
  offer.id = `offer-${Date.now()}`;
  offer.createdAt = new Date().toISOString();
  state.seededOffers = state.seededOffers || [];
  state.seededOffers.push(offer);
  res.json({ ok: true, offer, total: state.seededOffers.length });
});

app.get("/v1/offers", (req, res) => {
  res.json({
    ok: true,
    offers: state.seededOffers || [],
    count: (state.seededOffers || []).length,
    lastUpdatedAt: state.lastGoodCampaignsAt,
  });
});


app.get("/v1/push/dispatch", (req, res) => {
  const dispatches = state.activatedNotifications || [];
  res.json({
    ok: true,
    count: dispatches.length,
    dispatches: dispatches.map(n => ({
      id: n.id || `dispatch-${Date.now()}`,
      title: n.title || 'Bonusvarsel',
      message: n.message || n.reason || 'Kampanje tilgjengelig',
      slug: n.slug,
      score: n.evaluation?.score || 0,
      sentAt: n.sentAt || new Date().toISOString(),
      channel: 'telegram',
    })),
  });
});


// ── Device favorites ─────────────────────────────────────────────────────────
const deviceFavorites = {};

deviceFavoritesStore.init();
(async () => {
  const loaded = await deviceFavoritesStore.loadAll();
  Object.assign(deviceFavorites, loaded);
  console.log(`[deviceFavorites] Lastet ${Object.keys(loaded).length} enheter fra Firestore (mode=${deviceFavoritesStore.getMode()})`);
})();

const TIER_FAVORITE_LIMITS = { free: 0, premium: 5, elite: 10 };

// FAV_LOCK_V1: favoritter krever innlogging, og grensene styres av serveren
const FAV_PROGRAM_KEYS = ['spenn', 'cashpoints', 'avios', 'amexmr'];
const FAV_LIMITS = {
  free:    { trumf: 1, sas: 1, spenn: 1, cashpoints: 0, avios: 0, amexmr: 0 },
  premium: { trumf: 5, sas: 5, spenn: 5, cashpoints: 5, avios: 5, amexmr: 5 },
  elite:   { trumf: 10, sas: 10, spenn: 10, cashpoints: 10, avios: 10, amexmr: 10 },
};

async function favRequireUser(req, res) {
  const h = String(req.headers.authorization || '');
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) {
    res.status(401).json({ ok: false, error: 'login_required' });
    return null;
  }
  try {
    const decoded = await getAuth().verifyIdToken(token);
    return { uid: decoded.uid, email: decoded.email ? String(decoded.email).toLowerCase() : null };
  } catch (e) {
    res.status(401).json({ ok: false, error: 'invalid_token' });
    return null;
  }
}

async function favResolveTier(uid, email) {
  try {
    const db = getFirestore();
    const paid = (p) => p === 'premium' || p === 'elite';
    if (uid) {
      const s = await db.collection('subscriptions').doc(uid).get();
      if (s.exists) {
        const d = s.data();
        const expired = d.source === 'google_play' && d.playExpiryTime && d.playExpiryTime.toMillis() < Date.now();
        if (!expired && paid(d.plan)) return d.plan;
      }
    }
    if (email) {
      const p = await db.collection('pending_subscriptions').doc(email.toLowerCase()).get();
      if (p.exists && paid(p.data().plan)) return p.data().plan;
    }
  } catch (e) {
    console.error('[favResolveTier] feil:', e.message);
  }
  return 'free';
}

function favCapArr(arr, n) {
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((x) => typeof x === 'string')
    .filter((x, i, a) => a.indexOf(x) === i)
    .slice(0, n);
}

async function favCapStored(favs) {
  if (!favs || !favs.uid) return; // [32] skip-legacy: ingen uid = lagret før innlogging, ikke nedgrader
  const tier = await favResolveTier(favs.uid || null, favs.email || null);
  const lim = FAV_LIMITS[tier];
  favs.tier = tier;
  favs.trumf = favCapArr(favs.trumf, lim.trumf);
  favs.sas = favCapArr(favs.sas, lim.sas);
  favs.programs = (Array.isArray(favs.programs) ? favs.programs : [])
    .filter((p) => FAV_PROGRAM_KEYS.includes(p) && lim[p] > 0)
    .filter((p, i, a) => a.indexOf(p) === i);
}

app.post("/v1/devices/favorites", express.json(), async (req, res) => {
  const user = await favRequireUser(req, res);
  if (!user) return;
  const deviceId = String(req.headers['x-device-id'] || '').trim();
  if (!deviceId) return res.status(400).json({ ok: false, error: 'x-device-id mangler' });
  const existing = deviceFavorites[deviceId];
  if (existing && existing.uid && existing.uid !== user.uid) {
    return res.status(403).json({ ok: false, error: 'device_owned_by_other_user' });
  }
  const tier = await favResolveTier(user.uid, user.email);
  const lim = FAV_LIMITS[tier];
  const body = req.body || {};
  const programs = (Array.isArray(body.programs) ? body.programs : [])
    .filter((p) => FAV_PROGRAM_KEYS.includes(p) && lim[p] > 0)
    .filter((p, i, a) => a.indexOf(p) === i);
  const record = {
    uid: user.uid,
    email: user.email,
    telegram: typeof body.telegram === 'string' ? body.telegram : null,
    tier,
    trumf: favCapArr(body.trumf, lim.trumf),
    sas: favCapArr(body.sas, lim.sas),
    programs,
    updatedAt: new Date().toISOString(),
  };
  deviceFavorites[deviceId] = record;
  deviceFavoritesStore.persist(deviceId, record).catch((err) => {
    console.error(`[v1/devices/favorites] Persistering feilet for ${deviceId}:`, err.message);
  });
  res.json({ ok: true, tier, limits: lim });
});

app.post("/v1/devices/favorites_legacy_disabled", express.json(), (req, res) => {
  const { trumf = [], sas = [], email = null, telegram = null, tier: rawTier = 'free', programs = [] } = req.body || {};
  const programsClean = Array.isArray(programs) ? programs.filter((p) => ['spenn', 'cashpoints'].includes(p)) : [];
  const tier = Object.prototype.hasOwnProperty.call(TIER_FAVORITE_LIMITS, rawTier) ? rawTier : 'free';
  const limit = TIER_FAVORITE_LIMITS[tier];

  const trumfCapped = Array.isArray(trumf) ? trumf.slice(0, limit) : [];
  const sasCapped = Array.isArray(sas) ? sas.slice(0, limit) : [];

  const deviceId = req.headers['x-device-id'] || 'default';
  deviceFavorites[deviceId] = { trumf: trumfCapped, sas: sasCapped, programs: programsClean, email, telegram, tier, updatedAt: new Date().toISOString() };

  deviceFavoritesStore.persist(deviceId, deviceFavorites[deviceId]).catch((err) => {
    console.error(`[v1/devices/favorites] Persistering feilet for ${deviceId}:`, err.message);
  });

  const wasTruncated = trumfCapped.length !== trumf.length || sasCapped.length !== sas.length || tier !== rawTier;
  if (wasTruncated) {
    console.warn(`[v1/devices/favorites] ${deviceId}: begrenset til tier-grense (tier=${tier}, limit=${limit}, forsøkte Trumf=${trumf.length} SAS=${sas.length})`);
  }

  console.log(`Favoritter oppdatert for ${deviceId}: Trumf=${trumfCapped.length}, SAS=${sasCapped.length}, Email=${email || 'ingen'}, Telegram=${telegram || 'ingen'}, Tier=${tier}`);
  res.json({ ok: true, trumf: trumfCapped.length, sas: sasCapped.length, tier, limit });
});

// Telegram-webhook: fanger opp chat_id når en bruker starter/skriver til @bonusvarsel_bot,
// og kobler det til brukernavnet deres (kun slik kan vi senere sende dem private meldinger).
// ── Program-varsel (Spenn m.fl.) sendt manuelt av admin ──────────────────────
// Bruk: POST /v1/admin/program-alert  header x-admin-key: <BV_ADMIN_KEY>
// body: { program: 'spenn', title, text?, url?, dryRun? }
const PROGRAM_ALERT_LABELS = { spenn: 'Spenn', cashpoints: 'Norwegian CashPoints', avios: 'Avios', amexmr: 'Amex Membership Rewards' };
const PROGRAM_ALERT_ICONS = { spenn: '💸', cashpoints: '💸', avios: '🛩️', amexmr: '💳' };
const bvEsc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

app.post("/v1/admin/program-alert", express.json(), async (req, res) => {
  const adminKey = process.env.BV_ADMIN_KEY;
  if (!adminKey || req.headers['x-admin-key'] !== adminKey) {
    return res.status(401).json({ ok: false, error: 'unauthorized' });
  }
  const { program = 'spenn', title = '', text = '', url = '', dryRun = false } = req.body || {};
  const label = PROGRAM_ALERT_LABELS[program];
  const icon = PROGRAM_ALERT_ICONS[program] || '💸';
  if (!label || !String(title).trim()) {
    return res.status(400).json({ ok: false, error: 'program (spenn|cashpoints|avios|amexmr) og title må være satt' });
  }
  const slug = String(title).toLowerCase().replace(/[^a-z0-9æøå]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  const tgMsg = `${icon} <b>${bvEsc(label)}: ${bvEsc(title)}</b>` +
    (text ? `\n\n${bvEsc(text)}` : '') + (url ? `\n\n${bvEsc(url)}` : '');
  const html = `<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;">` +
    `<h2 style="color:#0F2340;">${icon} ${bvEsc(label)}: ${bvEsc(title)}</h2>` +
    (text ? `<p>${bvEsc(text)}</p>` : '') +
    (url ? `<p><a href="${bvEsc(url)}">${bvEsc(url)}</a></p>` : '') + `</div>`;

  const result = { matched: 0, alreadySent: 0, telegram: 0, telegramFailed: 0, email: 0, emailFailed: 0, errors: 0 };
  for (const [deviceId, favs] of Object.entries(deviceFavorites)) {
    if (!Array.isArray(favs.programs) || !favs.programs.includes(program)) continue;
    result.matched++;
    const key = `${deviceId}-${program}-${slug}`;
    if (sentKeysStore.has(key)) { result.alreadySent++; continue; }
    if (dryRun) continue;
    try {
      const tgChatId = telegramDeviceStore.get(deviceId) || (favs.telegram ? telegramLinkStore.get(favs.telegram) : null);
      let delivered = false;
      if (tgChatId) {
        if (await sendTelegram(tgMsg, tgChatId)) { result.telegram++; delivered = true; }
        else result.telegramFailed++;
      }
      if (favs.email) {
        if (await sendEmail(favs.email, `${icon} ${label}: ${title}`, html)) { result.email++; delivered = true; }
        else result.emailFailed++;
      }
      // Marker som sendt kun hvis minst én kanal lyktes – ellers kan samme varsel sendes på nytt
      if (delivered) await sentKeysStore.add(key);
      else result.errors++;
    } catch (err) {
      result.errors++;
      console.error(`[program-alert] ${deviceId}:`, err.message);
    }
  }
  console.log(`[program-alert] ${program} "${title}" dryRun=${dryRun} ${JSON.stringify(result)}`);
  res.json({ ok: true, program, title, dryRun: !!dryRun, ...result });
});

app.post("/telegram/webhook", express.json(), async (req, res) => {
  try {
    const msg = req.body && req.body.message;
    const username = msg && msg.from && msg.from.username;
    const chatId = msg && msg.chat && msg.chat.id;
    const text = (msg && msg.text) || '';
    let linked = false;

    const startMatch = text.match(/^\/start(?:@\w+)?\s+(\S+)/);
    if (startMatch && chatId) {
      const deviceId = startMatch[1];
      await telegramDeviceStore.set(deviceId, chatId);
      console.log(`[telegram/webhook] Koblet enhet ${deviceId} -> chat_id ${chatId}`);
      linked = true;
    }

    if (username && chatId) {
      await telegramLinkStore.set(username, chatId);
      console.log(`[telegram/webhook] Koblet @${username} -> chat_id ${chatId}`);
      linked = true;
    }

    if (linked) {
      await sendTelegram(
        '✅ Du er nå koblet til Bonusvarsel! Du vil motta varsler her når favorittene dine får kampanjer (eller ukens beste tilbud hvis du ikke har valgt noen).',
        chatId
      );
    }
  } catch (e) {
    console.error('[telegram/webhook] feil:', e);
  }
  res.sendStatus(200);
});

app.get("/v1/devices/favorites", (req, res) => {
  const adminKey = process.env.BV_ADMIN_KEY; // [29] admin-key
  if (!adminKey || req.headers['x-admin-key'] !== adminKey) {
    return res.status(401).json({ ok: false, error: 'unauthorized' });
  }
  res.json({ ok: true, devices: deviceFavorites });
});

// [33] devices-stats: kun aggregerte tall, ingen id/e-post/favoritter
app.get("/v1/stats/devices", (req, res) => {
  const byTier = { free: 0, premium: 0, elite: 0 };
  let total = 0, loggedIn = 0;
  for (const d of Object.values(deviceFavorites || {})) {
    if (!d) continue;
    total++;
    if (d.uid) loggedIn++;
    const t = byTier[d.tier] !== undefined ? d.tier : 'free';
    byTier[t]++;
  }
  res.json({ ok: true, total, loggedIn, byTier });
});



function osloNow() {
  return new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Oslo' }));
}

function isWeeklyFallbackWindow() {
  const now = osloNow();
  return now.getDay() === 3 && now.getHours() === 18;
}

function weekKey() {
  const now = osloNow();
  const firstJan = new Date(now.getFullYear(), 0, 1);
  const week = Math.ceil((((now - firstJan) / 86400000) + firstJan.getDay() + 1) / 7);
  return `${now.getFullYear()}-W${week}`;
}

const TRIPPEL_TRUMF_PREDICTED_DATES_2026 = [
  '2026-08-20',
  '2026-09-17',
  '2026-10-15',
  '2026-11-12',
  '2026-12-03',
];

  // ENDRET 2026-09-15: varsel skal nå trigges 2 dager før Trippel
  // Trumf-dagen (var: + 1, dvs. kvelden før). Effekt: 17.sept-varselet
  // sendes 15.sept kl 18:00 i stedet for 16.sept.
const TRIPPEL_TRUMF_SLOTS_2026 = {
  '2026-10-15': [{ daysBefore: 2, hour: 18 }],
  '2026-11-12': [{ daysBefore: 4, hour: 15 }, { daysBefore: 1, hour: 18 }],
};
const TT_MONTHS_NO = ['januar','februar','mars','april','mai','juni','juli','august','september','oktober','november','desember'];
const TT_WEEKDAYS_NO = ['søndag','mandag','tirsdag','onsdag','torsdag','fredag','lørdag'];
function trippelTrumfDateOffset(days) {
  const now = osloNow();
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function trippelTrumfNorskDato(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const wd = TT_WEEKDAYS_NO[new Date(y, m - 1, d).getDay()];
  return `${wd} ${d}. ${TT_MONTHS_NO[m - 1]}`;
}
// Returnerer varselinfo hvis nå er et varselvindu for Trippel Trumf, ellers null
function trippelTrumfWindow() {
  const now = osloNow();
  for (const [target, slots] of Object.entries(TRIPPEL_TRUMF_SLOTS_2026)) {
    for (const s of slots) {
      if (now.getHours() !== s.hour) continue;
      if (trippelTrumfDateOffset(s.daysBefore) !== target) continue;
      return {
        dateKey: target,
        daysBefore: s.daysBefore,
        when: s.daysBefore === 1 ? 'i morgen' : trippelTrumfNorskDato(target),
      };
    }
  }
  return null;
}

function pickWeeklyGeneralOffers(campaigns) {
  const eligible = campaigns.filter((c) => c.slug && (c.multiplier ?? 1) > 1);
  const topTrumf = eligible
    .filter((c) => c.source === "trumf")
    .sort((a, b) => (b.multiplier ?? 0) - (a.multiplier ?? 0))[0];
  const topSas = eligible
    .filter((c) => c.source === "sas")
    .sort((a, b) => (b.multiplier ?? 0) - (a.multiplier ?? 0))[0];
  return [topTrumf, topSas].filter(Boolean);
}

// Loyalty program config - legg til nytt program her (klar for Flying Blue m.fl.)
const LOYALTY_PROGRAMS = {
  trumf: { prefix: 'tn_', label: 'Trumf' },
  sas: { prefix: 'sas_', label: 'SAS EuroBonus' },
};

function bvTokenize(slug) {
  const stopwords = new Set(["trumf","no","eu","se","1","2","of","the"]);
  return String(slug || "").toLowerCase().split(/[-_]/).filter(function(t) { return t && !stopwords.has(t); });
}
function bvFuzzyMatch(favSlug, campSlug) {
  const favTokens = bvTokenize(favSlug);
  const campTokens = bvTokenize(campSlug);
  return favTokens.some(function(ft) { return campTokens.includes(ft); });
}
function stripLoyaltyPrefix(slug) {
  const s = String(slug || '');
  for (const { prefix } of Object.values(LOYALTY_PROGRAMS)) {
    if (s.startsWith(prefix)) return s.slice(prefix.length);
  }
  return s;
}

async function checkFavoritesAndNotify() {
  try {
    const campaigns = await fetchAllCampaigns('elite');
    console.log(`[CHECKFAV] campaigns=${campaigns.length} devices=${Object.keys(deviceFavorites).length}`);
    if (!campaigns.length) return;

    for (const [deviceId, favs] of Object.entries(deviceFavorites)) {
      await favCapStored(favs);
      const allFavSlugs = Object.keys(LOYALTY_PROGRAMS).flatMap((programKey) => favs[programKey] || []);
      const isFreeTier = !allFavSlugs.length;

      const ttW = trippelTrumfWindow();
      if (ttW) {
        const { dateKey, daysBefore, when } = ttW;
        const ttKey = daysBefore === 2
          ? `${deviceId}-trippeltrumf-${dateKey}`
          : `${deviceId}-trippeltrumf-${dateKey}-d${daysBefore}`;
        if (!sentKeysStore.has(ttKey)) {
          const tgChatIdTT = telegramDeviceStore.get(deviceId) || (favs.telegram ? telegramLinkStore.get(favs.telegram) : null);
          const ttMsg = `🔔 <b>Trippel Trumf er trolig ${when}!</b>\n\nHusk å skanne Trumf-kortet ditt i butikk (KIWI, MENY, SPAR, Joker m.fl.) for 3% bonus - 4% med Trumf Pay.`;
          if (tgChatIdTT) await sendTelegram(ttMsg, tgChatIdTT);
          if (favs.email) {
            const ttHtml = `<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;"><h2 style="color:#0F2340;">🔔 Trippel Trumf er trolig ${when}!</h2><p>Husk å skanne Trumf-kortet ditt i butikk (KIWI, MENY, SPAR, Joker m.fl.) for 3% bonus - 4% med Trumf Pay.</p></div>`;
            await sendEmail(favs.email, `🔔 Trippel Trumf er trolig ${when}!`, ttHtml);
          }
          await sentKeysStore.add(ttKey);
        }
      }

      const newCampaigns = [];
      if (isFreeTier) {
        if (!isWeeklyFallbackWindow()) continue;
        const topGeneral = pickWeeklyGeneralOffers(campaigns);
        for (const campaign of topGeneral) {
          const key = `${deviceId}-weekly-${weekKey()}-${campaign.slug}-${campaign.multiplier}`;
          if (sentKeysStore.has(key)) continue;
          newCampaigns.push(campaign);
          await sentKeysStore.add(key);
        }
      } else {
        for (const campaign of campaigns) {
          if (!campaign.slug) continue;
          const normalizedFavSlugs = allFavSlugs.map((s) => stripLoyaltyPrefix(s));
          const normalizedCampaignSlug = stripLoyaltyPrefix(campaign.slug);
          const exactMatch = normalizedFavSlugs.includes(normalizedCampaignSlug);
          const fuzzyMatchFound = normalizedFavSlugs.some((fav) => bvFuzzyMatch(fav, normalizedCampaignSlug));
          if (!exactMatch && !fuzzyMatchFound) continue;
          if ((campaign.multiplier ?? 1) <= 1) continue;
          const key = `${deviceId}-${campaign.slug}-${campaign.multiplier}`;
          if (sentKeysStore.has(key)) continue;
          newCampaigns.push(campaign);
          await sentKeysStore.add(key);
        }
      }
      if (!newCampaigns.length) continue;

      const tgLines = newCampaigns
        .sort((a, b) => (b.multiplier ?? 0) - (a.multiplier ?? 0))
        .map(c => bvTelegramLine(c))
        .join('\n');

      const headerText = isFreeTier
        ? (newCampaigns.length === 1
            ? `🔔 <b>Ukens beste tilbud: ${newCampaigns[0].title}</b>`
            : `🔔 <b>Ukens ${newCampaigns.length} beste tilbud</b>`)
        : (newCampaigns.length === 1
            ? `🔔 <b>${newCampaigns[0].title}</b> har ${newCampaigns[0].multiplier}x bonus akkurat nå!`
            : `🔔 <b>${newCampaigns.length} favorittbutikker har kampanje!</b>`);

      const msg = `${headerText}\n\n${tgLines}\n\n${BV_TG_REMINDER}${featuredCampaigns.telegramBlock()}`;

      const tgChatId = telegramDeviceStore.get(deviceId) || (favs.telegram ? telegramLinkStore.get(favs.telegram) : null);
      if (!tgChatId && favs.telegram) {
        console.log(`[CHECKFAV] ${deviceId}: @${favs.telegram} har ikke startet @bonusvarsel_varsel_bot ennå - kan ikke sende Telegram`);
      }
      const tgOk = tgChatId ? await sendTelegram(msg, tgChatId) : false;

      if (favs.email) {
        const htmlCards = newCampaigns
          .sort((a,b) => (b.multiplier??0)-(a.multiplier??0))
          .map(c => bvOfferCard(c))
          .join('');
        const emailHeader = isFreeTier
          ? (newCampaigns.length === 1 ? newCampaigns[0].title + ' er ukens beste tilbud!' : 'Ukens ' + newCampaigns.length + ' beste tilbud')
          : (newCampaigns.length === 1 ? newCampaigns[0].title + ' har kampanje!' : newCampaigns.length + ' favorittbutikker har kampanje!');
        const htmlMsg = `<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;"><h2 style="color:#0F2340;">🔔 ${emailHeader}</h2>${htmlCards}${BV_EMAIL_REMINDER}${featuredCampaigns.emailBlock()}</div>`;
        await sendEmail(
          favs.email,
          isFreeTier ? '🔔 Bonusvarsel – ukens beste tilbud!' : '🔔 Bonusvarsel – kampanje hos favorittene dine!',
          htmlMsg
        );
      }

      if (tgOk) console.log(`Varsel sendt: ${newCampaigns.length} kampanjer til ${favs.email || 'ingen email'}`);
    }
  } catch (e) {
    console.error('checkFavoritesAndNotify feil:', String(e));
  }
}

app.post("/dev/check-favorites", async (req, res) => {
  await checkFavoritesAndNotify();
  res.json({ ok: true, devices: Object.keys(deviceFavorites).length });
});

app.post("/dev/test-weekly-fallback", express.json(), async (req, res) => {
  try {
    const deviceId = req.headers["x-device-id"] || "default";
    const favs = deviceFavorites[deviceId];
    if (!favs) {
      return res.status(404).json({ ok: false, error: "Ingen enhet med denne x-device-id er registrert" });
    }

    const campaigns = await fetchAllCampaigns("elite");
    const topGeneral = pickWeeklyGeneralOffers(campaigns);

    if (!topGeneral.length) {
      return res.json({ ok: true, sent: false, reason: "Ingen kampanjer funnet akkurat nå" });
    }

    const tgLines = topGeneral.map((c) => bvTelegramLine(c)).join("\n");
    const msg = `🔔 <b>[TEST] ${topGeneral.length} tilbud du bør sjekke!</b>\n\n${tgLines}\n\n${BV_TG_REMINDER}${featuredCampaigns.telegramBlock()}\n\n<i>(Dette er en manuell test - den ekte ukentlige meldingen kommer fortsatt onsdag kl 18 som normalt.)</i>`;

    const tgChatId = telegramDeviceStore.get(deviceId) || (favs.telegram ? telegramLinkStore.get(favs.telegram) : null);
    const tgOk = tgChatId ? await sendTelegram(msg, tgChatId) : false;

    let emailOk = false;
    if (favs.email) {
      const htmlCards = topGeneral.map((c) => bvOfferCard(c)).join("");
      const htmlMsg = `<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;"><h2 style="color:#0F2340;">🔔 [TEST] ${topGeneral.length} tilbud du bør sjekke!</h2>${htmlCards}${BV_EMAIL_REMINDER}${featuredCampaigns.emailBlock()}<p style="color:#94A3B8;font-size:12px;">(Dette er en manuell test - den ekte ukentlige meldingen kommer fortsatt onsdag kl 18 som normalt.)</p></div>`;
      emailOk = await sendEmail(favs.email, "🔔 [TEST] Bonusvarsel – ukens tilbud", htmlMsg);
    }

    res.json({
      ok: true,
      sent: true,
      telegramSent: tgOk,
      emailSent: emailOk,
      campaigns: topGeneral.map((c) => ({ title: c.title, multiplier: c.multiplier, source: c.source })),
    });
  } catch (e) {
    console.error("[dev/test-weekly-fallback] feil:", e);
    res.status(500).json({ ok: false, error: String(e) });
  }
});

app.post("/dev/test-trippel-trumf", express.json(), async (req, res) => {
  try {
    const deviceId = req.headers["x-device-id"] || "default";
    const favs = deviceFavorites[deviceId];
    if (!favs) {
      return res.status(404).json({ ok: false, error: "Ingen enhet med denne x-device-id er registrert" });
    }

    const nextDate = TRIPPEL_TRUMF_PREDICTED_DATES_2026.find((d) => d >= trippelTrumfDateTomorrow()) || TRIPPEL_TRUMF_PREDICTED_DATES_2026[0];
    const ttMsg = `🔔 <b>[TEST] Trippel Trumf er trolig ${nextDate}!</b>\n\nHusk å skanne Trumf-kortet ditt i butikk (KIWI, MENY, SPAR, Joker m.fl.) for 3% bonus - 4% med Trumf Pay.\n\n<i>(Dette er en manuell test - den ekte varslingen skjer fortsatt automatisk.)</i>`;

    const tgChatId = telegramDeviceStore.get(deviceId) || (favs.telegram ? telegramLinkStore.get(favs.telegram) : null);
    const tgOk = tgChatId ? await sendTelegram(ttMsg, tgChatId) : false;

    let emailOk = false;
    if (favs.email) {
      const ttHtml = `<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;"><h2 style="color:#0F2340;">🔔 [TEST] Trippel Trumf er trolig ${nextDate}!</h2><p>Husk å skanne Trumf-kortet ditt i butikk (KIWI, MENY, SPAR, Joker m.fl.) for 3% bonus - 4% med Trumf Pay.</p><p style="color:#94A3B8;font-size:12px;">(Dette er en manuell test - den ekte varslingen skjer fortsatt automatisk.)</p></div>`;
      emailOk = await sendEmail(favs.email, "🔔 [TEST] Trippel Trumf er trolig " + nextDate, ttHtml);
    }

    res.json({ ok: true, sent: true, telegramSent: tgOk, emailSent: emailOk, predictedDate: nextDate });
  } catch (e) {
    console.error("[dev/test-trippel-trumf] feil:", e);
    res.status(500).json({ ok: false, error: String(e) });
  }
});


app.post("/dev/reset-sent-keys", async (req, res) => {
  state.sentCampaignKeys = new Set();
  await sentKeysStore.reset();
  res.json({ ok: true, message: "sentCampaignKeys nullstilt (minne + Firestore)", store: sentKeysStore.status() });
});

app.post("/dev/monitor-check", async (req, res) => {
  try {
    const result = await runMonitorCheck();
    res.json({ ok: true, result });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e) });
  }
});

const monitorIntervalMs = Number(process.env.MONITOR_INTERVAL_MS || 30 * 60 * 1000);
let checkFavoritesIntervalMs = Number(process.env.CHECK_FAVORITES_INTERVAL_MS || 30 * 60 * 1000);
initMonitor({ fetchAllCampaigns, sendTelegram });
startMonitor(monitorIntervalMs);

sentKeysStore.init();
sentKeysStore.warmUp().catch((e) => console.error('[sentKeysStore] warmUp error:', e));
telegramLinkStore.init();
telegramLinkStore.warmUp().catch((e) => console.error('[telegramLinkStore] warmUp error:', e));
telegramDeviceStore.init();
telegramDeviceStore.warmUp().catch((e) => console.error('[telegramDeviceStore] warmUp error:', e));

// ── Favoritt-varsel scheduler (mail + Telegram) — kjører UANSETT ENABLE_DEV_ROUTES ──
// Rettet: checkFavoritesAndNotify() ble tidligere KUN trigget manuelt via
// /dev/check-favorites og kjørte aldri av seg selv - derfor uteble mail/Telegram.
function startFavoritesScheduler() {
  checkFavoritesAndNotify()
    .then(() => console.log("Favoritter-sjekk (initial) kjørt OK"))
    .catch((e) => console.error("Favoritter-sjekk (initial) feilet:", e));

  setInterval(async () => {
    try {
      await checkFavoritesAndNotify();
      console.log("Favoritter-sjekk (scheduler) kjørt OK");
    } catch (e) {
      console.error("Favoritter-sjekk (scheduler) feilet:", e);
    }
  }, checkFavoritesIntervalMs);

  console.log(`Favoritt-scheduler startet, intervall=${checkFavoritesIntervalMs}ms`);
}

// Vent til lagrene (Firestore-backed) er varmet opp før første kjøring,
// slik at dedup-nøkler er lastet inn og vi ikke sender duplikater ved oppstart.
setTimeout(() => startFavoritesScheduler(), 10000);

app.listen(port, () => {
  console.log(`API running on http://127.0.0.1:${port}`);
  console.log(`DEV routes enabled: ${enableDevRoutes}`);
});
// deploy-trigger tir. 30 jun. 2026 00.08.24 CEST
