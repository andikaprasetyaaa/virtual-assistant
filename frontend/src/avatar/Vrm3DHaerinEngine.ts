import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  VRM,
  VRMExpressionPresetName,
  VRMHumanBoneName,
  VRMLoaderPlugin,
  VRMUtils,
} from '@pixiv/three-vrm';
import {
  VRMAnimation,
  VRMAnimationLoaderPlugin,
  createVRMAnimationClip,
} from '@pixiv/three-vrm-animation';
import type {
  AvatarAnimation,
  AvatarEmotion,
  CameraPreset,
} from '../types/assistant';
import {
  VRM_STYLES,
  getStyleMeta,
  type AvatarEngineCallbacks,
  type AvatarEngineController,
  type AvatarStyleId,
  type LipSyncSampler,
  type StudioLightMode,
  type VrmStyleId,
} from './types';

interface LightPreset {
  bgTop: string;
  bgMid: string;
  bgBot: string;
  keyColor: number;
  keyIntensity: number;
  keyPos: [number, number, number];
  fillColor: number;
  fillIntensity: number;
  fillPos: [number, number, number];
  rimColor: number;
  rimIntensity: number;
  rimPos: [number, number, number];
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  ringColor: number;
  ringOpacity: number;
  exposure: number;
}

const LIGHT_PRESETS: Record<StudioLightMode, LightPreset> = {
  studio: {
    bgTop: '#1c1d3d',
    bgMid: '#2e2b5c',
    bgBot: '#151730',
    keyColor: 0xfff9f4,
    keyIntensity: 1.48,
    keyPos: [1.25, 2.25, 2.75],
    fillColor: 0xd6e0ff,
    fillIntensity: 0.78,
    fillPos: [-1.7, 1.55, 1.8],
    rimColor: 0xc4b5fd,
    rimIntensity: 0.85,
    rimPos: [-0.8, 2.15, -2.3],
    hemiSky: 0xe6ecff,
    hemiGround: 0x453b61,
    hemiIntensity: 0.88,
    ringColor: 0xb4beff,
    ringOpacity: 0.3,
    exposure: 1.04,
  },
  daylight: {
    bgTop: '#243154',
    bgMid: '#3b4f7d',
    bgBot: '#1c2540',
    keyColor: 0xffffff,
    keyIntensity: 1.62,
    keyPos: [1.15, 2.5, 2.8],
    fillColor: 0xe0f2fe,
    fillIntensity: 0.88,
    fillPos: [-1.8, 1.75, 1.8],
    rimColor: 0xbae6fd,
    rimIntensity: 0.82,
    rimPos: [0.6, 2.25, -2.2],
    hemiSky: 0xf4f7ff,
    hemiGround: 0x525d70,
    hemiIntensity: 0.96,
    ringColor: 0xbae6fd,
    ringOpacity: 0.34,
    exposure: 1.08,
  },
  sunset: {
    bgTop: '#2a1c3c',
    bgMid: '#4f3056',
    bgBot: '#1d152c',
    keyColor: 0xffdec2,
    keyIntensity: 1.55,
    keyPos: [1.55, 2.0, 2.45],
    fillColor: 0xddd6fe,
    fillIntensity: 0.72,
    fillPos: [-1.6, 1.45, 1.7],
    rimColor: 0xfdba74,
    rimIntensity: 1.02,
    rimPos: [-1.0, 2.0, -2.1],
    hemiSky: 0xffedd5,
    hemiGround: 0x4b2a4f,
    hemiIntensity: 0.86,
    ringColor: 0xfdba74,
    ringOpacity: 0.32,
    exposure: 1.06,
  },
};

interface EmotionBlend {
  happy: number;
  angry: number;
  sad: number;
  relaxed: number;
  surprised: number;
}

const EMOTION_BLENDS: Record<AvatarEmotion, EmotionBlend> = {
  neutral: { happy: 0.06, angry: 0, sad: 0, relaxed: 0.14, surprised: 0 },
  warm: { happy: 0.24, angry: 0, sad: 0, relaxed: 0.22, surprised: 0 },
  happy: { happy: 0.72, angry: 0, sad: 0, relaxed: 0.12, surprised: 0 },
  proud: { happy: 0.48, angry: 0, sad: 0, relaxed: 0.26, surprised: 0 },
  thinking: { happy: 0, angry: 0.04, sad: 0.06, relaxed: 0.2, surprised: 0 },
  skeptical: { happy: 0, angry: 0.34, sad: 0.04, relaxed: 0.12, surprised: 0 },
  concerned: { happy: 0, angry: 0.05, sad: 0.42, relaxed: 0.06, surprised: 0 },
  surprised: { happy: 0.08, angry: 0, sad: 0, relaxed: 0, surprised: 0.68 },
};

interface HeartParticle {
  sprite: THREE.Sprite;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
}

const IDLE_VRMA_URL = '/models/idle_loop.vrma?v=vrm1';

function damp(current: number, target: number, lambda: number, dt: number): number {
  return THREE.MathUtils.lerp(current, target, 1 - Math.exp(-lambda * dt));
}

