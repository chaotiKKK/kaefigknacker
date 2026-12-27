/**
 * On-device copper detector for the puzzle scan.
 *
 * Everything runs locally in the browser. The detector finds the dense copper ball
 * (via a sliding density window), then follows copper arms outwards and reports
 * their tips as suggestions. The user can always correct the suggestion by tapping.
 */

export interface NormPoint {
  x: number;
  y: number;
}

export interface SpikeTip {
  id: number;
  /** Normalised image coordinates (0..1). */
  x: number;
  y: number;
  /** Apparent arm length divided by the estimated ball radius. */
  ratio: number;
  /** Apparent arm length in analysis pixels. */
  reach: number;
  /** Angle from the ball centre in radians. */
  angle: number;
}

export interface CopperScan {
  found: boolean;
  center: NormPoint | null;
  /** Ball radius, normalised to the image width. */
  radius: number;
  tips: SpikeTip[];
  longestTipId: number | null;
  copperRatio: number;
  width: number;
  height: number;
}

export interface FitRect {
  x: number;
  y: number;
  w: number;
  h: number;
  scale: number;
}

/** Rectangle in source pixels. Used to analyse only the visible part of a zoomed camera frame. */
export interface SourceRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const TAU = Math.PI * 2;

let workCanvas: HTMLCanvasElement | null = null;
let workCtx: CanvasRenderingContext2D | null = null;

function getWorkContext(w: number, h: number): CanvasRenderingContext2D {
  if (!workCanvas) {
    workCanvas = document.createElement('canvas');
    workCtx = workCanvas.getContext('2d', { willReadFrequently: true });
  }
  if (workCanvas.width !== w || workCanvas.height !== h) {
    workCanvas.width = w;
    workCanvas.height = h;
  }
  return workCtx!;
}

const EMPTY: CopperScan = {
  found: false,
  center: null,
  radius: 0,
  tips: [],
  longestTipId: null,
  copperRatio: 0,
  width: 0,
  height: 0,
};

/** Fit a source rectangle into a box. Used for mapping taps and markers. */
export function fitRect(natW: number, natH: number, boxW: number, boxH: number, mode: 'contain' | 'cover'): FitRect {
  if (natW <= 0 || natH <= 0 || boxW <= 0 || boxH <= 0) return { x: 0, y: 0, w: 0, h: 0, scale: 1 };
  const sw = boxW / natW;
  const sh = boxH / natH;
  const scale = mode === 'contain' ? Math.min(sw, sh) : Math.max(sw, sh);
  const w = natW * scale;
  const h = natH * scale;
  return { x: (boxW - w) / 2, y: (boxH - h) / 2, w, h, scale };
}

/** Normalised image point -> stage coordinates for the given fit mode. */
export function normToStage(p: NormPoint, fit: FitRect): { x: number; y: number } {
  return { x: fit.x + p.x * fit.w, y: fit.y + p.y * fit.h };
}

/** Stage coordinates -> normalised image point (may fall outside 0..1). */
export function stageToNorm(x: number, y: number, fit: FitRect): NormPoint {
  return { x: (x - fit.x) / fit.w, y: (y - fit.y) / fit.h };
}

