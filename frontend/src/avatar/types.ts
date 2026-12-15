import type {
  AvatarAnimation,
  AvatarEmotion,
  CameraPreset,
  LipSyncFrame,
} from '../types/assistant';

export type VrmStyleId = 'vrm_noir' | 'vrm_y2k';
export type Live2DStyleId = 'haerin_star' | 'haerin_beanie' | 'haerin_chic' | 'haerin_cozy';
export type AvatarStyleId = VrmStyleId | Live2DStyleId;
export type AvatarRenderMode = '3d' | '2d';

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

export interface AvatarStyleMeta {
  id: AvatarStyleId;
  mode: AvatarRenderMode;
  name: string;
  shortName: string;
  subtitle: string;
  assetUrl: string;
  thumbUrl: string;
  accent: string;
}

export const VRM_STYLES: AvatarStyleMeta[] = [
  {
    id: 'vrm_noir',
    mode: '3d',
    name: '3D Noir',
    shortName: '3D Noir',
    subtitle: 'True 360° 3D VRM · Long Jet-Black Hair · Wispy Bangs · MToon Cel-Shading',
    assetUrl: '/models/rin_noir.vrm?v=vrm1',
    thumbUrl: '/models/rin_noir_thumb.jpg?v=vrm1',
    accent: '#a78bfa',
  },
  {
    id: 'vrm_y2k',
    mode: '3d',
    name: '3D Y2K Star',
    shortName: '3D Y2K',
    subtitle: 'True 360° 3D VRM 1.0 · Star Hairpins · Twin-Tails · Choker',
    assetUrl: '/models/rin_y2k.vrm?v=vrm1',
    thumbUrl: '/models/rin_y2k_thumb.jpg?v=vrm1',
    accent: '#f472b6',
  },
];

export const LIVE2D_STYLES: AvatarStyleMeta[] = [
  {
    id: 'haerin_star',
    mode: '2d',
    name: 'Haerin Star Knit',
    shortName: 'Star Knit',
    subtitle: 'Anime Live2D · Long Jet-Black Hair · Wispy Bangs · Star Knit',
    assetUrl: '/live2d/haerin_star/rig.json?v=l2d1',
    thumbUrl: '/live2d/haerin_star/thumb.jpg?v=l2d1',
    accent: '#a78bfa',
  },
  {
    id: 'haerin_beanie',
    mode: '2d',
    name: 'Haerin Pink Beanie',
    shortName: 'Pink Beanie',
    subtitle: 'Anime Live2D · Pink Beanie · Chestnut Twin-Tails · Flower Choker',
    assetUrl: '/live2d/haerin_beanie/rig.json?v=l2d1',
    thumbUrl: '/live2d/haerin_beanie/thumb.jpg?v=l2d1',
    accent: '#f472b6',
  },
  {
    id: 'haerin_chic',
    mode: '2d',
    name: 'Haerin Parted Chic',
    shortName: 'Parted Chic',
    subtitle: 'Anime Live2D · Center-Parted Black Hair · Cream Tweed Cardigan',
    assetUrl: '/live2d/haerin_chic/rig.json?v=l2d1',
    thumbUrl: '/live2d/haerin_chic/thumb.jpg?v=l2d1',
    accent: '#38bdf8',
  },
  {
    id: 'haerin_cozy',
    mode: '2d',
    name: 'Haerin Cozy Knit',
    shortName: 'Cozy Knit',
    subtitle: 'Anime Live2D · Curtain Bangs · Crescent Pendant · Cable Cardigan',
    assetUrl: '/live2d/haerin_cozy/rig.json?v=l2d1',
    thumbUrl: '/live2d/haerin_cozy/thumb.jpg?v=l2d1',
    accent: '#fbbf24',
  },
];

export const ALL_AVATAR_STYLES: AvatarStyleMeta[] = [...VRM_STYLES, ...LIVE2D_STYLES];

export function isVrmStyleId(id: string): id is VrmStyleId {
  return id === 'vrm_noir' || id === 'vrm_y2k';
}

export function isLive2DStyleId(id: string): id is Live2DStyleId {
  return (
    id === 'haerin_star' ||
    id === 'haerin_beanie' ||
    id === 'haerin_chic' ||
    id === 'haerin_cozy'
  );
}

export function isAvatarStyleId(id: string | null): id is AvatarStyleId {
  return id !== null && (isVrmStyleId(id) || isLive2DStyleId(id));
}

export function getStyleMode(id: AvatarStyleId): AvatarRenderMode {
  return isVrmStyleId(id) ? '3d' : '2d';
}

export function getStyleMeta(id: AvatarStyleId): AvatarStyleMeta {
  return ALL_AVATAR_STYLES.find((s) => s.id === id) ?? VRM_STYLES[0];
}

export interface AvatarEngineCallbacks {
  onStyleChanged?: (style: AvatarStyleMeta) => void;
  onLoadingChange?: (loading: boolean) => void;
  onInteractionToast?: (message: string) => void;
}

export interface AvatarEngineController {
  setStyle(styleId: AvatarStyleId): Promise<void>;
  loadCustomFile(file: File): Promise<void>;
  setLightMode(mode: StudioLightMode): void;
  setEmotion(emotion: AvatarEmotion): void;
  setThinking(thinking: boolean): void;
  setListening(listening: boolean): void;
  triggerAnimation(anim: AvatarAnimation): void;
  setCameraPreset(preset: CameraPreset, immediate?: boolean): void;
  resetCamera?: () => void;
  dispose(): void;
}

export type LipSyncSampler = () => LipSyncFrame;
