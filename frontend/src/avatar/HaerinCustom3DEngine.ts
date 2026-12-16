import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type {
  AvatarAnimation,
  AvatarEmotion,
  CameraPreset,
  LipSyncFrame,
} from '../types/assistant';

export type HaerinStyleId = 'haerin_360';

export type StudioLightMode = 'morning' | 'golden' | 'twilight' | 'moonlit';

export const STUDIO_LIGHT_MODES: Array<{
  id: StudioLightMode;
  label: string;
}> = [
  { id: 'morning', label: 'Morning Sun' },
  { id: 'golden', label: 'Golden Hour' },
  { id: 'twilight', label: 'Twilight' },
  { id: 'moonlit', label: 'Moonlit' },
];

export type InteractivePoseId =
  | 'greeting'
  | 'peace'
  | 'model'
  | 'spin'
  | 'dance'
  | 'shoot'
  | 'headpat';

export interface HaerinStyleMeta {
  id: HaerinStyleId;
  name: string;
  subtitle: string;
  rigUrl: string;
  thumbUrl: string;
  accent: string;
}

export const HAERIN_STYLES: HaerinStyleMeta[] = [
  {
    id: 'haerin_360',
    name: 'Haerin Conservatory 360',
    subtitle: 'Smooth 60 FPS 360° Turntable · Floral Conservatory · GLB Ready',
    rigUrl: '/live2d/haerin_360/rig.json?v=hsym3',
    thumbUrl: '/live2d/haerin_360/thumb.jpg?v=hsym1',
    accent: '#f472b6',
  },
];

export const INTERACTIVE_POSES: Array<{
  id: InteractivePoseId;
  label: string;
}> = [
  { id: 'greeting', label: 'Greet' },
  { id: 'peace', label: 'Happy' },
  { id: 'headpat', label: 'Headpat' },
  { id: 'model', label: 'Charm' },
  { id: 'shoot', label: 'Wink' },
  { id: 'spin', label: '360° Spin' },
  { id: 'dance', label: 'Dance' },
];

interface EyeLandmark {
  u: number;
  v: number;
  rx: number;
  ry: number;
}

/** Measured eyelid contours of a rig image (image uv, v down) for the real sliding-lid blink. */
interface LidRig {
  /** outer corner (u, v), inner corner (u, v) */
  eyeL: [number, number, number, number];
  eyeR: [number, number, number, number];
  /** lid edge profile (A, B, C, p): edge = base -/+ (A + B s + C s^2) * (4 t (1 - t))^p, s = t - 0.5, in v units */
  upper: [number, number, number, number];
  lower: [number, number, number, number];
  /** painted upper liner thickness, the happy (^ ^) arc lift and how far past the lower lid a shut lid tucks, in v units */
  linerV: number;
  happyLiftV: number;
  closeMarginV: number;
}

/** Measured lips of a rig image (image uv) so the mouth can part along its real seam. */
interface LipRig {
  cx: number;
  seamV: number;
  halfW: number;
  upperV: number;
  lowerV: number;
  /** max jaw drop / upper-lip lift at full opening, and where the jaw motion fades out */
  dropV: number;
  liftV: number;
  jawEndV: number;
  /** cupid's-bow dip of the seam at the centre (v) and its width (u) */
  seamDipV: number;
  seamDipU: number;
  /** lower half of the painted seam line, skipped by the parting lower lip so the opening has no black rim (v) */
  seamSkipV: number;
}

interface RigSpec {
  width: number;
  height: number;
  aspect: number;
  fullBody: boolean;
  faceCx: number;
  faceW: number;
  headTopV: number;
  eyeL: EyeLandmark;
  eyeR: EyeLandmark;
  mouth: EyeLandmark;
  chinV: number;
  neckV: number;
  shoulderV: number;
  skinRGB: [number, number, number];
  lipRGB: [number, number, number];
  lids?: LidRig;
  lips?: LipRig;
}

interface RigFileJson {
  id: HaerinStyleId;
  name: string;
  subtitle: string;
  accent: string;
  characterUrl: string;
  depthUrl: string;
  thumbUrl: string;
  backgroundUrl?: string;
  mode?: string;
  keyframeCount?: number;
  atlasCols?: number;
  atlasRows?: number;
  cellWidth?: number;
  cellHeight?: number;
  kfAtlasUrl?: string;
  fieldUrl?: string;
  fieldWidth?: number;
  fieldHeight?: number;
  fieldRangeX?: number;
  fieldRangeY?: number;
  dissolveSoft?: number;
  dissolveSharp?: number;
  rig: RigSpec;
}

/** 16-keyframe turntable + one symmetric midpoint displacement field per neighbouring pair. */
interface TurntableMorph {
  kfTex: THREE.Texture;
  fieldTex: THREE.Texture;
  kfCount: number;
  atlasCols: number;
  atlasRows: number;
  cellWidth: number;
  cellHeight: number;
  fieldWidth: number;
  fieldHeight: number;
  fieldRangeX: number;
  fieldRangeY: number;
  dissolveSoft: number;
  dissolveSharp: number;
}

interface EmotionPalette {
  rim: number;
  smile: number;
  blush: number;
  browSkeptical: number;
  browUp: number;
  browConcern: number;
  eyeSmile: number;
  eyeOpen: number;
  mouthAutoOpen: number;
  mouthAutoWidth: number;
}

const EMOTION_PALETTE: Record<AvatarEmotion, EmotionPalette> = {
  neutral: {
    rim: 0xf7efe4,
    smile: 0.14,
    blush: 0.03,
    browSkeptical: 0,
    browUp: 0.04,
    browConcern: 0,
    eyeSmile: 0.06,
    eyeOpen: 0.14,
    mouthAutoOpen: 0,
    mouthAutoWidth: 0.5,
  },
  warm: {
    rim: 0xffe4d6,
    smile: 0.42,
    blush: 0.06,
    browSkeptical: 0,
    browUp: 0.14,
    browConcern: 0,
    eyeSmile: 0.24,
    eyeOpen: 0.22,
    mouthAutoOpen: 0.0,
    mouthAutoWidth: 0.65,
  },
  happy: {
    rim: 0xffd1e6,
    smile: 0.86,
    blush: 0.26,
    browSkeptical: 0,
    browUp: 0.34,
    browConcern: 0,
    eyeSmile: 0.72,
    eyeOpen: 0.28,
    mouthAutoOpen: 0.0,
    mouthAutoWidth: 0.85,
  },
  proud: {
    rim: 0xbef5db,
    smile: 0.70,
    blush: 0.12,
    browSkeptical: 0,
    browUp: 0.26,
    browConcern: 0,
    eyeSmile: 0.52,
    eyeOpen: 0.25,
    mouthAutoOpen: 0.0,
    mouthAutoWidth: 0.8,
  },
  thinking: {
    rim: 0xc2c8ff,
    smile: -0.10,
    blush: 0.0,
    browSkeptical: 0.40,
    browUp: 0.08,
    browConcern: 0.18,
    eyeSmile: 0.0,
    eyeOpen: 0.12,
    mouthAutoOpen: 0,
    mouthAutoWidth: 0.3,
  },
  skeptical: {
    rim: 0xfcc968,
    smile: -0.24,
    blush: 0.0,
    browSkeptical: 1.0,
    browUp: 0.0,
    browConcern: 0,
    eyeSmile: 0.0,
    eyeOpen: 0.05,
    mouthAutoOpen: 0,
    mouthAutoWidth: 0.35,
  },
  concerned: {
    rim: 0xfb86a0,
    smile: -0.28,
    blush: 0.05,
    browSkeptical: 0.12,
    browUp: 0.18,
    browConcern: 0.92,
    eyeSmile: 0.0,
    eyeOpen: 0.22,
    mouthAutoOpen: 0.06,
    mouthAutoWidth: 0.26,
  },
  surprised: {
    rim: 0xf094fc,
    smile: 0.08,
    blush: 0.20,
    browSkeptical: 0,
    browUp: 0.90,
    browConcern: 0,
    eyeSmile: 0.0,
    eyeOpen: 0.92,
    mouthAutoOpen: 0.38,
    mouthAutoWidth: 0.18,
  },
};

interface ConservatoryLightConfig {
  bgTint: number;
  bgExposure: number;
  shadowTint: number;
  sunColor: number;
  beamStrength: number;
  vignetteStrength: number;
  ambientTint: number;
  keyColor: number;
  keyStrength: number;
  rimColor: number;
  rimStrength: number;
  petalOpacity: number;
  fireflyOpacity: number;
  petalColor: number;
  fireflyColor: number;
}

const CONSERVATORY_LIGHTS: Record<StudioLightMode, ConservatoryLightConfig> = {
  morning: {
    bgTint: 0xffffff,
    bgExposure: 1.03,
    shadowTint: 0xd4e2f8,
    sunColor: 0xfff8ea,
    beamStrength: 0.22,
    vignetteStrength: 0.07,
    ambientTint: 0xffffff,
    keyColor: 0xfffaf2,
    keyStrength: 0.08,
    rimColor: 0xfff2d6,
    rimStrength: 0.16,
    petalOpacity: 0.78,
    fireflyOpacity: 0.12,
    petalColor: 0xffd7e7,
    fireflyColor: 0xfff8dc,
  },
  golden: {
    bgTint: 0xffcf99,
    bgExposure: 0.95,
    shadowTint: 0x6b3556,
    sunColor: 0xffbd73,
    beamStrength: 0.42,
    vignetteStrength: 0.16,
    ambientTint: 0xffebd6,
    keyColor: 0xffdcb8,
    keyStrength: 0.14,
    rimColor: 0xf4a868,
    rimStrength: 0.30,
    petalOpacity: 0.66,
    fireflyOpacity: 0.38,
    petalColor: 0xffcca6,
    fireflyColor: 0xffdf9e,
  },
  twilight: {
    bgTint: 0xb8a3f0,
    bgExposure: 0.78,
    shadowTint: 0x2d2458,
    sunColor: 0xd9baff,
    beamStrength: 0.22,
    vignetteStrength: 0.24,
    ambientTint: 0xf4eaff,
    keyColor: 0xf6ebff,
    keyStrength: 0.13,
    rimColor: 0x9f84db,
    rimStrength: 0.26,
    petalOpacity: 0.24,
    fireflyOpacity: 0.74,
    petalColor: 0xe6c8ff,
    fireflyColor: 0xf0ccff,
  },
  moonlit: {
    bgTint: 0x627ab8,
    bgExposure: 0.56,
    shadowTint: 0x0c1430,
    sunColor: 0x9ec4ff,
    beamStrength: 0.24,
    vignetteStrength: 0.36,
    ambientTint: 0xdde5f8,
    keyColor: 0xf6f6ff,
    keyStrength: 0.18,
    rimColor: 0x6989c9,
    rimStrength: 0.26,
    petalOpacity: 0.0,
    fireflyOpacity: 0.92,
    petalColor: 0xc2d8ff,
    fireflyColor: 0xbfdfff,
  },
};

function smooth01(x: number): number {
  const c = Math.max(0, Math.min(1, x));
  return c * c * c * (c * (c * 6 - 15) + 10);
}

function poseEnvelope(u: number, fadeIn = 0.22, fadeOut = 0.26): number {
  if (u <= 0 || u >= 1) return 0;
  if (u < fadeIn) return smooth01(u / fadeIn);
  if (u > 1 - fadeOut) return smooth01((1 - u) / fadeOut);
  return 1;
}

function shortestAngleDeltaDeg(fromDeg: number, toDeg: number): number {
  let d = ((toDeg - fromDeg + 180) % 360 + 360) % 360 - 180;
  if (d < -180) d += 360;
  return d;
}

// Pose acting on the real 360° views
const DANCE_BEAT_S = 0.55; // 8 beats = the 4.4 s dance
const SHAKE_TURN_DEG = 6.5; // head-shake body twist: stays below the 0°↔22.5° dissolve (~7.9°)

/**
 * Hold-and-turn track starting at 0°: at each key's time, ease (over turnDur) to its angle.
 * Holds land on real keyframes (0°, ±22.5°, ±45°), so the crossfaded in-between views only flash past.
 */
function turnTrack(t: number, keys: ReadonlyArray<readonly [number, number]>, turnDur: number): number {
  let angle = 0;
  for (const [start, target] of keys) {
    if (t <= start) break;
    angle += (target - angle) * smooth01((t - start) / turnDur);
  }
  return angle;
}

/** One soft hop per beat, 0..1 (sin², so take-off and landing have zero velocity). */
function beatHop(t: number, beat: number, airFrac = 0.46): number {
  if (t < 0) return 0;
  const p = (t % beat) / beat / airFrac;
  return p < 1 ? Math.pow(Math.sin(Math.PI * p), 2) : 0;
}

// Turntable feel
const DRAG_DEG_PER_WIDTH = 250; // degrees per container width of horizontal drag
const ORBIT_DRAG_OMEGA = 30; // rad/s: stiff follow under the pointer (smooths uneven pointer events)
const ORBIT_WHEEL_OMEGA = 16; // while wheel / trackpad deltas stream in
const ORBIT_SETTLE_OMEGA = 7.5; // glide into the resting keyframe after release
const ORBIT_FLING_TIME = 0.22; // s of release velocity projected ahead when choosing the rest keyframe
const ORBIT_WHEEL_IDLE_MS = 140;
const DRAG_VELOCITY_WINDOW_MS = 100;
const DRAG_HOLD_STILL_MS = 70; // pointer held still this long before release -> no fling

/** Exact step of a critically damped spring toward target (stable for any dt). */
function springStep(pos: number, vel: number, target: number, omega: number, dt: number): [number, number] {
  const y = pos - target;
  const c = vel + omega * y;
  const e = Math.exp(-omega * dt);
  return [target + (y + c * dt) * e, (vel - omega * c * dt) * e];
}

