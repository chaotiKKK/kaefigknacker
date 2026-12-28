import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/dm-sans';
import '@fontsource-variable/jetbrains-mono';
import './styles.css';
import { CONCEPTS, QUICK_TRICK, STEPS, WAYPOINT_LABELS, type StepGesture } from './data/steps';
import { PuzzleScene } from './scene/PuzzleScene';
import { CameraController, type CameraPhase, type ScanData } from './ui/camera';
import { icon, type IconName } from './ui/icons';
import type { PhotoIssue } from './vision/quality';

type Tab = 'solve' | 'camera' | 'understand';

interface PersistedState {
  step: number;
  completed: boolean[];
  longSpike: number;
  xray: boolean;
  labels: boolean;
}

const STORAGE_KEY = 'kaefigknacker.v1';
const TOTAL = STEPS.length;

const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document): T =>
  root.querySelector(sel) as T;
const $$ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document): T[] =>
  Array.from(root.querySelectorAll(sel)) as T[];
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const pad2 = (n: number) => String(n).padStart(2, '0');

function loadPersisted(): PersistedState {
  const fallback: PersistedState = { step: 0, completed: Array(TOTAL).fill(false), longSpike: 0, xray: false, labels: true };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const p = JSON.parse(raw) as Partial<PersistedState>;
    return {
      step: clamp(Number.isFinite(p.step) ? Number(p.step) : 0, 0, TOTAL - 1),
      completed: Array.from({ length: TOTAL }, (_, i) => Boolean(p.completed?.[i])),
      longSpike: clamp(Number.isFinite(p.longSpike) ? Number(p.longSpike) : 0, 0, 11),
      xray: Boolean(p.xray),
      labels: p.labels !== false,
    };
  } catch {
    return fallback;
  }
}

const persisted = loadPersisted();
const reduceMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
let reduceMotion = reduceMotionQuery.matches;

let state = {
  tab: 'solve' as Tab,
  step: persisted.step,
  completed: persisted.completed,
  longSpike: persisted.longSpike,
  xray: persisted.xray,
  labels: persisted.labels,
  liveFound: false,
};
let activeAnatomy: 'gap' | 'long' | 'shorts' | null = null;
let pendingBack = false;
let toastTimer = 0;

function save(): void {
  const data: PersistedState = {
    step: state.step,
    completed: state.completed,
    longSpike: state.longSpike,
    xray: state.xray,
    labels: state.labels,
  };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    /* storage may be disabled; the app still works */
  }
}

function showToast(text: string): void {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('is-visible');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('is-visible'), 2800);
}

const privacyDialog = $<HTMLDialogElement>('#privacy-dialog');
privacyDialog.addEventListener('click', (e) => {
  if (e.target === privacyDialog) privacyDialog.close();
});

function hydrateStaticIcons(): void {
  $$('[data-icon]').forEach((el) => {
    const name = el.dataset.icon as IconName;
    if (!name) return;
    const size = Number(el.dataset.iconSize || 20);
    el.innerHTML = icon(name, size);
  });
}

// ---------------------------------------------------------------------------
// Static dynamic content: trick strip + anatomy list
// ---------------------------------------------------------------------------

function buildTrickStrip(): void {
  const cards = QUICK_TRICK.map(
    (item) => `
      <article class="trick-card">
        <span class="trick-num">${item.n}</span>
        <h3>${item.title}</h3>
        <p>${item.text}</p>
      </article>`,
  ).join('');
  const cta = `
    <button class="trick-cta" type="button" data-tab-go="camera">
      <span class="trick-cta-icon">${icon('scan', 22)}</span>
      <span class="trick-cta-text"><b>Lieber scannen?</b><span>Kamera öffnen oder Beispielfoto testen</span></span>
      ${icon('arrowRight', 18)}
    </button>`;
  $('#trick-grid').innerHTML = cards + cta;
}

const ANATOMY_ICONS: Record<string, IconName> = { gap: 'target', long: 'compass', shorts: 'sparkles' };

function buildAnatomy(): void {
  $('#anatomy-list').innerHTML = CONCEPTS.map(
    (c) => `
      <button class="anatomy-btn anatomy-${c.id}" type="button" data-anatomy="${c.id}" aria-pressed="false">
        <span class="anatomy-swatch">${icon(ANATOMY_ICONS[c.id], 18)}</span>
        <span class="anatomy-text">
          <span class="anatomy-kicker">${c.kicker}</span>
          <b>${c.label}</b>
          <span class="anatomy-desc">${c.text}</span>
        </span>
        <span class="anatomy-tag">${c.tag}</span>
      </button>`,
  ).join('');
}

