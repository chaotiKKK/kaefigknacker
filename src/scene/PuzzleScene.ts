import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { STEPS } from '../data/steps';
import {
  BALL_RADIUS,
  CAGE,
  ROD_ANGLES,
  SPIKE_DIRS,
  WAYPOINTS,
  SPIN_BY_LONG_DEG,
  getSpikeDefs,
  makeAlignQuaternion,
  makePoseForLong,
  type Pose,
  type SpikeDef,
  type SpikeKind,
} from './geometry';

export type HighlightMode = 'auto' | 'gap' | 'long' | 'shorts' | 'none';

const TEAL = 0x6fe9d6;
const COPPER = 0xff9257;
const CREAM = 0xffd28a;

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const smootherstep = (t: number) => {
  const x = clamp(t, 0, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
};
const damp = (current: number, target: number, lambda: number, dt: number) =>
  current + (target - current) * (1 - Math.exp(-lambda * dt));

interface LabelEls {
  gap: HTMLElement;
  long: HTMLElement;
  shorts: HTMLElement;
  free: HTMLElement;
}

interface ArrowSet {
  holder: THREE.Group;
  mesh: THREE.Group;
}

export interface PuzzleSceneOptions {
  canvas: HTMLCanvasElement;
  labelLayer: HTMLElement;
  onSpikePicked?: (index: number) => void;
}

export class PuzzleScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private pmrem: THREE.PMREMGenerator;

  private cageGroup = new THREE.Group();
  private rodMeshes: THREE.Mesh[] = [];
  private ringMeshes: THREE.Mesh[] = [];
  private rodMat: THREE.MeshPhysicalMaterial;
  private ringMat: THREE.MeshPhysicalMaterial;
  private gapMat: THREE.MeshBasicMaterial;
  private gapEdgeMat: THREE.LineBasicMaterial;
  private gapMesh!: THREE.Mesh;

  private ballGroup = new THREE.Group();
  private spikeGroup = new THREE.Group();
  private ballMesh!: THREE.Mesh;
  private ballMat: THREE.MeshPhysicalMaterial;
  private spikeMats: THREE.MeshStandardMaterial[] = [];
  private spikeMeshes: THREE.Mesh[] = [];
  private hitMeshes: THREE.Mesh[] = [];
  private defs: SpikeDef[] = [];

  private longSpike = 0;
  private align = new THREE.Quaternion();
  private pathPos = 0;
  private tweenFrom = 0;
  private tweenTarget = 0;
  private tweenStart = 0;
  private tweenDuration = 0;
  private animating = false;
  private guideStep = 0;
  private override: HighlightMode = 'auto';
  private scrub = false;
  private xray = false;
  private labelsEnabled = true;
  private reduceMotion = false;
  private visible = true;
  private disposed = false;

  private weights = { gap: 0, long: 0, shorts: 0, ball: 0 };
  private highlightColor = new THREE.Color();
  private arrows: Record<string, ArrowSet> = {};
  private activeArrow: string | null = null;

  private sparkles!: THREE.Points;
  private sparkleMat!: THREE.PointsMaterial;
  private glowSprite!: THREE.Sprite;
  private glowMat!: THREE.SpriteMaterial;
  private labels!: LabelEls;

  private raycaster = new THREE.Raycaster();
  private pointer = new THREE.Vector2();
  private pointerDownAt: { x: number; y: number; t: number } | null = null;
  private hoverCheckAt = 0;
  private labelLayer: HTMLElement;
  private canvas: HTMLCanvasElement;
  private resizeObserver: ResizeObserver;
  private lastFrameAt = 0;
  private userMoved = false;
  private baseTarget = new THREE.Vector3(0.78, 0.02, 0.02);
  private baseDir = new THREE.Vector3(0.47, 0.31, 0.705).normalize();
  private baseDist = 10.6;
  private labelSafeTop = 10;
  private frameHandle = 0;
  private dashPhase = 0;

  onSpikePicked?: (index: number) => void;
  onSettle?: (step: number) => void;

  constructor(opts: PuzzleSceneOptions) {
    this.canvas = opts.canvas;
    this.labelLayer = opts.labelLayer;
    this.onSpikePicked = opts.onSpikePicked;

    this.renderer = new THREE.WebGLRenderer({ canvas: opts.canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.camera = new THREE.PerspectiveCamera(33, 1, 0.1, 60);
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.075;
    this.controls.enablePan = false;
    this.controls.rotateSpeed = 0.72;
    this.controls.zoomSpeed = 0.7;
    this.controls.minDistance = 6.2;
    this.controls.maxDistance = 17;
    this.controls.minPolarAngle = 0.35;
    this.controls.maxPolarAngle = 1.72;
    this.controls.addEventListener('start', () => {
      this.userMoved = true;
    });

    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new RoomEnvironment();
    const envTex = this.pmrem.fromScene(envScene, 0.04).texture;
    this.scene.environment = envTex;
    this.scene.environmentIntensity = 0.95;
    envScene.dispose?.();

    // Materials -------------------------------------------------------------
    this.rodMat = new THREE.MeshPhysicalMaterial({
      color: 0xc2cbc8,
      metalness: 1,
      roughness: 0.25,
      envMapIntensity: 1.1,
      transparent: true,
      opacity: 1,
      depthWrite: true,
    });
    this.ringMat = new THREE.MeshPhysicalMaterial({
      color: 0x9ba6a2,
      metalness: 1,
      roughness: 0.38,
      envMapIntensity: 1.0,
      transparent: true,
      opacity: 1,
      depthWrite: true,
    });
    this.ballMat = new THREE.MeshPhysicalMaterial({
      color: 0xa85c36,
      metalness: 1,
      roughness: 0.27,
      envMapIntensity: 1.45,
      clearcoat: 0.3,
      clearcoatRoughness: 0.24,
      emissive: new THREE.Color(0x2a1006),
      emissiveIntensity: 0.12,
    });
    this.gapMat = new THREE.MeshBasicMaterial({
      color: TEAL,
      transparent: true,
      opacity: 0,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.gapEdgeMat = new THREE.LineBasicMaterial({ color: TEAL, transparent: true, opacity: 0, toneMapped: false });

    // Scene -----------------------------------------------------------------
    this.scene.add(this.cageGroup, this.ballGroup);
    this.buildCage();
    this.buildFloor();
    this.buildLights();
    this.buildBall();
    this.buildArrows();
    this.buildSparkles();
    this.buildLabels();

    this.ballGroup.add(this.spikeGroup);
    this.setLongSpike(0, true);

    this.resetView();

    // Events ----------------------------------------------------------------
    this.canvas.addEventListener('pointerdown', this.handlePointerDown);
    this.canvas.addEventListener('pointerup', this.handlePointerUp);
    this.canvas.addEventListener('pointermove', this.handlePointerMove);
    this.canvas.addEventListener('pointercancel', this.handlePointerCancel);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.canvas.parentElement || this.canvas);
    this.resize();
    this.tick();
  }

  // -------------------------------------------------------------------------
  // Construction
  // -------------------------------------------------------------------------

  private buildLights(): void {
    const hemi = new THREE.HemisphereLight(0xd4e6ff, 0x170b07, 0.5);
    this.scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfff2e4, 2.7);
    key.position.set(5.2, 8.5, 6.5);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 26;
    key.shadow.camera.left = -6.5;
    key.shadow.camera.right = 6.5;
    key.shadow.camera.top = 6.5;
    key.shadow.camera.bottom = -6.5;
    key.shadow.bias = -0.0006;
    key.shadow.normalBias = 0.025;
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0x7fd2ff, 1.5);
    rim.position.set(-6, 3.5, -5);
    this.scene.add(rim);

    const warm = new THREE.PointLight(0xff9a5c, 22, 13, 2);
    warm.position.set(4.2, -0.8, 3.6);
    this.scene.add(warm);

    const low = new THREE.PointLight(0x76e8d8, 9, 10, 2);
    low.position.set(-2.8, 1.4, 3.4);
    this.scene.add(low);
  }

  private buildFloor(): void {
    const floorY = -2.76;

    // Blueprint turntable disc
    const size = 1024;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const ctx = c.getContext('2d')!;
    const cx = size / 2;
    ctx.clearRect(0, 0, size, size);
    ctx.translate(cx, cx);
    const ring = (r: number, w: number, alpha: number, dash: number[] = []) => {
      ctx.beginPath();
      ctx.setLineDash(dash);
      ctx.strokeStyle = `rgba(172, 214, 208, ${alpha})`;
      ctx.lineWidth = w;
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.stroke();
    };
    ring(486, 2, 0.24);
    ring(438, 1.5, 0.16, [5, 13]);
    ring(318, 1.5, 0.14);
    ring(186, 1.5, 0.12, [3, 10]);
    ctx.setLineDash([]);
    for (let i = 0; i < 72; i++) {
      const a = (i / 72) * Math.PI * 2;
      const major = i % 6 === 0;
      const r0 = major ? 462 : 472;
      const r1 = 486;
      ctx.beginPath();
      ctx.strokeStyle = `rgba(200, 230, 224, ${major ? 0.4 : 0.18})`;
      ctx.lineWidth = major ? 2.2 : 1.4;
      ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
      ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.strokeStyle = 'rgba(111, 233, 214, 0.38)';
    ctx.lineWidth = 3;
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.3;
      ctx.moveTo(Math.cos(a) * 448, Math.sin(a) * 448);
      ctx.lineTo(Math.cos(a) * 458, Math.sin(a) * 458);
    }
    ctx.stroke();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const dial = new THREE.Mesh(
      new THREE.PlaneGeometry(8.6, 8.6),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.72, depthWrite: false, toneMapped: false }),
    );
    dial.rotation.x = -Math.PI / 2;
    dial.position.set(0.55, floorY, 0);
    this.scene.add(dial);

    // Shadow catcher
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(24, 24), new THREE.ShadowMaterial({ opacity: 0.36 }));
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = floorY + 0.002;
    shadow.receiveShadow = true;
    this.scene.add(shadow);
  }

  private buildCage(): void {
    // Six rods around the wide +X door
    const rodGeo = new THREE.CylinderGeometry(CAGE.rodRadius, CAGE.rodRadius, CAGE.rodLength, 28, 1, false);
    for (const a of ROD_ANGLES) {
      const mesh = new THREE.Mesh(rodGeo, this.rodMat);
      mesh.position.set(Math.cos(a) * CAGE.radius, 0, Math.sin(a) * CAGE.radius);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.cageGroup.add(mesh);
      this.rodMeshes.push(mesh);
    }

    // Two machined rings
    const ringGeo = this.makeRingGeometry();
    for (const sy of [-1, 1]) {
      const mesh = new THREE.Mesh(ringGeo, this.ringMat);
      mesh.position.y = sy * CAGE.ringY;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.cageGroup.add(mesh);
      this.ringMeshes.push(mesh);
    }

    // Soft glow across the wide opening
    const thetaCenter = Math.PI / 2; // cylinder theta 0 = +Z, so +X is at PI/2
    const gapArc = CAGE.radius * 0 + (72 * Math.PI) / 180;
    const glowGeo = new THREE.CylinderGeometry(
      CAGE.radius + 0.05,
      CAGE.radius + 0.05,
      3.5,
      40,
      1,
      true,
      thetaCenter - gapArc * 0.46,
      gapArc * 0.92,
    );
    this.gapMesh = new THREE.Mesh(glowGeo, this.gapMat);
    this.gapMesh.renderOrder = 2;
    this.cageGroup.add(this.gapMesh);

    const edgePts: THREE.Vector3[] = [];
    for (const side of [-1, 1]) {
      const a = side * gapArc * 0.44;
      edgePts.push(new THREE.Vector3(Math.cos(a) * (CAGE.radius + 0.055), -1.72, Math.sin(a) * (CAGE.radius + 0.055)));
      edgePts.push(new THREE.Vector3(Math.cos(a) * (CAGE.radius + 0.055), 1.72, Math.sin(a) * (CAGE.radius + 0.055)));
    }
    const edgeGeo = new THREE.BufferGeometry().setFromPoints(edgePts);
    const edgeLines = new THREE.LineSegments(edgeGeo, this.gapEdgeMat);
    edgeLines.renderOrder = 3;
    this.cageGroup.add(edgeLines);
  }

  private makeRingGeometry(): THREE.LatheGeometry {
    const { ringInner: ri, ringOuter: ro, ringHalfHeight: h, ringBevel: b } = CAGE;
    const pts: THREE.Vector2[] = [];
    const arc = (cR: number, cY: number, rad: number, a0: number, a1: number, steps = 5) => {
      for (let i = 0; i <= steps; i++) {
        const t = a0 + ((a1 - a0) * i) / steps;
        pts.push(new THREE.Vector2(cR + Math.cos(t) * rad, cY + Math.sin(t) * rad));
      }
    };
    pts.push(new THREE.Vector2(ri, -h + b));
    pts.push(new THREE.Vector2(ri, h - b));
    arc(ri + b, h - b, b, Math.PI, Math.PI / 2);
    pts.push(new THREE.Vector2(ro - b, h));
    arc(ro - b, h - b, b, Math.PI / 2, 0);
    pts.push(new THREE.Vector2(ro, -h + b));
    arc(ro - b, -h + b, b, 0, -Math.PI / 2);
    pts.push(new THREE.Vector2(ri + b, -h));
    arc(ri + b, -h + b, b, -Math.PI / 2, -Math.PI);
    const geo = new THREE.LatheGeometry(pts, 120);
    geo.computeVertexNormals();
    return geo;
  }

  private buildBall(): void {
    this.ballMesh = new THREE.Mesh(new THREE.SphereGeometry(BALL_RADIUS, 72, 48), this.ballMat);
    this.ballMesh.castShadow = true;
    this.ballMesh.receiveShadow = true;
    this.ballGroup.add(this.ballMesh);
    this.ballGroup.add(this.spikeGroup);
  }

  private rebuildSpikes(): void {
    // remove old meshes
    for (const m of this.spikeMeshes) {
      this.spikeGroup.remove(m);
      m.geometry.dispose();
    }
    for (const m of this.hitMeshes) {
      this.spikeGroup.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    for (const mat of this.spikeMats) mat.dispose();
    this.spikeMeshes = [];
    this.hitMeshes = [];
    this.spikeMats = [];
    this.defs = getSpikeDefs(this.longSpike);

    const unitGeo = new THREE.CylinderGeometry(0.066, 0.094, 1, 18, 1, false);
    const up = new THREE.Vector3(0, 1, 0);
    for (const def of this.defs) {
      const mat = new THREE.MeshStandardMaterial({
        color: 0xa8603c,
        metalness: 1,
        roughness: 0.3,
        envMapIntensity: 1.4,
        emissive: new THREE.Color(0x000000),
        emissiveIntensity: 0,
      });
      const mesh = new THREE.Mesh(unitGeo, mat);
      // geometry must be cloned or reused? unitGeo disposed with first mesh would break others; so clone.
      mesh.geometry = unitGeo.clone();
      const q = new THREE.Quaternion().setFromUnitVectors(up, def.dir);
      mesh.quaternion.copy(q);
      mesh.scale.set(1, def.length, 1);
      mesh.position.copy(def.dir).multiplyScalar(BALL_RADIUS * 0.94 + def.length / 2);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.spikeIndex = def.index;
      this.spikeGroup.add(mesh);
      this.spikeMeshes.push(mesh);
      this.spikeMats.push(mat);

      // fat invisible hit proxy for easy tapping
      const hitMat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false });
      const hit = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.24, 1, 8), hitMat);
      hit.quaternion.copy(q);
      hit.scale.set(1, def.length + 0.35, 1);
      hit.position.copy(def.dir).multiplyScalar(BALL_RADIUS * 0.94 + (def.length + 0.35) / 2);
      hit.userData.spikeIndex = def.index;
      this.spikeGroup.add(hit);
      this.hitMeshes.push(hit);
    }
    unitGeo.dispose();
  }

  private static makeGlowTexture(): THREE.CanvasTexture {
    const s = 256;
    const c = document.createElement('canvas');
    c.width = c.height = s;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    g.addColorStop(0, 'rgba(255, 190, 130, 0.95)');
    g.addColorStop(0.28, 'rgba(255, 140, 82, 0.45)');
    g.addColorStop(0.6, 'rgba(255, 120, 70, 0.12)');
    g.addColorStop(1, 'rgba(255, 120, 70, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
    return new THREE.CanvasTexture(c);
  }

  private buildSparkles(): void {
    const count = 64;
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    const c1 = new THREE.Color(0xffb07a);
    const c2 = new THREE.Color(0x7ff0dd);
    for (let i = 0; i < count; i++) {
      const u = Math.random() * 2 - 1;
      const th = Math.random() * Math.PI * 2;
      const r = 2.15 + Math.random() * 1.15;
      const s = Math.sqrt(1 - u * u);
      pos[i * 3] = Math.cos(th) * s * r;
      pos[i * 3 + 1] = u * r;
      pos[i * 3 + 2] = Math.sin(th) * s * r;
      const c = i % 3 === 0 ? c2 : c1;
      col[i * 3] = c.r;
      col[i * 3 + 1] = c.g;
      col[i * 3 + 2] = c.b;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.sparkleMat = new THREE.PointsMaterial({
      size: 0.085,
      vertexColors: true,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
      sizeAttenuation: true,
    });
    this.sparkles = new THREE.Points(geo, this.sparkleMat);
    this.sparkles.visible = false;
    this.ballGroup.add(this.sparkles);

    this.glowMat = new THREE.SpriteMaterial({
      map: PuzzleScene.makeGlowTexture(),
      color: 0xffffff,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      toneMapped: false,
    });
    this.glowSprite = new THREE.Sprite(this.glowMat);
    this.glowSprite.scale.setScalar(5.4);
    this.glowSprite.position.set(0.1, 0, -0.7);
    this.ballGroup.add(this.glowSprite);
  }

  // -------------------------------------------------------------------------
  // Guide arrows
  // -------------------------------------------------------------------------

  private makeCurvedArrow(points: THREE.Vector3[], color: number, doubleHeaded = false): THREE.Group {
    const group = new THREE.Group();
    const curve = new THREE.CatmullRomCurve3(points);
    const tube = new THREE.Mesh(
      new THREE.TubeGeometry(curve, 56, 0.032, 8, false),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.92, depthTest: false, depthWrite: false, toneMapped: false }),
    );
    tube.renderOrder = 20;
    group.add(tube);
    const coneMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false, toneMapped: false });
    const coneGeo = new THREE.ConeGeometry(0.12, 0.34, 18);
    const addCone = (t: number, dirSign: number) => {
      const p = curve.getPointAt(t);
      const tangent = curve.getTangentAt(t).multiplyScalar(dirSign).normalize();
      const cone = new THREE.Mesh(coneGeo, coneMat);
      cone.position.copy(p);
      cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tangent);
      // nudge the cone so its tip rests on the curve endpoint
      cone.position.addScaledVector(tangent, -0.02);
      cone.renderOrder = 21;
      group.add(cone);
    };
    addCone(1, 1);
    if (doubleHeaded) addCone(0, -1);
    return group;
  }

  private rollArcPoints(angleFromDeg: number, angleToDeg: number, radius: number, xOff: number): THREE.Vector3[] {
    const pts: THREE.Vector3[] = [];
    const n = 7;
    for (let i = 0; i < n; i++) {
      const a = ((angleFromDeg + ((angleToDeg - angleFromDeg) * i) / (n - 1)) * Math.PI) / 180;
      pts.push(new THREE.Vector3(xOff, Math.sin(a) * radius, Math.cos(a) * radius));
    }
    return pts;
  }

  private buildArrows(): void {
    const add = (name: string, mesh: THREE.Group) => {
      const holder = new THREE.Group();
      holder.add(mesh);
      holder.visible = false;
      this.scene.add(holder);
      this.arrows[name] = { holder, mesh };
    };

    // Step 2: push out through the door
    add(
      'push',
      this.makeCurvedArrow(
        [new THREE.Vector3(0.55, 0, 0), new THREE.Vector3(1.2, 0.05, 0), new THREE.Vector3(1.85, 0, 0), new THREE.Vector3(2.35, 0, 0)],
        TEAL,
      ),
    );

    // Step 3: roll around the long spike
    add('roll', this.makeCurvedArrow(this.rollArcPoints(66, -58, 1.3, 0.34), TEAL));

    // Step 4: tilt down-left
    add(
      'tilt',
      this.makeCurvedArrow(
        [
          new THREE.Vector3(1.12, 0.98, 0.35),
          new THREE.Vector3(1.38, 0.25, 0.62),
          new THREE.Vector3(0.92, -0.62, 0.72),
          new THREE.Vector3(0.16, -1.1, 0.66),
        ],
        TEAL,
      ),
    );

    // Step 5: another 90° turn to the left
    add('roll90', this.makeCurvedArrow(this.rollArcPoints(102, -66, 1.34, 0.28), TEAL));

    // Step 6: wiggle back and forth
    add('wiggle', this.makeCurvedArrow(this.rollArcPoints(48, -48, 1.33, 0.3), TEAL, true));
  }

  // -------------------------------------------------------------------------
  // DOM labels
  // -------------------------------------------------------------------------

  private buildLabels(): void {
    const make = (key: keyof LabelEls, cls: string, text: string) => {
      const el = document.createElement('div');
      el.className = `scene-label ${cls}`;
      el.innerHTML = `<span class="scene-label__chip"><i></i>${text}</span>`;
      el.style.opacity = '0';
      this.labelLayer.appendChild(el);
      return el;
    };
    this.labels = {
      gap: make('gap', 'is-gap', 'Tor'),
      long: make('long', 'is-long', 'Langer Stachel'),
      shorts: make('shorts', 'is-shorts', 'Kurze Stacheln'),
      free: make('free', 'is-free', 'Frei!'),
    };
  }

  private updateLabel(el: HTMLElement, anchor: THREE.Vector3, weight: number, lift = 0): void {
    if (weight < 0.03 || !this.labelsEnabled) {
      el.style.opacity = '0';
      return;
    }
    const rect = this.canvas.getBoundingClientRect();
    const v = anchor.clone().project(this.camera);
    const x = (v.x * 0.5 + 0.5) * rect.width;
    const y = (-v.y * 0.5 + 0.5) * rect.height;
    if (x < -40 || x > rect.width + 40 || y < -30 || y > rect.height + 30) {
      el.style.opacity = '0';
      return;
    }
    const chipW = el.offsetWidth || 120;
    const chipH = el.offsetHeight || 26;
    const padX = chipW / 2 + 8;
    const clampedX = clamp(x, padX, Math.max(padX, rect.width - padX));
    const clampedY = clamp(y - lift, chipH * 1.18 + this.labelSafeTop, rect.height - 10);
    el.style.left = `${clampedX}px`;
    el.style.top = `${clampedY}px`;
    el.style.opacity = `${clamp(weight * (this.labelsEnabled ? 1 : 0), 0, 1)}`;
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  setLongSpike(index: number, silent = false): void {
    const idx = ((index % 12) + 12) % 12;
    if (!silent && idx === this.longSpike) return;
    this.longSpike = idx;
    const spin = (SPIN_BY_LONG_DEG[idx] * Math.PI) / 180;
    this.align = makeAlignQuaternion(idx, spin);
    this.rebuildSpikes();
    this.applyPose();
  }

  getLongSpike(): number {
    return this.longSpike;
  }

  private samplePath(t: number): Pose {
    const clamped = clamp(t, 0, WAYPOINTS.length - 1);
    const i = Math.min(WAYPOINTS.length - 2, Math.floor(clamped));
    const frac = clamped - i;
    const a = makePoseForLong(i, this.align, this.longSpike);
    const b = makePoseForLong(i + 1, this.align, this.longSpike);
    const pos = a.pos.clone().lerp(b.pos, frac);
    const quat = a.quat.clone().slerp(b.quat, frac);
    return { pos, quat };
  }

  private applyPose(): void {
    const p = this.samplePath(this.pathPos);
    this.ballGroup.position.copy(p.pos);
    this.ballGroup.quaternion.copy(p.quat);
  }

  getGuideStep(): number {
    return this.guideStep;
  }

  setStep(step: number, animate = true): void {
    this.scrub = false;
    this.guideStep = clamp(Math.round(step), 0, STEPS.length - 1);
    this.updateArrowSelection();
    const dist = Math.abs(this.tweenTarget - this.guideStep);
    const duration = animate && !this.reduceMotion ? (dist > 1 ? 1550 : 1080) : 0;
    this.animateTo(this.guideStep, duration);
  }

  private animateTo(target: number, duration: number): void {
    if (duration <= 0) {
      this.pathPos = target;
      this.tweenTarget = target;
      this.animating = false;
      this.applyPose();
      this.onSettle?.(this.guideStep);
      return;
    }
    this.tweenFrom = this.pathPos;
    this.tweenTarget = target;
    this.tweenStart = performance.now();
    this.tweenDuration = duration;
    this.animating = true;
  }

  /** Direct control for the scrubber in the "Verstehen" tab. */
  scrubTo(t: number): void {
    this.scrub = true;
    this.animating = false;
    this.pathPos = clamp(t, 0, STEPS.length - 1);
    this.tweenTarget = this.pathPos;
    this.updateArrowSelection();
    this.applyPose();
  }

  endScrub(): void {
    this.scrub = false;
    this.updateArrowSelection();
  }

  isScrubbing(): boolean {
    return this.scrub;
  }

  setHighlightOverride(mode: HighlightMode): void {
    this.override = mode;
    this.updateArrowSelection();
  }

  setXray(on: boolean): void {
    this.xray = on;
  }

  setLabels(on: boolean): void {
    this.labelsEnabled = on;
  }

  setReduceMotion(on: boolean): void {
    this.reduceMotion = on;
    if (on && this.animating) {
      this.pathPos = this.tweenTarget;
      this.animating = false;
      this.applyPose();
      this.onSettle?.(this.guideStep);
    }
  }

  setVisible(on: boolean): void {
    this.visible = on;
    if (on) {
      this.resize();
      this.lastFrameAt = 0;
    }
  }

  /** Keeps the cage and the freed ball in frame; pans right as the ball exits. */
  private applyFraming(): void {
    if (this.userMoved) return;
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    const aspect = rect && rect.height > 0 ? rect.width / rect.height : 1.3;
    const k = smootherstep((this.pathPos - 4.55) / 1.45);
    const target = this.baseTarget.clone().add(new THREE.Vector3(1.08 * k, -0.14 * k, 0.02 * k));
    const dist = this.baseDist * (1 + (aspect < 0.95 ? 0.14 : 0.08) * k);
    this.controls.target.copy(target);
    this.camera.position.copy(target).addScaledVector(this.baseDir, dist);
    this.camera.lookAt(target);
  }

  resetView(): void {
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    const aspect = rect && rect.height > 0 ? rect.width / rect.height : 1.3;
    this.baseDist = clamp(10.6 * Math.pow(1.22 / aspect, 0.42), 10.3, 14.2);
    this.baseTarget.set(0.78, 0.02, 0.02);
    this.baseDir.set(0.47, 0.31, 0.705).normalize();
    this.userMoved = false;
    this.applyFraming();
    this.controls.update();
  }

  getPathPos(): number {
    return this.pathPos;
  }

  resize(): void {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const w = Math.max(1, parent.clientWidth);
    const h = Math.max(1, parent.clientHeight);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const safeTop = parseFloat(getComputedStyle(this.labelLayer).getPropertyValue('--label-safe-top'));
    if (Number.isFinite(safeTop)) this.labelSafeTop = safeTop;
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameHandle);
    this.resizeObserver.disconnect();
    this.canvas.removeEventListener('pointerdown', this.handlePointerDown);
    this.canvas.removeEventListener('pointerup', this.handlePointerUp);
    this.canvas.removeEventListener('pointermove', this.handlePointerMove);
    this.canvas.removeEventListener('pointercancel', this.handlePointerCancel);
    this.controls.dispose();
    this.renderer.dispose();
    this.pmrem.dispose();
  }

  // -------------------------------------------------------------------------
  // Pointer picking
  // -------------------------------------------------------------------------

  private setPointer(e: PointerEvent): void {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  }

  private pickSpike(): number | null {
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hits = this.raycaster.intersectObjects(this.hitMeshes, false);
    if (hits.length === 0) return null;
    return typeof hits[0].object.userData.spikeIndex === 'number' ? (hits[0].object.userData.spikeIndex as number) : null;
  }

  private handlePointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    this.pointerDownAt = { x: e.clientX, y: e.clientY, t: performance.now() };
  };

  private handlePointerCancel = (): void => {
    this.pointerDownAt = null;
  };

  private handlePointerUp = (e: PointerEvent): void => {
    const down = this.pointerDownAt;
    this.pointerDownAt = null;
    if (!down) return;
    const dx = e.clientX - down.x;
    const dy = e.clientY - down.y;
    if (Math.hypot(dx, dy) > 7 || performance.now() - down.t > 500) return;
    this.setPointer(e);
    const picked = this.pickSpike();
    if (picked !== null) {
      this.onSpikePicked?.(picked);
    }
  };

  private handlePointerMove = (e: PointerEvent): void => {
    if (e.buttons > 0 || e.pointerType !== 'mouse') return;
    const now = performance.now();
    if (now - this.hoverCheckAt < 90) return;
    this.hoverCheckAt = now;
    this.setPointer(e);
    this.canvas.style.cursor = this.pickSpike() !== null ? 'pointer' : 'grab';
  };

  // -------------------------------------------------------------------------
  // Frame loop
  // -------------------------------------------------------------------------

  private updateArrowSelection(): void {
    let wanted: string | null = null;
    if (!this.scrub && this.override === 'auto') {
      const arrow = STEPS[this.guideStep]?.arrow ?? 'none';
      if (arrow !== 'none' && arrow !== 'free') wanted = arrow;
    }
    for (const [name, set] of Object.entries(this.arrows)) {
      const on = name === wanted;
      set.holder.visible = on;
      if (on) this.activeArrow = name;
    }
    if (!wanted) this.activeArrow = null;
  }

  private updateHighlights(dt: number, time: number): void {
    let target: { gap: number; long: number; shorts: number; ball: number } = { gap: 0, long: 0, shorts: 0, ball: 0 };
    const mode = this.override;
    if (mode === 'gap') target = { gap: 1, long: 0, shorts: 0, ball: 0 };
    else if (mode === 'long') target = { gap: 0, long: 1, shorts: 0, ball: 0 };
    else if (mode === 'shorts') target = { gap: 0, long: 0, shorts: 1, ball: 0 };
    else if (mode === 'none') target = { gap: 0, long: 0, shorts: 0, ball: 0 };
    else {
      const idx = this.scrub ? clamp(Math.round(this.pathPos), 0, STEPS.length - 1) : this.guideStep;
      const hl = STEPS[idx].highlights;
      target = {
        gap: hl.includes('gap') ? 1 : 0,
        long: hl.includes('long') ? 1 : 0,
        shorts: hl.includes('shorts') ? 1 : 0,
        ball: hl.includes('ball') ? 1 : 0,
      };
    }
    for (const key of ['gap', 'long', 'shorts', 'ball'] as const) {
      this.weights[key] = damp(this.weights[key], target[key], 6.5, dt);
    }

    // Gap glow pulsing
    const pulse = 0.78 + 0.22 * Math.sin(time * 3.1);
    this.gapMat.opacity = this.weights.gap * 0.16 * pulse;
    this.gapEdgeMat.opacity = this.weights.gap * (0.55 + 0.25 * pulse);

    // Cage x-ray
    const cageTarget = this.xray ? 0.2 : 1;
    this.rodMat.opacity = damp(this.rodMat.opacity, cageTarget, 8, dt);
    this.ringMat.opacity = damp(this.ringMat.opacity, cageTarget, 8, dt);
    const transparent = this.rodMat.opacity < 0.985 || this.ringMat.opacity < 0.985;
    this.rodMat.depthWrite = !transparent;
    this.ringMat.depthWrite = !transparent;

    // Spike and ball highlights
    for (let i = 0; i < this.spikeMeshes.length; i++) {
      const def = this.defs[i];
      const mat = this.spikeMats[i];
      let w = 0;
      let color = COPPER;
      if (def.kind === 'long') {
        w = this.weights.long;
        color = COPPER;
      } else if (def.kind === 'short') {
        w = this.weights.shorts;
        color = CREAM;
      }
      const breathe = 0.75 + 0.25 * Math.sin(time * 2.6 + i);
      mat.emissive.setHex(color);
      mat.emissiveIntensity = w * (0.55 + 0.35 * breathe);
      const baseCol = def.kind === 'long' ? 0xb96b44 : 0xa8603c;
      mat.color.setHex(baseCol);
      mat.roughness = 0.3;
    }
    const ballPulse = 0.5 + 0.5 * Math.sin(time * 3.2);
    this.ballMat.emissive.setHex(COPPER);
    this.ballMat.emissiveIntensity = 0.06 + this.weights.long * 0.1 + this.weights.ball * (0.2 + 0.14 * ballPulse);

    // Sparkles + glowing halo at the end
    const showSpark = this.weights.ball > 0.02;
    this.sparkles.visible = showSpark;
    this.glowSprite.visible = showSpark;
    if (showSpark) {
      this.sparkleMat.opacity = this.weights.ball * (0.65 + 0.25 * Math.sin(time * 2.3));
      this.sparkles.rotation.y = time * 0.25;
      this.sparkles.rotation.x = Math.sin(time * 0.35) * 0.2;
      const sc = 1 + Math.sin(time * 2.1) * 0.03;
      this.sparkles.scale.setScalar(sc);
      this.glowMat.opacity = this.weights.ball * 0.42;
    }

    // DOM labels
    const p = this.samplePath(this.pathPos);
    const addDir = (dirLocal: THREE.Vector3, dist: number) => {
      const d = dirLocal.clone().applyQuaternion(p.quat);
      return p.pos.clone().addScaledVector(d, dist);
    };
    const longDef = this.defs.find((d) => d.kind === 'long')!;
    const shortDefs = this.defs.filter((d) => d.kind === 'short');
    const longAnchor = addDir(longDef.dir, BALL_RADIUS + longDef.length + 0.2);
    const shortAnchor = addDir(shortDefs[0].dir, BALL_RADIUS + shortDefs[0].length + 0.12);
    const gapAnchor = new THREE.Vector3(CAGE.radius + 0.18, 1.12, 0.34);
    const freeAnchor = p.pos.clone().add(new THREE.Vector3(0.1, BALL_RADIUS + 0.95, 0));
    this.updateLabel(this.labels.gap, gapAnchor, this.weights.gap, 8);
    this.updateLabel(this.labels.long, longAnchor, this.weights.long, 8);
    this.updateLabel(this.labels.shorts, shortAnchor, this.weights.shorts, 6);
    this.updateLabel(this.labels.free, freeAnchor, this.weights.ball, 4);
  }

  private updateArrows(time: number): void {
    if (!this.activeArrow) return;
    const p = this.samplePath(this.pathPos);
    const set = this.arrows[this.activeArrow];
    const { holder, mesh } = set;
    switch (this.activeArrow) {
      case 'push': {
        holder.position.set(p.pos.x + 0.02 + Math.sin(time * 3.4) * 0.09, p.pos.y + 0.56, p.pos.z + 0.25);
        holder.rotation.set(0, 0, Math.sin(time * 3.4) * 0.02);
        break;
      }
      case 'roll': {
        holder.position.set(p.pos.x + 0.1, p.pos.y, p.pos.z);
        holder.rotation.x = Math.sin(time * 2.6) * 0.13;
        break;
      }
      case 'tilt': {
        holder.position.set(p.pos.x + 0.05, p.pos.y + 0.06 + Math.sin(time * 2.8) * 0.05, p.pos.z);
        holder.rotation.z = Math.sin(time * 2.2 - 0.6) * 0.06;
        break;
      }
      case 'roll90': {
        holder.position.set(p.pos.x - 0.04, p.pos.y, p.pos.z);
        holder.rotation.x = 0.5 + Math.sin(time * 2.4) * 0.12;
        break;
      }
      case 'wiggle': {
        holder.position.set(p.pos.x + 0.08, p.pos.y, p.pos.z);
        holder.rotation.x = Math.sin(time * 3.6) * 0.24;
        break;
      }
    }
    mesh.traverse((o) => {
      const mat = (o as THREE.Mesh).material as THREE.MeshBasicMaterial | undefined;
      if (mat && 'opacity' in mat) {
        const base = this.activeArrow === 'wiggle' ? 0.88 : 0.82;
        mat.opacity = base * (0.72 + 0.28 * Math.sin(time * 3 + 0.8));
      }
    });
    const s = 1 + Math.sin(time * 3) * 0.025;
    mesh.scale.setScalar(s);
  }

  private tick = (): void => {
    if (this.disposed) return;
    this.frameHandle = requestAnimationFrame(this.tick);
    const now = performance.now();
    const dt = this.lastFrameAt ? Math.min((now - this.lastFrameAt) / 1000, 0.05) : 0.016;
    this.lastFrameAt = now;
    const time = now / 1000;

    if (this.animating) {
      const k = clamp((performance.now() - this.tweenStart) / this.tweenDuration, 0, 1);
      const eased = easeInOutCubic(k);
      this.pathPos = this.tweenFrom + (this.tweenTarget - this.tweenFrom) * eased;
      this.applyPose();
      if (k >= 1) {
        this.animating = false;
        this.pathPos = this.tweenTarget;
        this.applyPose();
        this.onSettle?.(this.guideStep);
      }
    }

    if (!this.visible) return;
    this.applyFraming();
    this.controls.update();
    this.updateHighlights(dt, time);
    this.updateArrows(time);
    this.renderer.render(this.scene, this.camera);
  };
}
