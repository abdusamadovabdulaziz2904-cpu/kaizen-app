// 3D-офис агентов на Three.js. Загружается только при открытии страницы «Офис агентов».
// Роботы и мебель собраны из простых фигур — внешние модели не скачиваются.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { CSS2DRenderer, CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { t } from "./i18n.js";

const STATUS_COLOR = { work: 0x3fae74, test: 0xe0803a, plan: 0x8a948c };
const CSS_COLOR = { work: "#3fae74", test: "#e0803a", plan: "#8a948c" };
// Места: x, z — центр стола; ry — куда смотрит робот (поворот вокруг вертикали)
const SEATS = {
  orchestrator: { x: 0, z: -1.05, ry: 0, stand: true }, // за круглым столом, лицом к залу
  motion: { x: -4.6, z: -3.1, ry: 0 },
  describer: { x: -1.6, z: -3.1, ry: 0 },
  advisor: { x: 1.4, z: -3.1, ry: 0 },
  takt: { x: 5.0, z: -0.4, ry: -Math.PI / 2 },
  stages: { x: 5.0, z: 2.4, ry: -Math.PI / 2 },
  charts: { x: -5.0, z: 0.4, ry: Math.PI / 2 },
  draftsman: { x: -5.0, z: 3.0, ry: Math.PI / 2 },
};

const mat = (color, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.05, ...extra });
const box = (w, h, d, m) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.castShadow = o.receiveShadow = true; return o; };
const cyl = (rt, rb, h, m, seg = 24) => { const o = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), m); o.castShadow = o.receiveShadow = true; return o; };
const ball = (r, m) => { const o = new THREE.Mesh(new THREE.SphereGeometry(r, 24, 16), m); o.castShadow = true; return o; };

