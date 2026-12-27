import { Quaternion, Vector3 } from 'three';

/** All dimensions are in scene units. X = right, Y = up, Z = toward the viewer. */
export const CAGE = {
  radius: 1.66,
  rodRadius: 0.09,
  rodLength: 4.72,
  ringY: 2.38,
  ringInner: 1.35,
  ringOuter: 1.97,
  ringHalfHeight: 0.21,
  ringBevel: 0.075,
};

export const BALL_RADIUS = 0.84;
export const SPIKE_RADIUS = 0.075;

const DEG = Math.PI / 180;
export const GAP_WIDE = 72 * DEG;
export const GAP_NARROW = ((360 - 72) / 5) * DEG;

export const ROD_ANGLES = (() => {
  const a: number[] = [-GAP_WIDE / 2];
  for (let i = 0; i < 5; i++) a.push(a[a.length - 1] + (i === 0 ? GAP_WIDE : GAP_NARROW));
  return a; // 6 rods; gap 0 (the wide door) is centred on +X
})();

export type SpikeKind = 'long' | 'midlong' | 'medium' | 'short';

export const SPIKE_LENGTHS: Record<SpikeKind, number> = {
  long: 1.3,
  midlong: 1.08,
  medium: 0.9,
  short: 0.68,
};

const PHI = (1 + Math.sqrt(5)) / 2;
const rawPairs: [number[], number[]][] = [
  [[0, 1, PHI], [0, -1, -PHI]],
  [[0, -1, PHI], [0, 1, -PHI]],
  [[1, PHI, 0], [-1, -PHI, 0]],
  [[-1, PHI, 0], [1, -PHI, 0]],
  [[PHI, 0, 1], [-PHI, 0, -1]],
  [[PHI, 0, -1], [-PHI, 0, 1]],
];

/** 12 spike directions, stored as 6 antipodal pairs (i ^ 1 is the opposite spike). */
export const SPIKE_DIRS: Vector3[] = rawPairs.flatMap(([a, b]) => [
  new Vector3(...a).normalize(),
  new Vector3(...b).normalize(),
]);

export interface SpikeDef {
  index: number;
  dir: Vector3;
  kind: SpikeKind;
  length: number;
}

/** Assign roles relative to the spike the user says is the longest. */
export function getSpikeDefs(longIndex: number): SpikeDef[] {
  const L = ((longIndex % 12) + 12) % 12;
  const opposite = L ^ 1;
  const remaining = SPIKE_DIRS.map((_, i) => i).filter((i) => i !== L && i !== opposite);
  // The two shortest spikes sit on the far side, around the opposite spike.
  const far = [...remaining].sort((a, b) => {
    const da = SPIKE_DIRS[a].dot(SPIKE_DIRS[opposite]);
    const db = SPIKE_DIRS[b].dot(SPIKE_DIRS[opposite]);
    return db - da || a - b;
  });
  const shorts = new Set<number>([far[0], far[1]]);
  return SPIKE_DIRS.map((dir, index) => {
    let kind: SpikeKind = 'medium';
    if (index === L) kind = 'long';
    else if (index === opposite) kind = 'midlong';
    else if (shorts.has(index)) kind = 'short';
    return { index, dir, kind, length: SPIKE_LENGTHS[kind] };
  });
}

/** Quaternion that turns the chosen spike to +Y, with an extra roll around Y. */
export function makeAlignQuaternion(longIndex: number, yaw = 0): Quaternion {
  const dir = SPIKE_DIRS[longIndex].clone();
  const q = new Quaternion().setFromUnitVectors(dir, new Vector3(0, 1, 0));
  const yawQ = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw);
  return yawQ.multiply(q);
}

const X_AXIS = new Vector3(1, 0, 0);
const Z_AXIS = new Vector3(0, 0, 1);
const ROT_TO_X = new Quaternion().setFromAxisAngle(Z_AXIS, -Math.PI / 2);

export interface Pose {
  pos: Vector3;
  quat: Quaternion;
}

export interface WaypointDef {
  pos: [number, number, number];
  rollDeg?: number;
  /** Extra tilt for the freed ball. */
  tilt?: [number, number];
}

