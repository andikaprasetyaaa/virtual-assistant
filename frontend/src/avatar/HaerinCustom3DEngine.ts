import * as THREE from 'three';
import type {
  AvatarAnimation,
  AvatarEmotion,
  CameraPreset,
  LipSyncFrame,
} from '../types/assistant';

export type HaerinStyleId = 'haerin_star' | 'haerin_beanie' | 'haerin_chic' | 'haerin_cozy';

export type StudioLightMode = 'studio' | 'daylight' | 'sunset';

export const STUDIO_LIGHT_MODES: Array<{
  id: StudioLightMode;
  label: string;
}> = [
  { id: 'studio', label: 'Studio Light' },
  { id: 'daylight', label: 'Daylight' },
  { id: 'sunset', label: 'Golden Hour' },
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
    id: 'haerin_star',
    name: 'Haerin Star Knit',
    subtitle: 'Anime Live2D · Long Jet-Black Hair · Wispy Bangs · Star Knit',
    rigUrl: '/live2d/haerin_star/rig.json?v=l2d1',
    thumbUrl: '/live2d/haerin_star/thumb.jpg?v=l2d1',
    accent: '#a78bfa',
  },
  {
    id: 'haerin_beanie',
    name: 'Haerin Pink Beanie',
    subtitle: 'Anime Live2D · Pink Beanie · Chestnut Twin-Tails · Flower Choker',
    rigUrl: '/live2d/haerin_beanie/rig.json?v=l2d1',
    thumbUrl: '/live2d/haerin_beanie/thumb.jpg?v=l2d1',
    accent: '#f472b6',
  },
  {
    id: 'haerin_chic',
    name: 'Haerin Parted Chic',
    subtitle: 'Anime Live2D · Center-Parted Black Hair · Cream Tweed Cardigan',
    rigUrl: '/live2d/haerin_chic/rig.json?v=l2d1',
    thumbUrl: '/live2d/haerin_chic/thumb.jpg?v=l2d1',
    accent: '#38bdf8',
  },
  {
    id: 'haerin_cozy',
    name: 'Haerin Cozy Knit',
    subtitle: 'Anime Live2D · Curtain Bangs · Crescent Pendant · Cable Cardigan',
    rigUrl: '/live2d/haerin_cozy/rig.json?v=l2d1',
    thumbUrl: '/live2d/haerin_cozy/thumb.jpg?v=l2d1',
    accent: '#fbbf24',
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
  { id: 'spin', label: '2.5D Sway' },
  { id: 'dance', label: 'Dance' },
];

interface EyeLandmark {
  u: number;
  v: number;
  rx: number;
  ry: number;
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
}

interface RigFileJson {
  id: HaerinStyleId;
  name: string;
  subtitle: string;
  accent: string;
  characterUrl: string;
  depthUrl: string;
  thumbUrl: string;
  rig: RigSpec;
}

interface EmotionPalette {
  rim: number;
  skyTop: number;
  skyMid: number;
  skyBot: number;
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
    rim: 0x9db4ff,
    skyTop: 0x101528,
    skyMid: 0x1c2544,
    skyBot: 0x0d101f,
    smile: 0.12,
    blush: 0.04,
    browSkeptical: 0,
    browUp: 0.04,
    browConcern: 0,
    eyeSmile: 0.05,
    eyeOpen: 0.14,
    mouthAutoOpen: 0,
    mouthAutoWidth: 0.5,
  },
  warm: {
    rim: 0xc59eff,
    skyTop: 0x15142b,
    skyMid: 0x26214c,
    skyBot: 0x101122,
    smile: 0.42,
    blush: 0.0,
    browSkeptical: 0,
    browUp: 0.14,
    browConcern: 0,
    eyeSmile: 0.24,
    eyeOpen: 0.22,
    mouthAutoOpen: 0.0,
    mouthAutoWidth: 0.65,
  },
  happy: {
    rim: 0x7ce2ff,
    skyTop: 0x111a34,
    skyMid: 0x20355f,
    skyBot: 0x0f1426,
    smile: 0.88,
    blush: 0.28,
    browSkeptical: 0,
    browUp: 0.36,
    browConcern: 0,
    eyeSmile: 0.78,
    eyeOpen: 0.30,
    mouthAutoOpen: 0.0,
    mouthAutoWidth: 0.85,
  },
  proud: {
    rim: 0x6ee7b7,
    skyTop: 0x0f1e2c,
    skyMid: 0x1b394e,
    skyBot: 0x0d1520,
    smile: 0.72,
    blush: 0.12,
    browSkeptical: 0,
    browUp: 0.28,
    browConcern: 0,
    eyeSmile: 0.56,
    eyeOpen: 0.25,
    mouthAutoOpen: 0.0,
    mouthAutoWidth: 0.8,
  },
  thinking: {
    rim: 0x8b98ff,
    skyTop: 0x11132b,
    skyMid: 0x212454,
    skyBot: 0x0c0e1e,
    smile: -0.14,
    blush: 0.0,
    browSkeptical: 0.42,
    browUp: 0.08,
    browConcern: 0.18,
    eyeSmile: 0.0,
    eyeOpen: 0.12,
    mouthAutoOpen: 0,
    mouthAutoWidth: 0.3,
  },
  skeptical: {
    rim: 0xfcc968,
    skyTop: 0x1d1626,
    skyMid: 0x35253f,
    skyBot: 0x14101c,
    smile: -0.26,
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
    skyTop: 0x1f1426,
    skyMid: 0x39213c,
    skyBot: 0x140e1a,
    smile: -0.32,
    blush: 0.05,
    browSkeptical: 0.12,
    browUp: 0.18,
    browConcern: 0.95,
    eyeSmile: 0.0,
    eyeOpen: 0.22,
    mouthAutoOpen: 0.06,
    mouthAutoWidth: 0.26,
  },
  surprised: {
    rim: 0xf094fc,
    skyTop: 0x1b1533,
    skyMid: 0x33245a,
    skyBot: 0x120f24,
    smile: 0.08,
    blush: 0.22,
    browSkeptical: 0,
    browUp: 0.95,
    browConcern: 0,
    eyeSmile: 0.0,
    eyeOpen: 0.92,
    mouthAutoOpen: 0.40,
    mouthAutoWidth: 0.18,
  },
};

interface StudioLightConfig {
  skyTop: number;
  skyMid: number;
  skyBot: number;
  auraColor: number;
  auraStrength: number;
  beamStrength: number;
  keyColor: number;
  keyStrength: number;
  rimColor: number;
  rimStrength: number;
  haloOpacity: number;
  starColor: number;
  starOpacity: number;
}

const STUDIO_LIGHTS: Record<StudioLightMode, StudioLightConfig> = {
  studio: {
    skyTop: 0x202348,
    skyMid: 0x353268,
    skyBot: 0x181b36,
    auraColor: 0xd8c8ff,
    auraStrength: 0.44,
    beamStrength: 0.24,
    keyColor: 0xfff8f2,
    keyStrength: 0.08,
    rimColor: 0xdac8ff,
    rimStrength: 0.42,
    haloOpacity: 0.48,
    starColor: 0xf4edff,
    starOpacity: 0.78,
  },
  daylight: {
    skyTop: 0x7ea6e3,
    skyMid: 0xc2b5f2,
    skyBot: 0xa5c0eb,
    auraColor: 0xfffaf2,
    auraStrength: 0.26,
    beamStrength: 0.18,
    keyColor: 0xfffcf6,
    keyStrength: 0.09,
    rimColor: 0xffffff,
    rimStrength: 0.44,
    haloOpacity: 0.46,
    starColor: 0xffffff,
    starOpacity: 0.72,
  },
  sunset: {
    skyTop: 0x3a204a,
    skyMid: 0x7a4468,
    skyBot: 0x241736,
    auraColor: 0xffd2a8,
    auraStrength: 0.48,
    beamStrength: 0.30,
    keyColor: 0xffe8d6,
    keyStrength: 0.10,
    rimColor: 0xffc79e,
    rimStrength: 0.48,
    haloOpacity: 0.46,
    starColor: 0xffe4c4,
    starOpacity: 0.80,
  },
};

function smooth01(x: number): number {
  const c = Math.max(0, Math.min(1, x));
  // C2 quintic smoothstep: zero velocity & zero acceleration at both ends (liquid silk!)
  return c * c * c * (c * (c * 6 - 15) + 10);
}