function woodTexture() {
  const c = document.createElement("canvas"); c.width = 512; c.height = 512;
  const g = c.getContext("2d");
  const tones = ["#8a5a3a", "#94633f", "#7f5235", "#9a6a45", "#865738"];
  for (let i = 0; i < 16; i++) {
    g.fillStyle = tones[i % tones.length]; g.fillRect(0, i * 32, 512, 32);
    g.fillStyle = "rgba(0,0,0,.18)"; g.fillRect(0, i * 32, 512, 1.5);
    const off = ((i * 197) % 512);
    g.fillRect(off, i * 32, 1.5, 32);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(3, 2); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function screenTexture(stats, team) {
  const c = document.createElement("canvas"); c.width = 1024; c.height = 576;
  const g = c.getContext("2d");
  g.fillStyle = "#0e1a14"; g.fillRect(0, 0, 1024, 576);
  g.fillStyle = "#3fae74"; g.font = "bold 40px system-ui, sans-serif"; g.fillText(t("Кайдзен · офис агентов"), 44, 76);
  const tiles = [[t("Разборов"), stats.analyses], [t("Потери"), stats.wastePct + " %"], [t("Работают"), `${stats.working}/${stats.total}`], [t("Записей в журнале"), stats.logs]];
  tiles.forEach(([label, val], i) => {
    const x = 44 + i * 240;
    g.fillStyle = "#16271e"; g.fillRect(x, 110, 220, 150);
    g.fillStyle = "#9fb3a7"; g.font = "24px system-ui, sans-serif"; g.fillText(label, x + 18, 150, 190);
    g.fillStyle = "#ffffff"; g.font = "bold 60px system-ui, sans-serif"; g.fillText(String(val), x + 18, 228);
  });
  team.forEach((a, i) => {
    const col = i % 2, row = Math.floor(i / 2), x = 44 + col * 480, y = 310 + row * 62;
    g.fillStyle = CSS_COLOR[a.status]; g.beginPath(); g.arc(x + 12, y + 18, 11, 0, 7); g.fill();
    g.fillStyle = "#e7efe9"; g.font = "28px system-ui, sans-serif"; g.fillText(a.name, x + 36, y + 28, 300);
    g.fillStyle = "#9fb3a7"; g.font = "22px system-ui, sans-serif"; g.fillText(a.statusLabel, x + 340, y + 28, 120);
  });
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function makeRobot(status, standing) {
  const g = new THREE.Group();
  const white = mat(0xf2f4f3, { roughness: 0.35 });
  const dark = mat(0x1d2a33, { roughness: 0.3 });
  const glow = new THREE.MeshStandardMaterial({ color: STATUS_COLOR[status], emissive: STATUS_COLOR[status], emissiveIntensity: status === "plan" ? 0.15 : 1.2 });
  const eyeMat = new THREE.MeshStandardMaterial({ color: 0x7fe3ff, emissive: 0x47c8ff, emissiveIntensity: status === "plan" ? 0.1 : 1.4 });
  const y0 = standing ? 0.45 : 0;
  if (standing) {
    for (const s of [-0.12, 0.12]) { const leg = cyl(0.07, 0.08, 0.5, white); leg.position.set(s, 0.25, 0); g.add(leg); }
  } else {
    const seat = box(0.55, 0.08, 0.55, mat(0x2b3a44)); seat.position.y = 0.45; g.add(seat);
    const back = box(0.55, 0.5, 0.07, mat(0x2b3a44)); back.position.set(0, 0.72, -0.27); g.add(back);
    const leg = cyl(0.04, 0.04, 0.42, dark, 8); leg.position.y = 0.21; g.add(leg);
  }
  const body = cyl(0.25, 0.3, 0.5, white); body.position.y = y0 + 0.75; g.add(body);
  const head = new THREE.Group(); head.position.y = y0 + 1.27; g.add(head);
  head.add(ball(0.27, white));
  const visor = box(0.38, 0.16, 0.08, dark); visor.position.set(0, 0.02, 0.22); head.add(visor);
  for (const s of [-0.08, 0.08]) { const e = ball(0.035, eyeMat); e.position.set(s, 0.03, 0.27); head.add(e); }
  for (const s of [-0.28, 0.28]) { const ear = cyl(0.06, 0.06, 0.06, glow, 16); ear.rotation.z = Math.PI / 2; ear.position.x = s; head.add(ear); }
  const ant = cyl(0.012, 0.012, 0.16, dark, 6); ant.position.y = 0.33; head.add(ant);
  const tip = ball(0.045, glow); tip.position.y = 0.43; head.add(tip);
  const arms = [];
  for (const s of [-1, 1]) {
    const arm = new THREE.Group(); arm.position.set(s * 0.31, y0 + 0.92, 0.02);
    const a = cyl(0.05, 0.05, 0.38, white, 12); a.position.y = -0.17; arm.add(a);
    arm.rotation.x = standing ? 0 : -1.1; g.add(arm); arms.push(arm);
  }
  if (status === "plan") head.rotation.x = 0.35; // «спит»
  g.userData = { head, arms, tip, glow, status, standing };
  return g;
}

function makeDesk(status) {
  const g = new THREE.Group();
  const top = box(1.3, 0.06, 0.7, mat(0xf4f5f4, { roughness: 0.4 })); top.position.y = 0.74; g.add(top);
  const legMat = mat(0x2a2f33);
  for (const [x, z] of [[-0.6, -0.3], [0.6, -0.3], [-0.6, 0.3], [0.6, 0.3]]) { const l = box(0.04, 0.72, 0.04, legMat); l.position.set(x, 0.36, z); g.add(l); }
  const base = box(0.44, 0.02, 0.3, mat(0x9aa3a8, { metalness: 0.5 })); base.position.set(0, 0.785, 0.02); g.add(base);
  const scrMat = new THREE.MeshStandardMaterial({ color: 0x0f1c24, emissive: status === "plan" ? 0x000000 : STATUS_COLOR[status], emissiveIntensity: status === "plan" ? 0 : 0.35 });
  const scr = box(0.44, 0.28, 0.015, scrMat); scr.position.set(0, 0.93, -0.13); scr.rotation.x = -0.25; g.add(scr);
  return g;
}

function makePlant() {
  const g = new THREE.Group();
  const pot = cyl(0.22, 0.17, 0.4, mat(0xe9e9e6)); pot.position.y = 0.2; g.add(pot);
  const leaf = mat(0x3c8a4e);
  for (let i = 0; i < 5; i++) {
    const c = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.7, 6), leaf);
    c.position.set(Math.cos(i * 1.3) * 0.1, 0.7 + (i % 2) * 0.15, Math.sin(i * 1.3) * 0.1);
    c.rotation.z = Math.cos(i * 1.3) * 0.35; c.rotation.x = Math.sin(i * 1.3) * 0.35; c.castShadow = true; g.add(c);
  }
  return g;
}

export function mountOffice3D(el, opts) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true });
  } catch { return null; }
  try { return buildOffice(el, opts, renderer); }
  catch (e) {
    console.warn("3D-офис:", e?.message);
    renderer.dispose(); renderer.forceContextLoss(); el.replaceChildren();
    return null;
  }
}