const LIVE2D_VERTEX_SHADER = /* glsl */ `
  uniform sampler2D uDepthMap;
  uniform float uAspect;
  uniform float uTime;
  uniform float uBreath;
  uniform float uFaceCx;
  uniform float uFaceW;
  uniform float uHeadTopV;
  uniform float uNeckV;
  uniform float uShoulderV;
  uniform float uHeadYaw;
  uniform float uHeadPitch;
  uniform float uHeadRoll;
  uniform float uBodySway;
  uniform float uBodyBounce;
  uniform float uHairSwingX;
  uniform float uHairBounceY;
  uniform float uArmLiftL;
  uniform float uArmLiftR;
  uniform float uArmSwayL;
  uniform float uArmSwayR;
  uniform float uShoulderLift;
  uniform float uFaceRigWeight;
  uniform float uRigidLean;   // whole-figure rotation around the feet (rad, + = lean to viewer's left)
  uniform float uRigidHop;    // whole-figure lift (scene units)
  uniform float uRigidScale;  // whole-figure scale around the feet (lean toward the camera)

  varying vec2 vUv;
  varying float vDepth;

  void main() {
    vUv = uv;
    float vImg = 1.0 - uv.y;
    float depth = texture2D(uDepthMap, uv).r;
    vDepth = depth;

    vec3 pos = position;

    // 1) Silky Breathing, Gentle Chest/Shoulder Rise & Waist-Pivoted Body Sway
    float bodyZone = smoothstep(uNeckV - 0.04, uShoulderV + 0.06, vImg);
    float hipAnchor = smoothstep(0.98, 0.36, vImg);
    float shoulderBand = smoothstep(uNeckV + 0.02, uShoulderV + 0.04, vImg) * (1.0 - smoothstep(uShoulderV + 0.24, uShoulderV + 0.44, vImg));
    pos.y += uBreath * 0.011 * bodyZone * hipAnchor + uBodyBounce * 0.022 + uShoulderLift * 0.010 * shoulderBand;
    pos.x += (uv.x - uFaceCx) * uBreath * 0.012 * bodyZone * hipAnchor;

    // 1b) Articulated Shoulder & Arm/Hand Gesture Rig (front view only: arm landmarks are 0° landmarks)
    float armRig = uFaceRigWeight;
    float armVert = smoothstep(uShoulderV - 0.01, uShoulderV + 0.085, vImg);
    float forearmArc = smoothstep(uShoulderV + 0.05, min(0.96, uShoulderV + 0.32), vImg);
    float leftArmMask = smoothstep(uFaceCx - uFaceW * 0.56, uFaceCx - uFaceW * 1.02, uv.x) * armVert * armRig;
    float rightArmMask = smoothstep(uFaceCx + uFaceW * 0.56, uFaceCx + uFaceW * 1.02, uv.x) * armVert * armRig;

    if (leftArmMask > 0.001) {
      vec2 shPivotL = vec2((uFaceCx - uFaceW * 0.72 - 0.5) * 2.0 * uAspect, (0.5 - (uShoulderV + 0.03)) * 2.0);
      float angL = uArmLiftL * 0.078 * leftArmMask;
      vec2 aRelL = pos.xy - shPivotL;
      float cAL = cos(angL);
      float sAL = sin(angL);
      vec2 rotL = shPivotL + vec2(aRelL.x * cAL - aRelL.y * sAL, aRelL.x * sAL + aRelL.y * cAL);
      pos.xy = mix(pos.xy, rotL, leftArmMask);
      pos.x += (uArmSwayL * 0.020 - uArmLiftL * 0.009) * leftArmMask * (0.35 + 0.65 * forearmArc);
      pos.y += uArmLiftL * 0.024 * leftArmMask * (0.30 + 0.70 * forearmArc);
    }

    if (rightArmMask > 0.001) {
      vec2 shPivotR = vec2((uFaceCx + uFaceW * 0.72 - 0.5) * 2.0 * uAspect, (0.5 - (uShoulderV + 0.03)) * 2.0);
      float angR = -uArmLiftR * 0.078 * rightArmMask;
      vec2 aRelR = pos.xy - shPivotR;
      float cAR = cos(angR);
      float sAR = sin(angR);
      vec2 rotR = shPivotR + vec2(aRelR.x * cAR - aRelR.y * sAR, aRelR.x * sAR + aRelR.y * cAR);
      pos.xy = mix(pos.xy, rotR, rightArmMask);
      pos.x += (uArmSwayR * 0.020 + uArmLiftR * 0.009) * rightArmMask * (0.35 + 0.65 * forearmArc);
      pos.y += uArmLiftR * 0.024 * rightArmMask * (0.30 + 0.70 * forearmArc);
    }

    // Fluid upper-body sway around waist pivot
    float swayPivot = clamp((0.92 - vImg) / 0.82, 0.0, 1.0);
    float leanAngle = uBodySway * 0.025 * swayPivot;
    vec2 waistPivot = vec2((uFaceCx - 0.5) * 2.0 * uAspect, -0.82);
    vec2 wRel = pos.xy - waistPivot;
    float cL = cos(leanAngle);
    float sL = sin(leanAngle);
    pos.xy = waistPivot + vec2(wRel.x * cL - wRel.y * sL, wRel.x * sL + wRel.y * cL);
    pos.x += uBodySway * 0.018 * swayPivot;
    pos.y -= abs(uBodySway) * 0.004 * swayPivot;

    // 2) Independent Live2D Head Pivot around exact Neck joint
    float headMask = 1.0 - smoothstep(uNeckV - 0.04, uNeckV + 0.04, vImg);
    vec2 neckPivot = vec2((uFaceCx - 0.5) * 2.0 * uAspect, (0.5 - uNeckV) * 2.0);
    vec2 pRel = pos.xy - neckPivot;
    float effRoll = uHeadRoll * mix(0.28, 1.0, uFaceRigWeight);
    float cR = cos(effRoll * headMask);
    float sR = sin(effRoll * headMask);
    vec2 rotated = vec2(pRel.x * cR - pRel.y * sR, pRel.x * sR + pRel.y * cR);
    pos.xy = mix(pos.xy, rotated + neckPivot, headMask);
    // Nod (pitch < 0 = chin down): the head foreshortens around the neck and travels along it
    float nodScale = 1.0 + clamp(uHeadPitch, -0.6, 0.6) * 0.075;
    pos.y = mix(pos.y, neckPivot.y + (pos.y - neckPivot.y) * nodScale, headMask);
    pos.y += uHeadPitch * 0.058 * headMask;

    // 3) Clean Rigid-Face 2.5D Parallax
    float relDepth = (depth - 0.50);
    pos.z += depth * 0.035;
    pos.x += uHeadYaw * (0.010 * relDepth * (0.35 + 0.65 * headMask) + 0.015 * headMask);
    pos.y += uHeadPitch * (0.008 * relDepth * (0.35 + 0.65 * headMask));

    // 4) Spring-Damped Flowing Long Black Hair Physics
    float distFromFaceX = abs(uv.x - uFaceCx);
    float isOuterHair = smoothstep(uFaceW * 0.45, uFaceW * 0.90, distFromFaceX);
    float hairVert = smoothstep(uHeadTopV + 0.03, uNeckV + 0.14, vImg) * (1.0 - smoothstep(0.66, 0.90, vImg));
    float hairMask = isOuterHair * hairVert;
    float wave = sin(uTime * 2.0 + vImg * 8.5 + uv.x * 4.0) * 0.0038;
    pos.x += (uHairSwingX * 0.045 + wave) * hairMask;
    pos.y += (uHairBounceY * 0.020 + cos(uTime * 1.65 + uv.x * 5.0) * 0.0018) * hairMask;

    // 5) Whole-figure acting (hop, lean, lean-in): rigid, so the drawing itself never smears.
    // Lean-in scales around the shoulders (the face comes toward the camera instead of rising);
    // the lean rocks the figure on its feet.
    vec2 chestPivot = vec2((uFaceCx - 0.5) * 2.0 * uAspect, (0.5 - uShoulderV) * 2.0);
    pos.xy = chestPivot + (pos.xy - chestPivot) * uRigidScale;
    vec2 footPivot = vec2((uFaceCx - 0.5) * 2.0 * uAspect, -1.0);
    vec2 fRel = pos.xy - footPivot;
    float cF = cos(uRigidLean);
    float sF = sin(uRigidLean);
    pos.xy = footPivot + vec2(fRel.x * cF - fRel.y * sF, fRel.x * sF + fRel.y * cF);
    pos.y += uRigidHop;

    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const LIVE2D_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uCharMap;
  uniform sampler2D uKfAtlas;
  uniform sampler2D uMorphField;
  uniform float uHasMorph;
  uniform float uKfCount;
  uniform float uPairIdx;
  uniform float uPairT;
  uniform float uOrbitSin;
  uniform vec2 uAtlasGrid;
  uniform vec2 uCellPad;
  uniform vec2 uFieldPad;
  uniform vec2 uFieldRange;
  uniform vec2 uDissolveHW;   // (soft, sharp) half-widths in t around the pair midpoint
  uniform float uFaceRigWeight;
  uniform vec2 uTexelSize;
  uniform float uAspect;
  uniform vec4 uEyeL;        // (u, vImg, rx, ry)
  uniform vec4 uEyeR;        // (u, vImg, rx, ry)
  uniform vec4 uMouth;       // (u, vImg, rx, ry)
  uniform float uFaceW;
  uniform vec3 uSkinRGB;
  uniform vec3 uLipRGB;
  uniform vec3 uAmbientTint;
  uniform vec3 uRimColor;
  uniform vec3 uLightKeyColor;
  uniform float uLightKeyStrength;
  uniform float uRimStrength;

  uniform vec2 uGaze;
  uniform float uBlinkL;
  uniform float uBlinkR;
  uniform float uHappyEyes;
  uniform float uEyeSmile;
  uniform float uEyeOpen;
  uniform float uMouthOpen;
  uniform float uMouthWidth;
  uniform float uSmile;
  uniform float uBlush;
  uniform float uBrowSkep;
  uniform float uBrowUp;
  uniform float uBrowConcern;
  uniform float uTime;
  uniform float uLidOn;      // 1 = measured lid contours available (real sliding-lid blink)
  uniform vec4 uLidL;        // outer corner (u, v), inner corner (u, v)
  uniform vec4 uLidR;
  uniform vec4 uLidUp;       // upper lid edge profile (A, B, C, p)
  uniform vec4 uLidLo;       // lower lid edge profile (A, B, C, p)
  uniform vec3 uLidMisc;     // painted liner thickness, happy-arc lift, shut-lid margin (v)
  uniform float uLipOn;      // 1 = measured lips available (real parting lips)
  uniform vec4 uLip0;        // centre u, seam v, half-width u, upper-lip thickness v
  uniform vec4 uLip1;        // lower-lip thickness v, jaw drop v, upper-lip lift v, jaw fade-out v
  uniform vec4 uLip2;        // seam dip v, dip width u, seam skip v, unused

  varying vec2 vUv;
  varying float vDepth;

  vec2 toGlUv(vec2 pImg) {
    return vec2(pImg.x, 1.0 - pImg.y);
  }

  // Cell idx of a 4x4 atlas (row 0 = top of the image), edge-clamped half a texel inside the cell
  vec2 atlasCellUv(float idx, vec2 localGlUv, vec2 pad) {
    vec2 clUv = clamp(localGlUv, pad, vec2(1.0) - pad);
    float row = floor((idx + 0.5) / uAtlasGrid.x);
    float col = idx - row * uAtlasGrid.x;
    return vec2((col + clUv.x) / uAtlasGrid.x, (uAtlasGrid.y - 1.0 - row + clUv.y) / uAtlasGrid.y);
  }

  vec4 sampleKfPm(float idx, vec2 localGlUv) {
    vec4 c = texture2D(uKfAtlas, atlasCellUv(idx, localGlUv, uCellPad));
    return vec4(c.rgb * c.a, c.a);
  }

  // Midpoint field of pair idx: xy = displacement in cell uv (image +y down -> GL +y up), z = mismatch mask
  vec3 sampleField(float idx, vec2 localGlUv) {
    vec3 c = texture2D(uMorphField, atlasCellUv(idx, localGlUv, uFieldPad)).rgb;
    vec2 f = (c.rg * 255.0 - 128.0) / 127.0 * uFieldRange;
    return vec3(f.x, -f.y, c.b);
  }

  float lumaOf(vec3 c) {
    return dot(c, vec3(0.3, 0.59, 0.11));
  }

  // Measured lid edge at t (0 = outer corner, 1 = inner corner): sgn -1 = upper, +1 = lower
  float lidEdge(vec4 lid, vec4 prof, float t, float sgn) {
    float w = 4.0 * t * (1.0 - t);
    float s = t - 0.5;
    return mix(lid.y, lid.w, t) + sgn * (prof.x + prof.y * s + prof.z * s * s) * pow(w, prof.w);
  }

  // Skin around a closing eye at t across it: the lid skin just above the liner (ab) and the skin
  // under the eye (bl). Read at five fixed anchors per eye and blended smoothly across it, so a lid
  // can never streak; bangs strands and lower lashes are rejected.
  void lidSkins(vec4 lid, float t, out vec3 ab, out vec3 bl) {
    vec3 above = vec3(0.0);
    vec3 below = vec3(0.0);
    float wa = 0.0;
    float wb = 0.0;
    float na = 0.0;
    float nb = 0.0;
    for (int i = 0; i < 5; i++) {
      float ti = 0.1 + 0.2 * float(i);
      float dt = (t - ti) / 0.3;
      float g = exp(-dt * dt);
      float xi = mix(lid.x, lid.z, ti);
      vec3 a = texture2D(uCharMap, toGlUv(vec2(xi, lidEdge(lid, uLidUp, ti, -1.0) - uLidMisc.x - 0.0019))).rgb;
      vec3 c = texture2D(uCharMap, toGlUv(vec2(xi, lidEdge(lid, uLidLo, ti, 1.0) + uLidMisc.z + 0.0038))).rgb;
      float la = lumaOf(a);
      float lb = lumaOf(c);
      // map samples are linear (sRGB-decoded): skin sits around 0.3-0.55, bangs strands below 0.15
      float sa = smoothstep(0.14, 0.32, la);
      float sb = smoothstep(0.14, 0.32, lb);
      above += a * sa * g;
      below += c * sb * g;
      wa += sa * g;
      wb += sb * g;
      na += sa;
      nb += sb;
    }
    vec3 skinLin = uSkinRGB * uSkinRGB;   // the rig's skin colour is sRGB; bring it to the samples' space
    bl = mix(skinLin, below / max(wb, 1e-5), smoothstep(0.3, 1.5, nb) * smoothstep(0.02, 0.2, wb));
    ab = mix(bl, above / max(wa, 1e-5), smoothstep(0.3, 1.5, na) * smoothstep(0.02, 0.2, wa));
  }

  // Real blink on the painted eye: the upper lid's own liner slides down to the lower lid while
  // the lid behind it is filled with the surrounding skin (bangs-safe), so the eye closes like a
  // lid instead of being patched over. Returns 1 where it took over the pixel.
  // The lid always travels the full blink: a half-closed lid reads as a broken eye, so near the
  // rig's angle limit the caller cross-fades the whole closed eye instead.
  float applyLid(inout vec2 pImg, vec4 lid, float blink, float happy,
                 out float cover, out vec3 coverCol) {
    cover = 0.0;
    coverCol = uSkinRGB;
    float hap = clamp(happy, 0.0, 1.0);
    float b = clamp(max(blink, hap), 0.0, 1.0);
    if (b < 0.002) return 0.0;
    float t = (pImg.x - lid.x) / (lid.z - lid.x);
    if (t <= 0.0 || t >= 1.0) return 0.0;
    float w = 4.0 * t * (1.0 - t);
    float yBase = mix(lid.y, lid.w, t);
    float yUp = lidEdge(lid, uLidUp, t, -1.0) - 0.00026;   // bottom of the painted liner
    float yLo = lidEdge(lid, uLidLo, t, 1.0);              // bottom of the eye opening
    float yShut = yLo + uLidMisc.z * sqrt(w);              // a shut lid tucks just past the lower lid
    float yHappy = yBase - uLidMisc.y * pow(w, 0.8);       // ^ ^ : where the lids meet in an eye-smile
    float e = mix(yUp, mix(yShut, yHappy, hap / max(b, 1e-4)), b);   // lower edge of the moving lash line
    float eLo = mix(yLo, yHappy, hap);                     // top of the lower lid (rises in an eye-smile)
    float lowBand = 0.0032;                                // painted waterline + lower lashes
    float liner = uLidMisc.x;
    float yTop = yUp - liner;                              // top of the painted liner (stays put)
    float y = pImg.y;
    vec3 ab;
    vec3 bl;
    // as the lid comes down the painted crease above it relaxes: feather the lid into the skin
    // above over ~3 px (tint only; the painted pixel stays underneath)
    float feather = 0.0026;
    if (y < yTop && y > yTop - feather) {
      lidSkins(lid, t, ab, bl);
      cover = smoothstep(yTop - feather, yTop, y) * 0.7 * smoothstep(0.02, 0.4, b) * (1.0 - 0.5 * hap);
      coverCol = ab * mix(0.96, 1.0, sqrt(w));
      return 0.0;
    }
    float yEnd = max(max(e, yShut), hap > 0.01 ? yLo + lowBand : 0.0) + 0.0004;
    if (y < yTop || y > yEnd) return 0.0;
    if (y < e - liner) {
      float k = clamp((y - yTop) / max(e - liner - yTop, 1e-5), 0.0, 1.0);
      lidSkins(lid, t, ab, bl);
      vec3 skin = mix(ab, bl, 0.45 * smoothstep(0.3, 1.0, k));
      // a convex lid: soft light across the middle, a rosy shadow rolling into the lashes
      float shade = mix(1.0, 0.88, smoothstep(0.55, 1.0, k)) * mix(0.96, 1.0, sqrt(w));
      coverCol = skin * shade * mix(vec3(1.0), vec3(1.0, 0.96, 0.96), smoothstep(0.4, 1.0, k));
      cover = 1.0;
      return 1.0;
    }
    if (y <= e) {
      pImg.y -= e - yUp;   // the real liner, carried down with the lid
      return 1.0;
    }
    if (hap > 0.01) {
      // ^ ^ eyes: the cheek pushes the lower lid up to meet the arc, its own painted lashes riding
      // along, and the under-eye skin fills in below them
      if (y < eLo) return 0.0;
      if (y <= eLo + lowBand) {
        pImg.y += yLo - eLo;
        return 1.0;
      }
      float kb = clamp((y - eLo - lowBand) / max(yLo - eLo, 1e-5), 0.0, 1.0);
      lidSkins(lid, t, ab, bl);
      coverCol = bl * mix(0.9, 1.0, smoothstep(0.0, 0.45, kb));
      cover = 1.0 - 0.55 * smoothstep(0.6, 1.0, kb);
      return 1.0;
    }
    return 0.0;
  }

  void applyEye(
    inout vec2 pImg,
    vec4 eye,
    vec4 lid,
    float blink,
    float happy,
    float rigW,
    float sideSign,
    out float lidCover,
    out float lashLine,
    out float creaseLine,
    out float sparkleBoost,
    out vec3 lidSkin,
    out float lidOwned
  ) {
    lidCover = 0.0;
    lashLine = 0.0;
    creaseLine = 0.0;
    sparkleBoost = 0.0;
    lidSkin = uSkinRGB;
    lidOwned = 0.0;
    if (rigW < 0.02) return;

    vec2 eyeCtr = vec2(eye.x, eye.y + eye.w * 0.16);
    vec2 eyeRad = vec2(eye.z * 1.24, eye.w * 1.24);
    vec2 aRel = (pImg - eyeCtr) / eyeRad;
    float rAlmond = length(aRel * vec2(0.95, 1.0));

    float effBlink = max(blink, happy) * rigW;
    float awakeFactor = 1.0 - smoothstep(0.05, 0.55, effBlink);

    // 0) Measured rigs close the eye with the real sliding lid (decided on the unwarped point)
    if (uLidOn > 0.5) {
      lidOwned = applyLid(pImg, lid, blink, happy, lidCover, lidSkin);
      // a feathered (not owned) pixel has no open-eye cross-fade, so it fades with the rig instead
      if (lidOwned < 0.5) lidCover *= smoothstep(0.02, 0.45, rigW);
    }

    // 1) Crisp, Ultra-Gentle Iris-Only 60 FPS Gaze Tracking
    vec2 irisRel = (pImg - vec2(eye.x, eye.y + eye.w * 0.14)) / vec2(eye.z * 0.60, eye.w * 0.80);
    float gazeEnv = exp(-dot(irisRel, irisRel) * 2.5) * awakeFactor * rigW * (1.0 - lidOwned);
    pImg.x -= uGaze.x * eye.z * 0.15 * gazeEnv;
    pImg.y += uGaze.y * eye.w * 0.13 * gazeEnv;

    // 2) Subtle luminous iris catchlight twinkle
    if (awakeFactor > 0.5 && rAlmond < 1.0 && lidOwned < 0.5) {
      vec2 specPos = vec2(-0.18 + uGaze.x * 0.11, -0.18 - uGaze.y * 0.09);
      vec2 dSpec = (irisRel - specPos) / vec2(0.20, 0.24);
      float twinkle = 0.82 + 0.18 * sin(uTime * 3.1 + sideSign * 0.6);
      sparkleBoost = exp(-dot(dSpec, dSpec) * 4.4) * (0.16 + uEyeOpen * 0.24 + uEyeSmile * 0.16) * twinkle * awakeFactor * rigW;
    }

    // 3) Hair-Free Under-Eye + Nose-Bridge Skin Sampling (zero dark bangs contamination, zero oval seam!)
    if (uLidOn < 0.5 && effBlink > 0.04 && rAlmond < 1.22) {
      vec3 sBotC = texture2D(uCharMap, toGlUv(vec2(eyeCtr.x, eyeCtr.y + eyeRad.y * 1.18))).rgb;
      vec3 sIn   = texture2D(uCharMap, toGlUv(vec2(mix(eyeCtr.x, 0.5, 0.62), eyeCtr.y + eyeRad.y * 0.45))).rgb;
      vec3 baseSkin = mix(sBotC, sIn, 0.35);
      lidSkin = mix(baseSkin * vec3(0.96, 0.92, 0.91), baseSkin, smoothstep(-0.8, 0.85, aRel.y));

      float almondMask = 1.0 - smoothstep(0.55, 1.08, rAlmond);
      float blinkArcY = 0.16 + 0.12 * (1.0 - aRel.x * aRel.x) - 0.11 * sideSign * aRel.x;
      float happyArcY = -0.22 + 0.56 * (aRel.x * aRel.x) - 0.05 * sideSign * aRel.x;
      float targetArcY = mix(blinkArcY, happyArcY, happy);

      float curtainY = mix(-1.05, 1.12, effBlink) + 0.10 * (1.0 - aRel.x * aRel.x);
      float curtainCover = 1.0 - smoothstep(curtainY - 0.16, curtainY + 0.12, aRel.y);
      float fullVeil = smoothstep(0.46, 0.88, effBlink);
      lidCover = clamp(almondMask * max(curtainCover, fullVeil) * smoothstep(0.04, 0.18, effBlink), 0.0, 1.0);

      if (effBlink < 0.88 && aRel.y > curtainY - 0.1 && almondMask > 0.05) {
        pImg.y -= (effBlink * 0.20) * eyeRad.y * almondMask * (1.0 - fullVeil);
      }

      float activeArcY = mix(min(curtainY, blinkArcY), targetArcY, smoothstep(0.45, 0.88, effBlink));
      float distArc = abs(aRel.y - activeArcY);
      // A closed lid is not a flat patch: it darkens softly toward the lashes (lash shadow / liner)
      float aboveLash = activeArcY - aRel.y;
      lidSkin *= mix(vec3(0.85, 0.78, 0.78), vec3(1.0), smoothstep(-0.02, 0.58, aboveLash));
      float endTaper = 1.0 - smoothstep(0.58, 0.96, abs(aRel.x));
      float wingBoost = 1.0 + 0.22 * clamp(sideSign * aRel.x, 0.0, 1.0);
      float thick = mix(0.058, 0.082, happy) * (0.36 + 0.64 * endTaper) * wingBoost;
      float horizSpan = 1.0 - smoothstep(0.76, 0.98, abs(aRel.x));
      float stroke = (1.0 - smoothstep(thick * 0.15, thick * 1.55, distArc)) * horizSpan;
      lashLine = clamp(stroke * smoothstep(0.24, 0.68, effBlink), 0.0, 1.0);

      float creaseOff = mix(-0.32, -0.24, happy);
      float creaseDist = abs(aRel.y - (activeArcY + creaseOff));
      float creaseSpan = 1.0 - smoothstep(0.38, 0.72, abs(aRel.x));
      creaseLine = (1.0 - smoothstep(0.02, 0.060, creaseDist)) * creaseSpan * smoothstep(0.5, 0.92, effBlink) * mix(0.14, 0.09, happy);
    }
  }

  // Hi-res 0° master with the full Live2D face rig, evaluated at an image-space point of the 0° view.
  // The turntable morph calls this with its warped source point, so blinks / lip-sync / brows stay
  // glued to the face while it starts to turn.
  vec4 shadeFront(vec2 pImg, float rigW) {
    float lidL = 0.0, lashL = 0.0, creaseL = 0.0, sparkL = 0.0, ownL = 0.0;
    float lidR = 0.0, lashR = 0.0, creaseR = 0.0, sparkR = 0.0, ownR = 0.0;
    vec2 pEyeIn = pImg;
    vec3 skinL = uSkinRGB;
    vec3 skinR = uSkinRGB;
    float mouthCavityMask = 0.0;
    vec3 mouthCavityColor = vec3(0.0);
    float lipShade = 0.0;

    if (rigW > 0.02) {
      // 1) Expressive Independent Inner/Outer Eyebrow Acting (softened so wispy bangs stay 100% natural!)
      vec2 browL = vec2(uEyeL.x, uEyeL.y - uEyeL.w * 2.10);
      vec2 browR = vec2(uEyeR.x, uEyeR.y - uEyeR.w * 2.10);
      vec2 dBL = (pImg - browL) / vec2(uEyeL.z * 1.40, uEyeL.w * 1.05);
      vec2 dBR = (pImg - browR) / vec2(uEyeR.z * 1.40, uEyeR.w * 1.05);
      float aboveEyeL = 1.0 - smoothstep(uEyeL.y - uEyeL.w * 2.00, uEyeL.y - uEyeL.w * 1.15, pImg.y);
      float aboveEyeR = 1.0 - smoothstep(uEyeR.y - uEyeR.w * 2.00, uEyeR.y - uEyeR.w * 1.15, pImg.y);
      float envBL = exp(-dot(dBL, dBL) * 1.30) * aboveEyeL * rigW;
      float envBR = exp(-dot(dBR, dBR) * 1.30) * aboveEyeR * rigW;
      float innerTiltL = clamp(dBL.x * 0.75, -0.7, 0.9);
      float innerTiltR = clamp(-dBR.x * 0.75, -0.7, 0.9);
      pImg.y += (uBrowUp * 0.36 - uBrowSkep * 0.36 + uBrowConcern * 0.56 * innerTiltL) * uEyeL.w * envBL;
      pImg.y += (uBrowUp * 0.36 + uBrowSkep * 0.58 + uBrowConcern * 0.56 * innerTiltR) * uEyeR.w * envBR;

      // 2) Live2D Eye Gaze + Catchlight + Blink / Wink / Happy Crescent Evaluation
      pEyeIn = pImg;
      applyEye(pImg, uEyeL, uLidL, uBlinkL, uHappyEyes, rigW, -1.0, lidL, lashL, creaseL, sparkL, skinL, ownL);
      applyEye(pImg, uEyeR, uLidR, uBlinkR, uHappyEyes, rigW,  1.0, lidR, lashR, creaseR, sparkR, skinR, ownR);

      // 3) Natural Closed Smile & 5-Vowel Lip-Sync Opening
      vec2 mRel = (pImg - uMouth.xy) / uMouth.zw;
      float openDamp = 1.0 - smoothstep(0.10, 0.75, uMouthOpen) * 0.65;
      float cornerL = exp(-dot(mRel - vec2(-0.92, 0.02), mRel - vec2(-0.92, 0.02)) * 1.38);
      float cornerR = exp(-dot(mRel - vec2( 0.92, 0.02), mRel - vec2( 0.92, 0.02)) * 1.38);
      pImg.y += uSmile * rigW * openDamp * uMouth.w * 0.46 * (cornerL + cornerR);
      float smileSpread = max(0.0, uSmile) * rigW * 0.05 * exp(-dot(mRel * vec2(0.6, 0.8), mRel * vec2(0.6, 0.8)));
      pImg.x -= (pImg.x - uMouth.x) * smileSpread;

      float effMouthOpen = uMouthOpen * rigW;
      if (uLipOn > 0.5) {
        if (effMouthOpen > 0.012) {
          // Real parting lips: the lower lip and chin ride down with the jaw and the upper lip lifts
          // a touch, split exactly at the painted seam; only the gap that opens between them shows
          // the mouth interior (nothing is pasted over closed lips).
          float open = smoothstep(0.012, 0.95, effMouthOpen);
          float pucker = clamp((0.5 - clamp(uMouthWidth, 0.0, 1.0)) * 1.6, -0.6, 1.0);
          float wideV = max(-pucker, 0.0);
          float roundV = max(pucker, 0.0);
          float cx = uLip0.x;
          float hw = uLip0.z;
          vec2 pO = pImg;
          float dipX = (pO.x - cx) / uLip2.y;
          float seam = uLip0.y + uLip2.x * exp(-dipX * dipX) * (1.0 - 0.8 * smoothstep(0.1, 0.55, effMouthOpen));
          vec2 lipN = vec2((pO.x - cx) / (hw * 1.35), (pO.y - seam) / (uLip0.w + uLip1.x));
          float sq = 0.16 * pucker * open * exp(-dot(lipN, lipN) * 1.1);
          pImg.x = cx + (pO.x - cx) * (1.0 + sq);   // o / u pucker the lips, i / e stretch them

          // the lips part in the middle; the corners stay joined
          float hwOpen = hw * 0.9 * (1.0 - 0.12 * roundV * open) * (1.0 + 0.05 * wideV * open);
          float tx = (pO.x - cx) / hwOpen;
          float lens = abs(tx) < 1.0 ? pow(1.0 - tx * tx, mix(0.8, 0.55, roundV)) : 0.0;
          float drop = open * uLip1.y * mix(1.0, 0.7, wideV);
          float D = drop * lens;
          float U = open * uLip1.z * lens;
          float topEdge = seam - U;
          float botEdge = seam + D;
          if (pO.y < topEdge) {
            pImg.y = pO.y + U * (1.0 - smoothstep(0.0, uLip0.w * 2.2, topEdge - pO.y));
          } else if (pO.y > botEdge) {
            float jx = (pO.x - cx) / (hw * 1.7);
            float jaw = exp(-jx * jx);
            float lat = mix(lens, max(lens, jaw), smoothstep(seam + uLip1.x * 0.9, seam + uLip1.x * 1.8, pO.y));
            float fall = 1.0 - smoothstep(seam + uLip1.x, uLip1.w, pO.y);
            // the parting lower lip starts below the painted seam line, so the opening gets no black rim
            float lipIn = smoothstep(0.05, 0.4, open) * smoothstep(0.0, 0.35, lens);
            float dB = pO.y - botEdge;
            pImg.y = pO.y - drop * lat * fall + uLip2.z * lipIn * (1.0 - smoothstep(0.0, uLip1.x * 0.4, dB));
            // its inner, wetter edge sits a touch darker
            lipShade = (1.0 - smoothstep(0.0, 0.0012, dB)) * 0.2 * lipIn;
          } else {
            pImg.y = seam;
          }

          float aa = 0.00032;
          float gap = smoothstep(topEdge - aa, topEdge + aa, pO.y) * (1.0 - smoothstep(botEdge - aa, botEdge + aa, pO.y));
          if (gap > 0.0 && lens > 0.0) {
            float ax = abs(tx);
            float dTop = pO.y - topEdge;   // depth under the upper lip (v)
            float dBot = botEdge - pO.y;   // height above the lower lip (v)
            // a dark, warm interior: deepest in the shadow under the upper lip and toward the corners
            float inner = smoothstep(0.0, 0.0028, dTop) * (1.0 - smoothstep(0.35, 0.95, ax));
            vec3 col = mix(vec3(0.11, 0.03, 0.038), vec3(0.25, 0.075, 0.085), inner);
            // upper teeth: a soft, shaded band tucked under the upper lip, only once open enough
            float teethPx = min(0.0019 * (1.0 + 0.25 * wideV) * (1.0 - 0.6 * roundV), 0.42 * (botEdge - topEdge));
            float teeth = (1.0 - smoothstep(teethPx * 0.5, teethPx, dTop)) * (1.0 - smoothstep(0.28, 0.62, ax))
              * smoothstep(0.35, 0.75, open);
            vec3 teethCol = vec3(0.6, 0.55, 0.54) * mix(0.6, 1.0, smoothstep(0.0, teethPx * 0.5, dTop));
            col = mix(col, teethCol, teeth * 0.72);
            // tongue: a dim rosy mound at the bottom of a wide-open mouth
            float tonguePx = 0.0026 * smoothstep(0.45, 0.9, open);
            float tongue = (1.0 - smoothstep(tonguePx * 0.4, tonguePx, dBot)) * (1.0 - smoothstep(0.3, 0.75, ax));
            col = mix(col, vec3(0.44, 0.16, 0.18), tongue * 0.8);
            mouthCavityColor = col;
            mouthCavityMask = gap;
          }
        }
      } else if (effMouthOpen > 0.04) {
        float openAmt = smoothstep(0.04, 1.0, effMouthOpen);
        float wScale = 0.70 + uMouthWidth * 0.38;
        float halfW = mix(0.60, 0.88 * wScale, smoothstep(0.05, 0.55, openAmt));
        float halfH = openAmt * 1.10;
        vec2 mPost = (pImg - uMouth.xy) / uMouth.zw;
        vec2 oRel = vec2(mPost.x / max(0.24, halfW), (mPost.y - halfH * 0.22) / max(0.10, halfH));
        float yShaped = oRel.y - 0.15 * oRel.x * oRel.x;
        float cavityDist = length(vec2(oRel.x, yShaped));

        float lowerLipPull = smoothstep(-0.20, 0.85, mPost.y) * exp(-dot(mPost * vec2(0.55, 0.38), mPost * vec2(0.55, 0.38)));
        float upperLipPull = smoothstep(0.20, -0.85, mPost.y) * exp(-dot(mPost * vec2(0.75, 0.75), mPost * vec2(0.75, 0.75)));
        pImg.y -= openAmt * uMouth.w * 1.18 * lowerLipPull;
        pImg.y += openAmt * uMouth.w * 0.20 * upperLipPull;

        if (cavityDist < 1.12) {
          mouthCavityMask = (1.0 - smoothstep(0.72, 1.02, cavityDist)) * smoothstep(0.04, 0.22, effMouthOpen);
          vec3 roofCol = vec3(0.46, 0.16, 0.21);
          vec3 midCol  = vec3(0.68, 0.28, 0.34);
          vec3 tongueCol = vec3(0.91, 0.54, 0.58);
          vec3 teethCol  = vec3(0.96, 0.91, 0.90);

          float vIn = clamp((yShaped + 1.0) * 0.5, 0.0, 1.0);
          vec3 col = mix(roofCol, midCol, smoothstep(0.18, 0.72, vIn));
          float tongueMask = 1.0 - smoothstep(0.38, 0.88, length(vec2(oRel.x * 0.92, (yShaped - 0.52) * 1.25)));
          col = mix(col, tongueCol, tongueMask * 0.84);
          float teethMask = (1.0 - smoothstep(0.06, 0.34, vIn)) * (1.0 - smoothstep(0.45, 0.82, abs(oRel.x))) * smoothstep(0.10, 0.32, effMouthOpen);
          col = mix(col, teethCol, teethMask * 0.88);
          float rimBand = smoothstep(0.64, 0.96, cavityDist);
          mouthCavityColor = mix(col, uLipRGB * 0.92, rimBand * 0.74);
        }
      }
    }

    vec4 texFront = texture2D(uCharMap, clamp(toGlUv(pImg), 0.0, 1.0));
    vec3 colF = texFront.rgb;

    if (rigW > 0.02) {
      float sparkleTotal = clamp(sparkL + sparkR, 0.0, 1.0);
      if (sparkleTotal > 0.01) {
        colF = mix(colF, vec3(1.0, 0.99, 1.0), sparkleTotal * 0.60);
      }
      if (lidL > 0.005) colF = mix(colF, skinL, lidL);
      if (lidR > 0.005) colF = mix(colF, skinR, lidR);
      // Past ~7° the face rig hands over to the next turntable view: a closed lid fades out as a
      // whole (cross-fade with the open eye) instead of being drawn half-closed
      if (max(ownL, ownR) > 0.5) {
        float lidFade = smoothstep(0.02, 0.45, rigW);
        if (lidFade < 0.999) {
          vec3 openCol = texture2D(uCharMap, clamp(toGlUv(pEyeIn), 0.0, 1.0)).rgb;
          colF = mix(openCol, colF, lidFade);
        }
      }
      float creaseTotal = max(creaseL, creaseR);
      if (creaseTotal > 0.005) colF = mix(colF, vec3(0.56, 0.37, 0.35), creaseTotal);
      float lashTotal = max(lashL, lashR);
      if (lashTotal > 0.005) colF = mix(colF, vec3(0.17, 0.11, 0.11), lashTotal * 0.86);
      if (lipShade > 0.005) colF *= 1.0 - lipShade;
      if (mouthCavityMask > 0.005) colF = mix(colF, mouthCavityColor, mouthCavityMask);
      if (uBlush > 0.01) {
        vec2 chkL = vec2(uEyeL.x - uEyeL.z * 0.18, uEyeL.y + uEyeL.w * 2.55);
        vec2 chkR = vec2(uEyeR.x + uEyeR.z * 0.18, uEyeR.y + uEyeR.w * 2.55);
        vec2 dCL = (pImg - chkL) / vec2(uEyeL.z * 1.35, uEyeL.w * 1.35);
        vec2 dCR = (pImg - chkR) / vec2(uEyeR.z * 1.35, uEyeR.w * 1.35);
        float bMask = clamp(exp(-dot(dCL, dCL) * 1.45) + exp(-dot(dCR, dCR) * 1.45), 0.0, 1.0);
        colF = mix(colF, vec3(0.99, 0.58, 0.64), bMask * uBlush * rigW * 0.14);
      }
    }

    return vec4(colF * texFront.a, texFront.a);
  }

  void main() {
    float rigW = clamp(uFaceRigWeight, 0.0, 1.0);
    vec2 pImg = vec2(vUv.x, 1.0 - vUv.y);
    vec4 pm;

    if (uHasMorph < 0.5) {
      pm = shadeFront(pImg, rigW);
    } else {
      // Symmetric registered turntable morph between keyframes idxA and idxB (22.5° apart):
      // advect the midpoint field to t, pull A forward and B backward along it, then dissolve
      // around the midpoint - softly where both views agree, quickly where they do not.
      float idxA = uPairIdx;
      float idxB = mod(idxA + 1.0, uKfCount);
      float t = clamp(uPairT, 0.0, 1.0);
      vec3 f0 = sampleField(idxA, vUv);
      vec3 ft = sampleField(idxA, vUv - (t - 0.5) * f0.xy);
      vec2 uvA = vUv - t * ft.xy;
      vec2 uvB = vUv + (1.0 - t) * ft.xy;
      float hw = mix(uDissolveHW.x, uDissolveHW.y, ft.z);
      float w = smoothstep(0.5 - hw, 0.5 + hw, t);

      if (idxA < 0.5 || idxB < 0.5) {
        // One end is the 0° view: take it from the hi-res master with the face rig applied
        bool aIsFront = idxA < 0.5;
        float wF = aIsFront ? 1.0 - w : w;
        vec2 uvF = aIsFront ? uvA : uvB;
        vec2 uvO = aIsFront ? uvB : uvA;
        float idxO = aIsFront ? idxB : idxA;
        vec4 pmF = vec4(0.0);
        vec4 pmO = vec4(0.0);
        if (wF > 0.001) pmF = shadeFront(vec2(uvF.x, 1.0 - uvF.y), rigW);
        if (wF < 0.999) pmO = sampleKfPm(idxO, uvO);
        pm = mix(pmO, pmF, wF);
      } else {
        vec4 pmA = vec4(0.0);
        vec4 pmB = vec4(0.0);
        if (w < 0.999) pmA = sampleKfPm(idxA, uvA);
        if (w > 0.001) pmB = sampleKfPm(idxB, uvB);
        pm = mix(pmA, pmB, w);
      }
    }

    if (pm.a < 0.015) discard;
    vec3 col = pm.rgb / max(pm.a, 0.001);
    float outAlpha = pm.a;

    // 5) Real-Time Conservatory Ambient Harmony + Orbit-Aware Soft Sheen (ZERO outline!)
    col *= uAmbientTint;
    vec2 keyDelta = (pImg - vec2(0.5 + uOrbitSin * 0.16, 0.24)) * vec2(1.15, 0.90);
    float keySpot = exp(-dot(keyDelta, keyDelta) * 2.2);
    col = mix(col, col * (1.0 + uLightKeyStrength * 0.85) + uLightKeyColor * (uLightKeyStrength * 0.36), 0.40 + 0.60 * keySpot);

    float sheen = smoothstep(0.45, 0.95, vDepth) * (1.0 - smoothstep(0.06, 0.55, pImg.y));
    col += uRimColor * sheen * uRimStrength * 0.24;

    gl_FragColor = vec4(min(col, vec3(1.0)), outAlpha);
  }
`;

