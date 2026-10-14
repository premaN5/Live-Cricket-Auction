(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ROLE = { BAT: 'Batter', BOWL: 'Bowler', AR: 'All-rounder', WK: 'WK-Batter' };
  const ROLE_ORDER = ['WK', 'BAT', 'AR', 'BOWL'];
  const ROLE_PLURAL = { WK: 'Wicketkeepers', BAT: 'Batters', AR: 'All-rounders', BOWL: 'Bowlers' };
  const SETS = ['Marquee', 'Batters', 'Wicketkeepers', 'All-rounders', 'Fast Bowlers', 'Spinners'];
  const MIN_BASE = 20;

  let S = null;                       // latest server state
  let me = { role: 'viewer', team: null };
  let view = 'room';
  let offset = 0;                     // serverTime - clientTime
  let ws = null, connected = false;
  let lastEvt = null, popNext = false;
  let loginTab = 'team', loginErr = '';
  let pendingAuth = null;
  let entered = false;                // false → start screen (shown first, and again after logout)
  try { entered = sessionStorage.getItem('entered') === '1' || !!sessionStorage.getItem('auth'); } catch {}
  let confirmCb = null, photoTarget = null;
  let adminTeam = '';
  let soldTeam = 'all';
  let newestSeq = 0;
  let muted = false;
  try { muted = localStorage.getItem('muted') === '1'; } catch {}
  const filters = { q: '', status: 'all', role: 'all' };
  const bf = { q: '', set: 'all', role: 'all', status: 'all' };

  // ---------- helpers ----------
  const fmt = (l) => {
    if (l == null) return '—';
    if (l < 100) return `₹${l} L`;
    const cr = l / 100;
    return `₹${Number.isInteger(cr) ? cr : +cr.toFixed(2)} Cr`;
  };
  const incFor = (l) => (l < 100 ? 5 : l < 200 ? 10 : l < 500 ? 20 : 25);
  const nextAmt = (c) => (c.bidder == null ? c.bid : c.bid + incFor(c.bid));
  const pl = (id) => S.players.find((p) => p.id === id);
  const tm = (id) => S.teams.find((t) => t.id === id);
  const initials = (n) => n.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  const slug = (n) => String(n).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  // round avatar: initials underneath, the player's photo on top when one exists
  const av = (p, cls) => `<div class="${cls}">${esc(initials(p.name))}${p.photo ? `<img src="${esc(p.photo)}" alt="" onerror="this.remove()">` : ''}</div>`;
  function enter() { entered = true; try { sessionStorage.setItem('entered', '1'); } catch {} }
  const badge = (t) => `<span class="tb" style="background:${t.color};color:${t.text}">${esc(t.code)}</span>`;
  const send = (type, data = {}) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type, ...data })); };
  const isLobby = () => S && S.phase === 'lobby';

  function toast(msg, kind = '') {
    const d = document.createElement('div');
    d.className = 'toast ' + kind;
    d.textContent = msg;
    $('#toasts').appendChild(d);
    setTimeout(() => d.remove(), 3800);
  }

  function confetti(color) {
    const fx = $('#fx');
    if (!fx) return;
    const cols = [color || '#f5c518', '#f5c518', '#ffdd6b', '#ffffff', '#3aa0ff'];
    for (let i = 0; i < 70; i++) {
      const d = document.createElement('i');
      d.className = 'cf';
      d.style.left = Math.random() * 100 + 'vw';
      d.style.background = cols[i % cols.length];
      d.style.setProperty('--dx', (Math.random() * 240 - 120) + 'px');
      d.style.setProperty('--rot', (Math.random() * 900 - 450) + 'deg');
      d.style.animationDuration = 1.8 + Math.random() * 1.6 + 's';
      d.style.animationDelay = Math.random() * 0.4 + 's';
      fx.appendChild(d);
      setTimeout(() => d.remove(), 4200);
    }
  }

  let actx = null;
  function beep(freq = 660, dur = 0.09, type = 'sine', delay = 0) {
    if (muted) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      const o = actx.createOscillator(), g = actx.createGain();
      o.type = type; o.frequency.value = freq; g.gain.value = 0.05;
      o.connect(g); g.connect(actx.destination);
      o.start(actx.currentTime + delay); o.stop(actx.currentTime + delay + dur);
    } catch {}
  }

  // ---------- connection ----------
  function connect() {
    ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host);
    ws.onopen = () => {
      connected = true;
      let saved = null;
      try { saved = JSON.parse(sessionStorage.getItem('auth') || 'null'); } catch {}
      if (saved) { pendingAuth = saved; send('login', saved); } else send('login', { role: 'viewer' });
      render();
    };
    ws.onclose = () => { connected = false; render(); setTimeout(connect, 1500); };
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.type === 'state') onState(m.state);
      else if (m.type === 'auth') onAuth(m);
      else if (m.type === 'error') toast(m.message, 'err');
    };
  }

  function onAuth(m) {
    if (m.ok) {
      me = { role: m.role, team: m.team };
      if (m.role !== 'viewer') enter();
      if (m.role !== 'viewer' && pendingAuth) { try { sessionStorage.setItem('auth', JSON.stringify(pendingAuth)); } catch {} }
      if ($('#modal').innerHTML) { closeModal(); toast(m.role === 'admin' ? 'Logged in as Admin' : m.role === 'team' ? 'Logged in as team owner' : 'Watching live', 'ok'); }
      if (view === 'my' && m.role !== 'team') view = 'room';
      render();
    } else {
      try { sessionStorage.removeItem('auth'); } catch {}
      loginErr = m.error || 'Login failed';
      if ($('#modal').innerHTML) openLogin(); else toast(loginErr, 'err');
    }
  }

  function onState(s) {
    S = s;
    offset = s.serverTime - Date.now();
    if (lastEvt === null) lastEvt = s.evt.id;
    else if (s.evt.id !== lastEvt) { lastEvt = s.evt.id; reactEvt(s.evt); }
    render();
  }

  function reactEvt(e) {
    const p = e.playerId ? pl(e.playerId) : null;
    switch (e.type) {
      case 'bid': popNext = true; beep(720, 0.08); break;
      case 'sold': {
        const t = tm(e.team);
        toast(`SOLD! ${p.name} → ${t.name} for ${fmt(e.amount)}`, 'ok');
        beep(520, 0.12, 'square'); beep(780, 0.12, 'square', 0.14); beep(1040, 0.25, 'square', 0.28);
        confetti(t.color);
        break;
      }
      case 'unsold': toast(`${p.name} goes UNSOLD`, 'err'); beep(220, 0.35, 'sawtooth'); break;
      case 'open': beep(440, 0.1); beep(660, 0.1, 'sine', 0.12); break;
      case 'call': beep(300, 0.2, 'triangle'); break;
      case 'pause': toast('Auction paused'); break;
      case 'resume': toast('Auction resumed'); break;
      case 'undo': toast('Last bid was withdrawn'); break;
      case 'start': toast('The auction has begun!', 'ok'); beep(523, 0.15, 'square'); beep(784, 0.3, 'square', 0.18); break;
      case 'reopen': toast(`Accelerated round: ${e.n} unsold players are back in the pool`); break;
      case 'end': toast('The auction has ended', 'ok'); confetti(); break;
      case 'reset': toast('Auction was reset'); break;
    }
  }

  // ---------- rendering ----------
  function render() {
    const ae = document.activeElement;
    if (ae && ae.closest && ae.closest('#settingsForm')) return; // don't clobber typed numbers
    const app = $('#app');
    if (!S) { app.innerHTML = `<div class="wrap"><div class="panel stage-empty"><div class="big">🏏</div><h2>${connected ? 'Loading…' : 'Connecting to auction…'}</h2></div></div>`; return; }
    if (!entered) { app.innerHTML = landing(); return; }
    const keep = ae && ae.id ? { id: ae.id, s: ae.selectionStart, e: ae.selectionEnd } : null;
    const sy = window.scrollY;
    const bw = $('#basewrap'), bs = bw ? bw.scrollTop : 0;
    app.innerHTML = header() + `<div class="wrap">${body()}</div>`;
    const nb = $('#basewrap'); if (nb) nb.scrollTop = bs;
    if (keep) {
      const el = document.getElementById(keep.id);
      if (el) { el.focus(); try { if (keep.s != null && el.setSelectionRange) el.setSelectionRange(keep.s, keep.e); } catch {} }
    }
    window.scrollTo(0, sy);
    if (popNext) { const a = $('#amt'); if (a) a.classList.add('pop'); popNext = false; }
    tick();
  }

  function landing() {
    const st = S.phase === 'live' ? '<span class="pill" style="color:var(--green)">● Auction is LIVE</span>'
      : S.phase === 'ended' ? '<span class="pill">Auction has ended</span>' : '<span class="pill">Auction not started yet</span>';
    return `<div class="landing"><div class="lcard">
      <div class="logo big"><span class="dot ${connected ? '' : 'off'}"></span><span>Live <b>Auction</b></span></div>
      <p class="lsub">${S.players.length} players · ${S.teams.length} franchises</p>
      <div style="margin:4px 0 18px">${st}</div>
      <div class="lbtns">
        <button class="btn primary" data-act="landLogin" data-t="team">🏏 Team owner login</button>
        <button class="btn" data-act="landLogin" data-t="admin">🛡 Admin login</button>
        <button class="btn ghost" data-act="watch">👀 Just watch live</button>
      </div></div></div>`;
  }

  function header() {
    const tabs = [['room', isLobby() && me.role === 'admin' ? 'Setup' : 'Auction Room'], ['sold', 'Sold List'], ['teams', 'Teams'], ['players', 'Players']];
    if (me.role === 'team') tabs.push(['my', 'My Team']);
    const mine = me.role === 'team' && tm(me.team);
    const who = me.role === 'admin' ? `<span class="badge admin">ADMIN</span>`
      : mine ? badge(mine) : `<span class="badge">Viewer</span>`;
    return `<div class="hdr">
      <div class="logo"><span class="dot ${connected ? '' : 'off'}"></span><span>Live <b>Auction</b></span></div>
      <div class="nav">${tabs.map(([k, l]) => `<button class="${view === k ? 'on' : ''}" data-act="nav" data-v="${k}">${l}</button>`).join('')}</div>
      <div class="who">
        <button class="btn sm ghost" data-act="mute" title="Sound">${muted ? '🔇' : '🔊'}</button>
        ${who}
        ${me.role === 'viewer' ? `<button class="btn sm primary" data-act="login">Login</button>` : `<button class="btn sm" data-act="logout">Logout</button>`}
      </div></div>`;
  }

  function body() {
    if (view === 'sold') return soldView();
    if (view === 'teams') return teamsView();
    if (view === 'players') return playersView();
    if (view === 'my' && me.role === 'team') return myTeamView();
    return roomView();
  }

  // ----- room -----
  function roomView() {
    if (S.phase === 'lobby') return me.role === 'admin' ? setupView() : waitingView();
    const sold = S.players.filter((p) => p.status === 'sold').length;
    const uns = S.players.filter((p) => p.status === 'unsold').length;
    const pend = S.players.filter((p) => p.status === 'pending').length;
    return `<div class="progress">
        <span class="pill">Round <b>${S.round}</b></span>
        <span class="pill">Sold <b>${sold}</b></span>
        <span class="pill">Unsold <b>${uns}</b></span>
        <span class="pill">In pool <b>${pend}</b></span>
        <span class="pill">Watching <b>${S.viewers}</b></span>
        ${S.settings.auto ? '<span class="pill" style="color:var(--green)">⚡ <b>Auto mode</b></span>' : '<span class="pill" style="color:var(--red)"><b>Manual mode</b></span>'}
        ${S.paused ? '<span class="pill" style="color:var(--red)"><b>⏸ PAUSED</b></span>' : ''}
      </div>
      <div class="room">
        <div>${stageSection()}${me.role === 'admin' ? adminPanel() : ''}</div>
        <div class="side">${queuePanel()}${historyPanel()}${pursesPanel()}${recentPanel()}</div>
      </div>`;
  }

  function waitingView() {
    const set = S.players.filter((p) => p.base != null).length;
    return `<div class="panel stage-empty">
        <div class="big">🏏</div><h2>The auction hasn't started yet</h2>
        <p>The admin is getting things ready (base prices fixed for <b>${set}</b> of ${S.players.length} players). The auction starts automatically once the admin presses Start — just keep this page open.</p>
        ${me.role === 'viewer' ? '<p><button class="btn primary" data-act="login">Team owner login</button></p>' : ''}
      </div>
      <div class="panel" style="margin-top:18px"><h3>Teams in the room</h3>
        <div class="grid">${S.teams.map((t) => `<div class="prow">${badge(t)}<span style="flex:1">${esc(t.name)}</span><span class="online ${S.humans.includes(t.id) ? 'on' : ''}"></span></div>`).join('')}</div>
      </div>`;
  }

  // ----- admin setup (lobby) -----
  function baseRows() {
    const q = bf.q.toLowerCase();
    return S.players.filter((p) =>
      (bf.set === 'all' || p.set === bf.set) && (bf.role === 'all' || p.role === bf.role) &&
      (bf.status === 'all' || (bf.status === 'unset' ? p.base == null : p.base != null)) &&
      (!q || p.name.toLowerCase().includes(q) || p.country.toLowerCase().includes(q)));
  }

  function baseTable() {
    const rows = baseRows();
    return `<table><tr><th>#</th><th>Photo</th><th>Player</th><th>Role</th><th>Country</th><th>Set</th><th>Rating</th><th>Suggested</th><th>Base price</th></tr>
      ${rows.map((p) => `<tr><td>${p.id}</td><td><div class="phcell">${av(p, 'mini')}<button class="btn sm" data-act="pickPhoto" data-id="${p.id}" title="Upload photo">📷</button></div></td><td><b>${esc(p.name)}</b></td><td>${ROLE[p.role]}</td><td>${esc(p.country)}${p.overseas ? ' ✈' : ''}</td><td>${esc(p.set)}</td><td>${p.rating}</td><td class="sug">${fmt(p.suggested)}</td>
        <td><select id="b_${p.id}" data-bid="${p.id}" class="${p.base == null ? 'unset' : ''}"><option value="">— set —</option>${S.allowedBases.map((b) => `<option value="${b}" ${p.base === b ? 'selected' : ''}>${fmt(b)}</option>`).join('')}</select></td></tr>`).join('')}
      </table>${rows.length ? '' : '<div class="empty" style="padding:14px">No players match.</div>'}`;
  }

  function setupView() {
    const s = S.settings, total = S.players.length;
    const set = S.players.filter((p) => p.base != null).length, missing = total - set;
    const ready = missing === 0;
    return `
      <div class="panel startbar">
        <div class="meter"><b>${set} / ${total}</b> base prices fixed
          <div class="bar"><i style="width:${(set / total) * 100}%"></i></div></div>
        <button class="btn primary go" data-act="start" ${ready ? '' : 'disabled'}>▶ Start auction</button>
      </div>
      <div class="steps">
        <div class="step done"><i>1</i>Set auction rules</div>
        <div class="step ${ready ? 'done' : ''}"><i>2</i>Fix base price for all ${total} players</div>
        <div class="step"><i>3</i>Share team PINs</div>
        <div class="step"><i>4</i>Press Start — everything else is automatic</div>
      </div>
      <div class="two">
        <div class="panel">
          <h3><span class="num">1</span>Auction rules</h3>
          <div id="settingsForm">
            <div class="form2">
              <div><label>Purse per team (₹ Cr)</label><input id="f_purse" type="number" step="0.5" min="5" value="${s.purse / 100}"></div>
              <div><label>Min squad size</label><input id="f_min" type="number" min="1" value="${s.minSquad}"></div>
              <div><label>Max squad size</label><input id="f_max" type="number" min="1" value="${s.maxSquad}"></div>
              <div><label>Max overseas players</label><input id="f_os" type="number" min="0" value="${s.maxOverseas}"></div>
              <div><label>Wait for first bid (sec)</label><input id="f_open" type="number" min="5" value="${s.openTimer}"></div>
              <div><label>Timer after every bid (sec)</label><input id="f_timer" type="number" min="5" value="${s.timer}"></div>
              <div><label>Result pause (sec)</label><input id="f_pause" type="number" min="1" value="${s.resultPause}"></div>
              <div><label>Mode</label><select id="f_auto"><option value="1" ${s.auto ? 'selected' : ''}>⚡ Fully automatic</option><option value="0" ${!s.auto ? 'selected' : ''}>Manual hammer</option></select></div>
            </div>
            <div class="arow">
              <button class="btn sm" data-act="preset" data-p="std">Standard (100 Cr · 12–18 · 6 OS)</button>
              <button class="btn sm" data-act="preset" data-p="full">Full IPL (120 Cr · 18–25 · 8 OS)</button>
            </div>
          </div>
          <div class="autoinfo">⚡ In automatic mode the timer ends the bidding: highest bidder gets the player (automatic “going once / twice”), no bid means unsold, and the next player starts by itself.</div>
        </div>
        <div class="panel">
          <h3><span class="num">3</span>Team login PINs</h3>
          <table class="pintbl"><tr><th>Franchise</th><th>PIN</th><th>Online</th></tr>
          ${S.teams.map((t) => `<tr><td>${badge(t)} ${esc(t.name)}</td><td>${t.pin}</td><td><span class="online ${S.humans.includes(t.id) ? 'on' : ''}"></span></td></tr>`).join('')}
          </table>
          <p class="hint">Give each owner their PIN. Anyone who can open the site and knows a PIN can log in as that franchise. Viewers need no login.</p>
          <p class="hint">Owners on the same Wi-Fi open: ${(S.lan && S.lan.length ? S.lan : [location.origin]).map((a) => `<b>${esc(a)}</b>`).join(' or ')}</p>
        </div>
      </div>
      <div class="panel">
        <h3><span class="num">2</span>Fix the base price for every player</h3>
        <div class="bulk">
          <span style="color:var(--muted);font-size:13px">Apply to the rows shown below:</span>
          <select id="bulkBase">${S.allowedBases.map((b) => `<option value="${b}">${fmt(b)}</option>`).join('')}</select>
          <button class="btn sm" data-act="applyBulk">Apply</button>
          <span style="flex:1"></span>
          <button class="btn sm" data-act="bulkPhotos" title="Pick many photos at once. Each file must be named after the player, e.g. virat-kohli.jpg">📷 Upload photos (${S.players.filter((p) => p.photo).length}/${S.players.length})</button>
          <button class="btn sm" data-act="suggestUnset">✨ Fill unset with suggested</button>
          <button class="btn sm" data-act="suggestAll">Use suggested for all</button>
        </div>
        <div class="filters f4">
          <input id="bf_q" placeholder="Search player or country…" value="${esc(bf.q)}">
          <select id="bf_set"><option value="all">All sets</option>${SETS.map((x) => `<option ${bf.set === x ? 'selected' : ''}>${x}</option>`).join('')}</select>
          <select id="bf_role"><option value="all">All roles</option>${ROLE_ORDER.map((r) => `<option value="${r}" ${bf.role === r ? 'selected' : ''}>${ROLE_PLURAL[r]}</option>`).join('')}</select>
          <select id="bf_status"><option value="all">Set &amp; unset</option><option value="unset" ${bf.status === 'unset' ? 'selected' : ''}>Only unset (${missing})</option><option value="set" ${bf.status === 'set' ? 'selected' : ''}>Only set</option></select>
        </div>
        <div id="basewrap">${baseTable()}</div>
      </div>`;
  }

  // ----- live room -----
  function gapText() {
    if (S.phase !== 'live' || !S.settings.auto) return '';
    const left = S.paused ? S.gapRemaining : S.gapUntil ? S.gapUntil - (Date.now() + offset) : null;
    if (left == null) return '';
    return `<div class="gapline">${S.paused ? '⏸ Paused' : `Next player in <b id="gap">${Math.max(0, Math.ceil(left / 1000))}</b>s`}</div>`;
  }

  function stageSection() {
    const c = S.current;
    if (!c) {
      if (S.phase === 'ended') return endedPanel();
      const nx = S.players.find((p) => p.status === 'pending');
      return `<div class="panel stage-empty"><div class="big">🏏</div>
        <h2>${S.round > 1 ? 'Accelerated round' : 'Get ready!'}</h2>
        <p>The next player is about to come to the block.</p>
        ${gapText()}
        ${nx ? `<p>Up next: <b>${esc(nx.name)}</b> · ${esc(nx.set)} · base ${fmt(nx.base)}</p>` : ''}</div>`;
    }
    const p = pl(c.playerId), holder = c.bidder ? tm(c.bidder) : null;
    const stamp = c.result === 'sold' ? `<div class="stamp sold">SOLD<small>${fmt(c.bid)} · ${esc(holder.code)}</small></div>`
      : c.result === 'unsold' ? `<div class="stamp unsold">UNSOLD</div>` : '';
    const showTimer = !c.result && (c.endsAt != null || c.remaining != null);
    let result = '';
    if (c.result === 'sold') result = `<div class="soldbanner" style="background:${holder.color};color:${holder.text};border-color:${holder.color}">🔨 SOLD to ${esc(holder.name)}<small>for ${fmt(c.bid)} · base was ${fmt(p.base)}</small></div>${gapText()}`;
    else if (c.result === 'unsold') result = `<div class="soldbanner un">No bids — ${esc(p.name)} goes unsold<small>may return in the accelerated round</small></div>${gapText()}`;
    return `<div class="stage">
      <div class="pcard ${p.overseas ? 'os' : ''} ${holder && !c.result ? 'lead' : ''}" ${holder ? `style="--lead:${holder.color}"` : ''}>
        <div class="pset">${esc(p.set)} · Round ${S.round}</div>
        ${av(p, 'avatar')}
        <h2>${esc(p.name)}</h2>
        <div class="chips">
          <span class="chip role">${ROLE[p.role]}</span>
          ${p.style ? `<span class="chip">${p.style}</span>` : ''}
          <span class="chip">${esc(p.country)}</span>
          ${p.overseas ? '<span class="chip os">OVERSEAS</span>' : ''}
        </div>
        <div class="rating"><span>Rating</span><div class="bar"><i style="width:${p.rating}%"></i></div><b>${p.rating}</b></div>
        <div class="base">Base price<b>${fmt(p.base)}</b></div>
        ${stamp}
      </div>
      <div class="panel bidpanel">
        <div class="lbl">${c.result ? 'FINAL PRICE' : 'CURRENT BID'}</div>
        <div class="amt" id="amt">${fmt(c.bid)}</div>
        ${c.result ? result : `<div class="holder">${holder ? `${badge(holder)} <span>leads — <b style="color:var(--text)">${esc(holder.name)}</b></span>` : 'No bids yet · opening at base price'}</div>`}
        ${showTimer ? `<div class="timer"><svg viewBox="0 0 36 36"><circle class="bg" cx="18" cy="18" r="16"/><circle class="fg" id="ring" cx="18" cy="18" r="16" stroke-dasharray="100.53" stroke-dashoffset="0"/></svg><span id="tmr">--</span></div>` : ''}
        <div class="callbar">${c.result ? '' : c.call === 1 ? 'GOING ONCE…' : c.call === 2 ? 'GOING TWICE…' : S.paused ? '⏸ PAUSED' : ''}</div>
        ${bidAction(c)}
      </div></div>`;
  }

  function bidBlock(t, c, amt) {
    const s = S.settings, p = pl(c.playerId);
    if (S.paused) return 'Auction is paused';
    if (c.bidder === t.id) return 'lead';
    if (t.players.length >= s.maxSquad) return 'Your squad is full';
    if (p.overseas && t.overseas >= s.maxOverseas) return `Overseas limit reached (${s.maxOverseas})`;
    const reserve = Math.max(0, s.minSquad - (t.players.length + 1)) * MIN_BASE;
    if (amt > t.purse - reserve) return 'Not enough purse' + (reserve ? ` (${fmt(reserve)} reserved for min squad)` : '');
    return null;
  }

  function bidAction(c) {
    if (c.result) return '';
    if (me.role === 'team') {
      const t = tm(me.team), amt = nextAmt(c), r = bidBlock(t, c, amt);
      const info = `<div class="hint">Purse <b>${fmt(t.purse)}</b> · Squad ${t.players.length}/${S.settings.maxSquad} · Overseas ${t.overseas}/${S.settings.maxOverseas}</div>`;
      if (r === 'lead') return `<button class="bigbid lead" disabled>👑 YOU'RE LEADING</button>${info}`;
      return `<button class="bigbid" data-act="bid" data-amt="${amt}" ${r ? 'disabled' : ''}>BID ${fmt(amt)}</button><div class="hint">${r ? esc(r) : `Next raise: +${fmt(incFor(c.bid))}`}</div>${info}`;
    }
    if (me.role === 'admin') return `<div class="hint">Next bid would be <b>${fmt(nextAmt(c))}</b>. The timer decides the winner automatically.</div>`;
    return `<div class="hint">You're watching live. <a href="#" data-act="login" style="color:var(--gold)">Log in as a team owner</a> to bid.</div>`;
  }

  function adminPanel() {
    if (S.phase === 'ended') {
      return `<div class="panel admin"><h3>Admin controls</h3><div class="arow"><button class="btn red" data-act="reset">Reset &amp; start over (keeps base prices)</button></div></div>`;
    }
    const c = S.current, act = c && !c.result;
    const uns = S.players.filter((p) => p.status === 'unsold').length;
    const amt = act ? nextAmt(c) : 0;
    if (!adminTeam || !tm(adminTeam)) adminTeam = S.teams[0].id;
    return `<div class="panel admin"><h3>Admin controls</h3>
      <div class="autoinfo ${S.settings.auto ? '' : 'off'}">${S.settings.auto
        ? '⚡ Auto mode is ON — timers sell players, results show, and the next player starts by itself. You only need to step in to pause or fix mistakes.'
        : 'Manual mode — you hammer each player and bring the next one yourself.'}</div>
      <div class="arow">
        <button class="btn primary" data-act="pause">${S.paused ? '▶ Resume' : '⏸ Pause'}</button>
        <button class="btn green" data-act="sell" ${act && c.bidder ? '' : 'disabled'}>🔨 Sell now</button>
        <button class="btn red" data-act="unsold" ${act && !c.bidder ? '' : 'disabled'}>Mark unsold</button>
        <button class="btn" data-act="undo" ${act && c.history.length ? '' : 'disabled'}>↩ Undo last bid</button>
        <button class="btn" data-act="next" ${act ? 'disabled' : ''}>⏭ Next player now</button>
      </div>
      <div class="arow">
        <span class="toggle ${S.settings.auto ? 'on' : ''}" data-act="auto"><i></i>Auto mode</span>
        <span class="toggle ${S.settings.bots ? 'on' : ''}" data-act="bots"><i></i>Bot bidders (teams with no owner)</span>
        <span style="flex:1"></span>
        <button class="btn sm" data-act="reopen" ${!act && S.players.every((p) => p.status !== 'pending') && uns ? '' : 'disabled'}>🔁 Accelerated round (${uns})</button>
        <button class="btn sm red" data-act="end">End auction</button>
      </div>
      <div class="arow">
        <select id="adminTeam" class="grow">${S.teams.map((t) => `<option value="${t.id}" ${t.id === adminTeam ? 'selected' : ''}>${esc(t.code)} — ${esc(t.name)} (${fmt(t.purse)})</option>`).join('')}</select>
        <button class="btn" data-act="adminBid" data-amt="${amt}" ${act && !S.paused ? '' : 'disabled'}>Bid ${act ? fmt(amt) : ''} on behalf of team</button>
      </div></div>`;
  }

  function endedPanel() {
    const sold = S.players.filter((p) => p.status === 'sold');
    const top = [...sold].sort((a, b) => b.price - a.price).slice(0, 6);
    return `<div class="panel stage-empty"><div class="big">🏆</div><h2>Auction complete</h2>
      <p>${sold.length} players sold · ${S.players.filter((p) => p.status !== 'sold').length} unsold. Check the <b>Sold List</b> and <b>Teams</b> tabs for every squad.</p>
      <div style="max-width:460px;margin:16px auto;text-align:left"><h3>Most expensive buys</h3>
      ${top.map((p) => `<div class="logrow"><span>${esc(p.name)} → ${badge(tm(p.team))}</span><b>${fmt(p.price)}</b></div>`).join('')}</div></div>`;
  }

  function queuePanel() {
    const q = S.players.filter((p) => p.status === 'pending' && !(S.current && !S.current.result && S.current.playerId === p.id)).slice(0, 5);
    return `<div class="panel"><h3>Up next</h3>${q.length ? q.map((p) => `<div class="qrow"><span>${esc(p.name)} <small>${ROLE[p.role]} · ${esc(p.country)}</small></span><b>${fmt(p.base)}</b></div>`).join('') : '<div class="empty">Pool is empty.</div>'}</div>`;
  }

  function historyPanel() {
    const c = S.current;
    const rows = c ? [...c.history].reverse().slice(0, 12) : [];
    return `<div class="panel"><h3>Bid history</h3><div class="hist">${rows.length
      ? rows.map((h) => `<div class="hrow">${badge(tm(h.team))}<b>${fmt(h.amount)}</b></div>`).join('')
      : '<div class="empty">No bids yet.</div>'}</div></div>`;
  }

  function pursesPanel() {
    const c = S.current, lead = c && !c.result ? c.bidder : null;
    return `<div class="panel"><h3>Team purses</h3>
      ${S.teams.map((t) => `<div class="prow ${lead === t.id ? 'lead' : ''}">
        <span class="online ${S.humans.includes(t.id) ? 'on' : ''}" title="${S.humans.includes(t.id) ? 'owner online' : 'no owner online'}"></span>
        <span class="nm">${esc(t.code)}</span>
        <span class="pb"><i style="width:${Math.max(2, (t.purse / S.settings.purse) * 100)}%;background:${t.color}"></i></span>
        <span class="pv">${fmt(t.purse)}</span><span class="sl">${t.players.length}/${S.settings.maxSquad}</span></div>`).join('')}</div>`;
  }

  function recentPanel() {
    const rows = [...S.log].reverse().slice(0, 8);
    return `<div class="panel"><h3>Recent results</h3>${rows.length ? rows.map((l) => {
      const p = pl(l.playerId);
      return l.type === 'sold'
        ? `<div class="logrow"><span>${esc(p.name)} → ${badge(tm(l.team))}</span><b>${fmt(l.price)}</b></div>`
        : `<div class="logrow u"><span>${esc(p.name)}</span><span>Unsold</span></div>`;
    }).join('') : '<div class="empty">Nothing sold yet.</div>'}</div>`;
  }

  // ----- sold list -----
  function soldView() {
    const all = S.players.filter((p) => p.status === 'sold').sort((a, b) => b.seq - a.seq);
    const unsold = S.players.filter((p) => p.status === 'unsold').sort((a, b) => b.seq - a.seq);
    const list = soldTeam === 'all' ? all : all.filter((p) => p.team === soldTeam);
    const spent = all.reduce((s, p) => s + p.price, 0);
    const top = [...all].sort((a, b) => b.price - a.price)[0];
    const newest = all.length ? all[0].seq : 0;
    const kpis = `<div class="kpis">
      <div class="kpi"><small>Players sold</small><b>${all.length}</b><span>of ${S.players.length} · ${unsold.length} unsold</span></div>
      <div class="kpi"><small>Total spent</small><b>${fmt(spent)}</b><span>${all.length ? 'avg ' + fmt(Math.round(spent / all.length)) : '—'}</span></div>
      <div class="kpi"><small>Most expensive</small><b>${top ? fmt(top.price) : '—'}</b><span>${top ? esc(top.name) + ' → ' + esc(tm(top.team).code) : '—'}</span></div>
    </div>`;
    const chips = `<div class="chips2"><button class="${soldTeam === 'all' ? 'on' : ''}" data-act="soldTeam" data-t="all">All teams (${all.length})</button>
      ${S.teams.map((t) => `<button class="${soldTeam === t.id ? 'on' : ''}" data-act="soldTeam" data-t="${t.id}">${esc(t.code)} (${t.players.length})</button>`).join('')}</div>`;
    const cards = list.length ? `<div class="sgrid">${list.map((p) => {
      const t = tm(p.team);
      return `<div class="scard ${p.seq === newest && newestSeq !== newest ? 'new' : ''}" style="--c:${t.color}">
        ${av(p, 'av')}
        <div class="mid"><b>${esc(p.name)}</b><small>${ROLE[p.role]} · ${esc(p.country)}${p.overseas ? ' ✈' : ''}</small><div style="margin-top:5px">${badge(t)} <small>${esc(t.name)}</small></div></div>
        <div class="pr"><b>${fmt(p.price)}</b><small>base ${fmt(p.base)}</small></div></div>`;
    }).join('')}</div>` : `<div class="panel empty" style="padding:24px;text-align:center">Nothing sold yet${soldTeam !== 'all' ? ' for this franchise' : ''}. Sales appear here the moment the hammer falls.</div>`;
    const un = `<h3 class="sec">Unsold (${unsold.length})</h3>${unsold.length ? `<div class="uchips">${unsold.map((p) => `<span class="uchip"><b>${esc(p.name)}</b> · ${fmt(p.base)}</span>`).join('')}</div>` : '<div class="empty">No unsold players.</div>'}`;
    newestSeq = newest;
    return `${kpis}${chips}${cards}${un}`;
  }

  // ----- teams -----
  function squadList(t) {
    return t.players.length
      ? `<div class="sq">${t.players.map((id) => { const p = pl(id); return `<div><span>${esc(p.name)} <small style="color:var(--muted)">${p.overseas ? '✈ ' : ''}${ROLE[p.role]}</small></span><span class="r">${fmt(p.price)}</span></div>`; }).join('')}</div>`
      : '<div class="empty">No players yet.</div>';
  }

  function teamsView() {
    const order = [...S.teams].sort((a, b) => (b.id === me.team) - (a.id === me.team));
    return `<div class="grid">${order.map((t) => `
      <div class="panel tcard" style="--c:${t.color}">
        <div class="th">${badge(t)}<b>${esc(t.name)}</b><span style="flex:1"></span><span class="online ${S.humans.includes(t.id) ? 'on' : ''}"></span></div>
        <div class="stat"><span>Purse <b>${fmt(t.purse)}</b></span><span>Squad <b>${t.players.length}/${S.settings.maxSquad}</b></span><span>Overseas <b>${t.overseas}/${S.settings.maxOverseas}</b></span>${me.role === 'admin' ? `<span>PIN <b>${t.pin}</b></span>` : ''}</div>
        ${squadList(t)}</div>`).join('')}</div>`;
  }

  function myTeamView() {
    const t = tm(me.team), s = S.settings;
    const spent = s.purse - t.purse, need = Math.max(0, s.minSquad - t.players.length);
    const groups = ROLE_ORDER.map((r) => {
      const ps = t.players.map(pl).filter((p) => p.role === r);
      return `<h3>${ROLE_PLURAL[r]} (${ps.length})</h3><div class="slotgrid">${ps.length
        ? ps.map((p) => `<div class="slot"><b>${esc(p.name)}</b><span>${fmt(p.price)}</span> <small style="color:var(--muted)">${p.overseas ? '✈ ' + esc(p.country) : ''}</small></div>`).join('')
        : '<div class="slot empty">None yet</div>'}</div>`;
    }).join('');
    const empties = Math.max(0, s.maxSquad - t.players.length);
    return `<div class="panel tcard" style="--c:${t.color}">
      <div class="th">${badge(t)}<b style="font-size:20px">${esc(t.name)}</b></div>
      <div class="stat"><span>Purse left <b>${fmt(t.purse)}</b></span><span>Spent <b>${fmt(spent)}</b></span><span>Squad <b>${t.players.length}/${s.maxSquad}</b></span><span>Overseas <b>${t.overseas}/${s.maxOverseas}</b></span></div>
      <div class="bar" style="margin-bottom:8px"><i style="width:${(spent / s.purse) * 100}%"></i></div>
      <p class="hint">${need ? `You still need <b>${need}</b> more player${need > 1 ? 's' : ''} to reach the minimum squad of ${s.minSquad}.` : 'Minimum squad requirement met ✔'}</p>
      ${groups}
      <h3>Open slots (${empties})</h3><div class="slotgrid">${Array.from({ length: empties }, (_, i) => `<div class="slot empty">${t.players.length + i < s.minSquad ? 'Required' : 'Optional'}</div>`).join('')}</div>
    </div>`;
  }

  // ----- players -----
  function playersView() {
    return `<div class="panel"><h3>Player pool</h3>
      <div class="filters">
        <input id="f_q" placeholder="Search player or country…" value="${esc(filters.q)}">
        <select id="f_status"><option value="all">All statuses</option>${['pending', 'sold', 'unsold'].map((s) => `<option value="${s}" ${filters.status === s ? 'selected' : ''}>${s[0].toUpperCase() + s.slice(1)}</option>`).join('')}</select>
        <select id="f_role"><option value="all">All roles</option>${ROLE_ORDER.map((r) => `<option value="${r}" ${filters.role === r ? 'selected' : ''}>${ROLE_PLURAL[r]}</option>`).join('')}</select>
      </div>
      <div class="tblwrap" id="ptable">${playersTable()}</div></div>`;
  }

  function playersTable() {
    const q = filters.q.toLowerCase();
    const rows = S.players.filter((p) =>
      (filters.status === 'all' || p.status === filters.status) &&
      (filters.role === 'all' || p.role === filters.role) &&
      (!q || p.name.toLowerCase().includes(q) || p.country.toLowerCase().includes(q)));
    const canPick = me.role === 'admin' && S.phase === 'live' && !(S.current && !S.current.result);
    return `<table><tr><th>#</th><th>Player</th><th>Role</th><th>Country</th><th>Set</th><th>Rating</th><th>Base</th><th>Status</th><th>Sold to</th>${me.role === 'admin' ? '<th></th>' : ''}</tr>
      ${rows.map((p) => `<tr><td>${p.id}</td><td><b>${esc(p.name)}</b></td><td>${ROLE[p.role]}</td><td>${esc(p.country)}${p.overseas ? ' ✈' : ''}</td><td>${esc(p.set)}</td><td>${p.rating}</td><td>${fmt(p.base)}</td>
        <td><span class="st ${p.status}">${p.status}</span></td>
        <td>${p.status === 'sold' ? `${badge(tm(p.team))} <b>${fmt(p.price)}</b>` : '—'}</td>
        ${me.role === 'admin' ? `<td>${p.status === 'pending' && S.phase === 'live' ? `<button class="btn sm" data-act="pick" data-id="${p.id}" ${canPick ? '' : 'disabled'}>Bring to block</button>` : ''}</td>` : ''}</tr>`).join('')}
      </table>${rows.length ? '' : '<div class="empty">No players match.</div>'}`;
  }

  // ----- login modal -----
  function openLogin() {
    const tabs = [['team', 'Team owner'], ['admin', 'Admin'], ['viewer', 'Viewer']];
    let form = '';
    if (loginTab === 'team') {
      form = `<div class="field"><label>Team</label><select id="l_team">${(S ? S.teams : []).map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('')}</select></div>
        <div class="field"><label>Team PIN (given by the admin)</label><input id="l_pin" inputmode="numeric" maxlength="4" placeholder="4-digit PIN"></div>`;
    } else if (loginTab === 'admin') {
      form = `<div class="field"><label>Admin password</label><input id="l_pass" type="password" placeholder="Password"></div>`;
    } else form = `<p class="hint">Viewers watch the auction live without bidding. No login needed.</p>`;
    $('#modal').innerHTML = `<div class="overlay" data-act="overlayClose"><div class="modal">
      <h2>Login</h2>
      <div class="tabs">${tabs.map(([k, l]) => `<button class="${loginTab === k ? 'on' : ''}" data-act="loginTab" data-t="${k}">${l}</button>`).join('')}</div>
      ${form}<div class="err">${esc(loginErr)}</div>
      <div class="arow"><button class="btn primary grow" data-act="doLogin">${loginTab === 'viewer' ? 'Continue as viewer' : 'Login'}</button><button class="btn ghost" data-act="closeModal">Cancel</button></div>
    </div></div>`;
    const f = $('#l_pin') || $('#l_pass'); if (f) f.focus();
  }
  function closeModal() { $('#modal').innerHTML = ''; loginErr = ''; confirmCb = null; }

  // proper in-page confirmation dialog (works everywhere, unlike the browser's confirm())
  function askConfirm(title, html, okLabel, cb) {
    confirmCb = cb;
    $('#modal').innerHTML = `<div class="overlay" data-act="overlayClose"><div class="modal">
      <h2>${esc(title)}</h2>
      <p style="color:var(--muted);line-height:1.55;margin:0">${html}</p>
      <div class="arow" style="margin-top:20px"><button class="btn red grow" data-act="confirmYes">${esc(okLabel)}</button><button class="btn ghost" data-act="closeModal">Cancel</button></div>
    </div></div>`;
  }

  // ---------- player photos ----------
  async function shrink(file) {            // keep uploads small: max 480px, JPEG
    try {
      const bmp = await createImageBitmap(file);
      const k = Math.min(1, 480 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
      if (blob) return blob;
    } catch {}
    return file;
  }
  async function uploadPhoto(id, file) {
    if (!file) return false;
    if (!pendingAuth || pendingAuth.role !== 'admin') { toast('Log in as admin to upload photos', 'err'); return false; }
    const body = await shrink(file);
    try {
      const r = await fetch('/api/photo/' + id, { method: 'POST', headers: { 'Content-Type': body.type || file.type || 'image/jpeg', 'x-admin-password': pendingAuth.password }, body });
      if (!r.ok) { const j = await r.json().catch(() => ({})); toast(j.error || 'Upload failed', 'err'); return false; }
      return true;
    } catch { toast('Upload failed', 'err'); return false; }
  }
  async function bulkUpload(files) {
    let done = 0, miss = 0;
    for (const f of files) {
      const p = S.players.find((x) => slug(x.name) === slug(f.name.replace(/\.[^.]+$/, '')));
      if (!p) { miss++; continue; }
      if (await uploadPhoto(p.id, f)) done++;
    }
    toast(`${done} photo${done === 1 ? '' : 's'} uploaded` + (miss ? ` · ${miss} file name${miss === 1 ? '' : 's'} did not match a player` : ''), miss ? 'err' : 'ok');
  }

  function doLogin() {
    let creds;
    if (loginTab === 'team') creds = { role: 'team', team: $('#l_team').value, pin: $('#l_pin').value.trim() };
    else if (loginTab === 'admin') creds = { role: 'admin', password: $('#l_pass').value };
    else creds = { role: 'viewer' };
    loginErr = '';
    pendingAuth = creds;
    if (creds.role === 'viewer') { try { sessionStorage.removeItem('auth'); } catch {} enter(); closeModal(); }
    send('login', creds);
  }

  // ---------- settings helpers ----------
  function settingsPayload() {
    return {
      purse: Math.round(parseFloat($('#f_purse').value) * 100),
      minSquad: $('#f_min').value, maxSquad: $('#f_max').value, maxOverseas: $('#f_os').value,
      openTimer: $('#f_open').value, timer: $('#f_timer').value, resultPause: $('#f_pause').value,
      auto: $('#f_auto').value === '1'
    };
  }

  // ---------- timer ticker ----------
  function tick() {
    if (!S) return;
    const c = S.current;
    const el = $('#tmr'), ring = $('#ring');
    if (c && !c.result && el && ring) {
      const total = c.total || 15000;
      let rem = S.paused ? (c.remaining ?? 0) : (c.endsAt ?? 0) - (Date.now() + offset);
      rem = Math.max(0, rem);
      const secs = Math.ceil(rem / 1000);
      el.textContent = S.paused ? '⏸' : secs;
      ring.style.strokeDashoffset = String(100.53 * (1 - Math.min(1, rem / total)));
      ring.style.stroke = secs <= 5 && !S.paused ? 'var(--red)' : '';
    }
    const g = $('#gap');
    if (g && S.gapUntil && !S.paused) g.textContent = Math.max(0, Math.ceil((S.gapUntil - (Date.now() + offset)) / 1000));
  }
  setInterval(tick, 250);

  // ---------- events ----------
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const a = b.dataset.act;
    if (a === 'overlayClose') { if (e.target === b) closeModal(); return; }
    if (b.tagName === 'A') e.preventDefault();
    switch (a) {
      case 'nav': view = b.dataset.v; render(); break;
      case 'login': loginErr = ''; openLogin(); break;
      case 'loginTab': loginTab = b.dataset.t; loginErr = ''; openLogin(); break;
      case 'doLogin': doLogin(); break;
      case 'closeModal': closeModal(); break;
      case 'logout':
        try { sessionStorage.removeItem('auth'); sessionStorage.removeItem('entered'); } catch {}
        pendingAuth = null; me = { role: 'viewer', team: null }; view = 'room'; entered = false;
        soldTeam = 'all'; adminTeam = ''; closeModal();
        send('login', { role: 'viewer' }); render(); window.scrollTo(0, 0); break;
      case 'landLogin': loginTab = b.dataset.t; loginErr = ''; openLogin(); break;
      case 'watch': enter(); render(); break;
      case 'confirmYes': { const cb = confirmCb; closeModal(); if (cb) cb(); break; }
      case 'pickPhoto': photoTarget = +b.dataset.id; $('#onePhoto').click(); break;
      case 'bulkPhotos': $('#bulkPhotos').click(); break;
      case 'mute': muted = !muted; try { localStorage.setItem('muted', muted ? '1' : '0'); } catch {} render(); break;
      case 'bid': send('bid', { amount: +b.dataset.amt }); break;
      case 'adminBid': send('bid', { team: adminTeam, amount: +b.dataset.amt }); break;
      case 'next': send('next'); break;
      case 'pick': send('next', { playerId: +b.dataset.id }); view = 'room'; break;
      case 'pause': case 'undo': case 'sell': case 'unsold': case 'auto': case 'bots': case 'reopen':
        send(a); break;
      case 'end': {
        const c = S.current, act = c && !c.result;
        let extra = '';
        if (act) {
          const p = pl(c.playerId);
          extra = c.bidder
            ? `<br><br><b>${esc(p.name)}</b> is on the block with a bid of <b>${fmt(c.bid)}</b> from <b>${esc(tm(c.bidder).name)}</b>. That player will be <b>sold</b> to them before the auction closes.`
            : `<br><br><b>${esc(p.name)}</b> is on the block with no bids and will be marked <b>unsold</b>.`;
        }
        askConfirm('End the auction?', 'Bidding stops for everyone and no more players are brought to the block.' + extra, 'Yes, end auction', () => send('end'));
        break;
      }
      case 'reset': askConfirm('Reset the auction?', 'All sales, squads and purses are cleared and the auction goes back to setup. Base prices and team PINs are kept.', 'Yes, reset', () => send('reset')); break;
      case 'soldTeam': soldTeam = b.dataset.t; render(); break;
      case 'start': send('settings', settingsPayload()); send('start'); break;
      case 'preset': {
        const v = b.dataset.p === 'full' ? [120, 18, 25, 8] : [100, 12, 18, 6];
        $('#f_purse').value = v[0]; $('#f_min').value = v[1]; $('#f_max').value = v[2]; $('#f_os').value = v[3];
        send('settings', settingsPayload());
        break;
      }
      case 'applyBulk': {
        const ids = baseRows().map((p) => p.id);
        if (!ids.length) { toast('No rows to apply to', 'err'); break; }
        send('bulkBase', { ids, base: +$('#bulkBase').value });
        toast(`Applied to ${ids.length} players`, 'ok');
        break;
      }
      case 'suggestUnset': send('suggestBase', { onlyUnset: true }); break;
      case 'suggestAll': askConfirm('Use suggested prices for all?', 'Every player\'s base price will be overwritten with the suggested value.', 'Yes, overwrite', () => send('suggestBase', { onlyUnset: false })); break;
    }
  });

  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'onePhoto') {
      const f = t.files[0], id = photoTarget; t.value = '';
      uploadPhoto(id, f).then((okk) => { if (okk) toast('Photo saved', 'ok'); });
    }
    else if (t.id === 'bulkPhotos') { const fs = [...t.files]; t.value = ''; bulkUpload(fs); }
    else if (t.id === 'adminTeam') adminTeam = t.value;
    else if (t.dataset && t.dataset.bid) send('setBase', { id: +t.dataset.bid, base: t.value === '' ? null : +t.value });
    else if (t.closest && t.closest('#settingsForm')) { send('settings', settingsPayload()); toast('Rules saved', 'ok'); }
  });

  document.addEventListener('input', (e) => {
    const id = e.target.id, v = e.target.value;
    const pt = () => { const x = $('#ptable'); if (x) x.innerHTML = playersTable(); };
    const bt = () => { const x = $('#basewrap'); if (x) x.innerHTML = baseTable(); };
    if (id === 'f_q' && view === 'players') { filters.q = v; pt(); }
    else if (id === 'f_status') { filters.status = v; pt(); }
    else if (id === 'f_role') { filters.role = v; pt(); }
    else if (id === 'bf_q') { bf.q = v; bt(); }
    else if (id === 'bf_set') { bf.set = v; bt(); }
    else if (id === 'bf_role') { bf.role = v; bt(); }
    else if (id === 'bf_status') { bf.status = v; bt(); }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.closest && e.target.closest('.modal') && $('[data-act=doLogin]')) doLogin();
    if (e.key === 'Escape' && $('#modal').innerHTML) closeModal();
  });

  connect();
})();
