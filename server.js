const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const express = require('express');
const { WebSocketServer } = require('ws');
const { PLAYERS, TEAMS, SET_ORDER } = require('./data');

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
const SAVE = path.join(__dirname, 'state.json');
const VERSION = 3;

// ---------- player photos ----------
// Photos live in public/photos/. A file named after the player ("Virat Kohli.jpg" or "virat-kohli.png")
// is picked up automatically; the admin can also upload them from the Setup screen.
const PHOTO_DIR = path.join(__dirname, 'public', 'photos');
fs.mkdirSync(PHOTO_DIR, { recursive: true });
const slug = (n) => String(n).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
let photoMap = {}, photoAt = 0;
function loadPhotos(force) {
  if (!force && Date.now() - photoAt < 3000) return;
  photoAt = Date.now();
  const m = {};
  try {
    for (const f of fs.readdirSync(PHOTO_DIR)) {
      const mm = /^(.+)\.(jpe?g|png|webp)$/i.exec(f);
      if (!mm) continue;
      const st = fs.statSync(path.join(PHOTO_DIR, f));
      m[slug(mm[1])] = `/photos/${encodeURIComponent(f)}?v=${Math.floor(st.mtimeMs)}`;
    }
  } catch {}
  photoMap = m;
}
const LAN = Object.values(os.networkInterfaces()).flat()
  .filter((i) => i && i.family === 'IPv4' && !i.internal)
  .map((i) => `http://${i.address}:${PORT}`);

// ---------- IPL-style rules (all money in LAKHS; 100 lakh = 1 Cr) ----------
// Bid increments: up to 1 Cr +5L, 1-2 Cr +10L, 2-5 Cr +20L, above 5 Cr +25L
const incFor = (l) => (l < 100 ? 5 : l < 200 ? 10 : l < 500 ? 20 : 25);
const ALLOWED_BASES = [20, 30, 40, 50, 75, 100, 125, 150, 200];
const MIN_BASE = 20; // used for the "keep money to fill the minimum squad" rule
const suggestBase = (r) => (r >= 88 ? 200 : r >= 82 ? 150 : r >= 76 ? 100 : r >= 70 ? 75 : r >= 64 ? 50 : r >= 58 ? 30 : 20);

// Defaults sized for a 180-player pool and 10 teams.
const DEFAULTS = {
  purse: 10000,      // 100 Cr
  minSquad: 12, maxSquad: 18, maxOverseas: 6,
  openTimer: 25,     // seconds a fresh player waits for the first bid
  timer: 15,         // seconds after every bid
  resultPause: 6,    // seconds the SOLD/UNSOLD result stays on screen
  auto: true,        // fully automatic: auto hammer, auto next player, auto accelerated round
  bots: false
};

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function freshState(keep) {
  const ordered = [];
  SET_ORDER.forEach((s) => ordered.push(...shuffle(PLAYERS.filter((p) => p.set === s))));
  if (process.env.POOL_LIMIT) ordered.length = Math.min(ordered.length, +process.env.POOL_LIMIT); // testing only
  const settings = { ...DEFAULTS, ...(keep ? keep.settings : {}), bots: false };
  return {
    v: VERSION,
    phase: 'lobby', // lobby | live | ended
    round: 1, accelerated: false, paused: false, seq: 0,
    gapUntil: null, gapRemaining: null,
    settings,
    teams: TEAMS.map((t) => ({
      ...t,
      pin: (keep && keep.pins[t.id]) || String(1000 + Math.floor(Math.random() * 9000)),
      purse: settings.purse, players: [], overseas: 0
    })),
    players: ordered.map((p, i) => ({
      ...p, id: i + 1, status: 'pending', team: null, price: null, seq: null,
      suggested: suggestBase(p.rating),
      base: keep && keep.bases[p.name] != null ? keep.bases[p.name] : null
    })),
    current: null, log: [], evt: { id: 0 }
  };
}

let state;
try {
  state = JSON.parse(fs.readFileSync(SAVE, 'utf8'));
  if (state.v !== VERSION) state = freshState();
} catch { state = freshState(); }

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => fs.writeFile(SAVE, JSON.stringify(state), () => {}), 400);
}