function createBackdropMaterial(preset: LightPreset): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    depthWrite: false,
    side: THREE.BackSide,
    uniforms: {
      uTop: { value: new THREE.Color(preset.bgTop) },
      uMid: { value: new THREE.Color(preset.bgMid) },
      uBot: { value: new THREE.Color(preset.bgBot) },
    },
    vertexShader: `
      varying vec3 vWorldDir;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldDir = normalize(wp.xyz);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 uTop;
      uniform vec3 uMid;
      uniform vec3 uBot;
      varying vec3 vWorldDir;
      void main() {
        float h = clamp(vWorldDir.y * 0.5 + 0.5, 0.0, 1.0);
        float centerAura = pow(max(0.0, -vWorldDir.z * 0.5 + 0.5), 2.2);
        vec3 col = mix(uBot, uMid, smoothstep(0.18, 0.54, h));
        col = mix(col, uTop, smoothstep(0.54, 0.94, h));
        col += uMid * (centerAura * 0.28);
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

function createStarMoteTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 30);
  grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
  grad.addColorStop(0.35, 'rgba(224, 231, 255, 0.72)');
  grad.addColorStop(1, 'rgba(224, 231, 255, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createHeartTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 96;
  c.height = 96;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 96, 96);
  ctx.fillStyle = '#fda4af';
  ctx.shadowColor = 'rgba(251, 113, 133, 0.65)';
  ctx.shadowBlur = 12;
  ctx.beginPath();
  ctx.moveTo(48, 76);
  ctx.bezierCurveTo(18, 56, 12, 32, 28, 22);
  ctx.bezierCurveTo(38, 16, 46, 24, 48, 30);
  ctx.bezierCurveTo(50, 24, 58, 16, 68, 22);
  ctx.bezierCurveTo(84, 32, 78, 56, 48, 76);
  ctx.closePath();
  ctx.fill();
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const grad = ctx.createRadialGradient(128, 128, 10, 128, 128, 120);
  grad.addColorStop(0, 'rgba(7, 10, 22, 0.52)');
  grad.addColorStop(0.55, 'rgba(7, 10, 22, 0.2)');
  grad.addColorStop(1, 'rgba(7, 10, 22, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);
  return new THREE.CanvasTexture(c);
}

/**
 * True 360° 3D Anime VRM Engine for RIN.
 *
 * Implements:
 * - Native MToon cel-shading & 3-point studio lighting (Studio / Daylight / Golden Hour)
 * - Full 360° damped OrbitControls with touch pinch-zoom & aspect-aware framing
 * - 3-Layer Silky Human Motion System:
 *   1. Base human mocap idle loop (.vrma via AnimationMixer) with T-pose-proof fallback
 *   2. Additive conversational hand/arm/shoulder/torso gestures synced to live voice audio
 *   3. Procedural split head/neck gaze + VRM.lookAt micro-saccades + double-blink +
 *      8 emotional facial blends + 60 FPS 5-vowel lip-sync + real SpringBone hair/cloth physics
 */
export class Vrm3DHaerinEngine implements AvatarEngineController {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private gltfLoader: GLTFLoader;

  private sampleLipSync: LipSyncSampler;
  private callbacks: AvatarEngineCallbacks;

  // Lights & Studio Environment
  private backdropMat: THREE.ShaderMaterial;
  private keyLight: THREE.DirectionalLight;
  private fillLight: THREE.DirectionalLight;
  private rimLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private haloGroup: THREE.Group;
  private haloMatOuter: THREE.MeshBasicMaterial;
  private haloMatInner: THREE.LineDashedMaterial;
  private motes: THREE.Points;
  private contactShadow: THREE.Mesh;

  // Active VRM + Animation Mixer
  private vrm: VRM | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private idleVrmaPromise: Promise<VRMAnimation | null>;
  private activeObjectUrl: string | null = null;
  private loadSeq = 0;

  // LookAt & Raycasting
  private lookAtTarget: THREE.Object3D;
  private raycaster = new THREE.Raycaster();
  private pointerNdc = new THREE.Vector2(0, 0);
  private pointerDownPos = { x: 0, y: 0, time: 0 };
  private smoothPointerX = 0;
  private smoothPointerY = 0;

  // Floating hearts on headpat
  private heartTex: THREE.CanvasTexture;
  private hearts: HeartParticle[] = [];

  // Camera framing transition state
  private cameraPreset: CameraPreset;
  private activeStyleId: VrmStyleId;
  private camLerpActive = false;
  private camGoalPos = new THREE.Vector3(0, 1.44, 1.45);
  private camGoalTarget = new THREE.Vector3(0, 1.4, 0);
  private modelHeadY = 1.46;
  private modelHeight = 1.62;
  private modelCenterY = 0.85;

  // Assistant state
  private emotion: AvatarEmotion = 'warm';
  private isThinking = false;
  private isListening = false;
  private activeReaction: { kind: AvatarAnimation | 'headpat'; start: number; duration: number } | null = null;
  private headpatBlush = 0;

  // Smooth expression & lip-sync accumulators
  private exprWeights: EmotionBlend = { happy: 0.24, angry: 0, sad: 0, relaxed: 0.22, surprised: 0 };
  private lipWeights = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  private smoothSpeakEnergy = 0;
  private speakPhase = 0;
  private gestureHandSide = 1;
  private nextGestureSwitchTime = 3.2;

  // Blink & micro-saccade state
  private blinkValue = 0;
  private blinkPhase = 0;
  private nextBlinkAt = 2.4;
  private doubleBlinkQueued = false;
  private saccadeX = 0;
  private saccadeY = 0;
  private saccadeGoalX = 0;
  private saccadeGoalY = 0;
  private nextSaccadeAt = 1.8;

  // Reusable math scratch objects (zero per-frame GC churn!)
  private tmpEuler = new THREE.Euler(0, 0, 0, 'XYZ');
  private tmpQuat = new THREE.Quaternion();
  private tmpVec3 = new THREE.Vector3();
  private tmpVec3B = new THREE.Vector3();

  // Loop & lifecycle
  private clock = new THREE.Clock();
  private elapsed = 0;
  private rafId = 0;
  private disposed = false;
  private resizeObserver: ResizeObserver;

  constructor(
    container: HTMLElement,
    sampleLipSync: LipSyncSampler,
    callbacks: AvatarEngineCallbacks = {},
    initialStyle: VrmStyleId = 'vrm_noir',
    initialCam: CameraPreset = 'portrait',
    initialLight: StudioLightMode = 'studio',
  ) {
    this.container = container;
    this.sampleLipSync = sampleLipSync;
    this.callbacks = callbacks;
    this.activeStyleId = initialStyle;
    this.cameraPreset = initialCam;

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);

    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(28, width / height, 0.1, 40);
    this.camera.position.set(0, 1.44, 1.45);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(width, height);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = LIGHT_PRESETS[initialLight].exposure;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.touchAction = 'none';
    container.appendChild(this.renderer.domElement);

    // 360° Touch-Friendly Inertial OrbitControls
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.enablePan = false;
    this.controls.rotateSpeed = 0.72;
    this.controls.zoomSpeed = 0.75;
    this.controls.minDistance = 0.62;
    this.controls.maxDistance = 5.4;
    this.controls.minPolarAngle = 0.38;
    this.controls.maxPolarAngle = Math.PI * 0.68;
    this.controls.target.set(0, 1.4, 0);
    this.controls.addEventListener('start', () => {
      // Yield immediately to user orbit drag/pinch!
      this.camLerpActive = false;
    });

    // Studio Celestial Gradient Dome
    const preset = LIGHT_PRESETS[initialLight];
    this.backdropMat = createBackdropMaterial(preset);
    const dome = new THREE.Mesh(new THREE.SphereGeometry(18, 32, 24), this.backdropMat);
    this.scene.add(dome);

    // Subtle Celestial Halo Ring behind RIN
    this.haloGroup = new THREE.Group();
    this.haloGroup.position.set(0, 1.32, -1.25);
    this.haloMatOuter = new THREE.MeshBasicMaterial({
      color: preset.ringColor,
      transparent: true,
      opacity: preset.ringOpacity,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const outerRing = new THREE.Mesh(new THREE.RingGeometry(0.92, 0.932, 96), this.haloMatOuter);
    this.haloGroup.add(outerRing);

    const dashedPoints: THREE.Vector3[] = [];
    for (let i = 0; i <= 96; i++) {
      const a = (i / 96) * Math.PI * 2;
      dashedPoints.push(new THREE.Vector3(Math.cos(a) * 0.81, Math.sin(a) * 0.81, 0));
    }
    const dashedGeo = new THREE.BufferGeometry().setFromPoints(dashedPoints);
    this.haloMatInner = new THREE.LineDashedMaterial({
      color: preset.ringColor,
      transparent: true,
      opacity: preset.ringOpacity * 0.85,
      dashSize: 0.075,
      gapSize: 0.055,
    });
    const innerLine = new THREE.Line(dashedGeo, this.haloMatInner);
    innerLine.computeLineDistances();
    this.haloGroup.add(innerLine);
    this.scene.add(this.haloGroup);

    // Ambient Floating Stardust Motes
    const moteCount = 90;
    const motePos = new Float32Array(moteCount * 3);
    for (let i = 0; i < moteCount; i++) {
      const radius = 1.4 + Math.random() * 4.2;
      const theta = Math.random() * Math.PI * 2;
      motePos[i * 3] = Math.cos(theta) * radius;
      motePos[i * 3 + 1] = 0.25 + Math.random() * 2.4;
      motePos[i * 3 + 2] = Math.sin(theta) * radius - 0.6;
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
    const moteTex = createStarMoteTexture();
    const moteMat = new THREE.PointsMaterial({
      color: 0xe6ecff,
      map: moteTex,
      size: 0.065,
      transparent: true,
      opacity: 0.62,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.motes = new THREE.Points(moteGeo, moteMat);
    this.scene.add(this.motes);

    // Soft Ground Contact Shadow
    const shadowTex = createContactShadowTexture();
    this.contactShadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1.15, 1.15),
      new THREE.MeshBasicMaterial({
        map: shadowTex,
        transparent: true,
        depthWrite: false,
      }),
    );
    this.contactShadow.rotation.x = -Math.PI / 2;
    this.contactShadow.position.y = 0.002;
    this.scene.add(this.contactShadow);

    // 3-Point Anime MToon Studio Lighting
    this.hemiLight = new THREE.HemisphereLight(
      preset.hemiSky,
      preset.hemiGround,
      preset.hemiIntensity,
    );
    this.scene.add(this.hemiLight);

    this.keyLight = new THREE.DirectionalLight(preset.keyColor, preset.keyIntensity);
    this.keyLight.position.set(...preset.keyPos);
    this.scene.add(this.keyLight);

    this.fillLight = new THREE.DirectionalLight(preset.fillColor, preset.fillIntensity);
    this.fillLight.position.set(...preset.fillPos);
    this.scene.add(this.fillLight);

    this.rimLight = new THREE.DirectionalLight(preset.rimColor, preset.rimIntensity);
    this.rimLight.position.set(...preset.rimPos);
    this.scene.add(this.rimLight);

    // Eye LookAt Target
    this.lookAtTarget = new THREE.Object3D();
    this.lookAtTarget.position.set(0, 1.48, 2.0);
    this.scene.add(this.lookAtTarget);

    this.heartTex = createHeartTexture();

    // Shared GLTFLoader with VRM + VRMAnimation plugins
    this.gltfLoader = new GLTFLoader();
    this.gltfLoader.register((parser) => new VRMLoaderPlugin(parser));
    this.gltfLoader.register((parser) => new VRMAnimationLoaderPlugin(parser));

    // Preload base mocap idle loop (.vrma) once and reuse across model switches!
    this.idleVrmaPromise = this.loadIdleVrma();

    // Pointer & Resize Listeners
    const dom = this.renderer.domElement;
    dom.addEventListener('pointermove', this.onPointerMove, { passive: true });
    dom.addEventListener('pointerdown', this.onPointerDown, { passive: true });
    dom.addEventListener('pointerup', this.onPointerUp, { passive: true });
    dom.addEventListener('dblclick', this.onDoubleClick);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);

    // Start render loop & load initial VRM model
    this.clock.start();
    this.animate();
    void this.setStyle(initialStyle);
  }

  private async loadIdleVrma(): Promise<VRMAnimation | null> {
    try {
      const gltf = await this.gltfLoader.loadAsync(IDLE_VRMA_URL);
      const list = gltf.userData?.vrmAnimations as VRMAnimation[] | undefined;
      return list?.[0] ?? null;
    } catch (err) {
      console.warn('[Vrm3DHaerinEngine] Optional idle_loop.vrma unavailable, using procedural idle:', err);
      return null;
    }
  }

  async setStyle(styleId: AvatarStyleId): Promise<void> {
    const meta = VRM_STYLES.find((s) => s.id === styleId) ?? VRM_STYLES[0];
    this.activeStyleId = meta.id as VrmStyleId;
    await this.loadVrmFromUrl(meta.assetUrl, meta.id);
    if (!this.disposed) {
      this.callbacks.onStyleChanged?.(meta);
    }
  }

  async loadCustomFile(file: File): Promise<void> {
    if (!/\.vrm$/i.test(file.name)) return;
    if (this.activeObjectUrl) {
      URL.revokeObjectURL(this.activeObjectUrl);
      this.activeObjectUrl = null;
    }
    const url = URL.createObjectURL(file);
    this.activeObjectUrl = url;
    await this.loadVrmFromUrl(url, 'custom');
    if (!this.disposed) {
      this.callbacks.onInteractionToast?.(`Model 3D custom dimuat: ${file.name}`);
    }
  }

  private async loadVrmFromUrl(url: string, tag: string): Promise<void> {
    const seq = ++this.loadSeq;
    this.callbacks.onLoadingChange?.(true);

    try {
      const gltf = await this.gltfLoader.loadAsync(url);
      if (this.disposed || seq !== this.loadSeq) {
        if (gltf.scene) VRMUtils.deepDispose(gltf.scene);
        return;
      }

      const vrm = gltf.userData.vrm as VRM | undefined;
      if (!vrm) {
        throw new Error(`Loaded glTF (${tag}) does not contain a valid VRM payload.`);
      }

      // GPU optimization & VRM 0.x orientation normalization (so ALL models face +Z toward camera!)
      VRMUtils.removeUnnecessaryVertices(gltf.scene);
      VRMUtils.combineSkeletons(gltf.scene);
      VRMUtils.combineMorphs(vrm);
      VRMUtils.rotateVRM0(vrm);

      // Prevent hair/outfit popping at close camera angles & enable crisp double-sided hair
      vrm.scene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          obj.frustumCulled = false;
        }
      });

      // Dispose previous VRM cleanly before swapping
      this.disposeCurrentVrm();

      this.vrm = vrm;
      this.scene.add(vrm.scene);

      // Measure actual head & body height so framing works on ANY VRM height (petite to tall!)
      vrm.scene.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(vrm.scene);
      if (Number.isFinite(box.min.y)) {
        vrm.scene.position.y -= box.min.y;
        vrm.scene.updateMatrixWorld(true);
      }
      const headNode = vrm.humanoid?.getNormalizedBoneNode(VRMHumanBoneName.Head);
      if (headNode) {
        headNode.getWorldPosition(this.tmpVec3);
        this.modelHeadY = this.tmpVec3.y;
      } else {
        this.modelHeadY = 1.46;
      }
      const postBox = new THREE.Box3().setFromObject(vrm.scene);
      this.modelCenterY = (postBox.min.y + postBox.max.y) * 0.5;
      this.haloGroup.position.y = this.modelHeadY - 0.1;

      // Wire VRM.lookAt to our smooth world-space gaze target
      if (vrm.lookAt) {
        vrm.lookAt.target = this.lookAtTarget;
        vrm.lookAt.autoUpdate = true;
      }

      // Layer 1: Bind smooth human mocap idle (.vrma) via AnimationMixer
      const vrma = await this.idleVrmaPromise;
      if (this.disposed || seq !== this.loadSeq) return;

      if (vrma) {
        const clip = createVRMAnimationClip(vrma, vrm);
        this.recenterAndSoftenIdleClip(clip, vrm);
        this.mixer = new THREE.AnimationMixer(vrm.scene);
        const action = this.mixer.clipAction(clip);
        action.setLoop(THREE.LoopRepeat, Infinity);
        action.timeScale = 0.82;
        action.play();
        // Prime first frame immediately so she NEVER flashes T-pose!
        this.mixer.update(0.016);
      } else {
        this.applyProceduralRestBaseline(vrm);
      }

      // Update VRM once with idle pose active, then measure exact posed head & height!
      vrm.update(0.016);
      vrm.scene.updateMatrixWorld(true);
      const posedBox = new THREE.Box3().setFromObject(vrm.scene);
      if (Number.isFinite(posedBox.min.y)) {
        vrm.scene.position.y -= posedBox.min.y;
        vrm.scene.updateMatrixWorld(true);
      }
      const finalBox = new THREE.Box3().setFromObject(vrm.scene);
      this.modelHeight = Math.max(1.25, finalBox.max.y - finalBox.min.y);
      this.modelCenterY = (finalBox.min.y + finalBox.max.y) * 0.5;
      const posedHead = vrm.humanoid?.getNormalizedBoneNode(VRMHumanBoneName.Head);
      if (posedHead) {
        posedHead.getWorldPosition(this.tmpVec3);
        this.modelHeadY = this.tmpVec3.y;
      }
      // Settle SpringBone physics cleanly at initial posed coordinates (zero first-frame hair snap)
      vrm.springBoneManager?.reset();
      this.haloGroup.position.y = this.modelHeadY - 0.14;
      this.setCameraPreset(this.cameraPreset, true);
    } catch (err) {
      console.error('[Vrm3DHaerinEngine] Failed to load VRM:', err);
      if (!this.disposed) {
        this.callbacks.onInteractionToast?.('Gagal memuat model 3D VRM — coba pilih style lain.');
      }
    } finally {
      if (!this.disposed && seq === this.loadSeq) {
        this.callbacks.onLoadingChange?.(false);
      }
    }
  }

  /**
   * Centers the mocap root translation horizontally on world X=0, Z=0 (preventing off-center
   * mobile framing!) and gently softens baked head/neck/hips yaw turns so RIN naturally faces
   * the user on video call while keeping 100% organic human breathing & weight shift.
   */
  private recenterAndSoftenIdleClip(clip: THREE.AnimationClip, vrm: VRM): void {
    const headName = vrm.humanoid?.getNormalizedBoneNode(VRMHumanBoneName.Head)?.name;
    const neckName = vrm.humanoid?.getNormalizedBoneNode(VRMHumanBoneName.Neck)?.name;
    const hipsName = vrm.humanoid?.getNormalizedBoneNode(VRMHumanBoneName.Hips)?.name;
    const spineName = vrm.humanoid?.getNormalizedBoneNode(VRMHumanBoneName.Spine)?.name;
    const identity = new THREE.Quaternion();
    const q = new THREE.Quaternion();

    for (const track of clip.tracks) {
      if (track.name.endsWith('.position')) {
        const vals = track.values;
        const count = vals.length / 3;
        if (count <= 0) continue;
        let meanX = 0;
        let meanZ = 0;
        for (let i = 0; i < count; i++) {
          meanX += vals[i * 3];
          meanZ += vals[i * 3 + 2];
        }
        meanX /= count;
        meanZ /= count;
        for (let i = 0; i < count; i++) {
          // Dead-center horizontally, retaining a subtle 35% natural human sway
          vals[i * 3] = (vals[i * 3] - meanX) * 0.35;
          vals[i * 3 + 2] = (vals[i * 3 + 2] - meanZ) * 0.35;
        }
      } else if (track.name.endsWith('.quaternion')) {
        const targetNode = track.name.slice(0, track.name.lastIndexOf('.'));
        let softenTowardFront = 0;
        if (targetNode === headName) softenTowardFront = 0.78;
        else if (targetNode === neckName) softenTowardFront = 0.72;
        else if (targetNode === hipsName) softenTowardFront = 0.55;
        else if (targetNode === spineName) softenTowardFront = 0.45;

        if (softenTowardFront > 0) {
          const vals = track.values;
          const count = vals.length / 4;
          for (let i = 0; i < count; i++) {
            q.set(vals[i * 4], vals[i * 4 + 1], vals[i * 4 + 2], vals[i * 4 + 3]).normalize();
            q.slerp(identity, softenTowardFront);
            vals[i * 4] = q.x;
            vals[i * 4 + 1] = q.y;
            vals[i * 4 + 2] = q.z;
            vals[i * 4 + 3] = q.w;
          }
        }
      }
    }
  }

  private disposeCurrentVrm(): void {
    if (this.mixer) {
      this.mixer.stopAllAction();
      this.mixer = null;
    }
    if (this.vrm) {
      this.scene.remove(this.vrm.scene);
      VRMUtils.deepDispose(this.vrm.scene);
      this.vrm = null;
    }
  }

  setLightMode(mode: StudioLightMode): void {
    const p = LIGHT_PRESETS[mode];
    this.backdropMat.uniforms.uTop.value.set(p.bgTop);
    this.backdropMat.uniforms.uMid.value.set(p.bgMid);
    this.backdropMat.uniforms.uBot.value.set(p.bgBot);
    this.keyLight.color.setHex(p.keyColor);
    this.keyLight.intensity = p.keyIntensity;
    this.keyLight.position.set(...p.keyPos);
    this.fillLight.color.setHex(p.fillColor);
    this.fillLight.intensity = p.fillIntensity;
    this.fillLight.position.set(...p.fillPos);
    this.rimLight.color.setHex(p.rimColor);
    this.rimLight.intensity = p.rimIntensity;
    this.rimLight.position.set(...p.rimPos);
    this.hemiLight.color.setHex(p.hemiSky);
    this.hemiLight.groundColor.setHex(p.hemiGround);
    this.hemiLight.intensity = p.hemiIntensity;
    this.haloMatOuter.color.setHex(p.ringColor);
    this.haloMatOuter.opacity = p.ringOpacity;
    this.haloMatInner.color.setHex(p.ringColor);
    this.haloMatInner.opacity = p.ringOpacity * 0.85;
    this.renderer.toneMappingExposure = p.exposure;
  }

  setEmotion(emotion: AvatarEmotion): void {
    this.emotion = emotion;
  }

  setThinking(thinking: boolean): void {
    this.isThinking = thinking;
  }

  setListening(listening: boolean): void {
    this.isListening = listening;
  }

  triggerAnimation(anim: AvatarAnimation): void {
    if (anim === 'idle') return;
    const durationMap: Record<AvatarAnimation, number> = {
      idle: 0.6,
      wave: 2.0,
      nod: 1.25,
      shake_head: 1.4,
      tilt: 1.65,
      lean_in: 1.5,
      clap: 1.8,
    };
    this.activeReaction = {
      kind: anim,
      start: this.elapsed,
      duration: durationMap[anim] ?? 1.4,
    };
  }

  setCameraPreset(preset: CameraPreset, immediate = false): void {
    this.cameraPreset = preset;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    const aspect = w / h;
    const isPortraitViewport = aspect < 0.78;
    const isCompactViewport = aspect < 1.05;
    const halfFovRad = THREE.MathUtils.degToRad(this.camera.fov * 0.5);
    const tanHalfV = Math.tan(halfFovRad);

    // Exact aspect-aware framing calibrated for Galaxy S22 Ultra (360×780 / 384×824), Tablet, & Desktop
    const headY = this.modelHeadY;
    const centerY = this.modelCenterY;

    if (preset === 'closeup') {
      const dist = isPortraitViewport ? 1.18 : isCompactViewport ? 1.02 : 0.92;
      this.camGoalTarget.set(0, headY + 0.03, 0);
      this.camGoalPos.set(0, headY + 0.05, dist);
    } else if (preset === 'orbit') {
      // Full-body head-to-toe framing with comfortable top/bottom HUD breathing room
      const desiredVerticalSpan = this.modelHeight * (isPortraitViewport ? 1.32 : 1.24);
      const dist = Math.min(5.0, Math.max(3.45, (desiredVerticalSpan * 0.5) / tanHalfV));
      this.camGoalTarget.set(0, centerY + 0.02, 0);
      this.camGoalPos.set(0, centerY + 0.08, dist);
    } else {
      // Video-call portrait bust framing: hair crown + face + shoulders + upper torso centered!
      const dist = isPortraitViewport ? 1.78 : isCompactViewport ? 1.52 : 1.36;
      const targetY = isPortraitViewport ? headY - 0.1 : headY - 0.08;
      this.camGoalTarget.set(0, targetY, 0);
      this.camGoalPos.set(0, targetY + 0.04, dist);
    }

    if (immediate) {
      this.camera.position.copy(this.camGoalPos);
      this.controls.target.copy(this.camGoalTarget);
      this.controls.update();
      this.camLerpActive = false;
    } else {
      this.camLerpActive = true;
    }
  }

  resetCamera(): void {
    this.setCameraPreset(this.cameraPreset, false);
  }

  private handleResize(): void {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    if (!this.camLerpActive) {
      this.setCameraPreset(this.cameraPreset, false);
    }
  }

  private onPointerMove = (e: PointerEvent): void => {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
    this.pointerNdc.set(THREE.MathUtils.clamp(nx, -1, 1), THREE.MathUtils.clamp(ny, -1, 1));
  };

  private onPointerDown = (e: PointerEvent): void => {
    this.pointerDownPos = { x: e.clientX, y: e.clientY, time: performance.now() };
  };

  private onPointerUp = (e: PointerEvent): void => {
    const dx = e.clientX - this.pointerDownPos.x;
    const dy = e.clientY - this.pointerDownPos.y;
    const dt = performance.now() - this.pointerDownPos.time;
    // Distinguish quick tap/click from 360° orbit drag
    if (Math.hypot(dx, dy) > 8 || dt > 320 || !this.vrm) return;

    const rect = this.renderer.domElement.getBoundingClientRect();
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
    this.raycaster.setFromCamera(new THREE.Vector2(nx, ny), this.camera);
    const hits = this.raycaster.intersectObject(this.vrm.scene, true);
    if (hits.length === 0) return;

    const hitPoint = hits[0].point;
    const headThreshold = this.modelHeadY - 0.14;
    if (hitPoint.y >= headThreshold) {
      // Headpat interaction!
      this.activeReaction = { kind: 'headpat', start: this.elapsed, duration: 2.2 };
      this.spawnHearts(hitPoint);
      const lines = [
        'Ehehe~ makasih ya, bikin semangat lanjut fokus!',
        'Hehe~ jangan cuma headpat, tugas kita beresin juga ya!',
        'Makasih~ aku siap bantu kapan aja.',
      ];
      const msg = lines[Math.floor(Math.random() * lines.length)];
      this.callbacks.onInteractionToast?.(msg);
    } else {
      // Friendly wave / nod interaction when tapping torso
      this.triggerAnimation('wave');
      this.callbacks.onInteractionToast?.('Hai~ aku di sini, tinggal ngobrol aja.');
    }
  };

  private onDoubleClick = (): void => {
    this.setCameraPreset(this.cameraPreset, false);
    this.callbacks.onInteractionToast?.('Kamera 3D di-reset ke posisi default');
  };

  private spawnHearts(origin: THREE.Vector3): void {
    for (let i = 0; i < 6; i++) {
      const mat = new THREE.SpriteMaterial({
        map: this.heartTex,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
      });
      const sprite = new THREE.Sprite(mat);
      const size = 0.055 + Math.random() * 0.035;
      sprite.scale.set(size, size, 1);
      sprite.position.set(
        origin.x + (Math.random() - 0.5) * 0.24,
        origin.y + 0.04 + Math.random() * 0.08,
        origin.z + 0.08 + Math.random() * 0.08,
      );
      this.scene.add(sprite);
      this.hearts.push({
        sprite,
        vx: (Math.random() - 0.5) * 0.18,
        vy: 0.26 + Math.random() * 0.16,
        vz: (Math.random() - 0.5) * 0.08,
        life: 0,
        maxLife: 1.2 + Math.random() * 0.5,
      });
    }
  }

  /**
   * Applies an additive bone rotation specified in canonical VRM 1.0 normalized coordinates
   * (+Z outward/up for LeftUpperArm, -Z outward/up for RightUpperArm, +X pitch forward, +Y yaw left),
   * automatically converting X/Z sign for VRM 0.x models identically to @pixiv/three-vrm-animation.
   */
  private applyAdditiveBone(
    vrm: VRM,
    bone: VRMHumanBoneName,
    rx: number,
    ry: number,
    rz: number,
  ): void {
    if (rx === 0 && ry === 0 && rz === 0) return;
    const node = vrm.humanoid?.getNormalizedBoneNode(bone);
    if (!node) return;
    const s = vrm.meta?.metaVersion === '0' ? -1 : 1;
    this.tmpEuler.set(rx * s, ry, rz * s, 'XYZ');
    this.tmpQuat.setFromEuler(this.tmpEuler);
    node.quaternion.multiply(this.tmpQuat);
  }

  /** Safe relaxed standing rest baseline if .vrma mocap hasn't loaded. */
  private applyProceduralRestBaseline(vrm: VRM): void {
    const s = vrm.meta?.metaVersion === '0' ? -1 : 1;
    const setBone = (bone: VRMHumanBoneName, rx: number, ry: number, rz: number) => {
      const node = vrm.humanoid?.getNormalizedBoneNode(bone);
      if (node) node.rotation.set(rx * s, ry, rz * s);
    };
    const breath = Math.sin(this.elapsed * 1.45);
    const sway = Math.sin(this.elapsed * 0.65);

    setBone(VRMHumanBoneName.Hips, 0, sway * 0.025, sway * 0.012);
    setBone(VRMHumanBoneName.Spine, breath * 0.014, 0, -sway * 0.01);
    setBone(VRMHumanBoneName.Chest, breath * 0.018, 0, 0);
    setBone(VRMHumanBoneName.LeftShoulder, 0, 0, -0.04 - breath * 0.012);
    setBone(VRMHumanBoneName.RightShoulder, 0, 0, 0.04 + breath * 0.012);
    // Lower arms smoothly out of T-pose into natural relaxed posture
    setBone(VRMHumanBoneName.LeftUpperArm, 0.08, 0.06, -1.24 - breath * 0.015);
    setBone(VRMHumanBoneName.RightUpperArm, 0.08, -0.06, 1.24 + breath * 0.015);
    setBone(VRMHumanBoneName.LeftLowerArm, 0.04, 0.16, -0.08);
    setBone(VRMHumanBoneName.RightLowerArm, 0.04, -0.16, 0.08);
    setBone(VRMHumanBoneName.LeftHand, 0, 0, -0.06);
    setBone(VRMHumanBoneName.RightHand, 0, 0, 0.06);
  }

  private applyRelaxedFingerCurl(vrm: VRM, extraOpen = 0): void {
    const s = vrm.meta?.metaVersion === '0' ? -1 : 1;
    const curl = THREE.MathUtils.clamp(0.18 - extraOpen * 0.14, 0.03, 0.28);
    const leftFingers: VRMHumanBoneName[] = [
      VRMHumanBoneName.LeftIndexProximal,
      VRMHumanBoneName.LeftMiddleProximal,
      VRMHumanBoneName.LeftRingProximal,
      VRMHumanBoneName.LeftLittleProximal,
    ];
    const rightFingers: VRMHumanBoneName[] = [
      VRMHumanBoneName.RightIndexProximal,
      VRMHumanBoneName.RightMiddleProximal,
      VRMHumanBoneName.RightRingProximal,
      VRMHumanBoneName.RightLittleProximal,
    ];
    for (const f of leftFingers) {
      const n = vrm.humanoid?.getNormalizedBoneNode(f);
      if (n) n.rotation.set(0, 0, -curl * s);
    }
    for (const f of rightFingers) {
      const n = vrm.humanoid?.getNormalizedBoneNode(f);
      if (n) n.rotation.set(0, 0, curl * s);
    }
  }

  private updateFrame(dt: number): void {
    this.elapsed += dt;
    const t = this.elapsed;

    // Gentle celestial studio ring & stardust motion
    this.haloGroup.rotation.z = Math.sin(t * 0.22) * 0.08;
    this.motes.rotation.y = t * 0.018;

    // Smooth camera preset transition (stops immediately if user drags 360° orbit!)
    if (this.camLerpActive) {
      const alpha = 1 - Math.exp(-5.8 * dt);
      this.camera.position.lerp(this.camGoalPos, alpha);
      this.controls.target.lerp(this.camGoalTarget, alpha);
      if (
        this.camera.position.distanceTo(this.camGoalPos) < 0.004 &&
        this.controls.target.distanceTo(this.camGoalTarget) < 0.004
      ) {
        this.camera.position.copy(this.camGoalPos);
        this.controls.target.copy(this.camGoalTarget);
        this.camLerpActive = false;
      }
    }
    this.controls.update();

    // Floating heart particles update
    for (let i = this.hearts.length - 1; i >= 0; i--) {
      const h = this.hearts[i];
      h.life += dt;
      if (h.life >= h.maxLife) {
        this.scene.remove(h.sprite);
        h.sprite.material.dispose();
        this.hearts.splice(i, 1);
      } else {
        h.sprite.position.x += h.vx * dt;
        h.sprite.position.y += h.vy * dt;
        h.sprite.position.z += h.vz * dt;
        const progress = h.life / h.maxLife;
        h.sprite.material.opacity = Math.sin(progress * Math.PI) * 0.92;
      }
    }

    const vrm = this.vrm;
    if (!vrm) return;

    // Sample live 60 FPS voice energy & 5 vowel formants
    const lip = this.sampleLipSync();
    const speakingEnergyTarget = lip.isSpeaking ? Math.min(1, lip.openness * 1.25 + 0.15) : 0;
    this.smoothSpeakEnergy = damp(this.smoothSpeakEnergy, speakingEnergyTarget, 8.5, dt);
    if (this.smoothSpeakEnergy > 0.06) {
      this.speakPhase += dt * (2.6 + this.smoothSpeakEnergy * 2.1);
      if (t >= this.nextGestureSwitchTime) {
        this.gestureHandSide = Math.random() > 0.45 ? -this.gestureHandSide : this.gestureHandSide;
        this.nextGestureSwitchTime = t + 2.4 + Math.random() * 2.4;
      }
    }

    // ─── LAYER 1: Base Human Mocap Idle (.vrma) ────────────────────────────
    if (this.mixer) {
      this.mixer.update(dt);
    } else {
      this.applyProceduralRestBaseline(vrm);
    }

    // ─── LAYER 2: Additive Conversational Gestures & Emotional Presence ────
    const breathCycle = Math.sin(t * 1.55);
    // Subtle autonomous breathing lift in chest & shoulders + outward arm clearance (zero skirt clip!)
    // Specified in canonical VRM 1.0 coordinates (+Z lifts left arm outward, -Z lifts right arm outward)
    this.applyAdditiveBone(vrm, VRMHumanBoneName.Chest, breathCycle * 0.016, 0, 0);
    this.applyAdditiveBone(vrm, VRMHumanBoneName.LeftShoulder, 0, 0, breathCycle * 0.012);
    this.applyAdditiveBone(vrm, VRMHumanBoneName.RightShoulder, 0, 0, -breathCycle * 0.012);
    this.applyAdditiveBone(vrm, VRMHumanBoneName.LeftUpperArm, -0.02, 0, 0.14);
    this.applyAdditiveBone(vrm, VRMHumanBoneName.RightUpperArm, -0.02, 0, -0.14);
    this.applyAdditiveBone(vrm, VRMHumanBoneName.LeftLowerArm, -0.03, 0.04, 0.03);
    this.applyAdditiveBone(vrm, VRMHumanBoneName.RightLowerArm, -0.03, -0.04, -0.03);

    // Attentive listening forward lean & warm nods
    if (this.isListening && !lip.isSpeaking) {
      const listenNod = Math.max(0, Math.sin(t * 1.7)) * 0.045;
      this.applyAdditiveBone(vrm, VRMHumanBoneName.Spine, 0.045, 0, 0);
      this.applyAdditiveBone(vrm, VRMHumanBoneName.Head, listenNod, 0, Math.sin(t * 0.7) * 0.035);
    }

    // Contemplative thinking posture
    if (this.isThinking) {
      this.applyAdditiveBone(vrm, VRMHumanBoneName.Head, -0.06, 0.09, -0.075);
      this.applyAdditiveBone(vrm, VRMHumanBoneName.Neck, -0.03, 0.05, -0.03);
      this.applyAdditiveBone(vrm, VRMHumanBoneName.RightUpperArm, -0.22, -0.18, -0.12);
      this.applyAdditiveBone(vrm, VRMHumanBoneName.RightLowerArm, -0.35, -0.3, 0);
    }

    // Audio-driven conversational hand/arm/head emphasis while RIN speaks!
    if (this.smoothSpeakEnergy > 0.03) {
      const e = this.smoothSpeakEnergy;
      const g1 = Math.sin(this.speakPhase) * e;
      const g2 = Math.cos(this.speakPhase * 0.72) * e;
      const emph = (0.5 + 0.5 * Math.sin(this.speakPhase * 0.55)) * e;

      // Natural conversational chest & speaking nods
      this.applyAdditiveBone(vrm, VRMHumanBoneName.Chest, 0.03 * e, g2 * 0.03, g1 * 0.018);
      this.applyAdditiveBone(
        vrm,
        VRMHumanBoneName.Head,
        Math.sin(this.speakPhase * 1.65) * 0.042 * e,
        g2 * 0.045,
        g1 * 0.035,
      );

      // Asymmetric dominant hand conversational phrasing (left or right hand softly lifts!)
      if (this.gestureHandSide >= 0) {
        this.applyAdditiveBone(
          vrm,
          VRMHumanBoneName.RightUpperArm,
          -0.28 * emph,
          -0.14 * emph,
          -0.14 * emph + g1 * 0.06,
        );
        this.applyAdditiveBone(
          vrm,
          VRMHumanBoneName.RightLowerArm,
          -0.46 * emph,
          -0.28 * emph,
          -0.08 * g1,
        );
        this.applyAdditiveBone(vrm, VRMHumanBoneName.RightHand, g2 * 0.14, 0, g1 * 0.12);
        // Subtle counter-balance on left arm
        this.applyAdditiveBone(vrm, VRMHumanBoneName.LeftUpperArm, -0.09 * emph, 0.05 * emph, 0.05 * emph);
        this.applyAdditiveBone(vrm, VRMHumanBoneName.LeftLowerArm, -0.16 * emph, 0.1 * emph, 0);
      } else {
        this.applyAdditiveBone(
          vrm,
          VRMHumanBoneName.LeftUpperArm,
          -0.28 * emph,
          0.14 * emph,
          0.14 * emph - g1 * 0.06,
        );
        this.applyAdditiveBone(
          vrm,
          VRMHumanBoneName.LeftLowerArm,
          -0.46 * emph,
          0.28 * emph,
          0.08 * g1,
        );
        this.applyAdditiveBone(vrm, VRMHumanBoneName.LeftHand, g2 * 0.14, 0, -g1 * 0.12);
        this.applyAdditiveBone(vrm, VRMHumanBoneName.RightUpperArm, -0.09 * emph, -0.05 * emph, -0.05 * emph);
        this.applyAdditiveBone(vrm, VRMHumanBoneName.RightLowerArm, -0.16 * emph, -0.1 * emph, 0);
      }
    }

    // One-shot triggered gestures (wave, nod, shake_head, tilt, lean_in, clap, headpat)
    let headpatActive = 0;
    if (this.activeReaction) {
      const p = (t - this.activeReaction.start) / this.activeReaction.duration;
      if (p >= 1) {
        this.activeReaction = null;
      } else {
        // Smooth quintic envelope (silky attack & gentle release)
        const env = Math.sin(p * Math.PI);
        const smoothEnv = env * env * (3 - 2 * env);

        switch (this.activeReaction.kind) {
          case 'wave': {
            const waveOsc = Math.sin(p * Math.PI * 5.0);
            this.applyAdditiveBone(vrm, VRMHumanBoneName.RightShoulder, 0, 0, -0.16 * smoothEnv);
            this.applyAdditiveBone(vrm, VRMHumanBoneName.RightUpperArm, -0.42 * smoothEnv, -0.25 * smoothEnv, -1.12 * smoothEnv);
            this.applyAdditiveBone(vrm, VRMHumanBoneName.RightLowerArm, -0.68 * smoothEnv, -0.35 * smoothEnv, -0.22 * waveOsc * smoothEnv);
            this.applyAdditiveBone(vrm, VRMHumanBoneName.RightHand, 0, 0, -0.28 * waveOsc * smoothEnv);
            this.applyAdditiveBone(vrm, VRMHumanBoneName.Head, -0.04 * smoothEnv, -0.06 * smoothEnv, -0.08 * smoothEnv);
            break;
          }
          case 'nod': {
            const nod = Math.sin(p * Math.PI * 3.0) * 0.15 * smoothEnv;
            this.applyAdditiveBone(vrm, VRMHumanBoneName.Head, nod, 0, 0);
            this.applyAdditiveBone(vrm, VRMHumanBoneName.Neck, nod * 0.45, 0, 0);
            break;
          }
          case 'shake_head': {
            const shake = Math.sin(p * Math.PI * 4.0) * 0.18 * smoothEnv;
            this.applyAdditiveBone(vrm, VRMHumanBoneName.Head, 0.02 * smoothEnv, shake, -shake * 0.18);
            this.applyAdditiveBone(vrm, VRMHumanBoneName.Neck, 0, shake * 0.42, 0);
            break;
          }
          case 'tilt': {
            this.applyAdditiveBone(vrm, VRMHumanBoneName.Head, -0.03 * smoothEnv, 0.06 * smoothEnv, 0.16 * smoothEnv);
            this.applyAdditiveBone(vrm, VRMHumanBoneName.Neck, 0, 0.03 * smoothEnv, 0.07 * smoothEnv);
            break;
          }
          case 'lean_in': {
            this.applyAdditiveBone(vrm, VRMHumanBoneName.Spine, 0.12 * smoothEnv, 0, 0);
            this.applyAdditiveBone(vrm, VRMHumanBoneName.Head, -0.08 * smoothEnv, 0, 0.04 * smoothEnv);
            break;
          }
          case 'clap': {
            const clapOsc = Math.abs(Math.sin(p * Math.PI * 5.0));
            this.applyAdditiveBone(vrm, VRMHumanBoneName.LeftUpperArm, -0.42 * smoothEnv, 0.36 * smoothEnv, 0.25 * smoothEnv);
            this.applyAdditiveBone(vrm, VRMHumanBoneName.LeftLowerArm, -0.65 * smoothEnv, 0.58 * smoothEnv - clapOsc * 0.14, 0);
            this.applyAdditiveBone(vrm, VRMHumanBoneName.RightUpperArm, -0.42 * smoothEnv, -0.36 * smoothEnv, -0.25 * smoothEnv);
            this.applyAdditiveBone(vrm, VRMHumanBoneName.RightLowerArm, -0.65 * smoothEnv, -0.58 * smoothEnv + clapOsc * 0.14, 0);
            this.applyAdditiveBone(vrm, VRMHumanBoneName.Head, Math.sin(p * Math.PI * 3) * 0.05 * smoothEnv, 0, 0.06 * smoothEnv);
            break;
          }
          case 'headpat': {
            headpatActive = smoothEnv;
            const nuzzle = Math.sin(p * Math.PI * 2.5) * 0.08 * smoothEnv;
            this.applyAdditiveBone(vrm, VRMHumanBoneName.Head, 0.09 * smoothEnv, nuzzle, 0.11 * smoothEnv);
            this.applyAdditiveBone(vrm, VRMHumanBoneName.Neck, 0.04 * smoothEnv, nuzzle * 0.4, 0.04 * smoothEnv);
            this.applyAdditiveBone(vrm, VRMHumanBoneName.LeftShoulder, 0, 0, 0.06 * smoothEnv);
            this.applyAdditiveBone(vrm, VRMHumanBoneName.RightShoulder, 0, 0, -0.06 * smoothEnv);
            break;
          }
        }
      }
    }

    this.applyRelaxedFingerCurl(vrm, this.smoothSpeakEnergy * 0.65);

    // ─── LAYER 3: Procedural Gaze, Micro-Saccades, Blink, Expressions, 5-Vowel Lip-Sync ──
    if (t >= this.nextSaccadeAt) {
      if (this.isThinking) {
        this.saccadeGoalX = 0.28 + Math.random() * 0.18;
        this.saccadeGoalY = 0.18 + Math.random() * 0.12;
      } else {
        this.saccadeGoalX = (Math.random() - 0.5) * 0.16;
        this.saccadeGoalY = (Math.random() - 0.5) * 0.1;
      }
      this.nextSaccadeAt = t + 2.0 + Math.random() * 2.6;
    }
    this.saccadeX = damp(this.saccadeX, this.saccadeGoalX, 6.5, dt);
    this.saccadeY = damp(this.saccadeY, this.saccadeGoalY, 6.5, dt);

    this.smoothPointerX = damp(this.smoothPointerX, this.pointerNdc.x, 4.2, dt);
    this.smoothPointerY = damp(this.smoothPointerY, this.pointerNdc.y, 4.2, dt);

    const gazeYaw = THREE.MathUtils.clamp(this.smoothPointerX * 0.24 + this.saccadeX * 0.35, -0.34, 0.34);
    const gazePitch = THREE.MathUtils.clamp(-this.smoothPointerY * 0.14 - this.saccadeY * 0.28, -0.22, 0.22);

    // Split head (60%) + neck (40%) for silky natural human look-tracking!
    this.applyAdditiveBone(vrm, VRMHumanBoneName.Head, gazePitch * 0.6, gazeYaw * 0.6, gazeYaw * 0.08);
    this.applyAdditiveBone(vrm, VRMHumanBoneName.Neck, gazePitch * 0.4, gazeYaw * 0.4, gazeYaw * 0.05);

    // Keep VRM.lookAt tracking near camera + subtle pointer & micro-saccade offset
    this.tmpVec3.copy(this.camera.position);
    this.tmpVec3B.set(
      this.smoothPointerX * 0.55 + this.saccadeX * 0.65,
      this.smoothPointerY * 0.38 + this.saccadeY * 0.45,
      0,
    );
    this.tmpVec3B.applyQuaternion(this.camera.quaternion);
    this.lookAtTarget.position.copy(this.tmpVec3).add(this.tmpVec3B);

    // Organic Single & Double Blink
    if (this.blinkPhase > 0) {
      this.blinkPhase += dt * 7.8;
      if (this.blinkPhase >= Math.PI) {
        this.blinkPhase = 0;
        this.blinkValue = 0;
        if (this.doubleBlinkQueued) {
          this.doubleBlinkQueued = false;
          this.nextBlinkAt = t + 0.16;
        } else {
          this.nextBlinkAt = t + 2.3 + Math.random() * 3.4;
        }
      } else {
        this.blinkValue = Math.sin(this.blinkPhase);
      }
    } else if (t >= this.nextBlinkAt) {
      this.blinkPhase = 0.001;
      this.doubleBlinkQueued = Math.random() < 0.22;
    }

    // Smooth Emotional Expression Blending
    this.headpatBlush = damp(this.headpatBlush, headpatActive, 8, dt);
    const baseBlend = EMOTION_BLENDS[this.isThinking ? 'thinking' : this.emotion] ?? EMOTION_BLENDS.warm;

    const targetHappy = Math.min(1, baseBlend.happy + this.headpatBlush * 0.72);
    const targetRelaxed = Math.min(1, baseBlend.relaxed + this.headpatBlush * 0.2);
    const targetAngry = this.headpatBlush > 0.15 ? 0 : baseBlend.angry;
    const targetSad = this.headpatBlush > 0.15 ? 0 : baseBlend.sad;
    const targetSurprised = this.headpatBlush > 0.15 ? 0 : baseBlend.surprised;

    this.exprWeights.happy = damp(this.exprWeights.happy, targetHappy, 6.2, dt);
    this.exprWeights.relaxed = damp(this.exprWeights.relaxed, targetRelaxed, 6.2, dt);
    this.exprWeights.angry = damp(this.exprWeights.angry, targetAngry, 6.2, dt);
    this.exprWeights.sad = damp(this.exprWeights.sad, targetSad, 6.2, dt);
    this.exprWeights.surprised = damp(this.exprWeights.surprised, targetSurprised, 8.5, dt);

    // Real-time 60 FPS 5-Vowel Lip-Sync (snappy attack, silky decay, zero jaw clipping!)
    const scaleLip = 0.68;
    const targetAa = Math.min(0.82, lip.aa * scaleLip);
    const targetIh = Math.min(0.55, lip.ih * scaleLip * 0.78);
    const targetOu = Math.min(0.62, lip.ou * scaleLip * 0.85);
    const targetEe = Math.min(0.52, lip.ee * scaleLip * 0.72);
    const targetOh = Math.min(0.68, lip.oh * scaleLip * 0.88);

    const lipLambda = lip.isSpeaking ? 22 : 14;
    this.lipWeights.aa = damp(this.lipWeights.aa, targetAa, lipLambda, dt);
    this.lipWeights.ih = damp(this.lipWeights.ih, targetIh, lipLambda, dt);
    this.lipWeights.ou = damp(this.lipWeights.ou, targetOu, lipLambda, dt);
    this.lipWeights.ee = damp(this.lipWeights.ee, targetEe, lipLambda, dt);
    this.lipWeights.oh = damp(this.lipWeights.oh, targetOh, lipLambda, dt);

    // Suppress eyelid blink gently when happy-eye smile is already closing the eyes
    const effectiveBlink = this.blinkValue * Math.max(0.1, 1 - this.exprWeights.happy * 0.85);

    const em = vrm.expressionManager;
    if (em) {
      em.setValue(VRMExpressionPresetName.Happy, this.exprWeights.happy);
      em.setValue(VRMExpressionPresetName.Relaxed, this.exprWeights.relaxed);
      em.setValue(VRMExpressionPresetName.Angry, this.exprWeights.angry);
      em.setValue(VRMExpressionPresetName.Sad, this.exprWeights.sad);
      em.setValue(VRMExpressionPresetName.Surprised, this.exprWeights.surprised);
      em.setValue(VRMExpressionPresetName.Blink, effectiveBlink);

      // Avoid double-stretching mouth when happy + vowel are active together
      const mouthCalm = 1 - this.exprWeights.happy * 0.18;
      em.setValue(VRMExpressionPresetName.Aa, this.lipWeights.aa * mouthCalm);
      em.setValue(VRMExpressionPresetName.Ih, this.lipWeights.ih * mouthCalm);
      em.setValue(VRMExpressionPresetName.Ou, this.lipWeights.ou * mouthCalm);
      em.setValue(VRMExpressionPresetName.Ee, this.lipWeights.ee * mouthCalm);
      em.setValue(VRMExpressionPresetName.Oh, this.lipWeights.oh * mouthCalm);
    }

    // Commit normalized humanoid pose, expressions, LookAt, and SpringBone hair/cloth physics!
    vrm.update(dt);
  }

  private animate = (): void => {
    if (this.disposed) return;
    this.rafId = window.requestAnimationFrame(this.animate);
    const dt = Math.min(this.clock.getDelta(), 0.05);
    this.updateFrame(dt);
    this.renderer.render(this.scene, this.camera);
  };

  getActiveStyleMeta() {
    return getStyleMeta(this.activeStyleId);
  }

  dispose(): void {
    this.disposed = true;
    if (this.rafId) window.cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();

    const dom = this.renderer.domElement;
    dom.removeEventListener('pointermove', this.onPointerMove);
    dom.removeEventListener('pointerdown', this.onPointerDown);
    dom.removeEventListener('pointerup', this.onPointerUp);
    dom.removeEventListener('dblclick', this.onDoubleClick);

    this.controls.dispose();
    this.disposeCurrentVrm();

    if (this.activeObjectUrl) {
      URL.revokeObjectURL(this.activeObjectUrl);
      this.activeObjectUrl = null;
    }
    for (const h of this.hearts) {
      this.scene.remove(h.sprite);
      h.sprite.material.dispose();
    }
    this.hearts = [];
    this.heartTex.dispose();
    this.backdropMat.dispose();
    this.haloMatOuter.dispose();
    this.haloMatInner.dispose();
    (this.contactShadow.material as THREE.MeshBasicMaterial).map?.dispose();
    (this.contactShadow.material as THREE.Material).dispose();
    this.contactShadow.geometry.dispose();
    this.motes.geometry.dispose();
    (this.motes.material as THREE.PointsMaterial).map?.dispose();
    (this.motes.material as THREE.Material).dispose();

    this.renderer.dispose();
    if (dom.parentElement === this.container) {
      this.container.removeChild(dom);
    }
  }
}
