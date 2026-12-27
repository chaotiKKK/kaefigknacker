import {
  analyzeCopper,
  fitRect,
  normToStage,
  stageToNorm,
  type CopperScan,
  type FitRect,
  type NormPoint,
  type SourceRect,
  type SpikeTip,
} from '../vision/copper';
import { analyzeQuality, qualityIssues, type PhotoQuality, type QualityMetrics } from '../vision/quality';

export type CameraPhase = 'idle' | 'requesting' | 'processing' | 'live' | 'scan' | 'guide' | 'error';
export type CameraTool = 'long' | 'gap';

export const CAMERA_ZOOM_MIN = 1;
export const CAMERA_ZOOM_MAX = 3;
export const CAMERA_ZOOM_STEP = 0.5;

const LIVE_ANALYSIS_SIZE = 320;
/** Copper radius relative to the longer analysis side; the detector saturates near 0.064. */
const LIVE_MIN_COPPER_RADIUS = 0.055;
const LIVE_OFF_CENTER = 0.33;

type LiveHintState = 'search' | 'ok' | 'warn' | 'tip';

export interface ScanPoint {
  x: number;
  y: number;
  /** Set when the point snapped to a detected spike tip. */
  tipId: number | null;
  custom: boolean;
}

export interface ScanData {
  src: string;
  image: HTMLImageElement;
  srcW: number;
  srcH: number;
  result: CopperScan;
  quality: PhotoQuality;
  chosenTip: ScanPoint | null;
  chosenLabel: string;
  gapPoint: NormPoint | null;
  label: string;
}

export interface CameraCallbacks {
  onPhase: (phase: CameraPhase, error?: string | null) => void;
  onScan: (scan: ScanData | null) => void;
  onTool: (tool: CameraTool) => void;
  onLive: (result: CopperScan | null) => void;
  onZoom: (zoom: number) => void;
}

const delay = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Bild konnte nicht geladen werden'));
    img.src = src;
  });
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, h / 2, w / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

export class CameraController {
  private video: HTMLVideoElement;
  private scanImg: HTMLImageElement;
  private overlay: HTMLCanvasElement;
  private viewport: HTMLElement;
  private idleEl: HTMLElement;
  private loadingEl: HTMLElement;
  private loadingText: HTMLElement;
  private errorEl: HTMLElement;
  private errorText: HTMLElement;
  private liveControls: HTMLElement;
  private scanControls: HTMLElement;
  private hintEl: HTMLElement;
  private hintText: HTMLElement;
  private liveChip: HTMLElement;
  private fileInput: HTMLInputElement;

  private cb: CameraCallbacks;
  phase: CameraPhase = 'idle';
  tool: CameraTool = 'long';
  scan: ScanData | null = null;
  liveResult: CopperScan | null = null;
  private zoomValue = 1;
  private liveCropRect: SourceRect | null = null;
  private liveQualityAvg: QualityMetrics | null = null;
  private liveHintKey = '';
  private liveHintPendingKey = '';
  private liveHintPendingCount = 0;
  private smoothCenter: NormPoint | null = null;
  private smoothRadius = 0;

  private stream: MediaStream | null = null;
  private facingMode: 'environment' | 'user' = 'environment';
  private startToken = 0;
  private scanToken = 0;
  private liveTimer: number | null = null;
  private animFrame = 0;
  private guideStep = 0;
  private resizeObserver: ResizeObserver;
  private disposed = false;
  private errorMessage: string | null = null;

  constructor(opts: {
    viewport: HTMLElement;
    video: HTMLVideoElement;
    scanImg: HTMLImageElement;
    overlay: HTMLCanvasElement;
    idleEl: HTMLElement;
    loadingEl: HTMLElement;
    loadingText: HTMLElement;
    errorEl: HTMLElement;
    errorText: HTMLElement;
    liveControls: HTMLElement;
    scanControls: HTMLElement;
    hintEl: HTMLElement;
    hintText: HTMLElement;
    liveChip: HTMLElement;
    fileInput: HTMLInputElement;
    callbacks: CameraCallbacks;
  }) {
    this.viewport = opts.viewport;
    this.video = opts.video;
    this.scanImg = opts.scanImg;
    this.overlay = opts.overlay;
    this.idleEl = opts.idleEl;
    this.loadingEl = opts.loadingEl;
    this.loadingText = opts.loadingText;
    this.errorEl = opts.errorEl;
    this.errorText = opts.errorText;
    this.liveControls = opts.liveControls;
    this.scanControls = opts.scanControls;
    this.hintEl = opts.hintEl;
    this.hintText = opts.hintText;
    this.liveChip = opts.liveChip;
    this.fileInput = opts.fileInput;
    this.cb = opts.callbacks;

    this.video.muted = true;
    this.video.playsInline = true;
    this.video.setAttribute('playsinline', '');
    this.video.setAttribute('muted', '');

    this.overlay.addEventListener('click', this.handleOverlayClick);
    this.resizeObserver = new ResizeObserver(() => this.redraw());
    this.resizeObserver.observe(this.viewport);
    document.addEventListener('visibilitychange', this.handleVisibility);
    this.applyStage();
  }