// ---------- helpers ----------
const team = (id) => state.teams.find((t) => t.id === id);
const player = (id) => state.players.find((p) => p.id === id);
const fmt = (l) => {
  if (l < 100) return `₹${l} L`;
  const cr = l / 100;
  return `₹${Number.isInteger(cr) ? cr : +cr.toFixed(2)} Cr`;
};
const nextAmount = (c) => (c.bidder == null ? c.bid : c.bid + incFor(c.bid));
const nextPending = () => state.players.find((p) => p.status === 'pending');
const hasActive = () => !!(state.current && !state.current.result);
const addEvt = (e) => { state.evt = { id: state.evt.id + 1, ...e }; };
const gapMs = () => Math.max(1, state.settings.resultPause) * 1000;

function canBid(t, amount, p) {
  const s = state.settings;
  if (t.players.length >= s.maxSquad) return 'Squad is full';
  if (p.overseas && t.overseas >= s.maxOverseas) return `Overseas limit reached (${s.maxOverseas})`;
  const slotsStillNeeded = Math.max(0, s.minSquad - (t.players.length + 1));
  const reserve = slotsStillNeeded * MIN_BASE;
  if (amount > t.purse - reserve) {
    return reserve > 0
      ? `Not enough purse (must reserve ${fmt(reserve)} to fill the minimum squad)`
      : 'Not enough purse';
  }
  return null;
}

// ---------- auction flow ----------
function openPlayer(pid) {
  const p = player(pid);
  if (!p || p.status !== 'pending') return 'Player is not available';
  if (p.base == null) return 'Player has no base price';
  if (hasActive()) return 'Finish the current player first';
  const val = Math.round(p.base + Math.pow(p.rating / 100, 4) * 2600 * (0.7 + Math.random() * 0.6));
  const total = state.settings.openTimer * 1000;
  state.current = {
    playerId: pid, bid: p.base, bidder: null, history: [], val,
    call: 0, result: null, total, endsAt: Date.now() + total, remaining: null
  };
  state.paused = false;
  state.gapUntil = null; state.gapRemaining = null;
  addEvt({ type: 'open', playerId: pid });
  return null;
}

function placeBid(teamId, expected) {
  const c = state.current;
  if (state.phase !== 'live' || !c || c.result) return 'No player is on the block';
  if (state.paused) return 'Auction is paused';
  const t = team(teamId);
  if (!t) return 'Unknown team';
  if (c.bidder === teamId) return 'You already hold the highest bid';
  const amt = nextAmount(c);
  if (expected != null && expected !== amt) return 'Price just moved — try again';
  const err = canBid(t, amt, player(c.playerId));
  if (err) return err;
  c.bid = amt;
  c.bidder = teamId;
  c.history.push({ team: teamId, amount: amt, ts: Date.now() });
  c.call = 0;
  c.total = state.settings.timer * 1000;
  c.endsAt = Date.now() + c.total;
  addEvt({ type: 'bid', team: teamId, amount: amt });
  return null;
}

function hammer() {
  const c = state.current;
  if (!c || c.result) return 'Nothing to hammer';
  const p = player(c.playerId);
  p.seq = ++state.seq;
  if (c.bidder == null) {
    p.status = 'unsold';
    c.result = 'unsold';
    state.log.push({ ts: Date.now(), type: 'unsold', playerId: p.id });
    addEvt({ type: 'unsold', playerId: p.id });
  } else {
    const t = team(c.bidder);
    p.status = 'sold';
    p.team = t.id;
    p.price = c.bid;
    t.purse -= c.bid;
    t.players.push(p.id);
    if (p.overseas) t.overseas++;
    c.result = 'sold';
    state.log.push({ ts: Date.now(), type: 'sold', playerId: p.id, team: t.id, price: c.bid });
    addEvt({ type: 'sold', playerId: p.id, team: t.id, amount: c.bid });
  }
  c.endsAt = null; c.remaining = null; c.call = 0;
  state.paused = false;
  state.gapUntil = state.settings.auto ? Date.now() + gapMs() : null;
  state.gapRemaining = null;
  return null;
}

function reopenUnsold() {
  const un = state.players.filter((p) => p.status === 'unsold');
  if (!un.length) return 'No unsold players';
  un.forEach((p) => { p.status = 'pending'; p.seq = null; });
  state.round++;
  state.accelerated = true;
  state.current = null;
  state.gapUntil = state.settings.auto ? Date.now() + gapMs() : null;
  addEvt({ type: 'reopen', n: un.length });
  return null;
}