function updateAnatomyUI(): void {
  $$('.anatomy-btn').forEach((b) => {
    const on = b.dataset.anatomy === activeAnatomy;
    b.classList.toggle('is-active', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

// ---------------------------------------------------------------------------
// 3D scene
// ---------------------------------------------------------------------------

const scene = new PuzzleScene({
  canvas: $<HTMLCanvasElement>('#three-canvas'),
  labelLayer: $('#label-layer'),
  onSpikePicked: (idx) => chooseLongSpike(idx),
});
scene.setLabels(state.labels);
scene.setXray(state.xray);
scene.setReduceMotion(reduceMotion);
if (state.longSpike !== 0) scene.setLongSpike(state.longSpike);
scene.setStep(state.step, false);

// ---------------------------------------------------------------------------
// Guide rendering
// ---------------------------------------------------------------------------

const GESTURE_ICON: Record<StepGesture, IconName> = {
  eye: 'eye',
  push: 'arrowRight',
  roll: 'rotate3d',
  tilt: 'rotateCw',
  turn: 'rotateCw',
  wiggle: 'switch',
  spark: 'sparkles',
};

function guideHTML(kind: 'solve' | 'camera'): string {
  const idx = state.step;
  const s = STEPS[idx];
  const isLast = idx === TOTAL - 1;
  const dots = STEPS.map((st, i) => {
    const done = state.completed[i] && i !== idx;
    const cls = ['step-dot', i === idx ? 'is-current' : '', done ? 'is-done' : ''].filter(Boolean).join(' ');
    const current = i === idx ? ' aria-current="step"' : '';
    return `<button type="button" class="${cls}" data-step-btn="${i}" aria-label="Schritt ${i + 1}: ${st.short}" title="${i + 1}. ${st.short}"${current}><span>${done ? icon('check', 14) : i + 1}</span></button>`;
  }).join('');

  const backButton =
    isLast && kind === 'solve'
      ? `<button type="button" class="back-path-btn" data-step-back>
           <span class="back-path-icon">${icon('rotateCcw', 18)}</span>
           <span class="back-path-text"><b>Rückweg abspielen</b><small>So kommt der Igel wieder in den Käfig.</small></span>
           ${icon('arrowRight', 17)}
         </button>`
      : '';

  const primary = isLast
    ? `<button type="button" class="btn btn-primary" data-step-restart>${icon('rotateCw', 18)}Nochmal von vorn</button>`
    : `<button type="button" class="btn btn-primary" data-step-next>Weiter${icon('arrowRight', 18)}</button>`;

  return `
    <div class="stepper" role="group" aria-label="Schritte">
      <div class="stepper-line" aria-hidden="true"><i style="width:${(idx / (TOTAL - 1)) * 100}%"></i></div>
      ${dots}
    </div>
    <div class="step-card" data-step-card>
      <div class="step-top">
        <span class="step-counter">Schritt <b>${s.n}</b> von ${TOTAL}</span>
        <span class="step-gesture" aria-hidden="true">${icon(GESTURE_ICON[s.gesture], 21)}</span>
      </div>
      <h2 class="step-title">${s.title}</h2>
      <p class="step-body">${s.body}</p>
      <div class="callout callout-tip">
        ${icon('lightbulb', 18)}
        <div><span class="callout-label">Tipp</span><p>${s.tip}</p></div>
      </div>
      <div class="callout callout-check">
        ${icon('check', 17)}
        <div><span class="callout-label">Passt, wenn …</span><p>${s.check}</p></div>
      </div>
      ${backButton}
    </div>
    <div class="step-nav">
      <button type="button" class="btn btn-ghost" data-step-prev ${idx === 0 ? 'disabled' : ''}>${icon('arrowLeft', 18)}Zurück</button>
      ${primary}
    </div>
    <div class="guide-progress">
      <div class="progress-meta"><span>Fortschritt</span><span>${idx + 1} / ${TOTAL}</span></div>
      <div class="progress-track"><i style="width:${((idx + 1) / TOTAL) * 100}%"></i></div>
    </div>`;
}

function updateGuides(): void {
  $$('.guide-mount').forEach((m) => {
    const kind = (m.dataset.guide as 'solve' | 'camera') || 'solve';
    m.innerHTML = guideHTML(kind);
  });
}

function updateStaticUI(): void {
  const understanding = state.tab === 'understand';
  const chipLabelEl = $('.chip-step-label');
  if (chipLabelEl) chipLabelEl.textContent = understanding ? 'Phase' : 'Schritt';
  if (!understanding) {
    $('#stage-step-num').textContent = pad2(state.step + 1);
  }
  $('#stage-mode-text').textContent = understanding ? 'Bewegung studieren' : '3D-Hilfe';
  const pickHint = $('#pick-hint span:last-child');
  if (pickHint) {
    pickHint.textContent = understanding
      ? 'Tippe auf einen Stachel, um die Achse zu wechseln. Die Bewegung passt sich an.'
      : 'Tippe auf einen Stachel, um ihn als langen Stachel zu setzen.';
  }
  const btnLabels = $('#btn-labels');
  btnLabels.classList.toggle('is-active', state.labels);
  btnLabels.setAttribute('aria-pressed', String(state.labels));
  const btnXray = $('#btn-xray');
  btnXray.classList.toggle('is-active', state.xray);
  btnXray.setAttribute('aria-pressed', String(state.xray));
  $('#adjust-long-label').textContent = `Nr. ${state.longSpike + 1} von 12`;
}

function markProgress(step: number): void {
  for (let i = 0; i < step; i++) state.completed[i] = true;
  if (step === TOTAL - 1) state.completed[TOTAL - 1] = true;
}

function activeGuideMount(): HTMLElement | null {
  if (state.tab === 'solve') return $('#view-solve .guide-mount');
  if (state.tab === 'camera' && camera && camera.phase === 'guide') return $('#view-camera .guide-mount');
  return null;
}

function goStep(target: number, opts: { focusSel?: string } = {}): void {
  const next = clamp(target, 0, TOTAL - 1);
  pendingBack = false;
  const changed = next !== state.step;
  state.step = next;
  markProgress(next);
  save();

  updateGuides();
  updateStaticUI();

  const animate = state.tab === 'solve' && !reduceMotion;
  scene.setStep(next, animate);
  if (camera && (camera.phase === 'guide' || camera.phase === 'scan')) {
    camera.setGuideStep(next);
  }
  if (changed && state.tab === 'camera' && camera.phase === 'guide') {
    // overlay step pulse is already updated by setGuideStep
  }
  const focusSel = opts.focusSel;
  if (focusSel) {
    window.requestAnimationFrame(() => {
      const mount = activeGuideMount();
      const el = mount ? (mount.querySelector(focusSel) as HTMLElement | null) : null;
      if (el && !el.hasAttribute('disabled')) el.focus({ preventScroll: true });
    });
  }
}

function chooseLongSpike(index: number, announce = true): void {
  const idx = ((index % 12) + 12) % 12;
  state.longSpike = idx;
  save();
  scene.setLongSpike(idx);
  activeAnatomy = null;
  updateAnatomyUI();
  if (state.tab === 'understand') {
    scene.setHighlightOverride('auto');
    scene.scrubTo(scene.getPathPos());
    updateScrubUI(scene.getPathPos(), false);
  } else {
    scene.setStep(state.step, false);
    if (camera.phase === 'guide' || camera.phase === 'scan') camera.setGuideStep(state.step);
  }
  updateGuides();
  updateStaticUI();
  if (announce) showToast(`Stachel Nr. ${idx + 1} ist jetzt dein langer Stachel.`);
}

function playBackPath(): void {
  if (reduceMotion) {
    pendingBack = true;
    scene.setStep(0, true);
    return;
  }
  pendingBack = true;
  scene.setStep(0, true);
}

scene.onSettle = () => {
  if (!pendingBack) return;
  pendingBack = false;
  state.step = 0;
  state.completed = Array(TOTAL).fill(false);
  save();
  updateGuides();
  updateStaticUI();
  if (camera.phase === 'guide') camera.setGuideStep(0);
  showToast('Rückweg fertig – der Igel ist wieder im Käfig.');
};

// ---------------------------------------------------------------------------
// Camera controller
// ---------------------------------------------------------------------------

const camEls = {
  viewport: $('#cam-viewport'),
  video: $<HTMLVideoElement>('#cam-video'),
  scanImg: $<HTMLImageElement>('#cam-scan-img'),
  overlay: $<HTMLCanvasElement>('#cam-overlay'),
  idleEl: $('#cam-idle'),
  loadingEl: $('#cam-loading'),
  loadingText: $('#cam-loading-text'),
  errorEl: $('#cam-error'),
  errorText: $('#cam-error-text'),
  liveControls: $('#cam-live-controls'),
  scanControls: $('#cam-scan-controls'),
  hintEl: $('#cam-hint'),
  hintText: $('#cam-hint-text'),
  liveChip: $('#cam-live-chip'),
  zoomValue: $('#cam-zoom-value'),
  zoomOut: $<HTMLButtonElement>('#cam-zoom-out'),
  zoomIn: $<HTMLButtonElement>('#cam-zoom-in'),
  fileInput: $<HTMLInputElement>('#cam-file-input'),
};

let camera: CameraController;

const PHASE_META: Record<CameraPhase, { eyebrow: string; title: string; lede: string; chip: string }> = {
  idle: {
    eyebrow: 'Kamera-Modus',
    title: 'Scanne deinen Igel.',
    lede: 'Ein Foto reicht. Der Scan schlägt den langen Stachel vor. Du prüfst und korrigierst mit dem Finger.',
    chip: 'Aus',
  },
  requesting: {
    eyebrow: 'Kamera-Modus',
    title: 'Einen Moment …',
    lede: 'Die Kamera wird gestartet. Bestätige die Frage deines Browsers, falls sie erscheint.',
    chip: 'Startet …',
  },
  processing: {
    eyebrow: 'Kamera-Modus',
    title: 'Scan läuft …',
    lede: 'Kupferkugel und Stachelspitzen werden gesucht. Das dauert nur einen Moment.',
    chip: 'Wertet aus …',
  },
  live: {
    eyebrow: 'Kamera-Modus',
    title: 'Käfig ins Bild holen.',
    lede: 'Halte den Käfig ruhig. Die Hinweise im Bild zeigen dir, ob Licht, Schärfe und Abstand passen.',
    chip: 'Live',
  },
  scan: {
    eyebrow: 'Kamera-Scan',
    title: 'Scan prüfen.',
    lede: 'Der Vorschlag ist ein Startpunkt. Tippe auf das Foto, um den langen Stachel und dein Tor zu setzen.',
    chip: 'Scan bereit',
  },
  guide: {
    eyebrow: 'Kamera-Guide',
    title: 'Dein Plan.',
    lede: 'Führe die Schritte am echten Käfig aus. Das Scan-Bild zeigt deine Markierungen.',
    chip: 'Guide',
  },
  error: {
    eyebrow: 'Kamera-Modus',
    title: 'Kein Kamerabild.',
    lede: 'Das ist kein Problem. Du kommst auch ohne Kamera ans Ziel.',
    chip: 'Nicht verfügbar',
  },
};

function syncCamTools(): void {
  $$('[data-cam-tool]').forEach((b) => {
    const active = b.dataset.camTool === camera.tool;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-pressed', String(active));
  });
  const desc = $('#cam-tool-desc');
  if (desc) {
    desc.textContent =
      camera.tool === 'long'
        ? 'Tippe auf die Spitze des langen Stachels. In der Nähe einer erkannten Spitze rastet dein Tipp ein.'
        : 'Tippe zwischen zwei Stäbe auf die breiteste Lücke. Das ist dein Tor.';
  }
}

const QUALITY_COPY: Record<PhotoIssue, { single: string; short: string; tip: string }> = {
  blur: {
    single: 'Foto ist unscharf',
    short: 'unscharf',
    tip: 'Halte das Handy ruhig und tippe vor der Aufnahme auf den Käfig. Mit einem neuen Foto werden die Stachelspitzen deutlicher.',
  },
  glare: {
    single: 'Licht spiegelt auf dem Metall',
    short: 'Spiegelung',
    tip: 'Drehe Handy oder Käfig leicht, damit die Kupferkugel nicht weiß überstrahlt.',
  },
  dark: {
    single: 'Foto ist zu dunkel',
    short: 'zu dunkel',
    tip: 'Nimm mehr Licht oder geh näher an eine Lampe.',
  },
};

function updateScanQuality(scan: ScanData | null): void {
  const box = $('#scan-quality-warning');
  const title = $('#scan-quality-title');
  const text = $('#scan-quality-text');
  const issues = scan?.quality.issues ?? [];
  if (!scan || issues.length === 0) {
    title.textContent = '';
    text.textContent = '';
    box.hidden = true;
    return;
  }
  const infos = issues.map((issue) => QUALITY_COPY[issue]);
  title.textContent =
    infos.length === 1 ? infos[0].single : `Foto prüfen: ${infos.map((info) => info.short).join(' und ')}`;
  text.textContent = infos.map((info) => info.tip).join(' ');
  box.hidden = false;
}

function updateCamScanInfo(): void {
  const scan = camera.scan;
  updateScanQuality(scan);
  const ballTile = $('#scan-status-ball');
  const tipsTile = $('#scan-status-tips');
  const tipEl = $('#scan-choice-tip');
  const gapEl = $('#scan-choice-gap');
  const summary = $('#cam-guide-summary');
  if (!scan) {
    tipEl.textContent = 'Noch nicht gesetzt';
    gapEl.textContent = 'Noch nicht markiert';
    if (summary) summary.textContent = 'Noch kein Scan vorhanden.';
    return;
  }
  const res = scan.result;
  const ballOk = Boolean(res.found && res.center);
  ballTile.dataset.state = ballOk ? 'ok' : 'warn';
  tipsTile.dataset.state = res.tips.length > 0 ? 'ok' : 'warn';
  $('#scan-status-ball-value').textContent = ballOk ? 'erkannt' : 'nicht erkannt';
  $('#scan-status-tips-value').textContent =
    res.tips.length > 0 ? `${res.tips.length} sichtbar` : res.found ? 'keine erkannt' : 'nicht erkannt';
  tipEl.textContent = scan.chosenTip ? scan.chosenLabel : 'Noch nicht gesetzt';
  gapEl.textContent = scan.gapPoint ? 'Im Foto markiert' : 'Noch nicht markiert';
  if (summary) {
    const tipLabel = scan.chosenTip ? scan.chosenLabel.replace('Vorschlag: ', 'Vorschlag ') : 'nicht markiert';
    summary.textContent = `Langer Stachel: ${tipLabel} · Tor: ${scan.gapPoint ? 'im Foto markiert' : 'aus dem 3D-Modell'}`;
  }
}

function updateLiveChip(): void {
  const textEl = $('#cam-live-chip-text');
  const chip = camEls.liveChip;
  if (!textEl || !chip) return;
  textEl.textContent = state.liveFound ? 'Kupfer erkannt' : 'Suche Kupfer';
  chip.dataset.state = state.liveFound ? 'ok' : 'search';
}

function updateZoomUI(zoom: number): void {
  const label = `${zoom.toFixed(1).replace('.', ',')}×`;
  camEls.zoomValue.textContent = label;
  camEls.zoomValue.setAttribute('aria-label', `Zoom zurücksetzen, aktuell ${label.replace('×', '-fach')}`);
  camEls.zoomOut.disabled = zoom <= 1;
  camEls.zoomIn.disabled = zoom >= 3;
}

function updateCameraPanel(): void {
  const phase = camera.phase;
  const meta = PHASE_META[phase];
  $('#cam-eyebrow').textContent = meta.eyebrow;
  $('#cam-panel-title').textContent = meta.title;
  $('#cam-panel-lede').textContent = meta.lede;
  $('#cam-panel-lede').hidden = false;
  $('#cam-mode-chip').textContent = meta.chip;
  $$('[data-cam-section]').forEach((sec) => {
    sec.hidden = sec.dataset.camSection !== phase;
  });
  if (phase === 'scan' || phase === 'guide') {
    syncCamTools();
    updateCamScanInfo();
    updateGuides();
  }
  updateLiveChip();
}

camera = new CameraController({
  viewport: camEls.viewport,
  video: camEls.video,
  scanImg: camEls.scanImg,
  overlay: camEls.overlay,
  idleEl: camEls.idleEl,
  loadingEl: camEls.loadingEl,
  loadingText: camEls.loadingText,
  errorEl: camEls.errorEl,
  errorText: camEls.errorText,
  liveControls: camEls.liveControls,
  scanControls: camEls.scanControls,
  hintEl: camEls.hintEl,
  hintText: camEls.hintText,
  liveChip: camEls.liveChip,
  fileInput: camEls.fileInput,
  callbacks: {
    onPhase: (phase) => {
      if (phase === 'live') {
        state.liveFound = false;
      }
      if (phase === 'guide') {
        scene.setStep(state.step, false);
      }
      updateCameraPanel();
    },
    onScan: () => {
      syncCamTools();
      updateCamScanInfo();
    },
    onTool: () => {
      syncCamTools();
    },
    onLive: (res) => {
      state.liveFound = Boolean(res && res.found);
      updateLiveChip();
    },
    onZoom: (zoom) => {
      updateZoomUI(zoom);
    },
  },
});

// ---------------------------------------------------------------------------
// Tab handling
// ---------------------------------------------------------------------------

function moveStageShell(tab: Tab): void {
  const shell = $('#stage-shell');
  if (tab === 'understand') {
    const slot = $('#stage-slot-understand');
    if (shell.parentElement !== slot) slot.appendChild(shell);
  } else if (tab === 'solve') {
    const slot = $('#stage-slot');
    if (shell.parentElement !== slot) slot.appendChild(shell);
  }
}

function updateTabUI(): void {
  $$('[data-view]').forEach((v) => {
    v.hidden = v.dataset.view !== state.tab;
  });
  $$('.topnav [data-tab-go], .mobile-nav [data-tab-go]').forEach((b) => {
    const active = b.dataset.tabGo === state.tab;
    b.classList.toggle('is-active', active);
    if (active) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
}

function stopScrubPlayback(): void {
  if (scrub.raf) cancelAnimationFrame(scrub.raf);
  scrub.raf = 0;
  scrub.playing = false;
  updatePlayButton();
}

function enterUnderstand(): void {
  stopScrubPlayback();
  pendingBack = false;
  activeAnatomy = null;
  scene.setHighlightOverride('auto');
  scene.setStep(state.step, false);
  scene.scrubTo(state.step);
  updateAnatomyUI();
  updateScrubUI(state.step, false);
  updateStaticUI();
}

function leaveUnderstand(): void {
  stopScrubPlayback();
  activeAnatomy = null;
  scene.setHighlightOverride('auto');
  scene.endScrub();
  scene.setStep(state.step, false);
  updateAnatomyUI();
  updateStaticUI();
}

function setTab(tab: Tab): void {
  if (state.tab === tab) return;
  const prev = state.tab;
  if (prev === 'camera') camera.suspend();
  if (prev === 'understand') stopScrubPlayback();
  state.tab = tab;
  moveStageShell(tab);
  updateTabUI();

  if (tab === 'camera') {
    scene.setVisible(false);
    scene.endScrub();
    scene.setHighlightOverride('auto');
    updateCameraPanel();
  } else if (tab === 'understand') {
    scene.setVisible(true);
    enterUnderstand();
  } else {
    scene.setVisible(true);
    leaveUnderstand();
  }
  if (tab !== 'camera') {
    scene.resetView();
  } else {
    updateStaticUI();
  }
  if (tab !== 'solve' && window.scrollY > 120) {
    window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
  }
  hydrateStaticIcons();
  window.requestAnimationFrame(() => {
    if (tab !== 'camera') scene.resize();
  });
}

// ---------------------------------------------------------------------------
// Verstehen: scrubber, anatomy
// ---------------------------------------------------------------------------

const scrubRange = $<HTMLInputElement>('#scrub-range');
const scrub = { raf: 0, playing: false, from: 0, to: 0, start: 0, dur: 0 };

function updatePlayButton(): void {
  const btn = $('#btn-scrub-play');
  btn.innerHTML = icon(scrub.playing ? 'pause' : 'play', 20);
  btn.setAttribute('aria-label', scrub.playing ? 'Bewegung anhalten' : 'Bewegung abspielen');
  btn.classList.toggle('is-playing', scrub.playing);
}

function updateScrubUI(t: number, writeRange = true): void {
  const clamped = clamp(t, 0, TOTAL - 1);
  const idx = clamp(Math.round(clamped), 0, TOTAL - 1);
  $('#scrub-label').textContent = WAYPOINT_LABELS[idx];
  if (writeRange) scrubRange.value = String(Math.round(clamped * 100));
  scrubRange.style.setProperty('--fill', `${(clamped / (TOTAL - 1)) * 100}%`);
  if (state.tab === 'understand') $('#stage-step-num').textContent = pad2(idx + 1);
  scrubRange.setAttribute('aria-valuetext', `${WAYPOINT_LABELS[idx]} (Phase ${idx + 1} von ${TOTAL})`);
}

function startScrubAnimation(to: number): void {
  stopScrubPlayback();
  activeAnatomy = null;
  scene.setHighlightOverride('auto');
  updateAnatomyUI();
  let from = scene.getPathPos();
  if (Math.abs(from - to) < 0.02) from = to === TOTAL - 1 ? 0 : TOTAL - 1;
  if (reduceMotion) {
    scene.endScrub();
    scene.scrubTo(to);
    updateScrubUI(to);
    return;
  }
  scene.endScrub();
  scrub.from = from;
  scrub.to = to;
  scrub.start = performance.now();
  scrub.dur = 850 + 640 * Math.abs(to - from);
  scrub.playing = true;
  updatePlayButton();
  const tick = (now: number) => {
    if (!scrub.playing) return;
    const k = clamp((now - scrub.start) / scrub.dur, 0, 1);
    const t = scrub.from + (scrub.to - scrub.from) * easeInOutCubic(k);
    scene.scrubTo(t);
    updateScrubUI(t);
    if (k < 1) {
      scrub.raf = requestAnimationFrame(tick);
    } else {
      scrub.raf = 0;
      scrub.playing = false;
      updatePlayButton();
      scene.scrubTo(to);
      updateScrubUI(to);
    }
  };
  scrub.raf = requestAnimationFrame(tick);
}

function handleScrubInput(): void {
  stopScrubPlayback();
  activeAnatomy = null;
  scene.setHighlightOverride('auto');
  updateAnatomyUI();
  const t = Number(scrubRange.value) / 100;
  scene.scrubTo(t);
  const idx = clamp(Math.round(t), 0, TOTAL - 1);
  $('#scrub-label').textContent = WAYPOINT_LABELS[idx];
  scrubRange.style.setProperty('--fill', `${(t / (TOTAL - 1)) * 100}%`);
  scrubRange.setAttribute('aria-valuetext', `${WAYPOINT_LABELS[idx]} (Phase ${idx + 1} von ${TOTAL})`);
  if (state.tab === 'understand') $('#stage-step-num').textContent = pad2(idx + 1);
}

// ---------------------------------------------------------------------------
// Global event wiring
// ---------------------------------------------------------------------------

function handleCamAction(action: string): void {
  switch (action) {
    case 'start':
      void camera.startCamera();
      break;
    case 'upload':
      camera.pickFile();
      break;
    case 'capture':
      void camera.capture();
      break;
    case 'stop':
      camera.stopCamera();
      break;
    case 'flip':
      void camera.startCamera(true);
      break;
    case 'zoom-in':
      camera.zoomIn();
      break;
    case 'zoom-out':
      camera.zoomOut();
      break;
    case 'zoom-reset':
      camera.resetZoom();
      break;
    case 'rescan':
      void camera.rescan();
      break;
    case 'guide':
      if (camera.scan) camera.setGuide(state.step);
      break;
    case 'back-to-scan':
      camera.backToScan();
      break;
    case 'auto': {
      const applied = camera.useAutoTip();
      showToast(applied ? 'Vorschlag übernommen.' : 'Kein Vorschlag gefunden – tippe auf die Spitze.');
      break;
    }
  }
}

document.addEventListener('click', (e) => {
  const target = e.target as HTMLElement;
  if (!target || typeof target.closest !== 'function') return;

  if (target.closest('[data-privacy-open]')) {
    privacyDialog.showModal();
    return;
  }
  if (target.closest('[data-privacy-close]')) {
    privacyDialog.close();
    return;
  }

  const tabBtn = target.closest<HTMLElement>('[data-tab-go]');
  if (tabBtn) {
    setTab(tabBtn.dataset.tabGo as Tab);
    return;
  }

  const stepBtn = target.closest<HTMLElement>('[data-step-btn]');
  if (stepBtn) {
    goStep(Number(stepBtn.dataset.stepBtn), { focusSel: `[data-step-btn="${stepBtn.dataset.stepBtn}"]` });
    return;
  }
  if (target.closest('[data-step-prev]')) {
    goStep(state.step - 1, { focusSel: '[data-step-prev]' });
    return;
  }
  if (target.closest('[data-step-next]')) {
    goStep(state.step + 1, { focusSel: '[data-step-next]' });
    return;
  }
  if (target.closest('[data-step-restart]')) {
    state.completed = Array(TOTAL).fill(false);
    save();
    goStep(0, { focusSel: '[data-step-next]' });
    return;
  }
  if (target.closest('[data-step-back]')) {
    playBackPath();
    return;
  }

  const camAction = target.closest<HTMLElement>('[data-cam-action]');
  if (camAction) {
    handleCamAction(camAction.dataset.camAction || '');
    return;
  }
  const camDemo = target.closest<HTMLElement>('[data-cam-demo]');
  if (camDemo) {
    void camera.loadDemo(camDemo.dataset.camDemo === '2' ? 2 : 1);
    return;
  }
  const camTool = target.closest<HTMLElement>('[data-cam-tool]');
  if (camTool) {
    camera.setTool(camTool.dataset.camTool === 'gap' ? 'gap' : 'long');
    return;
  }

  const anatomy = target.closest<HTMLElement>('[data-anatomy]');
  if (anatomy) {
    const id = anatomy.dataset.anatomy as 'gap' | 'long' | 'shorts';
    stopScrubPlayback();
    activeAnatomy = activeAnatomy === id ? null : id;
    scene.setHighlightOverride(activeAnatomy ?? 'auto');
    updateAnatomyUI();
    return;
  }

  if (target.closest('#btn-labels')) {
    state.labels = !state.labels;
    scene.setLabels(state.labels);
    save();
    updateStaticUI();
    return;
  }
  if (target.closest('#btn-xray')) {
    state.xray = !state.xray;
    scene.setXray(state.xray);
    save();
    updateStaticUI();
    return;
  }
  if (target.closest('#btn-focus')) {
    scene.resetView();
    return;
  }
  if (target.closest('#btn-next-spike')) {
    chooseLongSpike(state.longSpike + 1);
    return;
  }
  if (target.closest('#btn-reset-progress')) {
    pendingBack = false;
    state.step = 0;
    state.completed = Array(TOTAL).fill(false);
    save();
    if (state.tab === 'understand') {
      enterUnderstand();
    } else {
      updateGuides();
      updateStaticUI();
      scene.setStep(0, false);
      if (camera.phase === 'guide') camera.setGuideStep(0);
    }
    showToast('Fortschritt zurückgesetzt.');
    return;
  }
  if (target.closest('#btn-cam-upload-top')) {
    camera.pickFile();
    return;
  }
  if (target.closest('#btn-scrub-play')) {
    if (scrub.playing) stopScrubPlayback();
    else startScrubAnimation(TOTAL - 1);
    return;
  }
  if (target.closest('#btn-scrub-back')) {
    startScrubAnimation(0);
    return;
  }
  if (target.closest('#btn-lab-reset')) {
    stopScrubPlayback();
    activeAnatomy = null;
    scene.setHighlightOverride('auto');
    updateAnatomyUI();
    scene.scrubTo(0);
    updateScrubUI(0);
    return;
  }
});

scrubRange.addEventListener('input', handleScrubInput);
camEls.fileInput.addEventListener('change', () => {
  const file = camEls.fileInput.files?.[0];
  if (file) {
    if (!file.type.startsWith('image/')) {
      showToast('Diese Datei ist kein Bild. Bitte wähle ein Foto (JPG, PNG oder WebP).');
    } else {
      void camera.handleFile(file);
    }
  }
  camEls.fileInput.value = '';
});

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || privacyDialog.open) return;
  const t = e.target as HTMLElement | null;
  if (t && typeof t.closest === 'function' && t.closest('input, textarea, select, [contenteditable="true"]')) return;
  const inGuide = state.tab === 'solve' || (state.tab === 'camera' && camera.phase === 'guide');
  if (!inGuide) return;
  if (e.key === 'ArrowRight') {
    if (state.step < TOTAL - 1) {
      e.preventDefault();
      goStep(state.step + 1, { focusSel: '[data-step-next]' });
    }
  } else if (e.key === 'ArrowLeft') {
    if (state.step > 0) {
      e.preventDefault();
      goStep(state.step - 1, { focusSel: '[data-step-prev]' });
    }
  }
});

// React to reduced-motion changes while the app is open
reduceMotionQuery.addEventListener('change', (e) => {
  reduceMotion = e.matches;
  scene.setReduceMotion(reduceMotion);
  updatePlayButton();
});

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

buildTrickStrip();
buildAnatomy();
hydrateStaticIcons();
updateAnatomyUI();
updateGuides();
updateScrubUI(0, false);
updateStaticUI();
updateCameraPanel();
updateZoomUI(1);
updateTabUI();
save();

// Register the service worker in production builds only.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      /* offline mode is optional */
    });
  });
}