export function analyzeCopper(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  maxDim = 360,
  crop?: SourceRect,
): CopperScan {
  if (!srcW || !srcH) return { ...EMPTY };
  try {
    const sx = crop ? Math.max(0, Math.min(srcW - 1, crop.x)) : 0;
    const sy = crop ? Math.max(0, Math.min(srcH - 1, crop.y)) : 0;
    const cw = crop ? Math.max(1, Math.min(srcW - sx, crop.w)) : srcW;
    const ch = crop ? Math.max(1, Math.min(srcH - sy, crop.h)) : srcH;
    const scale = Math.min(1, maxDim / Math.max(cw, ch));
    const W = Math.max(8, Math.round(cw * scale));
    const H = Math.max(8, Math.round(ch * scale));
    const ctx = getWorkContext(W, H);
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(source, sx, sy, cw, ch, 0, 0, W, H);
    const img = ctx.getImageData(0, 0, W, H).data;
    const n = W * H;

    // 1. Copper mask -----------------------------------------------------
    const mask = new Uint8Array(n);
    let maskCount = 0;
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const r = img[p];
      const g = img[p + 1];
      const b = img[p + 2];
      const a = img[p + 3];
      if (a < 90 || r < 58) continue;
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      if (mx < 48) continue;
      const sat = (mx - mn) / (mx || 1);
      if (sat < 0.22) continue;
      if (r < g * 1.045) continue;
      if (r < b * 1.2) continue;
      if (r - b < 16) continue;
      mask[i] = 1;
      maskCount++;
    }
    const copperRatio = maskCount / n;
    if (maskCount < 40) return { ...EMPTY, width: W, height: H, copperRatio };

    // 2. Densest copper window -> ball centre candidate ------------------
    const stride = W + 1;
    const integral = new Uint32Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) {
      let row = 0;
      for (let x = 0; x < W; x++) {
        row += mask[y * W + x];
        integral[(y + 1) * stride + (x + 1)] = integral[y * stride + (x + 1)] + row;
      }
    }
    const winSide = (fraction: number): number => Math.round(Math.max(W, H) * fraction) | 1;
    const sumAt = (x: number, y: number, half: number): number => {
      const y0 = y - half;
      const y1 = Math.min(H, y + half + 1);
      const x0 = x - half;
      const x1 = Math.min(W, x + half + 1);
      return integral[y1 * stride + x1] - integral[y0 * stride + x1] - integral[y1 * stride + x0] + integral[y0 * stride + x0];
    };
    const scanWindows = (winSize: number): { sum: number; x: number; y: number } => {
      if (winSize > W || winSize > H) return { sum: 0, x: 0, y: 0 };
      const half = Math.floor(winSize / 2);
      const xStart = half;
      const xEnd = W - half - 1;
      const yStart = half;
      const yEnd = H - half - 1;
      let maxSum = 0;
      for (let y = yStart; y <= yEnd; y++) {
        for (let x = xStart; x <= xEnd; x++) {
          const s = sumAt(x, y, half);
          if (s > maxSum) maxSum = s;
        }
      }
      if (maxSum <= 0) return { sum: 0, x: 0, y: 0 };
      // Close-ups (zoomed live frames, ball close to the camera) can fill several
      // windows almost completely. Among nearly equal windows, prefer the one
      // nearest the middle of the frame so the copper ball wins over cage parts
      // near the corners. Normal photos have a clear single densest window.
      const nearBest = maxSum * 0.97;
      let bestSum = -1;
      let bestDist = Infinity;
      let bestX = 0;
      let bestY = 0;
      for (let y = yStart; y <= yEnd; y++) {
        for (let x = xStart; x <= xEnd; x++) {
          const s = sumAt(x, y, half);
          if (s < nearBest) continue;
          const dx = x - W / 2;
          const dy = y - H / 2;
          const dist = dx * dx + dy * dy;
          if (dist < bestDist || (dist === bestDist && s > bestSum)) {
            bestDist = dist;
            bestSum = s;
            bestX = x;
            bestY = y;
          }
        }
      }
      return { sum: bestSum, x: bestX, y: bestY };
    };
    // The small window is tuned for whole-cage photos. When the ball is larger
    // than the window (close-up or digital zoom), the window fills up completely
    // and its radius would be pinned to the window size. Retry with larger
    // windows until the ball fits; if even the largest one saturates, keep it.
    let win = Math.max(11, winSide(0.105));
    let best = scanWindows(win);
    const biggerWins = [winSide(0.25), winSide(0.45)].filter((w) => w > win && w <= Math.min(W, H) - 2);
    for (const bw of biggerWins) {
      if (best.sum < 0.93 * win * win) break;
      win = bw;
      best = scanWindows(win);
    }
    const bestSum = best.sum;
    const bestX = best.x;
    const bestY = best.y;
    if (bestSum < 0.15 * win * win || copperRatio < 0.004) {
      return { ...EMPTY, width: W, height: H, copperRatio, found: false };
    }
    let R = Math.sqrt(Math.max(0, bestSum) / (Math.PI * 0.86));
    R = Math.max(Math.max(W, H) * 0.032, Math.min(Math.max(W, H) * 0.3, R));

    // Refine centre with mask centroid close to the densest window
    let cx = bestX;
    let cy = bestY;
    {
      const rr = R * 1.08;
      const rr2 = rr * rr;
      let sx = 0;
      let sy = 0;
      let sw = 0;
      const x0 = Math.max(0, Math.floor(cx - rr));
      const x1 = Math.min(W - 1, Math.ceil(cx + rr));
      const y0 = Math.max(0, Math.floor(cy - rr));
      const y1 = Math.min(H - 1, Math.ceil(cy + rr));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          if (!mask[y * W + x]) continue;
          const dx = x - cx;
          const dy = y - cy;
          if (dx * dx + dy * dy > rr2) continue;
          sx += x;
          sy += y;
          sw++;
        }
      }
      if (sw > 25) {
        cx = sx / sw;
        cy = sy / sw;
      }
    }

    // 3. Dilated mask for tolerant radial sampling ------------------------
    const dil = new Uint8Array(n);
    const mark3x3 = (x: number, y: number) => {
      for (let yy = Math.max(0, y - 1); yy <= Math.min(H - 1, y + 1); yy++) {
        const row = yy * W;
        for (let xx = Math.max(0, x - 1); xx <= Math.min(W - 1, x + 1); xx++) dil[row + xx] = 1;
      }
    };
    for (let y = 0; y < H; y++) {
      const row = y * W;
      for (let x = 0; x < W; x++) if (mask[row + x]) mark3x3(x, y);
    }

    // 4. Radial arm following ---------------------------------------------
    const NB = 360;
    const reach = new Float32Array(NB);
    const step = 1.3;
    const rStart = R * 0.86;
    const rEnd = Math.min(Math.hypot(W, H), R * 4.25);
    const gapTol = Math.max(3, R * 0.26);
    const gapSamples = gapTol / step;
    const seedMax = R * 1.4;

    for (let i = 0; i < NB; i++) {
      const ang = (i / NB) * TAU;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      let started = false;
      let lastR = 0;
      let gap = 0;
      for (let r = rStart; r <= rEnd; r += step) {
        const x = Math.round(cx + ca * r);
        const y = Math.round(cy + sa * r);
        const inside = x >= 0 && x < W && y >= 0 && y < H;
        const hit = inside && dil[y * W + x] === 1;
        if (hit) {
          if (!started && r > seedMax) break;
          started = true;
          lastR = r;
          gap = 0;
        } else if (started) {
          gap++;
          if (gap > gapSamples) break;
        }
      }
      reach[i] = started ? lastR : 0;
    }

    // Smooth with a small circular moving average
    let sm = reach;
    for (let pass = 0; pass < 2; pass++) {
      const out = new Float32Array(NB);
      for (let i = 0; i < NB; i++) {
        let s = 0;
        for (let d = -2; d <= 2; d++) s += sm[(i + d + NB) % NB];
        out[i] = s / 5;
      }
      sm = out;
    }

    // 5. Peak candidates ---------------------------------------------------
    const rawPeaks: { i: number; len: number; ang: number }[] = [];
    const winBins = 8;
    for (let i = 0; i < NB; i++) {
      const v = sm[i];
      if (v < R * 1.28) continue;
      let isMax = true;
      for (let d = 1; d <= winBins; d++) {
        const l = sm[(i - d + NB) % NB];
        const rr = sm[(i + d) % NB];
        if (l > v + 0.001 || rr > v + 0.001) {
          isMax = false;
          break;
        }
      }
      if (isMax) rawPeaks.push({ i, len: v, ang: (i / NB) * TAU });
    }
    rawPeaks.sort((a, b) => b.len - a.len);
    const merged: typeof rawPeaks = [];
    for (const pk of rawPeaks) {
      const tooClose = merged.some((m) => {
        const diff = Math.abs((((pk.ang - m.ang + Math.PI) % TAU) + TAU) % TAU - Math.PI);
        return diff < (17 * Math.PI) / 180;
      });
      if (!tooClose) merged.push(pk);
      if (merged.length >= 9) break;
    }

    // Build normalised tips, sorted by apparent length (longest first)
    const tips: SpikeTip[] = merged
      .sort((a, b) => b.len - a.len)
      .map((pk, idx) => {
        const tipDist = pk.len + 0.12 * R;
        const tx = cx + Math.cos(pk.ang) * tipDist;
        const ty = cy + Math.sin(pk.ang) * tipDist;
        return {
          id: idx,
          x: Math.max(0, Math.min(1, tx / W)),
          y: Math.max(0, Math.min(1, ty / H)),
          ratio: pk.len / R,
          reach: pk.len,
          angle: pk.ang,
        };
      });

    const found = tips.length > 0 || copperRatio > 0.012;
    return {
      found,
      center: { x: cx / W, y: cy / H },
      radius: R / W,
      tips,
      longestTipId: tips.length > 0 ? tips[0].id : null,
      copperRatio,
      width: W,
      height: H,
    };
  } catch (err) {
    console.warn('Copper scan failed', err);
    return { ...EMPTY };
  }
}
