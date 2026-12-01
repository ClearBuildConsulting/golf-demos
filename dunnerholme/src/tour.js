import * as THREE from 'three';

// The walkthrough: a path from the back tee to the pin that the visitor can walk, fly or view from above,
// with free look by dragging. Everything is driven by one number, s, the distance travelled along the hole.
export function createTour(meta, core, camera, dom) {
  const pts = meta.play_line.map((p) => new THREE.Vector3(p[0], 0, -p[1]));
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
  curve.arcLengthDivisions = 600;
  const L = curve.getLength();
  const t0 = curve.getTangentAt(0), t1 = curve.getTangentAt(1);
  const at = (s) => {
    let p;
    if (s < 0) p = pts[0].clone().addScaledVector(t0, s);
    else if (s > L) p = pts[pts.length - 1].clone().addScaledVector(t1, s - L);
    else p = curve.getPointAt(s / L);
    p.y = core.groundAt(p.x, p.z);
    return p;
  };
  const state = { mode: 'walk', s: -3, sGoal: -3, playing: false, yaw: 0, pitch: 0, orbitAz: 0, orbitEl: 0.6, orbitDist: L * 1.15, moved: false };
  const limits = { walk: [-3, L - 9], drone: [-10, L + 6], overview: [0, L] };
  const eye = new THREE.Vector3(), look = new THREE.Vector3(), curEye = new THREE.Vector3(), curLook = new THREE.Vector3();
  const mid = at(L / 2);
  const bearing = Math.atan2(pts[pts.length - 1].x - pts[0].x, pts[pts.length - 1].z - pts[0].z);
  state.orbitAz = bearing + Math.PI + 0.55;
  let first = true;
  const listeners = [];

  function pose() {
    const s = state.s;
    if (state.mode === 'walk') {
      eye.copy(at(s)); eye.y += 1.72;
      look.copy(at(Math.min(s + 95, L))); look.y += 1.0;
    } else if (state.mode === 'drone') {
      const back = at(s - 36), here = at(s);
      eye.copy(back); eye.y = Math.max(core.groundAt(back.x, back.z) + 8, here.y + 15);
      look.copy(at(Math.min(s + 48, L + 4))); look.y += 1.0;
    } else {
      const c = at(L * 0.5), d = state.orbitDist, el = state.orbitEl, az = state.orbitAz;
      eye.set(c.x + Math.sin(az) * Math.cos(el) * d, c.y + Math.sin(el) * d, c.z + Math.cos(az) * Math.cos(el) * d);
      look.copy(c);
    }
  }

  function update(dt) {
    const [lo, hi] = limits[state.mode];
    if (state.playing && state.mode !== 'overview') {
      state.sGoal += dt * (state.mode === 'walk' ? 7.5 : 14);
      if (state.sGoal >= hi) { state.sGoal = hi; state.playing = false; emit(); }
    }
    if (state.mode === 'overview' && state.playing) state.orbitAz += dt * 0.07;
    state.sGoal = Math.min(hi, Math.max(lo, state.sGoal));
    const k = 1 - Math.exp(-dt * 5);
    const before = state.s;
    state.s += (state.sGoal - state.s) * k;
    pose();
    const kc = first ? 1 : 1 - Math.exp(-dt * 3.2);
    curEye.lerp(eye, kc); curLook.lerp(look, kc); first = false;
    // never let the eye sink into the ground while easing between poses
    if (core.inside(curEye.x, curEye.z)) curEye.y = Math.max(curEye.y, core.groundAt(curEye.x, curEye.z) + 1.2);
    camera.position.copy(curEye);
    const dir = curLook.clone().sub(curEye).normalize();
    let yaw = Math.atan2(dir.x, dir.z), pit = Math.asin(THREE.MathUtils.clamp(dir.y, -1, 1));
    if (state.mode !== 'overview') { yaw += state.yaw; pit = THREE.MathUtils.clamp(pit + state.pitch, -1.2, 1.2); }
    camera.lookAt(curEye.x + Math.sin(yaw) * Math.cos(pit), curEye.y + Math.sin(pit), curEye.z + Math.cos(yaw) * Math.cos(pit));
    if (Math.abs(state.s - before) > 1e-3) emit();
  }

  const emit = () => listeners.forEach((f) => f(api));
  // pointer: drag to look (or orbit in the overview); a click without a drag is passed on for measuring
  let down = null;
  dom.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, t: performance.now(), moved: 0 }; dom.setPointerCapture(e.pointerId); });
  dom.addEventListener('pointermove', (e) => {
    if (!down) return;
    const dx = e.clientX - down.x, dy = e.clientY - down.y; down.x = e.clientX; down.y = e.clientY; down.moved += Math.abs(dx) + Math.abs(dy);
    if (state.mode === 'overview') {
      state.orbitAz -= dx * 0.005; state.orbitEl = THREE.MathUtils.clamp(state.orbitEl + dy * 0.004, 0.12, 1.45); state.playing = false; emit();
    } else {
      state.yaw = THREE.MathUtils.clamp(state.yaw + dx * 0.0032, -Math.PI, Math.PI); state.pitch = THREE.MathUtils.clamp(state.pitch + dy * 0.0026, -0.9, 0.7);
    }
  });
  dom.addEventListener('pointerup', (e) => {
    if (down && down.moved < 6 && performance.now() - down.t < 500 && api.onClick) api.onClick(e);
    down = null;
  });
  dom.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (state.mode === 'overview') state.orbitDist = THREE.MathUtils.clamp(state.orbitDist * (1 + e.deltaY * 0.001), 90, L * 2.6);
    else { state.sGoal += e.deltaY * 0.06; state.playing = false; emit(); }
  }, { passive: false });
  dom.addEventListener('dblclick', () => { state.yaw = 0; state.pitch = 0; });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { state.sGoal += 12; state.playing = false; }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { state.sGoal -= 12; state.playing = false; }
    else if (e.key === ' ') { api.togglePlay(); e.preventDefault(); }
    else return;
    emit();
  });

  const api = {
    L, at, state, update, onClick: null,
    on: (f) => listeners.push(f),
    setMode(m) {
      state.mode = m; state.yaw = 0; state.pitch = 0;
      const [lo, hi] = limits[m]; state.sGoal = Math.min(hi, Math.max(lo, state.sGoal));
      if (m === 'overview') state.playing = true;
      emit();
    },
    setS(s) { state.sGoal = s; state.playing = false; emit(); },
    jump(s) { state.sGoal = s; state.s = s; first = true; emit(); },
    togglePlay() {
      const [lo, hi] = limits[state.mode];
      if (!state.playing && state.mode !== 'overview' && state.sGoal >= hi - 0.5) { state.sGoal = lo; state.s = lo; }
      state.playing = !state.playing; emit();
    },
    range: () => limits[state.mode],
    resetLook() { state.yaw = 0; state.pitch = 0; },
  };
  return api;
}

/** Find where a screen ray meets the surveyed ground (core area only). */
export function pickGround(core, camera, ndcX, ndcY) {
  const o = camera.position.clone(), d = new THREE.Vector3(ndcX, ndcY, 0.5).unproject(camera).sub(o).normalize();
  let t = 0.5, prev = 0;
  for (let i = 0; i < 900; i++) {
    const x = o.x + d.x * t, z = o.z + d.z * t, y = o.y + d.y * t;
    if (!core.inside(x, z, 1)) { if (t > 30 && (Math.abs(x) > core.size || Math.abs(z) > core.size)) return null; }
    else if (y < core.groundAt(x, z)) {
      let a = prev, b = t;
      for (let k = 0; k < 18; k++) { const m = (a + b) / 2; if (o.y + d.y * m < core.groundAt(o.x + d.x * m, o.z + d.z * m)) b = m; else a = m; }
      return new THREE.Vector3(o.x + d.x * b, core.groundAt(o.x + d.x * b, o.z + d.z * b), o.z + d.z * b);
    }
    prev = t; t += Math.max(0.5, t * 0.012);
  }
  return null;
}