export interface HaerinCustom3DEngineCallbacks {
  onStyleChanged?: (style: HaerinStyleMeta) => void;
  onLoadingChange?: (loading: boolean) => void;
  onInteractionToast?: (message: string) => void;
  onActivePoseChange?: (pose: InteractivePoseId | null) => void;
  onOrbitAngleChange?: (degFromFront: number) => void;
}

interface BurstParticle {
  sprite: THREE.Sprite;
  vel: THREE.Vector3;
  age: number;
  life: number;
}

/**
 * Haerin Conservatory 360° Interactive Live2D + Real GLB Avatar Engine.
 *
 * Delivers 100% likeness of the user's Haerin turnaround & Floral Conservatory:
 *  - Smooth 360° turntable: 16 keyframes (every 22.5°) joined by precomputed symmetric registration fields,
 *    rendered at any angle on the GPU; drag / wheel / fling physics glide to rest on a crisp keyframe
 *  - Smooth 60 FPS Live2D iris gaze, double-blinking, wink, headpat crescent (^ ^), eyebrow acting & lip-sync
 *  - 4 real-time dynamic conservatory lighting modes: Morning Sun, Golden Hour, Twilight, Moonlit
 *  - Drifting sakura/peony petals in daylight + glowing fireflies/bokeh at twilight & night
 *  - Real Three.js GLTFLoader support for dropping in .glb / .gltf 3D models
 */
export class HaerinCustom3DEngine {
  private readonly container: HTMLElement;
  private readonly sampleLipSync: () => LipSyncFrame;
  private readonly callbacks: HaerinCustom3DEngineCallbacks;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly texLoader = new THREE.TextureLoader();
  private readonly gltfLoader = new GLTFLoader();