/** Target states after each of the 7 steps. Step 1 = start, step 7 = free. */
export const WAYPOINTS: WaypointDef[] = [
  { pos: [0, 0, 0] },
  { pos: [0.24, 0.0, 0], rollDeg: 0 },
  { pos: [1.12, 0.0, 0], rollDeg: 50 },
  { pos: [1.3, -0.05, 0], rollDeg: 80 },
  { pos: [1.58, -0.25, 0], rollDeg: 170 },
  { pos: [1.93, -0.31, 0], rollDeg: 270 },
  { pos: [3.3, -0.2, 0.2], rollDeg: 300, tilt: [-14, 16] },
];

export function makePose(step: number, align: Quaternion, def: WaypointDef = WAYPOINTS[step]): Pose {
  const pos = new Vector3(...def.pos);
  if (def.rollDeg === undefined) {
    return { pos, quat: align.clone() };
  }
  const roll = new Quaternion().setFromAxisAngle(X_AXIS, def.rollDeg * DEG);
  const quat = roll.multiply(ROT_TO_X).multiply(align);
  if (def.tilt) {
    const tiltX = new Quaternion().setFromAxisAngle(X_AXIS, def.tilt[0] * DEG);
    const tiltZ = new Quaternion().setFromAxisAngle(Z_AXIS, def.tilt[1] * DEG);
    quat.premultiply(tiltZ).premultiply(tiltX);
  }
  return { pos, quat };
}

// ---------------------------------------------------------------------------
// Collision helpers (used for tuning and to choose a clean phase)
// ---------------------------------------------------------------------------

function distPointSegment(p: Vector3, a: Vector3, b: Vector3): number {
  const ab = b.clone().sub(a);
  const t = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / ab.lengthSq()));
  return p.distanceTo(a.clone().addScaledVector(ab, t));
}

function distSegmentSegment(p1: Vector3, q1: Vector3, p2: Vector3, q2: Vector3): number {
  const d1 = q1.clone().sub(p1);
  const d2 = q2.clone().sub(p2);
  const r = p1.clone().sub(p2);
  const a = d1.dot(d1);
  const e = d2.dot(d2);
  const f = d2.dot(r);
  let s = 0;
  let t = 0;
  const EPS = 1e-8;
  if (a <= EPS && e <= EPS) return p1.distanceTo(p2);
  if (a <= EPS) {
    t = Math.max(0, Math.min(1, f / e));
  } else {
    const c = d1.dot(r);
    if (e <= EPS) {
      s = Math.max(0, Math.min(1, -c / a));
    } else {
      const b = d1.dot(d2);
      const denom = a * e - b * b;
      s = denom > EPS ? Math.max(0, Math.min(1, (b * f - c * e) / denom)) : 0;
      t = (b * s + f) / e;
      if (t < 0) {
        t = 0;
        s = Math.max(0, Math.min(1, -c / a));
      } else if (t > 1) {
        t = 1;
        s = Math.max(0, Math.min(1, (b - c) / a));
      }
    }
  }
  const c1 = p1.clone().addScaledVector(d1, s);
  const c2 = p2.clone().addScaledVector(d2, t);
  return c1.distanceTo(c2);
}

export interface CollisionReport {
  count: number;
  worst: number;
  detail: string[];
}