  dispose(): void {
    this.disposed = true;
    this.stopTracks();
    this.cancelAnim();
    this.overlay.removeEventListener('click', this.handleOverlayClick);
    this.resizeObserver.disconnect();
    document.removeEventListener('visibilitychange', this.handleVisibility);
  }

  private handleVisibility = (): void => {
    if (document.hidden && (this.phase === 'live' || this.phase === 'requesting')) {
      this.suspend();
    }
  };

  // -------------------------------------------------------------------------
  // Camera lifecycle
  // -------------------------------------------------------------------------

  async startCamera(flip = false): Promise<void> {
    if (flip) this.facingMode = this.facingMode === 'environment' ? 'user' : 'environment';
    this.zoomValue = CAMERA_ZOOM_MIN;
    this.cb.onZoom(this.zoomValue);
    this.resetLiveFeedback();
    const token = ++this.startToken;
    this.scanToken++;
    this.cancelAnim();
    this.stopTracks();
    this.errorMessage = null;
    this.setPhase('requesting');

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.fail(
        'Dieser Browser gibt keinen Kamerazugriff frei. Du kannst trotzdem ein Foto hochladen oder den Handmodus ohne Kamera nutzen.',
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: this.facingMode },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
      });
      if (token !== this.startToken || this.disposed) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;
      this.video.srcObject = stream;
      try {
        await this.video.play();
      } catch {
        /* autoplay may still resume once metadata arrives */
      }
      await this.waitForVideo();
      if (token !== this.startToken || this.disposed) return;
      this.smoothCenter = null;
      this.smoothRadius = 0;
      this.setPhase('live');
      this.scheduleLive();
    } catch (err) {
      if (token !== this.startToken || this.disposed) return;
      this.fail(this.mapCameraError(err));
    }
  }

  private waitForVideo(): Promise<void> {
    if (this.video.readyState >= 2 && this.video.videoWidth > 0) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        this.video.removeEventListener('loadeddata', finish);
        this.video.removeEventListener('loadedmetadata', finish);
        window.clearTimeout(timer);
        resolve();
      };
      const timer = window.setTimeout(finish, 2500);
      this.video.addEventListener('loadeddata', finish);
      this.video.addEventListener('loadedmetadata', finish);
    });
  }

  private mapCameraError(err: unknown): string {
    const name = (err as DOMException | undefined)?.name || '';
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      return 'Der Kamerazugriff wurde nicht erlaubt. Erlaube die Kamera in den Browser-Einstellungen oder lade ein Foto hoch.';
    }
    if (name === 'NotFoundError' || name === 'OverconstrainedError') {
      return 'Auf diesem Gerät wurde keine passende Kamera gefunden. Lade ein Foto hoch oder nutze den Handmodus.';
    }
    if (name === 'NotReadableError') {
      return 'Die Kamera wird gerade von einer anderen App benutzt. Schließe die andere App und versuche es erneut.';
    }
    return 'Die Kamera konnte nicht gestartet werden. Lade ein Foto hoch oder nutze den Handmodus ohne Kamera.';
  }

  private fail(message: string): void {
    this.errorMessage = message;
    this.stopTracks();
    this.cancelAnim();
    this.setPhase('error', message);
  }

  stopCamera(): void {
    this.startToken++;
    this.stopTracks();
    this.liveResult = null;
    this.smoothCenter = null;
    this.resetLiveFeedback();
    if (this.phase === 'live' || this.phase === 'requesting') {
      this.setPhase('idle');
    } else {
      this.redraw();
    }
  }

  /** Called when the user leaves the camera tab. Keeps scans, releases the live camera. */
  suspend(): void {
    if (this.phase === 'live' || this.phase === 'requesting') {
      this.startToken++;
      this.stopTracks();
      this.scanToken++;
      this.liveResult = null;
      this.smoothCenter = null;
      this.resetLiveFeedback();
      this.setPhase('idle');
    }
  }

  zoomIn(): void {
    this.setZoom(this.zoomValue + CAMERA_ZOOM_STEP);
  }

  zoomOut(): void {
    this.setZoom(this.zoomValue - CAMERA_ZOOM_STEP);
  }

  resetZoom(): void {
    this.setZoom(CAMERA_ZOOM_MIN);
  }

  private setZoom(next: number): void {
    if (this.phase !== 'live') return;
    const steps = Math.round(next / CAMERA_ZOOM_STEP);
    const clamped = Math.max(CAMERA_ZOOM_MIN, Math.min(CAMERA_ZOOM_MAX, steps * CAMERA_ZOOM_STEP));
    if (clamped === this.zoomValue) return;
    this.zoomValue = clamped;
    this.applyVideoTransform();
    // Coordinates from the previous zoom level no longer match the new crop.
    this.liveResult = null;
    this.liveCropRect = null;
    this.liveQualityAvg = null;
    this.liveHintKey = '';
    this.liveHintPendingKey = '';
    this.liveHintPendingCount = 0;
    this.smoothCenter = null;
    this.smoothRadius = 0;
    this.redraw();
    this.cb.onZoom(this.zoomValue);
  }

  private applyVideoTransform(): void {
    this.video.style.transform = this.phase === 'live' && this.zoomValue > 1 ? `scale(${this.zoomValue})` : '';
  }

  private resetLiveFeedback(): void {
    this.liveCropRect = null;
    this.liveQualityAvg = null;
    this.liveHintKey = '';
    this.liveHintPendingKey = '';
    this.liveHintPendingCount = 0;
  }

  /** Source rectangle that is visible in the viewport (object-fit: cover) at the current zoom. */
  private computeLiveCrop(vw: number, vh: number): SourceRect {
    const rect = this.viewport.getBoundingClientRect();
    const boxW = rect.width > 0 ? rect.width : vw;
    const boxH = rect.height > 0 ? rect.height : vh;
    const fit = fitRect(vw, vh, boxW, boxH, 'cover');
    // `fit.w/h` describe the scaled video, not the window: the visible source
    // size is the viewport size divided by the cover scale.
    const visibleW = fit.scale > 0 ? Math.min(vw, boxW / fit.scale) : vw;
    const visibleH = fit.scale > 0 ? Math.min(vh, boxH / fit.scale) : vh;
    const w = Math.max(1, visibleW / this.zoomValue);
    const h = Math.max(1, visibleH / this.zoomValue);
    return { x: (vw - w) / 2, y: (vh - h) / 2, w, h };
  }

  private stopTracks(): void {
    if (this.liveTimer !== null) {
      window.clearTimeout(this.liveTimer);
      this.liveTimer = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    try {
      this.video.pause();
    } catch {
      /* ignore */
    }
    if (this.video.srcObject) {
      this.video.srcObject = null;
    }
  }

  // -------------------------------------------------------------------------
  // Live loop
  // -------------------------------------------------------------------------

  private scheduleLive(): void {
    if (this.phase !== 'live') return;
    this.liveTimer = window.setTimeout(() => {
      if (this.phase !== 'live' || !this.stream) return;
      const vw = this.video.videoWidth;
      const vh = this.video.videoHeight;
      if (vw > 0 && vh > 0 && this.video.readyState >= 2) {
        const crop = this.computeLiveCrop(vw, vh);
        this.liveCropRect = crop;
        const res = analyzeCopper(this.video, vw, vh, LIVE_ANALYSIS_SIZE, crop);
        this.liveResult = res;
        const rawQuality = analyzeQuality(this.video, vw, vh, { copper: res, crop, maxDim: LIVE_ANALYSIS_SIZE });
        const quality = this.smoothLiveQuality(rawQuality);
        if (res.found && res.center) {
          if (!this.smoothCenter) {
            this.smoothCenter = { ...res.center };
            this.smoothRadius = res.radius;
          } else {
            this.smoothCenter.x += (res.center.x - this.smoothCenter.x) * 0.45;
            this.smoothCenter.y += (res.center.y - this.smoothCenter.y) * 0.45;
            this.smoothRadius += (res.radius - this.smoothRadius) * 0.45;
          }
        } else {
          this.smoothCenter = null;
        }
        this.applyHintForLive(res, quality);
        this.cb.onLive(res);
        this.redraw();
      }
      this.scheduleLive();
    }, 300);
  }

  private smoothLiveQuality(q: QualityMetrics): QualityMetrics {
    if (!this.liveQualityAvg) {
      this.liveQualityAvg = { sharpness: q.sharpness, glare: q.glare, brightness: q.brightness };
    } else {
      const k = 0.5;
      this.liveQualityAvg.sharpness += (q.sharpness - this.liveQualityAvg.sharpness) * k;
      this.liveQualityAvg.glare += (q.glare - this.liveQualityAvg.glare) * k;
      this.liveQualityAvg.brightness += (q.brightness - this.liveQualityAvg.brightness) * k;
    }
    return { ...this.liveQualityAvg };
  }

  private applyHintForLive(res: CopperScan | null, quality: QualityMetrics | null): void {
    if (this.phase !== 'live') return;
    if (!quality) {
      this.setLiveHint('search', 'Suche Kupfer im Bild …', 'search');
      return;
    }
    const found = Boolean(res && res.found && res.center);
    // Without a copper ball there is nothing meaningful to judge sharpness on.
    const issues = qualityIssues(quality, found).filter((issue) => found || issue !== 'blur');
    let key = 'ready';
    let text = 'Bereit – jetzt Scan aufnehmen';
    let state: LiveHintState = 'ok';
    if (issues.includes('glare')) {
      key = 'glare';
      text = 'Licht spiegelt – Kamera leicht drehen';
      state = 'warn';
    } else if (issues.includes('dark')) {
      // Low light comes before sharpness: dim frames are often soft too.
      key = 'dark';
      text = 'Zu dunkel – mehr Licht auf das Kupfer';
      state = 'warn';
    } else if (issues.includes('blur')) {
      key = 'blur';
      text = 'Zu unscharf – halte das Handy ruhig';
      state = 'warn';
    } else if (!found || !res || !res.center) {
      key = 'search';
      text = 'Kupfer suchen – Käfig ins Bild halten';
      state = 'search';
    } else {
      const maxSide = Math.max(res.width, res.height) || 1;
      const radiusShare = (res.radius * res.width) / maxSide;
      if (radiusShare < LIVE_MIN_COPPER_RADIUS) {
        if (this.zoomValue >= CAMERA_ZOOM_MAX) {
          key = 'closer';
          text = 'Kupfer ist klein – geh näher an den Käfig';
        } else {
          key = 'small';
          text = 'Kupfer ist klein – mit + heranzoomen';
        }
        state = 'tip';
      } else if (
        Math.abs(res.center.x - 0.5) > LIVE_OFF_CENTER ||
        Math.abs(res.center.y - 0.5) > LIVE_OFF_CENTER
      ) {
        key = 'offcenter';
        text = 'Kugel mittig halten';
        state = 'tip';
      }
    }
    this.setLiveHint(key, text, state);
  }

  /** Change the live hint only when the same suggestion holds for two frames in a row. */
  private setLiveHint(key: string, text: string, state: LiveHintState): void {
    if (key !== this.liveHintPendingKey) {
      this.liveHintPendingKey = key;
      this.liveHintPendingCount = 1;
    } else {
      this.liveHintPendingCount++;
    }
    if (key === this.liveHintKey) return;
    if (this.liveHintKey !== '' && this.liveHintPendingCount < 2) return;
    this.liveHintKey = key;
    this.hintText.textContent = text;
    this.hintEl.dataset.state = state;
  }

  // -------------------------------------------------------------------------
  // Scans
  // -------------------------------------------------------------------------

  async capture(): Promise<void> {
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (this.phase !== 'live' || !vw || !vh) return;
    // Capture exactly the visible part of the preview, including the digital zoom.
    const crop = this.computeLiveCrop(vw, vh);
    const maxSide = 1400;
    const scale = Math.min(1, maxSide / Math.max(crop.w, crop.h));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(crop.w * scale));
    c.height = Math.max(1, Math.round(crop.h * scale));
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(this.video, crop.x, crop.y, crop.w, crop.h, 0, 0, c.width, c.height);
    const dataUrl = c.toDataURL('image/jpeg', 0.9);
    this.startToken++;
    this.stopTracks();
    this.liveResult = null;
    this.resetLiveFeedback();
    await this.prepareScan(dataUrl, 'Kamera-Foto');
  }

  async loadDemo(n: 1 | 2): Promise<void> {
    this.startToken++;
    await this.prepareScan(`./samples/puzzle-${n}.webp`, `Beispielfoto ${n}`);
  }

  pickFile(): void {
    this.fileInput.value = '';
    this.fileInput.click();
  }

  async handleFile(file: File): Promise<void> {
    if (!file.type.startsWith('image/')) {
      this.fail('Diese Datei ist kein Bild. Bitte wähle ein Foto (JPG, PNG oder WebP).');
      return;
    }
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('read error'));
        reader.readAsDataURL(file);
      });
      this.startToken++;
      await this.prepareScan(dataUrl, file.name ? 'Dein Foto' : 'Foto');
    } catch {
      this.fail('Das Foto konnte nicht gelesen werden. Bitte versuche es mit einem anderen Bild.');
    }
  }

  private async prepareScan(src: string, label: string): Promise<void> {
    const token = ++this.scanToken;
    this.cancelAnim();
    this.stopTracks();
    this.liveResult = null;
    this.smoothCenter = null;
    this.resetLiveFeedback();
    this.errorMessage = null;
    this.setPhase('processing');
    this.loadingText.textContent = 'Foto wird ausgewertet …';

    let img: HTMLImageElement;
    try {
      img = await loadImage(src);
    } catch {
      if (token === this.scanToken) this.fail('Das Bild konnte nicht geladen werden. Bitte versuche es noch einmal.');
      return;
    }
    await delay(460);
    if (token !== this.scanToken || this.disposed) return;

    const result = analyzeCopper(img, img.naturalWidth, img.naturalHeight, 560);
    const quality = analyzeQuality(img, img.naturalWidth, img.naturalHeight, { copper: result, maxDim: 560 });
    let chosenTip: ScanPoint | null = null;
    let chosenLabel = 'Noch nicht gesetzt';
    if (result.found && result.tips.length > 0) {
      const tip = result.tips[0];
      chosenTip = { x: tip.x, y: tip.y, tipId: tip.id, custom: false };
      chosenLabel = `Vorschlag: Spitze ${tip.id + 1}`;
    }
    this.scan = {
      src,
      image: img,
      srcW: img.naturalWidth,
      srcH: img.naturalHeight,
      result,
      quality,
      chosenTip,
      chosenLabel,
      gapPoint: null,
      label,
    };
    this.scanImg.src = src;
    this.tool = 'long';
    this.guideStep = 0;
    this.setPhase('scan');
    this.cb.onScan(this.scan);
    this.cb.onTool(this.tool);
    this.redraw();
  }

  async rescan(): Promise<void> {
    // A live capture goes straight back to the camera. Demo and uploaded photos
    // return to the start screen so the flow also works without a camera.
    if (this.scan?.label === 'Kamera-Foto') {
      await this.startCamera();
      return;
    }
    this.startToken++;
    this.stopTracks();
    this.setPhase('idle');
  }

  setTool(tool: CameraTool): void {
    this.tool = tool;
    this.cb.onTool(tool);
    this.applyStage();
    this.redraw();
  }

  useAutoTip(): boolean {
    if (!this.scan) return false;
    const { result } = this.scan;
    let applied = false;
    if (result.found && result.tips.length > 0) {
      const tip = result.tips[0];
      this.scan.chosenTip = { x: tip.x, y: tip.y, tipId: tip.id, custom: false };
      this.scan.chosenLabel = `Vorschlag: Spitze ${tip.id + 1}`;
      applied = true;
    } else {
      this.scan.chosenTip = null;
      this.scan.chosenLabel = 'Kein Vorschlag gefunden';
    }
    this.cb.onScan(this.scan);
    this.redraw();
    return applied;
  }

  setGuide(step: number): void {
    this.guideStep = step;
    if (!this.scan) return;
    this.setPhase('guide');
    this.redraw();
  }

  setGuideStep(step: number): void {
    this.guideStep = step;
    if (this.phase === 'guide') {
      this.cb.onTool(this.tool);
      this.redraw();
    }
  }

  backToScan(): void {
    if (!this.scan) return;
    this.setPhase('scan');
    this.redraw();
  }

  // -------------------------------------------------------------------------
  // Tap handling on the scan image
  // -------------------------------------------------------------------------

  private handleOverlayClick = (e: MouseEvent): void => {
    if (this.phase !== 'scan' || !this.scan) return;
    const rect = this.viewport.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const fit = fitRect(this.scan.srcW, this.scan.srcH, rect.width, rect.height, 'contain');
    const norm = stageToNorm(x, y, fit);
    if (norm.x < 0 || norm.x > 1 || norm.y < 0 || norm.y > 1) {
      this.flashHint('Bitte tippe direkt ins Foto.');
      return;
    }
    const scan = this.scan;
    if (this.tool === 'long') {
      // Snap to the nearest detected tip when close enough
      let best: { tip: SpikeTip; dist: number } | null = null;
      const snapPx = Math.max(24, Math.max(rect.width, rect.height) * 0.036);
      for (const tip of scan.result.tips) {
        const sp = normToStage(tip, fit);
        const dist = Math.hypot(sp.x - x, sp.y - y);
        if (dist <= snapPx && (!best || dist < best.dist)) best = { tip, dist };
      }
      if (best) {
        scan.chosenTip = { x: best.tip.x, y: best.tip.y, tipId: best.tip.id, custom: false };
        scan.chosenLabel = `Spitze ${best.tip.id + 1}`;
      } else {
        scan.chosenTip = { x: norm.x, y: norm.y, tipId: null, custom: true };
        scan.chosenLabel = 'Eigene Auswahl';
      }
      this.cb.onScan(scan);
    } else {
      scan.gapPoint = { x: norm.x, y: norm.y };
      this.cb.onScan(scan);
    }
    this.redraw();
  };

  private flashHint(text: string): void {
    if (this.phase !== 'scan') return;
    const old = this.hintText.textContent;
    this.hintText.textContent = text;
    this.hintEl.classList.add('is-flash');
    window.setTimeout(() => {
      this.hintEl.classList.remove('is-flash');
      this.applyStage();
      if (this.hintText.textContent === text) this.hintText.textContent = old || this.hintText.textContent;
    }, 1500);
  }

  // -------------------------------------------------------------------------
  // Stage DOM + drawing
  // -------------------------------------------------------------------------

  private setPhase(phase: CameraPhase, error: string | null = null): void {
    if (this.phase === phase && phase !== 'error') {
      this.applyStage();
      return;
    }
    this.phase = phase;
    if (phase !== 'live' && this.liveTimer !== null) {
      window.clearTimeout(this.liveTimer);
      this.liveTimer = null;
    }
    if (phase === 'processing') this.loadingText.textContent = 'Foto wird ausgewertet …';
    if (phase === 'requesting') this.loadingText.textContent = 'Kamera wird gestartet …';
    if (error) this.errorText.textContent = error;
    this.applyStage();
    this.cb.onPhase(phase, error);
    this.startOverlayLoopIfNeeded();
    this.redraw();
  }

  private applyStage(): void {
    const p = this.phase;
    const show = (el: HTMLElement, on: boolean) => {
      el.hidden = !on;
    };
    this.viewport.dataset.mode = p;
    show(this.idleEl, p === 'idle');
    show(this.loadingEl, p === 'requesting' || p === 'processing');
    show(this.errorEl, p === 'error');
    show(this.liveControls, p === 'live');
    show(this.scanControls, p === 'scan');
    this.video.hidden = p !== 'live';
    this.applyVideoTransform();
    this.scanImg.hidden = !(p === 'scan' || p === 'guide');
    this.overlay.style.pointerEvents = p === 'scan' ? 'auto' : 'none';
    this.overlay.style.opacity = p === 'scan' || p === 'guide' || p === 'live' ? '1' : '0';

    show(this.hintEl, p === 'live' || p === 'scan' || p === 'guide');
    this.hintEl.dataset.tool = this.tool;
    this.hintEl.dataset.state = p === 'live' ? 'search' : p === 'scan' ? 'tool' : 'guide';
    if (p === 'scan') {
      if (this.tool === 'long') {
        this.hintText.textContent = 'Tippe auf die Spitze des langen Stachels';
      } else {
        this.hintText.textContent = 'Tippe auf die breiteste Lücke – dein Tor';
      }
      this.hintEl.classList.remove('is-flash');
    } else if (p === 'guide') {
      this.hintText.textContent = 'Scan-Bild mit deinen Markierungen';
    } else if (p === 'live') {
      this.hintText.textContent = 'Suche Kupfer im Bild …';
    }
    // live status chip
    if (this.liveChip) {
      this.liveChip.hidden = p !== 'live';
    }
  }

  private cancelAnim(): void {
    cancelAnimationFrame(this.animFrame);
    this.animFrame = 0;
  }

  private startOverlayLoopIfNeeded(): void {
    this.cancelAnim();
    if (this.phase !== 'scan' && this.phase !== 'guide') return;
    let last = 0;
    const loop = (now: number) => {
      if (this.phase !== 'scan' && this.phase !== 'guide') return;
      if (now - last >= 40) {
        last = now;
        this.drawScanOverlay(now / 1000);
      }
      this.animFrame = requestAnimationFrame(loop);
    };
    this.animFrame = requestAnimationFrame(loop);
  }

  redraw(): void {
    const rect = this.viewport.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = Math.round(rect.width * dpr);
    const ch = Math.round(rect.height * dpr);
    if (this.overlay.width !== cw || this.overlay.height !== ch) {
      this.overlay.width = cw;
      this.overlay.height = ch;
    }
    const ctx = this.overlay.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    if (this.phase === 'scan' || this.phase === 'guide') {
      this.drawScanOverlay(performance.now() / 1000);
    } else if (this.phase === 'live') {
      this.drawLiveOverlay(rect.width, rect.height);
    }
  }

  private drawScanOverlay(time: number): void {
    const scan = this.scan;
    if (!scan) return;
    const rect = this.viewport.getBoundingClientRect();
    const ctx = this.overlay.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (this.overlay.width !== Math.round(rect.width * dpr) || this.overlay.height !== Math.round(rect.height * dpr)) {
      this.redraw();
      return;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    const w = rect.width;
    const h = rect.height;
    const fit = fitRect(scan.srcW, scan.srcH, w, h, 'contain');
    const res = scan.result;
    const guide = this.phase === 'guide';
    const step = this.guideStep;
    const compact = fit.w < 250;
    const candR = compact ? 8 : 10;
    const tipR = scan.chosenTip && scan.chosenTip.tipId !== null ? (compact ? 10 : 12) : compact ? 12 : 15;
    const gapR = compact ? 12 : 15;

    // Subtle vignette frame inside image bounds
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 1;
    roundRectPath(ctx, fit.x + 1, fit.y + 1, fit.w - 2, fit.h - 2, 2);
    ctx.stroke();
    ctx.restore();

    const copper = '255, 158, 104';
    const teal = '111, 233, 214';
    const longStrong = !guide || step <= 1;

    // Ball ring
    let centerStage: { x: number; y: number } | null = null;
    if (res.found && res.center) {
      centerStage = normToStage(res.center, fit);
      const r = Math.max(18, res.radius * fit.w) + 4;
      const cx = centerStage.x;
      const cy = centerStage.y;
      const breathe = 1 + Math.sin(time * 2.2) * 0.025;
      ctx.save();
      ctx.strokeStyle = `rgba(${teal}, 0.55)`;
      ctx.lineWidth = 1.4;
      ctx.setLineDash([5, 6]);
      ctx.lineDashOffset = -time * 8;
      ctx.beginPath();
      ctx.arc(cx, cy, r * breathe, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      // corner ticks
      for (let i = 0; i < 4; i++) {
        const a0 = Math.PI / 4 + (i * Math.PI) / 2;
        ctx.beginPath();
        ctx.strokeStyle = `rgba(${teal}, 0.85)`;
        ctx.lineWidth = 2;
        ctx.arc(cx, cy, r + 5, a0 - 0.13, a0 + 0.13);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Candidate tips
    const chosenPoint = scan.chosenTip ? normToStage(scan.chosenTip, fit) : null;
    const gapPointStage = scan.gapPoint ? normToStage(scan.gapPoint, fit) : null;
    if (res.found) {
      for (const tip of res.tips) {
        const p = normToStage(tip, fit);
        if (p.x < 8 || p.x > w - 8 || p.y < 8 || p.y > h - 8) continue;
        const isChosen = scan.chosenTip && scan.chosenTip.tipId === tip.id;
        if (isChosen) continue;
        if (chosenPoint && Math.hypot(p.x - chosenPoint.x, p.y - chosenPoint.y) < (compact ? 22 : 26)) continue;
        if (gapPointStage && Math.hypot(p.x - gapPointStage.x, p.y - gapPointStage.y) < (compact ? 24 : 28)) continue;
        ctx.save();
        ctx.beginPath();
        ctx.fillStyle = 'rgba(18, 14, 12, 0.82)';
        ctx.strokeStyle = `rgba(${copper}, 0.85)`;
        ctx.lineWidth = 1.5;
        ctx.arc(p.x, p.y, candR, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#ffd3b5';
        ctx.font = `700 ${compact ? 9 : 10}px "DM Sans", system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(tip.id + 1), p.x, p.y + 0.5);
        ctx.restore();
      }
    }

    // Chosen long spike
    let tipStage: { x: number; y: number } | null = null;
    if (scan.chosenTip) {
      tipStage = normToStage(scan.chosenTip, fit);
      const { x, y } = tipStage;
      const pulse = 1 + Math.sin(time * 3.4) * 0.06;
      const baseR = tipR;
      const alpha = longStrong ? 1 : 0.82;
      const haloR = compact ? 26 : 34;
      ctx.save();
      // halo
      const grd = ctx.createRadialGradient(x, y, 2, x, y, haloR);
      grd.addColorStop(0, `rgba(${copper}, ${0.32 * alpha})`);
      grd.addColorStop(1, `rgba(${copper}, 0)`);
      ctx.fillStyle = grd;
      ctx.beginPath();
      ctx.arc(x, y, haloR, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(${copper}, ${alpha})`;
      ctx.lineWidth = compact ? 2 : 2.4;
      ctx.beginPath();
      ctx.arc(x, y, baseR * pulse, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = `rgba(${copper}, 0.45)`;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(x, y, baseR * pulse + (compact ? 4 : 5), 0, Math.PI * 2);
      ctx.stroke();
      // crosshair tick
      ctx.strokeStyle = `rgba(${copper}, ${alpha})`;
      ctx.lineWidth = 2;
      const tickIn = compact ? 6 : 9;
      const tickOut = compact ? 10 : 15;
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2;
        ctx.beginPath();
        ctx.moveTo(x + Math.cos(a) * (baseR + tickIn), y + Math.sin(a) * (baseR + tickIn));
        ctx.lineTo(x + Math.cos(a) * (baseR + tickOut), y + Math.sin(a) * (baseR + tickOut));
        ctx.stroke();
      }
      if (scan.chosenTip.tipId !== null) {
        const numR = compact ? 8 : 9;
        ctx.fillStyle = 'rgba(20, 13, 10, 0.9)';
        ctx.beginPath();
        ctx.arc(x, y, numR, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffe1cb';
        ctx.font = `700 ${compact ? 9 : 10}px "DM Sans", system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(scan.chosenTip.tipId + 1), x, y + 0.5);
      }
      ctx.restore();
      if (centerStage) {
        // faint connector from ball to selected spike tip
        ctx.save();
        ctx.strokeStyle = `rgba(${copper}, ${0.34 * alpha})`;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 5]);
        ctx.beginPath();
        ctx.moveTo(centerStage.x, centerStage.y);
        ctx.lineTo(x, y);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Door marker
    let gapStage: { x: number; y: number } | null = null;
    if (scan.gapPoint) {
      gapStage = normToStage(scan.gapPoint, fit);
      const { x, y } = gapStage;
      const gapStrong = guide && step <= 1;
      const pulse = 1 + Math.sin(time * (gapStrong ? 4.2 : 2.4)) * (gapStrong ? 0.1 : 0.045);
      const amp = gapStrong ? 1 : 0.82;
      const gapHalo = compact ? 26 : 36;
      ctx.save();
      const grd = ctx.createRadialGradient(x, y, 2, x, y, gapHalo);
      grd.addColorStop(0, `rgba(${teal}, ${0.3 * amp})`);
      grd.addColorStop(1, `rgba(${teal}, 0)`);
      ctx.fillStyle = grd;
      ctx.beginPath();
      ctx.arc(x, y, gapHalo, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(${teal}, ${amp})`;
      ctx.lineWidth = compact ? 2 : 2.4;
      ctx.setLineDash(compact ? [5, 3] : [6, 4]);
      ctx.lineDashOffset = -time * 14;
      ctx.beginPath();
      ctx.arc(x, y, gapR * pulse, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = `rgba(${teal}, ${amp})`;
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Connector arrow from long spike tip to door
    if (tipStage && gapStage) {
      this.drawScanArrow(ctx, tipStage, gapStage, time, w, h, guide && step === 1);
    }

    // Pills (draw last, clamped into view)
    const pillLift = compact ? 28 : 34;
    if (scan.chosenTip && tipStage) {
      this.drawPill(ctx, 'Langer Stachel', tipStage.x, tipStage.y - pillLift, w, h, compact, {
        bg: 'rgba(30, 17, 11, 0.9)',
        border: `rgba(${copper}, 0.75)`,
        color: '#ffd9c0',
        dot: `rgb(${copper})`,
      });
    }
    if (scan.gapPoint && gapStage) {
      let gapPillY = gapStage.y - (compact ? 30 : 36);
      if (tipStage && Math.abs(tipStage.x - gapStage.x) < 130 && Math.abs(tipStage.y - pillLift - gapPillY) < 34) {
        gapPillY = gapStage.y + (compact ? 32 : 38);
      }
      this.drawPill(ctx, 'Dein Tor', gapStage.x, gapPillY, w, h, compact, {
        bg: 'rgba(9, 27, 26, 0.9)',
        border: `rgba(${teal}, 0.75)`,
        color: '#c9fff6',
        dot: `rgb(${teal})`,
      });
    }
  }

  private drawScanArrow(
    ctx: CanvasRenderingContext2D,
    from: { x: number; y: number },
    to: { x: number; y: number },
    time: number,
    w: number,
    h: number,
    active: boolean,
  ): void {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 56) return;
    const ux = dx / dist;
    const uy = dy / dist;
    const start = { x: from.x + ux * 20, y: from.y + uy * 20 };
    const end = { x: to.x - ux * 24, y: to.y - uy * 24 };
    if (Math.hypot(end.x - start.x, end.y - start.y) < 24) return;
    // control point bends gently to the upper side
    const mx = (start.x + end.x) / 2;
    const my = (start.y + end.y) / 2;
    const bend = Math.min(46, dist * 0.14);
    const nx = -uy;
    const ny = ux;
    const cx = Math.max(20, Math.min(w - 20, mx + nx * bend));
    const cy = Math.max(20, Math.min(h - 20, my + ny * bend));

    const alpha = active ? 1 : 0.86;
    ctx.save();
    const grad = ctx.createLinearGradient(start.x, start.y, end.x, end.y);
    grad.addColorStop(0, `rgba(255, 158, 104, ${0.95 * alpha})`);
    grad.addColorStop(1, `rgba(111, 233, 214, ${0.95 * alpha})`);
    ctx.strokeStyle = grad;
    ctx.lineWidth = active ? 2.6 : 2.1;
    ctx.lineCap = 'round';
    ctx.setLineDash([7, 7]);
    ctx.lineDashOffset = -time * (active ? 34 : 22);
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.quadraticCurveTo(cx, cy, end.x, end.y);
    ctx.stroke();
    ctx.setLineDash([]);

    // Arrowhead pointing at the door
    const tx = end.x - cx;
    const ty = end.y - cy;
    const len = Math.hypot(tx, ty) || 1;
    const ax = tx / len;
    const ay = ty / len;
    const size = active ? 11 : 9;
    ctx.fillStyle = `rgba(111, 233, 214, ${alpha})`;
    ctx.beginPath();
    ctx.moveTo(end.x + ax * 4, end.y + ay * 4);
    ctx.lineTo(end.x - ax * size - ay * size * 0.62, end.y - ay * size + ax * size * 0.62);
    ctx.lineTo(end.x - ax * size + ay * size * 0.62, end.y - ay * size - ax * size * 0.62);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  private drawPill(
    ctx: CanvasRenderingContext2D,
    text: string,
    x: number,
    y: number,
    stageW: number,
    stageH: number,
    compact: boolean,
    style: { bg: string; border: string; color: string; dot: string },
  ): void {
    ctx.save();
    ctx.font = `600 ${compact ? 10 : 11.5}px "DM Sans", system-ui, sans-serif`;
    const tw = ctx.measureText(text).width;
    const padL = compact ? 8 : 10;
    const padR = compact ? 8 : 10;
    const dotSpace = compact ? 10 : 11;
    const pw = tw + padL + padR + dotSpace;
    const ph = compact ? 23 : 26;
    let px = x - pw / 2;
    let py = y - ph / 2;
    px = Math.max(6, Math.min(stageW - pw - 6, px));
    py = Math.max(6, Math.min(stageH - ph - 6, py));
    roundRectPath(ctx, px, py, pw, ph, ph / 2);
    ctx.fillStyle = style.bg;
    ctx.fill();
    ctx.strokeStyle = style.border;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fillStyle = style.dot;
    ctx.beginPath();
    ctx.arc(px + padL + 2.5, py + ph / 2, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = style.color;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, px + padL + dotSpace, py + ph / 2 + 0.5);
    ctx.restore();
  }

  private drawLiveOverlay(w: number, h: number): void {
    const ctx = this.overlay.getContext('2d');
    if (!ctx) return;
    const res = this.liveResult;
    if (!res) return;
    const vw = this.video.videoWidth || 16;
    const vh = this.video.videoHeight || 9;
    const crop = this.liveCropRect;
    const fit = fitRect(crop ? crop.w : vw, crop ? crop.h : vh, w, h, 'cover');
    const center = this.smoothCenter || (res.found ? res.center : null);
    const teal = '111, 233, 214';
    const copper = '255, 170, 118';

    if (res.found && center) {
      const c = normToStage(center, fit);
      const r = Math.max(16, this.smoothRadius * fit.w) + 4;
      ctx.save();
      ctx.strokeStyle = `rgba(${teal}, 0.85)`;
      ctx.lineWidth = 1.8;
      ctx.setLineDash([6, 6]);
      ctx.beginPath();
      ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = `rgba(${teal}, 0.9)`;
      ctx.lineWidth = 2.4;
      for (let i = 0; i < 4; i++) {
        const a0 = Math.PI / 4 + (i * Math.PI) / 2;
        ctx.beginPath();
        ctx.arc(c.x, c.y, r + 6, a0 - 0.16, a0 + 0.16);
        ctx.stroke();
      }
      ctx.restore();
    }
    if (res.found) {
      for (const tip of res.tips) {
        const p = normToStage(tip, fit);
        if (p.x < 0 || p.x > w || p.y < 0 || p.y > h) continue;
        ctx.save();
        // glow
        const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, 14);
        g.addColorStop(0, `rgba(${copper}, 0.55)`);
        g.addColorStop(1, `rgba(${copper}, 0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 14, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `rgba(${copper}, 0.95)`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
  }
}
