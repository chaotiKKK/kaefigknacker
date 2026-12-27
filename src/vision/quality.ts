/**
 * On-device quality check for the scan assistant.
 *
 * Looks at a small copy of the photo (or live camera frame) and measures:
 * - sharpness: spread of edge values (Laplacian) around the copper ball,
 *   normalised by local contrast so dark or bright scenes score fairly;
 * - glare: share of blown-out highlights around the copper ball (or in the
 *   middle of the frame when no ball is known);
 * - brightness: mean brightness of the copper area (or the whole frame).
 *
 * Limits are tuned with the bundled sample photos plus blurred, glaring and
 * darkened variants. Sharpness is measured with the copper ball at a fixed
 * pixel scale, so close-ups and digital zoom stay comparable to whole-cage
 * photos. Everything runs locally on the device.
 */

import type { CopperScan, SourceRect } from './copper';

export type PhotoIssue = 'blur' | 'glare' | 'dark';

export interface QualityMetrics {
  /** Normalised edge score; higher values mean a sharper picture. */
  sharpness: number;
  /** Share of blown-out highlight pixels in the glare region (0..1). */
  glare: number;
  /** Mean brightness of the copper area, or of the frame when no ball is known (0..1). */
  brightness: number;
}

export interface PhotoQuality extends QualityMetrics {
  issues: PhotoIssue[];
}

export const QUALITY_LIMITS = {
  sharpness: 0.3,
  glare: 0.06,
  darkCopper: 0.25,
  darkImage: 0.15,
} as const;

const NEUTRAL: PhotoQuality = { sharpness: 1, glare: 0, brightness: 0.5, issues: [] };

/** Copper ball radius in analysis pixels at which the limits were calibrated. */
const ANCHOR_RADIUS = 33.4;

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

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export function qualityIssues(metrics: QualityMetrics, copperFound: boolean): PhotoIssue[] {
  const issues: PhotoIssue[] = [];
  if (metrics.sharpness < QUALITY_LIMITS.sharpness) issues.push('blur');
  if (metrics.glare > QUALITY_LIMITS.glare) issues.push('glare');
  const minBrightness = copperFound ? QUALITY_LIMITS.darkCopper : QUALITY_LIMITS.darkImage;
  if (metrics.brightness < minBrightness) issues.push('dark');
  return issues;
}

interface RoiStats {
  count: number;
  /** 0..1 */
  lumaMean: number;
  /** 0..255 */
  lumaStd: number;
  /** 0..255 */
  lapStd: number;
  clippedShare: number;
}

export function analyzeQuality(
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  opts: { copper?: CopperScan | null; crop?: SourceRect; maxDim?: number } = {},
): PhotoQuality {
  if (!srcW || !srcH) return { ...NEUTRAL };
  try {
    const crop = opts.crop;
    const sx = crop ? clamp(crop.x, 0, srcW) : 0;
    const sy = crop ? clamp(crop.y, 0, srcH) : 0;
    const cw = Math.max(1, Math.min(srcW - sx, crop ? crop.w : srcW));
    const ch = Math.max(1, Math.min(srcH - sy, crop ? crop.h : srcH));
    const maxDim = opts.maxDim ?? 560;
    const copper = opts.copper;
    const copperFound = Boolean(copper && copper.found && copper.center);
    // Edge sharpness depends on how many pixels the ball spans. To keep the
    // score comparable for whole-cage photos, close-ups and digital zoom, use a
    // smaller copy when the copper ball is larger than in the calibration photos.
    let scale = Math.min(1, maxDim / Math.max(cw, ch));
    if (copperFound && copper && copper.radius > 0) {
      const ballRadiusPx = copper.radius * cw * scale;
      if (ballRadiusPx > ANCHOR_RADIUS) scale *= ANCHOR_RADIUS / ballRadiusPx;
    }
    const W = Math.max(8, Math.round(cw * scale));
    const H = Math.max(8, Math.round(ch * scale));

    const ctx = getWorkContext(W, H);
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(source, sx, sy, cw, ch, 0, 0, W, H);
    const data = ctx.getImageData(0, 0, W, H).data;
    const n = W * H;

    const luma = new Float32Array(n);
    let sumAll = 0;
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const l = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
      luma[i] = l;
      sumAll += l;
    }
    let cx = W / 2;
    let cy = H / 2;
    let radius = Math.min(W, H) * 0.1;
    if (copperFound && copper?.center) {
      cx = clamp(copper.center.x, 0, 1) * W;
      cy = clamp(copper.center.y, 0, 1) * H;
      radius = Math.max(2, copper.radius * W);
    }
    const minSide = Math.min(W, H);
    const sharpRadius = copperFound
      ? Math.min(Math.max(W, H) * 0.45, Math.max(radius * 3.2, minSide * 0.22))
      : minSide * 0.42;
    const glareRadius = copperFound ? Math.max(radius * 2.6, minSide * 0.08) : minSide * 0.5;

    const roiStats = (roiRadius: number): RoiStats => {
      const r2 = roiRadius * roiRadius;
      const x0 = Math.max(0, Math.floor(cx - roiRadius));
      const x1 = Math.min(W - 1, Math.ceil(cx + roiRadius));
      const y0 = Math.max(0, Math.floor(cy - roiRadius));
      const y1 = Math.min(H - 1, Math.ceil(cy + roiRadius));
      let count = 0;
      let clipped = 0;
      let sum = 0;
      let sumSq = 0;
      let lapCount = 0;
      let lapSum = 0;
      let lapSumSq = 0;
      for (let y = y0; y <= y1; y++) {
        const dy = y - cy;
        for (let x = x0; x <= x1; x++) {
          const dx = x - cx;
          if (dx * dx + dy * dy > r2) continue;
          const i = y * W + x;
          count++;
          const c = luma[i];
          sum += c;
          sumSq += c * c;
          const p = i * 4;
          const r = data[p];
          const g = data[p + 1];
          const b = data[p + 2];
          const mx = Math.max(r, g, b);
          if (mx >= 245 && c >= 220) clipped++;
          if (x > 0 && x < W - 1 && y > 0 && y < H - 1) {
            const lap = 4 * c - luma[i - 1] - luma[i + 1] - luma[i - W] - luma[i + W];
            lapSum += lap;
            lapSumSq += lap * lap;
            lapCount++;
          }
        }
      }
      if (count === 0) return { count: 0, lumaMean: 0, lumaStd: 0, lapStd: 0, clippedShare: 0 };
      const lumaMean = sum / count;
      const lumaVar = Math.max(0, sumSq / count - lumaMean * lumaMean);
      let lapStd = 0;
      if (lapCount > 0) {
        const lapMean = lapSum / lapCount;
        lapStd = Math.sqrt(Math.max(0, lapSumSq / lapCount - lapMean * lapMean));
      }
      return {
        count,
        lumaMean: lumaMean / 255,
        lumaStd: Math.sqrt(lumaVar),
        lapStd,
        clippedShare: clipped / count,
      };
    };

    const sharpStats = roiStats(sharpRadius);
    const glareStats = roiStats(glareRadius);
    const meanAll = sumAll / n / 255;
    const metrics: QualityMetrics = {
      sharpness: sharpStats.lapStd / (sharpStats.lumaStd + 1),
      glare: glareStats.clippedShare,
      brightness: copperFound ? sharpStats.lumaMean : meanAll,
    };
    return { ...metrics, issues: qualityIssues(metrics, copperFound) };
  } catch (err) {
    console.warn('Quality check failed', err);
    return { ...NEUTRAL };
  }
}