function buildOffice(el, { team, stats, onPick }, renderer) {
  const W = () => el.clientWidth || 600, H = () => el.clientHeight || 420;
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 1.5));
  renderer.setSize(W(), H());
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  el.appendChild(renderer.domElement);
  const labels = new CSS2DRenderer();
  labels.setSize(W(), H());
  labels.domElement.className = "o3d-labels";
  el.appendChild(labels.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x101820);
  const camera = new THREE.PerspectiveCamera(38, W() / H(), 0.1, 100);
  const HOME = new THREE.Vector3(8.5, 8, 10.5), AIM = new THREE.Vector3(0, 0.6, -0.4);
  camera.position.copy(HOME);
  const controls = new OrbitControls(camera, labels.domElement);
  controls.target.copy(AIM);
  controls.enableDamping = true; controls.enablePan = false;
  controls.minDistance = 5; controls.maxDistance = 26;
  controls.minPolarAngle = 0.35; controls.maxPolarAngle = 1.32;
  controls.autoRotateSpeed = 0.6;

  // свет
  scene.add(new THREE.HemisphereLight(0xe3ecff, 0x3a2a20, 1.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(6, 12, 7); sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -9, right: 9, top: 9, bottom: -9 });
  scene.add(sun);

  // комната
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(14, 10), mat(0xffffff, { map: woodTexture(), roughness: 0.75 }));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
  const wallMat = mat(0x5b6b78, { roughness: 0.9 });
  const back = box(14, 3.2, 0.15, wallMat); back.position.set(0, 1.6, -5.07); scene.add(back);
  const left = box(0.15, 3.2, 10, wallMat); left.position.set(-7.07, 1.6, 0); scene.add(left);
  const winMat = new THREE.MeshStandardMaterial({ color: 0x9fd0ff, emissive: 0x3d6f9e, emissiveIntensity: 0.6, transparent: true, opacity: 0.85 });
  for (let i = 0; i < 4; i++) { const w = box(0.05, 1.9, 1.8, winMat); w.position.set(-6.98, 1.7, -3.6 + i * 2.4); scene.add(w); }
  const trim = new THREE.MeshStandardMaterial({ color: 0x5ff2d0, emissive: 0x2fd3b0, emissiveIntensity: 0.8 });
  const t1 = box(14, 0.04, 0.04, trim); t1.position.set(0, 3.2, -5); scene.add(t1);
  const t2 = box(0.04, 0.04, 10, trim); t2.position.set(-7, 3.2, 0); scene.add(t2);

  // экран на стене
  const tvFrame = box(3.8, 2.2, 0.08, mat(0x111518)); tvFrame.position.set(4.2, 1.75, -4.95); scene.add(tvFrame);
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 2.03), new THREE.MeshBasicMaterial({ map: screenTexture(stats, team) }));
  screen.position.set(4.2, 1.75, -4.9); scene.add(screen);

  // круглый стол и ковёр в центре
  const rug = new THREE.Mesh(new THREE.CircleGeometry(1.9, 48), mat(0x14313a)); rug.rotation.x = -Math.PI / 2; rug.position.set(0, 0.005, 0.2); rug.receiveShadow = true; scene.add(rug);
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.6, 1.68, 64), new THREE.MeshBasicMaterial({ color: 0x2fd3b0 })); ring.rotation.x = -Math.PI / 2; ring.position.set(0, 0.01, 0.2); scene.add(ring);
  const rt = cyl(0.85, 0.85, 0.05, mat(0xf4f5f4)); rt.position.set(0, 0.74, 0.2); scene.add(rt);
  const rl = cyl(0.06, 0.25, 0.72, mat(0x2a2f33)); rl.position.set(0, 0.36, 0.2); scene.add(rl);
  for (let i = 0; i < 3; i++) {
    const a = Math.PI * (0.15 + i * 0.35); // стулья с ближней стороны стола
    const ch = new THREE.Group();
    const s = box(0.5, 0.07, 0.5, mat(0x2b3a44)); s.position.y = 0.45; ch.add(s);
    const b = box(0.5, 0.5, 0.06, mat(0x2b3a44)); b.position.set(0, 0.72, -0.24); ch.add(b);
    ch.position.set(Math.cos(a) * 1.25, 0, 0.2 + Math.sin(a) * 1.25); ch.lookAt(0, 0, 0.2); scene.add(ch);
  }
  // растения
  for (const [x, z] of [[-6.4, -4.4], [6.4, -4.4], [-6.4, 4.4], [6.4, 4.4]]) { const p = makePlant(); p.position.set(x, 0, z); scene.add(p); }

  // агенты
  const pickables = [], robots = new Map();
  const selRing = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.68, 48), new THREE.MeshBasicMaterial({ color: 0x5ff2d0, transparent: true, opacity: 0.9 }));
  selRing.rotation.x = -Math.PI / 2; selRing.position.y = 0.02; selRing.visible = false; scene.add(selRing);
  for (const a of team) {
    const seat = SEATS[a.id]; if (!seat) continue;
    const spot = new THREE.Group(); spot.position.set(seat.x, 0, seat.z); spot.rotation.y = seat.ry; scene.add(spot);
    if (!seat.stand) { const d = makeDesk(a.status); d.position.z = 0.55; spot.add(d); }
    const r = makeRobot(a.status, seat.stand);
    r.position.z = seat.stand ? 0 : -0.15;
    spot.add(r);
    r.traverse((o) => { if (o.isMesh) { o.userData.agent = a.id; pickables.push(o); } });
    const tag = document.createElement("button");
    tag.className = "o3d-tag"; tag.type = "button";
    const dot = document.createElement("i"); dot.style.background = CSS_COLOR[a.status];
    tag.title = a.statusLabel;
    tag.append(dot, document.createTextNode(a.name));
    tag.dataset.agent = a.id;
    tag.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); pick(a.id); } });
    const lab = new CSS2DObject(tag); lab.position.set(0, seat.stand ? 1.95 : 2.0, r.position.z); spot.add(lab);
    if (a.status === "plan") {
      const z = document.createElement("div"); const zi = document.createElement("span"); zi.className = "o3d-zzz"; zi.textContent = "z z"; z.append(zi);
      const zl = new CSS2DObject(z); zl.position.set(0.25, 1.75, r.position.z); spot.add(zl);
    }
    robots.set(a.id, { r, spot });
  }

  function select(id) {
    const x = robots.get(id);
    if (!x) { selRing.visible = false; return; }
    const p = new THREE.Vector3(); x.r.getWorldPosition(p);
    selRing.position.set(p.x, 0.02, p.z); selRing.visible = true;
  }
  function pick(id) { select(id); onPick?.(id); }

  // нажатие на робота (без перетаскивания)
  const ray = new THREE.Raycaster(), ptr = new THREE.Vector2();
  let downAt = null;
  const onDown = (e) => { downAt = [e.clientX, e.clientY]; };
  const onUp = (e) => {
    const start = downAt; downAt = null;
    if (!start || Math.hypot(e.clientX - start[0], e.clientY - start[1]) > 5) return;
    // вращение мышью перехватывает указатель, поэтому нажатие на табличку ищем по координатам
    const tagEl = document.elementsFromPoint(e.clientX, e.clientY).find((x) => x.classList?.contains("o3d-tag"));
    if (tagEl) { pick(tagEl.dataset.agent); return; }
    const rect = renderer.domElement.getBoundingClientRect();
    ptr.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    ray.setFromCamera(ptr, camera);
    const hit = ray.intersectObjects(pickables, false)[0];
    if (hit) pick(hit.object.userData.agent);
  };
  labels.domElement.addEventListener("pointerdown", onDown);
  labels.domElement.addEventListener("pointerup", onUp);
  const onCancel = () => { downAt = null; };
  labels.domElement.addEventListener("pointercancel", onCancel);

  const ro = new ResizeObserver(() => {
    camera.aspect = W() / H(); camera.updateProjectionMatrix();
    renderer.setSize(W(), H()); labels.setSize(W(), H());
  });
  ro.observe(el);
  // не рисуем, пока 3D-блок прокручен за пределы экрана
  let visible = true;
  const io = new IntersectionObserver(([en]) => { visible = en.isIntersecting; });
  io.observe(el);

  const clock = new THREE.Clock();
  let alive = true;
  function frame() {
    if (!alive) return;
    if (!el.isConnected) { dispose(); return; }
    if (!visible) { requestAnimationFrame(frame); return; }
    const tm = clock.getElapsedTime();
    robots.forEach(({ r }, id) => {
      const u = r.userData, k = id.length;
      if (u.status === "work") {
        u.head.rotation.x = Math.sin(tm * 2 + k) * 0.06;
        if (!u.standing) u.arms.forEach((a, i) => { a.rotation.x = -1.1 + Math.sin(tm * 9 + i * 2 + k) * 0.08; });
      } else if (u.status === "test") {
        u.glow.emissiveIntensity = 0.4 + (Math.sin(tm * 4 + k) + 1) * 0.6;
        u.head.rotation.y = Math.sin(tm * 0.8 + k) * 0.35;
      } else if (u.standing) {
        u.head.rotation.y = Math.sin(tm * 0.5) * 0.25;
      }
    });
    controls.update();
    renderer.render(scene, camera);
    labels.render(scene, camera);
    requestAnimationFrame(frame);
  }
  function dispose() {
    alive = false; ro.disconnect(); io.disconnect(); controls.dispose();
    labels.domElement.removeEventListener("pointercancel", onCancel);
    labels.domElement.removeEventListener("pointerdown", onDown);
    labels.domElement.removeEventListener("pointerup", onUp);
    scene.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      const m = o.material; if (m) (Array.isArray(m) ? m : [m]).forEach((x) => { x.map?.dispose(); x.dispose(); });
    });
    renderer.dispose(); renderer.forceContextLoss();
  }
  frame();

  return {
    select,
    toggleRotate() { controls.autoRotate = !controls.autoRotate; return controls.autoRotate; },
    reset() { camera.position.copy(HOME); controls.target.copy(AIM); controls.autoRotate = false; },
  };
}