/** Measures how deeply spikes/ball intersect the cage for a pose. 0 = clean. */
export function checkCollisions(pose: Pose, longIndex: number, align: Quaternion): CollisionReport {
  const defs = getSpikeDefs(longIndex);
  const tips = defs.map((d) => d.dir.clone().applyQuaternion(align));
  const q = pose.quat;
  const center = pose.pos;
  let count = 0;
  let worst = 0;
  const detail: string[] = [];
  const half = CAGE.rodLength / 2;

  // ball against rods
  for (const a of ROD_ANGLES) {
    const rx = Math.cos(a) * CAGE.radius;
    const rz = Math.sin(a) * CAGE.radius;
    const d = distPointSegment(center, new Vector3(rx, -half, rz), new Vector3(rx, half, rz)) - (BALL_RADIUS + CAGE.rodRadius);
    if (d < 0) {
      count++;
      worst = Math.min(worst, d);
      detail.push(`ball/rod ${d.toFixed(2)}`);
    }
  }
  // ball against rings
  for (const sy of [-1, 1]) {
    const y = sy * CAGE.ringY;
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      const p = new Vector3(Math.cos(a) * CAGE.radius, y, Math.sin(a) * CAGE.radius);
      const d = p.distanceTo(center) - (BALL_RADIUS + CAGE.ringHalfHeight + 0.02);
      if (d < 0) {
        count++;
        worst = Math.min(worst, d);
        detail.push(`ball/ring ${d.toFixed(2)}`);
      }
    }
  }
  // spikes against rods and rings
  defs.forEach((def) => {
    const dir = tips[def.index].clone().applyQuaternion(q);
    const a = center.clone().addScaledVector(dir, BALL_RADIUS * 0.96);
    const b = center.clone().addScaledVector(dir, BALL_RADIUS + def.length);
    for (const ang of ROD_ANGLES) {
      const rx = Math.cos(ang) * CAGE.radius;
      const rz = Math.sin(ang) * CAGE.radius;
      const d = distSegmentSegment(a, b, new Vector3(rx, -half, rz), new Vector3(rx, half, rz)) - (SPIKE_RADIUS + CAGE.rodRadius);
      if (d < 0) {
        count++;
        worst = Math.min(worst, d);
        detail.push(`spike${def.index}(${def.kind})/rod ${d.toFixed(2)}`);
      }
    }
    for (const sy of [-1, 1]) {
      const ry = sy * CAGE.ringY;
      for (let s = 0; s <= 8; s++) {
        const p = a.clone().lerp(b, s / 8);
        const radial = Math.hypot(p.x, p.z);
        const d = Math.hypot(radial - CAGE.radius, p.y - ry) - (SPIKE_RADIUS + CAGE.ringHalfHeight);
        if (d < 0) {
          count++;
          worst = Math.min(worst, d);
          detail.push(`spike${def.index}(${def.kind})/ring ${d.toFixed(2)}`);
          break;
        }
      }
    }
  });
  return { count, worst, detail };
}

/**
 * Spin phase (degrees) around the long spike that keeps the seven poses as
 * collision-free as possible, precomputed for all 12 possible long spikes.
 * Index 0 (the default) and index 3 are completely collision-free.
 */
export const SPIN_BY_LONG_DEG = [224.25, 202, 350.5, 224.25, 324, 324, 324, 324, 332.25, 332.25, 72, 72];

/**
 * Tiny per-spike ball position tweaks (scene units, [dx, dy, dz]) that clear the
 * remaining rod contacts of the non-default long spikes. Keyed by long-spike
 * index, then waypoint index. Verified collision-free for all 12 x 7 poses.
 */
const POSE_NUDGE: Partial<Record<number, Partial<Record<number, [number, number, number]>>>> = {
  1: { 2: [0.1, 0, -0.02] },
  2: { 4: [-0.08, 0, 0.02], 5: [-0.04, 0, 0] },
  4: { 3: [-0.14, 0, 0] },
  5: { 3: [-0.14, 0, 0] },
  6: { 3: [-0.14, 0, 0] },
  7: { 3: [-0.14, 0, 0] },
  8: { 2: [-0.1, 0, 0.08], 3: [-0.25, 0, 0.025] },
  9: { 2: [-0.1, 0, -0.08], 3: [-0.25, 0, -0.025] },
  10: { 3: [-0.14, 0, 0] },
  11: { 3: [-0.14, 0, 0] },
};

/** Pose for a waypoint, including the small tweaks for the selected long spike. */
export function makePoseForLong(step: number, align: Quaternion, longIndex: number): Pose {
  const def = WAYPOINTS[step];
  const nudge = POSE_NUDGE[((longIndex % 12) + 12) % 12]?.[step];
  if (!nudge) return makePose(step, align, def);
  return makePose(step, align, {
    ...def,
    pos: [def.pos[0] + nudge[0], def.pos[1] + nudge[1], def.pos[2] + nudge[2]],
  });
}
