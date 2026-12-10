(function(){
'use strict';
// APP_VERSION is the internal build number the update check compares; APP_LABEL is the version people see
// (whole number for big updates, point releases for smaller ones).
const APP_VERSION = '80', APP_NOTE = 'Discover is back in the menu next to Home';
const APP_LABEL = '4.3';
const $ = s => document.querySelector(s);
const $$ = s => Array.from(document.querySelectorAll(s));
const esc = s => String(s==null?'':s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const norm = s => String(s||'').toLowerCase().replace(/^the /,'').replace(/[^a-z0-9]/g,'');
const TVMAZE = 'https://api.tvmaze.com';

/* ---------- storage ---------- */
// Keys built into the app for everyone (empty = each person adds their own in Data & Keys (⚙ menu)).
// Anything put here is visible to anyone who looks at the app's code.
const SHARED_KEYS = {tmdb: 'f2efff4b4d971aea2a251a60242ed383', omdb: 'ebb6eb50', trakt: 'KIPzbnVRfwWmu96w3YPpZX4WV1klZq4si-dQGBtk9fI'};
const LS = {
  get(k, d){ try{ const v = localStorage.getItem('sg.'+k); return v==null?d:JSON.parse(v); }catch(e){ return d; } },
  set(k, v){ try{ localStorage.setItem('sg.'+k, JSON.stringify(v)); }catch(e){} }
};
const IDB = (function(){
  let dbp = null;
  function open(){
    if (dbp) return dbp;
    dbp = new Promise((res) => {
      try{
        const r = indexedDB.open('season-grid', 1);
        r.onupgradeneeded = () => { r.result.createObjectStore('kv'); };
        r.onsuccess = () => res(r.result);
        r.onerror = () => res(null);
      }catch(e){ res(null); }
    });
    return dbp;
  }
  async function get(k){ const db = await open(); if(!db) return null;
    return new Promise(res => { try{ const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess=()=>res(q.result||null); q.onerror=()=>res(null);}catch(e){res(null);} }); }
  async function set(k, v){ const db = await open(); if(!db) return false;
    return new Promise(res => { try{ const t = db.transaction('kv','readwrite'); t.objectStore('kv').put(v, k); t.oncomplete=()=>res(true); t.onerror=()=>res(false);}catch(e){res(false);} }); }
  return {get, set};
})();

/* ---------- state ---------- */
const S = {
  shows: [], byId: {},
  my: LS.get('my', {}),            // showId -> 1..10
  extra: {},                        // showId -> {rt, mc, imdb}
  imported: [],                     // [{name, scores:{showId:0..100}}]
  useSim: LS.get('useSim', true),
  myQ: LS.get('myQ', {}),           // showId -> love / like / nope when the rating came from a quick reaction
  myT: LS.get('myT', {}),           // showId -> last change time (ms), kept after clearing so deletes sync
  picked: LS.get('picked', null),   // array of critic ids, or null = auto
  tab: 'disc', current: null, backTab: null, tabY: {}, limit: 80, sel: null,
  f: Object.assign({q:'',genre:'',sub:'',type:'',status:'',min:'0',sort:'rating'}, LS.get('filters', {})),
  gridMode: LS.get('gridMode', 'cols'),
};

/* ---------- genres ---------- */
const BROAD = ['Drama','Comedy','Action','Adventure','Family','Children','Music','Anime'];
function enrich(s){
  FILL.apply(s);
  const eps = [];
  s.s.forEach(se => se.e.forEach(e => { if (e[1] > 0) eps.push(e[1]/10); }));
  const n = eps.length;
  const mean = n ? eps.reduce((a,b)=>a+b,0)/n : null;
  const sd = n>1 ? Math.sqrt(eps.reduce((a,b)=>a+(b-mean)*(b-mean),0)/(n-1)) : null;
  s._epavg = mean; s._sd = sd; s._peak = n ? Math.max.apply(null, eps) : null; s._nr = n;
  s._neps = s.s.reduce((a,se)=>a+se.e.length,0);
  s._score = s.r || mean || null;
  const g = s.g || [];
  s._broad = g.filter(x => BROAD.includes(x));
  s._sub = g.filter(x => !BROAD.includes(x));
  if (g.includes('Drama') && g.includes('Comedy')) s._sub.push('Dramedy');
  if (g.includes('Comedy') && s.t === 'Scripted' && s.rt && s.rt <= 35) s._sub.push('Sitcom');
  if (s.s.length === 1 && s.st === 'Ended') s._sub.push('Miniseries');
  if (g.includes('Science-Fiction') && g.includes('Drama')) s._sub.push('Sci-Fi Drama');
  if (g.includes('Crime') && g.includes('Drama')) s._sub.push('Crime Drama');
  if (!s._broad.length && s.t && s.t !== 'Scripted') s._broad.push(s.t);
  s._key = norm(s.n);
  return s;
}
function index(){
  S.byId = {}; S.shows.forEach(s => { S.byId[s.id] = s; });
  if (S.egg) S.byId[S.egg.id] = S.egg;   // 🦄 openable, rateable and saveable, but not in any list
}

/* ---------- colors ---------- */
const BINS = [
  [9.0, '#0e6b2f', '#fff', 'Awesome 9+'],
  [8.5, '#2e9e48', '#fff', 'Great 8.5'],
  [8.0, '#86c95a', '#10210a', 'Good 8'],
  [7.5, '#e9d84c', '#2a2300', 'Decent 7.5'],
  [7.0, '#f2a33a', '#2b1700', 'Okay 7'],
  [6.0, '#e0623c', '#fff', 'Weak 6'],
  [0.1, '#a8324a', '#fff', 'Bad <6'],
];
function color(r){ if (r==null || r<=0) return ['var(--empty)','var(--empty-fg)']; for (const b of BINS) if (r >= b[0]) return [b[1], b[2]]; return [BINS[6][1], BINS[6][2]]; }
function fmt(r){ return r==null ? '–' : (Math.round(r*10)/10).toFixed(1); }

/* ---------- simulated critics ---------- */
function rng(seed){ let t = seed >>> 0; return function(){ t += 0x6D2B79F5; let x = t; x = Math.imul(x ^ x>>>15, x|1); x ^= x + Math.imul(x ^ x>>>7, x|61); return ((x ^ x>>>14) >>> 0) / 4294967296; }; }
const ARCH = [
  ['Prestige drama', {Drama:6,Crime:5,History:4,Thriller:3,Comedy:-5,Reality:-12,Children:-10}],
  ['Laugh track lover', {Comedy:10,Family:4,Romance:2,Drama:-4,Horror:-8,Thriller:-4}],
  ['Dark crime', {Crime:9,Thriller:6,Mystery:4,Legal:3,Comedy:-6,Family:-8}],
  ['Space and sci-fi', {'Science-Fiction':10,Adventure:4,Action:2,Romance:-5,Legal:-4,Medical:-4}],
  ['Fantasy epics', {Fantasy:10,Adventure:6,War:3,Supernatural:3,Comedy:-3,Legal:-6}],
  ['Horror hound', {Horror:12,Supernatural:7,Thriller:4,Mystery:2,Romance:-5,Family:-8}],
  ['Animation fan', {Animation:10,Anime:8,Comedy:3,Children:3,Legal:-4}],
  ['Anime specialist', {Anime:14,Animation:6,Action:3,Fantasy:2,Reality:-10}],
  ['Period piece', {History:9,Romance:5,War:5,Drama:3,'Science-Fiction':-6,Horror:-6}],
  ['Action junkie', {Action:9,Adventure:5,Espionage:6,War:4,Thriller:3,Romance:-5}],
  ['Spy thriller', {Espionage:12,Thriller:7,Action:3,Comedy:-4}],
  ['Mystery solver', {Mystery:10,Crime:5,Supernatural:3,Action:-3}],
  ['Reality and food', {Reality:12,Food:10,Travel:8,Documentary:3,Fantasy:-5,'Science-Fiction':-5}],
  ['Documentary buff', {Documentary:12,Nature:10,History:5,Sports:4,Fantasy:-6}],
  ['Romance and heart', {Romance:10,Family:5,Comedy:4,Drama:3,Horror:-10,War:-6}],
  ['Cult weird', {Supernatural:7,'Science-Fiction':5,Mystery:5,Comedy:2,Family:-5,Reality:-8}],
  ['Workplace comedy', {Comedy:9,Legal:3,Medical:3,Drama:-2,Fantasy:-4}],
  ['Westerns and war', {Western:12,War:9,History:4,Action:3,Comedy:-4}],
  ['Contrarian', {Comedy:3,Drama:-3,Crime:-4,Reality:5,Fantasy:2}],
  ['Tough grader', {Drama:2,Crime:2}],
  ['Generous grader', {Comedy:2,Family:2}],
  ['Teen and coming of age', {Romance:5,Drama:3,Supernatural:4,Comedy:3,History:-4,War:-6}],
  ['Legal and medical', {Legal:10,Medical:10,Drama:4,Fantasy:-6,Horror:-6}],
  ['British TV', {}],
];
function buildSim(){
  return ARCH.map((a, i) => {
    const r = rng(9001 + i*7919), aff = a[1], scores = {};
    const tough = a[0]==='Tough grader' ? -10 : a[0]==='Generous grader' ? 8 : 0;
    const noise = 4 + r()*5;
    S.shows.forEach(s => {
      const base = s._score; if (base == null) return;
      const tags = (s.g||[]).concat(s.t && s.t!=='Scripted' ? [s.t] : []);
      let affv = 0; tags.forEach(g => { if (aff[g]) affv += aff[g]; });
      if (a[0]==='British TV') affv += s.c==='GB' ? 10 : -3;
      if (a[0]==='Contrarian') affv += (7.8 - base)*8;
      const rr = rng(s.id*131 + i*977);
      const p = Math.min(.9, Math.max(.08, .3 + affv/30 + (base-7.5)*.08));
      if (rr() > p) return;
      const g1 = rr(), g2 = rr();
      const gauss = Math.sqrt(-2*Math.log(g1||1e-9))*Math.cos(2*Math.PI*g2);
      scores[s.id] = Math.max(5, Math.min(100, Math.round((base-7.6)*14 + 70 + affv*1.6 + tough + gauss*noise)));
    });
    return {id:'sim'+i, name:'Critic '+String(i+1).padStart(2,'0')+' · '+a[0], sim:true, scores};
  });
}
let SIM = null;
function critics(){
  const list = [];
  const real = TRAKT.list().concat(FRIENDS.critics());
  real.forEach(c => list.push(c));
  if (S.useSim && real.length < 3){ if (!SIM) SIM = buildSim(); list.push.apply(list, SIM); }
  S.imported.forEach((c, i) => list.push({id:'imp'+norm(c.name), name:c.name, sim:false, scores:c.scores}));
  list.forEach(c => { const v = Object.values(c.scores); c.mean = v.length ? v.reduce((a,b)=>a+b,0)/v.length : 70; c.n = v.length; });
  return list;
}
function matchCritics(){
  const mine = Object.entries(S.my).filter(([id]) => S.byId[id]);
  const myMean = mine.length ? mine.reduce((a, p) => a + p[1], 0) / mine.length : 7.5;
  // You liked it: a reaction other than Didn't Like It, or a rating at or above your own average.
  const youLike = (id, v) => S.myQ[id] ? S.myQ[id] !== 'nope' : v >= myMean;
  const out = critics().map(c => {
    const pairs = mine.filter(([id]) => c.scores[id] != null).map(([id, v]) => [v*10, c.scores[id]]);
    const n = pairs.length;
    let match = 0, r = null, diff = null;
    if (n){
      diff = pairs.reduce((a,p)=>a+Math.abs(p[0]-p[1]),0)/n;
      const agree = Math.max(-1, 1 - diff/25);
      if (n >= 3){
        const mx = pairs.reduce((a,p)=>a+p[0],0)/n, my = pairs.reduce((a,p)=>a+p[1],0)/n;
        let sxy=0,sxx=0,syy=0; pairs.forEach(p=>{ sxy+=(p[0]-mx)*(p[1]-my); sxx+=(p[0]-mx)**2; syy+=(p[1]-my)**2; });
        r = (sxx>0 && syy>0) ? sxy/Math.sqrt(sxx*syy) : null;
      }
      const sim = r==null ? agree : .6*r + .4*agree;
      match = sim * (n/(n+2));
    }
    // They liked it: scored at or above their own average. Agreeing means you both liked it or both didn't.
    const yes = [], no = [];
    mine.forEach(([id, v]) => { if (c.scores[id] == null) return; const u = youLike(id, v), t = c.scores[id] >= c.mean; (u === t ? yes : no).push({id: +id, u}); });
    const ag = (yes.length + 1) / (n + 2);
    return Object.assign({}, c, {overlap:n, r, diff, match, yes, no, ag});
  });
  out.sort((a,b) => b.ag - a.ag || b.match - a.match || b.overlap - a.overlap);
  return out;
}
function pickedSet(matched){
  if (Array.isArray(S.picked)) return new Set(S.picked);
  return new Set(matched.filter(c => c.match > 0.15 && c.yes.length > c.no.length).slice(0, 5).map(c => c.id));
}
function predictions(){
  const matched = matchCritics(); const pick = pickedSet(matched);
  const use = matched.filter(c => pick.has(c.id) && c.match > 0);
  const myVals = Object.values(S.my); const myMean = myVals.length ? myVals.reduce((a,b)=>a+b,0)/myVals.length : 7.5;
  const pred = {};
  if (!use.length) return {pred, use, matched, pick};
  S.shows.forEach(s => {
    let wsum=0, dsum=0, k=0;
    use.forEach(c => { const v = c.scores[s.id]; if (v==null) return; wsum += c.match; dsum += c.match*(v - c.mean); k++; });
    if (k) pred[s.id] = {v: Math.max(1, Math.min(10, myMean + (dsum/wsum)/10)), k};
  });
  return {pred, use, matched, pick};
}

/* ---------- filters ---------- */
function fillSelect(el, label, items){
  const cur = el.value;
  el.innerHTML = '<option value="">'+label+'</option>' + items.map(x => '<option>'+esc(x)+'</option>').join('');
  el.value = items.includes(cur) ? cur : '';
}
function buildFilterOptions(){
  const b = new Set(), sub = new Set(), t = new Set();
  S.shows.forEach(s => { s._broad.forEach(x=>b.add(x)); s._sub.forEach(x=>sub.add(x)); if (s.t) t.add(s.t); });
  fillSelect($('#f-genre'), 'Any genre', Array.from(b).sort());
  fillSelect($('#f-sub'), 'Any sub-genre', Array.from(sub).sort());
  fillSelect($('#f-type'), 'Any category', Array.from(t).sort());
  ['q','genre','sub','type','status','emmy','binge','hidew','min','max','sort'].forEach(k => { const el = $('#f-'+k); if (el) el.value = S.f[k] || (k==='min'?'0':k==='max'?'10':k==='sort'?'rating':''); }); rangeShow();
  if (!Array.isArray(S.f.tags)) S.f.tags = []; if ($('#f-tags-sel')) renderTagFilter();
}
let PRED = null;
// Filters other than the name search, as readable labels (for the "filters on" note).
function activeFilters(){
  const f = S.f, out = [];
  if (f.genre) out.push(f.genre); if (f.sub) out.push(f.sub); if (f.type) out.push(f.type);
  if (f.status) out.push(f.status); if (f.emmy) out.push(f.emmy === 'won' ? 'Emmy winners' : 'Emmy nominated'); if (f.binge) out.push('Binge-worthy'); if (f.hidew) out.push('hiding watched'); if (+f.min || (f.max !== undefined && f.max !== '' && +f.max < 10)) out.push(rangeLabel()); (f.tags || []).forEach(t => out.push(t));
  return out;
}
function rangeLabel(){ const lo = +S.f.min || 0, hi = S.f.max === undefined || S.f.max === '' ? 10 : +S.f.max;
  return lo <= 0 && hi >= 10 ? 'Any' : lo === hi ? 'Exactly ' + lo.toFixed(1) : hi >= 10 ? lo.toFixed(1) + ' and up' : lo <= 0 ? 'Up to ' + hi.toFixed(1) : lo.toFixed(1) + ' to ' + hi.toFixed(1); }
function rangeShow(){ const l = $('#f-rng-l'), fill = $('#f-rng-fill'); if (!l) return; l.textContent = rangeLabel();
  const lo = +$('#f-min').value, hi = +$('#f-max').value; fill.style.left = 'calc(' + (lo * 10) + '% + ' + (14 - lo * 2.8) + 'px)'; fill.style.right = 'calc(' + (100 - hi * 10) + '% + ' + (14 - (10 - hi) * 2.8) + 'px)';
  // When both handles sit at the top, the low handle must stay grabbable.
  $('#f-min').style.zIndex = lo >= 9.5 ? 3 : ''; }
function filtered(){
  const f = S.f, q = norm(f.q), min = +f.min || 0, max = f.max === undefined || f.max === '' ? 10 : +f.max;
  if (f.sort === 'critics') PRED = predictions().pred;
  // A name search looks through every show, so a leftover genre or rating filter can't hide it.
  if (q) { const list = S.shows.filter(s => s._key.includes(q) || norm(s.net).includes(q));
    if (S.egg && q.length >= 3 && S.egg._key.includes(q)) list.push(S.egg);   // 🦄 only a typed search finds it
    return sortList(list, f); }
  let list = S.shows.filter(s =>
    (!f.genre || s._broad.includes(f.genre) || (s.g||[]).includes(f.genre)) &&
    (!f.sub || s._sub.includes(f.sub)) &&
    (!f.type || s.t === f.type) &&
    (!f.status || s.st === f.status) &&
    (!f.binge || BINGE.score(s) >= 70) &&
    (!f.hidew || WL.get(s.id) !== 'watched') &&
    (!(f.tags && f.tags.length) || f.tags.every(t => TAGS.of(s).has(t))) &&
    (!f.emmy || (f.emmy === 'won' ? EMMY.sum(s.id).w > 0 : EMMY.sum(s.id).n > 0)) &&
    (!min || (s._score||0) >= min) && (max >= 10 || (s._score && s._score <= max + 0.049)));
  return sortList(list, f);
}
function sortList(list, f){
  const by = {
    rating: s => s._score, epavg: s => s._epavg, peak: s => s._peak,
    steady: s => s._sd==null || s._nr < 6 ? null : -s._sd,
    critics: s => PRED && PRED[s.id] && !S.my[s.id] ? PRED[s.id].v : null,
    rt: s => S.extra[s.id] && S.extra[s.id].rt, mc: s => S.extra[s.id] && S.extra[s.id].mc,
    new: s => +(s.y||0), name: null,
    binge: s => BINGE.score(s),
    emmy: s => { const e = EMMY.sum(s.id); return e.n ? e.w * 1000 + e.n : null; } };
  const key = by[f.sort];
  if (!key) list.sort((a,b) => a.n.localeCompare(b.n));
  else list.sort((a,b) => { const x = key(a), y = key(b); if (x==null && y==null) return (b._score||0)-(a._score||0); if (x==null) return 1; if (y==null) return -1; return y - x || (b._score||0)-(a._score||0); });
  return list;
}
function years(s){ return s.y ? s.y + (s.st==='Ended' ? (s.e && s.e!==s.y ? '–'+s.e : '') : '–') : ''; }
function strip(s){
  const parts = [];
  s.s.forEach((se, i) => { if (i) parts.push('<span class="gap"></span>'); se.e.forEach(e => { const c = color(e[1]/10)[0]; parts.push('<span style="background:'+c+'"></span>'); }); });
  return '<div class="strip" aria-hidden="true">'+parts.join('')+'</div>';
}
function badge(v){ const c = color(v); return '<div class="badge" style="background:'+c[0]+';color:'+c[1]+'">'+fmt(v)+'</div>'; }
function renderList(){
  const list = filtered();
  const f = S.f;
  const narrowed = !!norm(f.q) || activeFilters().length > 0;
  // A plain line saying why these shows are listed: how many, what narrows them, and the order.
  const sortName = ($('#f-sort') && $('#f-sort').selectedOptions[0] || {}).textContent || 'Highest rated';
  let label = narrowed ? 'Showing ' + list.length.toLocaleString() + ' of ' + S.shows.length.toLocaleString() + ' TV shows' : 'Showing all ' + S.shows.length.toLocaleString() + ' TV shows';
  const af = activeFilters();
  if (norm(f.q)) label += ' matching \u201c' + f.q.trim() + '\u201d';
  if (af.length) label += ' · ' + af.join(', ');
  $('#f-reset').classList.toggle('primary', narrowed);
  $('#f-reset').textContent = narrowed ? 'Show all' : 'Reset';
  $('#f-clear').hidden = !f.q;
  if (f.sort==='critics'){ const k = list.filter(s => PRED && PRED[s.id] && !S.my[s.id]).length; label += k ? ' · '+k+' with critic picks' : ' · rate shows to get critic picks'; }
  $('#count').innerHTML = esc(label) + ' · <span class="lb-s">Sorted by ' + esc(sortName) + '</span>';
  const shown = list.slice(0, S.limit);
  const hm = $('#home-m'); if (hm) hm.innerHTML = (!norm(f.q) && !activeFilters().length) ? updHTML()+'<div class="sectionh"><h3>Popular Picks</h3><button class="btn small" id="shuffle">Shuffle</button></div>'+tilesHTML()+'<button type="button" class="how-link" data-how>❓ Season Grid: How It Works</button>' : '';
  if (hm && hm.innerHTML) LIKE.pics();
  $('#list').innerHTML = shown.map(s => {
    let v = s._score, extra = '';
    if (f.sort==='epavg') v = s._epavg; else if (f.sort==='peak') v = s._peak;
    else if (f.sort==='critics' && PRED && PRED[s.id] && !S.my[s.id]) { v = PRED[s.id].v; extra = ' · predicted for you from '+PRED[s.id].k+' critic'+(PRED[s.id].k>1?'s':''); }
    else if (f.sort==='rt' && S.extra[s.id] && S.extra[s.id].rt!=null) extra = ' · RT '+S.extra[s.id].rt+'%';
    else if (f.sort==='mc' && S.extra[s.id] && S.extra[s.id].mc!=null) extra = ' · MC '+S.extra[s.id].mc;
    const mine = S.my[s.id] ? ' · you: '+S.my[s.id] : '';
    const em = EMMY.sum(s.id), emTag = em.w ? '<span class="emtag">🏆 '+em.w+'</span>' : em.n ? '<span class="emtag nom">'+em.n+' Emmy nom'+(em.n>1?'s':'')+'</span>' : '';
    return '<button class="card" role="option" data-id="'+s.id+'" aria-selected="'+(S.current===s.id)+'">'+badge(v)+
      '<div style="min-width:0"><div class="t">'+WL.tag(s.id)+esc(s.n)+'</div><div class="m">'+esc([years(s), s.net, (s.g||[]).slice(0,3).join(', ')].filter(Boolean).join(' · '))+esc(mine+extra)+emTag+(BINGE.score(s) >= 70 ? '<span class="binge-tag">🍿</span>' : '')+'</div>'+strip(s)+'</div>'+WL.plus(s.id)+'</button>';
  }).join('') + (list.length > S.limit ? '<button class="btn more" id="more">Show more ('+(list.length-S.limit)+' left)</button>' : '') +
    (list.length ? '' : '<div class="empty">'+(norm(f.q) ? 'No show called “'+esc(f.q)+'” on this device yet. You can add it from Data & Keys (⚙ menu) when online.' : 'No shows match these filters. Tap Reset to clear them.')+'</div>');
}

/* ---------- detail ---------- */
function seasonAvg(se){ const v = se.e.filter(e=>e[1]>0).map(e=>e[1]/10); return v.length ? v.reduce((a,b)=>a+b,0)/v.length : null; }
function extremes(s){
  let hi = -1, lo = 999, n = 0;
  s.s.forEach(se => se.e.forEach(e => { if (e[1] > 0){ n++; if (e[1] > hi) hi = e[1]; if (e[1] < lo) lo = e[1]; } }));
  if (n < 3 || hi === lo) return {hi: null, lo: null, best: [], worst: []};
  const best = [], worst = [];
  s.s.forEach(se => se.e.forEach(e => { if (e[1] === hi) best.push([se.n, e]); if (e[1] === lo) worst.push([se.n, e]); }));
  return {hi, lo, best, worst};
}
function heatGrid(s){
  const seasons = s.s; if (!seasons.length) return '<div class="empty">No episode list yet.</div>';
  const maxE = Math.max.apply(null, seasons.map(se => se.e.length));
  const X = extremes(s);
  const today = new Date().toISOString().slice(0, 10);
  const cell = (se, e) => { if (!e) return '<td></td>';
    const lab = 'Season '+se.n+' episode '+e[0];
    if (!e[1]){ const soon = !e[3] || e[3] > today;
      return '<td><button class="'+(soon?'soon':'unr')+'" data-s="'+se.n+'" data-e="'+e[0]+'" aria-label="'+lab+', '+(soon?'not aired yet':'not rated yet')+'">'+(soon?'new':'?')+'</button></td>'; }
    const r = e[1]/10, c = color(r);
    const k = [e[1] === X.hi ? 'best' : e[1] === X.lo ? 'worst' : '', e[4] ? 'imdb' : ''].filter(Boolean).join(' ');
    const tag = e[1] === X.hi ? ', highest rated episode' : e[1] === X.lo ? ', lowest rated episode' : '';
    return '<td><button'+(k?' class="'+k+'"':'')+' data-s="'+se.n+'" data-e="'+e[0]+'" style="background:'+c[0]+';color:'+c[1]+'" aria-label="'+lab+', rated '+fmt(r)+(e[4]?' on IMDb':'')+tag+'">'+fmt(r)+'</button></td>'; };
  const avgCell = se => { const a = seasonAvg(se), c = color(a); return '<td class="avg-c"><button data-avg="'+se.n+'" style="background:'+c[0]+';color:'+c[1]+'">'+fmt(a)+'</button></td>'; };
  let h = '<table class="heat">';
  if (S.gridMode === 'cols'){
    h += '<tr><th></th>'+seasons.map(se=>'<th>S'+se.n+'</th>').join('')+'</tr>';
    for (let i=0;i<maxE;i++) h += '<tr><th>E'+(i+1)+'</th>'+seasons.map(se=>cell(se, se.e[i])).join('')+'</tr>';
    h += '<tr class="avg"><th>Avg</th>'+seasons.map(avgCell).join('')+'</tr>';
  } else {
    h += '<tr><th></th>'+Array.from({length:maxE},(_,i)=>'<th>E'+(i+1)+'</th>').join('')+'<th class="avg-c">Avg</th></tr>';
    seasons.forEach(se => { h += '<tr><th>S'+se.n+'</th>'; for (let i=0;i<maxE;i++) h += cell(se, se.e[i]); h += avgCell(se)+'</tr>'; });
  }
  return h + '</table>';
}
function legend(){ return '<div class="legend">'+BINS.map(b=>'<span><i style="background:'+b[1]+'"></i>'+b[3]+'</span>').join('')+'<span><i class="lg-unr"></i>Not rated yet</span><span><i class="lg-soon"></i>Not aired yet</span><span><i class="lg-imdb"></i>IMDb rating</span><span><i class="lg-tag lg-best">BEST</i>Highest</span><span><i class="lg-tag lg-worst">LOW</i>Lowest</span></div>'; }
function extremesBox(s){
  const X = extremes(s); if (!X.hi) return '';
  const item = (kind, list, v) => '<div class="xt xt-'+kind+'"><span class="xt-k">'+(kind==='best'?'Highest rated':'Lowest rated')+' · '+fmt(v/10)+'</span>'+
    list.slice(0, 3).map(([sn, e]) => '<button class="xt-ep" data-s="'+sn+'" data-e="'+e[0]+'"><b>S'+sn+'E'+e[0]+'</b> '+esc(e[2]||'')+'</button>').join('')+
    (list.length > 3 ? '<span class="xt-more">and '+(list.length-3)+' more</span>' : '')+'</div>';
  return '<div class="xts">'+item('best', X.best, X.hi)+item('worst', X.worst, X.lo)+'</div>';
}
/* Show title card: a wide, text-free picture of the show (see TITLE below) with the name written on it by the app.
   The picture URL is kept in IndexedDB and the picture itself by the service worker, so it works offline once seen. */
/* ---------- 🦄 Easter egg: Unicorn – The Band ----------
   Not a real TV show. Unicorn is a real six-piece cover band from Minneapolis (theunicornband.com); this "series"
   is a playful tribute. Pictures are linked from the band's own site, never stored here. Tap the 🦄 on its title card. */
const EGG = (function(){
  const ID = 990001, SITE = 'https://www.theunicornband.com', IMG = SITE + '/img/';
  const SEASONS = [
    ['2019-09-06', [
      ['Pilot: The Horn in the River', 88, 'Six strangers fishing the Mississippi on the same foggy night reel in a single glowing horn. It hums in perfect pitch. By sunrise they are a band, none of them remember agreeing to it, and Tim\'s drum kit has gone completely silent.'],
      ['The Silent Stage', 90, 'With no amps and drums that make no sound in the room, Unicorn discovers the horn routes every note straight into the audience\'s ears. A noise complaint officer arrives, hears nothing, and leaves a five-star review.'],
      ['I Believe in a Thing Called Love', 92, 'Henry attempts the high note. Every mirror ball in Hennepin County spins at once. Ben insists the bass line was the real hero, and the bass line agrees.'],
      ['Adventure of a Lifetime', 91, 'A wedding planner books Unicorn for "one song." Nine hours later the band is still playing, the cake has started dancing, and Chris has invented a guitar solo with no ending.'],
      ['The Wedding Gig', 89, 'The bride requests a song that doesn\'t exist yet. Eric writes it on the keys during the toast, and it immediately goes platinum in an alternate universe.'],
      ['Midnight Rider', 93, 'Rick takes the van alone up I-35 in an Iron Range blizzard to deliver one missing cable to a gig in Duluth. He is guided by the horn, a moose and the faint smell of a hotdish left cooling on a windowsill in Two Harbors.'],
      ['Thinking Out Loud', 90, 'At a church basement fundraiser in Edina, the band discovers the horn can read minds, but only song requests. Every request is "something by Prince." Nobody minds. The tater tot hotdish runs out by the second set.'],
      ['The Quinceañera Gambit', 94, 'Two parties, one ballroom, one band. Unicorn plays both events at once by splitting the set list down the middle and the dance floor in half. Season finale.'],
    ]],
    ['2020-09-04', [
      ['10,000 Lakes', 90, 'A statewide tour, one van, six people and a horn that insists on playing a gig at every lake in Minnesota. By lake 4,112 the band has a pontoon stage, a loon backup choir and a sunburn that only Minnesotans can get in October.'],
      ['The State Fair', 93, 'Unicorn plays the Great Minnesota Get-Together in Falcon Heights and accidentally hypnotizes the butter-sculpture heads of Princess Kay of the Milky Way. The butter heads request an encore. Ben eats his weight in Sweet Martha\'s cookies and loses a bet to a Pronto Pup.'],
      ['Mystic Lake', 91, 'At the casino in Prior Lake, the slot machines begin chiming in key with the band. Tim keeps time for 4,000 machines at once. A tornado siren goes off in perfect harmony and the whole room takes it as a key change.'],
      ['Daft Punk Is Playing at My House', 90, 'The band tries performing in helmets for a Mall of America grand opening. Nobody can find the stage, or the exit, or the parking ramp. The horn, wearing a tiny helmet of its own, leads 4,000 shoppers out through Nickelodeon Universe.'],
      ['Mama Mia, Here We Go Again', 92, 'An ABBA medley triggers a time loop. Every loop the crowd gets bigger. In loop seven, Ben finally meets himself and they swap basses.'],
      ['Bohemian Rhapsody', 95, 'Henry sings all of the parts. All of them. Including the ones that aren\'t written down. Scientists are baffled.'],
      ['The Ice Palace', 89, 'The St. Paul Winter Carnival hires Unicorn to play inside the Ice Palace at 20 below. Henry\'s high note cracks a wall. The Vulcans and King Boreas call a truce just to dance. Nobody says it\'s cold. They say it\'s "a little nippy."'],
      ['The Rider and the Stage Plot', 96, 'The legendary rider is finally revealed: room-temperature water, one unicorn-shaped ice sculpture and "absolutely no amps." Season finale.'],
    ]],
    ['2021-09-03', [
      ['Seventy Bands, One Set', 93, 'Unicorn attempts to cover all seventy of its favorite bands in a single night. The horn overheats. Chris\'s guitar sprouts a second neck.'],
      ['Jump', 92, 'Eric hits the opening synth chord and the whole room leaves the ground. The FAA is notified. The FAA requests "Panama."'],
      ['Shake It Off', 91, 'A rival band from Fargo tries to steal the horn. Unicorn, unbothered, simply shakes it off. The rivals end up as roadies and apologize so politely that everyone apologizes back for forty minutes. Uff da.'],
      ['Headwaters', 90, 'The band hikes to Lake Itasca, where the Mississippi begins, to ask the river where the horn came from. A soul set so smooth the river briefly flows backward to get closer to the stage. Hikers step across the headwaters in time.'],
      ['Uptown Funk', 92, 'On a lakeside patio at Bde Maka Ska, Ben discovers a bass note so low it can only be felt by the lake. The walleye begin to dance. The DNR issues a very confused fishing advisory.'],
      ['Prince of Minneapolis', 97, 'A purple fog rolls in off the river. Something in the city approves. The band plays the best show of its life and never speaks of it again.'],
      ['Bat Mitzvah at Midnight', 93, 'The hora reaches escape velocity. Tim plays the fastest silent beat ever recorded.'],
      ['The Silent Drum Solo', 98, 'Tim finally performs the solo that the whole series has been building to. No one hears a thing. Everyone cries. Season finale.'],
    ]],
    ['2022-09-02', [
      ['Northern Lights', 94, 'The band upgrades to colored laser beams for a show in the Boundary Waters. The horn becomes jealous and summons the actual aurora. The sky and the lasers battle across the lakes until a mosquito the size of a canoe settles it.'],
      ['The Promo Reel', 92, 'A camera crew follows Unicorn for one week to make the perfect promo video. The footage is so good it gives itself a standing ovation.'],
      ['Babe the Blue Ox', 93, 'In Bemidji, the giant statues of Paul Bunyan and Babe the Blue Ox wake up for exactly one song. Paul requests "Jump." Babe stamps out the beat and creates three new lakes. Minnesota officially has 10,003.'],
      ['Every Key at Once', 95, 'Eric attempts to play all 88 keys at the same time. Physics, out of respect, makes an exception.'],
      ['Adventure of a Lifetime (Reprise)', 96, 'The original wedding couple invites the band back for their anniversary. The dancing cake also returns, older and wiser.'],
      ['Encore', 99, 'The horn reveals the truth about where it came from. Six friends make a choice. The lights go down, the crowd sings the last chorus, and somewhere a silent drum keeps time. Series high.'],
    ]],
  ];
  const CAST = [[990011, 'Henry', 'Henry "The Voice", lead vocals', 'henry'], [990012, 'Rick', 'Rick, guitars and keeper of the van', 'rick'], [990013, 'Tim', 'Tim, the silent drums', 'tim'],
    [990014, 'Ben', 'Ben, bass and the floor\'s best friend', 'ben'], [990015, 'Chris', 'Chris, guitars (sometimes two necks)', 'chris'], [990016, 'Eric', 'Eric, keys, all 88 at once', 'eric']];
  const pic = n => IMG + 'gallery/g' + String(n).padStart(2, '0') + '.jpg';
  const addWeeks = (d, w) => { const t = new Date(d + 'T12:00:00'); t.setDate(t.getDate() + 7 * w); return t.toISOString().slice(0, 10); };
  const show = {id: ID, n: 'Unicorn – The Band', q: 'Unicorn The Band', y: '2019', e: '', g: ['Music', 'Comedy', 'Adventure'], t: 'Scripted', l: 'English', st: 'Running', net: 'Minneapolis Public Access (allegedly)', c: 'US', r: 9.4, w: 60, rt: 45, egg: true,
    sum: 'Six musicians from Minneapolis pull a glowing, perfectly tuned unicorn horn out of the Mississippi below Stone Arch Bridge and become the most unstoppable cover band in Minnesota. No amps. Silent drums. Seventy bands in a single set. Every wedding, lake cabin, casino and church basement from Duluth to the State Fair is about to get weird. You betcha.',
    s: SEASONS.map(([start, eps], i) => ({n: i + 1, e: eps.map(([t, r], k) => [k + 1, r, t, addWeeks(start, k)])}))};
  let gi = 0;
  const eps = {}; SEASONS.forEach(([start, list], i) => list.forEach(([t, r, sum], k) => { gi++; eps[(i + 1) + '-' + (k + 1)] = {id: 0, img: pic(gi), thumb: pic(gi), sum, rt: 45, at: '21:00', d: addWeeks(start, k), n: t}; }));
  const deep = {v: null, title: null, none: false,
    lead: ['Unicorn – The Band is a musical comedy-adventure series that follows six friends from Minneapolis who become a cover band after finding a unicorn horn that hums in perfect pitch. Critics have called it "the only show where the drums are silent and the crowd is not."'],
    story: [
      'Season one opens on a foggy night on the Mississippi, when Henry, Rick, Tim, Ben, Chris and Eric each, separately, reel in the same glowing horn. It turns out to be the lost tuning fork of the original unicorn, and it chooses all six of them. Their first gig is that same morning. Nobody remembers booking it.',
      'The horn gives the band its signature "silent stage": no amplifiers, no live drum noise, every note delivered straight to the audience. It also makes them dangerously versatile. Over four seasons they cover seventy bands, from Van Halen to Taylor Swift, and play weddings, bat mitzvahs, quinceañeras, corporate retreats, casinos and the Minnesota State Fair, often at the same time.',
      'Season two takes them on the road across all 10,000 lakes, from the State Fair to the Ice Palace, where the horn insists on navigating and every stop ends with a casserole. Season three is the "Seventy Bands" arc, culminating in Tim\'s legendary silent drum solo. Season four adds the northern lights, a waking Paul Bunyan, a promo reel that applauds itself, and the horn\'s growing jealousy of both.'],
    ending: ['In "Encore," the horn reveals it was never lost: it was looking for a band good enough to keep it. The six friends could hand it back to the river and become an ordinary band, or keep it and play forever. They choose a third option. They play one last song so good that the horn decides it no longer needs to be magical, because the band already is. The final shot is a crowded dance floor, the lights coming up, and Tim\'s silent kick drum still keeping time.'],
    about: ['Underneath the chaos, the show is about friendship and the joy of playing music together for people who just want to dance. Every episode ends with the crowd singing the last chorus, and that is the whole point.'],
    reception: ['The series holds one of the highest episode averages on Season Grid, with every episode above 8.5 and the finale near a perfect 10. Viewers praise Henry\'s range, Eric\'s 88-key chord and the "unbelievably tight" rhythm section. The most common complaint is that each episode is "only 45 minutes, and a wedding set is four hours."',
      'Fun fact: Unicorn – The Band is not a real TV show. Unicorn is a real band, though. Book them at theunicornband.com.']};
  return {ID, show, eps, deep, cast: CAST.map(([pid, name, ch]) => [pid, name, ch]), photo: pid => { const c = CAST.find(x => x[0] === pid); return c ? IMG + 'team/' + c[3] + '.jpg' : null; },
    title: {u: IMG + 'bg/hero.jpg', w: 1600, t: 'background', big: IMG + 'bg/hero.jpg'}, site: SITE, is: id => +id === ID};
})();
const TITLE = (function(){
  const mem = {};
  // 3.18: show pictures must never carry words: no logos, titles, taglines or "final season" banners.
  // The show's name is always written by the app itself. In order of preference:
  //   1. this show's intro picture, which was checked by eye for text;
  //   2. a TMDB backdrop marked as having no language (these are the text-free ones), at least 1280 wide;
  //   3. a still from the show's best-rated episode (a real scene from the show);
  //   4. no picture: the card keeps its drawn grid art.
  // TVmaze backgrounds and posters are no longer used here, since many of them have the title or a tagline on them.
  async function tmdbBackdrop(s){
    try{ const id = await WATCH.tmdbId(s); if (!id) return null;
      const j = await WATCH.tmdb('/tv/' + id + '/images?include_image_language=null');
      const b = (j.backdrops || []).filter(x => x.iso_639_1 == null && x.width >= 1280 && Math.abs((x.aspect_ratio || 1.78) - 16 / 9) < 0.1)
        .sort((a, b) => (b.vote_count || 0) - (a.vote_count || 0) || (b.vote_average || 0) - (a.vote_average || 0))[0];
      return b ? {u: 'https://image.tmdb.org/t/p/w1280' + b.file_path, w: 1280, t: 'background', src: 'tmdb'} : null; }catch(e){ return null; }
  }
  function introPic(s){
    const k = (s.n || '').toLowerCase(); const p = (typeof INTRO_PICS !== 'undefined' ? INTRO_PICS : []).find(x => (x[2] || '').toLowerCase() === k);
    return p ? {u: p[0], w: 1920, t: 'background', src: 'intro'} : null;
  }
  async function episodeStill(s){
    const map = await EP.get(s.id).catch(() => null); if (!map) return null;
    const eps = []; (s.s || []).forEach(se => se.e.forEach(e => { const d = map[se.n + '-' + e[0]]; if (d && d.img) eps.push([e[1] || 0, d.img]); }));
    if (!eps.length) Object.values(map).forEach(d => { if (d.img) eps.push([0, d.img]); });
    eps.sort((a, b) => b[0] - a[0]);
    return eps[0] ? {u: eps[0][1], w: 0, t: 'background', src: 'episode'} : null;
  }
  async function get(id){
    if (EGG.is(id)) return EGG.title;
    if (id in mem) return mem[id];
    const s = S.byId[id]; const quick = s && introPic(s); if (quick){ quick.big = quick.u; mem[id] = quick; return quick; }
    const k = 'ti3:' + id; const v = await IDB.get(k); if (v !== undefined && v !== null){ mem[id] = v.u ? v : (quick || null); return mem[id]; }
    if (!navigator.onLine) return quick || undefined;
    try{
      let best = s ? await tmdbBackdrop(s) : null;
      if (!best && s) best = await episodeStill(s);
      if (best) best.big = best.u;
      mem[id] = best; await IDB.set(k, best || {}); return best;
    }catch(e){ return quick || undefined; }
  }
  function html(s){
    const hue = (s.id * 47) % 360;
    return '<div class="titlecard" id="titlecard" style="--h:'+hue+'"><div class="tc-pic"><div class="tc-art">'+miniGrid(s)+'</div></div>'+
      '<div class="tc-txt"><h2>'+esc(s.n)+'</h2><span>'+esc([years(s), s.net].filter(Boolean).join(' · '))+'</span></div>'+(EGG.is(s.id) ? '<button type="button" class="egg-btn" data-egg aria-label="A secret">🦄</button>' : '')+'</div>';
  }
  // Every show picture sits in the same 16:9 frame. Wide pictures fill it; a poster shows whole over a blurred copy of itself.
  function frame(el, p, cls){
    const img = new Image(); img.alt = ''; img.className = cls + (p.t === 'poster' ? ' tall' : '');
    img.onload = () => { if (!el.isConnected) return;
      if (p.t === 'poster'){ const bl = new Image(); bl.alt = ''; bl.className = 'pic-blur'; bl.src = p.u; el.appendChild(bl); }
      el.appendChild(img); el.classList.add('has-pic'); };
    img.src = p.u; return img;
  }
  async function fill(s){
    const p = await get(s.id); if (!p || S.current !== s.id) return;
    const el = $('#titlecard'); if (!el || el.classList.contains('has-img')) return;
    const pic = el.querySelector('.tc-pic');
    const img = frame(pic, p, 'tc-img'); const done = img.onload;
    img.onload = () => { if (S.current !== s.id) return; done(); el.classList.add('has-img');
      if (p.t === 'background'){ const seen = LS.get('tiSeen', []).filter(x => x[0] !== s.id); seen.unshift([s.id, p.u]); LS.set('tiSeen', seen.slice(0, 60)); } };
  }
  return {html, fill, get, frame};
})();
/* ---------- Like this: offline recommendations ----------
   Similarity blends genres, summary keywords, shared cast, network, country, era, tone and rating level.
   Every match carries the reasons it scored, so the app can say why. */
const LIKE = (function(){
  const STOP = new Set('a an the and or but of to in on at for with by from as is are was were be been his her their its this that these those who whom which what when where while after before into over under about up out new one two three him she he they them it series show season seasons episode episodes life lives world story follows set must find takes tv first last also only own more most years year time can will has have had not no all each other s'.split(' '));
  let IDF = null, VEC = {}, CASTSET = {};
  function words(s){ return (s.sum || '').toLowerCase().replace(/[^a-z\s-]/g, ' ').split(/\s+/).filter(w => w.length > 3 && !STOP.has(w)); }
  function prep(){
    if (IDF && Object.keys(VEC).length === S.shows.length) return;
    const df = {}; IDF = {}; VEC = {}; CASTSET = {};
    S.shows.forEach(s => { new Set(words(s)).forEach(w => df[w] = (df[w] || 0) + 1); });
    const N = S.shows.length; Object.keys(df).forEach(w => IDF[w] = Math.log(N / df[w]));
    S.shows.forEach(s => { const v = {}; let n = 0; words(s).forEach(w => { if (df[w] > 1 && df[w] < N * 0.08){ v[w] = (v[w] || 0) + IDF[w]; } });
      Object.values(v).forEach(x => n += x * x); n = Math.sqrt(n) || 1; Object.keys(v).forEach(w => v[w] /= n); VEC[s.id] = v;
      CASTSET[s.id] = new Set(CAST.show(s.id).slice(0, 15).map(c => c[0])); });
  }
  // What kind of show it is. Shows of clearly different kinds (a nature documentary and a sitcom) never match.
  const UNSCRIPTED = ['Reality', 'Game Show', 'Talk Show', 'Panel Show', 'Variety'];
  function kind(s){ const g = s.g || [];
    if (s.t === 'Documentary' || g.includes('Nature')) return 'doc';
    if (UNSCRIPTED.includes(s.t)) return 'unscripted';
    if (g.includes('Anime')) return 'anime';
    return s.t === 'Animation' ? 'animation' : 'scripted'; }
  // A half-hour scripted show with no genre listed is almost always a comedy.
  const funny = s => (s.g || []).includes('Comedy') || (!(s.g || []).length && s.t === 'Scripted' && s.rt && s.rt <= 35);
  const pureComedy = s => funny(s) && !(s.g || []).some(x => ['Drama', 'Crime', 'Thriller', 'Horror', 'War', 'Mystery'].includes(x));
  const DARK = ['Crime', 'Thriller', 'Horror', 'War', 'Mystery', 'Espionage', 'Supernatural'], LIGHT = ['Comedy', 'Family', 'Children', 'Romance', 'Music', 'Food', 'Travel'];
  function tone(s){ const g = s.g || []; const d = g.filter(x => DARK.includes(x)).length, l = g.filter(x => LIGHT.includes(x)).length + (funny(s) && !g.length ? 1 : 0); return d > l ? 'dark' : l > d ? 'light' : 'mid'; }
  function tags(s){
    const t = new Set((s.g || []).concat(s._sub || []));
    if (funny(s)) t.add('Comedy');
    try{ TAGS.of(s).forEach(x => t.add(x)); }catch(e){}
    return t; }
  const COMPAT = {doc: {doc: 0}, unscripted: {unscripted: 0}, anime: {anime: 0, animation: -0.6}, animation: {animation: 0, anime: -0.6, scripted: -1.2}, scripted: {scripted: 0, animation: -1.2}};
  // Similarity of b to a, with reasons. Based on the feel of the shows: genre, sub-genre, tags, themes, cast, tone and format.
  // How well each was rated only breaks near ties. Returns null when the two are clearly different kinds of show.
  function sim(a, b){
    const ka = kind(a), kb = kind(b); if (!(kb in COMPAT[ka])) return null;
    if (funny(a) !== funny(b) && (pureComedy(a) || pureComedy(b))) return null;
    const ta = tags(a), tb = tags(b); const inter = []; ta.forEach(x => { if (tb.has(x)) inter.push(x); });
    const uni = new Set([...ta, ...tb]).size || 1, gj = inter.length / uni;
    let cos = 0, kw = []; const va = VEC[a.id] || {}, vb = VEC[b.id] || {};
    for (const w in va) if (vb[w]){ cos += va[w] * vb[w]; kw.push([w, va[w] * vb[w]]); }
    kw.sort((x, y) => y[1] - x[1]);
    const shared = []; (CASTSET[a.id] || new Set()).forEach(p => { if ((CASTSET[b.id] || new Set()).has(p)) shared.push(p); });
    // Nothing in common at all: no shared genre, tag, theme or cast.
    if (!inter.length && cos < 0.05 && !shared.length) return null;
    const sameNet = a.net && a.net === b.net, sameC = a.c && a.c === b.c;
    const ya = +a.y || 2000, yb = +b.y || 2000, era = Math.max(0, 1 - Math.abs(ya - yb) / 25);
    const half = s => s.rt && s.rt <= 35, sameFormat = half(a) === half(b);
    const ra = a._score || 7, rb = b._score || 7;
    let score = 4.5 * gj + 1.8 * Math.min(cos, 0.6) / 0.6 + 1.4 * Math.min(shared.length, 3) / 3 + (tone(a) === tone(b) ? 0.8 : -0.6) + (sameFormat ? 0.6 : -0.3) +
      (funny(a) === funny(b) ? 0.6 : -1.5) + COMPAT[ka][kb] + 0.4 * era + 0.3 * (sameNet ? 1 : 0) + 0.3 * (sameC ? 1 : 0) + 0.1 * (rb - 7);
    if (BINGE.score(a) >= 70 && BINGE.score(b) >= 70) score += 0.2;
    const why = [];
    if (inter.length) why.push(inter.slice(0, 3).join(', '));
    if (shared.length){ const names = shared.slice(0, 2).map(pid => { const p = CAST.person(pid); return p ? p.name : ''; }).filter(Boolean); if (names.length) why.push('shares cast: ' + names.join(', ')); }
    if (kw.length && cos > 0.08) why.push('themes: ' + kw.slice(0, 3).map(k => k[0]).join(', '));
    if (sameNet) why.push('also on ' + b.net); else if (sameC && b.c !== 'US') why.push(b.c === 'GB' ? 'also British' : 'same country');
    return {score, why};
  }
  // Recommend for a set of seed shows. Own ratings and critic predictions nudge the ranking.
  function recommend(seedIds, n){
    prep(); const seeds = seedIds.map(id => S.byId[id]).filter(Boolean); if (!seeds.length) return [];
    const pred = (() => { try{ return predictions().pred; }catch(e){ return {}; } })();
    const disliked = Object.entries(S.my).filter(([id, v]) => v <= 4 && S.byId[id]).map(([id]) => S.byId[id]);
    const seen = new Set(seedIds.map(Number));
    const out = [];
    S.shows.forEach(b => { if (seen.has(b.id)) return;
      let best = null, total = 0; seeds.forEach(a => { const r = sim(a, b); if (!r) return; total += r.score; if (!best || r.score > best.score) best = Object.assign({from: a}, r); });
      if (!best || best.score < 2) return;
      let sc = total / seeds.length * 0.6 + best.score * 0.4;
      if (pred[b.id] && !S.my[b.id]) sc += (pred[b.id].v - 7) * 0.08;
      disliked.forEach(d => { const r = sim(d, b); if (r && r.score > 4.5) sc -= 0.6; });
      if (S.my[b.id]) sc -= 0.8; // already rated: show lower
      out.push({s: b, sc, why: best.why, from: best.from});
    });
    return out.sort((x, y) => y.sc - x.sc).slice(0, n || 40);
  }
  // A show's title card picture, filled in as it scrolls into view (the grid stays when there is no picture or no connection).
  const pic = s => '<span class="tpic" data-tpic="'+s.id+'"></span>'+miniGrid(s);
  let picQ = [], picBusy = 0, picIO = null;
  function picNext(){
    while (picBusy < 3 && picQ.length){ const el = picQ.shift(); picBusy++;
      TITLE.get(+el.dataset.tpic).then(p => { if (p && p.u && el.isConnected) TITLE.frame(el, p, 'tp-img'); })
        .catch(() => {}).then(() => { picBusy--; picNext(); }); } }
  function pics(){
    const els = $$('[data-tpic]:not([data-tq])'); if (!els.length) return;
    if (!picIO && 'IntersectionObserver' in window) picIO = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting){ picIO.unobserve(e.target); const t = e.target.querySelector('[data-tpic]'); if (t){ picQ.push(t); picNext(); } } }), {rootMargin: '300px'});
    // The picture box stays hidden until it has a picture, so watch the row or tile it sits in.
    els.forEach(el => { el.dataset.tq = '1'; if (picIO) picIO.observe(el.parentNode); else picQ.push(el); }); picNext();
  }
  function tile(r){ const s = r.s;
    return '<button class="tile" data-open="'+s.id+'">'+tileBody(s)+'</button>'; }
  function moreHTML(s){
    const recs = recommend([s.id], 6);
    return '<div class="sectionh"><h3>More like this</h3><button class="btn small" data-likefrom="'+s.id+'">See more</button></div>'+
      '<div class="tiles likerow">'+recs.map(r => tile(r).replace('</span></button>', '</span><small class="why">'+esc(r.why.slice(0, 2).join(' · '))+'</small></button>')).join('')+'</div>';
  }
  function renderTab(){
    const out = $('#like-out'), chips = $('#like-seeds'); if (!out) return;
    S.likeSeeds = (S.likeSeeds || []).filter(id => S.byId[id]);
    chips.innerHTML = S.likeSeeds.map(id => '<button class="chip seed" data-unseed="'+id+'">'+esc(S.byId[id].n)+' ✕</button>').join('') ||
      '<span class="muted">Add shows you love, or tap “Use my top rated”.</span>';
    if (!S.likeSeeds.length){ out.innerHTML = ''; return; }
    const recs = recommend(S.likeSeeds, 40);
    out.innerHTML = '<p class="note">Because you like '+esc(S.likeSeeds.map(id => S.byId[id].n).join(', '))+':</p><div class="like-list">'+recs.map((r, i) =>
      '<button class="like-row" data-open="'+r.s.id+'"><span class="lr-n">'+(i+1)+'</span><span class="lr-pic">'+pic(r.s)+badge(r.s._score)+'</span><span class="lr-t">'+WL.tag(r.s.id)+'<b>'+esc(r.s.n)+'</b> <small>'+esc([years(r.s), r.s.net].filter(Boolean).join(' · '))+'</small>'+
      (BINGE.score(r.s) >= 70 ? ' <span class="binge-tag">🍿 Binge</span>' : '')+
      '<span class="lr-why">'+(S.likeSeeds.length > 1 ? 'Like '+esc(r.from.n)+': ' : '')+esc(r.why.join(' · ') || 'similar overall')+'</span></span></button>').join('')+'</div>';
    pics();
  }
  function suggest(q){
    const box = $('#like-sugg'); q = norm(q); if (!q){ box.innerHTML = ''; return; }
    const hits = S.shows.filter(s => s._key.includes(q)).sort((a, b) => (b.w||0) - (a.w||0)).slice(0, 8);
    box.innerHTML = hits.map(s => '<button class="chip" data-seed="'+s.id+'">+ '+esc(s.n)+' <small>'+esc(s.y||'')+'</small></button>').join('');
  }
  return {recommend, moreHTML, renderTab, suggest, pics};
})();

/* ---------- Binge-worthy: serialized shows that keep you clicking "next episode" ----------
   Score 0-100 from: a curated seed list, genre, summary words about cliffhangers, conspiracies and races
   against time, how well ratings hold up across the run, season length and serialized vs. procedural hints. */
const BINGE = (function(){
  const SEED = /^(24|breaking bad|lost|prison break|homeland|stranger things|line of duty|the wire|game of thrones|dark|ozark|succession|better call saul|the sopranos|mr\. robot|westworld|the americans|money heist|la casa de papel|squid game|alice in borderland|severance|bodyguard|the night manager|the fall|happy valley|broadchurch|the killing|sherlock|peaky blinders|narcos|mindhunter|true detective|fargo|the leftovers|orphan black|battlestar galactica|fringe|the expanse|from|yellowjackets|the bear|killing eve|the boys|the last of us|house of cards|scandal|how to get away with murder|dexter|sons of anarchy|vikings|the walking dead|attack on titan|death note|the 100|banshee|the shield|spartacus|black sails|12 monkeys|jack ryan|tom clancy's jack ryan|reacher|slow horses|shogun|shōgun|the night of|sharp objects|big little lies|mare of easttown|unforgotten|the missing|utopia|misfits|chernobyl|band of brothers|the terror|the haunting of hill house|from|silo|andor|the queen's gambit|mindhunter|daredevil|marvel's daredevil|bates motel|the blacklist|person of interest|alias|heroes|prison break|24: legacy|the bridge|bron.broen|the tourist|the capture|vigil|the responder|giri.haji|the serpent|mr inbetween|dead to me|you|the handmaid's tale|the stranger|safe|the night agent|jujutsu kaisen|demon slayer|steins;gate|code geass|erased|kaiji|liar game|as the gods will)$/i;
  const HOOK = /\b(cliffhang|conspirac|race against|countdown|ticking|twist|betray|secret|missing|disappear|kidnap|hunt|on the run|escape|survive|surviv|deadly|murder|serial killer|assassin|terror|bomb|cartel|heist|cover-up|cover up|investigat|mystery|mysterious|sinister|dark|dangerous|deadly game|death game|revenge|war|empire|power struggle|double life|undercover|spy|agent)\w*/g;
  const PROC = /\b(each week|case of the week|every week|weekly|cases|patients|anthology|sketch|talk show|panel|quiz|competition|contestants|hosted by)\b/;
  const GOOD = {Thriller: 14, Mystery: 10, Crime: 8, Espionage: 10, 'Science-Fiction': 6, Horror: 6, Drama: 6, Supernatural: 4, War: 4, Action: 4, Fantasy: 3, Adventure: 2};
  const BAD = {Comedy: -14, Family: -8, Children: -15, Reality: -25, 'Talk Show': -30, 'Game Show': -30, Documentary: -18, Variety: -25, Food: -20, Travel: -20, Nature: -20, Music: -8, Sports: -10};
  const cache = {};
  function calc(s){
    let sc = 30; const why = [];
    if (SEED.test(s.n)){ sc += 25; why.push('a classic binge'); }
    (s.g || []).concat([s.t]).forEach(g => { if (GOOD[g]) sc += GOOD[g]; if (BAD[g]) sc += BAD[g]; });
    const sum = (s.sum || '').toLowerCase(); const hooks = new Set(sum.match(HOOK) || []);
    if (hooks.size){ sc += Math.min(hooks.size, 4) * 4; why.push('story hooks: ' + Array.from(hooks).slice(0, 3).join(', ')); }
    if (PROC.test(sum)){ sc -= 12; }
    if (s._epavg != null){ sc += (s._epavg - 7.5) * 8; if (s._epavg >= 8.2) why.push('episodes rated ' + fmt(s._epavg) + ' on average'); }
    if (s._sd != null && s._nr >= 8){ sc += (0.45 - s._sd) * 20; if (s._sd < 0.35) why.push('ratings hold steady'); }
    const seasons = s.s.length, eps = s._neps / Math.max(1, seasons);
    if (eps >= 6 && eps <= 13){ sc += 6; why.push('tight ' + Math.round(eps) + '-episode seasons'); } else if (eps >= 20) sc -= 5;
    if (s.rt && s.rt >= 40) sc += 4;
    if (SEED.test(s.n)) sc = Math.max(sc, 82);
    const v = Math.round(100 / (1 + Math.exp(-(sc - 62) / 14)));
    return {v, raw: sc, why};
  }
  function get(s){ if (!s) return {v: 0, why: []}; const k = s.id + ':' + (s._epavg || 0); return cache[k] || (cache[k] = calc(s)); }
  function score(s){ return get(s).v; }
  function renderTab(){
    const el = $('#binge-out'); if (!el) return;
    const g = $('#binge-genre').value, hide = $('#binge-hide').checked;
    let list = S.shows.filter(s => score(s) >= 60 && (!g || (s.g || []).includes(g) || s.t === g) && !(hide && S.my[s.id]));
    list.sort((a, b) => get(b).raw - get(a).raw || (b._score || 0) - (a._score || 0));
    const lim = S.bingeLim || 60;
    el.innerHTML = '<p class="note">'+list.length+' binge-worthy shows. The score weighs cliffhanger-style story hooks, serialized genres, how well episode ratings hold up and season length.</p><div class="like-list">'+
      list.slice(0, lim).map((s, i) => { const b = get(s);
        return '<button class="like-row" data-open="'+s.id+'"><span class="lr-n">'+(i+1)+'</span><span class="bscore" title="Binge score">'+b.v+'</span><span class="lr-t"><b>'+esc(s.n)+'</b> <small>'+esc([years(s), s.net, fmt(s._score)].filter(Boolean).join(' · '))+'</small><span class="lr-why">'+esc(b.why.join(' · '))+'</span></span></button>'; }).join('')+'</div>'+
      (list.length > lim ? '<button class="btn more" id="binge-more">Show more ('+(list.length - lim)+' left)</button>' : '');
  }
  return {score, get, renderTab};
})();

/* ---------- Where to watch (TMDB, data by JustWatch) ----------
   Needs the user's free TMDB key (Data & Keys). Results are kept per show with their date, so the last list shows offline. */
const WATCH = (function(){
  const IMG = 'https://image.tmdb.org/t/p/w92';
  const key = () => LS.get('tmdbKey', '') || SHARED_KEYS.tmdb, country = () => LS.get('tmdbCountry', 'US');
  async function tmdb(path){ const sep = path.includes('?') ? '&' : '?'; return getJSON('https://api.themoviedb.org/3' + path + sep + 'api_key=' + encodeURIComponent(key())); }
  async function tmdbId(s){
    if (EGG.is(s.id)) return null;
    const k = 'tm:' + s.id; const v = await IDB.get(k); if (v) return v;
    let id = null;
    if (s.imdb){ const f = await tmdb('/find/' + s.imdb + '?external_source=imdb_id'); if (f.tv_results && f.tv_results[0]) id = f.tv_results[0].id; }
    if (!id){ const q = await tmdb('/search/tv?query=' + encodeURIComponent(s.n) + (s.y ? '&first_air_date_year=' + s.y : '')); if (q.results && q.results[0]) id = q.results[0].id; }
    if (id) await IDB.set(k, id); return id;
  }
  async function load(s, force){
    const k = 'wp:' + s.id; let v = await IDB.get(k);
    const fresh = v && v.c === country() && Date.now() - v.t < 3 * 864e5;
    if ((fresh && !force) || !navigator.onLine || !key()) return v;
    try{
      const id = await tmdbId(s); if (!id) return v || {t: Date.now(), c: country(), none: true};
      const d = await tmdb('/tv/' + id + '/watch/providers'); const r = (d.results || {})[country()] || {};
      const pick = a => (a || []).map(p => [p.provider_name, p.logo_path]);
      v = {t: Date.now(), c: country(), link: r.link || '', sub: pick(r.flatrate), free: pick((r.free || []).concat(r.ads || [])), rent: pick(r.rent), buy: pick(r.buy)};
      await IDB.set(k, v); return v;
    }catch(e){ return v; }
  }
  // Each service opens on a search for the show. These are the services' own web addresses, which iPhone and iPad
  // hand to the service's app when it is installed; otherwise the website opens (and offers its app).
  // TMDB doesn't give each service's exact page for a show, so services not listed here use the JustWatch page.
  const SVC = [
    [/netflix/i, 'https://www.netflix.com/search?q='], [/hulu/i, 'https://www.hulu.com/search?q='], [/disney/i, 'https://www.disneyplus.com/search?q='],
    [/^(hbo )?max\b|hbo max/i, 'https://play.max.com/search?q='], [/prime video|amazon video|amazon/i, 'https://www.primevideo.com/search?phrase='],
    [/apple tv/i, 'https://tv.apple.com/search?term='], [/peacock/i, 'https://www.peacocktv.com/search?q='], [/paramount/i, 'https://www.paramountplus.com/search/?q='],
    [/youtube/i, 'https://www.youtube.com/results?search_query='], [/tubi/i, 'https://tubitv.com/search/'], [/crunchyroll/i, 'https://www.crunchyroll.com/search?q='],
    [/google play/i, 'https://play.google.com/store/search?c=movies&q='], [/starz/i, 'https://www.starz.com/us/en/search?q='], [/amc\+|amc plus/i, 'https://www.amcplus.com/search?q='],
    [/britbox/i, 'https://www.britbox.com/us/search?q='], [/pluto/i, 'https://pluto.tv/search/details?query='], [/fubo/i, 'https://www.fubo.tv/search?q='],
  ];
  let NOW = null;
  function linkFor(n){ const s = NOW && S.byId[NOW.id]; const hit = SVC.find(([re]) => re.test(n));
    if (hit && s) return hit[1] + encodeURIComponent(s.n); return NOW && NOW.link || ''; }
  function row(label, list){ if (!list || !list.length) return '';
    return '<div class="wp-row"><span class="wp-k">'+label+'</span><span class="wp-l">'+list.map(([n, logo]) => { const u = linkFor(n), inner = (logo ? '<img src="'+IMG+logo+'" alt="" loading="lazy">' : '')+esc(n);
      return u ? '<a class="wp-p" href="'+esc(u)+'" target="_blank" rel="noopener" aria-label="Open '+esc(n)+'">'+inner+'<i aria-hidden="true">↗</i></a>' : '<span class="wp-p">'+inner+'</span>'; }).join('')+'</span></div>'; }
  function html(v){
    if (!key()) return '<p class="muted">Add your free TMDB key in Data & Keys (⚙ menu) to see where this show is streaming.</p>';
    if (!v) return '<p class="muted">'+(navigator.onLine ? 'Loading…' : 'Connect to the internet once to see where this show is streaming.')+'</p>';
    const rows = row('Stream', v.sub) + row('Free', v.free) + row('Rent', v.rent) + row('Buy', v.buy);
    return (rows ? '<p class="wp-tip">Tap a service to open the show there. It opens in the app if you have it.</p>' + rows : '<p class="muted">Not streaming anywhere in '+esc(v.c)+' right now.</p>')+
      '<p class="wp-src">'+(v.link ? '<a href="'+esc(v.link)+'" target="_blank" rel="noopener">See all options</a> · ' : '')+'Checked '+new Date(v.t).toLocaleDateString()+' for '+esc(v.c)+'. Data by JustWatch via TMDB.</p>';
  }
  async function fill(s){
    const el = $('#watch'); if (!el) return;
    const c0 = await IDB.get('wp:' + s.id); NOW = {id: s.id, link: c0 && c0.link}; el.innerHTML = html(c0);
    const v = await load(s); NOW = {id: s.id, link: v && v.link}; if (S.current === s.id && $('#watch')) $('#watch').innerHTML = html(v);
  }
  return {fill, key, tmdb, tmdbId, load};
})();
/* ---------- Real critics ----------
   Trakt: people who wrote about the shows you liked and rated them highly. Their public ratings are compared with
   yours show by show, exactly like the critics below. TMDB: written reviews for each show. */
const TRAKT = (function(){
  const API = 'https://api.trakt.tv';
  async function get(p){ const r = await fetch(API + p, {headers: {'Content-Type': 'application/json', 'trakt-api-version': '2', 'trakt-api-key': SHARED_KEYS.trakt}}); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }
  let byImdb = null; const imdbMap = () => byImdb || (byImdb = new Map(S.shows.filter(s => s.imdb).map(s => [s.imdb, s.id])));
  let LIST = LS.get('traktCritics', null), busy = false;
  async function slug(s){ const k = 'tk:' + s.id; const v = await IDB.get(k); if (v) return v; if (!s.imdb) return null;
    const r = await get('/search/imdb/' + s.imdb + '?type=show'); const sl = r[0] && r[0].show && r[0].show.ids && r[0].show.ids.slug; if (sl) await IDB.set(k, sl); return sl; }
  function liked(){ const mine = Object.entries(S.my).filter(([id]) => S.byId[id]); const mean = mine.length ? mine.reduce((a, p) => a + p[1], 0) / mine.length : 7.5;
    return mine.filter(([id, v]) => S.myQ[id] ? S.myQ[id] !== 'nope' : v >= Math.max(7, mean)).sort((a, b) => b[1] - a[1]).map(([id]) => +id); }
  async function build(prog){
    if (busy) return LIST; busy = true;
    try{
      const like = liked().slice(0, 20); if (like.length < 2) return LIST;
      const users = new Map();
      for (let i = 0; i < like.length; i++){ const s = S.byId[like[i]]; prog && prog('Reading what Trakt members said about ' + s.n + ' (' + (i + 1) + ' of ' + like.length + ')…');
        let sl = null; try{ sl = await slug(s); }catch(e){} if (!sl) continue;
        let cs = []; try{ cs = await get('/shows/' + sl + '/comments/likes?limit=100'); }catch(e){}
        cs.forEach(c => { const u = c.user; if (!u || u.private) return; const r = c.user_stats && c.user_stats.rating; if (!r || r < 7) return;
          const k = (u.ids && u.ids.slug) || u.username; if (!k) return;
          const x = users.get(k) || {k, name: u.name || u.username, shows: new Set(), review: {}}; x.shows.add(s.id);
          if (!c.spoiler && c.comment && c.comment.length > 60 && !x.review[s.id]) x.review[s.id] = c.comment.replace(/\s+/g, ' ').slice(0, 320);
          users.set(k, x); }); }
      const cand = [...users.values()].sort((a, b) => b.shows.size - a.shows.size).slice(0, 25);
      const list = [];
      for (const x of cand){ prog && prog('Comparing your ratings with ' + x.name + '…');
        let rs = []; try{ rs = await get('/users/' + encodeURIComponent(x.k) + '/ratings/shows'); }catch(e){ continue; }
        const scores = {}; rs.forEach(r => { const id = r.show && r.show.ids && imdbMap().get(r.show.ids.imdb); if (id && r.rating) scores[id] = r.rating * 10; });
        if (Object.keys(scores).length < 8) continue;
        list.push({id: 'trakt:' + x.k, name: x.name, url: 'https://trakt.tv/users/' + encodeURIComponent(x.k), trakt: true, scores, review: x.review}); }
      LIST = {t: Date.now(), list}; LS.set('traktCritics', LIST); return LIST;
    }finally{ busy = false; }
  }
  return {list: () => LIST ? LIST.list : [], when: () => LIST ? LIST.t : 0, busy: () => busy, build, slug, get};
})();
/* Friends and family: each person shares a link with their ratings. Opening it adds them as a critic on this device.
   With sync on, the link points to a private GitHub file that stays up to date; otherwise it carries a snapshot. */
const FRIENDS = (function(){
  const FILE = 'season-grid-taste.json';
  let list = LS.get('friends', []);
  const save = () => LS.set('friends', list);
  const enc = o => btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const dec = t => JSON.parse(decodeURIComponent(escape(atob(t.replace(/-/g, '+').replace(/_/g, '/')))));
  const myScores = () => { const o = {}; Object.entries(S.my).forEach(([id, v]) => { if (v && S.byId[id]) o[id] = v; }); return o; };
  const asCritic = f => ({id: 'fr:' + f.k, name: f.name, friend: true, scores: Object.fromEntries(Object.entries(f.r).map(([id, v]) => [id, v * 10])), k: f.k, live: !!f.g, t: f.t});
  async function publish(){
    const tok = LS.get('ghToken', ''); if (!tok) return null;
    const body = JSON.stringify({app: 'season-grid-taste', name: LS.get('myName', ''), updated: new Date().toISOString(), r: myScores()});
    const h = {'Authorization': 'Bearer ' + tok, 'Accept': 'application/vnd.github+json', 'Content-Type': 'application/json'};
    let id = LS.get('tasteGist', '');
    if (id){ const r = await fetch('https://api.github.com/gists/' + id, {method: 'PATCH', headers: h, body: JSON.stringify({files: {[FILE]: {content: body}}})}); if (r.ok){ LS.set('tastePub', Date.now()); return id; } if (r.status !== 404) return null; }
    const r = await fetch('https://api.github.com/gists', {method: 'POST', headers: h, body: JSON.stringify({public: false, description: 'Season Grid: my TV taste, shared with friends', files: {[FILE]: {content: body}}})});
    if (!r.ok) return null; id = (await r.json()).id; LS.set('tasteGist', id); LS.set('tastePub', Date.now()); return id;
  }
  function share(){
    const n = Object.keys(myScores()).length; if (n < 5){ toast('Rate at least 5 shows first, so friends can compare.'); return; }
    const name = LS.get('myName', '');
    if (!name){ const el = $('#wl-sheet');
      el.innerHTML = '<div class="sheet-back" data-wlclose></div><div class="sheet wl-sh ls-sh" role="dialog" aria-modal="true"><h3>Share My Taste</h3><p class="note">Your first name, so friends know whose ratings these are:</p>' +
        '<input class="ls-url" id="fr-name" maxlength="30" autocomplete="given-name" placeholder="First name"><div class="wl-opts"><button class="wl-opt wl-all" id="fr-make">Make My Link</button><button class="wl-opt wl-cancel" data-wlclose>Cancel</button></div></div>';
      el.hidden = false; document.body.classList.add('noscroll');
      const go = () => { const v = $('#fr-name').value.trim().slice(0, 30); if (!v){ $('#fr-name').focus(); return; } LS.set('myName', v); share(); };
      $('#fr-make').addEventListener('click', go); $('#fr-name').addEventListener('keydown', e => { if (e.key === 'Enter') go(); }); setTimeout(() => $('#fr-name').focus(), 50); return; }
    const snap = APP_URL + '#taste=' + enc({n: name, r: myScores()});
    const gid = LS.get('tasteGist', ''), live = !!LS.get('ghToken', '');
    const ls = linkSheet({title: name + '\'s TV taste on Season Grid', text: 'See how our TV taste compares: ' + n + ' shows I have rated.', url: gid && live ? APP_URL + '#taste=g.' + gid : snap,
      note: 'Friends who open this link can add you as one of their critics and see how much you agree. ' + (live ? 'Because sync is on, your link stays up to date as you rate more shows.' : 'The link holds your ratings as of today. Share it again later to send newer ones.')});
    if (live && navigator.onLine) publish().then(id => { if (id) ls.set(APP_URL + '#taste=g.' + id); }).catch(() => {});
  }
  async function fetchLive(id){ const g = await fetch('https://api.github.com/gists/' + id, {cache: 'no-store'}).then(r => r.ok ? r.json() : null); const f = g && g.files && g.files[FILE]; if (!f) return null;
    let text = f.content; if (f.truncated && f.raw_url) text = await fetch(f.raw_url).then(r => r.text()); const d = JSON.parse(text); return {n: d.name, r: d.r}; }
  function add(name, r, g){ const k = g || name.toLowerCase().replace(/[^a-z0-9]+/g, '-'); list = list.filter(f => f.k !== k);
    const rr = {}; Object.entries(r || {}).forEach(([id, v]) => { if (S.byId[id] && v >= 1 && v <= 10) rr[id] = +v; });
    list.push({k, name: (name || 'A friend').slice(0, 30), r: rr, g: g || '', t: Date.now()}); save(); }
  async function fromLink(){
    const m = /[#&]taste=([A-Za-z0-9_.-]+)/.exec(location.hash); if (!m) return;
    history.replaceState(null, '', location.pathname + location.search);
    let d = null, g = '';
    try{ if (m[1].startsWith('g.')){ g = m[1].slice(2); d = await fetchLive(g); } else d = dec(m[1]); }catch(e){ d = null; }
    if (!d || !d.r){ toast('That taste link could not be read.'); return; }
    const n = Object.keys(d.r).filter(id => S.byId[id]).length;
    const go = () => { const el = $('#wl-sheet'); el.innerHTML = '<div class="sheet-back" data-wlclose></div><div class="sheet wl-sh" role="dialog" aria-modal="true"><h3>' + esc(d.n || 'A friend') + '\'s TV taste</h3>' +
      '<p class="note">' + esc(d.n || 'Your friend') + ' shared ratings for ' + n + ' shows. Add them as one of your critics to see how much you agree and what they loved that you haven\'t seen.' + (g ? ' Their ratings stay up to date.' : '') + '</p>' +
      '<div class="wl-opts"><button class="wl-opt wl-all" id="fr-add">＋ Add ' + esc(d.n || 'them') + ' as a Critic</button><button class="wl-opt wl-cancel" data-wlclose>Not Now</button></div></div>';
      el.hidden = false; document.body.classList.add('noscroll');
      $('#fr-add').addEventListener('click', () => { add(d.n, d.r, g); el.hidden = true; document.body.classList.remove('noscroll'); toast((d.n || 'Your friend') + ' added to your critics'); setTab('critics'); }); };
    if ($('#splash')){ const t = setInterval(() => { if (!$('#splash')){ clearInterval(t); go(); } }, 300); } else go();
  }
  // Live friends refresh when the Critics page opens (at most every 6 hours); your own live file too.
  async function refresh(){
    if (!navigator.onLine) return false; let changed = false;
    for (const f of list.filter(f => f.g && Date.now() - f.t > 6 * 36e5)){ try{ const d = await fetchLive(f.g); if (d){ f.r = d.r; f.name = d.n || f.name; f.t = Date.now(); changed = true; } }catch(e){} }
    if (changed) save();
    if (LS.get('tasteGist', '') && Date.now() - LS.get('tastePub', 0) > 6 * 36e5) publish().catch(() => {});
    return changed;
  }
  function remove(k){ list = list.filter(f => f.k !== k); save(); }
  return {critics: () => list.map(asCritic), share, fromLink, refresh, remove, count: () => list.length};
})();
const REVIEWS = (function(){
  async function tmdb(s){
    const k = 'rv:' + s.id; let v = await IDB.get(k);
    if ((v && Date.now() - v.t < 7 * 864e5) || !navigator.onLine) return v;
    try{ const id = await WATCH.tmdbId(s); if (!id) return v; const d = await WATCH.tmdb('/tv/' + id + '/reviews');
      v = {t: Date.now(), list: (d.results || []).slice(0, 6).map(r => ({n: r.author || (r.author_details && r.author_details.username) || 'TMDB member', r: r.author_details && r.author_details.rating, c: (r.content || '').replace(/[*_#>]+/g, '').replace(/\s+/g, ' ').trim(), u: r.url, d: (r.created_at || '').slice(0, 4)}))};
      await IDB.set(k, v); return v; }catch(e){ return v; }
  }
  async function fill(s){
    const el = $('#tmdb-rev'); if (!el) return;
    const v = await tmdb(s); if (!el.isConnected || S.current !== s.id) return;
    el.innerHTML = v && v.list.length ? '<h4 class="rv-h">Reviews on TMDB</h4>' + v.list.slice(0, 4).map(r => '<div class="rv"><div class="rv-t"><b>' + esc(r.n) + '</b>' + (r.r ? '<span class="rv-sc">' + esc(String(r.r)) + '/10</span>' : '') + (r.d ? '<small>' + esc(r.d) + '</small>' : '') + '</div>' +
        '<p>' + esc(r.c.length > 320 ? r.c.slice(0, 320).replace(/\s\S*$/, '') + '…' : r.c) + '</p>' + (r.u ? '<a href="' + esc(r.u) + '" target="_blank" rel="noopener">Read the full review on TMDB ›</a>' : '') + '</div>').join('')
      : navigator.onLine || v ? '<p class="muted">No written reviews on TMDB for this show yet.</p>' : '<p class="muted">Reviews need an internet connection the first time.</p>';
  }
  return {tmdb, fill};
})();

/* ---------- Tags: search shows by themes like "twist ending" ----------
   Three sources: tags worked out from each show's story, genres and stats (always there, offline);
   AniList tags for anime (bundled in tags.json); and TMDB keywords, downloaded on this device
   with the user's own TMDB key and kept in IndexedDB so they work offline. */
const TAGS = (function(){
  let AL = {}, KW = {}, all = null;
  const RULES = [
    ['plot twists', /\btwist(s|ed|y)?\b|shocking reveal|nothing is (as|what) it seems|not what (it|they) seems?/],
    ['cliffhangers', /cliffhang/], ['anthology', /anthology/], ['mockumentary', /mockumentary|documentary[- ]style|fly-on-the-wall/],
    ['sketch comedy', /\bsketch/], ['satire', /satir|parod|spoof|lampoon/], ['time travel', /time[- ]travel|back in time|through time|time loop/],
    ['post-apocalyptic', /apocalyp|end of the world|wasteland|after the collapse/], ['zombies', /zombie|undead/], ['vampires', /vampire/],
    ['werewolves', /werewol/], ['ghosts', /\bghost|haunt/], ['serial killer', /serial killer/], ['heist', /heist|robbery|con artist|grifter|\bcons?\b/],
    ['conspiracy', /conspirac|cover[- ]up/], ['detective', /detective|inspector|sleuth|private investigator/], ['organized crime', /\bmob\b|mafia|crime family|cartel|gangster|drug lord|kingpin/],
    ['small town', /small[- ]town|village|tiny town|rural/], ['coming of age', /coming[- ]of[- ]age|adolescen|growing up/], ['high school', /high school/],
    ['superheroes', /superhero|super hero|superpower|super-powered|vigilante|mutant/], ['space', /\bspace\b|spaceship|starship|galaxy|planet/],
    ['aliens', /alien|extraterrestrial/], ['dystopia', /dystopi|totalitarian|authoritarian regime/], ['survival', /surviv|stranded|plane crash|crashed on|deserted island|castaway/],
    ['death game', /death game|deadly game|game of death|games? to survive|deadly games/], ['period drama', /\b1[5-9]\d0s\b|\b1[5-9]th century|victorian|medieval|regency|world war|civil war/],
    ['true story', /true story|real[- ]life|based on the life|true events/], ['based on a book', /based on (the |a )?(best-?selling |acclaimed )?(novels?|books?|series of novels)/],
    ['based on manga', /manga/], ['based on comics', /comic book|graphic novel|dc comics|marvel/], ['revenge', /revenge|vengeance|avenge/],
    ['spies', /\bspy\b|spies|espionage|undercover|\bcia\b|\bmi6\b|\bkgb\b/], ['lawyers', /lawyer|attorney|law firm|courtroom/],
    ['doctors', /doctor|hospital|surgeon|medical|\bnurse/], ['cops', /police|\bcops?\b|precinct|\bfbi\b/], ['politics', /politic|president|white house|government|senator|prime minister|parliament/],
    ['robots and AI', /robot|android|artificial intelligence|\bai\b|cyborg/], ['magic', /magic|wizard|witch|sorcer/], ['dragons', /dragon/], ['cults', /\bcult\b/],
    ['prison', /prison|inmate|\bjail/], ['road trip', /road trip/], ['multiverse', /multivers|parallel (world|universe|dimension)|alternate (reality|universe|dimension)/],
    ['puppets', /puppet/], ['absurd humor', /absurd|surreal|bizarre|deranged|weird/], ['psychological', /psycholog|mind games|paranoi|obsess/],
    ['family drama', /dysfunctional|family business|family secrets|siblings/], ['workplace', /office|workplace|co-?workers|employees|staff of/],
    ['war', /\bwar\b|soldier|military|army|battlefield/], ['sports', /\bteam\b|coach|football|basketball|baseball|soccer|boxing|wrestl/],
    ['music', /\bband\b|musician|singer|rock star|rapper|hip-hop/], ['food', /chef|restaurant|kitchen|cooking/], ['teens', /teen/],
    ['mystery box', /mysterious (island|town|signal|disappearance)|strange (events|occurrences)|unexplained/], ['monsters', /monster|creature|demon/],
  ];
  function derive(s){
    const g = s.g || [], sum = (s.sum || '').toLowerCase(), out = new Set();
    RULES.forEach(([tag, re]) => { if (re.test(sum)) out.add(tag); });
    g.forEach(x => out.add(x.toLowerCase().replace('science-fiction', 'sci-fi')));
    const b = BINGE.score(s); if (b >= 70) out.add('binge-worthy'); if (b >= 80) out.add('cliffhangers');
    const comedy = g.includes('Comedy');
    if (comedy && (g.includes('Crime') || g.includes('Horror') || g.includes('Thriller') || /dark(ly)? comed|black comedy|dark humou?r|morbid/.test(sum))) out.add('dark comedy');
    if (comedy && out.has('workplace')) out.add('workplace comedy');
    if (s.s.length === 1 && s.st === 'Ended' && s._neps <= 12) out.add('miniseries');
    if (s.s.length >= 10) out.add('long-running');
    if (s.st === 'Ended' && s.s.length === 1 && s._neps > 6) out.add('one and done');
    if (s.t === 'Animation' && s.l === 'English' && !g.includes('Children') && !g.includes('Family')) out.add('adult animation');
    if (s.l === 'Japanese' && (s.t === 'Animation' || g.includes('Anime'))) out.add('anime');
    if (s.rt && s.rt <= 15) out.add('short episodes');
    const cc = {GB: 'British', CA: 'Canadian', AU: 'Australian', KR: 'Korean', JP: 'Japanese', DE: 'German', FR: 'French', ES: 'Spanish', IE: 'Irish', NZ: 'New Zealand'}[s.c]; if (cc) out.add(cc);
    if (['DK','SE','NO','IS','FI'].includes(s.c) && g.includes('Crime')) out.add('Nordic noir');
    if (/adult swim/i.test(s.net)) out.add('Adult Swim');
    if ((s._score || 0) >= 8.5) out.add('highly rated');
    if (EMMY.sum(s.id).w > 0) out.add('Emmy winner');
    if (s.t && s.t !== 'Scripted' && s.t !== 'Animation') out.add(s.t.toLowerCase());
    return out;
  }
  function of(s){
    if (s._tg) return s._tg;
    const t = derive(s);
    (AL[s.id] || []).forEach(x => t.add(x.toLowerCase()));
    (KW[s.id] || []).forEach(x => t.add(x.toLowerCase()));
    return (s._tg = t);
  }
  function reset(){ all = null; S.shows.forEach(s => { s._tg = null; }); }
  // Every tag with how many shows carry it, most common first.
  function list(){
    if (all) return all;
    const c = {}; S.shows.forEach(s => of(s).forEach(t => { c[t] = (c[t] || 0) + 1; }));
    return (all = Object.entries(c).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));
  }
  function suggest(q, n){ q = q.trim().toLowerCase(); const L = list().filter(([t]) => !(S.f.tags || []).includes(t));
    if (!q) return L.slice(0, n);
    return L.filter(([t]) => t.includes(q)).sort((a, b) => (b[0].startsWith(q) - a[0].startsWith(q)) || b[1] - a[1]).slice(0, n); }
  async function load(){
    try{ const r = await fetch('tags.json'); if (r.ok){ const d = await r.json(); AL = d.anilist || {}; } }catch(e){}
    KW = (await IDB.get('kw')) || {}; reset();
  }
  // TMDB keywords for one show (when its page opens), or for every show (Data & Keys button).
  async function fetchOne(s){
    if (KW[s.id] || !WATCH.key() || !navigator.onLine) return false;
    const id = await WATCH.tmdbId(s); if (!id){ KW[s.id] = []; return true; }
    const d = await WATCH.tmdb('/tv/' + id + '/keywords'); KW[s.id] = ((d && d.results) || []).map(k => k.name);
    s._tg = null; all = null; return true;
  }
  async function forShow(s){ try{ if (await fetchOne(s)){ await IDB.set('kw', KW); if (S.current === s.id) { const el = $('#tags'); if (el) el.outerHTML = chipsHTML(s); } } }catch(e){} }
  async function fetchAll(onProgress){
    const todo = S.shows.filter(s => !KW[s.id]); let done = 0, i = 0;
    async function worker(){ while (i < todo.length){ const s = todo[i++]; try{ await fetchOne(s); }catch(e){} done++; if (done % 25 === 0){ onProgress(done, todo.length); await IDB.set('kw', KW); } } }
    await Promise.all([worker(), worker(), worker(), worker(), worker()]);
    await IDB.set('kw', KW); reset(); return todo.length;
  }
  function count(){ return Object.keys(KW).length; }
  function chipsHTML(s){
    const t = Array.from(of(s)).sort((a, b) => a.localeCompare(b));
    return '<div id="tags" class="tagchips">' + (t.length ? t.map(x => '<button class="tagchip" data-tag="' + esc(x) + '">' + esc(x) + '</button>').join('') : '') + '</div>';
  }
  return {of, list, suggest, load, forShow, fetchAll, count, chipsHTML, reset};
})();
function renderTagFilter(){
  const sel = S.f.tags || [];
  $('#f-tags-sel').innerHTML = sel.map(t => '<button class="tagchip on" data-untag="' + esc(t) + '" aria-label="Remove tag ' + esc(t) + '">' + esc(t) + ' ✕</button>').join('');
  const q = $('#f-tag').value, open = document.activeElement === $('#f-tag') || q;
  $('#f-tag-sugg').innerHTML = open ? TAGS.suggest(q, 10).map(([t, n]) => '<button class="tagchip" data-addtag="' + esc(t) + '">' + esc(t) + ' <small>' + n + '</small></button>').join('') : '';
}
function showTag(tag){
  S.f = {q:'',genre:'',sub:'',type:'',status:'',emmy:'',binge:'',hidew:'',min:'0',sort:S.f.sort || 'rating',tags:[tag]}; LS.set('filters', S.f);
  S.current = null; S.limit = 80; buildFilterOptions(); setTab('browse'); renderDetail(); renderList(); window.scrollTo(0, 0);
}

/* ---------- Shows tab: every show by category, or A to Z ---------- */
function sortKey(n){ return n.replace(/^(the|a|an) /i, '').toLowerCase(); }
function idxLink(s){ const c = color(s._score); return '<button class="ix" data-open="'+s.id+'"><i style="background:'+c[0]+'"></i>'+esc(s.n)+'</button>'; }
function renderIndex(){
  const el = $('#index-out'); if (!el) return;
  const mode = S.ixMode || 'cat';
  $$('#ix-mode button').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === mode));
  const byName = (a, b) => sortKey(a.n).localeCompare(sortKey(b.n));
  let groups = [];
  if (mode === 'az'){
    const m = {}; S.shows.forEach(s => { let k = sortKey(s.n)[0] || '#'; k = /[a-z]/.test(k) ? k.toUpperCase() : '#'; (m[k] = m[k] || []).push(s); });
    groups = Object.keys(m).sort((a, b) => a === '#' ? -1 : b === '#' ? 1 : a.localeCompare(b)).map(k => [k, m[k]]);
  } else {
    const m = {}; const add = (k, s) => { if (k) (m[k] = m[k] || []).push(s); };
    S.shows.forEach(s => { (s.g || []).forEach(g => add(g, s)); if (s.t && s.t !== 'Scripted') add(s.t, s); if (s._sub.includes('Dramedy')) add('Dramedy', s); });
    groups = Object.keys(m).sort().map(k => [k, m[k]]);
  }
  groups.forEach(g => g[1].sort(byName));
  const anchor = k => 'ix-' + k.replace(/[^a-z0-9]/gi, '');
  el.innerHTML = '<nav class="ix-jump" aria-label="Jump to">'+groups.map(([k, l]) => '<a href="#'+anchor(k)+'" data-jump="'+anchor(k)+'">'+esc(k)+(mode==='cat'?' <small>'+l.length+'</small>':'')+'</a>').join('')+'</nav>'+
    groups.map(([k, l]) => '<section class="ix-g" id="'+anchor(k)+'"><h3>'+esc(k)+' <small>'+l.length+' show'+(l.length===1?'':'s')+'</small></h3><div class="ix-list">'+l.map(idxLink).join('')+'</div></section>').join('');
}
/* ---------- home screen (no show open) ---------- */
let TRY = null;
function pickTry(){
  const pool = S.shows.filter(s => s._nr >= 8 && (s._score||0) >= 7.8).sort((a,b) => (b.w||0) - (a.w||0)).slice(0, 120);
  const out = []; while (out.length < 4 && pool.length) out.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
  TRY = out.map(s => s.id);
}
function miniGrid(s){
  const maxE = Math.min(26, Math.max.apply(null, s.s.map(se => se.e.length).concat([1])));
  const cols = Math.max(maxE, 14);
  return '<div class="mini" style="grid-template-columns:repeat('+cols+',1fr)" aria-hidden="true">'+
    s.s.slice(0, 12).map(se => Array.from({length: cols}, (_, i) => { const e = se.e[i]; return '<i style="background:'+(e ? color(e[1]/10)[0] : 'transparent')+'"></i>'; }).join('')).join('')+'</div>';
}
// Inside every show tile: a small title card picture, the season grid with the series rating block beside it, then name and run dates.
function tileBody(s){
  const c = color(s._score);
  return '<span class="tpic" data-tpic="'+s.id+'"><span class="tp-name">'+WL.tag(s.id)+esc(s.n)+'</span></span><span class="tile-g">'+miniGrid(s)+
    '<span class="badge tb" style="background:'+(s._score ? c[0] : 'var(--panel)')+';color:'+(s._score ? c[1] : 'var(--muted)')+'" aria-label="Series rating '+fmt(s._score)+'">'+fmt(s._score)+'</span></span>'+
    '<b class="tname">'+WL.tag(s.id)+esc(s.n)+'</b><span>'+esc(years(s))+'</span>';
}
function tileHTML(s){ return '<button class="tile" data-tile="'+s.id+'">'+tileBody(s)+'</button>'; }
function tilesHTML(){
  if (!TRY || TRY.some(id => !S.byId[id])) pickTry();
  return '<div class="tiles">'+TRY.map(id => tileHTML(S.byId[id])).join('')+'</div>';
}
const HOW = [
  ['🟩', 'The color grid', 'Each row is a season and each block is one episode, colored from dark green (great) to red (rough), so you can see where a show peaks or falls off. The number at the end of a row is that season\'s average. A gold <b>BEST</b> tag marks the top episode and a purple <b>LOW</b> tag the lowest. Tap any block for the episode\'s story, picture and cast.'],
  ['❤️', 'Ratings and quick reactions', 'On a show, tap <b>Loved It</b>, <b>Liked It</b> or <b>Didn\'t Like It</b> for a quick reaction, or give it a score from 1 to 10 on <b>My Shows › Ratings</b>. Every rating tunes your recommendations, and a score always replaces a quick reaction.'],
  ['🔖', 'Your Watchlist', 'Tap <b>＋ Add to Watchlist</b> on any show. It goes under <b>Not Yet</b>, and you move it to <b>Watched</b> when you finish. Your top Not Yet show appears on the intro as Next to Watch, with where it streams. Turn on sync to keep your phone and iPad in step.'],
  ['🎬', 'Critics who agree with you', 'Once you rate a few shows, <b>My Shows › Critics</b> ranks critics by how often they agree with you (\u201cAgrees with you on 7 of 9\u201d) and suggests shows they loved. For now these are simulated example critics, each with a different taste, not real people.'],
  ['🔎', 'Find an Episode', 'Remember a moment but not the episode? Go to <b>Search › Find an Episode</b> and describe it, like \u201cPicard playing a flute\u201d. It searches the episode write-ups on Wikipedia, so it needs a connection and works best for well-known shows. Searches you have done before also work offline.'],
  ['📺', 'TV shows only', 'Season Grid is just for TV: series, miniseries, animation and documentaries. There are no movies. Ratings come from TVmaze, and everything except Find an Episode and streaming info works offline.']
];
const HOW_GO = [['example', 'See an Example Grid ›'], ['mine', 'Open My Ratings ›'], ['wl', 'Go to My Watchlist ›'], ['critics', 'Open Critics ›'], ['find', 'Open Find an Episode ›'], ['search', 'Search TV Shows ›']];
// A real show's grid as a worked example: its title card picture, series rating block, one row per season
// with the BEST and LOW episodes marked, and each season's average at the end.
function exampleGridHTML(){
  const s = S.byId && (S.byId[169] || (TRY && S.byId[TRY[0]])); if (!s) return '';
  const rated = []; s.s.forEach(se => se.e.forEach(e => { if (e[1]) rated.push(e); }));
  const hi = rated.reduce((a, e) => !a || e[1] > a[1] ? e : a, null), lo = rated.reduce((a, e) => !a || e[1] < a[1] ? e : a, null);
  const cols = Math.min(20, Math.max.apply(null, s.s.map(se => se.e.length)));
  const c = color(s._score);
  const rows = s.s.slice(0, 8).map(se => { const r = se.e.filter(e => e[1]), avg = r.length ? r.reduce((a, e) => a + e[1], 0) / r.length / 10 : null, ca = color(avg);
    return '<tr><th>S' + se.n + '</th>' + Array.from({length: cols}, (_, i) => { const e = se.e[i]; if (!e) return '<td></td>';
      const k = e === hi ? ' best' : e === lo ? ' worst' : '';
      return '<td><i class="' + k.trim() + '" style="background:' + color(e[1] ? e[1] / 10 : null)[0] + '"></i></td>'; }).join('') +
      '<td class="exg-avg"><span style="background:' + ca[0] + ';color:' + ca[1] + '">' + (avg ? avg.toFixed(1) : '?') + '</span></td></tr>'; }).join('');
  return '<div class="exg" aria-label="Example grid for ' + esc(s.n) + '"><div class="exg-top"><span class="exg-pic"><span class="tpic" data-tpic="' + s.id + '"></span>' + miniGrid(s) + '</span>' +
    '<span class="exg-h"><b>' + esc(s.n) + '</b><small>' + esc([years(s), s.net].filter(Boolean).join(' · ')) + '</small><small>Series rating</small></span>' +
    '<span class="badge tb" style="background:' + c[0] + ';color:' + c[1] + '">' + fmt(s._score) + '</span></div>' +
    '<table class="exg-t"><tbody>' + rows + '</tbody></table>' +
    '<p class="exg-k">Example: ' + esc(s.n) + '. Each row is a season, each block an episode. <span class="exg-b">BEST</span> and <span class="exg-l">LOW</span> mark the top and bottom episodes, and the last number is the season average.</p></div>';
}
function howHTML(open){
  return '<div class="how" id="how"><h3>Season Grid: How It Works</h3>' + HOW.map(([i, h, p], k) => '<details' + (open === k ? ' open' : '') + '><summary><span aria-hidden="true">' + i + '</span>' + h + '</summary><p>' + p + '</p>' + (k === 0 ? exampleGridHTML() : '') +
    '<p class="how-go"><button type="button" class="btn small primary" data-howgo="' + HOW_GO[k][0] + '">' + HOW_GO[k][1] + '</button></p></details>').join('') + '</div>';
}
// Each How It Works topic links straight to the feature it describes.
function howGo(k){
  const w = $('#how-sheet'); if (w) w.remove();
  if (k === 'example'){ const id = (S.byId[169] && 169) || (TRY && TRY[0]); setTab('browse'); if (id) openShow(id); return; }
  if (k === 'search'){ goHome(); setTimeout(() => { const q = $('#f-q'); if (q){ q.scrollIntoView({block: 'center'}); q.focus(); } }, 60); return; }
  if (k === 'find'){ FIND.open(); return; }
  setTab(k); window.scrollTo(0, 0);
}
function openHow(){
  let w = $('#how-sheet'); if (w) w.remove();
  w = document.createElement('div'); w.id = 'how-sheet'; w.setAttribute('role', 'dialog'); w.setAttribute('aria-label', 'How Season Grid works');
  w.innerHTML = '<div class="how-box"><button class="btn small how-x" type="button" aria-label="Close">✕ Close</button>' + howHTML(0) + '</div>';
  document.body.appendChild(w); LIKE.pics();
  const close = () => { w.remove(); document.removeEventListener('keydown', esc1); }; const esc1 = e => { if (e.key === 'Escape') close(); };
  w.addEventListener('click', e => { if (e.target === w || e.target.closest('.how-x')) close(); }); document.addEventListener('keydown', esc1);
  w.querySelector('.how-x').focus();
}
// When a newer version is waiting, Home and the intro show a big "Tap to Update" button.
let UPD = null;
function updHTML(){ return UPD ? '<button type="button" class="upd-cta" data-update="1"><b>Update available</b><small>Tap to update to '+esc(UPD.label || UPD.version)+'</small></button>' : ''; }
function homeHTML(){
  return '<div class="detail home">' + updHTML() + '<h2>Search</h2>' +
    '<p class="summary">Type a show\'s name, or narrow the list by genre, tags and more. Tap any show to see every episode\'s rating, season by season.</p>' +
    '<p class="home-tip">Looking for what to watch next? <button type="button" class="linkish" data-tab-go="disc">Go to Home ›</button></p>' + legend() + '</div>';
}
// Back to the start: all shows, no search or filters, no show open, Browse tab.
// Home from anywhere: close every pop-out, sheet, menu and open show, reset the list, and show the Home panel.
function goHome(){
  if (typeof OVERVIEW !== 'undefined') OVERVIEW.close(true);
  ['#how-sheet', '#pop', '#welcome'].forEach(k => { const el = $(k); if (el) el.remove(); });
  const ws = $('#wl-sheet'); if (ws && !ws.hidden){ ws.hidden = true; ws.innerHTML = ''; }
  document.body.classList.remove('noscroll'); MENU.close(); QUICK.reset();
  if ($('#f-q')) $('#f-q').value = '';
  S.f = {q:'',genre:'',sub:'',type:'',status:'',emmy:'',binge:'',hidew:'',min:'0',sort:S.f.sort || 'rating',tags:[]}; LS.set('filters', S.f); if ($('#f-tag')) $('#f-tag').value = '';
  S.current = null; S.limit = 80; if (typeof closeSheet === 'function' && SHEET) closeSheet();
  buildFilterOptions(); setTab('disc'); renderDetail(); renderList(); window.scrollTo(0, 0);
  const dc = $('#detailcol'); if (dc) dc.scrollTop = 0;
}
/* Home buttons light up only when pressing them would change something:
   another page, an open show, a search, filter or quick pick, or scrolled down. On the clean Home view they stay plain. */
const ATHOME = (function(){
  let t = 0;
  function check(){
    t = 0; const f = S.f || {};
    const away = S.tab !== 'disc' || !!S.current || !!(f.q || f.genre || f.sub || f.type || f.status || f.emmy || f.binge || f.hidew || (f.min && f.min !== '0') || (f.tags && f.tags.length)) ||
      !!document.querySelector('[data-quick][aria-pressed="true"]') || window.scrollY > 240;
    document.body.classList.toggle('at-home', !away);
  }
  const soon = () => { if (!t) t = setTimeout(check, 80); };
  ['click', 'input', 'change', 'keyup'].forEach(ev => document.addEventListener(ev, soon, true));
  window.addEventListener('scroll', soon, {passive: true}); window.addEventListener('popstate', soon);
  return {check, soon};
})();
function closeShow(){ OVERVIEW.close(true); S.current = null; renderDetail(); renderList();
  const back = S.backTab; if (back && back !== 'browse' && S.tab === 'browse'){ const y = S.tabY[back] || 0; setTab(back); window.scrollTo(0, y); return; }
  if (window.innerWidth < 740) window.scrollTo(0, S.scrollY||0); }
// Show card sections: closed by default, and kept open across redraws once you open one (until you leave the show).
const ACC = {sid: null, open: new Set(), spoilOk: new Set()};
function acc(k, icon, title, sub, inner, spoil){
  const on = ACC.open.has(k) && (!spoil || ACC.spoilOk.has(S.current));
  return '<details class="acc'+(spoil?' acc-spoil':'')+'" data-acc="'+k+'"'+(on?' open':'')+'><summary><span class="acc-i" aria-hidden="true">'+icon+'</span><span class="acc-t"><b>'+title+'</b><small>'+esc(sub)+'</small></span></summary><div class="acc-in">'+inner+'</div></details>';
}
function wireAcc(s){
  $$('#detailcol details.acc').forEach(d => {
    const k = d.dataset.acc, sum = d.querySelector('summary');
    d.addEventListener('toggle', () => { if (d.open) ACC.open.add(k); else ACC.open.delete(k); if (d.open && k === 'like') LIKE.pics(); if (d.open && k === 'critics') REVIEWS.fill(s); });
    if (k === 'critics' && d.open) REVIEWS.fill(s);
    if (k === 'spoil'){
      sum.addEventListener('click', e => { if (d.open || ACC.spoilOk.has(s.id)) return; e.preventDefault(); const c = $('#sp-confirm'); c.hidden = false; c.scrollIntoView({block: 'nearest'}); });
      if (d.open) loadSpoil(s);
    }
  });
  const yes = $('#sp-yes'), no = $('#sp-no');
  if (yes) yes.addEventListener('click', () => { ACC.spoilOk.add(s.id); $('#sp-confirm').hidden = true; const d = $('#detailcol details[data-acc="spoil"]'); d.open = true; loadSpoil(s); });
  if (no) no.addEventListener('click', () => { $('#sp-confirm').hidden = true; });
}
async function loadSpoil(s){ const d = await DEEP.get(s).catch(() => null); const el = $('#sp-in'); if (el && S.current === s.id) el.innerHTML = d ? DEEP.html(s, d) : '<p class="muted">The full story needs an internet connection the first time.</p>'; }
// Critics on the show card: your matched Trakt members who rated this show, then written reviews from TMDB.
function criticsLovedHTML(s){
  let m = []; try{ m = matchCritics().filter(c => c.trakt && c.overlap >= 5 && c.yes.length / c.overlap >= 0.6 && c.scores[s.id] != null).sort((a, b) => b.ag - a.ag).slice(0, 5); }catch(e){}
  let sims = []; if (!m.length && S.useSim && TRAKT.list().length < 3){ try{ sims = critics().filter(c => c.sim && c.scores[s.id] != null).sort((a, b) => b.scores[s.id] - a.scores[s.id]).slice(0, 3); }catch(e){} }
  const both = c => c.yes.filter(x => x.u && x.id !== s.id).slice(0, 2).map(x => esc(S.byId[x.id].n));
  return (m.length ? '<h4 class="rv-h">Your Trakt matches</h4><ul class="cl-list">' + m.map(c => { const b = both(c), rv = c.review && c.review[s.id];
      return '<li class="cl-real"><div class="cl-top"><a href="' + esc(c.url) + '" target="_blank" rel="noopener"><b>' + esc(c.name) + '</b></a><span class="cl-sc">' + fmt(c.scores[s.id] / 10) + '</span></div>' +
        '<small>' + Math.round(c.yes.length / c.overlap * 100) + '% agreement with you on ' + c.overlap + ' shows' + (b.length ? '. You both loved ' + b.join(' and ') : '') + '.</small>' +
        (rv ? '<p class="cl-rv">“' + esc(rv) + (rv.length >= 320 ? '…' : '') + '”</p>' : '') + '</li>'; }).join('') + '</ul>' : '') +
    (sims.length ? '<ul class="cl-list">' + sims.map(c => '<li><b>' + esc(c.name) + '</b> <span class="tag">simulated</span><span class="cl-sc">' + fmt(c.scores[s.id] / 10) + '</span></li>').join('') + '</ul><p class="muted cl-note">These are simulated example critics until real ones are found on My Shows › Critics.</p>' : '') +
    '<div id="tmdb-rev"><p class="muted">Loading reviews…</p></div>' +
    '<button class="btn small" data-howgo="critics">Open Critics ›</button>';
}
function renderDetail(){
  const col = $('#detailcol'), s = S.byId[S.current];
  $('#split').classList.toggle('detail-open', !!s);
  if (!s){ col.innerHTML = homeHTML(); LIKE.pics(); return; }
  if (ACC.sid !== s.id){ ACC.sid = s.id; ACC.open = new Set(); }
  const ex = S.extra[s.id] || {};
  const p = (S.f.sort==='critics' && PRED) ? PRED[s.id] : predictions().pred[s.id];
  const mine = S.myQ[s.id] ? 0 : (S.my[s.id] || 0);
  col.innerHTML = '<div class="detail">'+
    '<button class="btn small back" id="back">‹ Back to shows</button>'+
    '<button class="close-x" id="close-show" aria-label="Done with this show">✕ Done</button>'+
    TITLE.html(s)+
    '<div id="wl-ctl">'+WL.control(s.id)+'</div>'+
    '<button class="ov-btn" id="ov-open" aria-label="Open the series overview"><span class="ov-ic" aria-hidden="true">📖</span><span class="ov-tx"><b>Series Overview</b><small>Story, ending and everything about the show</small></span><span class="ov-go" aria-hidden="true">Open ›</span></button>'+TIPS.html('ov')+
    // The episode grid comes straight after the title card and the Series Overview button.
    '<div class="sectionh grid-h"><h3>Episode ratings by season</h3><button class="btn small" id="flip">'+(S.gridMode==='cols'?'Seasons as rows':'Seasons as columns')+'</button></div>'+
    extremesBox(s)+
    '<div class="gridwrap">'+heatGrid(s)+'</div>'+legend()+gridKeyHTML()+
    '<div class="epinfo" id="epinfo">Tap any block for the episode\'s details.</div>'+
    '<div class="progress" id="fill-prog">'+FILL.note(s)+'</div>'+
    // Your verdict stays in view; everything else folds into sections below the grid, closed until tapped.
    '<h3 class="react-h">Did you like it?</h3>'+reactHTML(s.id, true)+
    '<div class="myrate" role="group" aria-label="Your rating"><span style="font-weight:650;margin-right:6px">'+(S.myQ[s.id] ? 'Or rate it' : 'Your rating')+'</span>'+
      Array.from({length:10},(_,i)=>'<button data-rate="'+(i+1)+'" aria-pressed="'+(mine===i+1)+'">'+(i+1)+'</button>').join('')+
      (mine?'<button data-rate="0" style="width:auto;padding:0 10px">Clear</button>':'')+'</div>'+
    '<div class="accs">'+
    acc('details', '📋', 'More Details', 'Scores, seasons, genres, tags',
      '<div class="meta"><span>'+s.s.length+' season'+(s.s.length===1?'':'s')+' · '+s._neps+' episodes</span>'+(s.rt?'<span>'+s.rt+' min</span>':'')+'<span>'+esc(s.st||'')+'</span>'+(s.net?'<span>'+esc(s.net)+'</span>':'')+'<span>'+esc(years(s))+'</span></div>'+
      '<div class="chips">'+(s.t?'<span class="chip">'+esc(s.t)+'</span>':'')+s._broad.filter(x=>x!==s.t).map(g=>'<span class="chip">'+esc(g)+'</span>').join('')+s._sub.map(g=>'<span class="chip sub">'+esc(g)+'</span>').join('')+'</div>'+
      '<div class="scores">'+
        '<div class="score"><small>TVmaze</small><b>'+fmt(s.r)+'</b></div>'+
        '<div class="score"><small>Episode avg</small><b>'+fmt(s._epavg)+'</b></div>'+
        (ex.imdb!=null?'<div class="score sc-imdb"><small>IMDb</small><b>'+fmt(ex.imdb)+'</b></div>':'')+
        (ex.rt!=null?'<div class="score sc-rt"><small>Rotten Tomatoes</small><b>'+ex.rt+'%</b></div>':'')+
        (ex.mc!=null?'<div class="score sc-mc"><small>Metacritic</small><b>'+ex.mc+'</b></div>':'')+
        (BINGE.score(s) >= 70 ? '<div class="score"><small>Binge score</small><b>🍿 '+BINGE.score(s)+'</b></div>' : '')+
        (EMMY.sum(s.id).n?'<button class="score emscore" id="go-emmys"><small>Emmys</small><b>'+EMMY.sum(s.id).w+' won</b><small>'+EMMY.sum(s.id).n+' nominations</small></button>':'')+
        (p && !mine?'<div class="score"><small>Critics predict</small><b>'+fmt(p.v)+'</b></div>':'')+
      '</div>'+
      (s.sum?'<p class="summary">'+esc(s.sum)+(s.sum.length>=258?'…':'')+'</p>':'')+
      TAGS.chipsHTML(s))+
    acc('cast', '🎭', 'Cast', CAST.show(s.id).length ? CAST.show(s.id).slice(0, 3).map(c => c[1]).join(', ') + (CAST.show(s.id).length > 3 ? ' and more' : '') : 'Who is in it',
      CAST.show(s.id).length ? '<div class="people">'+CAST.show(s.id).map(c => personBtn(c[0], c[1], c[2])).join('')+'</div><p class="muted cl-note">Tap anyone to see their other shows. Guest stars are on each episode.</p>' : '<p class="muted">No cast list for this show yet.</p>')+
    acc('like', '💡', 'Shows Like This', 'Similar vibe, with the reasons', '<div id="more-like">'+LIKE.moreHTML(s)+'</div>')+
    acc('watch', '📺', 'Where to Watch', 'Streaming, rent or buy', '<div id="watch" class="watch"></div>')+
    acc('critics', '🎬', 'Critics & Reviews', 'Trakt members who share your taste, and TMDB reviews', criticsLovedHTML(s))+
    (EMMY.sum(s.id).n ? acc('emmys', '🏅', 'Emmys', EMMY.sum(s.id).w+' won of '+EMMY.sum(s.id).n+' nominations', EMMY.showHTML(s)) : '')+
    acc('spoil', '⚠️', 'Spoilers', 'The whole story and how it ends', '<div id="sp-in"><p class="muted">Loading…</p></div>', true)+
    '<div class="sp-confirm" id="sp-confirm" hidden><p><b>Are you sure?</b> This reveals major plot points, including how the show ends.</p><div class="row"><button class="btn" id="sp-no">Not now</button><button class="btn primary" id="sp-yes">Show spoilers</button></div></div>'+
    acc('offline', '💾', 'Save for Offline', 'Keep this show\'s pictures and synopses on your device', '<div class="row"><button class="btn small" id="save-show">Save pictures for offline</button><span class="progress" id="save-prog" style="margin:0"></span></div>')+
    '</div>'+
    '<button class="btn done-show" id="done-show">✓ Done With This Show</button>'+
  '</div>';
  wireAcc(s);
  EP.prefetchText(s.id);
  if (!SYNO.started[s.id]){ SYNO.started[s.id] = 1; setTimeout(() => SYNO.prefetch(s).catch(() => {}), 2500); }
  FILL.auto(s);
  SCORES.auto(s);
  TITLE.fill(s); LIKE.pics();
  WATCH.fill(s);
  TAGS.forShow(s);
}
/* Primetime Emmy nominations and wins, bundled in emmy.json (from Wikipedia's ceremony pages, CC BY-SA). */
const EMMY = (function(){
  let D = {cats: [], s: {}}, SUM = {}, ready = false;
  const MAJOR = /^(Drama Series|Comedy Series|Limited( or Anthology)? Series|Miniseries|Animated Program|Lead |Supporting |Writing|Directing|Variety)/;
  function group(cat){ return /Actor|Actress|Performer|Performance/.test(cat) ? 'Acting' : /^Writing/.test(cat) ? 'Writing' : /^Directing/.test(cat) ? 'Directing' :
    /Series|Program|Special|Movie/.test(cat) && !/for a|for |Editing|Sound|Music|Cinematography|Casting|Costume|Hair|Make|Visual|Main Title|Production Design|Art Direction|Stunt|Lighting|Technical|Choreography/.test(cat) ? 'Series' : 'Craft'; }
  async function load(){
    try{ const r = await fetch('emmy.json'); if (r.ok) D = await r.json(); }catch(e){}
    SUM = {}; Object.entries(D.s).forEach(([id, rows]) => { SUM[id] = {w: rows.filter(r => r[2]).length, n: rows.length, first: Math.min.apply(null, rows.map(r => r[0]))}; });
    ready = true;
  }
  const none = {w: 0, n: 0};
  function sum(id){ return SUM[id] || none; }
  function cat(i){ return D.cats[i] || ''; }
  function rowHTML(r, showName){
    return '<li class="em-row'+(r[2]?' won':'')+'"><span class="em-y">'+r[0]+'</span><span class="em-k">'+(r[2]?'Won':'Nominated')+'</span>'+
      '<span class="em-c">'+(showName ? '<b>'+esc(showName)+'</b> · ' : '')+esc(cat(r[1]))+(r[3] ? '<small>'+esc(r[3])+'</small>' : '')+'</span></li>';
  }
  function showHTML(s){
    const rows = D.s[s.id]; if (!rows || !rows.length) return '';
    const e = sum(s.id), open = S.emOpen === s.id, list = open ? rows : rows.filter(r => r[2] || MAJOR.test(cat(r[1]))).slice(0, 8);
    return '<div class="sectionh" id="emmys-sec"><h3>Emmy awards</h3><span class="muted">'+e.w+' won · '+e.n+' nominations</span></div>'+
      '<ul class="em-list">'+list.map(r => rowHTML(r)).join('')+'</ul>'+
      (rows.length > list.length || open ? '<button class="btn small" id="em-more">'+(open ? 'Show fewer' : 'Show all '+rows.length)+'</button>' : '');
  }
  // Emmys tab: every nomination and win for shows in the app, by ceremony year.
  function renderTab(){
    const el = $('#emmy-out'); if (!el) return;
    if (!ready){ el.innerHTML = '<div class="empty">Loading…</div>'; load().then(renderTab); return; }
    const yr = $('#em-year'), gp = $('#em-group');
    if (!yr.options.length){
      const years = Array.from(new Set(Object.values(D.s).flatMap(rows => rows.map(r => r[0])))).sort((a, b) => b - a);
      yr.innerHTML = '<option value="">All years</option>' + years.map(y => '<option>'+y+'</option>').join('');
      yr.value = String(years[0] || '');
    }
    const y = +yr.value || 0, g = gp.value, wonOnly = $('#em-won').checked, q = norm($('#em-q').value);
    let rows = [];
    Object.entries(D.s).forEach(([id, list]) => { const s = S.byId[id]; if (!s || (q && !s._key.includes(q))) return;
      list.forEach(r => { if ((!y || r[0] === y) && (!wonOnly || r[2]) && (!g || group(cat(r[1])) === g)) rows.push([s, r]); }); });
    // most awarded shows for this selection
    const tally = {}; rows.forEach(([s, r]) => { const t = tally[s.id] = tally[s.id] || {s, w: 0, n: 0}; t.n++; if (r[2]) t.w++; });
    const top = Object.values(tally).sort((a, b) => b.w - a.w || b.n - a.n).slice(0, 10);
    rows.sort((a, b) => b[1][0] - a[1][0] || b[1][2] - a[1][2] || cat(a[1][1]).localeCompare(cat(b[1][1])) || a[0].n.localeCompare(b[0].n));
    const lim = S.emLimit || 200, shown = rows.slice(0, lim);
    let h = '<p class="note">'+rows.length.toLocaleString()+' '+(wonOnly ? 'wins' : 'nominations')+(y ? ' at the '+y+' Emmys' : '')+' for shows in this app.</p>';
    if (top.length) h += '<h4 class="sheet-h">Most '+(wonOnly ? 'wins' : 'awarded')+'</h4><div class="em-top">'+top.map(t => '<button class="em-show" data-open="'+t.s.id+'"><b>'+esc(t.s.n)+'</b><span>'+t.w+' won · '+t.n+' nom'+(t.n>1?'s':'')+'</span></button>').join('')+'</div>';
    let lastY = 0; h += '<ul class="em-list">';
    shown.forEach(([s, r]) => { if (r[0] !== lastY){ lastY = r[0]; if (!y) h += '<li class="em-yh">'+r[0]+'</li>'; }
      h += rowHTML(r, s.n).replace('<li class="em-row', '<li data-open="'+s.id+'" class="em-row tap'); });
    h += '</ul>' + (rows.length > lim ? '<button class="btn more" id="em-lim">Show more ('+(rows.length - lim)+' left)</button>' : '');
    if (!rows.length) h = '<div class="empty">No Emmys match. Try another year or category.</div>';
    el.innerHTML = h;
  }
  return {load, sum, showHTML, renderTab, isReady: () => ready};
})();
/* Missing episode ratings: TVmaze has no rating for some episodes (usually too few votes).
   With an OMDb key, the app fills them from IMDb's per-season ratings and keeps them in IndexedDB ('epx'). */
const FILL = (function(){
  let X = {r: {}, t: {}}; // r: showId -> {"s-e": rating*10}; t: showId -> last tried (ms)
  const WEEK = 7 * 864e5, today = () => new Date().toISOString().slice(0, 10);
  let busy = false, stopped = '';
  async function load(){ const v = await IDB.get('epx'); if (v && v.r) X = v; }
  function apply(s){
    const m = X.r[s.id]; if (!m) return;
    s.s.forEach(se => se.e.forEach(e => { if (!(e[1] > 0) || e[4]){ const v = m[se.n + '-' + e[0]]; if (v){ e[1] = v; e[4] = 1; } } }));
  }
  function gaps(s){ const t = today(); return s.s.filter(se => se.e.some(e => !(e[1] > 0) && e[3] && e[3] <= t)); }
  function missing(s){ const t = today(); let n = 0; s.s.forEach(se => se.e.forEach(e => { if (!(e[1] > 0) && e[3] && e[3] <= t) n++; })); return n; }
  function key(){ return LS.get('omdbKey', '') || SHARED_KEYS.omdb; }
  function note(s){
    const n = missing(s); if (!n) return '';
    const a = n + ' aired episode' + (n === 1 ? ' has' : 's have') + ' no rating yet.';
    if (!s.imdb) return a + ' IMDb doesn\'t list this show, so they can\'t be filled.';
    if (!key()) return a + ' Add your OMDb key in Data & Keys (⚙ menu) to fill them from IMDb.';
    return a + (X.t[s.id] ? ' IMDb has no rating for them either.' : '');
  }
  // Fills one show. Returns the number of episodes filled, or throws Error('limit') when OMDb refuses.
  async function fillShow(s, k, acc){
    const seasons = gaps(s); let got = 0; acc = acc || {n: 0}; X.r[s.id] = X.r[s.id] || {};
    for (const se of seasons){
      const d = await getJSON('https://www.omdbapi.com/?i=' + s.imdb + '&Season=' + se.n + '&apikey=' + encodeURIComponent(k));
      if (d.Response === 'False'){ if (/key|limit/i.test(d.Error || '')) throw new Error(d.Error || 'limit'); continue; }
      (d.Episodes || []).forEach(ep => { const r = parseFloat(ep.imdbRating), n = parseInt(ep.Episode, 10);
        if (r > 0 && n) { const e = se.e.find(x => x[0] === n); if (e && (!(e[1] > 0) || e[4])){ X.r[s.id][se.n + '-' + n] = Math.round(r * 10); got++; acc.n++; } } });
      await sleep(120);
    }
    X.t[s.id] = Date.now(); return got;
  }
  function refresh(s){ const i = S.shows.indexOf(s); if (i >= 0){ S.shows[i] = enrich(s); index(); } }
  async function auto(s){
    const k = key(); if (busy || stopped || !k || !s.imdb || !navigator.onLine || !gaps(s).length) return;
    if (X.t[s.id] && Date.now() - X.t[s.id] < WEEK) return;
    busy = true; const el = $('#fill-prog'); if (el) el.textContent = 'Filling missing ratings from IMDb…';
    try{ const n = await fillShow(s, k); await IDB.set('epx', X); refresh(s);
      if (S.current === s.id){ renderDetail(); renderList(); const e2 = $('#fill-prog'); if (e2 && n) e2.textContent = 'Filled ' + n + ' missing rating' + (n === 1 ? '' : 's') + ' from IMDb.'; } }
    catch(err){ if (/limit|key/i.test(err.message)){ stopped = err.message; } if (el) el.textContent = 'Couldn\'t fill ratings: ' + err.message; }
    busy = false;
  }
  async function all(el, btn){
    const k = key(); if (!k){ el.textContent = 'Paste your OMDb key above and tap Fetch scores first (that saves the key).'; return; }
    if (!navigator.onLine) return offlineMsg(el);
    const todo = S.shows.filter(s => s.imdb && gaps(s).length && !(X.t[s.id] && Date.now() - X.t[s.id] < WEEK));
    if (!todo.length){ el.textContent = 'Nothing left to fill. Shows still showing "?" have no IMDb rating either.'; return; }
    busy = true; btn.disabled = true; const acc = {n: 0}; let done = 0;
    try{
      for (const s of todo){
        el.textContent = 'Filling ' + (done + 1) + ' of ' + todo.length + ': ' + s.n + ' (' + acc.n + ' ratings so far)';
        await fillShow(s, k, acc); done++; refresh(s);
        if (done % 10 === 0) await IDB.set('epx', X);
      }
      el.textContent = 'Done. Filled ' + acc.n + ' episode ratings across ' + done + ' shows.';
    }catch(err){
      todo.forEach(s => { s = enrich(s); }); index();
      el.textContent = /limit/i.test(err.message) ? 'OMDb\'s daily limit was reached after ' + done + ' of ' + todo.length + ' shows (' + acc.n + ' ratings filled). Tap again tomorrow to finish the rest.' : 'Stopped: ' + err.message;
    }
    await IDB.set('epx', X); busy = false; btn.disabled = false; SIM = null; renderList(); renderDetail(); renderData();
  }
  function count(){ return Object.values(X.r).reduce((a, m) => a + Object.keys(m).length, 0); }
  function clear(){ X = {r: {}, t: {}}; stopped = ''; return IDB.set('epx', X); }
  return {load, apply, note, auto, all, count, clear, reset(){ stopped = ''; }};
})();
/* Episode details (summary, picture, runtime) come from TVmaze on demand and are kept in IndexedDB.
   Pictures are cached by the service worker, so anything viewed or saved works offline. */
const EP = (function(){
  const mem = {}, pending = {};
  async function load(id){
    if (EGG.is(id)) return EGG.eps;
    if (mem[id]) return mem[id];
    const v = await IDB.get('eps:' + id); if (v) mem[id] = v; return v;
  }
  async function fetchText(id){
    if (pending[id]) return pending[id];
    pending[id] = (async () => {
      const eps = await getJSON(TVMAZE + '/shows/' + id + '/episodes');
      const map = {};
      eps.forEach(e => { if (e.number == null) return; map[e.season + '-' + e.number] = { id: e.id,
        img: e.image && (e.image.original || e.image.medium) || '', thumb: e.image && e.image.medium || '',
        sum: stripHTML(e.summary).slice(0, 1500), rt: e.runtime || null, at: e.airtime || '', d: e.airdate || '', n: e.name || '' }; });
      mem[id] = map; await IDB.set('eps:' + id, map); return map;
    })();
    try{ return await pending[id]; } finally { delete pending[id]; }
  }
  async function get(id){ const v = await load(id); if (v) return v; if (!navigator.onLine) return null; try{ return await fetchText(id); }catch(e){ return null; } }
  function prefetchText(id){ load(id).then(v => { if (!v && navigator.onLine) fetchText(id).catch(() => {}); }); }
  async function savePictures(id, onProgress){
    const map = await get(id); if (!map) throw new Error(navigator.onLine ? 'Could not load the episode list.' : 'offline');
    const urls = Object.values(map).map(x => x.img).filter(Boolean);
    let done = 0, fail = 0;
    for (const u of urls){
      try{ await fetch(u, {mode: 'no-cors'}); }catch(e){ fail++; }
      done++; if (done % 3 === 0 || done === urls.length) onProgress(done, urls.length);
    }
    return {n: urls.length, fail};
  }
  async function guests(epId, allowFetch){
    const k = 'gc:' + epId; if (mem[k]) return mem[k];
    let v = await IDB.get(k); if (v){ mem[k] = v; return v; }
    if (!allowFetch || !navigator.onLine) return null;
    const gc = await getJSON(TVMAZE + '/episodes/' + epId + '/guestcast');
    const seen = new Set();
    v = gc.filter(x => x.person && !seen.has(x.person.id) && seen.add(x.person.id)).map(x => [x.person.id, x.person.name, (x.character && x.character.name) || '']);
    for (const x of gc){ if (x.person) await PHOTO.remember(x.person.id, PHOTO.pick(x.person.image)); }
    mem[k] = v; await IDB.set(k, v); return v;
  }
  async function saveGuests(id, onProgress){
    const map = await get(id); if (!map) return;
    const ids = Object.values(map).map(x => x.id).filter(Boolean); let d = 0;
    for (const epId of ids){ try{ if (!(await IDB.get('gc:' + epId))){ await guests(epId, true); await sleep(300); }
      const g = mem['gc:' + epId] || []; for (const c of g){ const u = await IDB.get('pimg:' + c[0]); if (u) try{ await fetch(u, {mode: 'no-cors'}); }catch(e){} } }catch(e){}
      d++; if (onProgress) onProgress(d, ids.length); }
  }
  return {get, load, prefetchText, savePictures, guests, saveGuests};
})();
/* ---------- Full episode synopses ----------
   The episode card shows the most detailed write-up it can find: the plot section of the episode's Wikipedia article
   (kept when Find an Episode turns it up), TMDB's episode overview (one call per season, needs the TMDB key),
   or IMDb's full plot via OMDb when the others are short. TVmaze's own summary is the last resort.
   Everything is kept in IndexedDB, so a synopsis seen once (or saved with the show) shows in airplane mode. */
const SYNO = (function(){
  const pending = {}, nm = t => (t || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const ok = t => t && t.replace(/\s+/g, ' ').trim().length > 20;
  // One TMDB call gets every episode overview in a season. Matched by title first, then by number.
  async function season(s, sn, allowFetch){
    const k = 'syt:' + s.id + ':' + sn; let v = await IDB.get(k);
    if (v || !allowFetch || !navigator.onLine || !WATCH.key() || EGG.is(s.id)) return v;
    if (pending[k]) return pending[k];
    pending[k] = (async () => {
      try{
        const id = await WATCH.tmdbId(s); if (!id){ v = {t: Date.now(), e: {}}; await IDB.set(k, v); return v; }
        let d; try{ d = await WATCH.tmdb('/tv/' + id + '/season/' + sn); }catch(e){ d = {episodes: []}; }
        const byName = {}, byNum = {}; (d.episodes || []).forEach(x => { if (!x.overview) return; byNum[x.episode_number] = x.overview; byName[nm(x.name)] = x.overview; });
        const se = s.s.find(x => x.n == sn), e = {};
        (se ? se.e : []).forEach(ep => { const t = byName[nm(ep[2])] || byNum[ep[0]]; if (t) e[ep[0]] = t; });
        v = {t: Date.now(), e}; await IDB.set(k, v); return v;
      }catch(err){ return null; }
    })();
    try{ return await pending[k]; } finally { delete pending[k]; }
  }
  // IMDb's full plot for one episode, by way of OMDb's season list (only asked for when the others are thin).
  const okey = () => LS.get('omdbKey', '') || SHARED_KEYS.omdb;
  async function omdb(s, sn, en, allowFetch){
    const k = 'syo:' + s.id + '-' + sn + '-' + en; let v = await IDB.get(k);
    if (v != null || !allowFetch || !navigator.onLine || !s.imdb || !okey()) return v;
    try{
      const base = 'https://www.omdbapi.com/?apikey=' + encodeURIComponent(okey());
      const lk = 'syol:' + s.id + ':' + sn; let list = await IDB.get(lk);
      if (!list){ const j = await getJSON(base + '&i=' + s.imdb + '&Season=' + sn); list = (j.Episodes || []).map(x => [+x.Episode, x.imdbID, x.Title]); await IDB.set(lk, list); }
      const se = s.s.find(x => x.n == sn), ep = se && se.e.find(x => x[0] == en);
      const hit = list.find(x => ep && nm(x[2]) === nm(ep[2])) || list.find(x => x[0] == en);
      v = '';
      if (hit && hit[1]){ const j = await getJSON(base + '&i=' + hit[1] + '&plot=full'); if (j.Plot && j.Plot !== 'N/A') v = j.Plot; }
      await IDB.set(k, v); return v;
    }catch(e){ return null; }
  }
  // Wikipedia plot sections come from Find an Episode, which already reads the whole article.
  function keepWiki(sid, sn, en, text, title){ if (ok(text)) IDB.set('syw:' + sid + '-' + sn + '-' + en, {x: text, a: title || ''}); }
  // The best write-up: the longest of the ones found (they are all about the same episode; longer means more detail).
  async function best(s, sn, en, tvmaze, allowFetch){
    const wk = 'syw:' + s.id + '-' + sn + '-' + en;
    const wiki = (async () => {
      let w = await IDB.get(wk), list = await IDB.get('sywl:' + s.id + ':' + sn);
      if (allowFetch && navigator.onLine && !EGG.is(s.id) && (w == null || list == null)){
        try{ const r = await FIND.plotFor(s, sn, en, w == null); if (r){ if (w == null){ w = r.art || {x: '', a: ''}; await IDB.set(wk, w); } list = r.list; } }catch(e){}
      }
      return [w, list];
    })();
    const [[w, list], t] = await Promise.all([wiki, season(s, sn, allowFetch)]);
    const c = [];
    if (list && ok(list.e[en])) c.push({x: list.e[en], src: 'Wikipedia', link: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(list.a.replace(/ /g, '_'))});
    if (w && ok(w.x)) c.push({x: w.x, src: 'Wikipedia', link: w.a ? 'https://en.wikipedia.org/wiki/' + encodeURIComponent(w.a.replace(/ /g, '_')) : ''});
    if (t && ok(t.e[en])) c.push({x: t.e[en], src: 'TMDB'});
    const top = () => c.reduce((a, b) => !a || b.x.length > a.x.length ? b : a, null);
    if (!top() || top().x.length < 350){ const o = await omdb(s, sn, en, allowFetch); if (ok(o)) c.push({x: o, src: 'IMDb (via OMDb)'}); }
    if (ok(tvmaze)) c.push({x: tvmaze, src: 'TVmaze'});
    return top();
  }
  // Words from a Find an Episode search are marked in the synopsis, so it is easy to see why it matched.
  let HL = null;
  function setHL(q){ const w = (q || '').toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).map(x => x.replace(/'s$/, '').replace(/'/g, '')).filter(x => x.length > 3 && !/^(with|that|this|from|they|them|have|what|when|where|there|then|about|into|episode|season|show|scene|after|before|their)$/.test(x));
    HL = w.length ? new RegExp('\\b(' + w.map(x => x.slice(0, Math.max(4, Math.min(x.length - 1, 6))).replace(/[^a-z0-9]/g, '')).join('|') + ')[a-z]*', 'gi') : null; }
  const mark = t => HL ? t.replace(HL, m => '<mark>' + m + '</mark>') : t;
  function html(b, loading){
    if (!b) return loading ? '<p class="muted">Loading the synopsis…</p>' : '<p class="muted">' + (navigator.onLine ? 'No synopsis has been written for this episode yet.' : 'Connect to the internet once to load this episode\'s synopsis.') + '</p>';
    const paras = b.x.split(/\n{2,}|\n(?=[A-Z])/).map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
    // Long write-ups start short; the caret opens the full synopsis.
    const long = b.x.length > 320;
    return '<h4 class="syn-h">Synopsis</h4><div class="syn-body' + (long ? ' syn-short' : '') + '">' + paras.map(p => '<p>' + mark(esc(p)) + '</p>').join('') + '</div>' +
      (long ? '<button type="button" class="syn-tog" aria-expanded="false">Full synopsis <i aria-hidden="true">▾</i></button>' : '') +
      '<p class="syn-src">From ' + (b.link ? '<a href="' + esc(b.link) + '" target="_blank" rel="noopener">' + b.src + '</a>' : b.src) + (b.src === 'Wikipedia' ? ' (CC BY-SA)' : '') + '</p>';
  }
  // Fill the card's synopsis box once the sources answer (the card may have moved on by then).
  async function fill(el, s, sn, en, tvmaze){
    const want = s.id + '-' + sn + '-' + en; el.dataset.syn = want;
    const b = await best(s, sn, en, tvmaze, true).catch(() => null);
    if (el.isConnected && el.dataset.syn === want) el.innerHTML = html(b || (ok(tvmaze) ? {x: tvmaze, src: 'TVmaze'} : null), false);
  }
  // Fetch every season's overviews for a show (when it opens online, and when saved for offline).
  async function prefetch(s, onProgress){ if (!navigator.onLine || EGG.is(s.id)) return 0; let n = 0, k = 0;
    for (const se of s.s){ const [v, w] = await Promise.all([season(s, se.n, true), FIND.seasonPage(s, se.n).catch(() => null)]);
      n += Math.max(v ? Object.keys(v.e).length : 0, w ? Object.keys(w.e).length : 0); k++; if (onProgress) onProgress(k, s.s.length); await sleep(150); } return n; }
  document.addEventListener('click', e => { const t = e.target.closest('.syn-tog'); if (!t) return; e.stopPropagation();
    const body = t.previousElementSibling, open = body.classList.toggle('syn-short') === false;
    t.setAttribute('aria-expanded', open); t.innerHTML = (open ? 'Show less' : 'Full synopsis') + ' <i aria-hidden="true">' + (open ? '▴' : '▾') + '</i>'; });
  return {fill, html, best, keepWiki, prefetch, setHL, started: {}};
})();
const PHOTO = (function(){
  const mem = {};
  function pick(img){ return img ? (img.medium || img.original || '') : ''; }
  async function remember(pid, url){ mem[pid] = url; await IDB.set('pimg:' + pid, url); }
  async function get(pid){
    if (EGG.photo(pid)) return EGG.photo(pid);
    if (pid in mem) return mem[pid];
    const v = await IDB.get('pimg:' + pid); if (v != null){ mem[pid] = v; return v; }
    if (!navigator.onLine) return null;
    try{ const p = await getJSON(TVMAZE + '/people/' + pid); const u = pick(p.image); await remember(pid, u); return u; }catch(e){ return null; }
  }
  // Save every main-cast photo for a show (one request for the list, then each picture).
  async function saveShow(id, onProgress){
    let cs = []; try{ cs = await getJSON(TVMAZE + '/shows/' + id + '/cast'); }catch(e){ return 0; }
    const urls = [];
    for (const c of cs){ const u = pick(c.person && c.person.image); await remember(c.person.id, u); if (u) urls.push(u); }
    let d = 0; for (const u of urls){ try{ await fetch(u, {mode: 'no-cors'}); }catch(e){} d++; if (onProgress) onProgress(d, urls.length); }
    return urls.length;
  }
  return {get, remember, pick, saveShow};
})();
const CAST = (function(){
  let data = null, byPerson = null, loading = null;
  function load(){
    if (data) return Promise.resolve(data);
    if (!loading) loading = fetch('cast.json').then(r => r.ok ? r.json() : {}).catch(() => ({})).then(d => {
      data = d || {}; data[EGG.ID] = EGG.cast; byPerson = {};
      Object.entries(data).forEach(([sid, list]) => list.forEach(([pid, name, ch]) => { (byPerson[pid] = byPerson[pid] || {name, roles: []}).roles.push([+sid, ch]); }));
      return data;
    });
    return loading;
  }
  async function credits(pid){
    if (EGG.photo(pid)) return [];
    const k = 'pc:' + pid; let v = await IDB.get(k);
    if (v || !navigator.onLine) return v;
    try{
      const cc = await getJSON(TVMAZE + '/people/' + pid + '/castcredits?embed[]=show&embed[]=character');
      const seen = {}; v = [];
      cc.forEach(c => { const sh = c._embedded && c._embedded.show; if (!sh) return; const ch = (c._embedded.character && c._embedded.character.name) || '';
        if (seen[sh.id]){ if (ch && !seen[sh.id][3].includes(ch)) seen[sh.id][3] += ', ' + ch; return; }
        seen[sh.id] = [sh.id, sh.name, (sh.premiered || '').slice(0, 4), ch, sh.rating && sh.rating.average]; v.push(seen[sh.id]); });
      await IDB.set(k, v); return v;
    }catch(e){ return null; }
  }
  return {load, raw: () => data, show: id => (data && data[id]) || [], person: pid => (byPerson && byPerson[pid]) || null, credits};
})();
let SHEET = null;
function allEps(s){ const out = []; s.s.forEach(se => se.e.forEach(e => out.push([se.n, e]))); return out; }
function niceDate(d){ if (!d) return ''; const t = new Date(d + 'T12:00:00'); return isNaN(t) ? d : t.toLocaleDateString([], {year:'numeric', month:'long', day:'numeric'}); }
async function epDetail(sn, en){
  const s = S.byId[S.current]; if (!s) return;
  const list = allEps(s), idx = list.findIndex(([n, e]) => n == sn && e[0] == en); if (idx < 0) return;
  $$('table.heat td button.sel').forEach(b=>b.classList.remove('sel'));
  const b = document.querySelector('table.heat button[data-s="'+sn+'"][data-e="'+en+'"]'); if (b) b.classList.add('sel');
  SHEET = {id: s.id, idx, list};
  renderSheet(null, true);
  const map = await EP.get(s.id);
  if (SHEET && SHEET.id === s.id && SHEET.idx === idx) renderSheet(map, false);
}
// No picture for an episode: use the show's own main picture instead (saved on this device once seen).
async function showPicFallback(cover){
  if (!cover || !SHEET) return; const id = SHEET.id, p = await TITLE.get(id);
  if (!p || !p.u || !SHEET || SHEET.id !== id || !cover.isConnected || !cover.classList.contains('noimg')) return;
  cover.classList.add('fallback'); const img = TITLE.frame(cover, p, 'show-pic'); const done = img.onload;
  img.onload = () => { if (!cover.isConnected || !cover.classList.contains('noimg')) return; cover.classList.remove('noimg'); done(); };
}
function renderSheet(map, loading){
  const el = $('#ep-sheet'), s = S.byId[SHEET.id], [sn, e] = SHEET.list[SHEET.idx];
  const d = map && map[sn + '-' + e[0]] || null, X = extremes(s);
  const r = e[1] ? e[1]/10 : null, c = color(r);
  const flag = e[1] && e[1] === X.hi ? '<span class="flag flag-best">★ Highest rated episode</span>' : e[1] && e[1] === X.lo ? '<span class="flag flag-worst">↓ Lowest rated episode</span>' : '';
  const se = s.s.find(x => x.n == sn), avg = se ? seasonAvg(se) : null;
  const vsAvg = r != null && avg != null ? (r - avg >= 0 ? '+' : '') + (r - avg).toFixed(1) + ' vs season ' + sn + ' average' : '';
  const pic = d && d.img ? '<img src="'+esc(d.img)+'" alt="">' : '';
  const noPicText = loading ? 'Loading…' : !map ? (navigator.onLine ? 'No details available.' : 'Connect to the internet once to load this episode\'s picture and summary.') : 'No picture for this episode.';
  el.innerHTML = '<div class="sheet-back" data-close="1"></div>'+
    '<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="ep-title">'+
      '<div class="cover'+(pic?'':' noimg')+'">'+pic+'<span class="cover-msg">'+esc(noPicText)+'</span>'+
        '<button class="sheet-x" data-close="1" aria-label="Close">✕</button></div>'+
      '<div class="sheet-body">'+
        '<div class="sheet-show">'+esc(s.n)+' · Season '+sn+', Episode '+e[0]+'</div>'+
        '<h3 id="ep-title">'+esc((d && d.n) || e[2] || 'Episode '+e[0])+'</h3>'+
        flag+
        '<div class="sheet-facts">'+
          '<div class="badge" style="background:'+c[0]+';color:'+c[1]+'">'+fmt(r)+'</div>'+
          '<dl><div><dt>Aired</dt><dd>'+esc(niceDate((d && d.d) || e[3]) || 'Unknown')+'</dd></div>'+
          (d && d.rt ? '<div><dt>Runtime</dt><dd>'+d.rt+' min</dd></div>' : s.rt ? '<div><dt>Runtime</dt><dd>about '+s.rt+' min</dd></div>' : '')+
          (vsAvg ? '<div><dt>Compared</dt><dd>'+vsAvg+'</dd></div>' : '')+
          '<div><dt>Rating from</dt><dd>'+(e[1] ? (e[4] ? 'IMDb (via OMDb)' : 'TVmaze') : (!e[3] || e[3] > new Date().toISOString().slice(0,10)) ? 'Not aired yet' : 'Not rated yet')+'</dd></div>'+'</dl>'+
        '</div>'+
        '<div class="ep-syn" id="ep-syn">'+SYNO.html(d && d.sum ? {x: d.sum, src: 'TVmaze'} : null, true)+(d && d.sum ? '<p class="muted syn-more">Looking for a fuller synopsis…</p>' : '')+'</div>'+
        '<div id="sheet-cast">'+castHTML(s, d, null, true)+'</div>'+
        '<div class="sheet-nav"><button class="btn" data-step="-1" '+(SHEET.idx===0?'disabled':'')+'>‹ Previous</button>'+
        '<span class="muted">'+(SHEET.idx+1)+' of '+SHEET.list.length+'</span>'+
        '<button class="btn" data-step="1" '+(SHEET.idx===SHEET.list.length-1?'disabled':'')+'>Next ›</button></div>'+
      '</div>'+
    '</div>';
  if (el.hidden){ el.hidden = false; document.body.classList.add('noscroll'); const x = el.querySelector('.sheet-x'); if (x) x.focus({preventScroll:true}); }
  const shEl = el.querySelector('.sheet'); if (shEl) shEl.scrollTop = 0;
  if (!loading) fillCast(s, d);
  if (!loading){ const sy = el.querySelector('#ep-syn'); if (sy) SYNO.fill(sy, s, sn, e[0], d && d.sum); }
  if (!pic && !loading){ const cv = el.querySelector('.cover'); if (cv && !el.querySelector('.sheet.person-mode')) showPicFallback(cv); }
  const epImg = el.querySelector('.cover > img');
  if (epImg){ const drop = () => { const c = epImg.parentNode; if (!c) return; c.classList.add('noimg'); epImg.remove(); showPicFallback(c); };
    epImg.onerror = drop; const chk = () => { if (epImg.naturalWidth && epImg.naturalWidth < 720) drop(); };
    if (epImg.complete) chk(); else epImg.addEventListener('load', chk); }
}
function personBtn(pid, name, ch){ return '<button class="person" data-person="'+pid+'"><b>'+esc(name)+'</b>'+(ch?'<span>as '+esc(ch)+'</span>':'')+'</button>'; }
function castHTML(s, d, guests, pendingGuests){
  const main = CAST.show(s.id);
  let h = '<h4 class="sheet-h">Cast</h4>' + (main.length ? '<div class="people">'+main.map(c => personBtn(c[0], c[1], c[2])).join('')+'</div>' : '<p class="muted">No cast list for this show.</p>');
  h += '<h4 class="sheet-h">Guest stars in this episode</h4>';
  if (guests && guests.length) h += '<div class="people">'+guests.map(c => personBtn(c[0], c[1], c[2])).join('')+'</div>';
  else if (guests) h += '<p class="muted">No guest stars listed.</p>';
  else h += '<p class="muted">'+(pendingGuests ? 'Loading…' : d && d.id ? 'Connect to the internet once to load the guest stars.' : 'Guest stars load with the episode details.')+'</p>';
  return h;
}
async function fillCast(s, d){
  const me = SHEET; await CAST.load();
  let g = null; try{ g = d && d.id ? await EP.guests(d.id, true) : null; }catch(e){}
  if (SHEET !== me || !SHEET || SHEET.person) return;
  const box = $('#sheet-cast'); if (box) box.innerHTML = castHTML(s, d, g, false);
}
async function openPerson(pid){
  if (!SHEET) return; SHEET.person = pid;
  await CAST.load();
  const local = CAST.person(pid);
  let name = local ? local.name : (document.querySelector('[data-person="'+pid+'"] b') || {}).textContent || 'Actor';
  const body = document.querySelector('.sheet-body'); if (!body) return;
  const sh = document.querySelector('.sheet'); if (sh){ sh.classList.add('person-mode'); sh.scrollTop = 0; }
  const inApp = {}; if (local) local.roles.forEach(([sid, ch]) => { if (S.byId[sid]) inApp[sid] = ch; });
  const draw = (credits, loading) => {
    if (credits) credits.forEach(c => { if (S.byId[c[0]] && !(c[0] in inApp)) inApp[c[0]] = c[3]; });
    const rows = Object.entries(inApp).map(([sid, ch]) => [S.byId[sid], ch]).sort((a,b) => (b[0]._score||0) - (a[0]._score||0));
    const others = (credits || []).filter(c => !S.byId[c[0]]).sort((a,b) => (b[2]||'').localeCompare(a[2]||''));
    body.innerHTML = (SHEET && SHEET.fromShow ? '<button class="btn small" data-close="1">‹ Back to the show</button>' : '<button class="btn small" data-unperson="1">‹ Back to episode</button>')+
      '<div class="actor"><div class="actor-photo" id="actor-photo">'+photoHTML(name, photo)+'</div>'+
      '<div class="actor-name"><div class="sheet-show">Actor</div><h3>'+esc(name)+'</h3>'+
      '<span class="muted">'+rows.length+' show'+(rows.length===1?'':'s')+' in your Season Grid</span></div></div>'+
      '<h4 class="sheet-h">In your Season Grid shows ('+rows.length+')</h4>'+
      (rows.length ? '<div class="credits">'+rows.map(([sh, ch]) => '<button class="credit" data-goshow="'+sh.id+'">'+badge(sh._score)+'<span><b>'+esc(sh.n)+'</b>'+(ch?'<small>as '+esc(ch)+'</small>':'')+'<small>'+esc(years(sh))+'</small></span></button>').join('')+'</div>' : '<p class="muted">Not in any other show in the app.</p>')+
      '<h4 class="sheet-h">Other shows</h4>'+
      (loading ? '<p class="muted">Loading…</p>' : credits ? (others.length ? '<div class="credits">'+others.slice(0, 40).map(c => '<div class="credit other"><span><b>'+esc(c[1])+'</b>'+(c[3]?'<small>as '+esc(c[3])+'</small>':'')+'<small>'+esc(c[2]||'')+'</small></span><button class="btn small" data-add="'+c[0]+'">Add</button></div>').join('')+'</div>' : '<p class="muted">None.</p>')
        : '<p class="muted">Connect to the internet to see shows outside the app.</p>');
  };
  let photo = await IDB.get('pimg:' + pid);
  draw(null, navigator.onLine);
  const [credits, url] = await Promise.all([CAST.credits(pid), PHOTO.get(pid)]);
  if (url != null) photo = url;
  if (SHEET && SHEET.person === pid) draw(credits, false);
}
function initials(n){ return String(n||'?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase(); }
function photoHTML(name, url){
  const ph = '<span class="actor-ph">'+esc(initials(name))+'</span>';
  if (!url) return ph + '<span class="actor-note">'+(url === '' ? 'No photo on TVmaze' : navigator.onLine ? '' : 'Photo loads when online')+'</span>';
  return ph + '<img src="'+esc(url)+'" alt="Photo of '+esc(name)+'" onerror="this.remove()">';
}
function closeSheet(){ CAST.load(); SYNO.setHL(''); const el = $('#ep-sheet'); el.hidden = true; el.innerHTML = ''; SHEET = null; document.body.classList.remove('noscroll'); }
async function stepSheet(d){
  if (!SHEET) return; const i = SHEET.idx + d; if (i < 0 || i >= SHEET.list.length) return;
  SHEET.idx = i; const [sn, e] = SHEET.list[i];
  $$('table.heat td button.sel').forEach(b=>b.classList.remove('sel'));
  const b = document.querySelector('table.heat button[data-s="'+sn+'"][data-e="'+e[0]+'"]'); if (b) b.classList.add('sel');
  renderSheet(await EP.load(SHEET.id), false);
}

/* ---------- critics view ---------- */
// Look for real critics on Trakt (automatically once a week when the Critics page opens).
async function traktFind(){
  if (!navigator.onLine){ const p = $('#trakt-prog'); if (p) p.textContent = 'Needs an internet connection.'; return; }
  const btn = $('#trakt-go'); if (btn) btn.disabled = true;
  await TRAKT.build(t => { const p = $('#trakt-prog'); if (p) p.textContent = t; }).catch(() => null);
  SIM_PICK_RESET(); if (S.tab === 'critics') renderCritics(); renderList(); if (S.current) renderDetail();
}
function SIM_PICK_RESET(){ if (Array.isArray(S.picked) && TRAKT.list().length >= 3 && S.picked.every(id => String(id).startsWith('sim'))){ S.picked = null; LS.set('picked', null); } }
let TRAKT_AUTO = false;
let FR_AUTO = 0;
function renderCritics(){
  if (Date.now() - FR_AUTO > 6 * 36e5){ FR_AUTO = Date.now(); FRIENDS.refresh().then(ch => { if (ch && S.tab === 'critics') renderCritics(); }); }
  if (!TRAKT_AUTO && navigator.onLine && Date.now() - TRAKT.when() > 7 * 864e5 && Object.keys(S.my).length >= 3){ TRAKT_AUTO = true; setTimeout(traktFind, 300); }
  const nMine = Object.keys(S.my).filter(id => S.byId[id]).length;
  const {pred, use, matched, pick} = predictions();
  const sim = S.useSim, imp = S.imported.length;
  $('#critic-note').innerHTML = (nMine < 3 ? '<b>Tell us about at least 3 shows you have seen to find your matches.</b> You have ' + nMine + ' so far. <button class="btn small" data-gotab="mine">Rate Shows</button> ' : 'Based on the ' + nMine + ' shows you have rated. ') +
    (FRIENDS.count() ? FRIENDS.count() + ' friend' + (FRIENDS.count() > 1 ? 's' : '') + ' added. ' : '') + (TRAKT.list().length >= 3 ? 'Your critics are <b>real Trakt members</b> who wrote about shows you liked; their public ratings are compared with yours. ' :
      sim ? 'Until real critics are found, these are <b>simulated example critics</b>, each built with a different taste so you can see how matching works. ' : '') +
    '<span class="tr-find"><button class="btn small" id="fr-share">👪 Share My Taste with Friends</button></span> ' +
    '<span class="tr-find"><button class="btn small" id="trakt-go">' + (TRAKT.when() ? 'Look again on Trakt' : 'Find real critics on Trakt') + '</button> <span id="trakt-prog">' + (TRAKT.when() ? 'Last looked ' + new Date(TRAKT.when()).toLocaleDateString() + '.' : '') + '</span></span> ' +
    (imp ? imp + ' real critic' + (imp > 1 ? 's' : '') + ' imported. ' : 'Real critic scores can be added under Data &amp; Keys.');
  const chip = (x, ok) => { const s = S.byId[x.id]; return '<button class="cr-chip' + (ok ? '' : ' no') + '" data-open="' + x.id + '" title="' + (ok ? (x.u ? 'You both liked it' : 'Neither of you liked it') : (x.u ? 'You liked it, they did not' : 'They liked it, you did not')) + '">' + (ok ? '✓ ' : '✗ ') + esc(s.n) + '<small>' + (ok ? (x.u ? 'both liked' : 'both didn\'t') : (x.u ? 'they didn\'t' : 'they did')) + '</small></button>'; };
  const MIN = 5; // shows rated by both of you before someone counts as a match
  const top = matched.filter(c => c.overlap >= MIN).slice(0, 10), few = matched.filter(c => c.overlap > 0 && c.overlap < MIN).length;
  const mine10 = id => { const v = S.my[id]; return v ? (S.myQ[id] ? QK[S.myQ[id]].e + ' ' : '') + v : '–'; };
  const rowHTML = (x, ok, c) => { const s = S.byId[x.id]; return '<button class="cr-sbs' + (ok ? '' : ' no') + '" data-open="' + x.id + '"><span class="cr-n">' + (ok ? '✓ ' : '✗ ') + esc(s.n) + '</span>' +
    '<span class="cr-v"><small>You</small>' + mine10(x.id) + '</span><span class="cr-v"><small>Them</small>' + fmt(c.scores[x.id] / 10) + '</span></button>'; };
  $('#critic-list').innerHTML = top.length ? top.map(c => {
    const k = c.yes.length, n = c.overlap, pct = Math.round(k / n * 100), col = k > n / 2 ? '#2e9e48' : k === n / 2 ? 'var(--muted)' : '#e0623c';
    const both = c.yes.filter(x => x.u).sort((a, b) => (S.my[b.id] || 0) - (S.my[a.id] || 0) || c.scores[b.id] - c.scores[a.id]);
    const loves = Object.keys(c.scores).filter(id => S.byId[id] && !S.my[id] && !WL.get(id) && c.scores[id] >= Math.max(80, c.mean + 5)).sort((a, b) => c.scores[b] - c.scores[a] || (S.byId[b]._score || 0) - (S.byId[a]._score || 0)).slice(0, 8);
    const rows = c.yes.map(x => [x, true]).concat(c.no.map(x => [x, false])).sort((a, b) => (S.my[b[0].id] || 0) - (S.my[a[0].id] || 0));
    const names = both.slice(0, 3).map(x => esc(S.byId[x.id].n));
    const nameList = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0] || '';
    return '<div class="critic2"><div class="cr-top"><div style="min-width:0"><div class="nm">' + (c.url ? '<a href="' + esc(c.url) + '" target="_blank" rel="noopener">' + esc(c.name) + '</a><span class="tag tr">Trakt member</span>' : c.friend ? esc(c.name) + '<span class="tag fr">Friend</span><button class="fr-x" data-frx="' + esc(c.k) + '" aria-label="Remove ' + esc(c.name) + '">Remove</button>' : esc(c.name)) + (c.sim ? '<span class="tag">simulated</span>' : '') + '</div>' +
      '<div class="cr-ag" style="color:' + col + '"><b>' + pct + '% agreement</b> on ' + n + ' shows you both rated</div></div>' +
      '<label class="cr-use"><input type="checkbox" data-critic="' + esc(c.id) + '" ' + (pick.has(c.id) ? 'checked' : '') + '> Use for picks</label></div>' +
      '<div class="cr-bar" aria-hidden="true"><i style="width:' + pct + '%;background:' + col + '"></i></div>' +
      (loves.length && nameList ? '<p class="cr-because">They also loved <b>' + nameList + '</b>, so you might like their other favorites:</p><div class="tiles cr-tiles">' + loves.map(id => tileHTML(S.byId[id])).join('') + '</div>' : '') +
      '<div class="cr-row"><span class="cr-l">Side by side: ' + k + ' agree, ' + c.no.length + ' disagree</span></div>' +
      '<div class="cr-list">' + rows.slice(0, 12).map(([x, ok]) => rowHTML(x, ok, c)).join('') + '</div>' +
      (rows.length > 12 ? '<details class="cr-more"><summary>Show all ' + rows.length + ' (' + (rows.length - 12) + ' more)</summary><div class="cr-list">' + rows.slice(12).map(([x, ok]) => rowHTML(x, ok, c)).join('') + '</div></details>' : '') +
      '</div>'; }).join('') +
    (Array.isArray(S.picked) ? '<div class="row" style="margin-top:8px"><button class="btn small" id="auto-pick">Pick the best matches for me</button></div>' : '')
    : '<div class="empty">' + (few ? few + ' possible match' + (few > 1 ? 'es' : '') + ' so far, but you share fewer than ' + MIN + ' rated shows with each, which is not enough to judge. Rate a few more shows you have seen.' :
      'No matches yet. Tap ❤️ 👍 or 👎 on a few shows you have seen and the people who agree with you show up here.') + '</div>';
  const thin = matched.filter(c => c.friend && c.overlap < MIN);
  if (thin.length) $('#critic-list').insertAdjacentHTML('beforeend', '<div class="fr-thin">' + thin.map(c => '<p><b>' + esc(c.name) + '</b> <span class="tag fr">Friend</span> You have ' + c.overlap + ' rated show' + (c.overlap === 1 ? '' : 's') + ' in common so far. Once you share ' + MIN + ', you\'ll see how much you agree. <button class="fr-x" data-frx="' + esc(c.k) + '">Remove</button></p>').join('') + '</div>');
  LIKE.pics();
  const recs = Object.entries(pred).filter(([id]) => !S.my[id]).sort((a,b)=>b[1].v-a[1].v).slice(0, 40);
  $('#rec-list').innerHTML = recs.length ? recs.map(([id, p]) => { const s = S.byId[id];
    return '<button class="rec" data-open="'+id+'">'+badge(p.v)+'<div style="min-width:0"><div class="t" style="font-weight:650">'+WL.tag(s.id)+esc(s.n)+'</div><div class="m" style="font-size:12px;color:var(--muted)">'+esc([years(s), (s.g||[]).slice(0,3).join(', ')].join(' · '))+' · liked by '+p.k+' of your critics</div>'+strip(s)+'</div></button>'; }).join('')
    : '<div class="empty">'+(use.length?'Your critics haven\'t scored anything you haven\'t rated.':'Tick <b>Use for picks</b> on at least one critic to see what they love.')+'</div>';
}
// One show with a 1-10 row, for rating without opening the show.
// One show: your current rating and a Re-rate button; the 1-10 picker only opens for the show you're re-rating.
let MINE_OPEN = null, MINE_ORDER = null;
function quickRateHTML(s){
  const v = S.my[s.id] || 0, q = S.myQ[s.id], open = !v || MINE_OPEN === s.id;
  const c = v ? color(v) : null;
  const head = '<div class="qr-h">'+(q ? '<span class="qr-b qr-e" aria-label="'+QK[q].l+'">'+QK[q].e+'</span>' : v ? '<span class="qr-b" style="background:'+c[0]+';color:'+c[1]+'" aria-label="Your rating '+v+'">'+v+'</span>' : '')+
    '<button class="qr-n" data-open="'+s.id+'"><b>'+esc(s.n)+'</b> <small>'+esc([years(s), s.net].filter(Boolean).join(' · '))+'</small></button>'+
    (v && !open ? '<button class="btn qr-re" data-rerate="'+s.id+'">Change</button>' : '')+
    (v && open ? '<button class="qr-x" data-cancel="'+s.id+'">Cancel</button>' : '')+'</div>';
  if (!open) return '<div class="qr">'+head+'</div>';
  return '<div class="qr'+(v ? ' editing' : '')+'">'+head+reactHTML(s.id)+
    '<details class="qr-more"'+(v && !q ? ' open' : '')+'><summary>Rate 1 to 10 instead</summary>'+
    '<div class="qr-r" role="group" aria-label="Rate '+esc(s.n)+'">'+Array.from({length:10},(_,i)=>'<button data-mr="'+s.id+'" data-v="'+(i+1)+'" aria-pressed="'+(!q && v===i+1)+'">'+(i+1)+'</button>').join('')+'</div></details>'+
    (v ? '<button class="qr-clear" data-mr="'+s.id+'" data-v="0">Remove my rating</button>' : '')+'</div>';
}
function renderMineAdd(){
  const box = $('#mine-add-res'), q = norm($('#mine-add').value);
  if (!q){ box.innerHTML = ''; return; }
  const hits = S.shows.filter(s => s._key.includes(q)).sort((a, b) => (b._key.startsWith(q) - a._key.startsWith(q)) || (b.w||0) - (a.w||0)).slice(0, 8);
  box.innerHTML = hits.length ? hits.map(quickRateHTML).join('') : '<div class="empty">No show by that name in Season Grid yet.</div>';
}
// Find ratings you had before (local copies and sync history) that are missing now.
const RESTORE = (function(){
  let found = [];
  async function scan(){
    const el = $('#restore-out'); el.innerHTML = '<p class="muted">Looking…</p>';
    const snaps = LS.get('myBackups', []).slice();
    if (Sync.on()){
      if (!navigator.onLine) el.innerHTML = '<p class="muted">Offline, so only copies saved on this device are checked.</p>';
      else try{ (await Sync.history((i, n) => { el.innerHTML = '<p class="muted">Checking earlier synced versions ' + i + ' of ' + n + '…</p>'; })).forEach(s => snaps.push(s)); }catch(e){}
    }
    snaps.sort((a, b) => b.t - a.t);
    const best = {};
    snaps.forEach(s => Object.entries(s.my).forEach(([id, v]) => { if (!best[id] && v && !S.my[id] && S.byId[id]) best[id] = {id: +id, v, t: s.t}; }));
    found = Object.values(best).sort((a, b) => S.byId[a.id].n.localeCompare(S.byId[b.id].n));
    draw(snaps.length);
  }
  function draw(nSnaps){
    const el = $('#restore-out');
    if (!found.length){ el.innerHTML = '<p class="muted">' + (nSnaps ? 'No missing ratings found. Every rating in your saved copies' + (Sync.on() ? ' and sync history' : '') + ' is still here.' : 'No earlier copies found yet.' + (Sync.on() ? '' : ' Turn on sync in Data & Keys (⚙ menu) so GitHub keeps every version.')) + '</p>'; return; }
    el.innerHTML = '<p class="note">Found ' + found.length + ' rating' + (found.length === 1 ? '' : 's') + ' you had before that are missing now.</p>' +
      '<button class="btn primary" id="restore-all">Bring back all ' + found.length + '</button>' +
      '<div class="restore-list">' + found.map(f => '<div class="rs-row"><span><b>' + esc(S.byId[f.id].n) + '</b> <small>your ' + f.v + ', ' + new Date(f.t).toLocaleDateString([], {month: 'short', day: 'numeric'}) + '</small></span><button class="btn" data-restore="' + f.id + '">Bring back</button></div>').join('') + '</div>';
  }
  function put(list){ list.forEach(f => { if (!S.my[f.id]) setRating(f.id, f.v, true); }); LS.set('my', S.my); LS.set('myT', S.myT); Sync.soon(); }
  function click(e){
    if (e.target.id === 'restore-scan'){ scan(); return true; }
    if (e.target.id === 'restore-all'){ const n = found.length; put(found); found = []; $('#restore-out').innerHTML = '<p class="note">Brought back ' + n + ' rating' + (n === 1 ? '' : 's') + '.</p>'; renderMine(); renderList(); return true; }
    const b = e.target.closest('[data-restore]'); if (b){ const id = +b.dataset.restore; put(found.filter(f => f.id === id)); found = found.filter(f => f.id !== id); draw(1); renderMine(); renderList(); return true; }
    return false;
  }
  return {scan, click};
})();
function renderMine(){
  // The order is set when you open the tab and then stays put while you edit; new ratings go on top.
  const rated = Object.keys(S.my).filter(id => S.byId[id]);
  if (!MINE_ORDER) MINE_ORDER = rated.slice().sort((a, b) => S.my[b] - S.my[a] || S.byId[a].n.localeCompare(S.byId[b].n));
  else { const fresh = rated.filter(id => !MINE_ORDER.includes(id)); if (fresh.length) MINE_ORDER = fresh.concat(MINE_ORDER); }
  const all = MINE_ORDER.filter(id => S.my[id]).map(id => [id, S.my[id]]);
  const q = norm($('#mine-q').value), items = q ? all.filter(([id]) => S.byId[id]._key.includes(q)) : all;
  $('#mine-count').textContent = all.length ? (q ? items.length + ' of ' + all.length + ' rated shows' : all.length + ' rated show' + (all.length === 1 ? '' : 's')) : '';
  $('#mine-q').parentNode.hidden = all.length < 2;
  const tb = $('#mine-taste'); if (tb) tb.innerHTML = tasteHTML();
  const wc = $('#mine-wlcta'); if (wc) wc.innerHTML = WL.empty() ? '<button class="wl-cta" data-gotab="wl"><span aria-hidden="true">🔖</span><span><b>Create Your Watchlist</b><small>Save shows to watch next. Search and add a few in seconds.</small></span><i aria-hidden="true">›</i></button>' : '';
  $('#mine-list').innerHTML = items.length ? items.map(([id]) => quickRateHTML(S.byId[id])).join('')
    : all.length ? '<div class="empty">None of your rated shows match that.</div>'
    : '<div class="empty">You haven\'t rated anything yet. Search above to add a show, then tap a number.</div>';
}

/* ---------- data view ---------- */
let META = {};
async function renderData(){
  SEM.paint();
  const eps = S.shows.reduce((a,s)=>a+s._neps,0);
  let est = '';
  try{ if (navigator.storage && navigator.storage.estimate){ const e = await navigator.storage.estimate(); est = (e.usage/1048576).toFixed(1)+' MB used of '+(e.quota/1073741824).toFixed(1)+' GB allowed'; } }catch(e){}
  let persisted = null; try{ if (navigator.storage && navigator.storage.persisted) persisted = await navigator.storage.persisted(); }catch(e){}
  const rows = [['Shows', S.shows.length], ['Episodes', eps.toLocaleString()], ['Data from', META.fetched ? new Date(META.fetched).toLocaleDateString() : '–'], ['App version', APP_LABEL + ' (' + APP_NOTE + ')'], ['Your ratings', Object.keys(S.my).length], ['RT/Metacritic scores', Object.keys(S.extra).length], ['Episode ratings from IMDb', FILL.count()], ['Storage', est || 'Not reported by this browser'], ['Kept when space is low', persisted==null?'Unknown':persisted?'Yes':'Not yet']];
  $('#data-stats').innerHTML = rows.map(r=>'<dt>'+r[0]+'</dt><dd>'+esc(r[1])+'</dd>').join('');
  const standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone;
  const sw = 'serviceWorker' in navigator && SW_OK;
  $('#install-note').innerHTML = standalone ? 'Installed. Everything here works in airplane mode.' :
    sw ? 'To use this offline on iPad or iPhone: tap the Share button in Safari, then <b>Add to Home Screen</b>, and open it from there once while online.' :
    'This preview can\'t install. Open the hosted version in Safari and add it to your Home Screen to use it offline.';
  $('#omdb-key').value = LS.get('omdbKey', '');
  $('#use-sim').checked = S.useSim;
}

/* ---------- ratings + GitHub sync ---------- */
function setRating(id, v, quiet){
  const prev = S.my[id] || 0;
  if (!quiet && prev && !v) backupRatings();
  if (v) S.my[id] = v; else delete S.my[id];
  S.myT[id] = Date.now();
  if (S.myQ[id]){ delete S.myQ[id]; LS.set('myQ', S.myQ); }
  if (!quiet){ LS.set('my', S.my); LS.set('myT', S.myT); Sync.soon();
    if (prev !== (v || 0)){ const s = S.byId[id], name = s ? s.n : 'show';
      toast(v ? (prev ? 'Changed ' + name + ' from ' + prev + ' to ' + v : 'Rated ' + name + ' ' + v) : 'Removed your rating for ' + name, () => { setRating(id, prev, true); LS.set('my', S.my); LS.set('myT', S.myT); Sync.soon(); refreshRatings(id); }); } }
}
// Quick reactions: a fast way to say how you felt. Each counts as a rating (Loved 9, Liked 7, Didn't like 3)
// so it feeds every recommendation, and a 1 to 10 rating can replace it any time.
const QK = {love: {v: 9, e: '❤️', l: 'Loved It'}, like: {v: 7, e: '👍', l: 'Liked It'}, nope: {v: 3, e: '👎', l: 'Didn\'t Like It'}};
function reactHTML(id, big){ const q = S.myQ[id];
  return '<div class="react' + (big ? ' big' : '') + '" role="group" aria-label="How did you like it?">' + Object.keys(QK).map(k => '<button type="button" data-react="' + k + '" data-id="' + id + '" aria-pressed="' + (q === k) + '"><span aria-hidden="true">' + QK[k].e + '</span>' + QK[k].l + '</button>').join('') + '</div>'; }
function setReaction(id, q){
  const s = S.byId[id], prevV = S.my[id] || 0, prevQ = S.myQ[id] || '';
  if (prevQ === q){ setRating(id, 0, true); } else { setRating(id, QK[q].v, true); S.myQ[id] = q; }
  LS.set('my', S.my); LS.set('myT', S.myT); LS.set('myQ', S.myQ); Sync.soon();
  const name = s ? s.n : 'show';
  toast(prevQ === q ? 'Cleared your reaction to ' + name : QK[q].e + ' ' + QK[q].l + ': ' + name, () => {
    setRating(id, prevV, true); if (prevQ) S.myQ[id] = prevQ; LS.set('my', S.my); LS.set('myT', S.myT); LS.set('myQ', S.myQ); Sync.soon(); refreshRatings(id); });
  refreshRatings(id);
}
function tasteHTML(){
  const ids = Object.keys(S.my).filter(id => S.byId[id]); if (ids.length < 3) return '';
  const n = k => ids.filter(id => S.myQ[id] === k).length, num = ids.filter(id => !S.myQ[id]).length;
  const g = {}; ids.filter(id => S.my[id] >= 8).forEach(id => { const s = S.byId[id]; new Set((s.g || []).concat(s._sub || [])).forEach(x => g[x] = (g[x] || 0) + 1); });
  const bad = {}; ids.filter(id => S.my[id] <= 4).forEach(id => (S.byId[id].g || []).forEach(x => bad[x] = (bad[x] || 0) + 1));
  const top = Object.entries(g).sort((a, b) => b[1] - a[1]).slice(0, 4).map(x => x[0]), low = Object.entries(bad).sort((a, b) => b[1] - a[1]).slice(0, 2).map(x => x[0]).filter(x => !top.includes(x));
  return '<div class="taste"><div class="taste-n"><span>❤️ ' + n('love') + '</span><span>👍 ' + n('like') + '</span><span>👎 ' + n('nope') + '</span><span>🔢 ' + num + ' rated 1–10</span></div>' +
    (top.length ? '<p><b>You tend to love:</b> ' + esc(top.join(', ')) + (low.length ? '. <b>Not so much:</b> ' + esc(low.join(', ')) : '') + '.</p>' : '') + '</div>';
}
// Copies of your ratings kept on this device, saved whenever a rating is removed (newest first, up to 30).
function backupRatings(){
  const list = LS.get('myBackups', []); const snap = JSON.stringify(S.my);
  if (list[0] && JSON.stringify(list[0].my) === snap) return;
  list.unshift({t: Date.now(), my: Object.assign({}, S.my)}); LS.set('myBackups', list.slice(0, 30));
}
function refreshRatings(id){ POP.check(); renderList(); DISC.refresh(); if (S.current === id || S.current) renderDetail(); if (S.tab === 'mine'){ renderMineAdd(); renderMine(); } if (S.tab === 'critics') renderCritics(); }
let toastTimer = null;
function toast(msg, undo){
  let el = $('#toast'); if (!el){ el = document.createElement('div'); el.id = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.innerHTML = '<span>' + esc(msg) + '</span>' + (undo ? '<button type="button" id="toast-undo">Undo</button>' : '');
  el.className = 'show'; clearTimeout(toastTimer);
  if (undo) $('#toast-undo').onclick = () => { undo(); el.className = ''; };
  toastTimer = setTimeout(() => { el.className = ''; }, 6000);
}
const Sync = (function(){
  const FILE = 'season-grid-ratings.json', API = 'https://api.github.com';
  let timer = null, busy = false;
  const token = () => LS.get('ghToken', ''), gist = () => LS.get('ghGist', '');
  const status = (msg) => { const el = $('#sync-status'); if (el) el.textContent = msg; };
  function hdr(){ return {'Authorization': 'Bearer ' + token(), 'Accept': 'application/vnd.github+json'}; }
  async function gh(path, opts){
    const r = await fetch(API + path, Object.assign({cache: 'no-store', headers: Object.assign(hdr(), opts && opts.body ? {'Content-Type':'application/json'} : {})}, opts||{}));
    if (r.status === 401) throw new Error('GitHub rejected the token. Check that it is pasted correctly and has the gist permission.');
    if (r.status === 404) throw new Error('not-found');
    if (!r.ok) throw new Error('GitHub error ' + r.status);
    return r.json();
  }
  function payload(){
    const ratings = {};
    const ids = new Set(Object.keys(S.my).concat(Object.keys(S.myT)));
    ids.forEach(id => { ratings[id] = {v: S.my[id] || 0, t: S.myT[id] || 0, n: S.byId[id] ? S.byId[id].n : undefined, q: S.myQ[id] || undefined}; });
    return {app: 'season-grid', version: 1, updated: new Date().toISOString(), ratings, watchlist: WL.data()};
  }
  async function readRemote(id){
    const g = await gh('/gists/' + id);
    const f = g.files && g.files[FILE]; if (!f) return {ratings:{}};
    let text = f.content;
    if (f.truncated && f.raw_url) text = await fetch(f.raw_url, {cache: 'no-store'}).then(r => r.text());
    try{ return JSON.parse(text || '{}'); }catch(e){ return {ratings:{}}; }
  }
  async function write(id){
    await gh('/gists/' + id, {method: 'PATCH', body: JSON.stringify({files: {[FILE]: {content: JSON.stringify(payload())}}})});
  }
  async function findAll(){
    const hits = [];
    for (let page = 1; page <= 5; page++){
      const list = await gh('/gists?per_page=100&page=' + page);
      list.forEach(g => { if (g.files && g.files[FILE]) hits.push(g); });
      if (list.length < 100) break;
    }
    // Oldest first, so every device settles on the same gist.
    return hits.sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  }
  async function findOrCreate(){
    const hits = await findAll();
    if (hits.length) return hits[0].id;
    const g = await gh('/gists', {method: 'POST', body: JSON.stringify({description: 'Season Grid ratings (synced by the app)', public: false, files: {[FILE]: {content: JSON.stringify(payload())}}})});
    return g.id;
  }
  function merge(remote){
    let changedLocal = false, needPush = false;
    const r = (remote && remote.ratings) || {};
    const ids = new Set(Object.keys(r).concat(Object.keys(S.my), Object.keys(S.myT)));
    ids.forEach(id => {
      // Ratings made before sync existed have no time: treat them as time 0, and a missing entry as -1,
      // so an existing rating always beats "never rated here".
      const L = {v: S.my[id] || 0, t: id in S.myT ? S.myT[id] : (S.my[id] ? 0 : -1)};
      const R = r[id] ? {v: r[id].v || 0, t: typeof r[id].t === 'number' ? r[id].t : 0} : {v: 0, t: -1};
      if (R.t > L.t || (R.t === L.t && R.v && !L.v)){ if (R.v) S.my[id] = R.v; else delete S.my[id]; S.myT[id] = R.t; if (R.v !== L.v) changedLocal = true;
        const rq = r[id] && r[id].q; if ((S.myQ[id] || '') !== (rq || '')){ if (rq && R.v) S.myQ[id] = rq; else delete S.myQ[id]; LS.set('myQ', S.myQ); changedLocal = true; } }
      else if (L.t > R.t || R.v !== L.v) needPush = true;
    });
    if (changedLocal){ LS.set('my', S.my); LS.set('myT', S.myT); }
    const w = WL.merge((remote && remote.watchlist) || {}); if (w.changedLocal) changedLocal = true; if (w.needPush) needPush = true;
    return {changedLocal, needPush};
  }
  async function run(manual){
    if (!token()){ if (manual) status('Paste a GitHub token first.'); return; }
    if (!navigator.onLine){ status('Offline. Your ratings are saved here and will sync when you are back online.'); return; }
    if (busy) return; busy = true; status('Syncing…');
    try{
      let id = gist();
      if (!id){ id = await findOrCreate(); LS.set('ghGist', id); }
      let remote;
      try{ remote = await readRemote(id); }
      catch(e){ if (e.message !== 'not-found') throw e; LS.set('ghGist', ''); id = await findOrCreate(); LS.set('ghGist', id); remote = await readRemote(id); }
      let res = merge(remote);
      if (!LS.get('ghMerged', '') || manual){
        // Earlier versions could leave one gist per device. Fold any extras into this one.
        const extras = (await findAll()).filter(g => g.id !== id);
        if (extras.length){
          const oldest = extras.concat([{id, created_at: '9'}]).sort((a, b) => (a.created_at < b.created_at ? -1 : 1))[0];
          for (const g of extras){ const m = merge(await readRemote(g.id)); res.changedLocal = res.changedLocal || m.changedLocal; }
          if (oldest.id !== id){ id = oldest.id; LS.set('ghGist', id); }
          res.needPush = true;
        }
        LS.set('ghMerged', '1');
      }
      if (res.needPush) await write(id);
      LS.set('ghLast', Date.now());
      status('Synced ' + new Date().toLocaleString([], {month:'short', day:'numeric', hour:'numeric', minute:'2-digit'}) + ' · ' + Object.keys(S.my).length + ' ratings');
      if (res.changedLocal){ renderList(); if (S.current) renderDetail(); if (S.tab==='mine') renderMine(); if (S.tab==='critics') renderCritics(); if (S.tab==='wl') WL.render(); WL.count(); DISC.refresh(); }
    }catch(e){ status(e.message === 'not-found' ? 'Could not find your sync file on GitHub.' : e.message === 'Failed to fetch' ? 'Could not reach GitHub. Will try again later.' : e.message); }
    busy = false; renderSyncPanel();
  }
  function soon(){ clearTimeout(timer); if (token()) timer = setTimeout(run, 2500); }
  async function connect(t){
    if (!t){ status('Paste your GitHub token in the box first.'); return; }
    LS.set('ghToken', t); LS.set('ghGist', ''); LS.set('ghMerged', ''); $('#sync-token').value = '';
    renderSyncPanel(); await run(true);
  }
  function disconnect(){ LS.set('ghToken', ''); LS.set('ghGist', ''); LS.set('ghMerged', ''); status('Sync is off on this device. Your ratings stay here.'); renderSyncPanel(); }
  // An app on the Home Screen stays open in the background, so also sync when it comes back into view.
  let lastAuto = 0;
  function wake(){ if (!token() || document.visibilityState === 'hidden') return; if (Date.now() - lastAuto < 15000) return; lastAuto = Date.now(); run(); }
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('pageshow', wake);
  window.addEventListener('focus', wake);
  window.addEventListener('online', wake);
  setInterval(wake, 5 * 60 * 1000);
  // Every rating seen in earlier versions of the sync file (GitHub keeps each version), newest value per show.
  async function history(onProgress){
    const id = gist(); if (!token() || !id) return [];
    const commits = await gh('/gists/' + id + '/commits?per_page=100');
    const out = [];
    for (let i = 0; i < commits.length && i < 60; i++){
      const c = commits[i]; if (onProgress) onProgress(i + 1, Math.min(commits.length, 60));
      try{ const g = await gh('/gists/' + id + '/' + c.version); const f = g.files && g.files[FILE]; if (!f) continue;
        let text = f.content; if (f.truncated && f.raw_url) text = await fetch(f.raw_url, {cache: 'no-store'}).then(r => r.text());
        const d = JSON.parse(text || '{}'); const my = {}; Object.entries(d.ratings || {}).forEach(([k, r]) => { if (r && r.v) my[k] = r.v; });
        out.push({t: Date.parse(c.committed_at), my});
      }catch(e){}
    }
    return out;
  }
  return {run, soon, connect, disconnect, history, on: () => !!token()};
})();
function renderSyncPanel(){
  const on = Sync.on();
  const show = (sel, v) => { const el = $(sel); if (el) el.hidden = !v; };
  show('#sync-setup', !on); show('#sync-active', on);
  const last = LS.get('ghLast', 0), st = $('#sync-status');
  if (st && !st.textContent) st.textContent = on ? (last ? 'Last synced ' + new Date(last).toLocaleString([], {month:'short', day:'numeric', hour:'numeric', minute:'2-digit'}) : 'Not synced yet.') : '';
}

/* ---------- online actions ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function getJSON(url){
  for (let i=0;i<4;i++){
    const r = await fetch(url);
    if (r.status === 429){ await sleep(2000); continue; }
    if (!r.ok) throw new Error('HTTP '+r.status);
    return r.json();
  }
  throw new Error('Too many requests');
}
function stripHTML(h){ const d = document.createElement('div'); d.innerHTML = h||''; return (d.textContent||'').trim(); }
async function fetchShow(id, q){
  const s = await getJSON(TVMAZE+'/shows/'+id);
  await sleep(300);
  const eps = await getJSON(TVMAZE+'/shows/'+id+'/episodes');
  const seasons = {};
  eps.forEach(e => { if (e.number==null) return; (seasons[e.season] = seasons[e.season] || []).push([e.number, e.rating && e.rating.average!=null ? Math.round(e.rating.average*10) : 0, e.name, e.airdate]); });
  const net = s.network || s.webChannel || {};
  return {id:s.id, n:s.name, q:q||s.name, y:(s.premiered||'').slice(0,4), e:(s.ended||'').slice(0,4), g:s.genres, t:s.type, l:s.language, st:s.status,
    net:net.name||'', c:(net.country&&net.country.code)||'', r:s.rating&&s.rating.average, w:s.weight, imdb:s.externals&&s.externals.imdb, rt:s.runtime||s.averageRuntime,
    sum:stripHTML(s.summary).slice(0,260), s:Object.keys(seasons).sort((a,b)=>a-b).map(k=>({n:+k, e:seasons[k].sort((a,b)=>a[0]-b[0])}))};
}
async function saveShows(){ await IDB.set('shows', S.shows.map(s => { const o = {}; for (const k in s) if (k[0] !== '_') o[k] = s[k]; return o; })); await IDB.set('meta', META); }
function offlineMsg(el){ el.textContent = 'You\'re offline. Connect to the internet to use this.'; }
function wire(){
  MENU.wire(); WL.wire(); FIND.wire(); DISC.wire();
  // Search keeps its filters folded away until you ask for them (or one is in use).
  const ftog = $('#f-tog'), fbox = $('.filters'), fOpen = o => { fbox.classList.toggle('f-open', o); ftog.setAttribute('aria-expanded', o); };
  ftog.addEventListener('click', () => fOpen(!fbox.classList.contains('f-open')));
  { const f = S.f || {}; if (f.genre || f.sub || f.type || f.status || f.emmy || f.binge || f.hidew || (f.min && f.min !== '0') || (f.max && f.max !== '10') || (f.tags && f.tags.length)) fOpen(true); }
  // Page switchers inside pages: Search (TV Shows / Find an Episode), My Shows (Watchlist / Ratings / Critics) and ‹ Discover.
  document.addEventListener('click', e => { const b = e.target.closest('.seg [data-tab], .back-disc, [data-tab-go]'); if (!b) return; e.stopPropagation(); setTab(b.dataset.tab || b.dataset.tabGo, true); });
  const fl = () => { S.limit = 80; LS.set('filters', S.f); renderList(); };
  ['q','genre','sub','type','status','emmy','binge','hidew','sort'].forEach(k => $('#f-'+k).addEventListener(k==='q'?'input':'change', e => { S.f[k] = e.target.value; fl(); }));
  // Rating range: two handles on one track. The handles can't pass each other.
  ['min', 'max'].forEach(k => $('#f-'+k).addEventListener('input', e => { let lo = +$('#f-min').value, hi = +$('#f-max').value;
    if (lo > hi){ if (k === 'min') lo = hi; else hi = lo; $('#f-min').value = lo; $('#f-max').value = hi; }
    S.f.min = String(lo); S.f.max = String(hi); rangeShow(); fl(); }));
  $('#f-reset').addEventListener('click', () => { S.f = {q:'',genre:'',sub:'',type:'',status:'',emmy:'',binge:'',hidew:'',min:'0',max:'10',sort:'rating',tags:[]}; $('#f-tag').value = ''; buildFilterOptions(); fl(); });
  $('#f-tag').addEventListener('input', renderTagFilter); $('#f-tag').addEventListener('focus', renderTagFilter);
  $('#f-tag').addEventListener('blur', () => setTimeout(renderTagFilter, 200));
  $('#f-tag').addEventListener('keydown', e => { if (e.key === 'Enter'){ e.preventDefault(); const s = TAGS.suggest($('#f-tag').value, 1)[0]; if (s){ S.f.tags = (S.f.tags || []).concat([s[0]]); $('#f-tag').value = ''; renderTagFilter(); fl(); } } });
  $('.filters').addEventListener('mousedown', e => { if (e.target.closest('[data-addtag]')) e.preventDefault(); });
  $('.filters').addEventListener('click', e => {
    const a = e.target.closest('[data-addtag]'); if (a){ S.f.tags = (S.f.tags || []).concat([a.dataset.addtag]); $('#f-tag').value = ''; renderTagFilter(); fl(); return; }
    const u = e.target.closest('[data-untag]'); if (u){ S.f.tags = (S.f.tags || []).filter(t => t !== u.dataset.untag); renderTagFilter(); fl(); }
  });
  document.addEventListener('click', async e => {
    const ovr = OVERVIEW.click(e); if (ovr === true) return; if (ovr === 'inside' && !e.target.closest('[data-open],[data-share]')) return;
    if (ovr === 'inside') OVERVIEW.close(true);
    if (e.target.closest('#ov-open') && S.current){ OVERVIEW.open(S.byId[S.current]); return; }
    const card = e.target.closest('.card'); if (card){ if (+card.dataset.id === S.current) closeShow(); else openShow(+card.dataset.id); return; }
    const tile = e.target.closest('[data-tile]'); if (tile){ openShow(+tile.dataset.tile); renderList(); return; }
    if (e.target.closest('#shuffle')){ pickTry(); renderList(); if (!S.current) renderDetail(); return; }
    if (e.target.closest('#close-show') || e.target.closest('#done-show')){ closeShow(); return; }
    const tg = e.target.closest('[data-tag]'); if (tg){ showTag(tg.dataset.tag); return; }
    if (e.target.id === 'dd-open' && S.current){ DEEP.open(S.byId[S.current]); return; }
    if (e.target.id === 'dd-close'){ $('#deep').innerHTML = DEEP.closedHTML(); $('#deep').previousElementSibling.scrollIntoView({block: 'nearest'}); return; }
    const op = e.target.closest('[data-open]'); if (op){ setTab('browse'); openShow(+op.dataset.open); return; }
    if (e.target.id === 'more'){ S.limit += 120; renderList(); return; }
    if (e.target.id === 'back'){ closeShow(); return; }
    if (e.target.id === 'flip'){ S.gridMode = S.gridMode==='cols'?'rows':'cols'; LS.set('gridMode', S.gridMode); renderDetail(); return; }
    if (e.target.id === 'auto-pick'){ S.picked = null; LS.set('picked', null); renderCritics(); return; }
    if (e.target.id === 'trakt-go'){ traktFind(); return; }
    if (e.target.id === 'fr-share'){ FRIENDS.share(); return; }
    const frx = e.target.closest('[data-frx]'); if (frx){ FRIENDS.remove(frx.dataset.frx); renderCritics(); return; }
    if (e.target.closest('[data-semon]')){ SEM.enable(true); const b = e.target.closest('.sem-offer'); if (b) b.outerHTML = '<p class="muted sem-st">' + SEM.label() + '</p>'; return; }
    if (e.target.closest('[data-semretry]')){ SEM.load(); return; }
    const hb = e.target.closest('table.heat button[data-s], .xt-ep'); if (hb){ epDetail(hb.dataset.s, hb.dataset.e); return; }
    if (e.target.closest('[data-close]')){ closeSheet(); return; }
    const pb = e.target.closest('[data-person]'); if (pb){
      if (!SHEET && S.current){ const s0 = S.byId[S.current]; SHEET = {id: s0.id, idx: 0, list: allEps(s0), fromShow: true}; renderSheet(null, true); }
      openPerson(+pb.dataset.person); return; }
    if (e.target.closest('[data-unperson]')){ if (SHEET){ SHEET.person = null; renderSheet(await EP.load(SHEET.id), false); } return; }
    const gs = e.target.closest('[data-goshow]'); if (gs){ closeSheet(); setTab('browse'); openShow(+gs.dataset.goshow); return; }
    const st = e.target.closest('[data-step]'); if (st){ stepSheet(+st.dataset.step); return; }
    if (e.target.id === 'save-show'){
      const btn = e.target, prog = $('#save-prog'), id = S.current;
      if (!navigator.onLine){ prog.textContent = 'You\'re offline. Connect to save pictures.'; return; }
      btn.disabled = true; prog.textContent = 'Saving…';
      try{ const r = await EP.savePictures(id, (d, n) => { if (S.current === id) prog.textContent = 'Saving pictures '+d+' of '+n+'…'; });
        await PHOTO.saveShow(id, (d, n) => { if (S.current === id) prog.textContent = 'Saving cast photos '+d+' of '+n+'…'; });
        await EP.saveGuests(id, (d, n) => { if (S.current === id) prog.textContent = 'Saving guest stars '+d+' of '+n+'…'; });
        await SYNO.prefetch(S.byId[id], (d, n) => { if (S.current === id) prog.textContent = 'Saving synopses, season '+d+' of '+n+'…'; });
        if (S.current === id) prog.textContent = r.n ? 'Saved '+(r.n - r.fail)+' episode pictures, synopses, guest stars and cast photos for offline.' : 'Saved the synopses. TVmaze has no pictures for this show.'; }
      catch(err){ prog.textContent = err.message === 'offline' ? 'You\'re offline.' : err.message; }
      btn.disabled = false; return;
    }
    if (e.target.id === 'btn-clear-pics'){
      try{ await caches.delete('sg-img'); $('#pics-prog').textContent = 'Removed saved pictures. Summaries are kept.'; }catch(err){ $('#pics-prog').textContent = 'This browser could not clear them.'; }
      renderData(); return;
    }
    const rb = e.target.closest('[data-rate]'); if (rb){ const v = +rb.dataset.rate; setRating(S.current, v); renderDetail(); renderList(); return; }
    const ad = e.target.closest('[data-add]'); if (ad){
      ad.disabled = true; ad.textContent = 'Adding…';
      try{ const s = enrich(await fetchShow(+ad.dataset.add)); S.shows = S.shows.filter(x=>x.id!==s.id); S.shows.push(s); index(); SIM = null; await saveShows(); buildFilterOptions(); ad.textContent = 'Added'; renderList(); }
      catch(err){ ad.textContent = navigator.onLine ? 'Failed, try again' : 'Offline'; ad.disabled = false; }
      return;
    }
  });
  document.addEventListener('change', e => {
    if (e.target.dataset && e.target.dataset.critic){
      const {matched, pick} = predictions(); const set = new Set(pick);
      if (e.target.checked) set.add(e.target.dataset.critic); else set.delete(e.target.dataset.critic);
      S.picked = Array.from(set); LS.set('picked', S.picked); renderCritics();
    }
    if (e.target.matches && e.target.matches('[data-semtoggle]')){ SEM.enable(e.target.checked); return; }
    if (e.target.id === 'use-sim'){ S.useSim = e.target.checked; LS.set('useSim', S.useSim); }
  });
  $('#add-go').addEventListener('click', async () => {
    const q = $('#add-q').value.trim(), out = $('#add-results'); if (!q) return;
    if (!navigator.onLine) return offlineMsg(out);
    out.textContent = 'Searching…';
    try{
      const res = await getJSON(TVMAZE+'/search/shows?q='+encodeURIComponent(q));
      out.innerHTML = res.slice(0, 8).map(x => { const s = x.show, have = !!S.byId[s.id];
        return '<div class="critic"><span></span><div style="min-width:0"><div class="nm">'+esc(s.name)+'</div><div class="sm">'+esc([(s.premiered||'').slice(0,4), (s.network||s.webChannel||{}).name, s.genres.join(', ')].filter(Boolean).join(' · '))+'</div></div><button class="btn small" data-add="'+s.id+'">'+(have?'Update':'Add')+'</button></div>'; }).join('') || 'No matches on TVmaze.';
    }catch(err){ out.textContent = 'Search failed: '+err.message; }
  });
  $('#add-q').addEventListener('keydown', e => { if (e.key==='Enter') $('#add-go').click(); });
  $('#btn-refresh').addEventListener('click', async () => {
    const el = $('#refresh-prog'), btn = $('#btn-refresh'); if (!navigator.onLine) return offlineMsg(el);
    btn.disabled = true; let ok = 0, fail = 0;
    for (let i=0;i<S.shows.length;i++){
      const old = S.shows[i]; el.textContent = 'Refreshing '+(i+1)+' of '+S.shows.length+': '+old.n;
      try{ S.shows[i] = enrich(await fetchShow(old.id, old.q)); ok++; }catch(err){ fail++; }
      await sleep(350);
      if (i % 25 === 24){ index(); await saveShows(); }
    }
    index(); SIM = null; META.fetched = new Date().toISOString(); await saveShows();
    el.textContent = 'Done. Updated '+ok+' shows'+(fail?', '+fail+' failed':'')+'.'; btn.disabled = false; buildFilterOptions(); renderList(); renderData();
  });
  $('#btn-fill').addEventListener('click', () => { FILL.reset(); FILL.all($('#fill-all-prog'), $('#btn-fill')); });
  $('#btn-omdb').addEventListener('click', async () => {
    const el = $('#omdb-prog'), own = $('#omdb-key').value.trim(), key = own || SHARED_KEYS.omdb; LS.set('omdbKey', own);
    if (!key){ el.textContent = 'Paste your OMDb key first.'; return; }
    if (!navigator.onLine) return offlineMsg(el);
    const todo = S.shows.filter(s => s.imdb); let ok = 0;
    for (let i=0;i<todo.length;i++){
      const s = todo[i]; el.textContent = 'Looking up '+(i+1)+' of '+todo.length+': '+s.n;
      try{
        const d = await getJSON('https://www.omdbapi.com/?i='+s.imdb+'&apikey='+encodeURIComponent(key));
        if (d.Response === 'False'){ if (/key|limit/i.test(d.Error||'')){ el.textContent = 'OMDb said: '+d.Error; break; } continue; }
        const x = {}; (d.Ratings||[]).forEach(r => { if (r.Source==='Rotten Tomatoes') x.rt = parseInt(r.Value,10); if (r.Source==='Metacritic') x.mc = parseInt(r.Value,10); });
        if (d.imdbRating && d.imdbRating!=='N/A') x.imdb = parseFloat(d.imdbRating);
        if (d.Metascore && d.Metascore!=='N/A') x.mc = parseInt(d.Metascore,10);
        S.extra[s.id] = x; ok++;
      }catch(err){}
      if (i % 20 === 19) await IDB.set('extra', S.extra);
      await sleep(120);
    }
    await IDB.set('extra', S.extra);
    if (!/OMDb said/.test(el.textContent)) el.textContent = 'Done. Got scores for '+ok+' shows. Many TV series have no Rotten Tomatoes or Metacritic score on OMDb.';
    renderList(); renderData();
  });
  $('#btn-csv').addEventListener('click', async () => {
    const el = $('#csv-prog'), lines = $('#csv-in').value.split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
    const byName = {}; S.shows.forEach(s => { byName[s._key] = s.id; byName[norm(s.q)] = s.id; });
    const map = {}; S.imported.forEach(c => { map[c.name] = c; });
    let ok = 0, miss = [];
    lines.forEach(l => {
      const parts = l.split(',').map(x=>x.trim().replace(/^"|"$/g,'')); if (parts.length < 3) return;
      const score = parseFloat(parts[parts.length-1]), critic = parts[0], show = parts.slice(1, -1).join(',');
      if (isNaN(score) || /^critic$/i.test(critic)) return;
      const id = byName[norm(show)]; if (!id){ miss.push(show); return; }
      (map[critic] = map[critic] || {name:critic, scores:{}}).scores[id] = score <= 10 ? score*10 : score; ok++;
    });
    S.imported = Object.values(map); await IDB.set('imported', S.imported);
    el.textContent = 'Imported '+ok+' scores from '+S.imported.length+' critics.'+(miss.length?' Not found: '+Array.from(new Set(miss)).slice(0,8).join(', ')+(miss.length>8?'…':''):'');
  });
  $('#btn-export').addEventListener('click', () => {
    const named = {}; Object.entries(S.my).forEach(([id,v]) => { if (S.byId[id]) named[S.byId[id].n] = {id:+id, rating:v}; });
    $('#backup').value = JSON.stringify({app:'season-grid', saved:new Date().toISOString(), ratings:named, picked:S.picked}, null, 1);
  });
  $('#btn-copy').addEventListener('click', () => { const t = $('#backup'); const el = $('#backup-prog');
    if (!t.value) $('#btn-export').click();
    try{ navigator.clipboard.writeText(t.value).then(()=>{el.textContent='Copied.';}, ()=>{ t.select(); el.textContent='Selected. Use Copy from the menu.'; }); }catch(e){ t.select(); el.textContent='Selected. Use Copy from the menu.'; } });
  $('#btn-import').addEventListener('click', () => { const el = $('#backup-prog');
    try{ const d = JSON.parse($('#backup').value); let n = 0;
      Object.values(d.ratings||{}).forEach(r => { if (S.byId[r.id] && r.rating>=1 && r.rating<=10){ setRating(r.id, r.rating, true); n++; } });
      LS.set('my', S.my); LS.set('myT', S.myT); Sync.soon(); el.textContent = 'Restored '+n+' ratings.'; renderList();
    }catch(e){ el.textContent = 'That text isn\'t a valid backup.'; } });
  $('#btn-persist').addEventListener('click', async () => {
    try{ const ok = navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : false; $('#install-note').textContent = ok ? 'Done. This device will keep the data.' : 'This browser decides for itself. On iPad, adding the app to your Home Screen keeps its data.'; }catch(e){}
    renderData();
  });
  const net = () => { const on = navigator.onLine; const el = $('#net'); el.textContent = on ? 'Online' : 'Offline'; el.classList.toggle('off', !on); };
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !SHEET && S.current && !/INPUT|SELECT|TEXTAREA/.test((e.target.tagName||''))){ closeShow(); return; }
    if (!SHEET || (SHEET.person && e.key !== 'Escape')) return; if (e.key === 'Escape') closeSheet(); else if (e.key === 'ArrowRight') stepSheet(1); else if (e.key === 'ArrowLeft') stepSheet(-1); });
  (function(){ let x0 = null, y0 = 0; const el = $('#ep-sheet');
    el.addEventListener('touchstart', e => { const t = e.touches[0]; x0 = t.clientX; y0 = t.clientY; }, {passive: true});
    el.addEventListener('touchend', e => { if (x0 == null) return; const t = e.changedTouches[0], dx = t.clientX - x0, dy = t.clientY - y0; x0 = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && SHEET && !SHEET.person) stepSheet(dx < 0 ? 1 : -1); }, {passive: true}); })();
  window.addEventListener('online', () => { Sync.run(); checkForUpdate(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });
  $('#btn-update').addEventListener('click', () => checkForUpdate(true));
  document.addEventListener('click', e => { if (e.target.id === 'do-update' || e.target.closest('[data-update]')) applyUpdate(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') Sync.run(); });
  $('#sync-connect').addEventListener('click', () => Sync.connect($('#sync-token').value.trim()));
  $('#sync-now').addEventListener('click', () => Sync.run(true));
  $('#sync-off').addEventListener('click', () => Sync.disconnect());
  window.addEventListener('online', net); window.addEventListener('offline', net); net();
  $('#tmdb-key').value = LS.get('tmdbKey', ''); $('#tmdb-country').value = LS.get('tmdbCountry', 'US');
  $('#dd-all').addEventListener('click', async e => {
    const el = $('#dd-all-prog'), btn = e.target;
    if (!navigator.onLine) return offlineMsg(el);
    btn.disabled = true; el.textContent = 'Starting…';
    try{ const n = await DEEP.saveAll((d, t) => { el.textContent = 'Saved ' + d + ' of ' + t + ' deep dives…'; });
      el.textContent = n ? 'Done. Every deep dive is saved on this device and works offline.' : 'Every deep dive is already saved.'; }
    catch(err){ el.textContent = 'Stopped. Tap again to continue where it left off.'; }
    btn.disabled = false;
  });
  $('#tmdb-tags').addEventListener('click', async e => {
    const el = $('#tmdb-tags-prog'), btn = e.target;
    if (!WATCH.key()){ el.textContent = 'Save your TMDB key above first.'; return; }
    if (!navigator.onLine) return offlineMsg(el);
    btn.disabled = true; el.textContent = 'Starting…';
    try{ const n = await TAGS.fetchAll((d, t) => { el.textContent = 'Downloaded tags for ' + d + ' of ' + t + ' shows…'; });
      el.textContent = n ? 'Done. Tags for ' + TAGS.count() + ' shows are saved on this device and work offline.' : 'Tags are already saved for every show.'; renderList(); }
    catch(err){ el.textContent = 'Stopped: ' + err.message + '. Tap again to continue where it left off.'; }
    btn.disabled = false;
  });
  $('#tmdb-save').addEventListener('click', async () => {
    const k = $('#tmdb-key').value.trim(), c = $('#tmdb-country').value.trim().toUpperCase() || 'US', el = $('#tmdb-prog');
    LS.set('tmdbKey', k); LS.set('tmdbCountry', c);
    if (!k){ el.textContent = SHARED_KEYS.tmdb ? 'Using the built-in key. Shows will list where to watch in ' + c + '.' : 'Key removed from this device.'; return; }
    if (!navigator.onLine) return offlineMsg(el);
    try{ const d = await getJSON('https://api.themoviedb.org/3/configuration?api_key=' + encodeURIComponent(k)); el.textContent = d && d.images ? 'Saved. Shows will list where to watch in ' + c + '.' : 'TMDB didn\'t accept that key.'; }
    catch(e){ el.textContent = 'TMDB didn\'t accept that key. Use the "API Key" (v3), not the long read access token.'; }
  });
  $('#home-btn').addEventListener('click', goHome);
  $('#theme-btn').addEventListener('click', THEME.next); POP.wire();
  // The visible screen height. On iPhone the browser bars cover part of "100vh", which pushed the top of
  // pop-up cards (and their pictures) off screen, so cards are sized to what is really visible.
  const vv = () => document.documentElement.style.setProperty('--vvh', Math.round((window.visualViewport ? visualViewport.height : innerHeight)) + 'px');
  vv(); window.addEventListener('resize', vv); if (window.visualViewport) visualViewport.addEventListener('resize', vv);
  $('#setup-send').addEventListener('click', SETUP.send);
  $('#setup-use').addEventListener('click', () => { const el = $('#setup-prog'), got = SETUP.apply($('#setup-code').value);
    if (got == null){ el.textContent = 'That doesn\'t look like a setup link. Copy the whole link and try again.'; return; }
    $('#setup-code').value = ''; $('#tmdb-key').value = LS.get('tmdbKey', ''); $('#omdb-key').value = LS.get('omdbKey', ''); $('#tmdb-country').value = LS.get('tmdbCountry', 'US');
    el.textContent = got.length ? 'Done: ' + got.join(' and ') + ' now work on this device.' : 'You already have your own keys, so they were kept.'; renderDetail(); });
  // Keep the show panel pinned just below the header (the header height changes when its tabs wrap).
  const hdr = $('header.top'); const setHdr = () => document.documentElement.style.setProperty('--hdr', hdr.offsetHeight + 'px');
  setHdr(); if (window.ResizeObserver) new ResizeObserver(setHdr).observe(hdr); window.addEventListener('resize', setHdr);
  $('#start-here').addEventListener('click', goHome);
  document.addEventListener('click', e => { const g = e.target.closest('[data-howgo]'); if (g){ e.preventDefault(); howGo(g.dataset.howgo); return; } if (e.target.closest('[data-how]')){ $$('.dd-m').forEach(m => { m.hidden = true; }); $$('.dd-b').forEach(b => b.setAttribute('aria-expanded', 'false')); openHow(); } });
  document.addEventListener('click', e => {
    const tp = e.target.closest('[data-tip]'); if (tp){ TIPS.done(tp.dataset.tip); return; }
    if (e.target.closest('[data-gk]')){ LS.set('gridKey', true); const g = $('#gk'); if (g) g.remove(); return; }
    const qk = e.target.closest('[data-quick]'); if (qk){ QUICK.show(qk.dataset.quick); return; }
    const fv = e.target.closest('[data-fav]'); if (fv){ FAV.toggle(+fv.dataset.fav); return; }
    if (e.target.closest('[data-fav-go]')){ FAV.finish(); return; }
    if (e.target.closest('[data-fav-skip]')){ FAV.skip(); return; }
    if (e.target.closest('[data-fav-open]')){ setTab('tune'); return; }
    if (e.target.closest('[data-fav-clear]')){ FAV.clear(); return; }
  });
  document.addEventListener('input', e => { if (e.target.id === 'fav-q') FAV.update(); });
  TIPS.fill(); CLAMP.start(); POP.check();
  $('#sw-search').addEventListener('click', () => { const q = $('#f-q'); q.scrollIntoView({block: 'center', behavior: 'smooth'}); q.focus({preventScroll: true}); });
  $('#sw-scroll').addEventListener('click', () => { $('.count').scrollIntoView({block: 'start', behavior: 'smooth'}); });
  $('#sw-more').addEventListener('click', e => { const m = $('#sw-ways'), open = m.hidden; m.hidden = !open; e.currentTarget.setAttribute('aria-expanded', open); });
  $('#sw-ways').addEventListener('click', e => { const b = e.target.closest('[data-go]'); if (!b) return;
    if (b.dataset.go === 'tag'){ const q = $('#f-tag'); q.scrollIntoView({block: 'center', behavior: 'smooth'}); q.focus({preventScroll: true}); }
    else setTab(b.dataset.go); });
  $('#top-genre').addEventListener('change', () => { $('#top-sub').value = ''; LS.set('top', {g: $('#top-genre').value, s: ''}); TOP.render(); });
  $('#top-sub').addEventListener('change', TOP.render);
  $('#mine-add').addEventListener('input', renderMineAdd);
  $('#mine-q').addEventListener('input', renderMine);
  $('#v-mine').addEventListener('click', e => {
    if (RESTORE.click(e)){ e.stopPropagation(); return; }
    const re = e.target.closest('[data-rerate]'); if (re){ e.stopPropagation(); MINE_OPEN = +re.dataset.rerate; renderMineAdd(); renderMine(); return; }
    if (e.target.closest('[data-cancel]')){ e.stopPropagation(); MINE_OPEN = null; renderMineAdd(); renderMine(); return; }
    const b = e.target.closest('[data-mr]'); if (!b) return; e.stopPropagation();
    const id = +b.dataset.mr, v = +b.dataset.v; MINE_OPEN = null;
    if (v !== (S.my[id] || 0) || S.myQ[id]) setRating(id, v);
    refreshRatings(id);
  });
  $('#f-clear').addEventListener('click', () => { S.f.q = ''; $('#f-q').value = ''; LS.set('filters', S.f); S.limit = 80; renderList(); $('#f-q').focus(); });
  $('#f-reset').addEventListener('click', () => { if (S.current && window.innerWidth < 740) closeShow(); });
  S.ixMode = LS.get('ixMode', 'cat');
  S.likeSeeds = LS.get('likeSeeds', []);
  const saveSeeds = () => { LS.set('likeSeeds', S.likeSeeds); LIKE.renderTab(); };
  $('#like-q').addEventListener('input', e => LIKE.suggest(e.target.value));
  $('#v-like').addEventListener('click', e => {
    const a = e.target.closest('[data-seed]'); if (a){ const id = +a.dataset.seed; if (!S.likeSeeds.includes(id)) S.likeSeeds.push(id); $('#like-q').value = ''; LIKE.suggest(''); saveSeeds(); return; }
    const r = e.target.closest('[data-unseed]'); if (r){ S.likeSeeds = S.likeSeeds.filter(x => x !== +r.dataset.unseed); saveSeeds(); return; }
    if (e.target.closest('#like-mine')){ S.likeSeeds = Object.entries(S.my).filter(([id, v]) => v >= 8 && S.byId[id]).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([id]) => +id);
      if (!S.likeSeeds.length) $('#like-out').innerHTML = '<p class="note">Rate a few shows 8 or higher first, then try this again.</p>'; else saveSeeds(); return; }
    if (e.target.closest('#like-clear')){ S.likeSeeds = []; saveSeeds(); }
  });
  $('#binge-genre').addEventListener('change', () => { S.bingeLim = 0; BINGE.renderTab(); });
  $('#binge-hide').addEventListener('change', () => { S.bingeLim = 0; BINGE.renderTab(); });
  $('#v-binge').addEventListener('click', e => { if (e.target.closest('#binge-more')){ S.bingeLim = (S.bingeLim || 60) + 60; BINGE.renderTab(); } });
  $('#detailcol').addEventListener('click', e => { const b = e.target.closest('[data-likefrom]'); if (b){ S.likeSeeds = [+b.dataset.likefrom]; LS.set('likeSeeds', S.likeSeeds); setTab('like'); } });
  ['em-year','em-group','em-won'].forEach(id => $('#'+id).addEventListener('change', () => { S.emLimit = 0; EMMY.renderTab(); }));
  $('#em-q').addEventListener('input', () => { S.emLimit = 0; EMMY.renderTab(); });
  $('#v-emmys').addEventListener('click', e => {
    if (e.target.closest('#em-lim')){ S.emLimit = (S.emLimit || 200) + 300; EMMY.renderTab(); return; }
    const o = e.target.closest('[data-open]'); if (o){ setTab('browse'); openShow(+o.dataset.open); }
  });
  $('#detailcol').addEventListener('click', e => {
    if (e.target.closest('#em-more')){ S.emOpen = S.emOpen === S.current ? null : S.current; renderDetail(); const x = $('#emmys-sec'); if (x) x.scrollIntoView({block: 'start'}); }
    if (e.target.closest('#go-emmys')){ const ed = $('details[data-acc="emmys"]'); if (ed) ed.open = true; const x = $('#emmys-sec'); if (x) x.scrollIntoView({behavior: 'smooth', block: 'start'}); }
  });
}
/* Every search box: the keyboard key reads Search, and pressing it runs the search and closes the keyboard.
   If Enter moved on to another box on purpose (Find an Episode's show box), the keyboard stays. */
document.addEventListener('focusin', e => { const t = e.target; if (t && t.matches && t.matches('input[type="search"]:not([enterkeyhint])')) t.setAttribute('enterkeyhint', 'search'); });
document.addEventListener('keydown', e => { const t = e.target; if (e.key !== 'Enter' || e.isComposing || !t || !t.matches || !t.matches('input:not([type="checkbox"]):not([type="radio"])')) return;
  setTimeout(() => { if (document.activeElement === t) t.blur(); }, 0); });
function setTab(t, fresh){
  if (t === 'shows') t = 'browse';
  if (t === 'home') t = 'disc';
  S.tabY[S.tab] = window.scrollY;
  // A show opened from Discover or My Shows goes back there when you close it.
  if (t === 'browse' && S.tab !== 'browse' && !fresh) S.backTab = S.tab; else if (t !== 'browse' || fresh) S.backTab = null;
  S.tab = t; window.scrollTo(0, 0); MENU.mark(t); ATHOME.soon();
  setTimeout(() => { if (typeof TIPS !== 'undefined') TIPS.fill(); }, 0);
  ['disc','browse','wl','top','look','tune','like','find','binge','critics','mine','emmys','data'].forEach(v => { $('#v-'+v).hidden = v !== t; });
  if (t==='disc') DISC.render();
  if (t==='look') LOOK.renderTab();
  if (t==='tune') FAV.renderTab();
  if (t==='find'){ const q = $('#fe-q'); if (q && !q.value && window.innerWidth >= 740) q.focus(); }
  if (t==='wl') WL.render();
  if (t==='browse' && S.current && S.byId[S.current]) WATCH.fill(S.byId[S.current]);
  if (t==='like') LIKE.renderTab(); if (t==='binge') BINGE.renderTab();
  if (t==='emmys') EMMY.renderTab();
  if (t==='top') TOP.render(); if (t==='critics') renderCritics(); if (t==='mine'){ MINE_ORDER = null; MINE_OPEN = null; renderMine(); } if (t==='data') renderData(); if (t==='browse') renderList();
  POP.check();
}
function openShow(id){
  if (!S.current) S.scrollY = window.scrollY;
  S.current = id; renderDetail();
  $$('.card').forEach(c => c.setAttribute('aria-selected', +c.dataset.id===id));
  if (window.innerWidth < 740) window.scrollTo(0, 0); else { const d = $('#detailcol'); if (d){ d.scrollTop = 0;
    // Near the end of a long list the panel can't stay pinned and slides up under the header: scroll back until its top shows.
    const h = $('header'), hb = h ? h.getBoundingClientRect().bottom : 0, top = d.getBoundingClientRect().top;
    if (top < hb + 8) window.scrollBy(0, top - hb - 12); } }
  POP.check();
}

/* ---------- boot ---------- */
let SW_OK = false;
/* ---------- Deep dive: the whole story, the ending, themes and reception (spoilers) ----------
   Pulled from the show's English Wikipedia article (found through Wikidata by IMDb id, else by search)
   the first time it's opened online, then kept in IndexedDB so it works offline. CC BY-SA, credited. */
const DEEP = (function(){
  const W = 'https://en.wikipedia.org/w/api.php?format=json&origin=*&', WD = 'https://www.wikidata.org/w/api.php?format=json&origin=*&';
  const DV = 2; // saved deep dives older than this are fetched again (2.6: full paragraphs, finale articles)
  const GROUPS = [['story', 'The whole story'], ['ending', 'The ending'], ['about', 'What it\'s really about'], ['reception', 'How people took it']];
  async function findTitle(s){
    if (s.imdb){ try{
      const r = await getJSON(WD + 'action=query&list=search&srsearch=haswbstatement:P345=' + encodeURIComponent(s.imdb));
      const q = r.query && r.query.search[0] && r.query.search[0].title;
      if (q){ const e = await getJSON(WD + 'action=wbgetentities&props=sitelinks&sitefilter=enwiki&ids=' + q); const sl = e.entities && e.entities[q] && e.entities[q].sitelinks.enwiki; if (sl) return sl.title; }
    }catch(e){} }
    // Try the usual article names first, skipping disambiguation pages, then a search.
    // Without an IMDb id, a name alone can land on a film, song or another show with the same name, so the
    // article's opening must describe a TV series, and one that mentions the show's start year is preferred.
    const names = [s.y ? s.n + ' (' + s.y + ' TV series)' : null, s.n + ' (TV series)', s.n + ' (American TV series)', s.n + ' (British TV series)', s.n].filter(Boolean);
    const TV = /\btelevision\b|\bTV (series|show|programme|program|special|serial)|\b(web|streaming|animated|anime|documentary|nature|comedy|drama|sketch|reality|mockumentary) (series|serial)\b|\bbroadcast on\b|\baired on\b|\bminiseries\b|\bsitcom\b|\banime\b/i;
    const yearOK = async titles => { titles = titles.filter(t => !/\(/.test(t) || /\((\d{4} )?([\w-]+ )?(TV series|television series|TV programme|miniseries|web series|sitcom)\)$/.test(t)); if (!titles.length) return titles;
      const q = await getJSON(W + 'action=query&prop=extracts&exintro=1&explaintext=1&exlimit=20&redirects=1&titles=' + encodeURIComponent(titles.join('|')));
      const pages = Object.values((q.query && q.query.pages) || {}), ex = t => { const pg = pages.find(x => x.title === t); return (pg && pg.extract) || ''; };
      const tv = titles.filter(t => TV.test(ex(t)));
      return s.y ? tv.filter(t => ex(t).includes(String(s.y))).concat(tv.filter(t => !ex(t).includes(String(s.y)))) : tv; };
    try{ const q = await getJSON(W + 'action=query&prop=pageprops&ppprop=disambiguation&redirects=1&titles=' + encodeURIComponent(names.join('|')));
      const pages = Object.values((q.query && q.query.pages) || {}), map = {}, found = [];
      ((q.query && q.query.normalized) || []).concat((q.query && q.query.redirects) || []).forEach(x => { map[x.from] = x.to; });
      for (const n of names){ let tt = n; while (map[tt]) tt = map[tt]; const pg = pages.find(x => x.title === tt); if (pg && !('missing' in pg) && !(pg.pageprops && 'disambiguation' in pg.pageprops) && !found.includes(pg.title)) found.push(pg.title); }
      const ok = await yearOK(found); if (ok.length) return ok[0];
    }catch(e){}
    const r = await getJSON(W + 'action=query&list=search&srlimit=5&srsearch=' + encodeURIComponent('"' + s.n + '" television series' + (s.y ? ' ' + s.y : '')));
    const key = norm(s.n), hits = ((r.query && r.query.search) || []).map(x => x.title).filter(t => norm(t.replace(/\s*\(.*\)$/, '')) === key);
    const ok = await yearOK(hits); return ok.length ? ok[0] : null;
  }
  function extract(html){
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('sup, .reference, .mw-editsection, table, .navbox, .hatnote, .thumb, figure, style, .mw-empty-elt, .infobox, .sidebar').forEach(n => n.remove());
    const root = doc.querySelector('.mw-parser-output') || doc.body;
    const G = [['story', /^(plot|synopsis|premise|summary|story|storyline|series overview|overview|plot summary|narrative|episodes|seasons|season synopses|series synopsis)/i],
      ['ending', /(finale|ending)/i], ['about', /(theme|analysis|style|interpretation|symbolism|allegor|motif|meaning)/i],
      ['reception', /^(reception|critical (reception|response)|legacy|impact|cultural impact|response)/i]];
    const out = {lead: [], story: [], about: [], ending: [], reception: []};
    let cur = 'lead', top = 'lead';
    for (const el of Array.from(root.children)){
      const h = el.matches('h2,h3,h4') ? el : el.matches('.mw-heading') ? el.querySelector('h2,h3,h4') : null;
      if (h){ const txt = h.textContent.trim(), g = G.find(([, re]) => re.test(txt));
        if (h.tagName === 'H2') top = cur = g ? g[0] : null; else cur = g && g[0] !== 'story' && top ? g[0] : top;
        continue; }
      if (!cur || el.tagName !== 'P') continue;
      const t = el.textContent.replace(/\s+/g, ' ').replace(/\[\d+\]/g, '').trim(); if (t.length < 60) continue;
      out[cur].push(t);
    }
    for (const k of ['reception', 'about']) out[k] = out[k].filter(p => { if (/\b(series finale|final episode|the ending|ending of the series|last episode)\b/i.test(p)){ out.ending.push(p); return false; } return true; });
    const cap = (a, n) => a.slice(0, n);
    return {lead: cap(out.lead, 2), story: cap(out.story, 20), ending: cap(out.ending, 8), about: cap(out.about, 8), reception: cap(out.reception, 5)};
  }
  // Many shows keep their ending in a separate article about the final episode (House: "Everybody Dies").
  // Only an article whose first sentence says it is the series finale of this exact show is used.
  async function findFinale(name){
    const r = await getJSON(W + 'action=query&list=search&srlimit=6&srsearch=' + encodeURIComponent('"series finale" "' + name + '" episode'));
    const cands = ((r.query && r.query.search) || []).map(x => x.title).filter(x => x !== name && !/^(series finale|list of )/i.test(x));
    if (!cands.length) return null;
    const q = await getJSON(W + 'action=query&prop=extracts&exintro=1&explaintext=1&exsentences=2&redirects=1&titles=' + encodeURIComponent(cands.join('|')));
    const pages = Object.values((q.query && q.query.pages) || {});
    const re = new RegExp('\\bseries finale of (the )?[^.;,()"“”]{0,90}?\\b' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w\'’-])', 'i');
    for (const c of cands){ const pg = pages.find(x => x.title === c); if (pg && pg.extract && re.test(pg.extract.split(/\.\s/)[0] + '.')) return c; }
    return null;
  }
  function finalePlot(html){
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('sup, .reference, .mw-editsection, table, .navbox, .hatnote, .thumb, figure, style, .mw-empty-elt, .infobox, .sidebar').forEach(n => n.remove());
    const root = doc.querySelector('.mw-parser-output') || doc.body, out = []; let on = false;
    for (const el of Array.from(root.children)){
      const h = el.matches('h2') ? el : el.matches('.mw-heading2') ? el.querySelector('h2') : null;
      if (h){ on = /^(plot|synopsis|summary|story)/i.test(h.textContent.trim()); continue; }
      if (on && el.tagName === 'P'){ const t = el.textContent.replace(/\s+/g, ' ').replace(/\[\d+\]/g, '').trim(); if (t.length >= 60) out.push(t); }
    }
    return out.slice(0, 10);
  }
  async function fetchOne(s){
    const title = await findTitle(s); if (!title) return {v: DV, t: Date.now(), none: true};
    const p = await getJSON(W + 'action=parse&prop=text&redirects=1&disableeditsection=1&disabletoc=1&page=' + encodeURIComponent(title));
    if (!p.parse) return {v: DV, t: Date.now(), none: true};
    const d = Object.assign({v: DV, t: Date.now(), title: p.parse.title}, extract(p.parse.text['*']));
    if (!/running|development/i.test(s.st || '')){ try{
      const fin = await findFinale(p.parse.title.replace(/\s*\(.*\)$/, ''));
      if (fin){ const fp = await getJSON(W + 'action=parse&prop=text&redirects=1&disableeditsection=1&disabletoc=1&page=' + encodeURIComponent(fin));
        const plot = fp.parse ? finalePlot(fp.parse.text['*']) : [];
        if (plot.length){ d.ending = plot.concat(d.ending || []).slice(0, 12); d.finale = fin; } }
    }catch(e){} }
    return d;
  }
  async function get(s, force){
    if (EGG.is(s.id)) return EGG.deep;
    const k = 'dd:' + s.id, v = await IDB.get(k);
    if (v && !force && (v.v === DV || !navigator.onLine)) return v;
    if (!navigator.onLine) return v || null;
    try{ const d = await fetchOne(s); await IDB.set(k, d); return d; }catch(e){ return v || null; }
  }
  function size(d){ return d ? GROUPS.reduce((a, [k]) => a + (d[k] || []).join(' ').length, 0) : 0; }
  function html(s, d){
    if (!d) return '<p class="muted">' + (navigator.onLine ? 'Couldn\'t load the deep dive right now. Try again in a moment.' : 'Connect to the internet once to load this show\'s deep dive. After that it works offline.') + '</p>';
    const link = d.title ? 'https://en.wikipedia.org/wiki/' + encodeURIComponent(d.title.replace(/ /g, '_')) : '';
    const src = '<p class="dd-src">' + (d.title ? 'From Wikipedia\'s article <a href="' + esc(link) + '" target="_blank" rel="noopener">' + esc(d.title) + '</a>, CC BY-SA 4.0. ' : '') + (d.finale ? 'The ending is from the article <a href="https://en.wikipedia.org/wiki/' + esc(encodeURIComponent(d.finale.replace(/ /g, '_'))) + '" target="_blank" rel="noopener">' + esc(d.finale) + '</a>. ' : '') + 'Saved ' + new Date(d.t).toLocaleDateString() + '.</p>';
    if (d.none || size(d) < 400){
      return '<p class="muted">Not much has been written about this one yet.</p>' + (d.lead && d.lead.length ? '<div class="dd-lead">' + d.lead.map(p => '<p>' + esc(p) + '</p>').join('') + '</div>' : '') + src;
    }
    const sec = GROUPS.filter(([k]) => d[k] && d[k].length).map(([k, label], i) =>
      '<details class="dd-g"' + (i === 0 ? ' open' : '') + '><summary>' + label + ' <small>' + Math.max(1, Math.round(d[k].join(' ').split(' ').length / 220)) + ' min read</small></summary>' + d[k].map(p => '<p>' + esc(p) + '</p>').join('') + '</details>').join('');
    return sec + src;
  }
  async function open(s){
    const el = $('#deep'); if (!el) return;
    el.innerHTML = '<p class="muted">Loading the deep dive…</p>';
    const d = await get(s);
    if (S.current === s.id && $('#deep')) $('#deep').innerHTML = html(s, d) + '<button class="btn small" id="dd-close">Hide spoilers</button>';
  }
  function closedHTML(){ return '<p class="note">The whole story start to finish, how it ends, what it\'s really about, and how critics and fans took it. <b>Contains spoilers.</b></p><button class="btn" id="dd-open">Show spoilers</button>'; }
  async function saveAll(onProgress){
    const todo = []; for (const s of S.shows){ const v = await IDB.get('dd:' + s.id); if (!v || v.v !== DV) todo.push(s); }
    let i = 0, done = 0;
    async function worker(){ while (i < todo.length){ const s = todo[i++]; await get(s); done++; if (done % 10 === 0) onProgress(done, todo.length); } }
    await Promise.all([worker(), worker(), worker()]); return todo.length;
  }
  function leadHTML(s, d){
    const paras = [];
    if (s.sum) paras.push(s.sum + (s.sum.length >= 258 ? '…' : ''));
    if (d && d.lead) d.lead.forEach(p => paras.push(p));
    if (!paras.length) return '<p class="muted">No overview yet.</p>';
    return paras.map(p => '<p>' + esc(p) + '</p>').join('') + (d && d.title ? '<p class="dd-src">More from Wikipedia\'s article <a href="https://en.wikipedia.org/wiki/' + esc(encodeURIComponent(d.title.replace(/ /g, '_'))) + '" target="_blank" rel="noopener">' + esc(d.title) + '</a>, CC BY-SA 4.0.</p>' : '');
  }
  return {open, closedHTML, saveAll, get, html, leadHTML};
})();

/* ---------- Series overview: a pop-out with everything about the show ----------
   All the show card's facts, then two sections: an overview with no spoilers, and the full deep dive
   (story, ending, themes, reception) which asks "Are you sure?" before it opens. */
const OVERVIEW = (function(){
  let sid = null;
  function factsHTML(s){
    const ex = S.extra[s.id] || {}, em = EMMY.sum(s.id), mine = S.my[s.id];
    const rows = [['Rating', fmt(s._score) + (s.r ? ' on TVmaze' : '')], ['Episode average', fmt(s._epavg)], ex.imdb != null ? ['IMDb', fmt(ex.imdb)] : null,
      ex.rt != null ? ['Rotten Tomatoes', ex.rt + '%'] : null, ex.mc != null ? ['Metacritic', ex.mc] : null, mine ? ['Your rating', mine] : null,
      ['Years', years(s)], ['Network', s.net || '–'], ['Seasons', s.s.length + ' · ' + s._neps + ' episodes'], s.rt ? ['Episode length', s.rt + ' min'] : null,
      ['Status', s.st || '–'], ['Category', s.t || '–'], em.n ? ['Emmys', em.w + ' won of ' + em.n + ' nominations'] : null,
      BINGE.score(s) >= 70 ? ['Binge score', '🍿 ' + BINGE.score(s)] : null, s._peak ? ['Best episode', fmt(s._peak)] : null].filter(Boolean);
    return '<dl class="kv ov-kv">' + rows.map(r => '<dt>' + r[0] + '</dt><dd>' + esc(r[1]) + '</dd>').join('') + '</dl>';
  }
  function open(s){
    close(true); sid = s.id;
    const tc = $('#titlecard'); let card = '';
    if (tc){ const c = tc.cloneNode(true); c.id = ''; c.style.width = ''; c.style.margin = ''; card = c.outerHTML; }
    const genres = '<div class="chips">' + s._broad.concat(s._sub).map(g => '<span class="chip">' + esc(g) + '</span>').join('') + '</div>';
    const watch = $('#watch') ? $('#watch').innerHTML : '';
    const ov = document.createElement('div'); ov.id = 'ov'; ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', s.n + ' series overview');
    ov.innerHTML = '<div class="ov-box"><div class="ov-head"><h2>' + esc(s.n) + '</h2><button class="close-x ov-x" id="ov-close" aria-label="Close overview">✕</button></div><div class="ov-body">' +
      card + '<details class="ov-acc" id="ov-safe" open><summary>Series overview <small>no spoilers</small></summary><div class="ov-in" id="ov-safe-in">' + DEEP.leadHTML(s, null) + '</div></details>' +
      '<h3 class="ov-h">Episode ratings by season</h3><div class="gridwrap ov-grid">' + heatGrid(s) + '</div>' + legend() + gridKeyHTML('gk-ov') + '<p class="muted ov-gtip">Tap any block for that episode.</p>' +
      '<details class="ov-acc spoil" id="ov-spoil"><summary>Spoilers <small>the whole story, the ending, what it means</small></summary><div class="ov-in" id="ov-spoil-in"></div></details>' +
      '<div class="ov-confirm" id="ov-confirm" hidden><p><b>Are you sure?</b> This reveals major plot points, including how the show ends.</p><div class="row"><button class="btn" id="ov-no">Not now</button><button class="btn primary" id="ov-yes">Show spoilers</button></div></div>' +
      '<h3 class="ov-h">About the show</h3>' + factsHTML(s) + genres + TAGS.chipsHTML(s).replace('id="tags"', 'id="ov-tags"') +
      (watch ? '<h3 class="ov-h">Where to watch</h3><div class="watch">' + watch + '</div>' : '') +
      '</div></div>';
    document.body.appendChild(ov); document.body.classList.add('ov-on');
    requestAnimationFrame(() => ov.classList.add('in'));
    $('#ov-close').focus({preventScroll: true}); const ob = ov.querySelector('.ov-body'); if (ob) ob.scrollTop = 0;
    DEEP.get(s).then(d => { if (sid === s.id && $('#ov-safe-in')) $('#ov-safe-in').innerHTML = DEEP.leadHTML(s, d); });
  }
  function close(now){
    const ov = $('#ov'); if (!ov) return; sid = null; document.body.classList.remove('ov-on');
    if (now) ov.remove(); else { ov.classList.remove('in'); setTimeout(() => ov.remove(), 220); }
  }
  async function reveal(){
    const s = S.byId[sid]; if (!s) return;
    $('#ov-confirm').hidden = true; const d = $('#ov-spoil'); d.open = true; d.dataset.ok = '1';
    $('#ov-spoil-in').innerHTML = '<p class="muted">Loading…</p>';
    const data = await DEEP.get(s); if (sid === s.id && $('#ov-spoil-in')) $('#ov-spoil-in').innerHTML = DEEP.html(s, data);
  }
  function click(e){
    if (!$('#ov')) return false;
    if (e.target.id === 'ov' || e.target.closest('#ov-close')){ close(); return true; }
    const sum = e.target.closest('#ov-spoil > summary');
    if (sum){ const d = $('#ov-spoil'); if (!d.open && !d.dataset.ok){ e.preventDefault(); $('#ov-confirm').hidden = false; $('#ov-confirm').scrollIntoView({block: 'nearest'}); } return true; }
    if (e.target.id === 'ov-yes'){ reveal(); return true; }
    const eb = e.target.closest('#ov table.heat button[data-s]'); if (eb){ const sn = +eb.dataset.s, en = +eb.dataset.e; close(true); epDetail(sn, en); return true; }
    if (e.target.id === 'ov-no'){ $('#ov-confirm').hidden = true; return true; }
    const tg = e.target.closest('[data-tag]'); if (tg){ close(true); showTag(tg.dataset.tag); return true; }
    return e.target.closest('#ov') ? 'inside' : false;
  }
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#ov')){ e.stopImmediatePropagation(); close(); } }, true);
  return {open, close, click};
})();

/* ---------- Top 25: the best shows in any genre and sub-genre ----------
   Shows need at least 8 rated episodes, so a tiny show with a few high scores can't top the list. */
const TOP = (function(){
  const MIN_EPS = 8;
  const gset = s => s._gs || (s._gs = new Set((s.g || []).concat(s._broad, s._sub, s.t ? [s.t] : [])));
  function counts(filter){ const c = {}; S.shows.forEach(s => { if (filter && !filter(s)) return; gset(s).forEach(g => { c[g] = (c[g] || 0) + 1; }); }); return c; }
  function fill(sel, label, c, keep){
    const opts = Object.entries(c).filter(([, n]) => n >= 3).sort((a, b) => a[0].localeCompare(b[0]));
    sel.innerHTML = '<option value="">' + label + '</option>' + opts.map(([g, n]) => '<option value="' + esc(g) + '">' + esc(g) + ' (' + n + ')</option>').join('');
    sel.value = opts.some(([g]) => g === keep) ? keep : '';
  }
  function render(){
    const gEl = $('#top-genre'), sEl = $('#top-sub');
    const st = LS.get('top', {g: 'Drama', s: ''});
    if (!gEl.options.length) fill(gEl, 'All shows', counts(), st.g);
    const g = gEl.value;
    const sc = g ? counts(s => gset(s).has(g)) : counts(); if (g) delete sc[g];
    fill(sEl, 'Any sub-genre', sc, sEl.options.length ? sEl.value : st.s);
    const sub = sEl.value; LS.set('top', {g, s: sub});
    const list = S.shows.filter(s => s._nr >= MIN_EPS && s._score && (!g || gset(s).has(g)) && (!sub || gset(s).has(sub)))
      .sort((a, b) => b._score - a._score || b._nr - a._nr).slice(0, 25);
    $('#top-title').textContent = 'Top ' + (list.length < 25 ? list.length : 25) + ' ' + [sub, g].filter(Boolean).join(' ').trim() + (g || sub ? ' shows' : 'shows overall');
    $('#top-list').innerHTML = list.length ? list.map((s, i) => '<button class="like-row top-row" data-open="' + s.id + '"><span class="lr-n">' + (i + 1) + '</span>' + badge(s._score) +
      '<span class="lr-t">' + WL.tag(s.id) + '<b>' + esc(s.n) + '</b> <small>' + esc([years(s), s.net].filter(Boolean).join(' · ')) + '</small>' + (BINGE.score(s) >= 70 ? ' <span class="binge-tag">🍿</span>' : '') +
      '<span class="lr-why">' + esc((s.g || []).slice(0, 3).join(', ')) + ' · ' + s._nr + ' rated episodes · best ' + fmt(s._peak) + '</span></span></button>').join('')
      : '<div class="empty">No shows with at least ' + MIN_EPS + ' rated episodes match. Try another sub-genre.</div>';
  }
  return {render};
})();

/* ---------- Share the app: the iPhone/iPad share sheet, or copy the link ---------- */
const APP_URL = 'https://drz100.github.io/show-grid/';
/* Every share opens this sheet: the link in a box, a big Copy button, the phone's share menu, Text and Email.
   Each button works on its own tap, so Brave and Safari never block it (the old automatic share could be refused silently). */
function copyText(t, input){
  const fallback = () => { try{ if (input){ input.focus(); input.select(); input.setSelectionRange(0, 99999); } return document.execCommand('copy'); }catch(e){ return false; } };
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(t).then(() => true, () => fallback());
  return Promise.resolve(fallback());
}
function linkSheet(o){
  const el = $('#wl-sheet'), tt = $('#toast'); if (tt) tt.className = '';
  const body = (o.text ? o.text + ' ' : '') + o.url;
  el.innerHTML = '<div class="sheet-back" data-wlclose></div><div class="sheet wl-sh ls-sh" role="dialog" aria-modal="true"><h3>' + esc(o.title) + '</h3>' +
    (o.note ? '<p class="note">' + o.note + '</p>' : '') +
    '<input class="ls-url" id="ls-url" readonly value="' + esc(o.url) + '" aria-label="Link" onfocus="this.select()">' +
    '<div class="wl-opts"><button class="wl-opt wl-all" id="ls-copy">📋 Copy Link</button>' +
    (navigator.share ? '<button class="wl-opt" id="ls-share">Share…</button>' : '') +
    '<div class="ls-row"><a class="wl-opt" href="sms:?&body=' + encodeURIComponent(body) + '">💬 Text It</a><a class="wl-opt" href="mailto:?subject=' + encodeURIComponent(o.title) + '&body=' + encodeURIComponent(body) + '">✉️ Email It</a></div>' +
    '<p class="ls-st" id="ls-st" aria-live="polite"></p><button class="wl-opt wl-cancel" data-wlclose>Done</button></div></div>';
  el.hidden = false; document.body.classList.add('noscroll');
  $('#ls-copy').addEventListener('click', () => { const i = $('#ls-url'); copyText(i.value, i).then(ok => { $('#ls-st').textContent = ok ? 'Copied! Paste it into a text or email.' : 'The link is selected. Tap and hold it, then choose Copy.'; if (!ok){ i.focus(); i.select(); } }); });
  const sh = $('#ls-share'); if (sh) sh.addEventListener('click', () => { navigator.share({title: o.title, text: o.text || '', url: $('#ls-url').value}).catch(e => { if (!e || e.name !== 'AbortError') $('#ls-st').textContent = 'This browser blocked the share menu. Use Copy Link instead.'; }); });
  return {set: (u, note) => { const i = $('#ls-url'); if (!i) return; i.value = u; el.querySelectorAll('a.wl-opt').forEach(a => { const b = encodeURIComponent((o.text ? o.text + ' ' : '') + u); a.href = a.href.startsWith('sms') ? 'sms:?&body=' + b : 'mailto:?subject=' + encodeURIComponent(o.title) + '&body=' + b; }); if (note){ const st = $('#ls-st'); st.textContent = note; } }};
}
function shareApp(){
  linkSheet({title: 'Share Season Grid', text: 'Every TV show\'s episodes rated, season by season, at a glance.', url: APP_URL, note: 'Send this link to friends and family. On iPhone they can open it and use Add to Home Screen.'});
}
document.addEventListener('click', e => { if (e.target.closest('[data-share]')){ e.preventDefault(); shareApp(); } });
// 🦄 The Easter egg reveal.
document.addEventListener('click', e => { if (!e.target.closest('[data-egg]')) return; e.preventDefault(); e.stopPropagation();
  const el = $('#wl-sheet'); el.innerHTML = '<div class="sheet-back" data-wlclose></div><div class="sheet wl-sh egg-sh" role="dialog" aria-modal="true"><div class="egg-big">🦄</div><h3>Easter egg!</h3>' +
    '<p>Unicorn – The Band isn\'t a real TV show (yet). <b>Unicorn is a real band</b>: a six-piece cover band from Minneapolis playing rock, pop, funk, soul and dance hits at clubs, weddings, casinos and fairs across Minnesota, Wisconsin and Iowa.</p>' +
    '<p>Henry, Rick, Tim, Ben, Chris and Eric have never found a magic horn. As far as we know.</p>' +
    '<div class="wl-opts"><a class="wl-opt wl-all" href="' + EGG.site + '" target="_blank" rel="noopener">Visit theunicornband.com ›</a><button class="wl-opt wl-cancel" data-wlclose>Back to the Show</button></div></div>';
  el.hidden = false; document.body.classList.add('noscroll'); }, true);

/* ---------- Intro screen ----------
   Shows on every launch: the logo over a slow crossfade of show pictures this device has already
   saved (so it works offline), or an animated episode grid when there are none yet. Goes away after
   about 1.8 seconds or on a tap. The first time, three welcome cards follow, with Skip. */
// Intro pictures picked by hand: scene shots with no titles, logos or other text, shown whole.
// The service worker saves them when the app installs, so the intro has them offline and with no key.
// Each: [full-resolution picture, where its subject sits across the width in %]. Fills the screen; the
// subject point was checked by eye on iPhone and iPad (upright and sideways) so faces stay in frame.
const INTRO_PICS = [["https://static.tvmaze.com/uploads/images/original_untouched/222/556458.jpg", 55, "Firefly"], ["https://static.tvmaze.com/uploads/images/original_untouched/254/635447.jpg", 62, "Band of Brothers"], ["https://static.tvmaze.com/uploads/images/original_untouched/404/1011869.jpg", 42, "Blue Planet II"], ["https://static.tvmaze.com/uploads/images/original_untouched/213/533549.jpg", 8, "Game of Thrones"], ["https://static.tvmaze.com/uploads/images/original_untouched/223/558110.jpg", 50, "Stargate SG-1"], ["https://static.tvmaze.com/uploads/images/original_untouched/223/558001.jpg", 62, "Gravity Falls"], ["https://static.tvmaze.com/uploads/images/original_untouched/223/558634.jpg", 70, "Planet Earth"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/549382.jpg", 58, "Avatar: The Last Airbender"], ["https://static.tvmaze.com/uploads/images/original_untouched/405/1013249.jpg", 53, "Better Call Saul"], ["https://static.tvmaze.com/uploads/images/original_untouched/280/701367.jpg", 76, "The Mandalorian"], ["https://static.tvmaze.com/uploads/images/original_untouched/442/1107101.jpg", 45, "Arcane"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/547904.jpg", 57, "Breaking Bad"], ["https://static.tvmaze.com/uploads/images/original_untouched/410/1025702.jpg", 55, "Stranger Things"], ["https://static.tvmaze.com/uploads/images/original_untouched/271/678653.jpg", 48, "The Office"], ["https://static.tvmaze.com/uploads/images/original_untouched/443/1108600.jpg", 62, "The Last of Us"], ["https://static.tvmaze.com/uploads/images/original_untouched/397/992687.jpg", 47, "Severance"], ["https://static.tvmaze.com/uploads/images/original_untouched/265/663172.jpg", 72, "Ted Lasso"], ["https://static.tvmaze.com/uploads/images/original_untouched/570/1425945.jpg", 74, "Twin Peaks"], ["https://static.tvmaze.com/uploads/images/original_untouched/522/1306902.jpg", 56, "Nathan for You"], ["https://static.tvmaze.com/uploads/images/original_untouched/241/603287.jpg", 77, "Detectorists"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/547866.jpg", 50, "Dark"], ["https://static.tvmaze.com/uploads/images/original_untouched/72/180303.jpg", 70, "Halt and Catch Fire"], ["https://static.tvmaze.com/uploads/images/original_untouched/414/1037105.jpg", 48, "What We Do in the Shadows"], ["https://static.tvmaze.com/uploads/images/original_untouched/221/554953.jpg", 50, "Person of Interest"], ["https://static.tvmaze.com/uploads/images/original_untouched/165/414272.jpg", 50, "True Detective"], ["https://static.tvmaze.com/uploads/images/original_untouched/93/233122.jpg", 50, "Homeland"], ["https://static.tvmaze.com/uploads/images/original_untouched/222/557339.jpg", 50, "Grimm"], ["https://static.tvmaze.com/uploads/images/original_untouched/179/448440.jpg", 50, "Gotham"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/549688.jpg", 95, "Lost Girl"], ["https://static.tvmaze.com/uploads/images/original_untouched/72/180099.jpg", 21, "The Flash"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/549625.jpg", 50, "Penny Dreadful"], ["https://static.tvmaze.com/uploads/images/original_untouched/5/12567.jpg", 63, "Supernatural"], ["https://static.tvmaze.com/uploads/images/original_untouched/15/39650.jpg", 50, "Hawaii Five-0"], ["https://static.tvmaze.com/uploads/images/original_untouched/93/233095.jpg", 50, "Vikings"], ["https://static.tvmaze.com/uploads/images/original_untouched/16/42123.jpg", 50, "Marvel's Agents of S.H.I.E.L.D."], ["https://static.tvmaze.com/uploads/images/original_untouched/513/1283947.jpg", 43, "Family Guy"], ["https://static.tvmaze.com/uploads/images/original_untouched/218/547361.jpg", 50, "Law & Order: Special Victims Unit"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/547532.jpg", 30, "Outlander"], ["https://static.tvmaze.com/uploads/images/original_untouched/78/197239.jpg", 50, "Chicago P.D."], ["https://static.tvmaze.com/uploads/images/original_untouched/260/652279.jpg", 50, "Rick and Morty"], ["https://static.tvmaze.com/uploads/images/original_untouched/191/478677.jpg", 62, "NCIS"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/549268.jpg", 50, "Orphan Black"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/549255.jpg", 50, "The Vampire Diaries"], ["https://static.tvmaze.com/uploads/images/original_untouched/225/564458.jpg", 50, "Utopia"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/549171.jpg", 50, "Bones"], ["https://static.tvmaze.com/uploads/images/original_untouched/4/12070.jpg", 50, "The Big Bang Theory"], ["https://static.tvmaze.com/uploads/images/original_untouched/218/547162.jpg", 50, "Grey's Anatomy"], ["https://static.tvmaze.com/uploads/images/original_untouched/222/557410.jpg", 50, "Castle"], ["https://static.tvmaze.com/uploads/images/original_untouched/218/547199.jpg", 50, "NCIS: Los Angeles"], ["https://static.tvmaze.com/uploads/images/original_untouched/4/12059.jpg", 65, "The Walking Dead"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/548085.jpg", 50, "The Night Manager"], ["https://static.tvmaze.com/uploads/images/original_untouched/78/195147.jpg", 50, "Criminal Minds"], ["https://static.tvmaze.com/uploads/images/original_untouched/218/547446.jpg", 50, "The Simpsons"], ["https://static.tvmaze.com/uploads/images/original_untouched/218/547383.jpg", 62, "Blue Bloods"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/549518.jpg", 50, "The Good Wife"], ["https://static.tvmaze.com/uploads/images/original_untouched/245/614314.jpg", 50, "Taboo"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/549687.jpg", 50, "Justified"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/547584.jpg", 50, "The Boys"], ["https://static.tvmaze.com/uploads/images/original_untouched/218/547178.jpg", 14, "The Witcher"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/549567.jpg", 50, "Once Upon a Time"], ["https://static.tvmaze.com/uploads/images/original_untouched/228/570179.jpg", 50, "King of the Hill"], ["https://static.tvmaze.com/uploads/images/original_untouched/220/550748.jpg", 62, "The Mentalist"], ["https://static.tvmaze.com/uploads/images/original_untouched/388/972279.jpg", 16, "The Gilded Age"], ["https://static.tvmaze.com/uploads/images/original_untouched/220/550800.jpg", 12, "Lost"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/547714.jpg", 50, "Elementary"], ["https://static.tvmaze.com/uploads/images/original_untouched/222/556823.jpg", 50, "Heroes"], ["https://static.tvmaze.com/uploads/images/original_untouched/218/547148.jpg", 50, "Silicon Valley"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/547615.jpg", 50, "Ray Donovan"], ["https://static.tvmaze.com/uploads/images/original_untouched/90/225482.jpg", 50, "The Americans"], ["https://static.tvmaze.com/uploads/images/original_untouched/223/558585.jpg", 50, "Fringe"], ["https://static.tvmaze.com/uploads/images/original_untouched/222/556949.jpg", 50, "Dexter"], ["https://static.tvmaze.com/uploads/images/original_untouched/222/556204.jpg", 50, "Battlestar Galactica"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/547612.jpg", 50, "Suits"], ["https://static.tvmaze.com/uploads/images/original_untouched/389/973557.jpg", 50, "Foundation"], ["https://static.tvmaze.com/uploads/images/original_untouched/16/40297.jpg", 50, "House of Cards"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/549552.jpg", 38, "The Legend of Korra"], ["https://static.tvmaze.com/uploads/images/original_untouched/460/1151688.jpg", 50, "Silo"], ["https://static.tvmaze.com/uploads/images/original_untouched/225/563373.jpg", 50, "Kingdom"], ["https://static.tvmaze.com/uploads/images/original_untouched/222/557022.jpg", 50, "Rectify"], ["https://static.tvmaze.com/uploads/images/original_untouched/221/554785.jpg", 50, "Downton Abbey"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/547515.jpg", 50, "Peaky Blinders"], ["https://static.tvmaze.com/uploads/images/original_untouched/223/557657.jpg", 20, "Adventure Time"], ["https://static.tvmaze.com/uploads/images/original_untouched/218/547155.jpg", 50, "Power"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/547644.jpg", 50, "Black Mirror"], ["https://static.tvmaze.com/uploads/images/original_untouched/317/794819.jpg", 50, "Loki"], ["https://static.tvmaze.com/uploads/images/original_untouched/223/557682.jpg", 50, "Community"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/549284.jpg", 42, "The Fall"], ["https://static.tvmaze.com/uploads/images/original_untouched/223/557729.jpg", 50, "Arrested Development"], ["https://static.tvmaze.com/uploads/images/original_untouched/222/556919.jpg", 20, "White Collar"], ["https://static.tvmaze.com/uploads/images/original_untouched/16/40956.jpg", 50, "It's Always Sunny in Philadelphia"], ["https://static.tvmaze.com/uploads/images/original_untouched/222/556171.jpg", 50, "Line of Duty"], ["https://static.tvmaze.com/uploads/images/original_untouched/5/14650.jpg", 50, "Mad Men"], ["https://static.tvmaze.com/uploads/images/original_untouched/222/557073.jpg", 50, "Call the Midwife"], ["https://static.tvmaze.com/uploads/images/original_untouched/225/563290.jpg", 50, "Angel"], ["https://static.tvmaze.com/uploads/images/original_untouched/223/558726.jpg", 50, "Farscape"], ["https://static.tvmaze.com/uploads/images/original_untouched/222/555002.jpg", 50, "The X-Files"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/548045.jpg", 50, "Friends"], ["https://static.tvmaze.com/uploads/images/original_untouched/223/557811.jpg", 50, "Smallville"], ["https://static.tvmaze.com/uploads/images/original_untouched/219/547752.jpg", 42, "Veronica Mars"], ["https://static.tvmaze.com/uploads/images/original_untouched/223/558689.jpg", 50, "Babylon 5"]];
const SPLASH = (function(){
  const el = () => $('#splash');
  let gone = false, timer = null, relabel = () => {};
  // About 100 hand-checked, text-free pictures take turns: every fresh open starts with the next one in a
  // shuffled order, so all of them come round before any repeats. Only the next dozen are kept on the device.
  const KEEP = 12;
  function order(){
    const urls = INTRO_PICS.map(p => p[0]);
    let o = LS.get('introOrder', []).filter(u => urls.includes(u));
    const add = urls.filter(u => !o.includes(u));
    for (let i = add.length - 1; i > 0; i--){ const j = Math.floor(Math.random() * (i + 1)); [add[i], add[j]] = [add[j], add[i]]; }
    o = o.concat(add); LS.set('introOrder', o); return o;
  }
  const upcoming = () => { const o = order(), at = (LS.get('introAt', 0) || 0) % o.length; return o.slice(at).concat(o.slice(0, at)); };
  async function pictures(){
    const by = {}; INTRO_PICS.forEach(([u, x, n]) => { by[u] = {u, x, n}; });
    let cached = new Set();
    try{ if (window.caches){ const c = await caches.open('sg-img'); cached = new Set((await c.keys()).map(r => r.url)); } }catch(e){}
    const o = order(), next = upcoming();
    // The next picture in turn that this device can show: saved here, or any one while online.
    let ok = next.filter(u => cached.has(u)); if (navigator.onLine) ok = [next[0]].concat(ok.filter(u => u !== next[0]));
    if (!ok.length) return [];
    LS.set('introAt', (o.indexOf(ok[0]) + 1) % o.length);
    return ok.slice(0, KEEP).map(u => by[u]);
  }
  const load = ({u, x, n}) => new Promise(res => { const im = new Image(); im.alt = ''; im.dataset.n = n || ''; im.style.objectPosition = x + '% 40%';
    // Quality floor: a picture smaller than 1920 x 1080 is never shown.
    im.onload = () => (im.naturalWidth < 1920 || im.naturalHeight < 1080) ? res(null) : (im.decode ? im.decode().catch(() => {}) : Promise.resolve()).then(() => res(im)); im.onerror = () => res(null); im.src = u; setTimeout(() => res(null), 15000); });
  async function start(){
    const s = el(); if (!s) return;
    if (/nosplash/.test(location.search)){ s.remove(); return; }
    // The intro stays until Start is tapped (or Enter is pressed); the pictures keep cycling meanwhile.
    const btn = $('#sp-start'); btn.addEventListener('click', done);
    document.addEventListener('keydown', key);
    const pics = await pictures(); if (!pics.length || gone) return;
    const bg = s.querySelector('.sp-bg'), shown = [];
    // Show each picture only once it has fully loaded, so nothing ever appears half drawn.
    // The show's name sits in the top corner, clear of faces and the title, and crossfades with its picture.
    // Tapping the name leaves the intro and opens that show's card.
    const caps = [0, 1].map(() => { const c = document.createElement('button'); c.type = 'button'; c.className = 'sp-cap'; c.tabIndex = -1; s.appendChild(c);
      c.addEventListener('click', e => { e.stopPropagation(); const sh = showNamed(c.dataset.n); if (!sh || !c.classList.contains('on')) return; done(); setTab('browse'); openShow(sh.id); }); return c; }); let ci = 0;
    const label = (b2, n) => { const sh = showNamed(n); b2.dataset.n = n || '';
      b2.innerHTML = n ? '<b>' + esc(sh ? sh.n : n) + '</b>' + '' + '<i aria-hidden="true">›</i>' : '';
      b2.setAttribute('aria-label', 'Open ' + (sh ? sh.n : n)); b2.tabIndex = 0; };
    relabel = () => caps.forEach(c => { if (c.dataset.n) label(c, c.dataset.n); });
    const caption = n => { const a = caps[ci], b2 = caps[1 - ci]; label(b2, n);
      a.classList.remove('on'); a.tabIndex = -1; if (n) b2.classList.add('on'); ci = 1 - ci; };
    // Each picture sits in its own full-screen frame, which is what crossfades.
    const frame = im => { if (!im) return null; const d = document.createElement('div'); d.className = ''; d.dataset.n = im.dataset.n;
      im.classList.add('sp-main'); d.appendChild(im); d.decode = () => im.decode ? im.decode() : Promise.resolve(); return d; };
    const add = im0 => { const im = frame(im0); if (!im || gone) return; bg.appendChild(im); shown.push(im); if (shown.length === 1){ s.classList.add('has-pics'); requestAnimationFrame(() => requestAnimationFrame(() => { im.classList.add('top'); caption(im.dataset.n); })); } };
    add(await load(pics[0]));
    (async () => { for (const p of pics.slice(1)){ if (gone) return; add(await load(p)); } })();
    let at = 0;
    // True crossfade: the current picture stays fully visible underneath while the next one (already decoded) fades in on top.
    // The next switch is only scheduled once that fade has finished, so a fade is never cut short.
    const HOLD = 2600, FADE = 1200;
    const step = async () => {
      if (gone) return;
      if (shown.length < 2){ timer = setTimeout(step, 600); return; }
      const prev = shown[at], nx = (at + 1) % shown.length, im = shown[nx];
      try{ if (im.decode) await im.decode(); }catch(e){}
      if (gone) return;
      im.className = ''; void im.offsetWidth;
      prev.classList.replace('top', 'under');
      im.classList.add('top'); caption(im.dataset.n); at = nx;
      timer = setTimeout(() => { prev.classList.remove('under'); timer = setTimeout(step, HOLD); }, FADE + 100);
    };
    timer = setTimeout(step, HOLD);
  }
  function key(e){ if (e.target && e.target.classList && e.target.classList.contains('sp-cap')) return; if (e.key === 'Enter' || e.key === ' ' || e.key === 'Escape'){ e.preventDefault(); done(); } }
  const nm = t => (t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  // The show's category for the intro label: Animation or Documentary, else a named kind like Crime Drama or Sitcom, else its main genre.
  const catOf = s => (s.t && !/^(Scripted|Reality|Talk Show)$/.test(s.t) ? s.t : '') || (s._sub || []).find(x => / Drama$|Dramedy|Sitcom/.test(x)) || (s._broad || [])[0] || (s.g || [])[0] || '';
  function showNamed(n){ if (!n || !S.shows) return null; const k = nm(n); const by = f => S.shows.filter(f).sort((a, b) => (b.w || 0) - (a.w || 0))[0]; return by(s => nm(s.n) === k) || by(s => nm(s.n).startsWith(k + ' ')) || null; }
  // The top show on your watchlist, with where it streams (from this device's saved copy, refreshed when online).
  async function upNext(){
    const s = el(), s0 = WL.top(); if (!s || gone || !s0) return;
    const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'sp-next'; btn.id = 'sp-next';
    const fill = v => { const p = v && ((v.sub && v.sub[0]) || (v.free && v.free[0])); btn.innerHTML = '<small>Next to Watch</small><b>' + esc(s0.n) + '</b>' + (p ? '<span>on ' + esc(p[0]) + '</span>' : ''); };
    fill(await IDB.get('wp:' + s0.id)); s.querySelector('.sp-c').appendChild(btn);
    btn.addEventListener('click', e => { e.stopPropagation(); done(); setTab('browse'); openShow(s0.id); });
    if (navigator.onLine && WATCH.key()) WATCH.load(s0).then(v => { if (!gone) fill(v); }).catch(() => {});
  }
  function done(){
    if (gone) return; gone = true; clearTimeout(timer); document.removeEventListener('keydown', key);
    const s = el(); if (s){ s.classList.add('out'); setTimeout(() => s.remove(), 350); }
    if (!LS.get('welcomed', false)) welcome();
  }
  const CARDS = [
    ['Find your next show', 'Tell Season Grid a few shows you loved and Home picks what to watch next, with the reason for each pick.'],
    ['Every season at a glance', 'Each show gets a color grid of every episode\'s rating. Green is great, red is rough, so you can see when a show peaks or falls off.'],
    ['Four tabs, that\'s it', 'Home for what to watch next, Discover for Top 25, Binge-Worthy and more ways to browse, My Shows for your watchlist and ratings, and Search for any show or episode. Settings and sync are behind the ⚙.'],
  ];
  function welcome(){
    const w = document.createElement('div'); w.id = 'welcome'; w.setAttribute('role', 'dialog'); w.setAttribute('aria-label', 'Welcome to Season Grid');
    w.innerHTML = '<div class="wl-box"><div class="wl-cards">' + CARDS.map(([h, p], i) => '<section class="wl-card"><div class="wl-art">' + gridArt(i) + '</div><h2>' + h + '</h2><p>' + p + '</p></section>').join('') + '</div>' +
      '<div class="wl-dots">' + CARDS.map((_, i) => '<i' + (i ? '' : ' class="on"') + '></i>').join('') + '</div>' +
      '<div class="wl-btns"><button type="button" class="btn" id="wc-skip">Skip</button><button type="button" class="btn primary" id="wc-next">Next</button></div></div>';
    document.body.appendChild(w);
    const track = w.querySelector('.wl-cards'), dots = w.querySelectorAll('.wl-dots i');
    // The welcome buttons have their own ids (wc-): the Watchlist page also has a #wl-next, which used to catch the Next tap.
    const next = w.querySelector('#wc-next'); let cur = 0;
    const at = () => Math.max(0, Math.min(CARDS.length - 1, Math.round(track.scrollLeft / (track.clientWidth || 1))));
    const sync = () => { cur = at(); dots.forEach((d, k) => d.classList.toggle('on', k === cur)); next.textContent = cur === CARDS.length - 1 ? 'Start' : 'Next'; };
    track.addEventListener('scroll', () => requestAnimationFrame(sync));
    const close = () => { LS.set('welcomed', true); w.remove(); };
    w.querySelector('#wc-skip').onclick = close;
    next.onclick = () => { const i = Math.max(cur, at()); if (i >= CARDS.length - 1){ close(); return; }
      const x = (i + 1) * track.clientWidth; try{ track.scrollTo({left: x, behavior: 'smooth'}); }catch(e){ track.scrollLeft = x; }
      cur = i + 1; dots.forEach((d, k) => d.classList.toggle('on', k === cur)); next.textContent = cur === CARDS.length - 1 ? 'Start' : 'Next';
      setTimeout(() => { if (Math.abs(track.scrollLeft - x) > 4) track.scrollLeft = x; }, 450); };
  }
  function gridArt(seed){
    const cols = ['#0e6b2f', '#2e9e48', '#86c95a', '#f2c94c', '#f2994a', '#e05252'];
    let h = ''; for (let r = 0; r < 4; r++){ for (let c = 0; c < 7; c++){ const v = Math.abs(Math.sin((r + 1) * (c + 3) * (seed + 2))) ; h += '<b style="background:' + cols[Math.min(5, Math.floor(v * v * 6))] + '"></b>'; } }
    return '<div class="wl-grid">' + h + '</div>';
  }
  // Save title pictures of top shows ahead of time (while online) so the intro always has pictures, even offline.
  // Save intro pictures ahead of time (while online) so the intro always has them, even offline.
  // They are TMDB scene stills marked as having no text (no titles or logos), in wide 16:9 shape,
  // and the intro shows each one whole so nothing gets cut off.
  async function warm(){
    if (!navigator.onLine || !window.caches) return;
    try{
      const c = await caches.open('sg-img'), have = new Set((await c.keys()).map(r => r.url));
      // Keep only the next dozen intro pictures on the device (a few MB), and make room by dropping ones already shown.
      const want = new Set(upcoming().slice(0, KEEP)), mine = new Set(INTRO_PICS.map(p => p[0]));
      for (const u of have){ if (mine.has(u) && !want.has(u)) await c.delete(u); }
      for (const u of want){ if (!have.has(u) && navigator.onLine){ const r = await fetch(u, {mode: 'no-cors'}).catch(() => null); if (r) await c.put(u, r); } }
      if (!WATCH.key()) return;
      let list = LS.get('intro', []), count = list.filter(([, u]) => have.has(u)).length;
      const ids = new Set(list.map(x => x[0])), tried = new Set(LS.get('introTried', []));
      const pool = S.shows.filter(s => !ids.has(s.id) && !tried.has(s.id) && s._score >= 8).sort((a, b) => b._score - a._score).slice(0, 40);
      for (const s of pool){
        if (count >= 16 || !navigator.onLine) break;
        tried.add(s.id); LS.set('introTried', Array.from(tried).slice(-300));
        const id = await WATCH.tmdbId(s).catch(() => null); if (!id) continue;
        const d = await WATCH.tmdb('/tv/' + id + '/images?include_image_language=null').catch(() => null);
        const b = ((d && d.backdrops) || []).filter(x => x.iso_639_1 == null && x.width >= 1280 && Math.abs(x.aspect_ratio - 16 / 9) < 0.05)
          .sort((x, y) => (y.vote_count || 0) - (x.vote_count || 0) || (y.vote_average || 0) - (x.vote_average || 0))[0];
        if (!b) continue;
        const u = 'https://image.tmdb.org/t/p/w1280' + b.file_path;
        if (!have.has(u)){ const r = await fetch(u, {mode: 'no-cors'}).catch(() => null); if (!r) continue; await c.put(u, r); }
        list = LS.get('intro', []).filter(x => x[0] !== s.id); list.push([s.id, u]); LS.set('intro', list.slice(-40)); count++;
        await new Promise(r => setTimeout(r, 300));
      }
    }catch(e){}
  }
  return {relabel: () => relabel(), start, warm, upNext};
})();

/* ---------- Setup links: share your TMDB and OMDb keys with people you choose ----------
   The keys travel inside the link itself (after the #, which is never sent to any server) and are saved on
   the other person's device. Nothing goes into the app's public code. */
const SETUP = (function(){
  const enc = o => btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/=+$/, '');
  const dec = s => { try{ return JSON.parse(decodeURIComponent(escape(atob(s.replace(/\s/g, ''))))); }catch(e){ return null; } };
  function link(){
    const o = {}; const t = LS.get('tmdbKey', ''), m = LS.get('omdbKey', '');
    if (t) o.t = t; if (m) o.o = m; if (t) o.c = LS.get('tmdbCountry', 'US');
    return (o.t || o.o) ? location.origin + location.pathname + '#setup=' + enc(o) : '';
  }
  // Saves keys from a link or pasted code. Keys someone already added themselves are kept.
  function apply(text){
    const m = String(text || '').match(/setup=([A-Za-z0-9+\/_-]+)/) || String(text || '').trim().match(/^([A-Za-z0-9+\/]{16,})$/);
    const o = m && dec(m[1]); if (!o || !(o.t || o.o)) return null;
    const got = [];
    if (o.t && !LS.get('tmdbKey', '')){ LS.set('tmdbKey', o.t); if (o.c) LS.set('tmdbCountry', o.c); got.push('Where to watch'); }
    if (o.o && !LS.get('omdbKey', '')){ LS.set('omdbKey', o.o); got.push('critic scores'); }
    return got;
  }
  function fromURL(){
    if (!/[#&]setup=/.test(location.hash)) return;
    const got = apply(location.hash); history.replaceState(null, '', location.pathname + location.search);
    setTimeout(() => toast(got == null ? 'That setup link didn\'t work. Ask for a new one.' : got.length ? 'Set up: ' + got.join(' and ') + ' now work on this device.' : 'You already have your own keys, so they were kept.'), 4200);
  }
  async function send(){
    const u = link(), el = $('#setup-prog');
    if (!u){ el.textContent = 'Add your TMDB or OMDb key above first.'; return; }
    const text = 'Season Grid setup link. Open it in the app (or paste it in Data & Keys (⚙ menu)) to turn on Where to watch and critic scores.';
    el.textContent = ''; linkSheet({title: 'Season Grid setup', text, url: u, note: 'Only send this to people you trust: it carries your keys.'});
  }
  return {fromURL, apply, send};
})();

/* ---------- Getting started: one-time tips, the grid key, quick picks and "pick 3 favorites" ---------- */
// Only one tip per app open, whether it's an inline tip or a pop-up card. The first one shown claims the slot.
let TIP_ONE = null;
const TIPS = (function(){
  const T = {ov: 'Tap <b>Series overview</b> for the story, how it ends (behind a spoiler warning) and everything about the show in one place.',
    top: 'Pick a genre, then a sub-genre to narrow it, like Drama and Crime. Tap any show to open it.',
    mine: 'Rate shows you\'ve seen. Your ratings power <b>Like this</b>, <b>Critics</b> and the predicted score on each show.'};
  const seen = k => LS.get('tip_' + k, false) || LS.get('tipsOff', false);
  function html(k){ if (seen(k) || (TIP_ONE && TIP_ONE !== k)) return ''; TIP_ONE = k; return '<div class="tip" data-tipbox="' + k + '"><span aria-hidden="true">💡</span><p>' + T[k] + '</p><button class="btn small" data-tip="' + k + '">Got it</button></div>'; }
  // A slot is filled only when its page is on screen, so a hidden page never uses up this open's one tip.
  function fill(){ $$('.tip-slot').forEach(el => { const v = el.closest('.view'); if (v && v.hidden){ if (!el.querySelector('.tip')) el.innerHTML = ''; return; } el.innerHTML = html(el.dataset.slot); }); }
  function done(k){ LS.set('tip_' + k, true); $$('[data-tipbox="' + k + '"]').forEach(e => e.remove()); }
  return {html, fill, done};
})();
// Pop-up tips: a short card about an easy-to-miss feature. At most one per visit, each shown once ever.
const POP = (function(){
  const n = () => Object.keys(S.my).filter(id => S.byId[id]).length;
  const T = {
    critics: {h: '🎬 Critics Who Agree With You', p: 'Find critics who liked and disliked the same shows you did. The shows they love that you haven\'t seen are strong picks for you.', when: () => n() >= 3 && S.tab !== 'critics', go: () => setTab('critics')},
    react: {h: '❤️ 👍 👎 No number needed', p: 'Just tap Loved It, Liked It or Didn\'t Like It on any show you have seen. Every tap makes your picks smarter.', when: () => S.current && n() < 3 && $('.detail .react'), go: () => { const r = $('.detail .react'); if (r) r.scrollIntoView({block: 'center', behavior: 'smooth'}); }},
    wl: {h: '🔖 Save shows for later', p: 'Tap ＋ Watchlist on any show. When you have seen it, mark it Watched and say how you liked it.', when: () => S.tab === 'disc' && !S.current && WL.empty() && Object.keys(S.my).length >= 3, go: () => setTab('wl')},
    like: {h: '🧭 Like This', p: 'Pick a show you love and see others like it, under Discover › Like a Show I Love.', when: () => S.tab === 'disc' && n() >= 6, go: () => setTab('like')}};
  const off = () => /nosplash/.test(location.search) && !/tips/.test(location.search);
  let shown = false, timer = 0;
  function check(){ clearTimeout(timer); if (shown || off()) return; timer = setTimeout(run, 1200); }
  function run(){
    if (shown || LS.get('tipsOff', false)) return;
    const busy = $('#splash') || ($('#wl-sheet') && !$('#wl-sheet').hidden) || ($('#ep-sheet') && !$('#ep-sheet').hidden) || ($('#toast') && $('#toast').className === 'show') || document.body.classList.contains('noscroll');
    if (busy){ timer = setTimeout(run, 2500); return; }
    if (TIP_ONE){ shown = true; return; }
    const k = Object.keys(T).find(k => !LS.get('pop_' + k, false) && T[k].when()); if (!k) return;
    shown = true; TIP_ONE = 'pop'; LS.set('pop_' + k, true);
    // Centered card over a dimmed screen. Got It, a tap outside or Escape closes it.
    const el = document.createElement('div'); el.id = 'pop';
    el.innerHTML = '<div class="pop-back" data-pop="x"></div><div class="pop" role="dialog" aria-modal="true" aria-labelledby="pop-h"><small class="pop-k">💡 Tip</small><b id="pop-h">' + T[k].h + '</b><p>' + T[k].p + '</p><div class="pop-b"><button class="btn pop-ok" data-pop="x">Got It</button><button class="btn pop-go" data-pop="go">Show Me</button></div><button class="pop-off" data-pop="off">Don\'t show tips</button></div>';
    const shut = () => { el.remove(); document.removeEventListener('keydown', key, true); };
    const key = e => { if (e.key === 'Escape'){ e.stopImmediatePropagation(); shut(); } };
    el.addEventListener('click', e => { const b = e.target.closest('[data-pop]'); if (!b) return; e.stopPropagation(); shut(); if (b.dataset.pop === 'go') T[k].go(); if (b.dataset.pop === 'off') setOff(true); });
    document.addEventListener('keydown', key, true);
    document.body.appendChild(el); requestAnimationFrame(() => { el.classList.add('show'); const ok = el.querySelector('.pop-ok'); if (ok) ok.focus({preventScroll: true}); });
  }
  // Tips on or off: the switch in the ⚙ menu, or Don't show tips on a tip. Covers these pop-ups and the tips inside pages.
  function label(){ const b = $('#tips-btn'); if (b) b.textContent = '💡 Tips: ' + (LS.get('tipsOff', false) ? 'Off' : 'On'); }
  function setOff(off){ LS.set('tipsOff', off); label(); TIPS.fill(); toast(off ? 'Tips are off. Turn them back on in the ⚙ menu.' : 'Tips are on'); }
  function wire(){ label(); const b = $('#tips-btn'); if (b) b.addEventListener('click', () => setOff(!LS.get('tipsOff', false))); }
  return {check, wire};
})();
// How to read the grid: a closed accordion under the legend. Tapping the header opens the explanation.
function gridKeyHTML(id){
  return '<details class="gk" id="' + (id || 'gk') + '"><summary><span class="gk-h"><span aria-hidden="true">📖</span> How to read the grid</span><span class="gk-tap">Tap to explain</span><i class="gk-chev" aria-hidden="true">▾</i></summary><p>Each block is one episode and its rating, colored from best to worst:</p><div class="gk-row">' +
    BINS.map(b => '<span><i class="gk-c" style="background:' + b[1] + '"></i>' + esc(b[3]) + '</span>').join('') +
    '</div><p>A gold <b>BEST</b> tag marks the highest rated episode, a purple <b>LOW</b> tag the lowest, and <b>?</b> means no rating yet. Tap any block for the episode\'s details.</p>' + exampleGridHTML() + '</details>';
}
const QUICK = (function(){
  const ok = s => s._nr >= 8 && s._score;
  const by = (a, b) => b._score - a._score;
  const hours = s => s._neps * (s.rt || 30) / 60;
  const SETS = {
    dramas: ['Best dramas', 'The highest rated dramas.', () => S.shows.filter(s => ok(s) && s._broad.includes('Drama')).sort(by)],
    weekend: ['Binge in a weekend', 'Great, gripping and short: under 16 hours in total.', () => S.shows.filter(s => ok(s) && BINGE.score(s) >= 65 && hours(s) <= 16 && s._score >= 7.5).sort(by)],
    gems: ['Hidden gems', 'Highly rated shows fewer people know.', () => S.shows.filter(s => ok(s) && s._score >= 7.9 && (s.w || 100) < 93).sort(by)]};
  let open = null;
  function show(k){
    const el = $('#quick-out');
    if (k === 'surprise'){ const pool = S.shows.filter(s => ok(s) && s._score >= 8); const s = pool[Math.floor(Math.random() * pool.length)]; if (s){ setTab('browse'); openShow(s.id); } return; }
    $$('[data-quick]').forEach(b => b.setAttribute('aria-pressed', b.dataset.quick === k && open !== k));
    if (open === k){ open = null; el.innerHTML = ''; return; }
    open = k; render();
  }
  // Shows you rated well or reacted Loved It / Liked It to: the taste the Best Match sort works from.
  function seeds(){ return Object.entries(S.my).filter(([id, v]) => v >= 7 && S.byId[id]).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([id]) => +id); }
  let sortBy = '';
  function render(){
    const el = $('#quick-out'); if (!open || !el) return;
    const [title, note, f] = SETS[open], all = f(), mine = seeds(), canMatch = mine.length > 0;
    const mode = sortBy === 'match' && !canMatch ? 'rating' : (sortBy || (mine.length >= 3 ? 'match' : 'rating'));
    let list = all.slice(0, 12), why = {};
    if (mode === 'match'){
      const rec = {}; LIKE.recommend(mine, 4000).forEach(r => { rec[r.s.id] = r; });
      const sc = s => rec[s.id] ? rec[s.id].sc : -99;
      list = all.slice().sort((a, b) => sc(b) - sc(a) || b._score - a._score).slice(0, 12);
      list.forEach(s => { const r = rec[s.id]; if (!r) return; const q = S.myQ[r.from.id], v = S.my[r.from.id] || 0;
        why[s.id] = 'Because you ' + (q === 'love' || v >= 9 ? 'loved ' : 'liked ') + r.from.n + (r.why && r.why[0] ? ': ' + r.why[0] : ''); });
    }
    const btn = (m, l, dis) => '<button type="button" class="qs-b" data-qsort="' + m + '" aria-pressed="' + (mode === m) + '"' + (dis ? ' disabled' : '') + '>' + l + '</button>';
    el.innerHTML = '<p class="quick-note"><b>' + title + ':</b> ' + note + '</p>' +
      '<div class="qs"><span>Sort</span>' + btn('rating', '⭐ Highest Rated') + btn('match', '💡 Best Match for You', !canMatch) + '</div>' +
      (canMatch ? '' : '<p class="qs-hint">Rate a few shows, or tap Loved It or Liked It on them, to sort these by how likely you are to like them.</p>') +
      '<div class="quick-list">' + list.map(s => '<button class="qp" data-open="' + s.id + '">' + badge(s._score) + '<span><b>' + WL.tag(s.id) + esc(s.n) + '</b><small>' + esc([years(s), s.net, s._broad.concat(s._sub).slice(0, 2).join(', ')].filter(Boolean).join(' · ')) + '</small>' +
        (why[s.id] ? '<small class="qp-why">' + esc(why[s.id]) + '</small>' : '') + '</span></button>').join('') + '</div>';
    el.querySelectorAll('[data-qsort]').forEach(b => b.addEventListener('click', e => { e.stopPropagation(); sortBy = b.dataset.qsort; render(); }));
  }
  function reset(){ open = null; sortBy = ''; const el = $('#quick-out'); if (el) el.innerHTML = ''; $$('[data-quick]').forEach(b => b.setAttribute('aria-pressed', 'false')); }
  return {show, reset};
})();
/* Favorites: Discover › Add shows you've seen lets anyone pick 3 or more shows they love, any time.
   Home just shows a small, dismissible nudge until there are 3 ratings. */
const FAV = (function(){
  const picks = () => LS.get('favPicks', []).filter(id => S.byId[id]);
  const nudge = () => !LS.get('favDone', false) && Object.keys(S.my).length < 3;
  function pool(){ return S.shows.filter(s => s._nr >= 8 && (s.w || 0) >= 96 && s._score >= 8).sort((a, b) => b._score - a._score).slice(0, 12); }
  function render(){
    const el = $('#fav'); if (!el) return;
    el.innerHTML = nudge() ? '<div class="fav-nudge"><span>⭐ Pick 3 favorites for better suggestions</span><button type="button" class="btn small primary" data-fav-open="1">Pick Favorites</button><button type="button" class="fav-x" data-fav-skip="1" aria-label="Dismiss">✕</button></div>' : '';
  }
  function renderTab(){
    const el = $('#tune'); if (!el) return;
    if (!$('#fav-q')){
      el.innerHTML = '<div class="fav fav-tab"><h3>🎯 Tune My Picks</h3><p class="fav-p">Pick 3 or more shows you love. We\'ll rate them 9 out of 10 for you, find shows like them and match you with critics who share your taste. Come back any time to add more.</p>' +
        '<input type="search" id="fav-q" placeholder="Search TV shows you love" autocomplete="off" aria-label="Search for a show you love"><div class="fav-list" id="fav-list"></div><div class="fav-bar" id="fav-bar"></div></div>';
    }
    update();
  }
  function update(){
    if (!$('#fav-q')) return;
    const q = norm($('#fav-q').value), p = picks();
    const list = q ? S.shows.filter(s => norm(s.n).includes(q)).sort((a, b) => (b._score || 0) - (a._score || 0)).slice(0, 12) : pool();
    const shown = p.map(id => S.byId[id]).concat(list.filter(s => !p.includes(s.id)));
    const dup = new Set(shown.map(s => s.n).filter((x, i, a) => a.indexOf(x) !== i));
    $('#fav-list').innerHTML = shown.map(s => '<button class="fav-chip" data-fav="' + s.id + '" aria-pressed="' + p.includes(s.id) + '">' + (p.includes(s.id) ? '✓ ' : '') + esc(s.n) + (dup.has(s.n) ? ' <small>(' + esc(s.y || s.c || '') + ')</small>' : '') + (S.my[s.id] ? ' <small>(' + S.my[s.id] + ')</small>' : '') + '</button>').join('') || '<p class="note">No show by that name.</p>';
    $('#fav-bar').innerHTML = '<span>' + p.length + ' picked' + (p.length < 3 ? ' (pick ' + (3 - p.length) + ' more)' : '') + '</span>' + (p.length ? '<button class="btn small" data-fav-clear="1">Clear</button>' : '') + '<button class="btn primary" data-fav-go="1"' + (p.length >= 3 ? '' : ' disabled') + '>Show My Recommendations</button>';
  }
  function toggle(id){ let p = picks(); p = p.includes(id) ? p.filter(x => x !== id) : p.concat(id).slice(-12); LS.set('favPicks', p); update(); }
  function clear(){ LS.set('favPicks', []); update(); }
  function finish(){
    const p = picks(); if (p.length < 3) return;
    p.forEach(id => { if (!S.my[id]) setRating(id, 9, true); }); LS.set('my', S.my); LS.set('myT', S.myT); Sync.soon();
    S.likeSeeds = p.slice(); LS.set('likeSeeds', S.likeSeeds); LS.set('favDone', true); render(); renderList(); setTab('like');
    toast('Your favorites are rated. Here are shows like them.');
  }
  function skip(){ LS.set('favDone', true); render(); }
  return {render, renderTab, update, toggle, finish, skip, clear};
})();

/* ---------- Easier reading: long text shows a short snippet with "More" ---------- */
const CLAMP = (function(){
  const RULES = [['.summary, .sheet-sum', 3, 200], ['.ov-in > p, .dd-lead > p', 4, 280], ['.dd-g > p', 4, 320], ['.panel > .note, .view .note', 2, 150]];
  function one(el, lines, min){
    if (el.dataset.clp || el.closest('.tip, .fav, .gk, .quick-note')) return; el.dataset.clp = '1';
    if (el.textContent.length < min) return;
    el.classList.add('clp'); el.style.setProperty('--lines', lines);
    const b = document.createElement('button'); b.type = 'button'; b.className = 'more-btn'; b.textContent = 'More';
    b.addEventListener('click', e => { e.stopPropagation(); const o = el.classList.toggle('clp-open'); b.textContent = o ? 'Less' : 'More'; });
    el.after(b);
  }
  function scan(root){ if (!root.querySelectorAll) return; RULES.forEach(([sel, lines, min]) => { if (root.matches(sel)) one(root, lines, min); root.querySelectorAll(sel).forEach(el => one(el, lines, min)); }); }
  function start(){ scan(document.body); new MutationObserver(ms => ms.forEach(m => m.addedNodes.forEach(n => { if (n.nodeType === 1) scan(n); }))).observe(document.body, {childList: true, subtree: true}); }
  return {start};
})();

/* ---------- Light and dark mode: Auto follows the device; tap the header button to switch ---------- */
/* ---------- Critic scores for one show, fetched when it opens (IMDb, plus Rotten Tomatoes and Metacritic when OMDb has them) ---------- */
const SCORES = (function(){
  const busy = new Set();
  const key = () => LS.get('omdbKey', '') || SHARED_KEYS.omdb;
  async function auto(s){
    const x = S.extra[s.id];
    if (!s.imdb || !key() || !navigator.onLine || busy.has(s.id) || (x && x.at && Date.now() - x.at < 30 * 864e5)) return;
    busy.add(s.id);
    try{
      const d = await getJSON('https://www.omdbapi.com/?i=' + s.imdb + '&apikey=' + encodeURIComponent(key()));
      if (!d || d.Response === 'False') return;
      const n = Object.assign({}, x || {}, {at: Date.now()});
      (d.Ratings || []).forEach(r => { if (r.Source === 'Rotten Tomatoes') n.rt = parseInt(r.Value, 10); if (r.Source === 'Metacritic') n.mc = parseInt(r.Value, 10); });
      if (d.imdbRating && d.imdbRating !== 'N/A') n.imdb = parseFloat(d.imdbRating);
      if (d.Metascore && d.Metascore !== 'N/A') n.mc = parseInt(d.Metascore, 10);
      S.extra[s.id] = n; await IDB.set('extra', S.extra);
      // Add the new scores to the open page without redrawing it.
      const box = S.current === s.id && $('.detail .scores'); if (!box) return;
      const add = (cls, label, val) => { if (val == null || box.querySelector('.' + cls)) return; const d2 = document.createElement('div'); d2.className = 'score ' + cls; d2.innerHTML = '<small>' + label + '</small><b>' + val + '</b>'; box.insertBefore(d2, box.children[2] || null); };
      add('sc-mc', 'Metacritic', n.mc); add('sc-rt', 'Rotten Tomatoes', n.rt != null ? n.rt + '%' : null); add('sc-imdb', 'IMDb', n.imdb != null ? fmt(n.imdb) : null);
    }catch(e){} finally{ busy.delete(s.id); }
  }
  return {auto};
})();

/* ---------- Find an Episode: search full episode plots from a half-remembered moment ----------
   Uses Wikipedia's search across its episode articles (full plot write-ups, so small details like "a flute" are there),
   then matches each article to the show, season and episode in Season Grid. Needs a connection; results are kept on
   this device, so a search you have done before also works offline. */
/* ---------- I'm Looking For… ----------
   Turns a description ("a post-apocalyptic comedy with grit") into ideas (post-apocalyptic, comedy, gritty), scores
   every show on how many it fits (genres, tags, summary), adds meaning matching when Smarter Search is on, then
   leans toward your taste. Each result says why it matched. */
const LOOK = (function(){
  const has = (s, t) => TAGS.of(s).has(t), G = (s, g) => (s.g || []).includes(g), sum = s => (s.sum || '').toLowerCase();
  // [label, what you might type, does a show fit?, how the reason reads]
  const IDEAS = [
    ['post-apocalyptic', /apocalyp|end of the world|wasteland|collapse of (society|civili)|after the (fall|end)|nuclear (war|fallout)|survivors? of/, s => has(s, 'post-apocalyptic') || /apocalyp|wasteland|end of the world|nuclear (war|holocaust|winter)|almost nothing left|civilization (has )?(collapsed|fallen|ended)|after the bombs/.test(sum(s))],
    ['comedy', /comed|funny|hilarious|laugh|humou?r|sitcom|witty|silly|goofy/, s => G(s, 'Comedy')],
    ['gritty', /grit|gritty|bleak|brutal|violent|harsh|raw\b|dark\b|edgy|intense|ruthless|grim/, s => ['Crime', 'Thriller', 'Horror', 'War'].some(g => G(s, g)) || (G(s, 'Action') && G(s, 'Drama')) || has(s, 'dark comedy') || /brutal|violent|gritty|bleak|harsh|ruthless|savage|deadly|grim|unforgiving|have nots|lawless/.test(sum(s))],
    ['feel-good', /feel[- ]good|cozy|cosy|wholesome|heartwarming|uplifting|comfort|lighthearted|light[- ]hearted|sweet|gentle|warm/, s => (G(s, 'Comedy') || G(s, 'Family') || G(s, 'Romance')) && !['Crime', 'Horror', 'Thriller', 'War'].some(g => G(s, g))],
    ['drama', /\bdrama/, s => G(s, 'Drama')], ['horror', /horror|scary|terrif|creepy|frighten/, s => G(s, 'Horror')],
    ['sci-fi', /sci[- ]?fi|science fiction|futur|space|alien|robot|dystop/, s => G(s, 'Science-Fiction') || has(s, 'space') || has(s, 'aliens') || has(s, 'dystopia')],
    ['fantasy', /fantasy|magic|dragon|sword|wizard|myth/, s => G(s, 'Fantasy') || has(s, 'magic') || has(s, 'dragons')],
    ['crime', /crime|criminal|gangster|mob\b|mafia|heist|cartel|drug/, s => G(s, 'Crime') || has(s, 'organized crime') || has(s, 'heist')],
    ['mystery', /myster|whodunn?it|detective|murder|puzzle|investigat/, s => G(s, 'Mystery') || has(s, 'detective') || has(s, 'mystery box')],
    ['thriller', /thrill|suspense|tense|edge of (my|your) seat|nail[- ]?biting/, s => G(s, 'Thriller')],
    ['romance', /romanc|romantic|love story|relationship/, s => G(s, 'Romance')],
    ['action', /action|fight|explosi|chase|shootout/, s => G(s, 'Action')],
    ['adventure', /adventur|quest|journey|explor|road trip/, s => G(s, 'Adventure') || has(s, 'road trip')],
    ['historical', /histor|period|victorian|medieval|ancient|world war|1[5-9]\d0s|century/, s => G(s, 'History') || has(s, 'period drama')],
    ['war', /\bwar\b|military|soldier|army|battle/, s => G(s, 'War') || has(s, 'war')],
    ['western', /western|cowboy|frontier|wild west/, s => G(s, 'Western')],
    ['animated', /animat|cartoon/, s => s.t === 'Animation'], ['anime', /anime/, s => has(s, 'anime')],
    ['documentary', /documentar|true story|real life/, s => s.t === 'Documentary' || has(s, 'true story')],
    ['family', /family|kids|children|all ages/, s => G(s, 'Family') || G(s, 'Children')],
    ['supernatural', /supernatural|ghost|paranormal|vampire|werewol|witch|demon|occult/, s => G(s, 'Supernatural') || ['ghosts', 'vampires', 'werewolves', 'monsters'].some(t => has(s, t))],
    ['short', /short|quick|miniseries|limited series|one season|weekend|binge/, s => has(s, 'miniseries') || has(s, 'one and done') || has(s, 'binge-worthy')],
    ['British', /british|\buk\b|england|english/, s => s.c === 'GB'],
    ['smart', /smart|clever|intelligent|cerebral|thought[- ]provoking|mind[- ]bending/, s => has(s, 'psychological') || has(s, 'plot twists') || (s._score || 0) >= 8.3],
    ['weird', /weird|surreal|absurd|bizarre|strange|quirky|offbeat/, s => has(s, 'absurd humor')],
    ['satire', /satir|parod|spoof/, s => has(s, 'satire')],
    ['highly rated', /best|great|acclaimed|award|masterpiece|top[- ]rated|highly rated/, s => (s._score || 0) >= 8.3 || has(s, 'Emmy winner')],
  ];
  const STOP = new Set('a an the and or with of in on for about to i im looking show series something some like that is it set where who what when kind type sort want need tv shows one please'.split(' '));
  function ideas(q){
    const lq = q.toLowerCase(), out = IDEAS.filter(([, re]) => re.test(lq)).map(([l, , f]) => ({l, f}));
    // Any tag named in the description counts too ("time travel", "heist", "small town").
    TAGS.list().map(([t]) => t).filter(t => t.length > 3 && lq.includes(t.toLowerCase())).sort((a, b) => b.length - a.length).forEach(t => { if (!out.some(x => x.l.includes(t))) out.push({l: t, f: s => has(s, t)}); });
    // Leftover words are looked for in the show's summary.
    const covered = IDEAS.filter(([, re]) => re.test(lq)).map(([, re]) => re);
    const words = lq.replace(/[^a-z0-9' -]+/g, ' ').split(/\s+/).filter(w => w.length > 3 && !STOP.has(w) && !covered.some(re => re.test(w)) && !out.some(x => x.l.includes(w)));
    return {ideas: out, words};
  }
  let SV = null; // show vectors for meaning matching
  async function showVecs(prog){
    if (SV) return SV; const key = 'lkv:' + (S.shows.length) + ':' + (META.fetched || '');
    const got = await IDB.get(key); if (got && got.length === S.shows.length) return (SV = got);
    const v = [];
    for (let i = 0; i < S.shows.length; i += 24){
      const part = S.shows.slice(i, i + 24).map(s => s.n + '. ' + (s.g || []).join(', ') + '. ' + [...TAGS.of(s)].slice(0, 8).join(', ') + '. ' + (s.sum || ''));
      const r = await SEM.vecs(part); r.forEach(x => v.push(x.map(y => Math.round(y * 1000) / 1000)));
      prog && prog(Math.round(v.length / S.shows.length * 100));
    }
    IDB.set(key, v); return (SV = v);
  }
  let runN = 0;
  async function run(){
    const qi = $('#lk-q'), out = $('#lk-out'); const q = qi.value.trim(); if (!q){ out.innerHTML = ''; return; }
    const my = ++runN, {ideas: ID, words} = ideas(q);
    let cos = null;
    if (SEM.ready()){
      out.innerHTML = '<p class="muted">Reading every show for meaning…</p>';
      try{ const sv = await showVecs(p => { if (my === runN) out.innerHTML = '<p class="muted">Getting every show ready for meaning matching (' + p + '%). This happens once.</p>'; });
        const qv = (await SEM.vecs([q]))[0]; cos = sv.map(v => SEM.dot(qv, v)); }catch(e){ cos = null; }
      if (my !== runN) return;
    } else if (SEM.on()) SEM.load();
    if (!ID.length && !words.length && !cos){ out.innerHTML = '<p class="fe-none"><b>Tell me a bit more.</b> Try a mood, a genre or a setting, like "a cozy British mystery" or "a smart sci-fi thriller".</p>'; return; }
    let pred = {}; try{ pred = predictions().pred; }catch(e){}
    const df = {}; words.forEach(w => { df[w] = S.shows.filter(s => sum(s).includes(w)).length; });
    const res = [], N = S.shows.length;
    // Rarer ideas count more: "post-apocalyptic" says more than "comedy".
    const fits = S.shows.map(s => ID.map(x => { try{ return !!x.f(s); }catch(e){ return false; } }));
    const wI = ID.map((x, k) => 1 + Math.log(N / (1 + fits.filter(f => f[k]).length))), wW = words.map(w => 0.5 * (1 + Math.log(N / (1 + df[w]))));
    const parts = wI.reduce((a, b) => a + b, 0) + wW.reduce((a, b) => a + b, 0);
    S.shows.forEach((s, i) => {
      const hit = ID.filter((x, k) => fits[i][k]).map(x => x.l);
      const wh = words.filter(w => sum(s).includes(w));
      let fit = parts ? (ID.reduce((a, x, k) => a + (fits[i][k] ? wI[k] : 0), 0) + words.reduce((a, w, k) => a + (sum(s).includes(w) ? wW[k] : 0), 0)) / parts : 0;
      const c = cos ? cos[i] : null;
      if (c != null) fit = parts ? 0.6 * fit + 0.4 * Math.max(0, Math.min(1, (c - 0.15) / 0.4)) : Math.max(0, Math.min(1, (c - 0.15) / 0.4));
      if (fit < 0.5) return;
      const taste = pred[s.id] ? pred[s.id].v : (s._score || 6);
      res.push({s, fit, hit, wh, c, rank: fit * 0.75 + (taste / 10) * 0.25 + (S.my[s.id] ? -0.2 : 0)});
    });
    res.sort((a, b) => b.rank - a.rank);
    const why = x => { const bits = x.hit.map(h => h[0].toUpperCase() + h.slice(1)).concat(x.wh.map(w => '“' + w + '”'));
      const p = pred[x.s.id]; return (bits.length ? bits.join(' · ') : 'Close in spirit to what you described') + (x.c != null && x.c > 0.45 && bits.length ? ' · close in spirit' : '') +
        (S.my[x.s.id] ? ' · you rated it ' + S.my[x.s.id] : p ? ' · your critics predict ' + fmt(p.v) : ''); };
    const all = ID.length + words.length, full = res.filter(x => x.hit.length + x.wh.length === all && all > 1);
    out.innerHTML = res.length ? '<p class="lk-sum">' + (all ? 'Looking for: <b>' + ID.map(x => esc(x.l)).concat(words.map(w => '“' + esc(w) + '”')).join(' + ') + '</b>. ' : '') +
        (full.length ? full.length + ' show' + (full.length > 1 ? 's fit' : ' fits') + ' all of it.' : all > 1 ? 'Nothing fits all of it, so these fit most of it.' : '') + '</p>' +
        '<div class="lk-list">' + res.slice(0, 24).map(x => '<div class="lk-item">' + tileHTML(x.s) + '<p class="lk-why">' + esc(why(x)) + '</p></div>').join('') + '</div>'
      : '<p class="fe-none"><b>No strong match.</b> Try fewer details or other words.</p>';
    LIKE.pics();
  }
  const EX = ['a post-apocalyptic comedy with grit', 'a cozy British mystery', 'a smart sci-fi thriller', 'a short dark comedy to binge this weekend', 'a feel-good workplace comedy', 'a gritty crime drama with a great ending'];
  let wired = false;
  function renderTab(){
    SEM.paint(); $('#lk-ex').innerHTML = EX.map(x => '<button class="chip lk-chip" data-lkex="' + esc(x) + '">' + esc(x) + '</button>').join('');
    if (!SEM.on()) $('.lk-sem').innerHTML = 'Tip: turn on <b>Smarter search</b> under Find an Episode or Data &amp; Keys and this will also match by meaning.';
    if (wired) return; wired = true;
    $('#lk-go').addEventListener('click', run);
    $('#lk-q').addEventListener('keydown', e => { if (e.key === 'Enter'){ run(); e.target.blur(); } });
    $('#lk-ex').addEventListener('click', e => { const b = e.target.closest('[data-lkex]'); if (!b) return; $('#lk-q').value = b.dataset.lkex; run(); });
    $('#lk-out').addEventListener('click', e => { const t = e.target.closest('[data-tile]'); if (!t) return; e.stopPropagation(); setTab('browse'); openShow(+t.dataset.tile); });
  }
  return {renderTab, run, ideas};
})();
/* ---------- Search by meaning (optional, about 25 MB) ----------
   A small sentence model (all-MiniLM-L6-v2) runs on the device and compares what you remember with each
   episode's plot. It only adjusts the order of what keyword search found; if it can't load, Find works as before. */
const SEM = (function(){
  const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.6/dist/transformers.min.js';
  let ext = null, state = LS.get('semOn', false) ? 'off-wait' : 'off', loading = null, err = '';
  const on = () => LS.get('semOn', false);
  function withTimeout(p, ms){ return Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms))]); }
  async function load(prog){
    if (ext) return ext; if (loading) return loading;
    state = 'loading'; paint();
    loading = (async () => {
      try{
        const T = await withTimeout(import(LIB), 60000);
        try{ T.env.allowLocalModels = false; T.env.backends.onnx.wasm.numThreads = 1; }catch(e){}
        ext = await withTimeout(T.pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', {dtype: 'q8',
          progress_callback: p => { if (p && p.status === 'progress' && p.total){ state = 'loading:' + Math.round(p.loaded / p.total * 100); paint(); } }}), 240000);
        await ext('warm up', {pooling: 'mean', normalize: true});
        state = 'ready'; err = '';
      }catch(e){ ext = null; state = 'failed'; err = (e && e.message) || 'error'; }
      loading = null; paint(); return ext;
    })();
    return loading;
  }
  function enable(v){ LS.set('semOn', !!v); if (v) load(); else { state = 'off'; paint(); } }
  async function vecs(texts){ const out = await withTimeout(ext(texts, {pooling: 'mean', normalize: true}), 15000); return out.tolist(); }
  const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
  // Adds a meaning score (0 to 1) to the best keyword candidates. Never throws.
  async function boost(q, list){
    if (!on()) return false;
    if (!ext){ if (state !== 'failed') load(); return false; }
    try{
      const top = list.slice().sort((a, b) => b.sc - a.sc).slice(0, 30);
      if (!top.length) return false;
      const v = await vecs([q].concat(top.map(x => x.c.pt.story || x.c.p.t)));
      top.forEach((x, i) => { x.cos = dot(v[0], v[i + 1]); });
      return true;
    }catch(e){ return false; }
  }
  function label(){
    if (!on()) return '';
    if (state === 'ready') return '🧠 Search by meaning is on.';
    if (state === 'failed') return 'Search by meaning couldn\'t load on this device, so Find is using word matching. <button class="btn small" data-semretry>Try again</button>';
    if (/^loading/.test(state)) return '🧠 Downloading search by meaning' + (state.includes(':') ? ' (' + state.split(':')[1] + '%)' : '') + '… Find keeps working meanwhile.';
    return '🧠 Search by meaning will load with your next search.';
  }
  function paint(){
    $$('.sem-st').forEach(el => { el.innerHTML = label(); });
    $$('[data-semtoggle]').forEach(el => { el.checked = on(); });
  }
  return {on, enable, load, boost, label, paint, state: () => state, ready: () => !!ext && on(), vecs, dot};
})();
const FIND = (function(){
  const API = 'https://en.wikipedia.org/w/api.php?format=json&origin=*&formatversion=2&';
  const nm = t => (t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const TPL = ' hastemplate:"Infobox television episode|Infobox Simpsons episode|Infobox Doctor Who episode"';
  const QSTOP = new Set('a an the and or but of to in on at for with by from as is are was were be his her their its this that who what when where he she they him them it i you we my your so then there do does did not all some just very can get gets got has have had episode show season scene part one guy girl man woman thing remember something someone time way where while about into out up says say said goes go'.split(' '));
  const norm = t => (t || '').toLowerCase().replace(/\(.*?\)/g, '').replace(/&/g, 'and').replace(/[^a-z0-9]+/g, ' ').replace(/^the /, '').trim();
  let byName = null;
  function names(){
    if (byName) return byName; byName = new Map();
    S.shows.forEach(s => [s.n, s.q].forEach(n => { const k = norm(n); if (!k) return; const a = byName.get(k) || []; if (!a.includes(s)) a.push(s); byName.set(k, a); }));
    return byName;
  }
  const clean = t => (t || '').replace(/<ref[\s\S]*?(<\/ref>|\/>)/g, '').replace(/\{\{[^{}]*\}\}/g, '').replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, '$1').replace(/'{2,}/g, '').replace(/<[^>]+>/g, '').trim();
  const param = (txt, k) => { const m = new RegExp('\\|\\s*' + k + '\\s*=\\s*([^\\n]*)').exec(txt); return m ? m[1] : ''; };
  // Which show, season and episode an article is about, from its infobox.
  function place(title, txt){
    const seriesRaw = param(txt, 'series') || (/\{\{\s*Infobox Simpsons episode/i.test(txt) ? 'The Simpsons' : /\{\{\s*Infobox Doctor Who episode/i.test(txt) ? 'Doctor Who' : ''), link = (/\[\[([^|\]]+)/.exec(seriesRaw) || [])[1] || '';
    const year = +((/\b(19|20)\d\d\b/.exec(param(txt, 'airdate') || param(txt, 'released') || param(txt, 'date') || '') || [])[0] || 0);
    const sname = norm(clean(seriesRaw)).replace(/^star trek the original series$/, 'star trek');
    let cands = names().get(sname) || names().get(norm(link).replace(/^star trek the original series$/, 'star trek')) || [];
    if (cands.length > 1){
      const hint = (/\(([^)]*)\)/.exec(link) || [])[1] || '';
      const pick = cands.filter(s => { const y0 = +s.y || 0, y1 = +s.e || 2100; return (!year || (year >= y0 && year <= y1)) && (!/american|u\.s\./i.test(hint) || s.c === 'US') && (!/british|uk/i.test(hint) || s.c === 'GB'); });
      if (pick.length) cands = pick.concat(cands.filter(s => !pick.includes(s)));
    }
    if (!cands.length) return null;
    const sn = +(param(txt, 'season').match(/\d+/) || [0])[0], en = +(param(txt, 'episode').match(/\d+/) || [0])[0];
    const want = norm(title);
    // Prefer the episode whose title matches; season and episode numbers from the article are the fallback.
    for (const s of cands){ let hit = null; s.s.forEach(se => se.e.forEach(e => { if (!hit && norm(e[2]) === want) hit = [se.n, e[0], e[2]]; })); if (hit) return {s, sn: hit[0], en: hit[1], t: hit[2]}; }
    const s = cands[0];
    if (sn && en){ const se = s.s.find(x => x.n === sn); const e = se && se.e.find(x => x[0] === en); if (e) return {s, sn, en, t: e[2]}; }
    return null;
  }
  const stem = w => w.replace(/'s$/, '').slice(0, 5);
  // A whole infobox field (credits often run over several lines), and whether every part of a typed name is in it.
  const field = (txt, k) => { const m = new RegExp('\\|\\s*' + k + '\\s*=([\\s\\S]*?)(?=\\n\\s*\\||\\n\\}\\})').exec(txt); return m ? clean(m[1]) : ''; };
  const hasName = (t, n) => { const f = ' ' + nm(t) + ' '; return nm(n).split(' ').filter(Boolean).every(w => f.includes(' ' + w + ' ')); };
  async function getJ(u){ const r = await fetch(u); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }
  // opt.sid limits results to one show (and opt.sn to one season of it).
  async function search(q, opt){
    opt = opt || {};
    const ppl = ['actor', 'dir', 'wri'].map(k => (opt[k] || '').toLowerCase().trim()).join('|');
    const key = 'fe:' + (opt.sid ? opt.sid + ':' + (opt.sn || '') + ':' : '') + (ppl !== '||' ? ppl + ':' : '') + q.toLowerCase().replace(/\s+/g, ' ').trim();
    const saved = async () => { const v = await IDB.get(key); if (v) return v.map(x => Object.assign(x, {s: S.byId[x.sid]})).filter(x => x.s); throw new Error('offline'); };
    if (!navigator.onLine) return saved();
    try{ return await live(q, key, opt); }catch(e){ return saved(); }
  }
  // Words people use for a moment that the write-up may put differently (matched by their first five letters).
  const SYN = {lizard: ['reptil', 'gorn'], reptile: ['lizar', 'gorn'], alien: ['extra', 'creat'], kill: ['murde', 'shoot', 'shot', 'stran', 'death'], kills: ['murde', 'shoot', 'shot', 'stran'],
    killed: ['murde', 'shot', 'death'], die: ['death', 'dead', 'dies', 'overd'], dies: ['death', 'dead', 'overd'], beheaded: ['behea', 'execu'], married: ['weddi', 'marri'], marry: ['weddi', 'marri'],
    wedding: ['marri'], space: ['astro', 'nasa', 'shutt'], plane: ['fligh', 'airpo', 'airpl'], fight: ['battl', 'duel', 'comba'], fights: ['battl', 'duel', 'comba'], car: ['vehic'],
    lottery: ['lotto'], cursed: ['curse', 'jinx', 'bad'], boss: ['manag'], doctor: ['physi'], cop: ['polic', 'detec'], cops: ['polic'], gun: ['pisto', 'rifle', 'shoot'], drunk: ['alcoh', 'intox'],
    pregnant: ['pregn', 'baby'], baby: ['pregn', 'born'], prison: ['jail'], jail: ['priso'], hospital: ['medic'], funeral: ['buria', 'memor'], dream: ['dreams', 'hallu'], ghost: ['spiri', 'haunt'],
    robot: ['andro', 'machi'], time: [], travel: ['trave'], spaceship: ['ship', 'vesse'], ship: ['vesse'], explodes: ['explo', 'bomb'], bomb: ['explo'], escape: ['escap', 'flee'], kidnapped: ['abduc', 'kidna'],
    cheats: ['affai', 'cheat'], dad: ['fathe'], mom: ['mothe'], kid: ['child', 'son', 'daugh'], girlfriend: ['girlf', 'date'], boyfriend: ['boyfr', 'date'], dates: ['datin', 'girlf', 'boyfr'], snow: ['winte', 'froze'], woods: ['fores'], stuck: ['stran', 'trapp', 'lost'], trapped: ['stuck', 'stran'], looking: ['searc', 'find', 'lost'], lost: ['stran', 'searc'], watches: ['witne'], beheads: ['behea', 'execu']};
  const tok = t => (t || '').toLowerCase().replace(/'s\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  // The part of an article that tells the story: its plot section, the opening and the title.
  function parts(title, txt){
    const plain = clean(txt.replace(/\{\{Infobox[\s\S]*?\n\}\}/, ''));
    const lead = plain.split(/\n==/)[0];
    const pm = /\n==\s*(Plot|Synopsis|Summary|Story|Plot summary)\s*==\s*\n([\s\S]*?)(?=\n==[^=]|$)/i.exec(plain);
    const main = title + ' . ' + lead + ' . ' + (pm ? pm[2] : '');
    return {main: tok(main).map(stem), rest: new Set(tok(plain).map(stem)), story: (pm ? pm[2] : lead).replace(/\s+/g, ' ').trim().slice(0, 1000)};
  }
  async function live(q, key, opt){
    // Ask Wikipedia three ways: every detail together, the telling words (and their other wordings) in any order,
    // and within the chosen show. Then judge each episode's own write-up ourselves, strictly.
    const raw = q.replace(/[^A-Za-z0-9',+& ]+/g, ' ');
    const kwOf = t => [...new Set(t.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).map(w => w.replace(/'s$/, '').replace(/'/g, '')).filter(w => w.length > 2 && !QSTOP.has(w)))];
    const kw = kwOf(q);
    // Comma-separated details must each be there.
    const clues = q.includes(',') ? q.split(',').map(kwOf).filter(c => c.length) : [];
    // Capitalised words after the first are names (Kirk, Hurley, Jane); a strong match must mention them.
    const named = new Set(raw.split(/\s+/).slice(1).filter(w => /^[A-Z][a-z]{2,}/.test(w)).map(w => w.toLowerCase().replace(/'s$/, '')).filter(w => !QSTOP.has(w)));
    const quote = n => n ? ' "' + n.replace(/"/g, '') + '"' : '';
    const people = quote(opt.actor) + quote(opt.dir) + quote(opt.wri);
    const words = (q.replace(/[,+&]/g, ' ').replace(/\s+and\s+/gi, ' ').trim() + people).trim();
    const sh = opt.sid && S.byId[opt.sid];
    const alts = w => [stem(w)].concat((SYN[w] || []).map(stem));
    const orq = kw.map(w => SYN[w] && SYN[w].length ? '(' + [w].concat(SYN[w].filter(x => x.length > 3).map(x => x + '*')).join(' OR ') + ')' : w).join(' ');
    const ask = s => getJ(API + 'action=query&list=search&srlimit=20&srprop=snippet&srsearch=' + encodeURIComponent(s + TPL)).then(j => (j.query && j.query.search) || []).catch(() => []);
    const [a1, a2, any, syn] = await Promise.all([
      ask(words + (sh ? ' "' + sh.n.replace(/"/g, '') + '"' : '')),
      sh ? ask(words) : Promise.resolve([]),
      kw.length > 1 ? ask(kw.join(' OR ') + (people ? ' ' + people : '')) : Promise.resolve([]),
      kw.some(w => SYN[w] && SYN[w].length) ? ask(orq + people + (sh ? ' "' + sh.n.replace(/"/g, '') + '"' : '')) : Promise.resolve([])]);
    const all = new Set(a1.concat(a2).map(h => h.title));
    const hits = [], had = new Set(); a1.concat(a2, syn, any).forEach(h => { if (!had.has(h.title) && hits.length < 48){ had.add(h.title); hits.push(h); } });
    if (!hits.length){ IDB.set(key, []); return []; }
    const info = {}, red = {};
    for (let k = 0; k < hits.length; k += 24){
      const r = await getJ(API + 'action=query&prop=revisions&rvprop=content&rvslots=main&redirects=1&titles=' + encodeURIComponent(hits.slice(k, k + 24).map(h => h.title).join('|')));
      ((r.query && r.query.redirects) || []).forEach(x => { red[x.from] = x.to; });
      ((r.query && r.query.pages) || []).forEach(p => { if (p.revisions) info[p.title] = p.revisions[0].slots.main.content; });
    }
    const ranked = score(q, opt, hits, info, red, all);
    if (await SEM.boost(q, ranked)) ranked.forEach(x => { if (x.cos == null) return;
      // Meaning counts alongside the words: a close plot can lift a result, a plot about something else drags it down.
      x.sc += 1.2 * (x.cos - 0.3);
      if (!x.strong && x.cos >= 0.55 && x.cov >= 0.4 && x.names) x.strong = true;
      if (x.strong && x.cos < 0.12) x.strong = false; });
    const out = finish(ranked);
    // Keep each found episode's whole plot section for its episode card (works offline afterwards).
    out.forEach(x => SYNO.keepWiki(x.sid, x.sn, x.en, x.plot, x.art));
    IDB.set(key, out.map(x => ({sid: x.sid, sn: x.sn, en: x.en, t: x.t, snip: x.snip, all: x.all})));
    return out;
  }
  function score(q, opt, hits, info, red, all){
    const raw = q.replace(/[^A-Za-z0-9',+& ]+/g, ' ');
    const kwOf = t => [...new Set(t.toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).map(w => w.replace(/'s$/, '').replace(/'/g, '')).filter(w => w.length > 2 && !QSTOP.has(w)))];
    const kw = kwOf(q);
    const clues = q.includes(',') ? q.split(',').map(kwOf).filter(c => c.length) : [];
    const named = new Set(raw.split(/\s+/).slice(1).filter(w => /^[A-Z][a-z]{2,}/.test(w)).map(w => w.toLowerCase().replace(/'s$/, '')).filter(w => !QSTOP.has(w)));
    const alts = w => [stem(w)].concat((SYN[w] || []).map(stem));
    const cands = [];
    hits.forEach((h, i) => { const tt = red[h.title] || h.title, txt = info[tt]; const p = txt && place(tt, txt); if (!p) return;
      if (opt.sid && p.s.id !== opt.sid) return; if (opt.sn && p.sn !== opt.sn) return;
      // A director or writer must be named in the episode's own credits, not just mentioned somewhere.
      if (opt.dir && !hasName(field(txt, 'director'), opt.dir)) return;
      if (opt.wri && !hasName(['writer', 'teleplay', 'story'].map(k => field(txt, k)).join(' '), opt.wri)) return;
      const pt = parts(tt, txt); cands.push({p, h, i, pt, mainSet: new Set(pt.main), every: all.has(h.title), full: plotOf(txt), tt}); });
    // Rare words count for much more than common ones (weighted by how few of the found write-ups use them).
    const N = cands.length || 1;
    const has = (c, w) => alts(w).some(a => c.mainSet.has(a)) ? 1 : alts(w).some(a => c.pt.rest.has(a)) ? 0.5 : 0;
    const idf = {}; kw.forEach(w => { const df = cands.filter(c => has(c, w)).length; idf[w] = 1 + Math.log(1 + N / (df + 1)); });
    let pw = 0; for (let a = 0; a < kw.length; a++) for (let b = a + 1; b < kw.length; b++) pw += idf[kw[a]] * idf[kw[b]];
    const qst = new Set(kw.flatMap(alts));
    const tot = kw.reduce((a, w) => a + idf[w], 0) || 1;
    const scored = [];
    cands.forEach(c => {
      const m = kw.map(w => has(c, w)), cov = kw.length ? kw.reduce((a, w, k) => a + idf[w] * m[k], 0) / tot : 1;
      // Clue words close together in the story, or side by side as typed, are a much better sign.
      const pos = kw.map(w => { const al = alts(w), out = []; c.pt.main.forEach((t, k) => { if (al.includes(t)) out.push(k); }); return out; });
      const dist = (A, B) => { let d = Infinity; for (const x of A) for (const y of B){ const v = Math.abs(x - y); if (v < d) d = v; } return d; };
      let close = 0, pair = 0;
      for (let x = 0; x < kw.length; x++) for (let y = x + 1; y < kw.length; y++){ if (!pos[x].length || !pos[y].length) continue;
        const d = dist(pos[x], pos[y]); if (d <= 15) close += idf[kw[x]] * idf[kw[y]]; if (y === x + 1 && d <= 2) pair += 0.06; }
      const near = kw.length >= 2 && pw ? 0.3 * close / pw : 0;
      // The episode's own title counts a lot when what was typed names it ("parking garage", "marine biologist").
      const tw = tok(c.p.t).filter(w => w.length > 2 && !QSTOP.has(w)).map(stem), tHit = tw.filter(w => qst.has(w)).length;
      const inTitle = tw.length && tHit / tw.length >= 0.5 ? 0.3 * tHit / tw.length : tHit ? 0.05 : 0;
      const names = [...named].every(n => alts(n).some(a => c.mainSet.has(a) || c.pt.rest.has(a)));
      const cluesOk = clues.every(cl => cl.filter(w => has(c, w)).length >= Math.ceil(cl.length / 2));
      if (!cluesOk) return;
      const sc = cov + near + Math.min(pair, 0.18) + inTitle + (c.every ? 0.08 : 0) - c.i * 0.002;
      scored.push({c, sc, cov, names, strong: (cov >= 0.7 || (cov >= 0.55 && inTitle >= 0.15)) && names && (kw.length < 3 || near >= 0.08 || pair > 0 || inTitle >= 0.15) });
    });
    return scored;
  }
  function finish(scored){
    scored.sort((a, b) => (b.strong - a.strong) || b.sc - a.sc);
    // Drop weak padding: anything far below the best, or missing most of what was described.
    const best = scored.length ? scored[0].sc : 0;
    const keep = scored.filter(x => x.cov >= 0.45 && x.sc >= best * 0.6);
    const out = [], seen = new Set();
    keep.forEach(({c, strong, sc}) => { const p = c.p, k = p.s.id + '-' + p.sn + '-' + p.en; if (seen.has(k)) return; seen.add(k);
      out.push({sid: p.s.id, s: p.s, sn: p.sn, en: p.en, t: p.t, snip: c.h.snippet || '', all: strong, sc: Math.round(sc * 100) / 100, plot: c.full, art: c.tt}); });
    return out;
  }
  // Wikipedia's matching words come marked; keep those marks and nothing else from its markup.
  function snippet(html){
    const d = document.createElement('div'); d.innerHTML = html; let out = '';
    d.childNodes.forEach(n => { const t = n.textContent; out += n.nodeType === 1 && n.classList.contains('searchmatch') ? '<mark>' + esc(t) + '</mark>' : esc(t); });
    return out ? '…' + out.trim() + '…' : '';
  }
  // The show box: an exact name, or the best-known show that starts with what was typed.
  function showFor(v){ const k = nm(v); if (!k || !S.shows) return null;
    const by = f => S.shows.filter(f).sort((a, b) => (b.w || 0) - (a.w || 0))[0];
    return by(s => nm(s.n) === k) || by(s => nm(s.n).startsWith(k + ' ')) || null; }
  function seasons(){
    const sh = showFor($('#fe-show').value), sel = $('#fe-sn'), lab = $('#fe-sn-l'), was = sel.value;
    lab.hidden = !sh; $('#fe-show-ok').hidden = !sh; if (!sh){ sel.innerHTML = '<option value="">Any season</option>'; return; }
    sel.innerHTML = '<option value="">Any season</option>' + sh.s.map(se => '<option value="' + se.n + '">Season ' + se.n + '</option>').join('');
    if ([...sel.options].some(o => o.value === was)) sel.value = was;
  }
  function fillShows(){ const dl = $('#fe-shows'); if (!dl || dl.childElementCount || !S.shows) return;
    dl.innerHTML = S.shows.slice().sort((a, b) => (b.w || 0) - (a.w || 0)).map(s => '<option value="' + esc(s.n) + '"></option>').join(''); }
  const row = x => { const k = x.s.id + '-' + x.sn + '-' + x.en;
    return '<div class="fe-row"><button type="button" class="fe-open" data-fe="' + k + '" aria-label="Open ' + esc(x.s.n) + ' season ' + x.sn + ' episode ' + x.en + '">' +
      '<span class="fe-pic" data-fep="' + k + '"><span class="fe-ph">' + miniGrid(x.s) + '</span></span>' +
      '<span class="fe-txt"><span class="fe-h"><b>' + WL.tag(x.s.id) + esc(x.s.n) + '</b></span><small class="fe-se">Season ' + x.sn + ', Episode ' + x.en + '</small>' +
      '<span class="fe-t">' + esc(x.t) + '</span><span class="fe-s">' + snippet(x.snip) + '</span></span></button>' +
      '<button type="button" class="btn small fe-showcard" data-feshow="' + x.s.id + '">Open the show card ›</button></div>'; };
  // Episode pictures: the episode's own still from TVmaze, else the show's main picture, in the same 16:9 frame.
  async function pics(out){
    const els = [...out.querySelectorAll('[data-fep]')], bySid = {};
    els.forEach(el => { const sid = +el.dataset.fep.split('-')[0]; (bySid[sid] = bySid[sid] || []).push(el); });
    for (const sid of Object.keys(bySid)){
      let map = null; try{ map = await EP.get(+sid); }catch(e){}
      for (const el of bySid[sid]){ if (!el.isConnected) return;
        const [, sn, en] = el.dataset.fep.split('-'), e = map && map[sn + '-' + en];
        const p = e && e.img ? {u: e.img, t: 'background'} : await TITLE.get(+sid).catch(() => null);
        if (p && p.u && el.isConnected) TITLE.frame(el, p, 'tp-img'); }
    }
  }
  let runN = 0;
  async function run(){
    const qi = $('#fe-q'), out = $('#fe-out'); if (!out || !qi) return;
    const q = qi.value.trim(), sh = showFor($('#fe-show').value), sn = +$('#fe-sn').value || 0;
    const actor = $('#fe-actor').value.trim(), dir = $('#fe-dir').value.trim(), wri = $('#fe-wri').value.trim(), anyP = actor || dir || wri;
    $('#fe-clear').hidden = !(q || $('#fe-show').value || anyP);
    $('#fe-pn').textContent = [actor, dir, wri].filter(Boolean).length ? '(' + [actor, dir, wri].filter(Boolean).length + ' in use)' : '';
    if (q.length < 3 && !(anyP && (anyP.length >= 3))){ out.innerHTML = sh ? '<p class="muted">Now describe what happened in ' + esc(sh.n) + ', or add an actor, director or writer.</p>' : ''; return; }
    const my = ++runN; out.innerHTML = '<p class="muted">Looking…</p>';
    let res;
    try{ res = await search(q, {sid: sh ? sh.id : 0, sn, actor, dir, wri}); }
    catch(e){ if (my === runN) out.innerHTML = '<p class="muted">Finding an episode needs an internet connection. Searches you have already done work offline.</p>'; return; }
    if (my !== runN) return;
    const where = (sh ? ' in ' + esc(sh.n) + (sn ? ', Season ' + sn : '') : '') +
      (actor ? ' with ' + esc(actor) : '') + (dir ? ', directed by ' + esc(dir) : '') + (wri ? ', written by ' + esc(wri) : '');
    const every = res.filter(x => x.all), close = res.filter(x => !x.all);
    out.innerHTML = res.length ?
      (every.length ? '<h4 class="fe-g">Best match' + (every.length > 1 ? 'es' : '') + where + '</h4><div class="fe-list">' + every.slice(0, 6).map(row).join('') + '</div>' :
        '<p class="fe-none"><b>No strong match' + where + '.</b> Try a character\'s name or another detail you remember.</p>') +
      (close.length ? '<details class="fe-weak"' + (every.length ? '' : ' open') + '><summary>' + (every.length ? 'Other possibilities' : 'Weaker guesses') + ' (' + Math.min(close.length, 5) + ')</summary><div class="fe-list">' + close.slice(0, 5).map(row).join('') + '</div></details>' : '') +
      '<p class="muted fe-src">Searches the full episode write-ups on Wikipedia, so the best-known shows have the most detail.</p>' + semBox()
      : '<p class="fe-none"><b>No strong match' + where + '.</b> Try other words for the moment, a character\'s name, or ' + (sh ? 'clear the show.' : 'pick the show.') + '</p>';
    pics(out);
  }
  function semBox(){ return SEM.on() ? '<p class="muted sem-st">' + SEM.label() + '</p>' :
    '<div class="sem-offer"><b>Smarter search (25 MB)</b><span>Matches what you describe by meaning, not just words. Downloads once to this device.</span><button class="btn small" data-semon>Turn on</button></div>'; }
  function clear(){
    $('#fe-q').value = ''; $('#fe-show').value = ''; ['#fe-actor', '#fe-dir', '#fe-wri'].forEach(k => { $(k).value = ''; }); $('#fe-pn').textContent = ''; seasons(); runN++; $('#fe-out').innerHTML = ''; $('#fe-clear').hidden = true; $('#fe-q').focus();
  }
  let timer = 0;
  function wire(){
    const q = $('#fe-q'), shw = $('#fe-show'); if (!q) return;
    const soon = () => { clearTimeout(timer); timer = setTimeout(run, 600); }, now = () => { clearTimeout(timer); run(); };
    q.addEventListener('input', soon);
    q.addEventListener('keydown', e => { if (e.key === 'Enter'){ now(); q.blur(); } });
    shw.addEventListener('focus', fillShows);
    shw.addEventListener('input', () => { seasons(); if (q.value.trim()) soon(); else run(); });
    // Settle on the proper show name once one is chosen.
    shw.addEventListener('change', () => { const sh = showFor(shw.value); if (sh && shw.value !== sh.n){ shw.value = sh.n; seasons(); } });
    shw.addEventListener('keydown', e => { if (e.key === 'Enter'){ const sh = showFor(shw.value); if (sh) shw.value = sh.n; seasons(); q.focus(); } });
    $('#fe-sn').addEventListener('change', now);
    $('#fe-go').addEventListener('click', now);
    ['#fe-actor', '#fe-dir', '#fe-wri'].forEach(k => { const el = $(k); el.addEventListener('input', soon); el.addEventListener('keydown', e => { if (e.key === 'Enter'){ now(); el.blur(); } }); });
    $('#fe-clear').addEventListener('click', clear);
    $$('[data-fex]').forEach(b => b.addEventListener('click', () => { const [s, t] = b.dataset.fex.split('|'); shw.value = t ? s : ''; seasons(); q.value = t || s; now(); }));
    $('#fe-out').addEventListener('click', e => {
      const c = e.target.closest('[data-feshow]'); if (c){ e.stopPropagation(); setTab('browse'); openShow(+c.dataset.feshow); return; }
      const r = e.target.closest('[data-fe]'); if (!r) return; e.stopPropagation(); const [sid, sn, en] = r.dataset.fe.split('-').map(Number);
      SYNO.setHL($('#fe-q').value); setTab('browse'); openShow(sid); setTimeout(() => epDetail(sn, en), 50); });
  }
  function open(){ setTab('find'); setTimeout(() => { const q = $('#fe-q'); if (q && !q.value) q.focus(); }, 60); }
  // The plot section of an episode's own article, kept whole for the episode card.
  function plotOf(txt){
    const plain = clean(txt.replace(/\{\{Infobox[\s\S]*?\n\}\}/, ''));
    const pm = /\n==\s*(Plot|Synopsis|Summary|Story|Plot summary)\s*==\s*\n([\s\S]*?)(?=\n==[^=]|$)/i.exec(plain);
    return pm ? pm[2].split('\n').filter(l => !/^\s*=/.test(l) && !/^\s*(\[\[)?(File|Image):/i.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 8000) : '';
  }
  // Look an episode up on Wikipedia by its title and show: its own article if it has one, else its season page.
  async function plotFor(s, sn, en, article){
    const se = s.s.find(x => x.n == sn), ep = se && se.e.find(x => x[0] == en); if (!ep) return null;
    let art = null;
    if (article && ep[2] && !/^episode \d+$/i.test(ep[2])){
      const hits = await getJ(API + 'action=query&list=search&srlimit=5&srprop=&srsearch=' + encodeURIComponent('"' + ep[2].replace(/"/g, '') + '" "' + s.n.replace(/"/g, '') + '"' + TPL)).then(j => (j.query && j.query.search) || []).catch(() => []);
      if (hits.length){
        const r = await getJ(API + 'action=query&prop=revisions&rvprop=content&rvslots=main&redirects=1&titles=' + encodeURIComponent(hits.map(h => h.title).join('|')));
        for (const p of (r.query && r.query.pages) || []){ if (!p.revisions) continue; const txt = p.revisions[0].slots.main.content, pl = place(p.title, txt);
          if (pl && pl.s.id === s.id && pl.sn == sn && pl.en == en){ const x = plotOf(txt); if (x){ art = {x, a: p.title}; break; } } }
      }
    }
    return {art, list: await seasonPage(s, sn)};
  }
  // Season pages ("Show season 2", "Show series 2") list every episode with a short summary in an Episode list table.
  async function seasonPage(s, sn){
    const k = 'sywl:' + s.id + ':' + sn; let v = await IDB.get(k); if (v || !navigator.onLine) return v;
    const base = s.n.replace(/[#<>[\]{}|]/g, ''), t = [base + ' season ' + sn, base + ' series ' + sn, base + ' (season ' + sn + ')', base + ' (series ' + sn + ')', 'List of ' + base + ' episodes', base + ' (TV series) season ' + sn];
    v = {a: '', e: {}};
    try{
      const r = await getJ(API + 'action=query&prop=revisions&rvprop=content&rvslots=main&redirects=1&titles=' + encodeURIComponent(t.join('|')));
      const pages = ((r.query && r.query.pages) || []).filter(p => p.revisions);
      const se = s.s.find(x => x.n == sn) || {e: []};
      pages.sort((a, b) => t.indexOf(a.title) - t.indexOf(b.title));
      for (const p of pages){
        const txt = p.revisions[0].slots.main.content, isList = /^List of/.test(p.title);
        // On a list page, only this season's section counts.
        let body = txt; if (isList){ const m = new RegExp('\\n==+\\s*(Season|Series)\\s+' + sn + '\\b[^\\n]*==+\\s*\\n([\\s\\S]*?)(?=\\n==[^=]|$)', 'i').exec(txt); if (!m) continue; body = m[2]; }
        const rows = body.split(/\{\{\s*Episode list/i).slice(1).map(ch => {
          const f = k => { const m = new RegExp('\\|\\s*' + k + '\\s*=([\\s\\S]*?)(?=\\n\\s*\\|\\s*[A-Za-z_0-9]+\\s*=|\\n\\s*\\}\\}|$)').exec(ch); return m ? m[1].trim() : ''; };
          return {n: +(f('EpisodeNumber2').match(/\d+/) || [0])[0], t: nm(clean(f('Title'))), x: clean(f('ShortSummary').replace(/\{\{[\s\S]*?\}\}/g, '')).trim()};
        }).filter(x => x.x);
        if (!rows.length) continue;
        se.e.forEach(ep => { const hit = rows.find(x => x.t && x.t === nm(ep[2])) || rows.find(x => x.n === ep[0]); if (hit) v.e[ep[0]] = hit.x; });
        if (Object.keys(v.e).length){ v.a = p.title; break; }
      }
    }catch(e){ return null; }
    await IDB.set(k, v); return v;
  }
  return {wire, search, run, place, clear, open, plotFor, seasonPage, plotOf};
})();

/* ---------- Watchlist: Not Yet and Watched ----------
   (Older lists may hold 'watching'; it reads as Not Yet.)
   Stored per show as {st, t, p}: st is next / watching / watched ('' once removed, kept so removals sync),
   t is when it last changed (newest wins when syncing), p orders Up Next. Rides along in the ratings gist. */
const WL = (function(){
  let D = LS.get('wl', {}), seed = 0;
  const NAME = {next: 'Not Yet', watched: 'Watched'};
  const get = id => { const st = (D[id] && D[id].st) || ''; return st === 'watching' ? 'next' : st; };
  function list(st){
    return Object.keys(D).filter(id => (D[id].st === st || (st === 'next' && D[id].st === 'watching')) && S.byId[id]).sort((a, b) => st === 'next' ? (D[a].p || 0) - (D[b].p || 0) : (D[b].t || 0) - (D[a].t || 0)).map(id => S.byId[id]);
  }
  function count(){ const n = list('next').length, el = $('#wl-n'); if (el) el.textContent = n ? String(n) : ''; }
  function save(){ LS.set('wl', D); count(); Sync.soon(); }
  function refresh(id){
    renderList(); if (S.current === id){ const c = $('#wl-ctl'); if (c) c.innerHTML = control(id); }
    if (S.tab === 'wl') render(); if (S.tab === 'top') TOP.render(); if (S.tab === 'like') LIKE.renderTab(); DISC.refresh();
  }
  function set(id, st, opts){
    opts = opts || {}; id = +id; const prev = Object.assign({}, D[id] || {}), s = S.byId[id];
    D[id] = {st: st || '', t: Date.now(), p: st === 'next' && prev.st !== 'next' && prev.st !== 'watching' ? (opts.top ? topP() : Date.now()) : (prev.p || Date.now())};
    save(); refresh(id);
    // Marking a show watched goes straight to the rating picker, so no toast covers it.
    if (!opts.quiet && s && !(st === 'watched' && !opts.noRate)) toast(st ? (prev.st ? 'Moved ' + s.n + ' back to Not Yet' : 'Added ' + s.n + ' to your watchlist') : 'Removed ' + s.n + ' from your watchlist',
      () => { if (prev.st) D[id] = Object.assign(prev, {t: Date.now()}); else D[id] = {st: '', t: Date.now(), p: prev.p || 0}; save(); refresh(id); });
    if (st === 'watched' && !opts.noRate) rate(id);
  }
  function topP(){ const ps = list('next').map(s => D[s.id].p || 0); return ps.length ? Math.min.apply(null, ps) - 1 : Date.now(); }
  function tag(id){ const st = get(id);
    return st === 'watched' ? '<span class="wl-tag done" title="Watched">✓</span>' : st === 'next' ? '<span class="wl-tag" title="On your watchlist, not watched yet">🔖</span>' : ''; }
  function plus(id){ const st = get(id), lab = st === 'watched' ? 'Watched' : st ? 'Not Yet' : 'Watchlist';
    return '<span class="wl-add' + (st ? ' in' : '') + (st === 'watched' ? ' done' : '') + '" role="button" tabindex="0" data-wl="' + id + '" aria-label="' + (st ? NAME[st] + ' on your watchlist: change' : 'Add to watchlist') + '"><b aria-hidden="true">' + (st === 'watched' ? '✓' : st ? '🔖' : '＋') + '</b><small>' + lab + '</small></span>'; }
  function control(id){ const st = get(id);
    if (!st) return '<div class="wl-ctl"><button class="btn wl-big" data-wlset="next" data-id="' + id + '">＋ Add to Watchlist</button></div>';
    return '<div class="wl-ctl" role="group" aria-label="Watchlist">' + ['next', 'watched'].map(k => '<button class="wl-seg" data-wlset="' + k + '" data-id="' + id + '" aria-pressed="' + (st === k) + '">' + (k === 'watched' ? '✓ ' : '🔖 ') + NAME[k] + '</button>').join('') +
      '<button class="wl-seg wl-x" data-wlset="" data-id="' + id + '" aria-label="Remove from watchlist">✕</button></div>'; }
  // Sheets: change the status, then a quick 1 to 10 rating in the grid colors once watched.
  function sheet(html){ const tt = $('#toast'); if (tt) tt.className = ''; const el = $('#wl-sheet'); el.innerHTML = '<div class="sheet-back" data-wlclose></div><div class="sheet wl-sh" role="dialog" aria-modal="true">' + html + '</div>'; el.hidden = false; document.body.classList.add('noscroll'); }
  function close(){ const el = $('#wl-sheet'); if (!el || el.hidden) return; el.hidden = true; el.innerHTML = ''; if (!$('#ep-sheet') || $('#ep-sheet').hidden) document.body.classList.remove('noscroll'); }
  function menu(id){ const s = S.byId[id], st = get(id); if (!s) return;
    sheet('<h3>' + esc(s.n) + '</h3><div class="wl-opts">' + ['next', 'watched'].map(k => '<button class="wl-opt" data-wlset="' + k + '" data-id="' + id + '" aria-pressed="' + (st === k) + '">' + (k === 'watched' ? '✓ Watched' : '🔖 Not Yet Watched') + '</button>').join('') +
      '<button class="wl-opt wl-rm" data-wlset="" data-id="' + id + '">Remove from Watchlist</button><button class="wl-opt wl-cancel" data-wlclose>Cancel</button></div>'); }
  function rate(id){ const s = S.byId[id]; if (!s) return; const mine = S.my[id] || 0;
    sheet('<h3>How was ' + esc(s.n) + '?</h3>' + reactHTML(id, true) + '<p class="note">Or rate it 1 to 10:</p><div class="wl-rate">' +
      Array.from({length: 10}, (_, i) => { const v = i + 1, c = color(v); return '<button data-wlrate="' + v + '" data-id="' + id + '" style="background:' + c[0] + ';color:' + c[1] + '" aria-pressed="' + (mine === v) + '">' + v + '</button>'; }).join('') +
      '</div><button class="wl-opt wl-cancel" data-wlclose>Skip</button>'); }
  function rowHTML(s){ const st = get(s.id);
    return '<div class="wl-item"><button class="wl-open" data-open="' + s.id + '">' + badge(s._score) + '<span><b>' + esc(s.n) + '</b><small>' + esc([years(s), s.net].filter(Boolean).join(' · ')) + (S.my[s.id] ? ' · you: ' + S.my[s.id] : '') + '</small></span></button>' +
      '<span class="wl-acts">' + (st === 'next' ? '<button class="btn small" data-wltop="' + s.id + '" aria-label="Move to top">↑</button><button class="btn small" data-wlset="watched" data-id="' + s.id + '">✓ Watched</button>' : '<button class="btn small" data-wlrateopen="' + s.id + '">' + (S.myQ[s.id] ? QK[S.myQ[s.id]].e + ' ' + QK[S.myQ[s.id]].l : S.my[s.id] ? 'Rated ' + S.my[s.id] : 'Rate') + '</button>') +
      '<button class="btn small" data-wlmenu="' + s.id + '" aria-label="More">⋯</button></span></div>'; }
  function picks(n){
    const mine = Object.keys(S.my).filter(id => S.my[id] >= 8 && S.byId[id]).map(Number);
    const saved = Object.keys(D).filter(id => D[id].st && S.byId[id] && (D[id].st !== 'watched' || (S.my[id] || 0) >= 7)).map(Number);
    let seeds = Array.from(new Set(mine.concat(saved))).slice(0, 24), recs;
    if (seeds.length) recs = LIKE.recommend(seeds, 80).map(r => ({s: r.s, sc: r.sc + BINGE.score(r.s) / 60, why: r.why, from: r.from}));
    else recs = S.shows.filter(s => s._nr >= 8 && s._score >= 8).map(s => ({s, sc: s._score + BINGE.score(s) / 40, why: [], from: null}));
    recs = recs.filter(r => !get(r.s.id) && !S.my[r.s.id]).sort((a, b) => b.sc - a.sc).slice(0, 30);
    // A little variety each time, but always from the best matches.
    const r = rng(seed); for (let i = recs.length - 1; i > 0; i--){ if (r() < 0.35){ const j = Math.floor(r() * (i + 1)); [recs[i], recs[j]] = [recs[j], recs[i]]; } }
    return recs.slice(0, n);
  }
  function addRow(s){ const st = get(s.id);
    return '<div class="wl-item"><button class="wl-open" data-open="' + s.id + '">' + badge(s._score) + '<span><b>' + esc(s.n) + '</b><small>' + esc([years(s), s.net].filter(Boolean).join(' · ')) + '</small></span></button>' +
      (st ? '<span class="wl-added">✓ ' + NAME[st] + '</span>' : '<button class="btn small primary" data-wlset="next" data-id="' + s.id + '">＋ Add</button>') + '</div>'; }
  function search(){
    const box = $('#wl-sres'), q = norm(($('#wl-q') || {}).value || ''); if (!box) return;
    if (!q){ box.innerHTML = ''; return; }
    const hits = S.shows.filter(s => s._key.includes(q)).sort((a, b) => (b._key.startsWith(q) - a._key.startsWith(q)) || (b.w || 0) - (a.w || 0)).slice(0, 8);
    box.innerHTML = hits.length ? '<div class="wl-list wl-sres">' + hits.map(addRow).join('') + '</div>' : '<p class="muted">No show by that name in Season Grid yet.</p>';
  }
  function empty(){ return !Object.keys(D).some(id => D[id].st && S.byId[id]); }
  function render(){
    const out = $('#wl-lists'); if (!out) return;
    const none = empty();
    $('#wl-title').textContent = none ? '🔖 Create Your Watchlist' : '🔖 Your Watchlist';
    $('#wl-intro').innerHTML = none ? 'Keep track of what to watch next. Search for shows and tap <b>＋ Add</b>, as many as you like, or start with a few picks below.' : 'Two lists, nothing to manage: shows you have <b>Not Yet</b> watched, and shows you have <b>Watched</b>. Tap <b>✓ Watched</b> when you have seen one and say how you liked it.';
    $('#wl-share').hidden = none; $('#wl-next-panel').hidden = none; $('#wl-find-l').textContent = none ? 'Find shows to add' : 'Add a show';
    search();
    if (none){
      out.innerHTML = '<h4 class="wl-h">✨ Popular Picks to Start</h4><div class="wl-picks">' + picks(8).map(r => '<div class="wl-pick"><button class="tile" data-open="' + r.s.id + '">' + miniGrid(r.s) + '<b>' + esc(r.s.n) + '</b><span>' + esc(years(r.s)) + ' · ' + fmt(r.s._score) + '</span></button><button class="btn small primary wl-pick-add" data-wlset="next" data-id="' + r.s.id + '">＋ Add</button></div>').join('') + '</div>';
      return;
    }
    const sec = (st, h, empty) => { const l = list(st); return '<h4 class="wl-h">' + h + ' <span class="muted">' + l.length + '</span></h4>' + (l.length ? '<div class="wl-list">' + l.map(rowHTML).join('') + '</div>' : '<p class="muted wl-empty">' + empty + '</p>'); };
    out.innerHTML = sec('next', '🔖 Not Yet Watched', 'Nothing yet. Tap ＋ on any show, or pick one from Watch This Next below.') + sec('watched', '✓ Watched', 'Tap ✓ Watched on a show once you have seen it.');
    $('#wl-next').innerHTML = '<div class="wl-picks">' + picks(8).map(r => '<div class="wl-pick"><button class="tile" data-open="' + r.s.id + '">' + miniGrid(r.s) + '<b>' + esc(r.s.n) + '</b><span>' + esc(years(r.s)) + ' · ' + fmt(r.s._score) + (BINGE.score(r.s) >= 70 ? ' · 🍿' : '') + '</span>' +
      (r.from ? '<small class="why">Like ' + esc(r.from.n) + '</small>' : '') + '</button><button class="btn small primary wl-pick-add" data-wlset="next" data-id="' + r.s.id + '">＋ Add</button></div>').join('') + '</div>';
  }
  function top(){ return list('next')[0] || null; }
  // Sync: newest change per show wins.
  function data(){ return D; }
  function merge(R){
    let changedLocal = false, needPush = false;
    new Set(Object.keys(R).concat(Object.keys(D))).forEach(id => {
      const L = D[id], r = R[id];
      if (r && (!L || (r.t || 0) > (L.t || 0))){ if (!L || L.st !== r.st || L.p !== r.p) changedLocal = true; D[id] = {st: r.st || '', t: r.t || 0, p: r.p || 0}; }
      else if (L && (!r || (L.t || 0) > (r.t || 0) || L.st !== r.st)) needPush = true;
    });
    if (changedLocal){ LS.set('wl', D); count(); }
    return {changedLocal, needPush};
  }
  // Share by link: the shows not watched yet, as TVmaze ids after #wl=
  async function share(){
    const ids = list('next').map(s => s.id);
    if (!ids.length){ toast('Add a few shows to your watchlist first.'); return; }
    const url = APP_URL + '#wl=' + ids.join('.');
    linkSheet({title: 'My Season Grid watchlist', text: ids.length + ' shows I want to watch:', url, note: 'Anyone who opens this link sees your ' + ids.length + ' shows and can add them to their own watchlist.'});
  }
  function fromLink(){
    const m = /[#&]wl=([\d.]+)/.exec(location.hash); if (!m) return;
    history.replaceState(null, '', location.pathname + location.search);
    const shows = m[1].split('.').map(Number).filter(id => S.byId[id]).slice(0, 60).map(id => S.byId[id]); if (!shows.length) return;
    const go = () => sheet('<h3>A shared watchlist</h3><p class="note">' + shows.length + ' show' + (shows.length > 1 ? 's' : '') + ' from a friend. Add them all to your watchlist, or tap one to look first.</p><div class="wl-list">' +
      shows.map(s => '<div class="wl-item"><button class="wl-open" data-open="' + s.id + '" data-wlclose>' + badge(s._score) + '<span><b>' + esc(s.n) + '</b><small>' + esc([years(s), s.net].filter(Boolean).join(' · ')) + '</small></span></button>' + (get(s.id) ? '<span class="muted" style="font-size:13px">' + NAME[get(s.id)] + '</span>' : '') + '</div>').join('') +
      '</div><div class="wl-opts"><button class="wl-opt wl-all" data-wladdall="' + shows.map(s => s.id).join('.') + '">＋ Add All to My Watchlist</button><button class="wl-opt wl-cancel" data-wlclose>Not Now</button></div>');
    if ($('#splash')){ const t = setInterval(() => { if (!$('#splash')){ clearInterval(t); go(); } }, 300); } else go();
  }
  function wire(){
    document.addEventListener('click', e => {
      const t = e.target;
      const a = t.closest('[data-wl]'); if (a){ e.preventDefault(); e.stopPropagation(); const id = +a.dataset.wl; if (get(id)) menu(id); else set(id, 'next'); return; }
      const st = t.closest('[data-wlset]'); if (st){ e.preventDefault(); e.stopPropagation(); const id = +st.dataset.id, k = st.dataset.wlset; close(); if (k && get(id) === k && k !== 'watched') return; set(id, k); return; }
      const r = t.closest('[data-wlrate]'); if (r){ e.preventDefault(); e.stopPropagation(); const id = +r.dataset.id; close(); setRating(id, +r.dataset.wlrate); refreshRatings(id); if (S.tab === 'wl') render(); return; }
      const rx = t.closest('[data-react]'); if (rx){ e.preventDefault(); e.stopPropagation(); const id = +rx.dataset.id; close(); MINE_OPEN = null; setReaction(id, rx.dataset.react); if (S.tab === 'wl') render(); DISC.refresh(); if (S.current === id) renderDetail(); return; }
      const ro = t.closest('[data-wlrateopen]'); if (ro){ e.stopPropagation(); rate(+ro.dataset.wlrateopen); return; }
      const mn = t.closest('[data-wlmenu]'); if (mn){ e.stopPropagation(); menu(+mn.dataset.wlmenu); return; }
      const tp = t.closest('[data-wltop]'); if (tp){ e.stopPropagation(); const id = +tp.dataset.wltop; D[id].p = topP(); D[id].t = Date.now(); save(); render(); return; }
      const all = t.closest('[data-wladdall]'); if (all){ e.stopPropagation(); const ids = all.dataset.wladdall.split('.').map(Number).filter(id => !get(id)); ids.forEach(id => { D[id] = {st: 'next', t: Date.now(), p: Date.now() + ids.indexOf(id)}; }); save(); close(); refresh(0); toast('Added ' + ids.length + ' show' + (ids.length === 1 ? '' : 's') + ' to your watchlist'); return; }
      const gt = t.closest('[data-gotab]'); if (gt){ e.stopPropagation(); setTab(gt.dataset.gotab); return; }
      if (t.closest('[data-wlclose]')){ close(); if (!t.closest('[data-open]')) e.stopPropagation(); }
    }, true);
    document.addEventListener('keydown', e => { const a = e.target.closest && e.target.closest('[data-wl]'); if (a && (e.key === 'Enter' || e.key === ' ')){ e.preventDefault(); a.click(); } if (e.key === 'Escape' && $('#wl-sheet') && !$('#wl-sheet').hidden){ e.stopImmediatePropagation(); close(); } }, true);
    $('#wl-share').addEventListener('click', share);
    $('#wl-q').addEventListener('input', search);
    $('#wl-more').addEventListener('click', () => { seed++; render(); });
  }
  return {get, tag, plus, control, render, count, top, list, data, merge, fromLink, wire, set, empty};
})();

/* ---------- Discover: what should I watch next? (the home page) ----------
   Picks come from the shows you liked (rated 7 or more, or Loved It / Liked It), matched on genre, tags, themes,
   cast and tone (LIKE.recommend), nudged by critics who agree with you and by how well each show rated.
   Narrow them with a name search, genre, sub-genre, a lowest rating, Quick Binge or Hidden Gems.
   Shows you rated, saved to your list or said "Not for me" to stay out (a name search still finds them).
   New here: tap a few shows you loved first. */
const DISC = (function(){
  let lim = 12, setup = false, cache = null, cacheKey = '', built = '';
  const F = Object.assign({q: '', genre: '', sub: '', min: 0, extra: ''}, LS.get('discF', {}));
  const saveF = () => LS.set('discF', {genre: F.genre, sub: F.sub, min: F.min, extra: F.extra});
  const hours = s => (s._neps || 0) * (s.rt || 30) / 60;
  const EXTRA = {short: s => hours(s) > 0 && hours(s) <= 20, gems: s => (s.w || 100) < 93 && (s._score || 0) >= 7.8};
  const ok = s => s._nr >= 6 && s._score;
  const liked = () => Object.entries(S.my).filter(([id, v]) => v >= 7 && S.byId[id]).sort((a, b) => b[1] - a[1] || (S.myT[b[0]] || 0) - (S.myT[a[0]] || 0)).map(([id]) => +id);
  const nope = () => LS.get('discNo', []);
  const picks = () => LS.get('dsPicks', []).filter(id => S.byId[id]);
  function starting(){ return setup || (liked().length < 3 && !LS.get('discSkip', false)); }
  // The matches for your taste, worked out once per set of liked shows.
  function recs(){
    const seeds = liked().slice(0, 30), key = seeds.join('.') + '|' + Object.keys(S.my).length;
    if (key === cacheKey && cache) return cache;
    cacheKey = key;
    const r = seeds.length ? LIKE.recommend(seeds, 400).map(r => ({s: r.s, sc: r.sc + ((r.s._score || 7) - 7.5) * 0.3 + (BINGE.score(r.s) >= 70 ? 0.1 : 0), why: r.why, from: r.from})) : [];
    cache = {list: r, by: {}}; r.forEach(x => { cache.by[x.s.id] = x; });
    return cache;
  }
  const fits = s => (!F.genre || (s._broad || []).includes(F.genre)) && (!F.sub || (s._sub || []).includes(F.sub)) && (!F.min || (s._score || 0) >= F.min) && (!F.extra || EXTRA[F.extra](s));
  function list(){
    const R = recs(), q = norm(F.q);
    // A name search looks through every show, picks first, and also finds ones you rated or saved.
    if (q) return S.shows.filter(s => s._key.includes(q) && fits(s))
      .sort((a, b) => (b._key.startsWith(q) - a._key.startsWith(q)) || ((R.by[b.id] ? R.by[b.id].sc + 5 : 0) - (R.by[a.id] ? R.by[a.id].sc + 5 : 0)) || (b.w || 0) - (a.w || 0))
      .map(s => R.by[s.id] || {s, sc: -1, why: [], from: null});
    const no = new Set(nope());
    const free = s => !S.my[s.id] && !WL.get(s.id) && !no.has(s.id) && fits(s);
    let out = R.list.filter(r => free(r.s) && ok(r.s)).sort((a, b) => b.sc - a.sc);
    // Not enough matches with these filters (or nothing liked yet): fill with the best rated shows that fit.
    if (out.length < lim + 12){
      const have = new Set(out.map(r => r.s.id));
      out = out.concat(S.shows.filter(s => !have.has(s.id) && free(s) && s._nr >= 8 && s._score >= Math.max(7.6, F.min))
        .sort((a, b) => (b._score + (b.w || 80) / 60) - (a._score + (a.w || 80) / 60)).map(s => ({s, sc: -1, why: [], from: null})));
    }
    return out;
  }
  function whyHTML(r){ const s = r.s;
    const mine = S.my[s.id] ? 'You rated it ' + S.my[s.id] : WL.get(s.id) === 'next' ? 'On your watchlist' : WL.get(s.id) === 'watched' ? 'You watched it' : '';
    if (mine) return '<p class="dc-why"><b>' + mine + '</b></p>';
    if (!r.from) return '<p class="dc-why">' + (F.extra === 'gems' ? 'Highly rated, and fewer people know it' : 'One of the best rated shows' + (F.genre ? ' in ' + esc(F.sub || F.genre) : '')) + '</p>';
    const q = S.myQ[r.from.id], v = S.my[r.from.id] || 0;
    return '<p class="dc-why">Because you ' + (q === 'love' || v >= 9 ? 'loved' : 'liked') + ' <b>' + esc(r.from.n) + '</b>' + (r.why && r.why[0] ? '<small>' + esc(r.why.slice(0, 2).join(' · ')) + '</small>' : '') + '</p>';
  }
  function card(r){ const s = r.s, st = WL.get(s.id);
    return '<div class="dc" data-dc="' + s.id + '"><button class="tile dc-tile" data-open="' + s.id + '">' + tileBody(s) + '</button>' +
      '<div class="dc-info"><small class="dc-meta">' + esc([s.net, (s._broad || s.g || []).slice(0, 2).join(', '), s._neps ? s._neps + ' episodes' : ''].filter(Boolean).join(' · ')) + (BINGE.score(s) >= 70 ? ' · 🍿 Binge-worthy' : '') + '</small>' + whyHTML(r) +
      '<div class="dc-acts">' + (st ? '' : '<button class="btn small primary" data-wlset="next" data-id="' + s.id + '">＋ Watchlist</button>') + (S.my[s.id] ? '' : '<button class="btn small" data-dseen="' + s.id + '">✓ Seen It</button><button class="btn small dc-no" data-dno="' + s.id + '" aria-label="Not for me: hide ' + esc(s.n) + '">✕ Not for Me</button>') + '</div></div></div>';
  }
  /* ---- New here: tap the shows you loved. Chips sit in columns and stay where they are when tapped. ---- */
  function startHTML(){
    const p = picks(), q = norm(($('#ds-q') || {}).value || ''), adding = liked().length >= 3;
    let pool = q ? S.shows.filter(s => s._key.includes(q)).sort((a, b) => (b._key.startsWith(q) - a._key.startsWith(q)) || (b.w || 0) - (a.w || 0)).slice(0, 24)
      : S.shows.filter(s => s._nr >= 8 && (s.w || 0) >= 95 && s._score >= 7.5).sort((a, b) => (b.w || 0) - (a.w || 0) || b._score - a._score).slice(0, 48);
    // Shows picked from an earlier search go at the end, so nothing jumps around.
    if (!q){ const ids = new Set(pool.map(s => s.id)); pool = pool.concat(p.filter(id => !ids.has(id)).map(id => S.byId[id])); }
    return '<div class="ds-chips" id="ds-list">' + (pool.length ? pool.map(s => { const on = p.includes(s.id);
        return '<button type="button" class="fav-chip" data-dspick="' + s.id + '" aria-pressed="' + on + '"><span class="ds-ck" aria-hidden="true">' + (on ? '✓' : '') + '</span><span class="ds-n">' + esc(s.n) + '</span>' + (S.my[s.id] ? '<small>you: ' + S.my[s.id] + '</small>' : s.y ? '<small>' + esc(String(s.y).slice(0, 4)) + '</small>' : '') + '</button>'; }).join('') : '<p class="note">No show by that name in Season Grid yet.</p>') + '</div>';
  }
  function barHTML(){
    const p = picks(), adding = liked().length >= 3;
    return '<span>' + (p.length ? p.length + ' picked' : 'None picked yet') + (p.length < 3 && !adding ? ' · pick at least ' + (3 - p.length) + ' more' : '') + '</span>' +
      '<button type="button" class="btn primary" data-dsgo="1"' + (p.length >= 3 || (adding && p.length) ? '' : ' disabled') + '>' + (adding ? 'Update My Picks' : 'Find My Next Show') + '</button>';
  }
  function markPick(id){ const on = picks().includes(id);
    $$('[data-dspick="' + id + '"]').forEach(b => { b.setAttribute('aria-pressed', on); b.querySelector('.ds-ck').textContent = on ? '✓' : ''; });
    $('#ds-bar').innerHTML = barHTML(); }
  /* ---- Filters on the picks page ---- */
  function subs(){ const set = new Set(); S.shows.forEach(s => { if (!F.genre || (s._broad || []).includes(F.genre)) (s._sub || []).forEach(x => set.add(x)); }); return Array.from(set).sort(); }
  function genres(){ const set = new Set(); S.shows.forEach(s => (s._broad || []).forEach(x => set.add(x))); return Array.from(set).sort(); }
  const opt = (v, l, cur) => '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(l) + '</option>';
  const minLabel = () => F.min ? F.min.toFixed(1) + ' and up' : 'Any';
  function ctlHTML(){
    if (F.sub && !subs().includes(F.sub)) F.sub = '';
    return '<div class="dn-ctl"><span class="qwrap dn-q"><input type="search" id="dn-q" placeholder="Search for a show…" autocomplete="off" aria-label="Search for a show" value="' + esc(F.q) + '"><button type="button" class="qclear" id="dn-qx" aria-label="Clear search"' + (F.q ? '' : ' hidden') + '>✕</button></span>' +
      '<label class="dn-sel"><span>Genre</span><select id="dn-genre">' + opt('', 'Any genre', F.genre) + genres().map(g => opt(g, g, F.genre)).join('') + '</select></label>' +
      '<label class="dn-sel"><span>Sub-genre</span><select id="dn-sub">' + opt('', 'Any sub-genre', F.sub) + subs().map(g => opt(g, g, F.sub)).join('') + '</select></label>' +
      '<label class="dn-rng"><span>Rating <b id="dn-min-l">' + minLabel() + '</b></span><input type="range" id="dn-min" min="0" max="9.5" step="0.5" value="' + F.min + '" aria-label="Lowest series rating"><span class="dn-rng-k" aria-hidden="true"><i>Any</i><i>5</i><i>7</i><i>9.5</i></span></label>' +
      '<div class="dn-extra" role="group" aria-label="More"><button type="button" class="chip" data-dextra="short" aria-pressed="' + (F.extra === 'short') + '">⏱️ Quick Binge</button><button type="button" class="chip" data-dextra="gems" aria-pressed="' + (F.extra === 'gems') + '">💎 Hidden Gems</button>' +
      '<button type="button" class="linkish dn-reset" data-dreset="1"' + (F.genre || F.sub || F.min || F.extra || F.q ? '' : ' hidden') + '>Clear filters</button></div></div>';
  }
  function outHTML(){
    const all = list(), shown = all.slice(0, lim);
    return (F.q ? '<p class="dn-count">' + (all.length ? all.length + ' show' + (all.length === 1 ? '' : 's') + ' match “' + esc(F.q) + '”' : 'No show matches “' + esc(F.q) + '”' + (F.genre || F.sub || F.min || F.extra ? ' with these filters' : '')) + '</p>' : '') +
      (shown.length ? '<div class="dc-list">' + shown.map(card).join('') + '</div>' : F.q ? '' : '<p class="note">Nothing left with these filters. Try a lower rating or another genre.</p>') +
      (all.length > lim ? '<p class="dn-more"><button type="button" class="btn" data-dmore="1">Show More Picks</button></p>' : '');
  }
  function upHTML(){ const next = WL.list('next'); if (!next.length) return '';
    return '<span class="dn-up-h">🔖 On your watchlist</span>' + next.slice(0, 3).map(s => '<button type="button" class="chip" data-open="' + s.id + '">' + esc(s.n) + '</button>').join('') +
      '<button type="button" class="chip dn-all" data-dgo="wl">' + (next.length > 3 ? 'All ' + next.length + ' ›' : 'Open ›') + '</button>'; }
  function waysHTML(){
    return '<div class="dn-ways"><h3>More ways to find a show</h3><div class="dn-ways-g">' +
      [['look', '🧭', 'I\'m Looking For…', 'Describe it in your own words'], ['like', '💡', 'Like a Show I Love', 'Pick one, see similar shows'], ['top', '🏆', 'Top 25', 'Best in any genre'],
       ['binge', '🍿', 'Binge-Worthy', 'Hard to stop watching'], ['critics', '🎬', 'Critics Who Agree', 'People with your taste'], ['emmys', '🏅', 'Emmy Winners', 'Every award since 1949'],
       ['surprise', '🎲', 'Surprise Me', 'A random great show']].map(([k, i, h, p]) => '<button type="button" class="dn-way" data-dgo="' + k + '"><span aria-hidden="true">' + i + '</span><b>' + h + '</b><small>' + p + '</small></button>').join('') + '</div></div>';
  }
  function render(){
    const el = $('#disc'); if (!el || !S.shows.length) return;
    if (starting()){
      const adding = liked().length >= 3, mode = 'start' + adding;
      if (built !== mode || !$('#ds-q')){ built = mode;
        el.innerHTML = updHTML() + '<div class="ds"><h2>' + (adding ? 'Add shows you\'ve seen' : 'What should I watch next?') + '</h2>' +
          '<p class="ds-p">' + (adding ? 'Tap the shows you liked. They count as Loved It and sharpen your picks.' : 'Tell Season Grid a few shows you loved, and it will find your next one. Pick 5 or more for the best picks.') + '</p>' +
          '<input type="search" id="ds-q" placeholder="Search for a show you\'ve seen" autocomplete="off" aria-label="Search for a show you loved"><div id="ds-body"></div><div class="ds-bar" id="ds-bar"></div>' +
          '<p class="ds-skip"><button type="button" class="linkish" data-dsskip="1">' + (adding ? 'Cancel' : 'Skip for now and show popular picks') + '</button></p></div>';
      }
      $('#ds-body').innerHTML = startHTML(); $('#ds-bar').innerHTML = barHTML();
      return;
    }
    // The heading and filters are drawn once, so typing in the search box never loses its place.
    if (built !== 'picks' || !$('#dn-out')){ built = 'picks';
      el.innerHTML = updHTML() + '<div class="dn-head"><h2>What should I watch next?</h2><p class="dn-sub" id="dn-sub-t"></p></div><div class="dn-up" id="dn-up"></div>' + ctlHTML() + '<div id="dn-out"></div>' + waysHTML();
    }
    const n = liked().length;
    $('#dn-sub-t').innerHTML = (n ? 'Picked for you from the ' + n + ' show' + (n === 1 ? '' : 's') + ' you liked.' : 'Popular, highly rated shows. Tell us what you\'ve seen to make these yours.') +
      ' <button type="button" class="linkish" data-dsadd="1">' + (n ? 'Add shows you\'ve seen' : 'Pick shows you loved') + '</button>';
    const up = $('#dn-up'); up.innerHTML = upHTML(); up.hidden = !up.innerHTML;
    $('#dn-out').innerHTML = outHTML();
    LIKE.pics();
  }
  function refresh(){ if (S.tab === 'disc') render(); }
  function redrawFilters(){ const c = $('.dn-ctl'); if (c){ const y = window.scrollY; c.outerHTML = ctlHTML(); window.scrollTo(0, y); } lim = 12; render(); }
  function finish(){
    const p = picks(); if (!p.length) return;
    let added = 0; p.forEach(id => { if (!S.my[id]){ setRating(id, 9, true); S.myQ[id] = 'love'; added++; } });
    LS.set('my', S.my); LS.set('myT', S.myT); LS.set('myQ', S.myQ); Sync.soon();
    LS.set('dsPicks', []); setup = false; lim = 12; render(); window.scrollTo(0, 0);
    toast(added ? 'Saved ' + added + ' show' + (added === 1 ? '' : 's') + ' as Loved It. Here are your picks.' : 'Here are your picks.');
  }
  function wire(){
    const v = $('#v-disc');
    let qt = 0;
    v.addEventListener('input', e => {
      const id = e.target.id;
      if (id === 'ds-q'){ $('#ds-body').innerHTML = startHTML(); return; }
      if (id === 'dn-q'){ F.q = e.target.value; $('#dn-qx').hidden = !F.q; $('[data-dreset]').hidden = !(F.genre || F.sub || F.min || F.extra || F.q); clearTimeout(qt); qt = setTimeout(() => { lim = 12; $('#dn-out').innerHTML = outHTML(); LIKE.pics(); }, 120); return; }
      if (id === 'dn-min'){ F.min = +e.target.value; $('#dn-min-l').textContent = minLabel(); clearTimeout(qt); qt = setTimeout(() => { saveF(); lim = 12; $('[data-dreset]').hidden = !(F.genre || F.sub || F.min || F.extra || F.q); $('#dn-out').innerHTML = outHTML(); LIKE.pics(); }, 150); }
    });
    v.addEventListener('change', e => {
      if (e.target.id === 'dn-genre'){ F.genre = e.target.value; F.sub = ''; saveF(); redrawFilters(); }
      if (e.target.id === 'dn-sub'){ F.sub = e.target.value; saveF(); redrawFilters(); }
    });
    v.addEventListener('click', e => {
      const t = e.target, hit = sel => t.closest(sel);
      let b;
      if ((b = hit('[data-dspick]'))){ e.stopPropagation(); const id = +b.dataset.dspick; let p = picks(); p = p.includes(id) ? p.filter(x => x !== id) : p.concat(id); LS.set('dsPicks', p); markPick(id); return; }
      if (hit('[data-dsgo]')){ e.stopPropagation(); finish(); return; }
      if (hit('[data-dsskip]')){ e.stopPropagation(); if (!setup) LS.set('discSkip', true); setup = false; LS.set('dsPicks', []); render(); window.scrollTo(0, 0); return; }
      if (hit('[data-dsadd]')){ e.stopPropagation(); setup = true; render(); window.scrollTo(0, 0); return; }
      if (hit('#dn-qx')){ e.stopPropagation(); F.q = ''; $('#dn-q').value = ''; redrawFilters(); return; }
      if ((b = hit('[data-dextra]'))){ e.stopPropagation(); F.extra = F.extra === b.dataset.dextra ? '' : b.dataset.dextra; saveF(); redrawFilters(); return; }
      if (hit('[data-dreset]')){ e.stopPropagation(); Object.assign(F, {q: '', genre: '', sub: '', min: 0, extra: ''}); saveF(); redrawFilters(); return; }
      if (hit('[data-dmore]')){ e.stopPropagation(); lim += 12; render(); return; }
      if ((b = hit('[data-dseen]'))){ e.stopPropagation(); WL.set(+b.dataset.dseen, 'watched', {quiet: true}); return; }
      if ((b = hit('[data-dno]'))){ e.stopPropagation(); const id = +b.dataset.dno, s = S.byId[id]; LS.set('discNo', nope().concat(id)); render();
        toast('Hidden ' + (s ? s.n : 'show') + ' from your picks', () => { LS.set('discNo', nope().filter(x => x !== id)); refresh(); }); return; }
      if ((b = hit('[data-dgo]'))){ e.stopPropagation(); const k = b.dataset.dgo;
        if (k === 'surprise'){ const pool = S.shows.filter(s => s._nr >= 8 && s._score >= 8 && !S.my[s.id]); const s = pool[Math.floor(Math.random() * pool.length)]; if (s){ setTab('browse'); openShow(s.id); } return; }
        setTab(k); return; }
    });
  }
  return {render, refresh, wire};
})();

/* ---------- Menu: Discover, My Shows, Search and Settings, always on one line ---------- */
const MENU = (function(){
  const GROUP = {look: 'discover', tune: 'discover', top: 'discover', binge: 'discover', like: 'discover', emmys: 'discover', find: 'browse', mine: 'wl', critics: 'wl', data: 'more'};
  let open = null;
  function close(){ if (!open) return; $('#dd-' + open).hidden = true; $('[data-dd="' + open + '"]').setAttribute('aria-expanded', 'false'); open = null; }
  function toggle(k){ const was = open; close(); if (was === k) return; open = k; $('#dd-' + k).hidden = false; $('[data-dd="' + k + '"]').setAttribute('aria-expanded', 'true'); }
  function mark(t){
    const top = t === 'browse' && S.backTab ? (GROUP[S.backTab] || S.backTab) : (GROUP[t] || t);
    $$('nav.menu > [data-tab]').forEach(b => b.setAttribute('aria-current', b.dataset.tab === top));
    $$('nav.menu .dd-m [data-tab]').forEach(b => b.setAttribute('aria-current', b.dataset.tab === t));
    $$('nav.menu [data-dd]').forEach(b => b.setAttribute('aria-current', top === b.dataset.dd));
    $$('.seg [data-tab]').forEach(b => b.setAttribute('aria-current', b.dataset.tab === t));
  }
  function quick(k){
    if (k === 'surprise'){ QUICK.show('surprise'); return; }
    if (S.current) closeShow(); setTab('browse');
    const b = $('[data-quick="' + k + '"]'); if (b && b.getAttribute('aria-pressed') !== 'true') QUICK.show(k);
    const out = $('#quick-out'); if (out) setTimeout(() => out.scrollIntoView({block: 'center', behavior: 'smooth'}), 30);
  }
  function wire(){
    const nav = $('nav.menu');
    nav.addEventListener('click', e => {
      const d = e.target.closest('[data-dd]'); if (d){ toggle(d.dataset.dd); return; }
      if (e.target.closest('[data-home]')){ close(); goHome(); return; }
      const t = e.target.closest('[data-tab]'); if (t){ close();
        // The three main tabs start clean: no show left open from before.
        if (t.parentNode === nav && S.current){ OVERVIEW.close(true); S.current = null; renderDetail(); renderList(); }
        setTab(t.dataset.tab, t.parentNode === nav); return; }
      const q = e.target.closest('[data-qk]'); if (q){ close(); quick(q.dataset.qk); return; }
      if (e.target.closest('[data-share]')) close();
    });
    document.addEventListener('click', e => { if (open && !e.target.closest('nav.menu')) close(); }, true);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && open){ close(); e.stopImmediatePropagation(); } }, true);
  }
  return {wire, mark, close};
})();
const THEME = (function(){
  const ORDER = ['dark', 'light'], LABEL = {auto: 'Dark', light: 'Light', dark: 'Dark'}, ICON = {auto: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17a8.5 8.5 0 0 0 0-17z" fill="currentColor"/></svg>', light: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>', dark: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>'};
  const mq = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
  // Starts dark; one tap switches between dark and light.
  const mode = () => LS.get('theme', 'dark') === 'light' ? 'light' : 'dark';
  function apply(){
    const m = mode(), root = document.documentElement;
    root.setAttribute('data-theme', m);
    const dark = m === 'dark';
    const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.setAttribute('content', dark ? '#171a21' : '#ffffff');
    const b = $('#theme-btn'); if (b){ const n = dark ? 'light' : 'dark'; b.innerHTML = '<span aria-hidden="true">' + ICON[n] + '</span>' + (dark ? 'Light Mode' : 'Dark Mode'); b.setAttribute('aria-label', 'Switch to ' + n + ' mode'); }
  }
  function next(){ const n = mode() === 'dark' ? 'light' : 'dark'; LS.set('theme', n); apply(); }
  if (mq && mq.addEventListener) mq.addEventListener('change', apply);
  return {apply, next};
})();

async function boot(){
  THEME.apply(); SETUP.fromURL();
  SPLASH.start();
  wire();
  let shows = await IDB.get('shows'); const meta = await IDB.get('meta');
  let base = null;
  try{ base = await fetch('data.json').then(r => r.ok ? r.json() : null); }catch(e){}
  if (base && (!shows || !meta || (base.fetched > (meta.fetched||'') && !meta.local))){
    // merge: keep shows the user added that the bundled file lacks
    const ids = new Set(base.shows.map(s=>s.id));
    shows = base.shows.concat((shows||[]).filter(s => !ids.has(s.id)));
    META = {fetched: base.fetched};
  } else {
    META = meta || {};
    // Even when this device's copy is newer, pick up any bundled show it doesn't have.
    if (base && shows){ const have = new Set(shows.map(s => s.id)); const add = base.shows.filter(s => !have.has(s.id)); if (add.length) shows = shows.concat(add); }
  }
  if (!shows){ $('#list').innerHTML = '<div class="empty">Couldn\'t load the show data. Open the app once while online.</div>'; return; }
  await FILL.load();
  S.egg = enrich(EGG.show); S.shows = shows.filter(s => !EGG.is(s.id)).map(enrich); index();
  S.extra = (await IDB.get('extra')) || {};
  S.imported = (await IDB.get('imported')) || [];
  if (base) saveShows();
  buildFilterOptions(); renderList(); renderDetail(); renderSyncPanel(); ATHOME.check(); Sync.run(); FAV.render(); DISC.render(); WL.count(); SPLASH.upNext(); SPLASH.relabel(); WL.fromLink(); FRIENDS.fromLink(); setTimeout(SPLASH.warm, 5000); CAST.load().then(() => { if (S.current) renderDetail(); }); checkForUpdate();
  EMMY.load().then(() => TAGS.load()).then(() => { buildFilterOptions(); renderList(); renderDetail(); if (S.tab === 'emmys') EMMY.renderTab(); });
}
/* ---------- updates ----------
   version.json is fetched straight from the server (no cache). When it names a newer version,
   a banner offers to update: it refreshes the service worker, then reloads the page. */
let SW_REG = null;
async function checkForUpdate(manual){
  const el = $('#update-status');
  if (!navigator.onLine){ if (manual && el) el.textContent = 'You\'re offline. Connect to check for updates.'; return; }
  try{
    const v = await fetch('version.json?t=' + Date.now(), {cache: 'no-store'}).then(r => r.ok ? r.json() : null);
    if (SW_REG) SW_REG.update().catch(() => {});
    if (v && +v.version > +APP_VERSION){ showUpdate(v); if (el) el.textContent = 'Version ' + (v.label || v.version) + ' is available.'; }
    else if (manual && el) el.textContent = 'You have the latest version (' + APP_LABEL + ').';
  }catch(e){ if (manual && el) el.textContent = 'Could not check right now.'; }
}
function showUpdate(v){
  if (!UPD){ UPD = v;
    const sc = $('#splash .sp-c'); if (sc && !sc.querySelector('[data-update]')) sc.insertAdjacentHTML('beforeend', updHTML());
    if (!S.current) renderDetail(); renderList(); }
  const b = $('#update-banner'); if (!b || !b.hidden) return;
  b.innerHTML = '<span><b>Version ' + esc(v.label || v.version) + ' is ready.</b> ' + esc(v.note || '') + '</span><button class="btn small primary" id="do-update">Update now</button>';
  b.hidden = false;
}
async function applyUpdate(){
  const btn = $('#do-update'); if (btn){ btn.disabled = true; btn.textContent = 'Updating…'; }
  $$('[data-update]').forEach(x => { x.disabled = true; x.innerHTML = '<b>Updating…</b>'; });
  try{
    if (SW_REG){ await SW_REG.update(); }
    // Drop the cached app files (not pictures) so the reload fetches fresh copies.
    const keys = await caches.keys(); await Promise.all(keys.filter(k => k !== 'sg-img').map(k => caches.delete(k)));
  }catch(e){}
  location.reload();
}
if ('serviceWorker' in navigator){
  try{ navigator.serviceWorker.register('sw.js', {updateViaCache: 'none'}).then(reg => { SW_OK = true; SW_REG = reg; }, () => {}); }catch(e){}
}
// Test runs (?nosplash) can reach the search directly.
if (/nosplash/.test(location.search)) window.SG = {FIND, S, SYNO, IDB, epDetail, openShow, setTab, closeSheet, DISC, WL, closeShow};
boot();
})();
