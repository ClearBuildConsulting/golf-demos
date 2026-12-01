import * as THREE from 'three';
import { createSky, solarPosition } from './sky.js';
import { createLightBake } from './lightbake.js';
import { buildCore, buildTerrain, buildWater } from './terrain.js';
import { buildGrass } from './grass.js';
import { buildVegetation, buildBuildings, buildHoleFurniture } from './props.js';
import { createTour, pickGround } from './tour.js';

// Which hole to show. Local preview: ?hole=<folder under data/>, e.g. ?hole=seascale-01.
// A published page carries exactly one hole, served at ./data/hole/ (see pipeline/make_club_page.py).
const HOLE = new URLSearchParams(location.search).get('hole');
const DATA = './data/' + (HOLE && /^[a-z0-9-]+$/.test(HOLE) ? HOLE : 'hole') + '/';
const YD = 1.0936133;
const $ = (id) => document.getElementById(id);
const status = (msg, pct) => { $('status').textContent = msg; $('bar').style.width = pct + '%'; };
const yd = (m) => Math.round(m * YD);

async function boot() {
  status('Loading the terrain survey', 8);
  const meta = await (await fetch(DATA + 'hole.json')).json();
  // optional: the club's own scorecard figures, entered by hand; when present they lead and measured figures are labelled as measured
  const card = await fetch(DATA + 'card.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  // club name and hole number come from the data pack, so one page serves any club
  const clubName = (card && card.club) || meta.course, holeLabel = 'Hole ' + meta.hole;
  for (const id of ['club', 'lclub']) $(id).textContent = clubName;
  for (const id of ['title', 'ltitle']) $(id).textContent = holeLabel;
  if (document.title === 'Golf Hole Guide') document.title = clubName.replace(/ Golf Club$/, '') + ' ' + holeLabel;
  const names = ['dtm', 'cast', 'veg', 'mid', 'far'];
  // the grids travel as base64 text so any static host can serve them
  const unpack = (t) => { const b = atob(t.trim()); const u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u.buffer; };
  const bufArr = await Promise.all(names.map((n) => fetch(DATA + n + '.b64.txt').then((r) => { if (!r.ok) throw new Error(n + ' grid ' + r.status); return r.text(); }).then(unpack)));
  const bufs = Object.fromEntries(names.map((n, i) => [n, bufArr[i]]));
  status('Loading the course layout', 30);
  const loader = new THREE.TextureLoader();
  const loadTex = (f) => loader.loadAsync(DATA + f).then((t) => { t.colorSpace = THREE.NoColorSpace; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = 8; return t; });
  const [maskA, maskB, maskC, maskD, midA, midB] = await Promise.all(['mask_a.webp', 'mask_b.webp', 'mask_c.webp', 'mask_d.webp', 'mid_a.webp', 'mid_b.webp'].map(loadTex));
  const tex = { maskA, maskB, maskC, maskD, midA, midB };

  const coarse = matchMedia('(pointer: coarse)').matches || innerWidth < 800;
  const quality = coarse ? 0.4 : 1;
  const canvas = $('view');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true, powerPreference: 'high-performance' });
  let pixelRatio = Math.min(devicePixelRatio, 1.5);
  renderer.setPixelRatio(pixelRatio);
  renderer.setSize(innerWidth, innerHeight, false);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.5;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(coarse ? 62 : 52, innerWidth / innerHeight, 0.25, 400000);

  const shared = {
    uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunColor: { value: new THREE.Vector3(1, 1, 1) },
    uSkyAmb: { value: new THREE.Vector3(0.3, 0.4, 0.6) }, uGroundAmb: { value: new THREE.Vector3(0.05, 0.05, 0.03) },
    uSkyTex: { value: null }, uTime: { value: 0 }, uFogDensity: { value: 0.000042 }, uCloudCover: { value: 0.6 }, uCloudTex: { value: null }, uSea: { value: 1.7 },
    uAoTex: { value: null }, uSunTex: { value: null },
  };

  status('Shaping the ground', 45);
  await new Promise((r) => setTimeout(r, 30));
  const core = buildCore(meta, bufs);
  const sky = createSky(renderer, shared, coarse ? 14 : 28);
  const bake = createLightBake(renderer, core, shared);
  const terrain = buildTerrain(meta, core, bufs, tex, shared);
  scene.add(sky.dome, terrain.group, buildWater(meta, core, shared));
  status('Planting the rough', 68);
  await new Promise((r) => setTimeout(r, 30));
  const veg = buildVegetation(meta, core, shared);
  const grass = buildGrass(core, tex, shared, quality);
  const furniture = buildHoleFurniture(meta, core, shared);
  scene.add(veg.group, grass.group, buildBuildings(meta, core, shared), furniture.group);

  const tour = createTour(meta, core, camera, canvas);

  // sun: real position for the site on midsummer's day, at the chosen clock time
  function setClock(mins) {
    const d = new Date(Date.UTC(2026, 5, 21, 0, 0, 0) + (mins - 60) * 60000); // British Summer Time is UTC+1
    const sp = solarPosition(d, meta.lat, meta.lon);
    sky.setSun(sp.az - meta.grid_convergence_deg, sp.el);
    bake.bakeSun(shared.uSunDir.value);
    // stop down as the sun climbs, as a camera would, so midday turf is not washed out
    renderer.toneMappingExposure = 0.5 * (1 - 0.34 * THREE.MathUtils.smoothstep(sp.el, 18, 55));
    $('sunOut').textContent = String(Math.floor(mins / 60)).padStart(2, '0') + ':' + String(mins % 60).padStart(2, '0');
    return sp;
  }

  // ---------- information panel ----------
  const back = meta.tees[0];
  const teeNames = ['Back', 'Middle', 'Forward', 'Front'], teeCols = ['#e9e6dc', '#d9a91c', '#b3261e', '#2a4cc0'];
  const cardTees = card && card.tees && card.tees.length ? card.tees : null;
  const tiles = cardTees ? cardTees.map((t) => ({ name: t.name, col: t.colour, yards: t.yards })) : meta.tees.slice(0, 3).map((t, i) => ({ name: teeNames[i], col: teeCols[i], yards: Math.round(t.yards) }));
  const backYards = cardTees ? cardTees[0].yards : yd(meta.play_length_m);
  const si = card && card.stroke_index && card.stroke_index.men;
  $('sub').innerHTML = (card && card.name ? `<b>${card.name}</b> · ` : '') + `Par <b>${(card && card.par) ?? meta.par ?? ''}</b> · <b>${backYards}</b> yards from the ${cardTees ? cardTees[0].name.toLowerCase() + ' tees' : 'back tee'}` + (si ? ` · stroke index <b>${si}</b>` : '');
  const tight = tiles.length > 3; // four tees must still fit the notes panel on a phone
  $('tees').style.gridTemplateColumns = `repeat(${tiles.length},minmax(0,1fr))`;
  if (tight) $('tees').style.gap = '6px';
  $('tees').innerHTML = tiles.map((t) => `<div class="tee"${tight ? ' style="padding:8px 2px 7px"' : ''}><div class="lab"${tight ? ' style="font-size:9.5px;letter-spacing:.04em;white-space:nowrap"' : ''}><span class="dot" style="background:${t.col}${tight ? ';margin-right:4px' : ''}"></span>${t.name}</div><div class="val"${tight ? ' style="font-size:22px"' : ''}>${t.yards}${tight ? '' : '<small>yds</small>'}</div></div>`).join('');
  const dz = meta.elev_change_m, g = meta.green, fw = meta.fairway;
  const rows = [];
  if (cardTees) rows.push(['Card', `Yardages above are from the club's scorecard. Measured on the survey, the mapped back tee to the centre of the green is <b>${yd(meta.play_length_m)} yds</b>.`]);
  // under a yard of rise or fall would read as "plays about 0 yards shorter"; call it level instead
  rows.push(['Plays', Math.abs(Math.round(dz * YD)) < 1 ? '<b>Near level</b> from tee to green, so it plays close to the number.' : `<b>${Math.abs(dz).toFixed(1)} m ${dz < 0 ? 'downhill' : 'uphill'}</b> from tee to green, so it plays about ${Math.abs(Math.round(dz * YD))} yards ${dz < 0 ? 'shorter' : 'longer'} than the number.`]);
  if (fw.starts_yd != null && fw.widths.length) {
    const ws = fw.widths.map((w) => w.width_yd), wide = fw.widths.reduce((a, b) => (b.width_yd > a.width_yd ? b : a)), last = fw.widths[fw.widths.length - 1];
    // one width sample, or the widest point is the last one: there is no "narrowing to" to report
    rows.push(['Fairway', `Begins <b>${Math.round(fw.starts_yd)} yds</b> out. ` + (wide === last ? `<b>${Math.round(wide.width_yd)} yds</b> across at ${wide.at_yd} yds.` : `Widest at ${wide.at_yd} yds (<b>${Math.round(wide.width_yd)} yds</b> across), narrowing to ${Math.round(last.width_yd)} yds at ${last.at_yd}.`)]);
  }
  rows.push(['Green', `<b>${Math.round(g.depth_yd)} yds deep</b>, ${Math.round(g.width_yd)} wide. ${g.slope_pct < 0.8 ? 'Gentle' : g.slope_pct < 1.8 ? 'Steady' : 'Strong'} overall fall of ${g.slope_pct.toFixed(1)}% running <b>${g.falls}</b>.`]);
  // a bunker beside the tee (under 30 yds to carry) is mapped to the hole but is not in play; leave it out of the notes and labels
  const hz = meta.hazards.filter((h) => h.carry_yd >= 30);
  rows.push(['Hazards', hz.length ? hz.map((h) => `Bunker ${h.greenside ? 'beside the green, ' : ''}<b>${h.side}</b>: ${Math.round(h.reach_yd)} yds to reach` + (Math.round(h.carry_yd) > Math.round(h.reach_yd) ? `, ${Math.round(h.carry_yd)} to carry.` : '.')).join(' ') : 'No bunkers in play on the line.']);
  $('rows').innerHTML = rows.map(([k, v]) => `<li><span>${k}</span><span>${v}</span></li>`).join('');
  $('fine').textContent = cardTees
    ? 'Concept demonstration. Not affiliated with or endorsed by the club. Par, stroke index and tee yardages are from the club\'s published scorecard; every other distance is measured from survey and mapping data.'
    : 'Concept demonstration. Not affiliated with or endorsed by the club. Distances are measured from survey and mapping data, not taken from the club scorecard.';
  $('credits').textContent = meta.credits.join(' · ');

  // elevation profile
  const pz = meta.profile.z, zmin = Math.min(...pz), zmax = Math.max(...pz), W = 300, H = 64, pad = 8;
  const px = (i) => (i / (pz.length - 1)) * W, py = (z) => H - pad - ((z - zmin) / Math.max(zmax - zmin, 0.5)) * (H - pad * 2 - 6);
  const line = pz.map((z, i) => `${i ? 'L' : 'M'}${px(i).toFixed(1)},${py(z).toFixed(1)}`).join('');
  $('profile').innerHTML = `<defs><linearGradient id="pg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#e2bd6b" stop-opacity=".45"/><stop offset="1" stop-color="#e2bd6b" stop-opacity="0"/></linearGradient></defs>
    <path d="${line}L${W},${H}L0,${H}Z" fill="url(#pg)"/><path d="${line}" fill="none" stroke="#e2bd6b" stroke-width="1.4" vector-effect="non-scaling-stroke"/>
    <line id="pmark" x1="0" x2="0" y1="0" y2="${H}" stroke="#f4f0e6" stroke-width="1" vector-effect="non-scaling-stroke" opacity=".8"/>`;
  $('profcap').textContent = `${(zmax - zmin).toFixed(1)} m of rise and fall`;

  // ---------- labels ----------
  const labelsEl = $('labels'), labels = [];
  const addLabel = (pos, html, cls = '', modes = null) => { const el = document.createElement('div'); el.className = 'label ' + cls; el.innerHTML = html; labelsEl.appendChild(el); const o = { pos, el, modes, on: true }; labels.push(o); return o; };
  const v3 = (e, n, lift = 0) => new THREE.Vector3(e, core.groundAt(e, -n) + lift, -n);
  addLabel(v3(g.centre[0], g.centre[1], 2.6), `<i>Pin</i>${Math.round(g.depth_yd)} yds deep`);
  hz.forEach((h) => addLabel(v3(h.centre[0], h.centre[1], 1.2), `<i>Bunker</i>${Math.round(h.carry_yd)} yds to carry`));
  if (fw.starts_yd != null) { const p = tour.at(fw.starts_yd / YD + 4); addLabel(p.clone().setY(p.y + 1.0), `<i>Fairway</i>begins at ${Math.round(fw.starts_yd)} yds`, '', ['drone', 'overview']); }
  [150, 200, 250].forEach((y) => { if (y / YD < tour.L - 40) { const p = tour.at(y / YD); addLabel(p.clone().setY(p.y + 0.8), `<i>${y}</i>from the tee`, '', ['drone', 'overview']); } });
  addLabel(v3(back.centre[0], back.centre[1], 1.4), `<i>Tee</i>${backYards} yds`, '', ['drone', 'overview']);
  // a driving range inside the frame is drawn as mown ground by the build; name it so it does not read as a stray fairway
  (meta.ranges || []).forEach((r) => addLabel(v3(r.centre[0], r.centre[1], 1.6), 'Driving range', '', ['drone', 'overview']));
  let showLabels = true;
  let measure = null;
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.8, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xe2bd6b, transparent: true, opacity: 0.95, depthTest: false, toneMapped: false }));
  ring.visible = false; ring.renderOrder = 50; scene.add(ring);
  const teePos = v3(back.centre[0], back.centre[1]);
  tour.onClick = (e) => {
    const r = canvas.getBoundingClientRect();
    const hit = pickGround(core, camera, ((e.clientX - r.left) / r.width) * 2 - 1, -(((e.clientY - r.top) / r.height) * 2 - 1));
    if (!hit) return;
    const fromTee = Math.hypot(hit.x - teePos.x, hit.z - teePos.z), toPin = Math.hypot(hit.x - furniture.pin.x, hit.z - furniture.pin.z), dzp = hit.y - furniture.pin.y;
    ring.position.copy(hit).setY(hit.y + 0.05); ring.visible = true;
    if (measure) { measure.el.remove(); labels.splice(labels.indexOf(measure), 1); }
    measure = addLabel(hit.clone().setY(hit.y + 0.9), `<i>${yd(toPin)} yds to the pin</i>${yd(fromTee)} from the tee · ${Math.abs(dzp).toFixed(1)} m ${dzp >= 0 ? 'above' : 'below'} the green`, 'measure');
    $('hint').style.opacity = 0;
  };
  const tmp = new THREE.Vector3();
  function occluded(p) {
    const o = camera.position, n = 22;
    for (let i = 1; i < n; i++) { const t = i / n, x = o.x + (p.x - o.x) * t, z = o.z + (p.z - o.z) * t; if (core.inside(x, z) && o.y + (p.y - o.y) * t < core.groundAt(x, z) - 0.3) return true; }
    return false;
  }
  function updateLabels() {
    const w = innerWidth, h = innerHeight, mode = tour.state.mode;
    for (const l of labels) {
      tmp.copy(l.pos).project(camera);
      const vis = (showLabels || l === measure) && (!l.modes || l.modes.includes(mode)) && tmp.z < 1 && Math.abs(tmp.x) < 0.97 && tmp.y < 0.95 && tmp.y > -0.6 && !occluded(l.pos);
      l.el.style.opacity = vis ? 1 : 0;
      l.vis = vis; l.x = (tmp.x + 1) / 2 * w; l.y = (1 - tmp.y) / 2 * h - 16; l.d = tmp.z;
      if (!l.w) l.w = l.el.offsetWidth || 120;
    }
    // stack labels that would sit on top of each other, nearest first
    const placed = [];
    for (const l of labels.filter((q) => q.vis).sort((a, b) => a.d - b.d)) {
      let guard = 0;
      while (guard++ < 6 && placed.some((q) => Math.abs(q.x - l.x) < (q.w + l.w) / 2 + 6 && Math.abs(q.y - l.y) < 30)) l.y -= 32;
      placed.push(l);
      l.el.style.transform = `translate(-50%,-100%) translate(${l.x.toFixed(1)}px,${l.y.toFixed(1)}px)`;
    }
  }

  // ---------- controls ----------
  const scrub = $('scrub');
  const icons = { play: '<path d="M4 2.5v11l9-5.5z"/>', pause: '<path d="M3.5 2.5h3.2v11H3.5zM9.3 2.5h3.2v11H9.3z"/>' };
  function syncUi() {
    const st = tour.state, [lo, hi] = tour.range(), f = THREE.MathUtils.clamp((st.s - lo) / (hi - lo), 0, 1);
    if (document.activeElement !== scrub) scrub.value = Math.round(f * 1000);
    scrub.style.setProperty('--fill', (f * 100).toFixed(1) + '%');
    const here = tour.at(THREE.MathUtils.clamp(st.s, 0, tour.L));
    const toPin = Math.max(0, tour.L - Math.max(st.s, 0)), rel = here.y - furniture.pin.y;
    $('toPin').textContent = yd(toPin);
    $('side').innerHTML = `${yd(Math.max(st.s, 0))} yds from the tee<br>${Math.abs(rel) < 0.15 ? 'level with' : Math.abs(rel).toFixed(1) + ' m ' + (rel > 0 ? 'above' : 'below')} the green`;
    $('playIcon').innerHTML = st.playing ? icons.pause : icons.play;
    $('play').setAttribute('aria-label', st.playing ? 'Pause' : 'Play the hole');
    document.querySelectorAll('.seg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === st.mode)));
    const pm = document.getElementById('pmark'); if (pm) { const x = THREE.MathUtils.clamp(Math.max(st.s, 0) / tour.L, 0, 1) * W; pm.setAttribute('x1', x); pm.setAttribute('x2', x); }
  }
  tour.on(syncUi);
  scrub.addEventListener('input', () => { const [lo, hi] = tour.range(); tour.setS(lo + (scrub.value / 1000) * (hi - lo)); $('hint').style.opacity = 0; });
  $('play').addEventListener('click', () => { tour.togglePlay(); $('hint').style.opacity = 0; });
  document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => tour.setMode(b.dataset.mode)));
  const toggle = (id, fn) => $(id).addEventListener('click', (e) => { const on = e.currentTarget.getAttribute('aria-pressed') !== 'true'; e.currentTarget.setAttribute('aria-pressed', String(on)); fn(on); });
  let contourGoal = 0;
  toggle('tContours', (on) => { contourGoal = on ? 1 : 0; });
  toggle('tLabels', (on) => { showLabels = on; });
  toggle('tCard', (on) => $('card').classList.toggle('open', on));
  $('cta').addEventListener('click', () => { $('cta').textContent = 'Links to the club booking page'; setTimeout(() => ($('cta').textContent = 'Book a tee time'), 2200); });
  let sunPending = null;
  $('sun').value = 1145;
  $('sun').addEventListener('input', (e) => { sunPending = +e.target.value; });
  addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight, false); camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix(); });
  setTimeout(() => ($('hint').style.opacity = 0), 9000);

  status('Lighting the scene', 88);
  await new Promise((r) => setTimeout(r, 30));
  setClock(+$('sun').value);
  camera.updateProjectionMatrix();
  syncUi();

  const clock = new THREE.Clock(); let frames = 0, fpsT = 0, fps = 0, slow = 0;
  function tick(dt) {
    shared.uTime.value += dt;
    if (sunPending != null) { setClock(sunPending); sunPending = null; }
    const cu = terrain.coreMat.uniforms.uContours; cu.value += (contourGoal - cu.value) * (1 - Math.exp(-dt * 6));
    tour.update(dt);
    grass.update(camera);
    renderer.render(scene, camera);
    updateLabels();
  }
  function frame() {
    const dt = Math.min(clock.getDelta(), 0.1);
    tick(dt);
    frames++; fpsT += dt;
    if (fpsT > 1.5) {
      fps = frames / fpsT; frames = 0; fpsT = 0;
      // keep it smooth on slower machines: trade a little sharpness for frame rate, never the other way mid-session
      if (!document.hidden && fps > 4 && fps < 42 && pixelRatio > 0.85 && ++slow >= 2) { pixelRatio = Math.max(0.85, pixelRatio - 0.25); renderer.setPixelRatio(pixelRatio); renderer.setSize(innerWidth, innerHeight, false); slow = 0; }
      else if (fps >= 42) slow = 0;
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  status('Ready', 100);
  setTimeout(() => $('loader').classList.add('done'), 350);
  window.__golf = { meta, core, tour, shared, renderer, scene, camera, veg, setClock, terrain,
    step(n = 1, dt = 0.05) { $('loader').style.transition = 'none'; $('loader').classList.add('done'); for (let i = 0; i < n; i++) tick(dt); const gl = renderer.getContext(), px = new Uint8Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); const t0 = performance.now(); for (let i = 0; i < 5; i++) { tick(0.016); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); } return Math.round((performance.now() - t0) / 5); },
    programs: () => renderer.info.programs.map((p) => (p.diagnostics ? (p.diagnostics.runnable ? 'ok' : 'FAILED') : 'ok')), get fps() { return fps; }, info: () => renderer.info.render };
}

boot().catch((err) => { console.error(err); $('status').innerHTML = '<span class="err">Could not load the demo: ' + (err && err.message ? err.message : err) + '</span>'; });