  // Floral Conservatory Backdrop & Atmospheric Particles
  private readonly bgUniforms: {
    uBgMap: { value: THREE.Texture | null };
    uHasBgMap: { value: number };
    uResolution: { value: THREE.Vector2 };
    uBgAspect: { value: number };
    uParallax: { value: THREE.Vector2 };
    uBgTint: { value: THREE.Color };
    uBgExposure: { value: number };
    uShadowTint: { value: THREE.Color };
    uSunColor: { value: THREE.Color };
    uBeamStrength: { value: number };
    uVignetteStrength: { value: number };
    uTime: { value: number };
  };
  private bgTex: THREE.Texture | null = null;
  private readonly petalPoints: THREE.Points;
  private readonly petalMat: THREE.ShaderMaterial;
  private readonly fireflyPoints: THREE.Points;
  private readonly fireflyMat: THREE.ShaderMaterial;
  private readonly burstGroup = new THREE.Group();
  private readonly bursts: BurstParticle[] = [];
  private readonly heartTex: THREE.CanvasTexture;
  private readonly sparkleTex: THREE.CanvasTexture;
  private readonly petalTex: THREE.CanvasTexture;

  // Active Live2D 360° Character Mesh + Turntable Morph Assets
  private charMesh: THREE.Mesh | null = null;
  private charUniforms: Record<string, THREE.IUniform> | null = null;
  private activeRig: RigSpec | null = null;
  private frontTex: THREE.Texture | null = null;
  private morphTextures: THREE.Texture[] = [];
  private kfCount = 16;
  private depthTex: THREE.Texture | null = null;
  private readonly charGroup = new THREE.Group();

  // Optional Real .GLB / .GLTF Scene + Studio Lights
  private glbRoot: THREE.Object3D | null = null;
  private readonly glbHemiLight = new THREE.HemisphereLight(0xfffaf2, 0x3b4466, 1.35);
  private readonly glbKeyLight = new THREE.DirectionalLight(0xfff8ef, 2.2);
  private readonly glbRimLight = new THREE.DirectionalLight(0xd4c6ff, 1.15);

  // 360° turntable orbit: the rendered angle follows targetOrbitDeg through a critically damped spring
  // (stiff while dragging, softer while gliding to rest on the nearest keyframe)
  private orbitAngleDeg = 0;
  private targetOrbitDeg = 0;
  private orbitVelDeg = 0;
  private orbitMode: 'settle' | 'drag' | 'wheel' = 'settle';
  private lastWheelMs = 0;
  private readonly dragSamples: Array<{ t: number; deg: number }> = [];
  private spinBaseAngleDeg = 0;
  private lastReportedOrbitDeg = 0;

  // Emotion, pose, headpat, blink, hair spring & lip-sync state
  private activeEmotion: AvatarEmotion = 'warm';
  private isThinking = false;
  private isListening = false;
  private activePose: InteractivePoseId | null = null;
  private poseTimer = 0;
  private poseDuration = 2.6;
  private headpatTimer = 0;
  private bodyClickIdx = 0;
  private microGesture: AvatarAnimation = 'idle';
  private microGestureTimer = 0;
  private microGestureDuration = 1.4;
  // Acting on the real 360° views + whole-figure (rigid) motion
  private poseBaseAngleDeg = 0;
  private poseStartAngleDeg = 0;
  private poseSide = 1;
  private smoothRigidLean = 0;
  private smoothRigidScale = 1;
  private rigidLeanVel = 0;
  private lastRigidHop = 0;
  private rigidHopVel = 0;

  // Autonomous Natural Human Motion Director
  private autoMotionKind:
    | 'none'
    | 'posture_shift'
    | 'curious_tilt'
    | 'gentle_glance'
    | 'warm_settle'
    | 'soft_acknowledge'
    | 'welcome_greet' = 'welcome_greet';
  private autoMotionTimer = 0;
  private autoMotionDuration = 3.2;
  private autoMotionCooldown = 4.2;
  private autoMotionSide = 1;
  private speechGesturePhase = 0;
  private speechDominantSide = 1;
  private speechSideTimer = 2.8;
  private smoothSpeechEnergy = 0;
  private listenNodTimer = 1.9;
  private smoothArmLiftL = 0;
  private smoothArmLiftR = 0;
  private smoothArmSwayL = 0;
  private smoothArmSwayR = 0;
  private smoothShoulderLift = 0;

  private blinkCooldown = 2.4;
  private blinkPhase = 0;
  private doubleBlinkQueued = false;
  private saccadeTimer = 1.4;
  private saccadeX = 0;
  private saccadeY = 0;
  private pointerIdleTimer = 3.0;
  private pointerX = 0;
  private pointerY = 0;
  private isDragging = false;
  private dragLast = { x: 0, y: 0 };
  private dragPitchOffset = 0;
  private pointerDownPos = { x: 0, y: 0 };

  // Smooth spring physics channels
  private smoothYaw = 0;
  private smoothPitch = 0;
  private smoothRoll = 0;
  private smoothBodySway = 0;
  private smoothBodyBounce = 0;
  private smoothBlinkL = 0;
  private smoothBlinkR = 0;
  private poseCamX = 0;
  private poseCamY = 0;
  private hairSwingPos = 0;
  private hairSwingVel = 0;
  private hairBouncePos = 0;
  private hairBounceVel = 0;
  private smoothMouthOpen = 0;
  private smoothMouthWidth = 0.5;
  private smoothSmile = 0.42;
  private smoothBlush = 0.05;
  private smoothBrowSkep = 0;
  private smoothBrowUp = 0.14;
  private smoothBrowConcern = 0;
  private smoothEyeSmile = 0.24;
  private smoothEyeOpen = 0.22;
  private smoothHappyEyes = 0;
  private smoothGazeX = 0;
  private smoothGazeY = 0;

  // Camera framing presets
  private cameraPreset: CameraPreset = 'portrait';
  private camPosTarget = new THREE.Vector3(0, 0.36, 2.08);
  private camLookTarget = new THREE.Vector3(0, 0.36, 0);
  private readonly camCurrentLook = new THREE.Vector3(0, 0.36, 0);

  // Real-Time Conservatory Lighting Interpolation State
  private lightMode: StudioLightMode = 'morning';
  private readonly curBgTint = new THREE.Color(CONSERVATORY_LIGHTS.morning.bgTint);
  private readonly curShadowTint = new THREE.Color(CONSERVATORY_LIGHTS.morning.shadowTint);
  private readonly curSunColor = new THREE.Color(CONSERVATORY_LIGHTS.morning.sunColor);
  private readonly curAmbientTint = new THREE.Color(CONSERVATORY_LIGHTS.morning.ambientTint);
  private readonly curKeyColor = new THREE.Color(CONSERVATORY_LIGHTS.morning.keyColor);
  private readonly curRim = new THREE.Color(CONSERVATORY_LIGHTS.morning.rimColor);
  private readonly curPetalColor = new THREE.Color(CONSERVATORY_LIGHTS.morning.petalColor);
  private readonly curFireflyColor = new THREE.Color(CONSERVATORY_LIGHTS.morning.fireflyColor);
  private readonly tmpColor = new THREE.Color();
  private readonly tmpRimTarget = new THREE.Color();
  private readonly tmpMoodRim = new THREE.Color();
  private curBgExposure = CONSERVATORY_LIGHTS.morning.bgExposure;
  private curBeamStrength = CONSERVATORY_LIGHTS.morning.beamStrength;
  private curVignette = CONSERVATORY_LIGHTS.morning.vignetteStrength;
  private curKeyStrength = CONSERVATORY_LIGHTS.morning.keyStrength;
  private curRimStrength = CONSERVATORY_LIGHTS.morning.rimStrength;
  private curPetalOpacity = CONSERVATORY_LIGHTS.morning.petalOpacity;
  private curFireflyOpacity = CONSERVATORY_LIGHTS.morning.fireflyOpacity;

  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  private resizeObserver: ResizeObserver | null = null;
  private lastViewportW = 0;
  private lastViewportH = 0;
  private readonly demoMode: string | null = null;
  private demoHeartsSpawned = false;
  private loadSeq = 0;
  private rafId = 0;
  private elapsed = 0;
  private lastTimeMs = performance.now();
  private disposed = false;

  constructor(
    container: HTMLElement,
    sampleLipSync: () => LipSyncFrame,
    callbacks: HaerinCustom3DEngineCallbacks = {},
    initialStyle: HaerinStyleId = 'haerin_360',
    initialPreset: CameraPreset = 'portrait',
    initialLight: StudioLightMode = 'morning',
  ) {
    this.container = container;
    this.sampleLipSync = sampleLipSync;
    this.callbacks = callbacks;
    this.cameraPreset = initialPreset;
    this.lightMode = initialLight;

    const initL = CONSERVATORY_LIGHTS[initialLight] ?? CONSERVATORY_LIGHTS.morning;
    this.curBgTint.setHex(initL.bgTint);
    this.curShadowTint.setHex(initL.shadowTint);
    this.curSunColor.setHex(initL.sunColor);
    this.curAmbientTint.setHex(initL.ambientTint);
    this.curKeyColor.setHex(initL.keyColor);
    this.curRim.setHex(initL.rimColor);
    this.curPetalColor.setHex(initL.petalColor);
    this.curFireflyColor.setHex(initL.fireflyColor);
    this.curBgExposure = initL.bgExposure;
    this.curBeamStrength = initL.beamStrength;
    this.curVignette = initL.vignetteStrength;
    this.curKeyStrength = initL.keyStrength;
    this.curRimStrength = initL.rimStrength;
    this.curPetalOpacity = initL.petalOpacity;
    this.curFireflyOpacity = initL.fireflyOpacity;

    const qp = new URLSearchParams(window.location.search).get('demo');
    this.demoMode = qp ? qp.toLowerCase() : null;
    if (this.demoMode?.startsWith('angle_')) {
      const parsed = Number.parseFloat(this.demoMode.replace('angle_', ''));
      if (Number.isFinite(parsed)) {
        const norm = ((parsed % 360) + 360) % 360;
        this.orbitAngleDeg = norm;
        this.targetOrbitDeg = norm;
      }
    }
    // Dev-only QA handle (stripped from production builds): lets a harness fire gestures and poses
    if (import.meta.env.DEV) {
      (window as unknown as { __rinAvatar?: HaerinCustom3DEngine }).__rinAvatar = this;
    }

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    const dpr = Math.min(window.devicePixelRatio || 1, width < 640 ? 1.5 : 1.75);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);
    this.lastViewportW = width;
    this.lastViewportH = height;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.cursor = 'grab';
    this.renderer.domElement.style.touchAction = 'none';
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(32, width / height, 0.1, 30);
    this.camera.position.set(0, 0.36, 2.08);

    // Lights for optional dropped .GLB / .GLTF 3D models
    this.glbKeyLight.position.set(1.6, 2.6, 2.8);
    this.glbRimLight.position.set(-1.8, 1.8, -2.0);
    this.scene.add(this.glbHemiLight, this.glbKeyLight, this.glbRimLight);

    const dbSize = new THREE.Vector2();
    this.renderer.getDrawingBufferSize(dbSize);

    // 1) Floral Conservatory 2.5D Parallax Backdrop Shader (full screen cover, dynamic time-of-day grading!)
    this.bgUniforms = {
      uBgMap: { value: null },
      uHasBgMap: { value: 0 },
      uResolution: { value: dbSize },
      uBgAspect: { value: 16 / 9 },
      uParallax: { value: new THREE.Vector2(0, 0) },
      uBgTint: { value: this.curBgTint.clone() },
      uBgExposure: { value: this.curBgExposure },
      uShadowTint: { value: this.curShadowTint.clone() },
      uSunColor: { value: this.curSunColor.clone() },
      uBeamStrength: { value: this.curBeamStrength },
      uVignetteStrength: { value: this.curVignette },
      uTime: { value: 0 },
    };

    const skyBackdrop = new THREE.Mesh(
      new THREE.PlaneGeometry(34, 24),
      new THREE.ShaderMaterial({
        depthWrite: false,
        uniforms: this.bgUniforms,
        vertexShader: `
          void main() {
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform sampler2D uBgMap;
          uniform float uHasBgMap;
          uniform vec2 uResolution;
          uniform float uBgAspect;
          uniform vec2 uParallax;
          uniform vec3 uBgTint;
          uniform float uBgExposure;
          uniform vec3 uShadowTint;
          uniform vec3 uSunColor;
          uniform float uBeamStrength;
          uniform float uVignetteStrength;
          uniform float uTime;

          void main() {
            vec2 sUv = gl_FragCoord.xy / max(uResolution, vec2(1.0));
            float viewAspect = uResolution.x / max(uResolution.y, 1.0);

            // True object-cover framing + subtle 2.5D inverse parallax
            float zoom = 1.06;
            vec2 bgUv = (sUv - 0.5) / zoom;
            if (viewAspect > uBgAspect) {
              bgUv.y *= uBgAspect / viewAspect;
            } else {
              bgUv.x *= viewAspect / uBgAspect;
            }
            bgUv += 0.5 - uParallax * 0.020;
            bgUv = clamp(bgUv, vec2(0.002), vec2(0.998));

            vec3 baseCol;
            if (uHasBgMap > 0.5) {
              baseCol = texture2D(uBgMap, bgUv).rgb;
            } else {
              baseCol = mix(vec3(0.84, 0.89, 0.98), vec3(0.96, 0.93, 0.98), sUv.y);
            }

            // Detect sky vs conservatory architecture/flowers so Moonlit & Twilight transform atmosphere authentically!
            float lum = dot(baseCol, vec3(0.299, 0.587, 0.114));
            float skyMask = smoothstep(0.66, 0.96, lum) * smoothstep(0.28, 0.82, bgUv.y);

            vec3 graded = baseCol * uBgTint * uBgExposure;
            // Smooth shadow & twilight sky tinting
            graded = mix(graded, mix(uShadowTint, graded * 0.82, 0.35), skyMask * (1.0 - smoothstep(0.60, 1.02, uBgExposure)) * 0.65);

            // Subtle dreamy soft arch center aura so foreground subject reads effortlessly
            vec2 archD = (sUv - vec2(0.5, 0.54)) * vec2(1.25, 1.0);
            float archGlow = exp(-dot(archD, archD) * 2.8);
            graded += uSunColor * archGlow * 0.12;

            // Animated diagonal sunbeams / moonbeams streaming through conservatory arch
            vec2 rayOrg = sUv - vec2(0.32, 1.12);
            float ang = rayOrg.x / max(0.20, -rayOrg.y);
            float b1 = pow(max(0.0, cos((ang - 0.18 + sin(uTime * 0.32) * 0.03) * 4.2)), 4.0);
            float b2 = pow(max(0.0, cos((ang + 0.24 - cos(uTime * 0.26) * 0.04) * 5.6)), 5.0);
            float bMask = smoothstep(0.12, 0.94, sUv.y) * exp(-abs(sUv.x - 0.48) * 1.4);
            graded += uSunColor * (b1 * 0.52 + b2 * 0.34) * bMask * uBeamStrength;

            // Gentle cinematic outer vignette (stronger in Twilight/Moonlit, ultra-subtle in Morning)
            float edgeD = length((sUv - 0.5) * vec2(1.15, 1.0));
            float vig = smoothstep(0.38, 0.92, edgeD) * uVignetteStrength;
            graded = mix(graded, uShadowTint * 0.45, vig);

            gl_FragColor = vec4(clamp(graded, 0.0, 1.0), 1.0);
          }
        `,
      }),
    );
    skyBackdrop.position.z = -3.8;
    this.scene.add(skyBackdrop);

    // 2) GPU-Driven Drifting Conservatory Petals & Moonlight Fireflies (0ms CPU overhead per frame!)
    this.sparkleTex = this.createSparkleTexture();
    this.heartTex = this.createHeartTexture();
    this.petalTex = this.createPetalTexture();