function endAuction() {
  state.phase = 'ended';
  state.current = null;
  state.paused = false;
  state.gapUntil = null; state.gapRemaining = null;
  addEvt({ type: 'end' });
}

// Brings the next player to the block; when the pool is empty it runs the
// accelerated round once (unsold players come back) and then ends the auction.
function advance() {
  if (state.phase !== 'live') return 'Auction is not live';
  if (hasActive()) return 'Finish the current player first';
  state.gapUntil = null; state.gapRemaining = null;
  const roomLeft = state.teams.some((t) => t.players.length < state.settings.maxSquad);
  if (!roomLeft) { endAuction(); return null; }
  const p = nextPending();
  if (p) return openPlayer(p.id);
  if (!state.accelerated && state.players.some((x) => x.status === 'unsold')) return reopenUnsold();
  endAuction();
  return null;
}

function undoBid() {
  const c = state.current;
  if (!c || c.result) return 'Nothing to undo';
  if (!c.history.length) return 'No bids to undo';
  c.history.pop();
  const last = c.history[c.history.length - 1];
  if (last) { c.bid = last.amount; c.bidder = last.team; }
  else { c.bid = player(c.playerId).base; c.bidder = null; }
  c.call = 0;
  c.total = (last ? state.settings.timer : state.settings.openTimer) * 1000;
  c.endsAt = Date.now() + c.total;
  addEvt({ type: 'undo' });
  return null;
}

function togglePause() {
  if (state.phase !== 'live') return 'Auction is not live';
  const c = state.current, now = Date.now();
  if (!state.paused) {
    state.paused = true;
    if (c && !c.result && c.endsAt) c.remaining = Math.max(0, c.endsAt - now);
    if (state.gapUntil) state.gapRemaining = Math.max(0, state.gapUntil - now);
  } else {
    state.paused = false;
    if (c && !c.result && c.remaining != null) { c.endsAt = now + c.remaining; c.remaining = null; }
    if (state.gapRemaining != null) { state.gapUntil = now + state.gapRemaining; state.gapRemaining = null; }
  }
  addEvt({ type: state.paused ? 'pause' : 'resume' });
  return null;
}

function humanTeams() {
  const set = new Set();
  for (const c of clients) if (c.auth && c.auth.role === 'team') set.add(c.auth.team);
  return set;
}

// ---------- publishing ----------
const clients = new Set();

function publicState(admin) {
  const s = state;
  loadPhotos();
  return {
    lan: admin ? LAN : undefined,
    serverTime: Date.now(),
    phase: s.phase, round: s.round, paused: s.paused, settings: s.settings,
    gapUntil: s.gapUntil, gapRemaining: s.gapRemaining,
    allowedBases: ALLOWED_BASES,
    teams: s.teams.map((t) => {
      const o = { id: t.id, code: t.code, name: t.name, color: t.color, text: t.text, purse: t.purse, players: t.players, overseas: t.overseas };
      if (admin) o.pin = t.pin;
      return o;
    }),
    players: s.players.map((p) => ({ ...p, photo: photoMap[slug(p.name)] || null })),
    current: s.current,
    log: s.log.slice(-80),
    evt: s.evt,
    humans: [...humanTeams()],
    viewers: clients.size
  };
}

function broadcast() {
  for (const c of clients) {
    if (c.readyState === 1) {
      c.send(JSON.stringify({ type: 'state', state: publicState(!!(c.auth && c.auth.role === 'admin')) }));
    }
  }
  save();
}

// ---------- message handling ----------
const ADMIN_ONLY = new Set([
  'settings', 'start', 'next', 'pause', 'undo', 'sell', 'unsold', 'auto', 'bots',
  'reopen', 'end', 'reset', 'setBase', 'bulkBase', 'suggestBase'
]);

function pickPlayers(ids) {
  return Array.isArray(ids) ? state.players.filter((p) => ids.includes(p.id)) : state.players;
}