function poseEnvelope(u: number, fadeIn = 0.22, fadeOut = 0.26): number {
  if (u <= 0 || u >= 1) return 0;
  if (u < fadeIn) return smooth01(u / fadeIn);
  if (u > 1 - fadeOut) return smooth01((1 - u) / fadeOut);
  return 1;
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

  varying vec2 vUv;
  varying float vDepth;

  void main() {
    vUv = uv;
    // Standard image coordinates: vImg = 0 at TOP, 1 at BOTTOM
    float vImg = 1.0 - uv.y;
    float depth = texture2D(uDepthMap, uv).r;
    vDepth = depth;

    vec3 pos = position;

    // 1) Silky Live2D Breathing, Gentle Chest/Shoulder Rise & Waist-Pivoted Body Lean (anchored cleanly at hips!)
    float bodyZone = smoothstep(uNeckV - 0.04, uShoulderV + 0.06, vImg);
    float hipAnchor = smoothstep(0.98, 0.36, vImg);
    float shoulderBand = smoothstep(uNeckV + 0.02, uShoulderV + 0.04, vImg) * (1.0 - smoothstep(uShoulderV + 0.24, uShoulderV + 0.44, vImg));
    pos.y += uBreath * 0.012 * bodyZone * hipAnchor + uBodyBounce * 0.024 + uShoulderLift * 0.011 * shoulderBand;
    pos.x += (uv.x - uFaceCx) * uBreath * 0.014 * bodyZone * hipAnchor;

    // 1b) Articulated Natural Human Shoulder, Upper-Arm & Forearm/Hand Gesture Rig
    // Strictly masked BELOW shoulder line & OUTSIDE neck/torso core so face & collar stay 100% undistorted!
    float armVert = smoothstep(uShoulderV - 0.01, uShoulderV + 0.085, vImg);
    float forearmArc = smoothstep(uShoulderV + 0.05, min(0.96, uShoulderV + 0.32), vImg);
    float leftArmMask = smoothstep(uFaceCx - uFaceW * 0.44, uFaceCx - uFaceW * 0.88, uv.x) * armVert;
    float rightArmMask = smoothstep(uFaceCx + uFaceW * 0.44, uFaceCx + uFaceW * 0.88, uv.x) * armVert;

    if (leftArmMask > 0.001) {
      vec2 shPivotL = vec2((uFaceCx - uFaceW * 0.68 - 0.5) * 2.0 * uAspect, (0.5 - (uShoulderV + 0.03)) * 2.0);
      float angL = uArmLiftL * 0.085 * leftArmMask;
      vec2 aRelL = pos.xy - shPivotL;
      float cAL = cos(angL);
      float sAL = sin(angL);
      vec2 rotL = shPivotL + vec2(aRelL.x * cAL - aRelL.y * sAL, aRelL.x * sAL + aRelL.y * cAL);
      pos.xy = mix(pos.xy, rotL, leftArmMask);
      pos.x += (uArmSwayL * 0.024 - uArmLiftL * 0.010) * leftArmMask * (0.35 + 0.65 * forearmArc);
      pos.y += uArmLiftL * 0.028 * leftArmMask * (0.30 + 0.70 * forearmArc);
    }

    if (rightArmMask > 0.001) {
      vec2 shPivotR = vec2((uFaceCx + uFaceW * 0.68 - 0.5) * 2.0 * uAspect, (0.5 - (uShoulderV + 0.03)) * 2.0);
      float angR = -uArmLiftR * 0.085 * rightArmMask;
      vec2 aRelR = pos.xy - shPivotR;
      float cAR = cos(angR);
      float sAR = sin(angR);
      vec2 rotR = shPivotR + vec2(aRelR.x * cAR - aRelR.y * sAR, aRelR.x * sAR + aRelR.y * cAR);
      pos.xy = mix(pos.xy, rotR, rightArmMask);
      pos.x += (uArmSwayR * 0.024 + uArmLiftR * 0.010) * rightArmMask * (0.35 + 0.65 * forearmArc);
      pos.y += uArmLiftR * 0.028 * rightArmMask * (0.30 + 0.70 * forearmArc);
    }

    // Fluid upper-body sway + subtle natural shoulder rock around waist pivot
    float swayPivot = clamp((0.92 - vImg) / 0.82, 0.0, 1.0);
    float leanAngle = uBodySway * 0.028 * swayPivot;
    vec2 waistPivot = vec2((uFaceCx - 0.5) * 2.0 * uAspect, -0.82);
    vec2 wRel = pos.xy - waistPivot;
    float cL = cos(leanAngle);
    float sL = sin(leanAngle);
    pos.xy = waistPivot + vec2(wRel.x * cL - wRel.y * sL, wRel.x * sL + wRel.y * cL);
    pos.x += uBodySway * 0.022 * swayPivot;
    pos.y -= abs(uBodySway) * 0.005 * swayPivot;

    // 2) Independent Live2D Head Pivot around exact Neck joint (smooth roll, nod & 2.5D turn!)
    float headMask = 1.0 - smoothstep(uNeckV - 0.05, uNeckV + 0.04, vImg);
    vec2 neckPivot = vec2((uFaceCx - 0.5) * 2.0 * uAspect, (0.5 - uNeckV) * 2.0);
    vec2 pRel = pos.xy - neckPivot;
    float cR = cos(uHeadRoll * headMask);
    float sR = sin(uHeadRoll * headMask);
    vec2 rotated = vec2(pRel.x * cR - pRel.y * sR, pRel.x * sR + pRel.y * cR);
    pos.xy = mix(pos.xy, rotated + neckPivot, headMask);

    // Subtle vertical nod
    pos.y += uHeadPitch * 0.028 * headMask;

    // 3) Clean Rigid-Face 2.5D Parallax (keeps eyes, nose & chin 100% undistorted when dragged!)
    float relDepth = (depth - 0.50);
    pos.z += depth * 0.035;
    pos.x += uHeadYaw * (0.012 * relDepth * (0.35 + 0.65 * headMask) + 0.018 * headMask);
    pos.y += uHeadPitch * (0.009 * relDepth * (0.35 + 0.65 * headMask));

    // 4) Live Spring-Damped Flowing Hair Physics (twin-tails, long black locks & waves!)
    float distFromFaceX = abs(uv.x - uFaceCx);
    float isOuterHair = smoothstep(uFaceW * 0.42, uFaceW * 0.85, distFromFaceX);
    float hairVert = smoothstep(uHeadTopV + 0.03, uNeckV + 0.14, vImg) * (1.0 - smoothstep(0.68, 0.92, vImg));
    float hairMask = isOuterHair * hairVert;
    float wave = sin(uTime * 2.1 + vImg * 9.0 + uv.x * 4.0) * 0.0045;
    pos.x += (uHairSwingX * 0.055 + wave) * hairMask;
    pos.y += (uHairBounceY * 0.025 + cos(uTime * 1.7 + uv.x * 5.0) * 0.002) * hairMask;

    gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
  }
`;

const LIVE2D_FRAGMENT_SHADER = /* glsl */ `
  uniform sampler2D uCharMap;
  uniform vec2 uTexelSize;
  uniform float uAspect;
  uniform vec4 uEyeL;        // (u, vImg, rx, ry)
  uniform vec4 uEyeR;        // (u, vImg, rx, ry)
  uniform vec4 uMouth;       // (u, vImg, rx, ry)
  uniform float uFaceW;
  uniform vec3 uSkinRGB;
  uniform vec3 uLipRGB;
  uniform vec3 uRimColor;
  uniform vec3 uLightKeyColor;
  uniform float uLightKeyStrength;
  uniform float uRimStrength;

  uniform vec2 uGaze;        // (-1..1, -1..1)
  uniform float uBlinkL;     // 0..1
  uniform float uBlinkR;     // 0..1
  uniform float uHappyEyes;  // 0 or 1 (^ ^ closed smiling eyes — ONLY peak headpat!)
  uniform float uEyeSmile;   // 0..1 (bright Duchenne Korean aegyo-sal lower-lid smile lift!)
  uniform float uEyeOpen;    // 0..1 (bright alert eye-widen + dewy iris catchlight sparkle!)
  uniform float uMouthOpen;  // 0..1 (VoxCPM2 lip-sync & bright laugh)
  uniform float uMouthWidth; // 0..1 (vowel roundness/width)
  uniform float uSmile;      // -0.35..1.0
  uniform float uBlush;      // 0..1
  uniform float uBrowSkep;   // 0..1
  uniform float uBrowUp;     // 0..1
  uniform float uBrowConcern;// 0..1 (empathetic /\ inner-brow worry)
  uniform float uTime;

  varying vec2 vUv;
  varying float vDepth;

  vec2 toGlUv(vec2 pImg) {
    return vec2(pImg.x, 1.0 - pImg.y);
  }

  // Evaluate single Live2D eye: crisp iris gaze + bright alert aegyo-sal eye-smile + zero-haze blink / wink / happy (^ ^)
  void applyEye(
    inout vec2 pImg,
    vec4 eye,
    float blink,
    float happy,
    float sideSign,
    out float lidCover,
    out float lashLine,
    out float creaseLine,
    out float sparkleBoost,
    out vec3 lidSkin
  ) {
    // True almond eye opening center & radii (strictly inside face temples — never hits side hair or brows!)
    vec2 eyeCtr = vec2(eye.x, eye.y + eye.w * 0.40);
    vec2 eyeRad = vec2(eye.z * 1.18, eye.w * 1.52);
    vec2 aRel = (pImg - eyeCtr) / eyeRad; // x,y in roughly -1..1 across exact almond socket
    float rAlmond = length(aRel * vec2(0.96, 0.98));

    float effBlink = max(blink, happy);
    float awakeFactor = 1.0 - smoothstep(0.05, 0.55, effBlink);

    // 1) Crisp, Ultra-Gentle Iris-Only 60 FPS Gaze Tracking (NEVER stretches eyelids or squashes irises!)
    vec2 irisRel = (pImg - vec2(eye.x, eye.y + eye.w * 0.28)) / vec2(eye.z * 0.62, eye.w * 0.82);
    float gazeEnv = exp(-dot(irisRel, irisRel) * 2.4) * awakeFactor;
    pImg.x -= uGaze.x * eye.z * 0.16 * gazeEnv;
    pImg.y += uGaze.y * eye.w * 0.14 * gazeEnv;

    // 2) Dewy Soft Starlight Catchlight Twinkle inside upper-inner iris (100% pure undistorted eyes!)
    sparkleBoost = 0.0;
    if (awakeFactor > 0.5 && rAlmond < 1.0) {
      vec2 specPos = vec2(-0.18 + uGaze.x * 0.12, -0.18 - uGaze.y * 0.10);
      vec2 dSpec = (irisRel - specPos) / vec2(0.20, 0.24);
      float twinkle = 0.80 + 0.20 * sin(uTime * 3.2 + sideSign * 0.6);
      sparkleBoost = exp(-dot(dSpec, dSpec) * 4.2) * (0.20 + uEyeOpen * 0.28 + uEyeSmile * 0.20) * twinkle * awakeFactor;
    }

    lidCover = 0.0;
    lashLine = 0.0;
    creaseLine = 0.0;
    lidSkin = uSkinRGB;

    // Strictly gate lid veil above 0.04 so open eyes stay 100.00% crystal-sharp with ZERO haze!
    if (effBlink > 0.04 && rAlmond < 1.38) {
      // Sample smooth cheek & bridge skin strictly inside inner-mid cheek (never picks up outer sparkle dots or side hair!)
      float clampedX = eyeCtr.x + clamp(aRel.x, -0.35, 0.35) * eyeRad.x;
      vec3 sBotC = texture2D(uCharMap, toGlUv(vec2(clampedX, eyeCtr.y + eyeRad.y * 1.16))).rgb;
      vec3 sBotL = texture2D(uCharMap, toGlUv(vec2(eyeCtr.x - eyeRad.x * 0.28, eyeCtr.y + eyeRad.y * 1.18))).rgb;
      vec3 sBotR = texture2D(uCharMap, toGlUv(vec2(eyeCtr.x + eyeRad.x * 0.28, eyeCtr.y + eyeRad.y * 1.18))).rgb;
      vec3 sBridge = texture2D(uCharMap, toGlUv(vec2(mix(eyeCtr.x, 0.5, 0.56), eyeCtr.y + eyeRad.y * 0.12))).rgb;
      vec3 botMatched = 0.5 * sBotC + 0.25 * sBotL + 0.25 * sBotR;
      float vGrad = clamp(aRel.y * 0.5 + 0.5, 0.0, 1.0);
      vec3 topTint = mix(sBridge, botMatched, 0.35) * vec3(0.985, 0.945, 0.935);
      lidSkin = mix(topTint, botMatched, smoothstep(0.08, 0.92, vGrad));

      // Wide, ultra-soft feathered almond cover (100% hides original upper+lower lashes with ZERO puffy rim!)
      float almondMask = 1.0 - smoothstep(0.76, 1.18, rAlmond);

      // Blink curves gently downward with subtle Korean upturned cat-eye outer wing (︶)
      float blinkArcY = 0.18 + 0.14 * (1.0 - aRel.x * aRel.x) - 0.14 * sideSign * aRel.x;
      // Happy crescent sits NATURALLY centered right in the middle of the eye socket (NOT high up by bangs!)
      float happyArcY = 0.02 + 0.44 * (aRel.x * aRel.x) - 0.06 * sideSign * aRel.x;
      float targetArcY = mix(blinkArcY, happyArcY, happy);

      float curtainY = mix(-1.05, 1.15, effBlink) + 0.10 * (1.0 - aRel.x * aRel.x);
      float curtainCover = 1.0 - smoothstep(curtainY - 0.16, curtainY + 0.12, aRel.y);
      float fullVeil = smoothstep(0.46, 0.88, effBlink);
      lidCover = clamp(almondMask * max(curtainCover, fullVeil) * smoothstep(0.04, 0.18, effBlink), 0.0, 1.0);

      if (effBlink < 0.88 && aRel.y > curtainY - 0.1 && almondMask > 0.05) {
        pImg.y -= (effBlink * 0.24) * eyeRad.y * almondMask * (1.0 - fullVeil);
      }

      float activeArcY = mix(min(curtainY, blinkArcY), targetArcY, smoothstep(0.45, 0.88, effBlink));
      float distArc = abs(aRel.y - activeArcY);
      // Graceful tapered anime Korean lash: thicker in upper arch, razor-fine tapered points at both ends + subtle wing!
      float endTaper = 1.0 - smoothstep(0.55, 0.94, abs(aRel.x));
      float wingBoost = 1.0 + 0.24 * clamp(sideSign * aRel.x, 0.0, 1.0);
      float thick = mix(0.082, 0.112, happy) * (0.35 + 0.65 * endTaper) * wingBoost;
      float horizSpan = 1.0 - smoothstep(0.74, 0.96, abs(aRel.x));
      float stroke = (1.0 - smoothstep(thick * 0.35, thick * 1.15, distArc)) * horizSpan;
      lashLine = clamp(stroke * smoothstep(0.22, 0.65, effBlink), 0.0, 1.0);

      // Subtle delicate warm lid crease slightly above closed lash (gives authentic hand-drawn anime depth!)
      float creaseOff = mix(-0.34, -0.26, happy);
      float creaseDist = abs(aRel.y - (activeArcY + creaseOff));
      float creaseSpan = 1.0 - smoothstep(0.38, 0.72, abs(aRel.x));
      creaseLine = (1.0 - smoothstep(0.02, 0.065, creaseDist)) * creaseSpan * smoothstep(0.5, 0.92, effBlink) * mix(0.18, 0.11, happy);
    }
  }

  void main() {
    // Work in top-down image space pImg = (u, 1.0 - v) to match calibrated rig.json directly!
    vec2 pImg = vec2(vUv.x, 1.0 - vUv.y);

    // 1) Expressive Independent Inner/Outer Eyebrow Acting — strictly isolated ABOVE upper lashes!
    vec2 browL = vec2(uEyeL.x, uEyeL.y - uEyeL.w * 2.15);
    vec2 browR = vec2(uEyeR.x, uEyeR.y - uEyeR.w * 2.15);
    vec2 dBL = (pImg - browL) / vec2(uEyeL.z * 1.42, uEyeL.w * 1.05);
    vec2 dBR = (pImg - browR) / vec2(uEyeR.z * 1.42, uEyeR.w * 1.05);
    // Hard-shield upper eyelid & eyelashes with a wide, kink-free ramp so bangs crossing the brow stay silky!
    float aboveEyeL = 1.0 - smoothstep(uEyeL.y - uEyeL.w * 2.05, uEyeL.y - uEyeL.w * 1.15, pImg.y);
    float aboveEyeR = 1.0 - smoothstep(uEyeR.y - uEyeR.w * 2.05, uEyeR.y - uEyeR.w * 1.15, pImg.y);
    float envBL = exp(-dot(dBL, dBL) * 1.25) * aboveEyeL;
    float envBR = exp(-dot(dBR, dBR) * 1.25) * aboveEyeR;
    // Inner-brow tilt factor (+1 toward nose bridge, -1 toward outer temple) for empathetic /\ worry!
    float innerTiltL = clamp(dBL.x * 0.75, -0.7, 0.9);
    float innerTiltR = clamp(-dBR.x * 0.75, -0.7, 0.9);
    // Moving sample UV DOWN (+y) lifts the painted eyebrow UP visually!
    pImg.y += (uBrowUp * 0.48 - uBrowSkep * 0.42 + uBrowConcern * 0.70 * innerTiltL) * uEyeL.w * envBL;
    pImg.y += (uBrowUp * 0.48 + uBrowSkep * 0.68 + uBrowConcern * 0.70 * innerTiltR) * uEyeR.w * envBR;

    // 2) Live2D Eye Gaze + Bright Eye-Smile + Blink / Wink / Happy Crescent Evaluation
    float lidL, lashL, creaseL, sparkL;
    float lidR, lashR, creaseR, sparkR;
    vec3 skinL, skinR;
    applyEye(pImg, uEyeL, uBlinkL, uHappyEyes, -1.0, lidL, lashL, creaseL, sparkL, skinL);
    applyEye(pImg, uEyeR, uBlinkR, uHappyEyes,  1.0, lidR, lashR, creaseR, sparkR, skinR);

    // 3) Single-Mesh True Live2D Natural Smile & Seamless 5-Vowel Lip-Sync (ZERO split-lip bar or stray dots!)
    vec2 mRel = (pImg - uMouth.xy) / uMouth.zw;
    // Gentle organic smile corner lift — relaxes smoothly as jaw opens so corners stay seamlessly connected!
    float openDamp = 1.0 - smoothstep(0.10, 0.75, uMouthOpen) * 0.65;
    float cornerL = exp(-dot(mRel - vec2(-0.92, 0.02), mRel - vec2(-0.92, 0.02)) * 1.35);
    float cornerR = exp(-dot(mRel - vec2( 0.92, 0.02), mRel - vec2( 0.92, 0.02)) * 1.35);
    pImg.y += uSmile * openDamp * uMouth.w * 0.52 * (cornerL + cornerR);
    float smileSpread = max(0.0, uSmile) * 0.06 * exp(-dot(mRel * vec2(0.6, 0.8), mRel * vec2(0.6, 0.8)));
    pImg.x -= (pImg.x - uMouth.x) * smileSpread;

    // Seamless Speech Mouth Opening: spans cleanly corner-to-corner with ZERO stray corner dots & ZERO dark bar!
    float mouthCavityMask = 0.0;
    vec3 mouthCavityColor = vec3(0.0);
    if (uMouthOpen > 0.04) {
      float openAmt = smoothstep(0.04, 1.0, uMouthOpen);
      float wScale = 0.72 + uMouthWidth * 0.40;
      float halfW = mix(0.62, 0.92 * wScale, smoothstep(0.05, 0.55, openAmt));
      float halfH = openAmt * 1.14;
      vec2 mPost = (pImg - uMouth.xy) / uMouth.zw;
      vec2 oRel = vec2(mPost.x / max(0.24, halfW), (mPost.y - halfH * 0.22) / max(0.10, halfH));
      float yShaped = oRel.y - 0.16 * oRel.x * oRel.x;
      float cavityDist = length(vec2(oRel.x, yShaped));

      // Smoothly pull lower lip & chin down while gently anchoring upper lip Cupid's bow above the opening
      float lowerLipPull = smoothstep(-0.20, 0.85, mPost.y) * exp(-dot(mPost * vec2(0.54, 0.36), mPost * vec2(0.54, 0.36)));
      float upperLipPull = smoothstep(0.20, -0.85, mPost.y) * exp(-dot(mPost * vec2(0.75, 0.75), mPost * vec2(0.75, 0.75)));
      pImg.y -= openAmt * uMouth.w * 1.24 * lowerLipPull;
      pImg.y += openAmt * uMouth.w * 0.24 * upperLipPull;

      if (cavityDist < 1.12) {
        mouthCavityMask = (1.0 - smoothstep(0.72, 1.02, cavityDist)) * smoothstep(0.04, 0.22, uMouthOpen);
        // Warm, soft soft coral-rose mouth interior (NOT harsh black/brown bar!)
        vec3 roofCol = vec3(0.46, 0.16, 0.21);
        vec3 midCol  = vec3(0.68, 0.28, 0.34);
        vec3 tongueCol = vec3(0.92, 0.56, 0.60);
        vec3 teethCol  = vec3(0.99, 0.96, 0.96);

        float vIn = clamp((yShaped + 1.0) * 0.5, 0.0, 1.0); // 0=top of opening, 1=bottom
        vec3 col = mix(roofCol, midCol, smoothstep(0.18, 0.72, vIn));
        // Soft curved pastel-rose tongue cushion
        float tongueMask = 1.0 - smoothstep(0.38, 0.88, length(vec2(oRel.x * 0.92, (yShaped - 0.52) * 1.25)));
        col = mix(col, tongueCol, tongueMask * 0.86);
        // Delicate anime upper teeth strip cleanly visible even on small/medium speech openings!
        float teethMask = (1.0 - smoothstep(0.06, 0.34, vIn)) * (1.0 - smoothstep(0.45, 0.82, abs(oRel.x))) * smoothstep(0.10, 0.32, uMouthOpen);
        col = mix(col, teethCol, teethMask * 0.90);
        // Blend opening perimeter softly into Haerin's natural coral-rose lip color
        float rimBand = smoothstep(0.64, 0.96, cavityDist);
        mouthCavityColor = mix(col, uLipRGB * 0.92, rimBand * 0.72);
      }
    }

    // Sample master high-res Haerin texture (convert back to WebGL UV y = 1 - pImg.y)
    vec2 sampleUv = vec2(pImg.x, 1.0 - pImg.y);
    vec4 tex = texture2D(uCharMap, sampleUv);
    if (tex.a < 0.01) discard;

    vec3 col = tex.rgb;

    // Crisp dewy anime iris catchlight sparkle (bright, awake, alive eyes!)
    float sparkleTotal = clamp(sparkL + sparkR, 0.0, 1.0);
    if (sparkleTotal > 0.01) {
      col = mix(col, vec3(1.0, 0.99, 1.0), sparkleTotal * 0.65);
    }

    // 4) Composite Seamless Skin-Matched Live2D Eyelids & Crisp Dark Korean Curved Lashes
    if (lidL > 0.005) col = mix(col, skinL, lidL);
    if (lidR > 0.005) col = mix(col, skinR, lidR);
    float creaseTotal = max(creaseL, creaseR);
    if (creaseTotal > 0.005) {
      col = mix(col, vec3(0.58, 0.38, 0.36), creaseTotal);
    }
    float lashTotal = max(lashL, lashR);
    if (lashTotal > 0.005) {
      vec3 lashCol = vec3(0.13, 0.07, 0.09);
      col = mix(col, lashCol, lashTotal * 0.94);
    }

    // 5) Composite Crisp Live2D Mouth Cavity
    if (mouthCavityMask > 0.005) {
      col = mix(col, mouthCavityColor, mouthCavityMask);
    }

    // 6) Delicate Korean Rosy Cheek Glow (subtle so it NEVER over-saturates the hand-painted peach blush!)
    if (uBlush > 0.01) {
      vec2 chkL = vec2(uEyeL.x - uEyeL.z * 0.18, uEyeL.y + uEyeL.w * 2.55);
      vec2 chkR = vec2(uEyeR.x + uEyeR.z * 0.18, uEyeR.y + uEyeR.w * 2.55);
      vec2 dCL = (pImg - chkL) / vec2(uEyeL.z * 1.35, uEyeL.w * 1.35);
      vec2 dCR = (pImg - chkR) / vec2(uEyeR.z * 1.35, uEyeR.w * 1.35);
      float bMask = clamp(exp(-dot(dCL, dCL) * 1.45) + exp(-dot(dCR, dCR) * 1.45), 0.0, 1.0);
      vec3 blushCol = vec3(0.99, 0.58, 0.64);
      col = mix(col, blushCol, bMask * uBlush * 0.14);
    }

    // 7) 3-Point Luminous Luminous Studio Key-Light + Hair/Silhouette Rim Glow!
    // Soft overhead-front beauty spotlight gently brightening her face & hair naturally
    vec2 keyDelta = (pImg - vec2(0.5, 0.28)) * vec2(1.15, 0.85);
    float keySpot = exp(-dot(keyDelta, keyDelta) * 2.1);
    col = mix(col, col * (1.0 + uLightKeyStrength * 0.95) + uLightKeyColor * (uLightKeyStrength * 0.42), 0.45 + 0.55 * keySpot);

    // Crisp multi-tap crisp anime backlight rim separating dark hair & outfit cleanly from stage!
    float aL = texture2D(uCharMap, sampleUv + vec2(-uTexelSize.x * 4.0, 0.0)).a;
    float aR = texture2D(uCharMap, sampleUv + vec2( uTexelSize.x * 4.0, 0.0)).a;
    float aT = texture2D(uCharMap, sampleUv + vec2(0.0,  uTexelSize.y * 4.5)).a;
    float aTL = texture2D(uCharMap, sampleUv + vec2(-uTexelSize.x * 3.0,  uTexelSize.y * 3.0)).a;
    float aTR = texture2D(uCharMap, sampleUv + vec2( uTexelSize.x * 3.0,  uTexelSize.y * 3.0)).a;
    float edgeFactor = clamp(1.0 - min(min(min(aL, aR), aT), min(aTL, aTR)), 0.0, 1.0);
    // Slightly stronger rim along top hair & shoulders (overhead studio backlight feel)
    float topBias = mix(1.0, 0.62, smoothstep(0.18, 0.85, pImg.y));
    col += uRimColor * edgeFactor * uRimStrength * topBias;

    gl_FragColor = vec4(min(col, vec3(1.0)), tex.a);
  }
`;

export interface HaerinCustom3DEngineCallbacks {
  onStyleChanged?: (style: HaerinStyleMeta) => void;
  onLoadingChange?: (loading: boolean) => void;
  onInteractionToast?: (message: string) => void;
  onActivePoseChange?: (pose: InteractivePoseId | null) => void;
}

interface BurstParticle {
  sprite: THREE.Sprite;
  vel: THREE.Vector3;
  age: number;
  life: number;
}

/**
 * Stylized Anime Portrait / Live2D 2.5D Interactive Haerin Engine.
 *
 * Delivers 100% faithful Haerin likeness in museum-grade anime art with silky 60 FPS
 * single-mesh Live2D WebGL2 animation (ZERO double-mouth ghosting, ZERO clay blobs!):
 *  - Real 2.5D depth-relief parallax head turn & drag orbit
 *  - Live 60 FPS iris eye-gaze tracking, double blinking, wink & happy crescent eyes (^ ^)
 *  - Single-mesh Live2D 5-vowel lip-sync synced to VoxCPM2 48kHz Bahasa Indonesia
 *  - Spring-damped flowing hair physics (twin-tails, long black hair & curtain bangs)
 *  - Mood-reactive 3D Luminous Celestial starlight stage, celestial halo & headpat heart bursts
 */
export class HaerinCustom3DEngine {
  private readonly container: HTMLElement;
  private readonly sampleLipSync: () => LipSyncFrame;
  private readonly callbacks: HaerinCustom3DEngineCallbacks;

  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly texLoader = new THREE.TextureLoader();

  // Luminous 3D Studio Backdrop elements
  private readonly skyUniforms: {
    uTop: { value: THREE.Color };
    uMid: { value: THREE.Color };
    uBot: { value: THREE.Color };
    uAuraColor: { value: THREE.Color };
    uAuraStrength: { value: number };
    uBeamStrength: { value: number };
    uTime: { value: number };
  };
  private readonly haloRing: THREE.Mesh;
  private readonly haloMat: THREE.MeshBasicMaterial;
  private readonly starPoints: THREE.Points;
  private readonly starMat: THREE.PointsMaterial;
  private readonly burstGroup = new THREE.Group();
  private readonly bursts: BurstParticle[] = [];
  private readonly heartTex: THREE.CanvasTexture;
  private readonly sparkleTex: THREE.CanvasTexture;

  // Active Live2D Character Mesh & Shader Uniforms
  private charMesh: THREE.Mesh | null = null;
  private charUniforms: Record<string, THREE.IUniform> | null = null;
  private activeRig: RigSpec | null = null;
  private charTex: THREE.Texture | null = null;
  private depthTex: THREE.Texture | null = null;
  private readonly charGroup = new THREE.Group();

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

  // Autonomous Natural Human Motion Director (zero manual triggers needed!)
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
  private dragYawOffset = 0;
  private dragPitchOffset = 0;
  private dragStart = { x: 0, y: 0 };
  private pointerDownPos = { x: 0, y: 0 };

  // Smooth spring physics state (every channel velocity-smoothed for liquid-silk motion!)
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
  private smoothSmile = 0.45;
  private smoothBlush = 0.0;
  private smoothBrowSkep = 0;
  private smoothBrowUp = 0.14;
  private smoothBrowConcern = 0;
  private smoothEyeSmile = 0.24;
  private smoothEyeOpen = 0.22;
  private smoothHappyEyes = 0;
  private smoothGazeX = 0;
  private smoothGazeY = 0;

  // Camera framing presets (Portrait, Close-Up, Full View)
  private cameraPreset: CameraPreset = 'portrait';
  private camPosTarget = new THREE.Vector3(0, 0.24, 1.92);
  private camLookTarget = new THREE.Vector3(0, 0.24, 0);
  private readonly camCurrentLook = new THREE.Vector3(0, 0.24, 0);

  // 3-Point Luminous Studio Lighting + Mood-reactive colors
  private lightMode: StudioLightMode = 'studio';
  private readonly curRim = new THREE.Color(STUDIO_LIGHTS.studio.rimColor);
  private readonly curSkyTop = new THREE.Color(STUDIO_LIGHTS.studio.skyTop);
  private readonly curSkyMid = new THREE.Color(STUDIO_LIGHTS.studio.skyMid);
  private readonly curSkyBot = new THREE.Color(STUDIO_LIGHTS.studio.skyBot);
  private readonly curAuraColor = new THREE.Color(STUDIO_LIGHTS.studio.auraColor);
  private readonly curKeyColor = new THREE.Color(STUDIO_LIGHTS.studio.keyColor);
  private readonly curStarColor = new THREE.Color(STUDIO_LIGHTS.studio.starColor);
  private curAuraStrength = STUDIO_LIGHTS.studio.auraStrength;
  private curBeamStrength = STUDIO_LIGHTS.studio.beamStrength;
  private curKeyStrength = STUDIO_LIGHTS.studio.keyStrength;
  private curRimStrength = STUDIO_LIGHTS.studio.rimStrength;
  private curHaloOpacity = STUDIO_LIGHTS.studio.haloOpacity;
  private curStarOpacity = STUDIO_LIGHTS.studio.starOpacity;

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
    initialStyle: HaerinStyleId = 'haerin_star',
    initialPreset: CameraPreset = 'portrait',
    initialLight: StudioLightMode = 'studio',
  ) {
    this.container = container;
    this.sampleLipSync = sampleLipSync;
    this.callbacks = callbacks;
    this.cameraPreset = initialPreset;
    this.lightMode = initialLight;
    const initL = STUDIO_LIGHTS[initialLight];
    this.curRim.setHex(initL.rimColor);
    this.curSkyTop.setHex(initL.skyTop);
    this.curSkyMid.setHex(initL.skyMid);
    this.curSkyBot.setHex(initL.skyBot);
    this.curAuraColor.setHex(initL.auraColor);
    this.curKeyColor.setHex(initL.keyColor);
    this.curStarColor.setHex(initL.starColor);
    this.curAuraStrength = initL.auraStrength;
    this.curBeamStrength = initL.beamStrength;
    this.curKeyStrength = initL.keyStrength;
    this.curRimStrength = initL.rimStrength;
    this.curHaloOpacity = initL.haloOpacity;
    this.curStarOpacity = initL.starOpacity;
    const qp = new URLSearchParams(window.location.search).get('demo');
    this.demoMode = qp ? qp.toLowerCase() : null;

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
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
    this.camera.position.set(0, 0.24, 1.92);

    // 1) Luminous 3-Point Luminous Anime Studio Backdrop with Overhead Volumetric Sunbeams & Spotlight Aura
    this.skyUniforms = {
      uTop: { value: this.curSkyTop.clone() },
      uMid: { value: this.curSkyMid.clone() },
      uBot: { value: this.curSkyBot.clone() },
      uAuraColor: { value: this.curAuraColor.clone() },
      uAuraStrength: { value: this.curAuraStrength },
      uBeamStrength: { value: this.curBeamStrength },
      uTime: { value: 0 },
    };
    const sky = new THREE.Mesh(
      new THREE.PlaneGeometry(18, 12),
      new THREE.ShaderMaterial({
        depthWrite: false,
        uniforms: this.skyUniforms,
        vertexShader: `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: `
          uniform vec3 uTop;
          uniform vec3 uMid;
          uniform vec3 uBot;
          uniform vec3 uAuraColor;
          uniform float uAuraStrength;
          uniform float uBeamStrength;
          uniform float uTime;
          varying vec2 vUv;
          void main() {
            float y = vUv.y;
            vec3 col = y > 0.45
              ? mix(uMid, uTop, smoothstep(0.45, 1.0, y))
              : mix(uBot, uMid, smoothstep(0.0, 0.45, y));

            // 1) Radiant studio key-light spotlight halo glowing softly behind Haerin's crown & shoulders
            vec2 dCore = (vUv - vec2(0.5, 0.56)) * vec2(1.35, 1.0);
            float coreGlow = exp(-dot(dCore, dCore) * 3.1) * (0.85 + 0.08 * sin(uTime * 1.05));
            float wideGlow = exp(-dot(dCore * 0.62, dCore * 0.62) * 2.2) * 0.45;
            col += uAuraColor * (coreGlow * 0.55 + wideGlow * 0.35) * uAuraStrength;

            // 2) Soft overhead volumetric studio sunbeams gently drifting across stage
            vec2 topOrg = vUv - vec2(0.48, 1.08);
            float rayAngle = topOrg.x / max(0.18, -topOrg.y);
            float beam1 = pow(max(0.0, cos((rayAngle - 0.12 + sin(uTime * 0.35) * 0.04) * 3.8)), 4.0);
            float beam2 = pow(max(0.0, cos((rayAngle + 0.34 - cos(uTime * 0.28) * 0.05) * 5.2)), 5.0);
            float beamFade = smoothstep(0.08, 0.92, vUv.y) * exp(-abs(vUv.x - 0.5) * 2.1);
            col += uAuraColor * (beam1 * 0.55 + beam2 * 0.35) * beamFade * uBeamStrength;

            // 3) Soft studio floor bounce light at bottom center
            vec2 dFloor = (vUv - vec2(0.5, 0.08)) * vec2(0.9, 2.2);
            col += uAuraColor * exp(-dot(dFloor, dFloor) * 3.5) * (uAuraStrength * 0.16);

            gl_FragColor = vec4(min(col, vec3(1.0)), 1.0);
          }
        `,
      }),
    );
    sky.position.z = -3.8;
    this.scene.add(sky);

    // 2) Subtle Rotating Luminous Celestiall Constellation Ring behind shoulders
    this.haloMat = new THREE.MeshBasicMaterial({
      map: this.createCelestialHaloTexture(),
      color: this.curRim.clone(),
      transparent: true,
      opacity: this.curHaloOpacity,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.haloRing = new THREE.Mesh(new THREE.PlaneGeometry(2.15, 2.15), this.haloMat);
    this.haloRing.position.set(0, 0.32, -1.15);
    this.scene.add(this.haloRing);

    // 3) 140 Floating 3D Soft Starlight & Bokeh Motes
    const starCount = 140;
    const starPos = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
      starPos[i * 3 + 0] = (Math.random() - 0.5) * 5.2;
      starPos[i * 3 + 1] = (Math.random() - 0.5) * 3.6;
      starPos[i * 3 + 2] = -2.4 + Math.random() * 2.1;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    this.sparkleTex = this.createSparkleTexture();
    this.heartTex = this.createHeartTexture();
    this.starMat = new THREE.PointsMaterial({
      map: this.sparkleTex,
      color: 0xe6dcff,
      size: 0.085,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.starPoints = new THREE.Points(starGeo, this.starMat);
    this.scene.add(this.starPoints);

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
    window.addEventListener('pointerup', this.handlePointerUp);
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
    g.addColorStop(0.28, 'rgba(230,220,255,0.75)');
    g.addColorStop(1, 'rgba(200,190,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(32, 6);
    ctx.quadraticCurveTo(34, 30, 58, 32);
    ctx.quadraticCurveTo(34, 34, 32, 58);
    ctx.quadraticCurveTo(30, 34, 6, 32);
    ctx.quadraticCurveTo(30, 30, 32, 6);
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
    ctx.fillStyle = '#ff92be';
    ctx.shadowColor = '#ff7ab2';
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

  private createCelestialHaloTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 512;
    const ctx = c.getContext('2d')!;
    ctx.translate(256, 256);
    ctx.strokeStyle = 'rgba(255,255,255,0.62)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(0, 0, 210, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255,255,255,0.34)';
    ctx.setLineDash([8, 12]);
    ctx.beginPath();
    ctx.arc(0, 0, 184, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // 8 delicate delicate orbital ticks around the ring
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      const x = Math.cos(a) * 210;
      const y = Math.sin(a) * 210;
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.beginPath();
      ctx.arc(x, y, i % 2 === 0 ? 5.5 : 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private spawnReactionBurst(kind: 'heart' | 'sparkle', count = 7): void {
    const tex = kind === 'heart' ? this.heartTex : this.sparkleTex;
    const eyeWorldY = this.activeRig
      ? (0.5 - 0.5 * (this.activeRig.eyeL.v + this.activeRig.eyeR.v)) * 2.0
      : 0.42;
    for (let i = 0; i < count; i++) {
      const mat = new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const sp = new THREE.Sprite(mat);
      const s = 0.052 + Math.random() * 0.036;
      sp.scale.set(s, s, 1);
      const side = i % 2 === 0 ? -1 : 1;
      sp.position.set(
        side * (0.28 + Math.random() * 0.24),
        eyeWorldY - 0.12 + Math.random() * 0.36,
        0.16 + Math.random() * 0.08,
      );
      this.burstGroup.add(sp);
      this.bursts.push({
        sprite: sp,
        vel: new THREE.Vector3(
          side * (0.04 + Math.random() * 0.09),
          0.18 + Math.random() * 0.16,
          0,
        ),
        age: 0,
        life: 1.3 + Math.random() * 0.65,
      });
    }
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

      const [cTex, dTex] = await Promise.all([
        this.texLoader.loadAsync(data.characterUrl),
        this.texLoader.loadAsync(data.depthUrl),
      ]);
      if (this.disposed || seq !== this.loadSeq) {
        cTex.dispose();
        dTex.dispose();
        return;
      }

      cTex.colorSpace = THREE.SRGBColorSpace;
      cTex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
      dTex.minFilter = THREE.LinearFilter;
      dTex.magFilter = THREE.LinearFilter;

      this.mountLive2DMesh(cTex, dTex, data.rig);
      this.callbacks.onStyleChanged?.(meta);
      this.callbacks.onLoadingChange?.(false);
    } catch (err) {
      console.error('[HaerinCustom3DEngine] Failed to load Live2D Haerin style:', err);
      if (!this.disposed && seq === this.loadSeq) {
        this.callbacks.onLoadingChange?.(false);
      }
    }
  }

  async loadCustomFile(file: File): Promise<void> {
    return this.loadCustomGlbFile(file);
  }

  async loadCustomGlbFile(file: File): Promise<void> {
    // Supports dropping any custom portrait image (.png/.jpg/.webp) to animate live!
    if (!/\.(png|jpe?g|webp)$/i.test(file.name)) {
      this.callbacks.onInteractionToast?.('Unggah gambar portrait (.png / .jpg / .webp) untuk Live2D');
      return;
    }
    const url = URL.createObjectURL(file);
    try {
      const cTex = await this.texLoader.loadAsync(url);
      cTex.colorSpace = THREE.SRGBColorSpace;
      const img = cTex.image as HTMLImageElement;
      const aspect = (img?.width || 960) / Math.max(1, img?.height || 1280);
      // Fallback soft radial depth texture
      const dc = document.createElement('canvas');
      dc.width = 128;
      dc.height = 128;
      const dctx = dc.getContext('2d')!;
      const g = dctx.createRadialGradient(64, 52, 8, 64, 64, 62);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(1, '#303030');
      dctx.fillStyle = g;
      dctx.fillRect(0, 0, 128, 128);
      const dTex = new THREE.CanvasTexture(dc);
      const rig: RigSpec = {
        width: img?.width || 960,
        height: img?.height || 1280,
        aspect,
        fullBody: aspect < 0.85,
        faceCx: 0.5,
        faceW: 0.24,
        headTopV: 0.14,
        eyeL: { u: 0.435, v: 0.36, rx: 0.036, ry: 0.02 },
        eyeR: { u: 0.565, v: 0.36, rx: 0.036, ry: 0.02 },
        mouth: { u: 0.5, v: 0.49, rx: 0.032, ry: 0.015 },
        chinV: 0.55,
        neckV: 0.6,
        shoulderV: 0.68,
        skinRGB: [0.96, 0.86, 0.82],
        lipRGB: [0.88, 0.5, 0.52],
      };
      this.mountLive2DMesh(cTex, dTex, rig);
      this.callbacks.onInteractionToast?.(`Portrait "${file.name}" siap dianimasikan`);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  private mountLive2DMesh(cTex: THREE.Texture, dTex: THREE.Texture, rig: RigSpec): void {
    this.disposeActiveMesh();

    this.charTex = cTex;
    this.depthTex = dTex;
    this.activeRig = rig;

    const planeH = 2.0;
    const planeW = planeH * rig.aspect;
    const geo = new THREE.PlaneGeometry(planeW, planeH, 96, 128);

    const uniforms: Record<string, THREE.IUniform> = {
      uCharMap: { value: cTex },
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
      uEyeL: { value: new THREE.Vector4(rig.eyeL.u, rig.eyeL.v, rig.eyeL.rx, rig.eyeL.ry) },
      uEyeR: { value: new THREE.Vector4(rig.eyeR.u, rig.eyeR.v, rig.eyeR.rx, rig.eyeR.ry) },
      uMouth: { value: new THREE.Vector4(rig.mouth.u, rig.mouth.v, rig.mouth.rx, rig.mouth.ry) },
      uSkinRGB: { value: new THREE.Vector3(...rig.skinRGB) },
      uLipRGB: { value: new THREE.Vector3(...rig.lipRGB) },
      uRimColor: { value: this.curRim.clone() },
      uLightKeyColor: { value: this.curKeyColor.clone() },
      uLightKeyStrength: { value: this.curKeyStrength },
      uRimStrength: { value: this.curRimStrength },
      uGaze: { value: new THREE.Vector2(0, 0) },
      uBlinkL: { value: 0 },
      uBlinkR: { value: 0 },
      uHappyEyes: { value: 0 },
      uEyeSmile: { value: 0.32 },
      uEyeOpen: { value: 0.24 },
      uMouthOpen: { value: 0 },
      uMouthWidth: { value: 0.5 },
      uSmile: { value: 0.45 },
      uBlush: { value: 0.14 },
      uBrowSkep: { value: 0 },
      uBrowUp: { value: 0.16 },
      uBrowConcern: { value: 0 },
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
    if (pose === 'headpat') {
      this.headpatTimer = 3.4;
      this.activePose = 'headpat';
      this.poseTimer = 0;
      this.poseDuration = 3.4;
      this.hairBounceVel += 0.55;
      this.spawnReactionBurst('heart', 8);
      if (showToast) {
        this.callbacks.onInteractionToast?.('"Ehehe~ makasih ya!"');
      }
      return;
    }

    this.activePose = pose;
    this.poseTimer = 0;
    this.poseDuration =
      pose === 'dance' ? 4.4 : pose === 'spin' ? 3.8 : pose === 'model' ? 3.2 : pose === 'shoot' ? 2.6 : 3.0;
    if (pose === 'peace' || pose === 'model' || pose === 'greeting' || pose === 'dance') {
      this.spawnReactionBurst('sparkle', 7);
    } else if (pose === 'shoot') {
      this.spawnReactionBurst('heart', 6);
    }

    if (showToast) {
      const labels: Record<Exclude<InteractivePoseId, 'headpat'>, string> = {
        greeting: '"Hai! Aku Rin, siap bantu atur fokus kamu hari ini~"',
        peace: '"Satu langkah kecil dulu ya biar kelar!"',
        model: 'Idol Charm',
        spin: '2.5D Parallax Showcase',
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
    this.microGesture = anim;
    this.microGestureTimer = 0;
    this.microGestureDuration = anim === 'shake_head' ? 1.4 : anim === 'nod' ? 1.2 : 1.65;
  }

  setCameraPreset(preset: CameraPreset, immediate = false): void {
    this.cameraPreset = preset;
    const rig = this.activeRig;
    const isFull = rig?.fullBody ?? true;
    const rigAspect = rig?.aspect ?? 0.56;
    const eyeWorldY = rig ? (0.5 - 0.5 * (rig.eyeL.v + rig.eyeR.v)) * 2.0 : 0.42;
    const crownWorldY = rig ? (0.5 - rig.headTopV) * 2.0 : 0.88;

    // Responsive aspect-aware framing: guarantees zero horizontal cropping on tall mobile phones
    // (Galaxy S22 Ultra 412x915, iPhone 390x844) as well as tablets and desktop widescreens!
    const vw = Math.max(1, this.container.clientWidth);
    const vh = Math.max(1, this.container.clientHeight);
    const viewAspect = Math.max(0.38, vw / vh);
    const isPortraitScreen = viewAspect < 0.88;
    const halfFovTan = Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5));
    const zForWidth = (worldW: number) => (worldW * 0.5) / (halfFovTan * viewAspect);

    if (preset === 'closeup') {
      const baseZ = isFull ? 1.24 : 1.72;
      const desiredW = isFull ? rigAspect * 1.22 : rigAspect * 0.96;
      const z = isPortraitScreen ? Math.max(baseZ, zForWidth(desiredW)) : baseZ;
      const y = eyeWorldY + (isPortraitScreen ? 0.01 : 0.02);
      this.camPosTarget.set(0, y, z);
      this.camLookTarget.set(0, y - 0.01, 0);
    } else if (preset === 'portrait') {
      const baseZ = isFull ? 2.16 : 2.74;
      const desiredW = isFull ? rigAspect * 1.56 : rigAspect * 1.22;
      const z = isPortraitScreen ? Math.max(baseZ, zForWidth(desiredW)) : baseZ;
      const baseY = isFull ? eyeWorldY - (isPortraitScreen ? 0.14 : 0.12) : eyeWorldY - (isPortraitScreen ? 0.04 : 0.03);
      const y = isPortraitScreen ? baseY : Math.max(baseY, crownWorldY - (isFull ? 0.46 : 0.56));
      this.camPosTarget.set(0, y, z);
      this.camLookTarget.set(0, y, 0);
    } else {
      const baseZ = isFull ? 3.42 : 3.16;
      const desiredW = isFull ? rigAspect * 1.94 : rigAspect * 1.52;
      const z = isPortraitScreen ? Math.max(baseZ, zForWidth(desiredW)) : baseZ;
      const y = isFull ? Math.max(0.02, crownWorldY - (isPortraitScreen ? 0.72 : 0.78)) : 0.08;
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
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    if (this.activeRig) {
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
      const dx = (e.clientX - this.dragStart.x) / Math.max(200, rect.width);
      const dy = (e.clientY - this.dragStart.y) / Math.max(200, rect.height);
      this.dragYawOffset = THREE.MathUtils.clamp(dx * 1.4, -0.58, 0.58);
      this.dragPitchOffset = THREE.MathUtils.clamp(-dy * 0.9, -0.34, 0.34);
    }
  };

  private handlePointerLeave = (): void => {
    if (!this.isDragging) {
      this.pointerX = 0;
      this.pointerY = 0;
    }
  };

  private handlePointerDown = (e: PointerEvent): void => {
    this.isDragging = true;
    this.dragStart = { x: e.clientX, y: e.clientY };
    this.pointerDownPos = { x: e.clientX, y: e.clientY };
    this.renderer.domElement.style.cursor = 'grabbing';
  };

  private handlePointerUp = (e: PointerEvent): void => {
    if (!this.isDragging) return;
    this.isDragging = false;
    this.renderer.domElement.style.cursor = 'grab';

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
    if (vImg <= this.activeRig.chinV + 0.02) {
      this.playInteractivePose('headpat', true);
    } else {
      const cycle: InteractivePoseId[] = ['greeting', 'peace', 'shoot', 'model', 'spin', 'dance'];
      const next = cycle[this.bodyClickIdx % cycle.length];
      this.bodyClickIdx += 1;
      this.playInteractivePose(next, true);
    }
  };

  private handleDoubleClick = (): void => {
    this.dragYawOffset = 0;
    this.dragPitchOffset = 0;
    this.setCameraPreset(this.cameraPreset, false);
  };

  private animate = (): void => {
    if (this.disposed) return;
    this.rafId = window.requestAnimationFrame(this.animate);

    // Bulletproof container-size guard: prevents ANY horizontal/vertical stretching when sidebar toggles!
    const cw = Math.max(this.container.clientWidth, 1);
    const ch = Math.max(this.container.clientHeight, 1);
    if (cw !== this.lastViewportW || ch !== this.lastViewportH) {
      this.handleResize();
    }

    const now = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTimeMs) / 1000));
    this.lastTimeMs = now;
    this.elapsed += dt;

    const t = this.elapsed;
    const lip = this.sampleLipSync();

    // Return gentle drag parallax smoothly to center when released
    if (!this.isDragging) {
      const decay = 1 - Math.exp(-3.2 * dt);
      this.dragYawOffset = THREE.MathUtils.lerp(this.dragYawOffset, 0, decay);
      this.dragPitchOffset = THREE.MathUtils.lerp(this.dragPitchOffset, 0, decay);
    }

    if (this.headpatTimer > 0) this.headpatTimer = Math.max(0, this.headpatTimer - dt);
    if (this.activePose) {
      this.poseTimer += dt;
      if (this.poseTimer >= this.poseDuration) {
        this.activePose = null;
        this.poseTimer = 0;
        this.callbacks.onActivePoseChange?.(null);
      }
    }

    // Smooth 3-Point Luminous Studio Lighting + Subtle Mood Tint Transitions
    const eff: AvatarEmotion = this.isThinking ? 'thinking' : this.activeEmotion;
    const pal = EMOTION_PALETTE[eff] ?? EMOTION_PALETTE.warm;
    const lcfg = STUDIO_LIGHTS[this.lightMode] ?? STUDIO_LIGHTS.studio;
    const colA = 1 - Math.exp(-3.6 * dt);

    const targetRim = new THREE.Color(lcfg.rimColor).lerp(
      new THREE.Color(this.headpatTimer > 0 ? 0xffa8d8 : pal.rim),
      this.lightMode === 'daylight' ? 0.22 : 0.42,
    );
    const moodTintWeight = this.lightMode === 'daylight' ? 0.08 : this.lightMode === 'sunset' ? 0.14 : 0.26;
    const targetSkyTop = new THREE.Color(lcfg.skyTop).lerp(new THREE.Color(pal.skyTop), moodTintWeight);
    const targetSkyMid = new THREE.Color(lcfg.skyMid).lerp(new THREE.Color(pal.skyMid), moodTintWeight);
    const targetSkyBot = new THREE.Color(lcfg.skyBot).lerp(new THREE.Color(pal.skyBot), moodTintWeight);

    this.curRim.lerp(targetRim, colA);
    this.curSkyTop.lerp(targetSkyTop, colA);
    this.curSkyMid.lerp(targetSkyMid, colA);
    this.curSkyBot.lerp(targetSkyBot, colA);
    this.curAuraColor.lerp(new THREE.Color(lcfg.auraColor), colA);
    this.curKeyColor.lerp(new THREE.Color(lcfg.keyColor), colA);
    this.curStarColor.lerp(new THREE.Color(lcfg.starColor), colA);
    this.curAuraStrength = THREE.MathUtils.lerp(this.curAuraStrength, lcfg.auraStrength, colA);
    this.curBeamStrength = THREE.MathUtils.lerp(this.curBeamStrength, lcfg.beamStrength, colA);
    this.curKeyStrength = THREE.MathUtils.lerp(this.curKeyStrength, lcfg.keyStrength, colA);
    this.curRimStrength = THREE.MathUtils.lerp(this.curRimStrength, lcfg.rimStrength, colA);
    this.curHaloOpacity = THREE.MathUtils.lerp(this.curHaloOpacity, lcfg.haloOpacity, colA);
    this.curStarOpacity = THREE.MathUtils.lerp(this.curStarOpacity, lcfg.starOpacity, colA);

    this.skyUniforms.uTop.value.copy(this.curSkyTop);
    this.skyUniforms.uMid.value.copy(this.curSkyMid);
    this.skyUniforms.uBot.value.copy(this.curSkyBot);
    this.skyUniforms.uAuraColor.value.copy(this.curAuraColor);
    this.skyUniforms.uAuraStrength.value = this.curAuraStrength;
    this.skyUniforms.uBeamStrength.value = this.curBeamStrength;
    this.skyUniforms.uTime.value = t;
    this.haloMat.color.copy(this.curRim);
    this.haloMat.opacity = this.curHaloOpacity;
    this.haloRing.rotation.z = t * 0.075;
    this.starMat.color.copy(this.curStarColor);
    this.starMat.opacity = this.curStarOpacity;
    this.starPoints.rotation.y = Math.sin(t * 0.14) * 0.16;
    this.starPoints.position.y = Math.sin(t * 0.35) * 0.06;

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

    // Update Live2D Character Mesh Uniforms
    if (this.charUniforms && this.charMesh) {
      this.updateLive2DState(dt, lip, pal);
    }

    // Smooth camera preset glide + silky 2.5D Live2D parallax camera offset!
    const camA = 1 - Math.exp(-4.8 * dt);
    const camOffX = this.pointerX * 0.055 + this.dragYawOffset * 0.28 + this.poseCamX;
    const camOffY = this.pointerY * 0.035 + this.dragPitchOffset * 0.15 + this.poseCamY;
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

    // Autonomous natural human eye saccades when pointer is idle (eliminates dead frozen stare!)
    this.pointerIdleTimer += dt;
    this.saccadeTimer -= dt;
    if (this.saccadeTimer <= 0) {
      // 60% of the time look warmly right back at the user; 40% make a subtle lively micro-glance!
      if (Math.random() < 0.58) {
        this.saccadeX = (Math.random() - 0.5) * 0.14;
        this.saccadeY = (Math.random() - 0.5) * 0.10;
        this.saccadeTimer = 1.8 + Math.random() * 2.2;
      } else {
        this.saccadeX = (Math.random() - 0.5) * 0.62;
        this.saccadeY = (Math.random() - 0.35) * 0.36;
        this.saccadeTimer = 0.85 + Math.random() * 1.1;
      }
    }
    const pointerWeight = this.pointerIdleTimer < 2.2 ? 1.0 : Math.max(0.2, 1.0 - (this.pointerIdleTimer - 2.2) * 0.4);
    const liveLookX = this.pointerX * pointerWeight + this.saccadeX * (1.0 - pointerWeight * 0.72);
    const liveLookY = this.pointerY * pointerWeight + this.saccadeY * (1.0 - pointerWeight * 0.72);

    // 1) Organic Multi-Harmonic Human Breathing & Alive Idle Life (Zero robotic loops!)
    const deepSigh = Math.pow(Math.max(0, Math.sin(t * 0.34)), 6) * 0.45;
    const breathWave = Math.sin(t * 1.55) * 0.85 + Math.sin(t * 0.77 + 0.9) * 0.18 + deepSigh;

    const idleHeadYaw = Math.sin(t * 0.47) * 0.10 + Math.sin(t * 1.03 + 0.8) * 0.035;
    const idleHeadPitch = Math.sin(t * 0.62) * 0.055 + Math.cos(t * 0.31) * 0.035;
    const idleHeadRoll = Math.sin(t * 0.58) * 0.044 + Math.cos(t * 0.27) * 0.022;

    let targetYaw = THREE.MathUtils.clamp(liveLookX * 0.32 + idleHeadYaw + this.dragYawOffset * 0.72, -0.65, 0.65);
    let targetPitch = THREE.MathUtils.clamp(liveLookY * 0.22 + idleHeadPitch + this.dragPitchOffset * 0.62, -0.45, 0.45);
    let targetRoll = idleHeadRoll - liveLookX * 0.032;
    let bodySway = Math.sin(t * 0.54) * 0.24 + Math.sin(t * 1.11 + 0.4) * 0.07;
    let bodyBounce = Math.sin(t * 1.18) * 0.028 + deepSigh * 0.04;

    // Autonomous organic arm/shoulder rest flow (subtle continuous natural life!)
    let targetArmLiftL = Math.sin(t * 0.62 + 0.3) * 0.12 + deepSigh * 0.18;
    let targetArmLiftR = Math.sin(t * 0.57 + 1.9) * 0.12 + deepSigh * 0.18;
    let targetArmSwayL = Math.sin(t * 0.49) * 0.16 + bodySway * 0.22;
    let targetArmSwayR = Math.sin(t * 0.53 + 1.4) * 0.16 + bodySway * 0.22;
    let targetShoulderLift = breathWave * 0.32 + deepSigh * 0.55;

    let smileTarget = pal.smile;
    let blushTarget = pal.blush;
    let browSkepTarget = pal.browSkeptical;
    let browUpTarget = pal.browUp;
    let browConcernTarget = pal.browConcern;
    let eyeSmileTarget = pal.eyeSmile;
    let eyeOpenTarget = pal.eyeOpen;
    let autoMouthOpen = pal.mouthAutoOpen;
    let autoMouthWidth = pal.mouthAutoWidth;
    // CRITICAL: happyEyes (^ ^ closed smile) stays strictly 0 outside peak Headpat so eyes NEVER droop half-shut!
    let happyEyesTarget = 0;

    // 1b) Autonomous Human Micro-Choreography Director (runs automatically so user NEVER has to trigger poses!)
    if (!this.activePose && !this.isDragging && !lip.isSpeaking) {
      if (this.autoMotionKind !== 'none') {
        this.autoMotionTimer += dt;
        const aU = Math.min(1, this.autoMotionTimer / this.autoMotionDuration);
        const aEnv = poseEnvelope(aU, 0.26, 0.30);
        const side = this.autoMotionSide;

        if (this.autoMotionKind === 'welcome_greet') {
          // Silky natural first-load greeting: soft bow-nod + gentle hand wave lift + warm welcoming smile
          const waveSwing = Math.sin(aU * Math.PI * 3.0);
          targetPitch -= Math.sin(Math.min(1, aU * 1.8) * Math.PI) * 0.14 * aEnv;
          targetRoll += 0.055 * aEnv;
          bodySway += 0.24 * aEnv;
          targetArmLiftR += (0.72 + waveSwing * 0.22) * aEnv;
          targetArmSwayR += waveSwing * 0.65 * aEnv;
          targetArmLiftL += 0.16 * aEnv;
          targetShoulderLift += 0.25 * aEnv;
          smileTarget = Math.max(smileTarget, 0.78);
          browUpTarget = Math.max(browUpTarget, 0.24);
        } else if (this.autoMotionKind === 'posture_shift') {
          // Relaxed human weight shift with complementary shoulder & arm settle
          bodySway += side * 0.34 * aEnv;
          targetRoll -= side * 0.036 * aEnv;
          targetYaw += side * 0.10 * aEnv;
          targetArmLiftL += (side < 0 ? 0.34 : -0.10) * aEnv;
          targetArmLiftR += (side > 0 ? 0.34 : -0.10) * aEnv;
          targetArmSwayL += side * 0.36 * aEnv;
          targetArmSwayR += side * 0.36 * aEnv;
          targetShoulderLift += 0.22 * aEnv;
        } else if (this.autoMotionKind === 'curious_tilt') {
          // Signature Haerin soft head tilt + subtle attentive arm poise + gentle smile
          targetRoll += side * 0.068 * aEnv;
          targetYaw -= side * 0.12 * aEnv;
          targetPitch += 0.05 * aEnv;
          bodySway += side * 0.16 * aEnv;
          targetArmLiftL += (side > 0 ? 0.30 : 0.12) * aEnv;
          targetArmLiftR += (side < 0 ? 0.30 : 0.12) * aEnv;
          targetArmSwayL -= side * 0.22 * aEnv;
          targetArmSwayR -= side * 0.22 * aEnv;
          browUpTarget = Math.max(browUpTarget, 0.24 * aEnv);
          smileTarget = Math.max(smileTarget, 0.62);
        } else if (this.autoMotionKind === 'gentle_glance') {
          // Thoughtful natural glance aside, then warm eye contact return
          const glanceCurve = Math.sin(aU * Math.PI);
          targetYaw += side * 0.22 * glanceCurve;
          targetPitch += 0.07 * glanceCurve;
          targetRoll += side * 0.032 * glanceCurve;
          targetArmSwayL += side * 0.24 * aEnv;
          targetArmSwayR += side * 0.24 * aEnv;
        } else if (this.autoMotionKind === 'warm_settle') {
          // Calm breathy shoulder lift & gentle exhale settle
          const breathArc = Math.sin(aU * Math.PI);
          targetShoulderLift += breathArc * 0.62;
          bodyBounce += breathArc * 0.09;
          targetPitch -= (aU > 0.55 ? (aU - 0.55) * 0.14 : 0) * aEnv;
          targetArmLiftL += breathArc * 0.26;
          targetArmLiftR += breathArc * 0.26;
          smileTarget = Math.max(smileTarget, 0.58);
        } else if (this.autoMotionKind === 'soft_acknowledge') {
          // Attentive slight lean-in + warm subtle nod + welcoming open arm gesture
          const nod = Math.sin(aU * Math.PI * 2.0);
          targetPitch -= Math.max(0, nod) * 0.12 * aEnv;
          bodyBounce += 0.10 * aEnv;
          targetArmLiftL += 0.28 * aEnv;
          targetArmLiftR += 0.36 * aEnv;
          targetArmSwayL -= 0.26 * aEnv;
          targetArmSwayR += 0.26 * aEnv;
          smileTarget = Math.max(smileTarget, 0.70);
          browUpTarget = Math.max(browUpTarget, 0.22);
        }

        if (aU >= 1) {
          this.autoMotionKind = 'none';
          this.autoMotionTimer = 0;
          this.autoMotionCooldown = 3.6 + Math.random() * 4.4;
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

    // Attentive Listening Presence while user speaks into Mic
    if (this.isListening && !lip.isSpeaking) {
      this.listenNodTimer -= dt;
      if (this.listenNodTimer <= 0) {
        this.microGesture = 'nod';
        this.microGestureTimer = 0;
        this.microGestureDuration = 1.15;
        this.listenNodTimer = 2.4 + Math.random() * 1.4;
      }
      targetPitch -= 0.04;
      targetRoll += Math.sin(t * 1.1) * 0.035;
      bodyBounce += 0.08;
      targetArmLiftL += 0.20;
      targetArmLiftR += 0.24;
      targetShoulderLift += 0.18;
      browUpTarget = Math.max(browUpTarget, 0.22);
      smileTarget = Math.max(smileTarget, 0.56);
    }

    if (this.isThinking) {
      targetRoll -= 0.065;
      targetPitch += 0.18;
      targetYaw += 0.22;
      targetArmLiftR += 0.44;
      targetArmSwayR -= 0.28;
      targetShoulderLift += 0.24;
    } else if (this.activeEmotion === 'skeptical') {
      targetRoll += 0.068;
      targetYaw -= 0.16;
      targetArmLiftL += 0.26;
      targetArmSwayL -= 0.22;
    } else if (this.activeEmotion === 'concerned') {
      targetRoll -= 0.052;
      targetPitch -= 0.08;
      bodyBounce -= 0.03;
      targetArmLiftL += 0.22;
      targetArmLiftR += 0.22;
      targetShoulderLift += 0.28;
    } else if (this.activeEmotion === 'surprised') {
      targetPitch += 0.10;
      bodyBounce += 0.12;
      targetArmLiftL += 0.48;
      targetArmLiftR += 0.48;
      targetShoulderLift += 0.42;
    } else if (this.activeEmotion === 'happy') {
      targetRoll += Math.sin(t * 2.0) * 0.032;
      bodyBounce += Math.abs(Math.sin(t * 2.0)) * 0.07;
      targetArmLiftL += 0.24 + Math.sin(t * 2.0) * 0.12;
      targetArmLiftR += 0.24 + Math.cos(t * 2.0) * 0.12;
    }

    let targetPoseCamX = 0;
    let targetPoseCamY = 0;
    let winkHoldTarget = 0;

    if (this.activePose) {
      const pU = Math.min(1, this.poseTimer / this.poseDuration);
      // Ultra-silky C2 quintic envelope: 0 velocity & 0 acceleration at pose start and end!
      const env = poseEnvelope(pU, 0.20, 0.26);
      const localT = this.poseTimer;

      if (this.activePose === 'headpat') {
        // Shy affectionate tilt toward the pat + gentle rhythmic pleased sway + silky ^ ^ smile
        const swayPhase = Math.sin(localT * 2.9);
        targetRoll += (-0.055 + swayPhase * 0.042) * env;
        targetPitch -= 0.13 * env;
        bodySway += swayPhase * 0.26 * env;
        bodyBounce += (0.08 + Math.sin(localT * 2.9) * 0.06) * env;
        targetArmLiftL += (0.34 + swayPhase * 0.12) * env;
        targetArmLiftR += (0.34 - swayPhase * 0.12) * env;
        targetShoulderLift += 0.36 * env;
        happyEyesTarget = pU > 0.10 && pU < 0.84 ? 1.0 : 0.0;
        smileTarget = 0.94;
        blushTarget = 0.60 * env;
        browSkepTarget = 0;
        browConcernTarget = 0;
        browUpTarget = 0.22;
        autoMouthOpen = 0.0;
      } else if (this.activePose === 'greeting') {
        // Graceful welcoming nod-bow -> rising warm eye-contact sway & soft hand wave!
        const bowCurve = Math.sin(Math.min(1, pU * 2.1) * Math.PI);
        const waveSwing = Math.sin(pU * Math.PI * 4.0);
        targetPitch -= bowCurve * 0.20 * env;
        targetRoll += (0.055 * Math.sin(pU * Math.PI * 2.0)) * env;
        targetYaw += Math.sin(pU * Math.PI * 2.0) * 0.14 * env;
        bodySway += Math.sin(pU * Math.PI * 2.0) * 0.36 * env;
        bodyBounce += (0.12 - bowCurve * 0.10) * env;
        targetArmLiftR += (0.78 + waveSwing * 0.18) * env;
        targetArmSwayR += waveSwing * 0.72 * env;
        targetArmLiftL += 0.20 * env;
        smileTarget = 0.90;
        eyeOpenTarget = 0.34;
        browUpTarget = 0.34;
        blushTarget = Math.max(blushTarget, 0.22 * env);
        autoMouthOpen = 0.0;
      } else if (this.activePose === 'peace') {
        // Joyful buoyant double-hop rhythm + playful tilt + bright happy arm lift!
        const hop = Math.pow(Math.sin(pU * Math.PI * 2.0), 2);
        targetRoll += (-0.075 + Math.sin(pU * Math.PI * 2.0) * 0.05) * env;
        targetPitch += hop * 0.09 * env;
        bodySway += Math.sin(pU * Math.PI * 2.0) * 0.30 * env;
        bodyBounce += hop * 0.30 * env;
        targetArmLiftL += (0.58 + hop * 0.24) * env;
        targetArmLiftR += (0.58 + hop * 0.24) * env;
        targetArmSwayL -= 0.34 * env;
        targetArmSwayR += 0.34 * env;
        smileTarget = 0.96;
        eyeOpenTarget = 0.38;
        browUpTarget = 0.38;
        blushTarget = 0.30 * env;
        autoMouthOpen = 0.0;
      } else if (this.activePose === 'model') {
        // Confident K-pop / Haerin editorial charm: slow poised 3/4 turn, tilted gaze & subtle knowing smile!
        const poise = poseEnvelope(pU, 0.26, 0.28);
        targetYaw += 0.34 * poise;
        targetRoll -= 0.068 * poise;
        targetPitch -= 0.05 * poise;
        bodySway -= 0.28 * poise;
        targetPoseCamX = 0.08 * poise;
        smileTarget = Math.max(smileTarget, 0.68);
        browUpTarget = Math.max(browUpTarget, 0.22);
      } else if (this.activePose === 'spin') {
        // Liquid-silk figure-8 2.5D spatial parallax & flowing hair-wave showcase!
        const phase = pU * Math.PI * 2.0;
        targetYaw += Math.sin(phase) * 0.48 * env;
        targetPitch += Math.sin(phase * 2.0) * 0.14 * env;
        targetRoll += Math.cos(phase) * 0.045 * env;
        bodySway += Math.sin(phase) * 0.46 * env;
        targetPoseCamX = Math.sin(phase) * 0.16 * env;
        targetPoseCamY = Math.sin(phase * 2.0) * 0.04 * env;
        smileTarget = Math.max(smileTarget, 0.72);
      } else if (this.activePose === 'dance') {
        // Fluid NewJeans-style 4-beat rhythmic pop groove (velvety sin/sin² waves, zero jagged snaps!)
        const beat = Math.sin(localT * 4.2);
        const bounce = Math.pow(Math.sin(localT * 4.2), 2);
        bodySway = beat * 0.78 * env;
        targetRoll = beat * 0.082 * env;
        targetYaw += beat * 0.18 * env;
        targetPitch += (bounce - 0.35) * 0.12 * env;
        bodyBounce = bounce * 0.36 * env;
        smileTarget = 0.92;
        browUpTarget = 0.30;
        blushTarget = 0.26 * env;
        autoMouthOpen = 0.0;
      } else if (this.activePose === 'shoot') {
        // Playful Korean idol wink: silky tilt + smooth right-eye wink hold + sweet smile!
        const winkEnv = poseEnvelope(pU, 0.16, 0.24);
        winkHoldTarget = winkEnv;
        targetRoll += 0.075 * env;
        targetYaw -= 0.20 * env;
        bodySway += 0.22 * env;
        bodyBounce += 0.10 * env;
        smileTarget = 0.92;
        browUpTarget = 0.28;
        blushTarget = 0.30 * env;
        autoMouthOpen = 0.0;
      }
    }

    // Speech-Driven Conversational Hand, Arm, Shoulder & Head Choreography (100% Automatic!)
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

      // Conversational open-hand/arm emphasis + natural phrasing sway
      targetArmLiftL += (0.28 + Math.max(0, gestureBeat) * 0.56) * domL * se;
      targetArmLiftR += (0.28 + Math.max(0, -gestureBeat * 0.7 + gestureArc * 0.6) * 0.56) * domR * se;
      targetArmSwayL += (-0.32 * se + gestureArc * 0.44 * se) * domL;
      targetArmSwayR += (0.32 * se + gestureArc * 0.44 * se) * domR;
      targetShoulderLift += (0.22 + Math.abs(gestureBeat) * 0.24) * se;

      // Expressive vocal cadence head/body movement
      targetPitch += Math.sin(t * 4.4) * (0.055 + se * 0.085);
      targetYaw += Math.sin(t * 2.1) * 0.085 * se;
      targetRoll += Math.sin(t * 2.5) * 0.036 * se;
      bodySway += Math.sin(t * 1.85) * 0.16 * se;
      bodyBounce += Math.max(0, Math.sin(t * 3.8)) * 0.06 * se;
      eyeOpenTarget = Math.max(eyeOpenTarget, 0.25 + se * 0.14);
    }

    if (this.microGesture !== 'idle') {
      this.microGestureTimer += dt;
      const gU = Math.min(1, this.microGestureTimer / this.microGestureDuration);
      const env = poseEnvelope(gU, 0.20, 0.25);
      if (this.microGesture === 'nod') {
        targetPitch -= Math.sin(gU * Math.PI * 3.0) * 0.34 * env;
        targetArmLiftL += 0.22 * env;
        targetArmLiftR += 0.22 * env;
      } else if (this.microGesture === 'shake_head') {
        targetYaw += Math.sin(gU * Math.PI * 4.0) * 0.38 * env;
        targetArmLiftR += 0.42 * env;
        targetArmSwayR += Math.sin(gU * Math.PI * 4.0) * 0.38 * env;
      } else if (this.microGesture === 'tilt') {
        targetRoll += 0.088 * env;
        targetArmLiftL += 0.24 * env;
      } else if (this.microGesture === 'lean_in') {
        bodyBounce += 0.20 * env;
        targetArmLiftL += 0.28 * env;
        targetArmLiftR += 0.28 * env;
      }
      if (gU >= 1) this.microGesture = 'idle';
    }

    // Velvety exponential damping on ALL body, arm & head channels (ZERO abrupt starts/stops!)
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
    this.smoothArmLiftL = THREE.MathUtils.lerp(this.smoothArmLiftL, THREE.MathUtils.clamp(targetArmLiftL, -0.6, 1.0), armA);
    this.smoothArmLiftR = THREE.MathUtils.lerp(this.smoothArmLiftR, THREE.MathUtils.clamp(targetArmLiftR, -0.6, 1.0), armA);
    this.smoothArmSwayL = THREE.MathUtils.lerp(this.smoothArmSwayL, THREE.MathUtils.clamp(targetArmSwayL, -1.0, 1.0), armA);
    this.smoothArmSwayR = THREE.MathUtils.lerp(this.smoothArmSwayR, THREE.MathUtils.clamp(targetArmSwayR, -1.0, 1.0), armA);
    this.smoothShoulderLift = THREE.MathUtils.lerp(this.smoothShoulderLift, THREE.MathUtils.clamp(targetShoulderLift, -0.6, 1.0), armA);
    this.poseCamX = THREE.MathUtils.lerp(this.poseCamX, targetPoseCamX, bodyA);
    this.poseCamY = THREE.MathUtils.lerp(this.poseCamY, targetPoseCamY, bodyA);

    // 2) Live Critically-Damped Silk Hair Physics driven by head + torso velocity!
    const yawVel = (this.smoothYaw - prevYaw) / Math.max(0.005, dt);
    const pitchVel = (this.smoothPitch - prevPitch) / Math.max(0.005, dt);
    const springK = 28.0;
    const springD = 6.2;
    this.hairSwingVel += (-springK * this.hairSwingPos - springD * this.hairSwingVel - yawVel * 0.44 - this.smoothBodySway * 1.4) * dt;
    this.hairSwingPos = THREE.MathUtils.clamp(this.hairSwingPos + this.hairSwingVel * dt, -0.85, 0.85);
    this.hairBounceVel += (-springK * this.hairBouncePos - springD * this.hairBounceVel - pitchVel * 0.30) * dt;
    this.hairBouncePos = THREE.MathUtils.clamp(this.hairBouncePos + this.hairBounceVel * dt, -0.85, 0.85);

    // 3) Silky Double-Blinking & Smooth One-Eye Wink!
    let blinkL = 0;
    let blinkR = 0;
    if (winkHoldTarget > 0.01) {
      blinkL = 0;
      blinkR = winkHoldTarget;
    } else if (happyEyesTarget < 0.5) {
      let bw = 0;
      if (this.blinkPhase > 0) {
        this.blinkPhase += dt;
        const closeDur = 0.055;
        const holdDur = 0.022;
        const openDur = 0.092;
        if (this.blinkPhase < closeDur) {
          bw = smooth01(this.blinkPhase / closeDur);
        } else if (this.blinkPhase < closeDur + holdDur) {
          bw = 1.0;
        } else if (this.blinkPhase < closeDur + holdDur + openDur) {
          bw = 1.0 - smooth01((this.blinkPhase - closeDur - holdDur) / openDur);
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
    const blinkA = 1 - Math.exp(-26.0 * dt);
    this.smoothBlinkL = THREE.MathUtils.lerp(this.smoothBlinkL, blinkL, blinkA);
    this.smoothBlinkR = THREE.MathUtils.lerp(this.smoothBlinkR, blinkR, blinkA);

    // 4) 60 FPS Single-Mesh 5-Vowel Lip-Sync + Expressive Happy/Surprised Mouth
    const rawOpen = lip.isSpeaking
      ? Math.min(0.95, lip.openness * 0.90 + lip.aa * 0.36 + lip.oh * 0.22)
      : autoMouthOpen;
    const wideBias = lip.isSpeaking
      ? THREE.MathUtils.clamp(0.52 + (lip.ih + lip.ee - lip.ou - lip.oh) * 0.68, 0.12, 1.0)
      : autoMouthWidth;
    const lipRate = rawOpen > this.smoothMouthOpen ? 26 : 14;
    this.smoothMouthOpen = THREE.MathUtils.lerp(
      this.smoothMouthOpen,
      rawOpen,
      1 - Math.exp(-lipRate * dt),
    );
    this.smoothMouthWidth = THREE.MathUtils.lerp(
      this.smoothMouthWidth,
      wideBias,
      1 - Math.exp(-16 * dt),
    );
    if (lip.isSpeaking && this.smoothMouthOpen > 0.14) {
      browUpTarget = Math.min(1, browUpTarget + (this.smoothMouthOpen - 0.14) * 0.45);
    }

    // 5) Smooth Expressions & Living Iris Gaze Tracking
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

    const gazeTargetX = this.isThinking
      ? 0.55
      : this.activeEmotion === 'skeptical'
        ? 0.42
        : THREE.MathUtils.clamp(liveLookX * 0.85, -0.9, 0.9);
    const gazeTargetY = this.isThinking
      ? 0.46
      : THREE.MathUtils.clamp(liveLookY * 0.72, -0.8, 0.8);
    const gazeA = 1 - Math.exp(-12.0 * dt);
    this.smoothGazeX = THREE.MathUtils.lerp(this.smoothGazeX, gazeTargetX, gazeA);
    this.smoothGazeY = THREE.MathUtils.lerp(this.smoothGazeY, gazeTargetY, gazeA);

    if (this.demoMode) {
      if (this.demoMode === 'talk') {
        this.smoothMouthOpen = 0.68;
        this.smoothMouthWidth = 0.52;
        this.smoothSmile = 0.56;
        this.smoothBrowUp = 0.34;
        this.smoothEyeSmile = 0.45;
        this.smoothEyeOpen = 0.34;
      } else if (this.demoMode === 'talk_soft') {
        this.smoothMouthOpen = 0.30;
        this.smoothMouthWidth = 0.45;
        this.smoothSmile = 0.50;
        this.smoothBrowUp = 0.22;
      } else if (this.demoMode === 'greet') {
        this.smoothSmile = 0.90;
        this.smoothMouthOpen = 0.0;
        this.smoothBrowUp = 0.34;
        this.smoothBlush = 0.25;
        this.smoothRoll = 0.06;
      } else if (this.demoMode === 'happy') {
        const hp = EMOTION_PALETTE.happy;
        this.smoothSmile = hp.smile;
        this.smoothBlush = hp.blush;
        this.smoothBrowUp = hp.browUp;
        this.smoothEyeSmile = hp.eyeSmile;
        this.smoothEyeOpen = hp.eyeOpen;
        this.smoothMouthOpen = hp.mouthAutoOpen;
        this.smoothMouthWidth = hp.mouthAutoWidth;
        this.smoothRoll = 0.04;
      } else if (this.demoMode === 'concerned') {
        const cp = EMOTION_PALETTE.concerned;
        this.smoothSmile = cp.smile;
        this.smoothBrowConcern = cp.browConcern;
        this.smoothBrowUp = cp.browUp;
        this.smoothEyeSmile = 0;
        this.smoothEyeOpen = cp.eyeOpen;
        this.smoothMouthOpen = cp.mouthAutoOpen;
        this.smoothMouthWidth = cp.mouthAutoWidth;
        this.smoothRoll = -0.05;
      } else if (this.demoMode === 'surprised') {
        const sp = EMOTION_PALETTE.surprised;
        this.smoothSmile = sp.smile;
        this.smoothBlush = sp.blush;
        this.smoothBrowUp = sp.browUp;
        this.smoothEyeSmile = 0;
        this.smoothEyeOpen = sp.eyeOpen;
        this.smoothMouthOpen = sp.mouthAutoOpen;
        this.smoothMouthWidth = sp.mouthAutoWidth;
      } else if (this.demoMode === 'blink') {
        this.smoothBlinkL = 1.0;
        this.smoothBlinkR = 1.0;
      } else if (this.demoMode === 'wink') {
        this.smoothBlinkL = 0.0;
        this.smoothBlinkR = 1.0;
        this.smoothSmile = 0.92;
        this.smoothEyeSmile = 0.72;
        this.smoothBlush = 0.32;
        this.smoothRoll = 0.06;
      } else if (this.demoMode === 'headpat') {
        this.smoothHappyEyes = 1.0;
        this.smoothSmile = 0.94;
        this.smoothBlush = 0.62;
        this.smoothMouthOpen = 0.0;
        this.smoothRoll = -0.045;
        if (!this.demoHeartsSpawned) {
          this.demoHeartsSpawned = true;
          this.spawnReactionBurst('heart', 9);
        }
      } else if (this.demoMode === 'skeptical') {
        this.smoothBrowSkep = 1.0;
        this.smoothSmile = -0.26;
        this.smoothEyeSmile = 0;
        this.smoothRoll = 0.07;
        this.smoothGazeX = 0.45;
      } else if (this.demoMode === 'drag_left') {
        this.smoothYaw = -0.65;
        this.smoothPitch = 0.12;
        this.dragYawOffset = -0.58;
        this.smoothSmile = 0.48;
      }
    }

    // Subtle rigid 2.5D spatial tilt (ZERO face melting or eye asymmetry when dragged!)
    this.charGroup.rotation.y = this.smoothYaw * 0.14;
    this.charGroup.rotation.x = -this.smoothPitch * 0.06;

    u.uTime.value = t;
    u.uBreath.value = breathWave;
    u.uHeadYaw.value = this.smoothYaw;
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
    this.charTex?.dispose();
    this.depthTex?.dispose();
    this.charTex = null;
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
    window.removeEventListener('pointerup', this.handlePointerUp);
    this.renderer.domElement.removeEventListener('dblclick', this.handleDoubleClick);
    this.disposeActiveMesh();
    this.sparkleTex.dispose();
    this.heartTex.dispose();
    this.haloMat.map?.dispose();
    this.haloMat.dispose();
    this.starPoints.geometry.dispose();
    this.starMat.dispose();
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