    const makeGpuParticleMaterial = (map: THREE.Texture, color: THREE.Color, opacity: number, sizePx: number, isAdditive: boolean, mode: 'petal' | 'firefly') =>
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: isAdditive ? THREE.AdditiveBlending : THREE.NormalBlending,
        uniforms: {
          uMap: { value: map },
          uColor: { value: color.clone() },
          uOpacity: { value: opacity },
          uTime: { value: 0 },
          uPointSize: { value: sizePx * dpr },
        },
        vertexShader: mode === 'petal' ? `
          attribute vec3 aSeed;
          uniform float uTime;
          uniform float uPointSize;
          varying float vFade;
          void main() {
            vec3 p = position;
            float speedY = 0.14 + aSeed.x * 0.12;
            p.y = mod(p.y - uTime * speedY + 1.7, 3.4) - 1.7;
            p.x = mod(p.x + uTime * (0.06 + aSeed.y * 0.05) + sin(uTime * 0.8 + aSeed.z * 6.28) * 0.14 + 2.4, 4.8) - 2.4;
            vFade = smoothstep(-1.7, -1.25, p.y) * (1.0 - smoothstep(1.25, 1.7, p.y));
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_PointSize = uPointSize / max(0.8, -mv.z);
            gl_Position = projectionMatrix * mv;
          }
        ` : `
          attribute vec3 aSeed;
          uniform float uTime;
          uniform float uPointSize;
          varying float vFade;
          void main() {
            vec3 p = position;
            p.x += sin(uTime * 0.45 + aSeed.x * 6.28) * 0.16;
            p.y += cos(uTime * 0.38 + aSeed.y * 6.28) * 0.12;
            vFade = 0.65 + 0.35 * sin(uTime * (1.5 + aSeed.z * 1.4) + aSeed.x * 6.28);
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_PointSize = uPointSize / max(0.8, -mv.z);
            gl_Position = projectionMatrix * mv;
          }
        `,
        fragmentShader: `
          uniform sampler2D uMap;
          uniform vec3 uColor;
          uniform float uOpacity;
          varying float vFade;
          void main() {
            vec4 t = texture2D(uMap, gl_PointCoord);
            float a = t.a * uOpacity * vFade;
            if (a < 0.01) discard;
            gl_FragColor = vec4(t.rgb * uColor, a);
          }
        `,
      });

    const petalCount = 48;
    const petalPos = new Float32Array(petalCount * 3);
    const petalSeeds = new Float32Array(petalCount * 3);
    for (let i = 0; i < petalCount; i++) {
      petalPos[i * 3 + 0] = (Math.random() - 0.5) * 4.8;
      petalPos[i * 3 + 1] = (Math.random() - 0.5) * 3.4;
      petalPos[i * 3 + 2] = -2.2 + Math.random() * 2.0;
      petalSeeds[i * 3 + 0] = Math.random();
      petalSeeds[i * 3 + 1] = Math.random();
      petalSeeds[i * 3 + 2] = Math.random();
    }
    const petalGeo = new THREE.BufferGeometry();
    petalGeo.setAttribute('position', new THREE.BufferAttribute(petalPos, 3));
    petalGeo.setAttribute('aSeed', new THREE.BufferAttribute(petalSeeds, 3));
    this.petalMat = makeGpuParticleMaterial(this.petalTex, this.curPetalColor, this.curPetalOpacity, 28, false, 'petal');
    this.petalPoints = new THREE.Points(petalGeo, this.petalMat);
    this.scene.add(this.petalPoints);

    const ffCount = 80;
    const ffPos = new Float32Array(ffCount * 3);
    const ffSeeds = new Float32Array(ffCount * 3);
    for (let i = 0; i < ffCount; i++) {
      ffPos[i * 3 + 0] = (Math.random() - 0.5) * 4.8;
      ffPos[i * 3 + 1] = (Math.random() - 0.5) * 3.4;
      ffPos[i * 3 + 2] = -2.3 + Math.random() * 2.1;
      ffSeeds[i * 3 + 0] = Math.random();
      ffSeeds[i * 3 + 1] = Math.random();
      ffSeeds[i * 3 + 2] = Math.random();
    }
    const ffGeo = new THREE.BufferGeometry();
    ffGeo.setAttribute('position', new THREE.BufferAttribute(ffPos, 3));
    ffGeo.setAttribute('aSeed', new THREE.BufferAttribute(ffSeeds, 3));
    this.fireflyMat = makeGpuParticleMaterial(this.sparkleTex, this.curFireflyColor, this.curFireflyOpacity, 30, true, 'firefly');
    this.fireflyPoints = new THREE.Points(ffGeo, this.fireflyMat);
    this.scene.add(this.fireflyPoints);

    this.scene.add(this.charGroup);
    this.scene.add(this.burstGroup);

    window.addEventListener('resize', this.handleResize);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.handleResize());
      this.resizeObserver.observe(this.container);
    }
    this.container.addEventListener('pointermove', this.handlePointerMove);
    this.container.addEventListener('pointerleave', this.handlePointerLeave);
    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.addEventListener('wheel', this.handleWheel, { passive: false });
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerCancel);
    this.renderer.domElement.addEventListener('dblclick', this.handleDoubleClick);

    void this.setStyle(initialStyle);
    this.animate();
  }

  private createSparkleTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 32, 1, 32, 32, 30);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.32, 'rgba(235,230,255,0.72)');
    g.addColorStop(1, 'rgba(200,210,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createPetalTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    ctx.translate(32, 32);
    ctx.rotate(-0.35);
    const g = ctx.createRadialGradient(-4, -4, 2, 0, 0, 24);
    g.addColorStop(0, 'rgba(255,255,255,0.95)');
    g.addColorStop(0.55, 'rgba(255,222,235,0.86)');
    g.addColorStop(1, 'rgba(255,200,222,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(0, 0, 14, 22, 0, 0, Math.PI * 2);
    ctx.fill();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createHeartTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#ff84b6';
    ctx.shadowColor = '#ff72ad';
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.moveTo(32, 50);
    ctx.bezierCurveTo(10, 36, 8, 16, 22, 14);
    ctx.bezierCurveTo(29, 13, 32, 20, 32, 22);
    ctx.bezierCurveTo(32, 20, 35, 13, 42, 14);
    ctx.bezierCurveTo(56, 16, 54, 36, 32, 50);
    ctx.fill();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private spawnReactionBurst(kind: 'heart' | 'sparkle', count = 7): void {
    const tex = kind === 'heart' ? this.heartTex : this.sparkleTex;
    const eyeWorldY = this.activeRig
      ? (0.5 - 0.5 * (this.activeRig.eyeL.v + this.activeRig.eyeR.v)) * 2.0
      : 0.60;
    for (let i = 0; i < count; i++) {
      const mat = new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        opacity: 0.92,
        depthWrite: false,
        blending: kind === 'sparkle' ? THREE.AdditiveBlending : THREE.NormalBlending,
      });
      const sp = new THREE.Sprite(mat);
      const s = 0.056 + Math.random() * 0.036;
      sp.scale.set(s, s, 1);
      const side = i % 2 === 0 ? -1 : 1;
      sp.position.set(
        side * (0.24 + Math.random() * 0.22),
        eyeWorldY - 0.12 + Math.random() * 0.34,
        0.16 + Math.random() * 0.08,
      );
      this.burstGroup.add(sp);
      this.bursts.push({
        sprite: sp,
        vel: new THREE.Vector3(
          side * (0.04 + Math.random() * 0.08),
          0.16 + Math.random() * 0.14,
          0,
        ),
        age: 0,
        life: 1.3 + Math.random() * 0.65,
      });
    }
  }

  private reportOrbitIfChanged(): void {
    const signed = Math.round(shortestAngleDeltaDeg(0, this.orbitAngleDeg));
    if (Math.abs(signed - this.lastReportedOrbitDeg) >= 3) {
      this.lastReportedOrbitDeg = signed;
      this.callbacks.onOrbitAngleChange?.(signed);
    }
  }

  resetOrbitToFront(): void {
    this.orbitMode = 'settle';
    this.targetOrbitDeg = Math.round(this.orbitAngleDeg / 360) * 360;
  }

  /** Where the turntable may rest: on a real keyframe (crisp, never mid-morph) or anywhere for a GLB model. */
  private restAngleFor(deg: number): number {
    if (this.glbRoot) return deg;
    const hasMorph = Number(this.charUniforms?.uHasMorph?.value ?? 0) > 0.5;
    const step = hasMorph ? 360 / Math.max(1, this.kfCount) : 360;
    return Math.round(deg / step) * step;
  }

  /** Pointer velocity (deg/s) over the last ~100 ms of the drag; 0 if the pointer was held still. */
  private releaseVelocityDegPerSec(now: number): number {
    const samples = this.dragSamples;
    if (samples.length < 2) return 0;
    const last = samples[samples.length - 1];
    if (now - last.t > DRAG_HOLD_STILL_MS) return 0;
    let first = samples[0];
    for (const sample of samples) {
      if (last.t - sample.t <= DRAG_VELOCITY_WINDOW_MS) {
        first = sample;
        break;
      }
    }
    const span = (last.t - first.t) / 1000;
    if (span < 0.01) return 0;
    return THREE.MathUtils.clamp((last.deg - first.deg) / span, -1080, 1080);
  }

  private endDrag(allowFling: boolean): void {
    this.isDragging = false;
    this.renderer.domElement.style.cursor = 'grab';
    const vel = allowFling ? this.releaseVelocityDegPerSec(performance.now()) : 0;
    this.dragSamples.length = 0;
    this.orbitMode = 'settle';
    if (this.demoMode) return;
    const projected = this.targetOrbitDeg + THREE.MathUtils.clamp(vel * ORBIT_FLING_TIME, -360, 360);
    this.targetOrbitDeg = this.restAngleFor(projected);
  }

  async setStyle(styleId: HaerinStyleId): Promise<void> {
    const meta = HAERIN_STYLES.find((s) => s.id === styleId) ?? HAERIN_STYLES[0];
    const seq = ++this.loadSeq;
    this.callbacks.onLoadingChange?.(true);
    try {
      const resp = await fetch(meta.rigUrl);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as RigFileJson;
      if (this.disposed || seq !== this.loadSeq) return;

      const hasMorphUrls = Boolean(data.kfAtlasUrl && data.fieldUrl);
      const [frontTex, kfTex, fieldTex, dTex, bTex] = await Promise.all([
        this.texLoader.loadAsync(data.characterUrl),
        hasMorphUrls ? this.texLoader.loadAsync(data.kfAtlasUrl!) : Promise.resolve(null),
        hasMorphUrls ? this.texLoader.loadAsync(data.fieldUrl!) : Promise.resolve(null),
        this.texLoader.loadAsync(data.depthUrl),
        data.backgroundUrl ? this.texLoader.loadAsync(data.backgroundUrl) : Promise.resolve(null),
      ]);

      if (this.disposed || seq !== this.loadSeq) {
        frontTex.dispose();
        kfTex?.dispose();
        fieldTex?.dispose();
        dTex.dispose();
        bTex?.dispose();
        return;
      }

      const maxAniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
      const setupColorTex = (tex: THREE.Texture, aniso = false) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.generateMipmaps = false;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        if (aniso) tex.anisotropy = maxAniso;
      };
      const setupDataTex = (tex: THREE.Texture) => {
        tex.colorSpace = THREE.NoColorSpace;
        tex.premultiplyAlpha = false;
        tex.generateMipmaps = false;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
      };

      setupColorTex(frontTex, true);
      if (kfTex) setupColorTex(kfTex, false);
      if (fieldTex) setupDataTex(fieldTex);
      dTex.minFilter = THREE.LinearFilter;
      dTex.magFilter = THREE.LinearFilter;

      if (bTex) {
        bTex.colorSpace = THREE.SRGBColorSpace;
        bTex.anisotropy = maxAniso;
        this.bgTex?.dispose();
        this.bgTex = bTex;
        this.bgUniforms.uBgMap.value = bTex;
        this.bgUniforms.uHasBgMap.value = 1;
        const img = bTex.image as HTMLImageElement;
        if (img?.width && img?.height) {
          this.bgUniforms.uBgAspect.value = img.width / img.height;
        }
      }

      const morph: TurntableMorph | null =
        kfTex && fieldTex
          ? {
              kfTex,
              fieldTex,
              kfCount: data.keyframeCount ?? 16,
              atlasCols: data.atlasCols ?? 4,
              atlasRows: data.atlasRows ?? 4,
              cellWidth: data.cellWidth ?? 640,
              cellHeight: data.cellHeight ?? 960,
              fieldWidth: data.fieldWidth ?? 160,
              fieldHeight: data.fieldHeight ?? 240,
              fieldRangeX: data.fieldRangeX ?? 0.2,
              fieldRangeY: data.fieldRangeY ?? 0.033333,
              dissolveSoft: data.dissolveSoft ?? 0.15,
              dissolveSharp: data.dissolveSharp ?? 0.025,
            }
          : null;

      this.clearGlbModel();
      this.mountLive2DMesh(frontTex, morph, dTex, data.rig);
      this.callbacks.onStyleChanged?.(meta);
      this.callbacks.onLoadingChange?.(false);
    } catch (err) {
      console.error('[HaerinCustom3DEngine] Failed to load Haerin 360:', err);
      if (!this.disposed && seq === this.loadSeq) {
        this.callbacks.onLoadingChange?.(false);
      }
    }
  }

  async loadCustomGlbFile(file: File): Promise<void> {
    if (/\.(glb|gltf)$/i.test(file.name)) {
      this.callbacks.onLoadingChange?.(true);
      const url = URL.createObjectURL(file);
      try {
        const gltf = await this.gltfLoader.loadAsync(url);
        if (this.disposed) return;

        this.disposeActiveMesh();
        this.clearGlbModel();

        const root = gltf.scene;
        const box = new THREE.Box3().setFromObject(root);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);

        const maxDim = Math.max(0.001, size.y || size.length());
        const normScale = 1.85 / maxDim;
        root.scale.setScalar(normScale);
        root.position.set(-center.x * normScale, -center.y * normScale, -center.z * normScale);

        this.glbRoot = root;
        this.charGroup.add(root);
        this.orbitAngleDeg = 0;
        this.targetOrbitDeg = 0;
        this.orbitVelDeg = 0;
        this.cameraPreset = 'orbit';
        this.setCameraPreset('orbit', true);
        this.callbacks.onInteractionToast?.(`Model 3D "${file.name}" dimuat (drag untuk putar 360°)`);
      } catch (err) {
        console.error('[HaerinCustom3DEngine] Failed to load GLB:', err);
        this.callbacks.onInteractionToast?.(`Gagal memuat file 3D "${file.name}"`);
      } finally {
        URL.revokeObjectURL(url);
        this.callbacks.onLoadingChange?.(false);
      }
      return;
    }

    if (!/\.(png|jpe?g|webp)$/i.test(file.name)) {
      this.callbacks.onInteractionToast?.('Unggah file .glb / .gltf atau gambar portrait (.png / .jpg / .webp)');
      return;
    }

    const url = URL.createObjectURL(file);
    try {
      const cTex = await this.texLoader.loadAsync(url);
      cTex.colorSpace = THREE.SRGBColorSpace;
      const img = cTex.image as HTMLImageElement;
      const aspect = (img?.width || 768) / Math.max(1, img?.height || 1152);
      const dc = document.createElement('canvas');
      dc.width = 128;
      dc.height = 128;
      const dctx = dc.getContext('2d')!;
      const g = dctx.createRadialGradient(64, 46, 8, 64, 64, 62);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(1, '#303030');
      dctx.fillStyle = g;
      dctx.fillRect(0, 0, 128, 128);
      const dTex = new THREE.CanvasTexture(dc);
      const rig: RigSpec = {
        width: img?.width || 768,
        height: img?.height || 1152,
        aspect,
        fullBody: aspect < 0.85,
        faceCx: 0.5,
        faceW: 0.18,
        headTopV: 0.06,
        eyeL: { u: 0.455, v: 0.195, rx: 0.025, ry: 0.009 },
        eyeR: { u: 0.545, v: 0.195, rx: 0.025, ry: 0.009 },
        mouth: { u: 0.5, v: 0.256, rx: 0.022, ry: 0.0065 },
        chinV: 0.281,
        neckV: 0.302,
        shoulderV: 0.346,
        skinRGB: [0.90, 0.74, 0.71],
        lipRGB: [0.78, 0.41, 0.39],
      };
      this.clearGlbModel();
      this.orbitAngleDeg = 0;
      this.targetOrbitDeg = 0;
      this.orbitVelDeg = 0;
      this.mountLive2DMesh(cTex, null, dTex, rig);
      this.callbacks.onInteractionToast?.(`Portrait "${file.name}" siap dianimasikan`);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  private clearGlbModel(): void {
    if (!this.glbRoot) return;
    this.charGroup.remove(this.glbRoot);
    this.glbRoot.traverse((obj) => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        mats.forEach((m) => m?.dispose());
      }
    });
    this.glbRoot = null;
  }

  private mountLive2DMesh(
    frontTex: THREE.Texture,
    morph: TurntableMorph | null,
    dTex: THREE.Texture,
    rig: RigSpec,
  ): void {
    this.disposeActiveMesh();

    this.frontTex = frontTex;
    this.morphTextures = morph ? [morph.kfTex, morph.fieldTex] : [];
    this.kfCount = Math.max(1, morph?.kfCount ?? 16);
    this.depthTex = dTex;
    this.activeRig = rig;

    const planeH = 2.0;
    const planeW = planeH * rig.aspect;
    const geo = new THREE.PlaneGeometry(planeW, planeH, 48, 64);

    const uniforms: Record<string, THREE.IUniform> = {
      uCharMap: { value: frontTex },
      uKfAtlas: { value: morph?.kfTex ?? frontTex },
      uMorphField: { value: morph?.fieldTex ?? frontTex },
      uHasMorph: { value: morph ? 1 : 0 },
      uKfCount: { value: this.kfCount },
      uPairIdx: { value: 0 },
      uPairT: { value: 0 },
      uOrbitSin: { value: 0 },
      uAtlasGrid: { value: new THREE.Vector2(morph?.atlasCols ?? 4, morph?.atlasRows ?? 4) },
      uCellPad: {
        value: new THREE.Vector2(0.5 / Math.max(1, morph?.cellWidth ?? 640), 0.5 / Math.max(1, morph?.cellHeight ?? 960)),
      },
      uFieldPad: {
        value: new THREE.Vector2(0.5 / Math.max(1, morph?.fieldWidth ?? 160), 0.5 / Math.max(1, morph?.fieldHeight ?? 240)),
      },
      uFieldRange: { value: new THREE.Vector2(morph?.fieldRangeX ?? 0.2, morph?.fieldRangeY ?? 0.033333) },
      uDissolveHW: { value: new THREE.Vector2(morph?.dissolveSoft ?? 0.15, morph?.dissolveSharp ?? 0.025) },
      uFaceRigWeight: { value: 1 },
      uDepthMap: { value: dTex },
      uTexelSize: { value: new THREE.Vector2(1 / rig.width, 1 / rig.height) },
      uAspect: { value: rig.aspect },
      uTime: { value: 0 },
      uBreath: { value: 0 },
      uFaceCx: { value: rig.faceCx },
      uFaceW: { value: rig.faceW },
      uHeadTopV: { value: rig.headTopV },
      uNeckV: { value: rig.neckV },
      uShoulderV: { value: rig.shoulderV },
      uHeadYaw: { value: 0 },
      uHeadPitch: { value: 0 },
      uHeadRoll: { value: 0 },
      uBodySway: { value: 0 },
      uBodyBounce: { value: 0 },
      uHairSwingX: { value: 0 },
      uHairBounceY: { value: 0 },
      uArmLiftL: { value: 0 },
      uArmLiftR: { value: 0 },
      uArmSwayL: { value: 0 },
      uArmSwayR: { value: 0 },
      uShoulderLift: { value: 0 },
      uRigidLean: { value: 0 },
      uRigidHop: { value: 0 },
      uRigidScale: { value: 1 },
      uEyeL: { value: new THREE.Vector4(rig.eyeL.u, rig.eyeL.v, rig.eyeL.rx, rig.eyeL.ry) },
      uEyeR: { value: new THREE.Vector4(rig.eyeR.u, rig.eyeR.v, rig.eyeR.rx, rig.eyeR.ry) },
      uMouth: { value: new THREE.Vector4(rig.mouth.u, rig.mouth.v, rig.mouth.rx, rig.mouth.ry) },
      uSkinRGB: { value: new THREE.Vector3(...rig.skinRGB) },
      uLipRGB: { value: new THREE.Vector3(...rig.lipRGB) },
      uAmbientTint: { value: this.curAmbientTint.clone() },
      uRimColor: { value: this.curRim.clone() },
      uLightKeyColor: { value: this.curKeyColor.clone() },
      uLightKeyStrength: { value: this.curKeyStrength },
      uRimStrength: { value: this.curRimStrength },
      uGaze: { value: new THREE.Vector2(0, 0) },
      uBlinkL: { value: 0 },
      uBlinkR: { value: 0 },
      uHappyEyes: { value: 0 },
      uEyeSmile: { value: 0.24 },
      uEyeOpen: { value: 0.22 },
      uMouthOpen: { value: 0 },
      uMouthWidth: { value: 0.5 },
      uSmile: { value: 0.42 },
      uBlush: { value: 0.05 },
      uBrowSkep: { value: 0 },
      uBrowUp: { value: 0.14 },
      uBrowConcern: { value: 0 },
      uLidOn: { value: rig.lids ? 1 : 0 },
      uLidL: { value: new THREE.Vector4(...(rig.lids?.eyeL ?? [0, 0, 1, 0])) },
      uLidR: { value: new THREE.Vector4(...(rig.lids?.eyeR ?? [0, 0, 1, 0])) },
      uLidUp: { value: new THREE.Vector4(...(rig.lids?.upper ?? [0, 0, 0, 1])) },
      uLidLo: { value: new THREE.Vector4(...(rig.lids?.lower ?? [0, 0, 0, 1])) },
      uLidMisc: {
        value: new THREE.Vector3(rig.lids?.linerV ?? 0.003, rig.lids?.happyLiftV ?? 0.003, rig.lids?.closeMarginV ?? 0.0007),
      },
      uLipOn: { value: rig.lips ? 1 : 0 },
      uLip0: {
        value: new THREE.Vector4(rig.lips?.cx ?? 0.5, rig.lips?.seamV ?? 0.25, rig.lips?.halfW ?? 0.03, rig.lips?.upperV ?? 0.006),
      },
      uLip1: {
        value: new THREE.Vector4(rig.lips?.lowerV ?? 0.01, rig.lips?.dropV ?? 0.006, rig.lips?.liftV ?? 0.001, rig.lips?.jawEndV ?? 0.29),
      },
      uLip2: { value: new THREE.Vector4(rig.lips?.seamDipV ?? 0, rig.lips?.seamDipU ?? 0.005, rig.lips?.seamSkipV ?? 0, 0) },
    };

    const mat = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: LIVE2D_VERTEX_SHADER,
      fragmentShader: LIVE2D_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: true,
      side: THREE.DoubleSide,
    });

    this.charMesh = new THREE.Mesh(geo, mat);
    this.charUniforms = uniforms;
    this.charGroup.add(this.charMesh);

    this.setCameraPreset(this.cameraPreset, true);
  }

  playInteractivePose(pose: InteractivePoseId, showToast = true): void {
    this.callbacks.onActivePoseChange?.(pose);
    if (pose === 'spin') {
      this.activePose = 'spin';
      this.poseTimer = 0;
      this.poseDuration = 4.2;
      this.orbitVelDeg = 0;
      this.orbitMode = 'settle';
      this.spinBaseAngleDeg = this.orbitAngleDeg;
      this.targetOrbitDeg = this.orbitAngleDeg;
      this.spawnReactionBurst('sparkle', 8);
      if (showToast) {
        this.callbacks.onInteractionToast?.('360° Continuous Flow Showcase');
      }
      return;
    }

    if (pose === 'headpat') {
      this.resetOrbitToFront();
      this.headpatTimer = 3.4;
      this.activePose = 'headpat';
      this.poseTimer = 0;
      this.poseDuration = 3.4;
      this.hairBounceVel += 0.52;
      this.spawnReactionBurst('heart', 8);
      if (showToast) {
        this.callbacks.onInteractionToast?.('"Ehehe~ makasih ya!"');
      }
      return;
    }

    this.poseSide = Math.random() < 0.5 ? -1 : 1;
    if (pose === 'shoot' || pose === 'greeting' || pose === 'peace') {
      this.resetOrbitToFront();
    } else if (pose === 'dance' || pose === 'model') {
      // Acted on the real 360° views around the nearest front (blended in from wherever the turntable is)
      this.beginTurnActing();
    }

    this.activePose = pose;
    this.poseTimer = 0;
    this.poseDuration =
      pose === 'dance' ? 4.4 : pose === 'model' ? 3.4 : pose === 'shoot' ? 2.6 : 3.0;
    if (pose === 'peace' || pose === 'model' || pose === 'greeting' || pose === 'dance') {
      this.spawnReactionBurst('sparkle', 7);
    } else if (pose === 'shoot') {
      this.spawnReactionBurst('heart', 6);
    }

    if (showToast) {
      const labels: Record<Exclude<InteractivePoseId, 'headpat' | 'spin'>, string> = {
        greeting: '"Hai! Aku Rin, siap bantu atur fokus kamu hari ini~"',
        peace: '"Satu langkah kecil dulu ya biar kelar!"',
        model: 'Conservatory Charm',
        dance: 'Rhythm Groove',
        shoot: '"Semangat kerjain targetnya!"',
      };
      this.callbacks.onInteractionToast?.(labels[pose]);
    }
  }

  setLightMode(mode: StudioLightMode): void {
    this.lightMode = mode;
  }

  setEmotion(emotion: AvatarEmotion): void {
    this.activeEmotion = emotion;
  }

  setThinking(thinking: boolean): void {
    this.isThinking = thinking;
  }

  setListening(listening: boolean): void {
    if (listening && !this.isListening) {
      this.listenNodTimer = 1.4;
    }
    this.isListening = listening;
  }

  triggerAnimation(anim: AvatarAnimation): void {
    if (anim === 'wave') {
      this.playInteractivePose('greeting', false);
      return;
    }
    if (anim === 'clap') {
      this.playInteractivePose('peace', false);
      return;
    }
    if (!this.activePose) this.poseSide = Math.random() < 0.5 ? -1 : 1;
    if (anim === 'shake_head') this.beginTurnActing();
    this.microGesture = anim;
    this.microGestureTimer = 0;
    this.microGestureDuration = anim === 'shake_head' ? 1.4 : anim === 'nod' ? 1.2 : 1.65;
  }

  private beginTurnActing(): void {
    this.poseStartAngleDeg = this.orbitAngleDeg;
    this.poseBaseAngleDeg = Math.round(this.orbitAngleDeg / 360) * 360;
    this.orbitMode = 'settle';
  }

  /** Poses that drive the turntable themselves (the pointer/wheel takes over by cancelling them). */
  private isTurnActing(): boolean {
    return (
      this.activePose === 'dance' ||
      this.activePose === 'model' ||
      (!this.activePose && this.microGesture === 'shake_head')
    );
  }

  private cancelTurnActing(): void {
    if (this.activePose === 'spin' || this.activePose === 'dance' || this.activePose === 'model') {
      this.activePose = null;
      this.poseTimer = 0;
      this.callbacks.onActivePoseChange?.(null);
    }
    if (this.microGesture === 'shake_head') this.microGesture = 'idle';
  }

  /** Turntable offset (deg from the acting front) for poses acted with the real 360° views, else null. */
  private actingTurnDeg(): number | null {
    const s = this.poseSide;
    if (this.activePose === 'dance') {
      const b = DANCE_BEAT_S;
      return turnTrack(
        this.poseTimer,
        [[0.04, 22.5 * s], [2 * b, -22.5 * s], [4 * b, 22.5 * s], [6 * b, 0]],
        0.26,
      );
    }
    if (this.activePose === 'model') {
      return turnTrack(this.poseTimer, [[0.12, 45 * s], [this.poseDuration - 0.95, 0]], 0.62);
    }
    if (!this.activePose && this.microGesture === 'shake_head') {
      const gU = Math.min(1, this.microGestureTimer / this.microGestureDuration);
      return Math.sin(gU * Math.PI * 4.0) * SHAKE_TURN_DEG * poseEnvelope(gU, 0.2, 0.25);
    }
    return null;
  }

  setCameraPreset(preset: CameraPreset, immediate = false): void {
    this.cameraPreset = preset;
    if (this.glbRoot) {
      if (preset === 'closeup') {
        this.camPosTarget.set(0, 0.42, 1.35);
        this.camLookTarget.set(0, 0.40, 0);
      } else if (preset === 'portrait') {
        this.camPosTarget.set(0, 0.22, 2.35);
        this.camLookTarget.set(0, 0.16, 0);
      } else {
        this.camPosTarget.set(0, 0.0, 3.25);
        this.camLookTarget.set(0, 0.0, 0);
      }
      if (immediate) {
        this.camera.position.copy(this.camPosTarget);
        this.camCurrentLook.copy(this.camLookTarget);
        this.camera.lookAt(this.camCurrentLook);
      }
      return;
    }

    const rig = this.activeRig;
    const rigAspect = rig?.aspect ?? 0.6667;
    const eyeWorldY = rig ? (0.5 - 0.5 * (rig.eyeL.v + rig.eyeR.v)) * 2.0 : 0.61;
    const crownWorldY = rig ? (0.5 - rig.headTopV) * 2.0 : 0.89;

    const vw = Math.max(1, this.container.clientWidth);
    const vh = Math.max(1, this.container.clientHeight);
    const viewAspect = Math.max(0.38, vw / vh);
    const isPortraitScreen = viewAspect < 0.88;
    const halfFovTan = Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5));
    const zForWidth = (worldW: number) => (worldW * 0.5) / (halfFovTan * viewAspect);

    if (preset === 'closeup') {
      // Intimate head & upper-shoulder portrait framing
      const baseZ = 1.24;
      const desiredW = rigAspect * 1.15;
      const z = isPortraitScreen ? Math.max(baseZ, zForWidth(desiredW)) : baseZ;
      const y = eyeWorldY - 0.03;
      this.camPosTarget.set(0, y, z);
      this.camLookTarget.set(0, y - 0.01, 0);
    } else if (preset === 'portrait') {
      // Classic waist-up conservatory video-call framing
      const baseZ = 2.04;
      const desiredW = rigAspect * 1.48;
      const z = isPortraitScreen ? Math.max(baseZ, zForWidth(desiredW)) : baseZ;
      const y = Math.min(eyeWorldY - 0.18, crownWorldY - (isPortraitScreen ? 0.44 : 0.46));
      this.camPosTarget.set(0, y, z);
      this.camLookTarget.set(0, y, 0);
    } else {
      // Full figure turntable view showing entire pleated skirt & waist buckles cleanly above bottom chat bar
      const baseZ = 3.56;
      const desiredW = rigAspect * 1.72;
      const z = isPortraitScreen ? Math.max(3.26, zForWidth(desiredW)) : baseZ;
      const y = Math.max(-0.08, crownWorldY - (isPortraitScreen ? 0.85 : 0.90));
      this.camPosTarget.set(0, y, z);
      this.camLookTarget.set(0, y, 0);
    }

    if (immediate) {
      this.camera.position.copy(this.camPosTarget);
      this.camCurrentLook.copy(this.camLookTarget);
      this.camera.lookAt(this.camCurrentLook);
    }
  }

  private handleResize = (): void => {
    const w = Math.max(this.container.clientWidth, 1);
    const h = Math.max(this.container.clientHeight, 1);
    if (w === this.lastViewportW && h === this.lastViewportH) return;
    this.lastViewportW = w;
    this.lastViewportH = h;
    const dpr = Math.min(window.devicePixelRatio || 1, w < 640 ? 1.5 : 1.75);
    this.renderer.setPixelRatio(dpr);
    this.petalMat.uniforms.uPointSize.value = 28 * dpr;
    this.fireflyMat.uniforms.uPointSize.value = 30 * dpr;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.renderer.getDrawingBufferSize(this.bgUniforms.uResolution.value);
    if (this.activeRig || this.glbRoot) {
      this.setCameraPreset(this.cameraPreset, false);
    }
  };

  private handlePointerMove = (e: PointerEvent): void => {
    const rect = this.container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    this.pointerX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerY = -(((e.clientY - rect.top) / rect.height) * 2 - 1);
    this.pointerIdleTimer = 0;

    if (this.isDragging) {
      const dx = (e.clientX - this.dragLast.x) / Math.max(220, rect.width);
      const dy = (e.clientY - this.dragLast.y) / Math.max(220, rect.height);
      this.dragLast = { x: e.clientX, y: e.clientY };

      // Drag right -> front turns right; drag left -> front turns left
      this.targetOrbitDeg -= dx * DRAG_DEG_PER_WIDTH;
      const now = performance.now();
      this.dragSamples.push({ t: now, deg: this.targetOrbitDeg });
      while (this.dragSamples.length > 2 && now - this.dragSamples[0].t > DRAG_VELOCITY_WINDOW_MS * 2) {
        this.dragSamples.shift();
      }
      this.dragPitchOffset = THREE.MathUtils.clamp(this.dragPitchOffset - dy * 0.48, -0.32, 0.32);
    }
  };

  private handleWheel = (e: WheelEvent): void => {
    const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const dx = e.deltaX * scale;
    const dy = e.deltaY * scale;
    const raw = Math.abs(dx) > Math.abs(dy) ? dx : dy;
    if (Math.abs(raw) < 0.01) return;
    e.preventDefault();

    if (this.isDragging) return;
    this.cancelTurnActing();
    this.targetOrbitDeg += THREE.MathUtils.clamp(raw, -120, 120) * 0.24;
    this.orbitMode = 'wheel';
    this.lastWheelMs = performance.now();
  };

  private handlePointerLeave = (): void => {
    if (!this.isDragging) {
      this.pointerX = 0;
      this.pointerY = 0;
    }
  };

  private handlePointerDown = (e: PointerEvent): void => {
    this.isDragging = true;
    this.dragLast = { x: e.clientX, y: e.clientY };
    this.pointerDownPos = { x: e.clientX, y: e.clientY };
    this.cancelTurnActing();
    // Catch the turntable where it is right now, then follow the pointer
    this.targetOrbitDeg = this.orbitAngleDeg;
    this.orbitVelDeg *= 0.2;
    this.orbitMode = 'drag';
    this.dragSamples.length = 0;
    this.dragSamples.push({ t: performance.now(), deg: this.targetOrbitDeg });
    try {
      this.renderer.domElement.setPointerCapture(e.pointerId);
    } catch {
      // pointer already released; window pointerup still ends the drag
    }
    this.renderer.domElement.style.cursor = 'grabbing';
  };

  private handlePointerCancel = (): void => {
    if (this.isDragging) this.endDrag(false);
  };

  private handlePointerUp = (e: PointerEvent): void => {
    if (!this.isDragging) return;
    this.endDrag(true);

    const dist = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
    if (dist > 7 || !this.charMesh || !this.activeRig) return;

    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointerNdc.set(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -(((e.clientY - rect.top) / rect.height) * 2 - 1),
    );
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObject(this.charMesh, false);
    if (hits.length === 0 || !hits[0].uv) return;

    const vImg = 1.0 - hits[0].uv.y;
    if (vImg <= this.activeRig.chinV + 0.025) {
      this.playInteractivePose('headpat', true);
    } else {
      const cycle: InteractivePoseId[] = ['greeting', 'peace', 'shoot', 'model', 'spin', 'dance'];
      const next = cycle[this.bodyClickIdx % cycle.length];
      this.bodyClickIdx += 1;
      this.playInteractivePose(next, true);
    }
  };

  private handleDoubleClick = (): void => {
    this.dragPitchOffset = 0;
    this.resetOrbitToFront();
    this.setCameraPreset(this.cameraPreset, false);
  };

  private animate = (frameTimeMs?: number): void => {
    if (this.disposed) return;
    this.rafId = window.requestAnimationFrame(this.animate);

    const cw = Math.max(this.container.clientWidth, 1);
    const ch = Math.max(this.container.clientHeight, 1);
    if (cw !== this.lastViewportW || ch !== this.lastViewportH) {
      this.handleResize();
    }

    // Frame-accurate dt from the rAF timestamp (vsync-aligned, no main-thread jitter)
    const now = typeof frameTimeMs === 'number' ? frameTimeMs : performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTimeMs) / 1000));
    this.lastTimeMs = now;
    this.elapsed += dt;

    const t = this.elapsed;
    const lip = this.sampleLipSync();

    // Speak-to-front focus: automatically turn gently back toward user when speaking
    if (
      lip.isSpeaking &&
      !this.isDragging &&
      this.orbitMode !== 'wheel' &&
      !this.demoMode &&
      this.activePose !== 'spin' &&
      !this.isTurnActing()
    ) {
      const off = Math.abs(shortestAngleDeltaDeg(0, this.targetOrbitDeg));
      if (off > 10) {
        this.resetOrbitToFront();
      }
    }

    // 360° turntable physics: drag / wheel move the target, the angle follows it through a critically
    // damped spring (continuous velocity, no snapping), and comes to rest on the nearest keyframe.
    if (!this.isDragging && this.activePose !== 'spin') {
      const pitchDecay = 1 - Math.exp(-3.4 * dt);
      this.dragPitchOffset = THREE.MathUtils.lerp(this.dragPitchOffset, 0, pitchDecay);
    }
    if (this.orbitMode === 'wheel' && performance.now() - this.lastWheelMs > ORBIT_WHEEL_IDLE_MS) {
      this.orbitMode = 'settle';
      if (!this.demoMode) this.targetOrbitDeg = this.restAngleFor(this.targetOrbitDeg);
    }
    if (this.activePose !== 'spin') {
      const omega =
        this.orbitMode === 'drag' ? ORBIT_DRAG_OMEGA : this.orbitMode === 'wheel' ? ORBIT_WHEEL_OMEGA : ORBIT_SETTLE_OMEGA;
      [this.orbitAngleDeg, this.orbitVelDeg] = springStep(
        this.orbitAngleDeg,
        this.orbitVelDeg,
        this.targetOrbitDeg,
        omega,
        dt,
      );
      if (
        this.orbitMode === 'settle' &&
        Math.abs(this.targetOrbitDeg - this.orbitAngleDeg) < 0.01 &&
        Math.abs(this.orbitVelDeg) < 0.05
      ) {
        this.orbitAngleDeg = this.targetOrbitDeg;
        this.orbitVelDeg = 0;
      }
    }

    if (this.headpatTimer > 0) this.headpatTimer = Math.max(0, this.headpatTimer - dt);
    if (this.activePose) {
      this.poseTimer += dt;
      if (this.poseTimer >= this.poseDuration) {
        if (this.activePose === 'spin') {
          // Finish the showcase exactly on its end keyframe
          this.orbitVelDeg = 0;
          this.orbitMode = 'settle';
          this.targetOrbitDeg = this.restAngleFor(this.spinBaseAngleDeg + 360);
        }
        this.activePose = null;
        this.poseTimer = 0;
        this.callbacks.onActivePoseChange?.(null);
      }
    }

    // 4-Mode Real-Time Floral Conservatory Lighting Interpolation
    const eff: AvatarEmotion = this.isThinking ? 'thinking' : this.activeEmotion;
    const pal = EMOTION_PALETTE[eff] ?? EMOTION_PALETTE.warm;
    const lcfg = CONSERVATORY_LIGHTS[this.lightMode] ?? CONSERVATORY_LIGHTS.morning;
    const colA = 1 - Math.exp(-3.8 * dt);

    this.tmpRimTarget.setHex(lcfg.rimColor);
    this.tmpMoodRim.setHex(this.headpatTimer > 0 ? 0xffa8d8 : pal.rim);
    this.tmpRimTarget.lerp(this.tmpMoodRim, this.lightMode === 'morning' ? 0.16 : 0.28);

    this.tmpColor.setHex(lcfg.bgTint);
    this.curBgTint.lerp(this.tmpColor, colA);
    this.tmpColor.setHex(lcfg.shadowTint);
    this.curShadowTint.lerp(this.tmpColor, colA);
    this.tmpColor.setHex(lcfg.sunColor);
    this.curSunColor.lerp(this.tmpColor, colA);
    this.tmpColor.setHex(lcfg.ambientTint);
    this.curAmbientTint.lerp(this.tmpColor, colA);
    this.tmpColor.setHex(lcfg.keyColor);
    this.curKeyColor.lerp(this.tmpColor, colA);
    this.curRim.lerp(this.tmpRimTarget, colA);
    this.tmpColor.setHex(lcfg.petalColor);
    this.curPetalColor.lerp(this.tmpColor, colA);
    this.tmpColor.setHex(lcfg.fireflyColor);
    this.curFireflyColor.lerp(this.tmpColor, colA);

    this.curBgExposure = THREE.MathUtils.lerp(this.curBgExposure, lcfg.bgExposure, colA);
    this.curBeamStrength = THREE.MathUtils.lerp(this.curBeamStrength, lcfg.beamStrength, colA);
    this.curVignette = THREE.MathUtils.lerp(this.curVignette, lcfg.vignetteStrength, colA);
    this.curKeyStrength = THREE.MathUtils.lerp(this.curKeyStrength, lcfg.keyStrength, colA);
    this.curRimStrength = THREE.MathUtils.lerp(this.curRimStrength, lcfg.rimStrength, colA);
    this.curPetalOpacity = THREE.MathUtils.lerp(this.curPetalOpacity, lcfg.petalOpacity, colA);
    this.curFireflyOpacity = THREE.MathUtils.lerp(this.curFireflyOpacity, lcfg.fireflyOpacity, colA);

    this.bgUniforms.uBgTint.value.copy(this.curBgTint);
    this.bgUniforms.uBgExposure.value = this.curBgExposure;
    this.bgUniforms.uShadowTint.value.copy(this.curShadowTint);
    this.bgUniforms.uSunColor.value.copy(this.curSunColor);
    this.bgUniforms.uBeamStrength.value = this.curBeamStrength;
    this.bgUniforms.uVignetteStrength.value = this.curVignette;
    this.bgUniforms.uTime.value = t;
    this.bgUniforms.uParallax.value.set(
      this.pointerX + Math.sin(THREE.MathUtils.degToRad(this.orbitAngleDeg)) * 0.4,
      this.pointerY * 0.7,
    );

    // Update GPU-driven petal & firefly uniforms (0 buffer uploads per frame!)
    (this.petalMat.uniforms.uColor.value as THREE.Color).copy(this.curPetalColor);
    this.petalMat.uniforms.uOpacity.value = this.curPetalOpacity;
    this.petalMat.uniforms.uTime.value = t;

    (this.fireflyMat.uniforms.uColor.value as THREE.Color).copy(this.curFireflyColor);
    this.fireflyMat.uniforms.uOpacity.value = this.curFireflyOpacity;
    this.fireflyMat.uniforms.uTime.value = t;

    // Update burst hearts/sparkles
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i];
      b.age += dt;
      if (b.age >= b.life) {
        this.burstGroup.remove(b.sprite);
        b.sprite.material.dispose();
        this.bursts.splice(i, 1);
      } else {
        b.sprite.position.addScaledVector(b.vel, dt);
        b.sprite.position.x += Math.sin(t * 5 + i) * 0.0018;
        b.sprite.material.opacity = 1 - b.age / b.life;
      }
    }

    // Update Live2D Character Mesh OR Real .GLB Model
    if (this.charUniforms && this.charMesh) {
      this.updateLive2DState(dt, lip, pal);
    } else if (this.glbRoot) {
      this.glbHemiLight.color.copy(this.curKeyColor);
      this.glbKeyLight.color.copy(this.curSunColor);
      this.glbRimLight.color.copy(this.curRim);
      if (this.activePose === 'spin') {
        const pU = Math.min(1, this.poseTimer / this.poseDuration);
        this.orbitAngleDeg = this.spinBaseAngleDeg + smooth01(pU) * 360;
        this.targetOrbitDeg = this.orbitAngleDeg;
      }
      this.charGroup.rotation.y = -THREE.MathUtils.degToRad(this.orbitAngleDeg);
      this.charGroup.rotation.x = this.dragPitchOffset * 0.45;
      this.charGroup.position.y = Math.sin(t * 1.55) * 0.015;
    }

    this.reportOrbitIfChanged();

    // Smooth camera glide + subtle 2.5D pointer parallax
    const camA = 1 - Math.exp(-4.8 * dt);
    const camOffX = this.pointerX * 0.048 + this.poseCamX;
    const camOffY = this.pointerY * 0.028 + this.poseCamY;
    this.camera.position.x = THREE.MathUtils.lerp(this.camera.position.x, this.camPosTarget.x + camOffX, camA);
    this.camera.position.y = THREE.MathUtils.lerp(this.camera.position.y, this.camPosTarget.y + camOffY, camA);
    this.camera.position.z = THREE.MathUtils.lerp(this.camera.position.z, this.camPosTarget.z, camA);
    this.camCurrentLook.lerp(this.camLookTarget, camA);
    this.camera.lookAt(this.camCurrentLook);

    this.renderer.render(this.scene, this.camera);
  };

  private updateLive2DState(dt: number, lip: LipSyncFrame, pal: EmotionPalette): void {
    const u = this.charUniforms!;
    const t = this.elapsed;

    // 1) Resolve the 360° spin showcase, then the turntable angle -> keyframe pair + fraction for the morph
    if (this.activePose === 'spin') {
      const pU = Math.min(1, this.poseTimer / this.poseDuration);
      this.orbitAngleDeg = this.spinBaseAngleDeg + smooth01(pU) * 360;
      this.targetOrbitDeg = this.orbitAngleDeg;
    } else if (!this.isDragging && !this.demoMode) {
      const turn = this.actingTurnDeg();
      if (turn !== null) {
        const since = this.activePose ? this.poseTimer : this.microGestureTimer;
        const goal = this.poseBaseAngleDeg + turn;
        const blendIn = smooth01(since / 0.3);
        this.orbitAngleDeg = this.poseStartAngleDeg + (goal - this.poseStartAngleDeg) * blendIn;
        this.targetOrbitDeg = this.orbitAngleDeg;
        this.orbitVelDeg = 0;
      }
    }

    const normDeg = ((this.orbitAngleDeg % 360) + 360) % 360;
    const kfStepDeg = 360 / this.kfCount;
    const kfFloat = normDeg / kfStepDeg;
    const pairIdx = Math.floor(kfFloat) % this.kfCount;
    const pairT = kfFloat - Math.floor(kfFloat);

    // Live2D face / arm acting is authored on the 0° view: full strength up to 4°, gone by 9°
    // (before the 0°↔22.5° dissolve starts at ~7.9°, so a blink never half-fades into the next view)
    const distFromFrontDeg = Math.abs(shortestAngleDeltaDeg(0, normDeg));
    const faceRigWeight = 1.0 - smooth01((distFromFrontDeg - 4.0) / 5.0);

    // 2) Autonomous human saccades & breathing
    this.pointerIdleTimer += dt;
    this.saccadeTimer -= dt;
    if (this.saccadeTimer <= 0) {
      if (Math.random() < 0.62) {
        this.saccadeX = (Math.random() - 0.5) * 0.14;
        this.saccadeY = (Math.random() - 0.5) * 0.10;
        this.saccadeTimer = 1.8 + Math.random() * 2.2;
      } else {
        this.saccadeX = (Math.random() - 0.5) * 0.56;
        this.saccadeY = (Math.random() - 0.35) * 0.32;
        this.saccadeTimer = 0.85 + Math.random() * 1.1;
      }
    }
    const pointerWeight = this.pointerIdleTimer < 2.2 ? 1.0 : Math.max(0.2, 1.0 - (this.pointerIdleTimer - 2.2) * 0.4);
    const liveLookX = this.pointerX * pointerWeight + this.saccadeX * (1.0 - pointerWeight * 0.72);
    const liveLookY = this.pointerY * pointerWeight + this.saccadeY * (1.0 - pointerWeight * 0.72);

    const deepSigh = Math.pow(Math.max(0, Math.sin(t * 0.34)), 6) * 0.40;
    const breathWave = Math.sin(t * 1.55) * 0.82 + Math.sin(t * 0.77 + 0.9) * 0.18 + deepSigh;

    const idleHeadYaw = Math.sin(t * 0.47) * 0.09 + Math.sin(t * 1.03 + 0.8) * 0.03;
    const idleHeadPitch = Math.sin(t * 0.62) * 0.05 + Math.cos(t * 0.31) * 0.03;
    const idleHeadRoll = Math.sin(t * 0.58) * 0.04 + Math.cos(t * 0.27) * 0.02;

    let targetYaw = THREE.MathUtils.clamp(liveLookX * 0.28 + idleHeadYaw, -0.55, 0.55);
    let targetPitch = THREE.MathUtils.clamp(liveLookY * 0.20 + idleHeadPitch + this.dragPitchOffset * 0.62, -0.42, 0.42);
    let targetRoll = idleHeadRoll - liveLookX * 0.028;
    let bodySway = Math.sin(t * 0.54) * 0.22 + Math.sin(t * 1.11 + 0.4) * 0.06;
    let bodyBounce = Math.sin(t * 1.18) * 0.024 + deepSigh * 0.035;

    let targetArmLiftL = Math.sin(t * 0.62 + 0.3) * 0.10 + deepSigh * 0.15;
    let targetArmLiftR = Math.sin(t * 0.57 + 1.9) * 0.10 + deepSigh * 0.15;
    let targetArmSwayL = Math.sin(t * 0.49) * 0.14 + bodySway * 0.20;
    let targetArmSwayR = Math.sin(t * 0.53 + 1.4) * 0.14 + bodySway * 0.20;
    let targetShoulderLift = breathWave * 0.28 + deepSigh * 0.45;

    let smileTarget = pal.smile;
    let blushTarget = pal.blush;
    let browSkepTarget = pal.browSkeptical;
    let browUpTarget = pal.browUp;
    let browConcernTarget = pal.browConcern;
    let eyeSmileTarget = pal.eyeSmile;
    let eyeOpenTarget = pal.eyeOpen;
    let autoMouthOpen = pal.mouthAutoOpen;
    let autoMouthWidth = pal.mouthAutoWidth;
    // ^^ eyes: kept for the ?demo=headpat QA view only (held painted lids read as a mask in motion)
    const happyEyesTarget = 0;

    // Whole-figure acting (rigid: hop / lean / lean toward the camera). A single drawing cannot move
    // its arms, so gestures are acted with the body, the head, the face and the real 360° views instead.
    let rigidLeanTarget = 0;
    let rigidScaleTarget = 1;
    let rigidHop = 0;

    // Autonomous micro-choreography when facing camera
    if (!this.activePose && !this.isDragging && !lip.isSpeaking && faceRigWeight > 0.5) {
      if (this.autoMotionKind !== 'none') {
        this.autoMotionTimer += dt;
        const aU = Math.min(1, this.autoMotionTimer / this.autoMotionDuration);
        const aEnv = poseEnvelope(aU, 0.26, 0.30);
        const side = this.autoMotionSide;

        if (this.autoMotionKind === 'welcome_greet') {
          // First hello on load: a small nod, then a tilted head and a little bounce
          targetPitch -= Math.sin(Math.min(1, aU * 2.2) * Math.PI) * 0.34 * aEnv;
          targetRoll += 0.09 * side * aEnv;
          rigidLeanTarget += 0.016 * side * aEnv;
          const hopT = this.autoMotionTimer - 0.9;
          rigidHop = hopT > 0 && hopT < 0.5 ? beatHop(hopT, 0.5, 1.0) * 0.020 : 0;
          smileTarget = Math.max(smileTarget, 0.78);
          browUpTarget = Math.max(browUpTarget, 0.24);
        } else if (this.autoMotionKind === 'posture_shift') {
          bodySway += side * 0.30 * aEnv;
          targetRoll -= side * 0.032 * aEnv;
          targetYaw += side * 0.09 * aEnv;
          targetArmLiftL += (side < 0 ? 0.30 : -0.08) * aEnv;
          targetArmLiftR += (side > 0 ? 0.30 : -0.08) * aEnv;
          targetArmSwayL += side * 0.30 * aEnv;
          targetArmSwayR += side * 0.30 * aEnv;
          targetShoulderLift += 0.20 * aEnv;
        } else if (this.autoMotionKind === 'curious_tilt') {
          targetRoll += side * 0.062 * aEnv;
          targetYaw -= side * 0.10 * aEnv;
          targetPitch += 0.045 * aEnv;
          bodySway += side * 0.14 * aEnv;
          browUpTarget = Math.max(browUpTarget, 0.22 * aEnv);
          smileTarget = Math.max(smileTarget, 0.60);
        } else if (this.autoMotionKind === 'gentle_glance') {
          const glanceCurve = Math.sin(aU * Math.PI);
          targetYaw += side * 0.18 * glanceCurve;
          targetPitch += 0.06 * glanceCurve;
          targetRoll += side * 0.03 * glanceCurve;
        } else if (this.autoMotionKind === 'warm_settle') {
          const breathArc = Math.sin(aU * Math.PI);
          targetShoulderLift += breathArc * 0.54;
          bodyBounce += breathArc * 0.08;
          smileTarget = Math.max(smileTarget, 0.56);
        } else if (this.autoMotionKind === 'soft_acknowledge') {
          const nod = Math.sin(aU * Math.PI * 2.0);
          targetPitch -= Math.max(0, nod) * 0.11 * aEnv;
          bodyBounce += 0.08 * aEnv;
          smileTarget = Math.max(smileTarget, 0.68);
          browUpTarget = Math.max(browUpTarget, 0.20);
        }

        if (aU >= 1) {
          this.autoMotionKind = 'none';
          this.autoMotionTimer = 0;
          this.autoMotionCooldown = 3.8 + Math.random() * 4.4;
        }
      } else {
        this.autoMotionCooldown -= dt;
        if (this.autoMotionCooldown <= 0) {
          const pool: Array<'posture_shift' | 'curious_tilt' | 'gentle_glance' | 'warm_settle' | 'soft_acknowledge'> = [
            'posture_shift',
            'curious_tilt',
            'gentle_glance',
            'warm_settle',
            'soft_acknowledge',
          ];
          this.autoMotionKind = pool[Math.floor(Math.random() * pool.length)];
          this.autoMotionSide = Math.random() < 0.5 ? -1 : 1;
          this.autoMotionTimer = 0;
          this.autoMotionDuration = 3.2 + Math.random() * 2.2;
        }
      }
    }

    if (this.isListening && !lip.isSpeaking) {
      this.listenNodTimer -= dt;
      if (this.listenNodTimer <= 0) {
        this.microGesture = 'nod';
        this.microGestureTimer = 0;
        this.microGestureDuration = 1.15;
        this.listenNodTimer = 2.4 + Math.random() * 1.4;
      }
      targetPitch -= 0.035;
      targetRoll += Math.sin(t * 1.1) * 0.032;
      bodyBounce += 0.07;
      browUpTarget = Math.max(browUpTarget, 0.20);
      smileTarget = Math.max(smileTarget, 0.54);
    }

    if (this.isThinking) {
      targetRoll -= 0.06;
      targetPitch += 0.16;
      targetYaw += 0.18;
    } else if (this.activeEmotion === 'skeptical') {
      targetRoll += 0.062;
      targetYaw -= 0.14;
    } else if (this.activeEmotion === 'concerned') {
      targetRoll -= 0.048;
      targetPitch -= 0.07;
    } else if (this.activeEmotion === 'surprised') {
      targetPitch += 0.09;
      bodyBounce += 0.10;
    } else if (this.activeEmotion === 'happy') {
      targetRoll += Math.sin(t * 2.0) * 0.03;
      bodyBounce += Math.abs(Math.sin(t * 2.0)) * 0.06;
    }

    let targetPoseCamX = 0;
    let targetPoseCamY = 0;
    let winkHoldTarget = 0;
    // Pose-directed gaze (blended over the pointer / saccade gaze by poseGazeW)
    let poseGazeX = 0;
    let poseGazeY = 0;
    let poseGazeW = 0;

    if (this.activePose) {
      const pU = Math.min(1, this.poseTimer / this.poseDuration);
      const env = poseEnvelope(pU, 0.20, 0.26);
      const localT = this.poseTimer;
      const side = this.poseSide;

      if (this.activePose === 'headpat') {
        // Melts under the pat: chin down, eyes peeking up at the hand, blushing, swaying side to side.
        // (Eyes stay open: the painted ^^ lids read as a mask when held for seconds.)
        const swayPhase = Math.sin(localT * 3.4);
        targetRoll += (-0.07 * side + swayPhase * 0.06) * env;
        targetPitch -= 0.20 * env;
        rigidLeanTarget += swayPhase * 0.022 * env;
        rigidScaleTarget -= 0.012 * env;
        bodyBounce += 0.05 * env;
        poseGazeX = 0.10 * side;
        poseGazeY = 0.62;
        poseGazeW = env;
        smileTarget = 0.90;
        blushTarget = 0.56 * env;
        browSkepTarget = 0;
        browConcernTarget = 0;
        browUpTarget = 0.20;
        autoMouthOpen = 0.0;
      } else if (this.activePose === 'greeting') {
        // "Hai!": a little bow, two happy bounces, head tilted, bright eyes on you
        const bow = localT < 0.75 ? Math.sin((localT / 0.75) * Math.PI) : 0;
        targetPitch -= bow * 0.42;
        rigidHop = localT > 0.80 && localT < 1.92 ? beatHop(localT - 0.80, 0.56) * 0.030 : 0;
        const tiltEnv = poseEnvelope(Math.min(1, Math.max(0, (localT - 0.55) / 2.25)), 0.22, 0.30);
        targetRoll += 0.11 * side * tiltEnv;
        rigidLeanTarget += 0.022 * side * tiltEnv;
        poseGazeW = env;
        smileTarget = 0.90;
        eyeOpenTarget = 0.32;
        browUpTarget = 0.30;
        blushTarget = Math.max(blushTarget, 0.26 * env);
        autoMouthOpen = 0.0;
      } else if (this.activePose === 'peace') {
        // Cheer ("yay!"): bouncing side to side, a hop on every lean
        const cheer = Math.sin(localT * Math.PI * 2.0); // one side-to-side cycle per second
        rigidLeanTarget += cheer * 0.040 * env;
        rigidHop = beatHop(localT, 0.5) * 0.026 * env;
        targetRoll += cheer * 0.07 * env;
        targetPitch += 0.06 * env;
        poseGazeW = env;
        smileTarget = 0.92;
        eyeOpenTarget = 0.34;
        browUpTarget = 0.34;
        blushTarget = 0.30 * env;
        autoMouthOpen = 0.0;
      } else if (this.activePose === 'model') {
        // Turns to the real 45° view (see actingTurnDeg), chin up, weight on one hip
        const poise = poseEnvelope(pU, 0.26, 0.28);
        targetRoll -= 0.07 * side * poise;
        targetPitch += 0.08 * poise;
        rigidLeanTarget -= 0.022 * side * poise;
        targetPoseCamX = 0.05 * side * poise;
        smileTarget = Math.max(smileTarget, 0.66);
        browUpTarget = Math.max(browUpTarget, 0.20);
      } else if (this.activePose === 'dance') {
        // Bounce-turn routine on the real 360° views (see actingTurnDeg): a hop on every beat,
        // the body rocking with the steps and the head bopping against them
        const rock = Math.sin((localT * Math.PI) / DANCE_BEAT_S);
        rigidHop = beatHop(localT, DANCE_BEAT_S) * 0.032 * env;
        rigidLeanTarget += rock * 0.034 * env;
        targetRoll -= rock * 0.09 * env;
        targetPitch -= beatHop(localT, DANCE_BEAT_S) * 0.16 * env;
        smileTarget = 0.88;
        browUpTarget = 0.28;
        blushTarget = 0.24 * env;
        autoMouthOpen = 0.0;
      } else if (this.activePose === 'shoot') {
        // Wink and lean in toward the camera
        const winkEnv = poseEnvelope(pU, 0.16, 0.24);
        winkHoldTarget = winkEnv;
        rigidHop = localT < 0.42 ? beatHop(localT, 0.42, 1.0) * 0.022 : 0;
        targetRoll += 0.11 * side * env;
        rigidLeanTarget -= 0.026 * side * env;
        rigidScaleTarget += 0.035 * env;
        targetPitch -= 0.06 * env;
        smileTarget = 0.88;
        browUpTarget = 0.26;
        blushTarget = 0.28 * env;
        autoMouthOpen = 0.0;
      }
    }

    // Speech-driven choreography
    const rawSpeechEnergy = lip.isSpeaking ? Math.min(1, 0.28 + lip.openness * 1.25) : 0;
    this.smoothSpeechEnergy = THREE.MathUtils.lerp(
      this.smoothSpeechEnergy,
      rawSpeechEnergy,
      1 - Math.exp(-(lip.isSpeaking ? 9.5 : 3.4) * dt),
    );
    if (this.smoothSpeechEnergy > 0.04) {
      const se = this.smoothSpeechEnergy;
      this.speechGesturePhase += dt * (2.2 + se * 1.9);
      this.speechSideTimer -= dt;
      if (this.speechSideTimer <= 0) {
        this.speechDominantSide *= -1;
        this.speechSideTimer = 2.2 + Math.random() * 2.2;
      }
      const domL = this.speechDominantSide < 0 ? 1.0 : 0.45;
      const domR = this.speechDominantSide > 0 ? 1.0 : 0.45;
      const gestureBeat = Math.sin(this.speechGesturePhase);
      const gestureArc = Math.sin(this.speechGesturePhase * 0.63 + 0.7);

      targetArmLiftL += (0.24 + Math.max(0, gestureBeat) * 0.48) * domL * se;
      targetArmLiftR += (0.24 + Math.max(0, -gestureBeat * 0.7 + gestureArc * 0.6) * 0.48) * domR * se;
      targetArmSwayL += (-0.28 * se + gestureArc * 0.38 * se) * domL;
      targetArmSwayR += (0.28 * se + gestureArc * 0.38 * se) * domR;
      targetShoulderLift += (0.20 + Math.abs(gestureBeat) * 0.22) * se;

      targetPitch += Math.sin(t * 4.4) * (0.05 + se * 0.075);
      targetYaw += Math.sin(t * 2.1) * 0.075 * se;
      targetRoll += Math.sin(t * 2.5) * 0.032 * se;
      bodySway += Math.sin(t * 1.85) * 0.14 * se;
      bodyBounce += Math.max(0, Math.sin(t * 3.8)) * 0.05 * se;
      eyeOpenTarget = Math.max(eyeOpenTarget, 0.25 + se * 0.14);
    }

    let headShake = 0; // unsmoothed head-turn for the shake, on top of the smoothed yaw
    if (this.microGesture !== 'idle') {
      this.microGestureTimer += dt;
      const gU = Math.min(1, this.microGestureTimer / this.microGestureDuration);
      const env = poseEnvelope(gU, 0.20, 0.25);
      if (this.microGesture === 'nod') {
        targetPitch -= Math.max(0, Math.sin(gU * Math.PI * 3.0)) * 0.48 * env;
      } else if (this.microGesture === 'shake_head') {
        // The body twist itself comes from the real views (actingTurnDeg); the head leads it a little
        const shake = Math.sin(gU * Math.PI * 4.0);
        headShake = shake * 0.95 * env;
        targetRoll -= shake * 0.035 * env;
      } else if (this.microGesture === 'tilt') {
        targetRoll += 0.12 * this.poseSide * env;
        rigidLeanTarget += 0.012 * this.poseSide * env;
      } else if (this.microGesture === 'lean_in') {
        rigidScaleTarget += 0.04 * env;
        targetPitch -= 0.10 * env;
        smileTarget = Math.max(smileTarget, 0.70);
      }
      if (gU >= 1) this.microGesture = 'idle';
    }

    // Whole figure: idle weight shifts and speech rocking lean the body a touch as well
    rigidLeanTarget += bodySway * 0.018;
    const rigidA = 1 - Math.exp(-9.0 * dt);
    const prevRigidLean = this.smoothRigidLean;
    this.smoothRigidLean = THREE.MathUtils.lerp(
      this.smoothRigidLean,
      THREE.MathUtils.clamp(rigidLeanTarget, -0.08, 0.08),
      rigidA,
    );
    this.smoothRigidScale = THREE.MathUtils.lerp(
      this.smoothRigidScale,
      THREE.MathUtils.clamp(rigidScaleTarget, 0.95, 1.06),
      rigidA,
    );
    this.rigidLeanVel = (this.smoothRigidLean - prevRigidLean) / Math.max(0.005, dt);
    // Hops are authored curves; a very short smoothing only removes a pop if a pose is cut off mid-air
    const hop = THREE.MathUtils.lerp(this.lastRigidHop, rigidHop, 1 - Math.exp(-30.0 * dt));
    const hopVel = (hop - this.lastRigidHop) / Math.max(0.005, dt);
    const hopAcc = THREE.MathUtils.clamp((hopVel - this.rigidHopVel) / Math.max(0.005, dt), -14, 14);
    this.lastRigidHop = hop;
    this.rigidHopVel = hopVel;

    const prevYaw = this.smoothYaw;
    const prevPitch = this.smoothPitch;
    const headA = 1 - Math.exp(-6.2 * dt);
    const bodyA = 1 - Math.exp(-5.4 * dt);
    const armA = 1 - Math.exp(-4.8 * dt);
    this.smoothYaw = THREE.MathUtils.lerp(this.smoothYaw, targetYaw, headA);
    this.smoothPitch = THREE.MathUtils.lerp(this.smoothPitch, targetPitch, headA);
    this.smoothRoll = THREE.MathUtils.lerp(this.smoothRoll, targetRoll, headA);
    this.smoothBodySway = THREE.MathUtils.lerp(this.smoothBodySway, bodySway, bodyA);
    this.smoothBodyBounce = THREE.MathUtils.lerp(this.smoothBodyBounce, bodyBounce, bodyA);
    this.smoothArmLiftL = THREE.MathUtils.lerp(this.smoothArmLiftL, THREE.MathUtils.clamp(targetArmLiftL, -0.5, 0.9), armA);
    this.smoothArmLiftR = THREE.MathUtils.lerp(this.smoothArmLiftR, THREE.MathUtils.clamp(targetArmLiftR, -0.5, 0.9), armA);
    this.smoothArmSwayL = THREE.MathUtils.lerp(this.smoothArmSwayL, THREE.MathUtils.clamp(targetArmSwayL, -0.9, 0.9), armA);
    this.smoothArmSwayR = THREE.MathUtils.lerp(this.smoothArmSwayR, THREE.MathUtils.clamp(targetArmSwayR, -0.9, 0.9), armA);
    this.smoothShoulderLift = THREE.MathUtils.lerp(this.smoothShoulderLift, THREE.MathUtils.clamp(targetShoulderLift, -0.5, 0.9), armA);
    this.poseCamX = THREE.MathUtils.lerp(this.poseCamX, targetPoseCamX, bodyA);
    this.poseCamY = THREE.MathUtils.lerp(this.poseCamY, targetPoseCamY, bodyA);

    const yawVel = (this.smoothYaw - prevYaw) / Math.max(0.005, dt);
    const pitchVel = (this.smoothPitch - prevPitch) / Math.max(0.005, dt);
    const springK = 28.0;
    const springD = 6.4;
    // Hair trails the whole-figure lean and lags behind hops (and lands after them)
    this.hairSwingVel +=
      (-springK * this.hairSwingPos -
        springD * this.hairSwingVel -
        yawVel * 0.40 -
        this.smoothBodySway * 1.2 +
        this.rigidLeanVel * 26.0) *
      dt;
    this.hairSwingPos = THREE.MathUtils.clamp(this.hairSwingPos + this.hairSwingVel * dt, -0.85, 0.85);
    this.hairBounceVel +=
      (-springK * this.hairBouncePos - springD * this.hairBounceVel - pitchVel * 0.28 - hopAcc * 1.6) * dt;
    this.hairBouncePos = THREE.MathUtils.clamp(this.hairBouncePos + this.hairBounceVel * dt, -0.85, 0.85);

    // Double-blinking & wink
    let blinkL = 0;
    let blinkR = 0;
    if (winkHoldTarget > 0.01) {
      blinkL = 0;
      blinkR = winkHoldTarget;
    } else if (happyEyesTarget < 0.5) {
      let bw = 0;
      if (this.blinkPhase > 0) {
        this.blinkPhase += dt;
        // Natural lid timing (~0.27 s): eased close, brief hold, slower eased open
        const closeDur = 0.08;
        const holdDur = 0.04;
        const openDur = 0.15;
        if (this.blinkPhase < closeDur) {
          const u = this.blinkPhase / closeDur;
          bw = u * u * (3 - 2 * u);
        } else if (this.blinkPhase < closeDur + holdDur) {
          bw = 1.0;
        } else if (this.blinkPhase < closeDur + holdDur + openDur) {
          const u = (this.blinkPhase - closeDur - holdDur) / openDur;
          bw = 1 - u * u * (3 - 2 * u);
        } else {
          this.blinkPhase = 0;
          if (this.doubleBlinkQueued) {
            this.doubleBlinkQueued = false;
            this.blinkCooldown = 0.13;
          } else {
            this.blinkCooldown = 2.6 + Math.random() * 2.8;
          }
        }
      } else {
        this.blinkCooldown -= dt;
        if (this.blinkCooldown <= 0) {
          this.blinkPhase = 0.001;
          this.doubleBlinkQueued = Math.random() < 0.22;
        }
      }
      blinkL = bw;
      blinkR = bw;
    }
    // A running blink is already a smooth curve: follow it exactly (extra smoothing clipped the closure)
    const blinkA = this.blinkPhase > 0 ? 1 : 1 - Math.exp(-26.0 * dt);
    this.smoothBlinkL = THREE.MathUtils.lerp(this.smoothBlinkL, blinkL, blinkA);
    this.smoothBlinkR = THREE.MathUtils.lerp(this.smoothBlinkR, blinkR, blinkA);

    const rawOpen = lip.isSpeaking
      ? Math.min(0.92, lip.openness * 0.88 + lip.aa * 0.34 + lip.oh * 0.20)
      : autoMouthOpen;
    const wideBias = lip.isSpeaking
      ? THREE.MathUtils.clamp(0.52 + (lip.ih + lip.ee - lip.ou - lip.oh) * 0.65, 0.12, 1.0)
      : autoMouthWidth;
    const lipRate = rawOpen > this.smoothMouthOpen ? 26 : 14;
    this.smoothMouthOpen = THREE.MathUtils.lerp(this.smoothMouthOpen, rawOpen, 1 - Math.exp(-lipRate * dt));
    this.smoothMouthWidth = THREE.MathUtils.lerp(this.smoothMouthWidth, wideBias, 1 - Math.exp(-16 * dt));
    if (lip.isSpeaking && this.smoothMouthOpen > 0.14) {
      browUpTarget = Math.min(1, browUpTarget + (this.smoothMouthOpen - 0.14) * 0.40);
    }

    const exprA = 1 - Math.exp(-8.5 * dt);
    const happySnapA = 1 - Math.exp(-22.0 * dt);
    this.smoothSmile = THREE.MathUtils.lerp(this.smoothSmile, smileTarget, exprA);
    this.smoothBlush = THREE.MathUtils.lerp(this.smoothBlush, blushTarget, exprA);
    this.smoothBrowSkep = THREE.MathUtils.lerp(this.smoothBrowSkep, browSkepTarget, exprA);
    this.smoothBrowUp = THREE.MathUtils.lerp(this.smoothBrowUp, browUpTarget, exprA);
    this.smoothBrowConcern = THREE.MathUtils.lerp(this.smoothBrowConcern, browConcernTarget, exprA);
    this.smoothEyeSmile = THREE.MathUtils.lerp(this.smoothEyeSmile, eyeSmileTarget, exprA);
    this.smoothEyeOpen = THREE.MathUtils.lerp(this.smoothEyeOpen, eyeOpenTarget, exprA);
    this.smoothHappyEyes = THREE.MathUtils.lerp(this.smoothHappyEyes, happyEyesTarget, happySnapA);

    const lookGazeX = this.isThinking
      ? 0.50
      : this.activeEmotion === 'skeptical'
        ? 0.38
        : THREE.MathUtils.clamp(liveLookX * 0.82, -0.88, 0.88);
    const lookGazeY = this.isThinking ? 0.42 : THREE.MathUtils.clamp(liveLookY * 0.70, -0.78, 0.78);
    const gazeTargetX = THREE.MathUtils.lerp(lookGazeX, poseGazeX, poseGazeW);
    const gazeTargetY = THREE.MathUtils.lerp(lookGazeY, poseGazeY, poseGazeW);
    const gazeA = 1 - Math.exp(-12.0 * dt);
    this.smoothGazeX = THREE.MathUtils.lerp(this.smoothGazeX, gazeTargetX, gazeA);
    this.smoothGazeY = THREE.MathUtils.lerp(this.smoothGazeY, gazeTargetY, gazeA);

    // Deterministic ?demo= mode overrides for QA
    if (this.demoMode) {
      if (this.demoMode === 'talk') {
        this.smoothMouthOpen = 0.66;
        this.smoothMouthWidth = 0.52;
        this.smoothSmile = 0.52;
        this.smoothBrowUp = 0.30;
        this.smoothEyeSmile = 0.42;
      } else if (this.demoMode === 'blink') {
        this.smoothBlinkL = 1.0;
        this.smoothBlinkR = 1.0;
      } else if (this.demoMode === 'wink') {
        this.smoothBlinkL = 0.0;
        this.smoothBlinkR = 1.0;
        this.smoothSmile = 0.88;
        this.smoothBlush = 0.28;
        this.smoothRoll = 0.055;
      } else if (this.demoMode === 'headpat') {
        this.smoothHappyEyes = 1.0;
        this.smoothSmile = 0.90;
        this.smoothBlush = 0.56;
        this.smoothMouthOpen = 0.0;
        this.smoothRoll = -0.04;
        if (!this.demoHeartsSpawned) {
          this.demoHeartsSpawned = true;
          this.spawnReactionBurst('heart', 9);
        }
      } else if (this.demoMode === 'skeptical') {
        this.smoothBrowSkep = 1.0;
        this.smoothSmile = -0.24;
        this.smoothEyeSmile = 0;
        this.smoothRoll = 0.062;
        this.smoothGazeX = 0.42;
      } else if (this.demoMode === 'happy') {
        const hp = EMOTION_PALETTE.happy;
        this.smoothSmile = hp.smile;
        this.smoothBlush = hp.blush;
        this.smoothBrowUp = hp.browUp;
        this.smoothEyeSmile = hp.eyeSmile;
      } else if (this.demoMode === 'concerned') {
        const cp = EMOTION_PALETTE.concerned;
        this.smoothSmile = cp.smile;
        this.smoothBrowConcern = cp.browConcern;
        this.smoothBrowUp = cp.browUp;
        this.smoothMouthOpen = cp.mouthAutoOpen;
      } else if (this.demoMode === 'surprised') {
        const sp = EMOTION_PALETTE.surprised;
        this.smoothSmile = sp.smile;
        this.smoothBrowUp = sp.browUp;
        this.smoothEyeOpen = sp.eyeOpen;
        this.smoothMouthOpen = sp.mouthAutoOpen;
      }
    }

    this.charGroup.rotation.y = this.smoothYaw * 0.14 * faceRigWeight;
    this.charGroup.rotation.x = -this.smoothPitch * 0.06;

    u.uPairIdx.value = pairIdx;
    u.uPairT.value = pairT;
    u.uFaceRigWeight.value = faceRigWeight;
    u.uOrbitSin.value = Math.sin(THREE.MathUtils.degToRad(normDeg));

    u.uTime.value = t;
    u.uBreath.value = breathWave;
    u.uHeadYaw.value = this.smoothYaw + headShake;
    u.uHeadPitch.value = this.smoothPitch;
    u.uHeadRoll.value = this.smoothRoll;
    u.uBodySway.value = this.smoothBodySway;
    u.uBodyBounce.value = this.smoothBodyBounce;
    u.uHairSwingX.value = this.hairSwingPos;
    u.uHairBounceY.value = this.hairBouncePos;
    u.uArmLiftL.value = this.smoothArmLiftL;
    u.uArmLiftR.value = this.smoothArmLiftR;
    u.uArmSwayL.value = this.smoothArmSwayL;
    u.uArmSwayR.value = this.smoothArmSwayR;
    u.uShoulderLift.value = this.smoothShoulderLift;
    u.uRigidLean.value = this.smoothRigidLean;
    u.uRigidHop.value = this.lastRigidHop;
    u.uRigidScale.value = this.smoothRigidScale;
    (u.uGaze.value as THREE.Vector2).set(this.smoothGazeX, this.smoothGazeY);
    u.uBlinkL.value = this.smoothBlinkL;
    u.uBlinkR.value = this.smoothBlinkR;
    u.uHappyEyes.value = this.smoothHappyEyes;
    u.uEyeSmile.value = this.smoothEyeSmile;
    u.uEyeOpen.value = this.smoothEyeOpen;
    u.uMouthOpen.value = this.smoothMouthOpen;
    u.uMouthWidth.value = this.smoothMouthWidth;
    u.uSmile.value = this.smoothSmile;
    u.uBlush.value = this.smoothBlush;
    u.uBrowSkep.value = this.smoothBrowSkep;
    u.uBrowUp.value = this.smoothBrowUp;
    u.uBrowConcern.value = this.smoothBrowConcern;
    (u.uAmbientTint.value as THREE.Color).copy(this.curAmbientTint);
    (u.uRimColor.value as THREE.Color).copy(this.curRim);
    (u.uLightKeyColor.value as THREE.Color).copy(this.curKeyColor);
    u.uLightKeyStrength.value = this.curKeyStrength;
    u.uRimStrength.value = this.curRimStrength;
  }

  private disposeActiveMesh(): void {
    if (this.charMesh) {
      this.charGroup.remove(this.charMesh);
      this.charMesh.geometry.dispose();
      (this.charMesh.material as THREE.Material).dispose();
      this.charMesh = null;
    }
    if (this.frontTex) {
      this.frontTex.dispose();
      this.frontTex = null;
    }
    const seen = new Set<THREE.Texture>();
    for (const tex of this.morphTextures) {
      if (tex && !seen.has(tex)) {
        seen.add(tex);
        tex.dispose();
      }
    }
    this.morphTextures = [];
    this.depthTex?.dispose();
    this.depthTex = null;
    this.charUniforms = null;
    this.activeRig = null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.container.removeEventListener('pointermove', this.handlePointerMove);
    this.container.removeEventListener('pointerleave', this.handlePointerLeave);
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.renderer.domElement.removeEventListener('wheel', this.handleWheel);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointercancel', this.handlePointerCancel);
    this.renderer.domElement.removeEventListener('dblclick', this.handleDoubleClick);
    this.disposeActiveMesh();
    this.clearGlbModel();
    this.bgTex?.dispose();
    this.sparkleTex.dispose();
    this.petalTex.dispose();
    this.heartTex.dispose();
    this.petalPoints.geometry.dispose();
    this.petalMat.dispose();
    this.fireflyPoints.geometry.dispose();
    this.fireflyMat.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