function handle(ws, m) {
  const a = ws.auth || { role: 'viewer' };
  const isAdmin = a.role === 'admin';
  if (ADMIN_ONLY.has(m.type) && !isAdmin) return 'Admin access required';

  switch (m.type) {
    case 'login': {
      if (m.role === 'admin') {
        if (m.password !== ADMIN_PASSWORD) {
          ws.send(JSON.stringify({ type: 'auth', ok: false, error: 'Wrong admin password' }));
          return null;
        }
        ws.auth = { role: 'admin' };
      } else if (m.role === 'team') {
        const t = team(m.team);
        if (!t || String(m.pin) !== t.pin) {
          ws.send(JSON.stringify({ type: 'auth', ok: false, error: 'Wrong team or PIN' }));
          return null;
        }
        ws.auth = { role: 'team', team: t.id };
      } else {
        ws.auth = { role: 'viewer' };
      }
      ws.send(JSON.stringify({ type: 'auth', ok: true, role: ws.auth.role, team: ws.auth.team || null }));
      return null;
    }

    case 'bid': {
      const teamId = isAdmin ? m.team : a.role === 'team' ? a.team : null;
      if (!teamId) return 'Log in as a team owner to bid';
      return placeBid(teamId, m.amount);
    }

    // ----- setup (lobby only) -----
    case 'settings': {
      if (state.phase !== 'lobby') return 'Settings are locked once the auction starts';
      const n = (v, lo, hi, d) => { v = parseInt(v, 10); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
      const s = state.settings;
      s.purse = n(m.purse, 500, 100000, s.purse);
      s.minSquad = n(m.minSquad, 1, 30, s.minSquad);
      s.maxSquad = Math.max(s.minSquad, n(m.maxSquad, 1, 40, s.maxSquad));
      s.maxOverseas = n(m.maxOverseas, 0, 20, s.maxOverseas);
      s.openTimer = n(m.openTimer, 5, 180, s.openTimer);
      s.timer = n(m.timer, 5, 120, s.timer);
      s.resultPause = n(m.resultPause, 1, 30, s.resultPause);
      if (typeof m.auto === 'boolean') s.auto = m.auto;
      state.teams.forEach((t) => { t.purse = s.purse; });
      return null;
    }

    case 'setBase': {
      if (state.phase !== 'lobby') return 'Base prices are locked once the auction starts';
      const p = player(+m.id);
      if (!p) return 'Unknown player';
      const b = m.base === null || m.base === '' || m.base === undefined ? null : +m.base;
      if (b !== null && !ALLOWED_BASES.includes(b)) return 'Invalid base price';
      p.base = b;
      return null;
    }

    case 'bulkBase': {
      if (state.phase !== 'lobby') return 'Base prices are locked once the auction starts';
      const b = +m.base;
      if (!ALLOWED_BASES.includes(b)) return 'Invalid base price';
      pickPlayers(m.ids).forEach((p) => { p.base = b; });
      return null;
    }

    case 'suggestBase': {
      if (state.phase !== 'lobby') return 'Base prices are locked once the auction starts';
      pickPlayers(m.ids).forEach((p) => { if (!m.onlyUnset || p.base == null) p.base = p.suggested; });
      return null;
    }

    case 'start': {
      if (state.phase !== 'lobby') return 'Auction already started';
      const missing = state.players.filter((p) => p.base == null).length;
      if (missing) return `${missing} player${missing > 1 ? 's' : ''} still need a base price`;
      state.phase = 'live';
      state.gapUntil = state.settings.auto ? Date.now() + 4000 : null;
      addEvt({ type: 'start' });
      return null;
    }

    // ----- live control -----
    case 'next': {
      if (state.phase !== 'live') return 'Auction is not live';
      if (m.playerId) { state.gapUntil = null; return openPlayer(+m.playerId); }
      return advance();
    }

    case 'pause': return togglePause();
    case 'undo': return undoBid();

    case 'sell': {
      const c = state.current;
      if (!c || c.result) return 'Nothing on the block';
      if (c.bidder == null) return 'No bids placed — use UNSOLD';
      return hammer();
    }

    case 'unsold': {
      const c = state.current;
      if (!c || c.result) return 'Nothing on the block';
      if (c.bidder != null) return 'Bids exist — sell it, or Undo the bids first';
      return hammer();
    }

    case 'auto': {
      state.settings.auto = !state.settings.auto;
      if (state.phase === 'live') {
        if (state.settings.auto && !hasActive() && !state.paused) state.gapUntil = Date.now() + 2000;
        if (!state.settings.auto) { state.gapUntil = null; state.gapRemaining = null; }
      }
      return null;
    }
    case 'bots': state.settings.bots = !state.settings.bots; return null;

    case 'reopen': {
      if (state.phase !== 'live') return 'Auction is not live';
      if (hasActive()) return 'Finish the current player first';
      return reopenUnsold();
    }

    case 'end':
      if (state.phase !== 'live') return 'The auction is not live';
      // a player still on the block is settled first: sold to the top bidder, or unsold if nobody bid
      if (hasActive()) hammer();
      endAuction();
      return null;

    case 'reset': {
      const keep = { pins: {}, bases: {}, settings: state.settings };
      state.teams.forEach((t) => { keep.pins[t.id] = t.pin; });
      state.players.forEach((p) => { keep.bases[p.name] = p.base; });
      state = freshState(keep);
      addEvt({ type: 'reset' });
      return null;
    }

    default:
      return null;
  }
}

// ---------- automation tick ----------
setInterval(() => {
  if (state.phase !== 'live' || state.paused) return;
  const s = state.settings, c = state.current, now = Date.now();
  let changed = false;
  if (c && !c.result) {
    if (s.auto && c.endsAt) {
      const rem = c.endsAt - now;
      if (rem <= 0) { hammer(); changed = true; }                         // timer over → sold / unsold automatically
      else if (c.bidder) {                                                // automatic "going once / going twice"
        if (rem <= 3000 && c.call < 2) { c.call = 2; addEvt({ type: 'call', n: 2 }); changed = true; }
        else if (rem <= 6000 && c.call < 1) { c.call = 1; addEvt({ type: 'call', n: 1 }); changed = true; }
      }
    }
  } else if (s.auto && state.gapUntil && now >= state.gapUntil) {         // result shown long enough → next player
    advance();
    changed = true;
  }
  if (changed) broadcast();
}, 250);

// demo bots: teams without a logged-in owner bid automatically
setInterval(() => {
  const s = state, c = s.current;
  if (!s.settings.bots || s.phase !== 'live' || !c || c.result || s.paused) return;
  const p = player(c.playerId);
  const amt = nextAmount(c);
  if (amt > c.val) return;
  const humans = humanTeams();
  const elig = s.teams.filter((t) => !humans.has(t.id) && t.id !== c.bidder && !canBid(t, amt, p));
  if (!elig.length || Math.random() > 0.6) return;
  const t = elig[Math.floor(Math.random() * elig.length)];
  if (!placeBid(t.id, amt)) broadcast();
}, 700);

// ---------- server ----------
const app = express();

// admin-only photo upload: POST /api/photo/<playerId> with the image as the raw body
app.post('/api/photo/:id', express.raw({ type: 'image/*', limit: '6mb' }), (req, res) => {
  if (req.get('x-admin-password') !== ADMIN_PASSWORD) return res.status(403).json({ error: 'Admin only' });
  const p = player(+req.params.id);
  if (!p) return res.status(404).json({ error: 'Unknown player' });
  const type = String(req.get('content-type') || '').split(';')[0].trim();
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[type];
  if (!ext) return res.status(415).json({ error: 'Use a JPG, PNG or WEBP image' });
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Empty file' });
  const s = slug(p.name);
  try {
    for (const f of fs.readdirSync(PHOTO_DIR)) {
      const mm = /^(.+)\.(jpe?g|png|webp)$/i.exec(f);
      if (mm && slug(mm[1]) === s) fs.unlinkSync(path.join(PHOTO_DIR, f));
    }
    fs.writeFileSync(path.join(PHOTO_DIR, `${s}.${ext}`), req.body);
  } catch (e) { return res.status(500).json({ error: 'Could not save the photo' }); }
  loadPhotos(true);
  broadcast();
  res.json({ ok: true });
});
app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.status === 413 ? 'Image is too large' : 'Upload failed' }));

app.use(express.static(path.join(__dirname, 'public')));
const server = http.createServer(app);
const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  ws.auth = { role: 'viewer' };
  clients.add(ws);
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    let err = null;
    try { err = handle(ws, m); } catch (e) { console.error(e); err = 'Server error'; }
    if (err) ws.send(JSON.stringify({ type: 'error', message: err }));
    else broadcast();
  });
  ws.on('close', () => { clients.delete(ws); broadcast(); });
  ws.send(JSON.stringify({ type: 'state', state: publicState(false) }));
});

server.listen(PORT, () => {
  console.log(`\n  Live Auction running →  http://localhost:${PORT}`);
  LAN.forEach((u) => console.log(`  Other devices on your Wi-Fi →  ${u}`));
  console.log(`  Admin password: ${ADMIN_PASSWORD}  (set ADMIN_PASSWORD env var to change)\n`);
});
