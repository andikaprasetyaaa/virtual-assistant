# RIN Dual-Mode 3D VRM & Live2D 2.5D Studio Architecture

RIN runs a **dual-mode WebGL2 anime avatar studio** combining a **True 360° 3D VRM Engine** ([`Vrm3DHaerinEngine.ts`](../frontend/src/avatar/Vrm3DHaerinEngine.ts)) as the default experience with a classic **Single-Mesh Live2D 2.5D Engine** ([`HaerinCustom3DEngine.ts`](../frontend/src/avatar/HaerinCustom3DEngine.ts)), both sharing the unified [`AvatarEngineController`](../frontend/src/avatar/types.ts) contract and paired with sub-second **Gemini Live** streaming audio (plus optional local **48 kHz MLX** neural voice), automatically matching whichever language the user speaks or writes.

## 1. True 360° 3D VRM Mode (Default)

Built with Three.js, `@pixiv/three-vrm`, and `@pixiv/three-vrm-animation` under [`frontend/public/models/`](../frontend/public/models/):

- **`vrm_noir`** *(Default — 3D Noir, 6.5 MB web-optimized)* — Long glossy indigo-black hair, bangs, porcelain skin, expressive amber-dark anime eyes, crisp MToon cel-shading, and native `SpringBone` hair/skirt physics.
- **`vrm_y2k`** *(3D Y2K Star, VRM 1.0, 11.8 MB web-optimized)* — Dark purple-black twin-tails, star hairpins, choker, sparkling starry eyes, and full `VRMC_springBone` physics.
- **Custom `.vrm` Drag-and-Drop**: Drop any `.vrm` file (VRM 0.x or VRM 1.0, e.g., exported from VRoid Studio) onto the stage or upload via Settings to animate immediately with automatic VRM 0.x/1.0 orientation and bone-axis normalization.

### 3-Layer Silky Human Motion System (60 FPS)

1. **Layer 1 — Base Mocap Idle (`.vrma`)**: Loads [`idle_loop.vrma`](../frontend/public/models/idle_loop.vrma) into `THREE.AnimationMixer`, auto-centered horizontally to world `(0, 0)` with softened head/neck yaw so RIN stays centered and maintains warm video-call eye contact across desktop and mobile viewports.
2. **Layer 2 — Additive Conversational Gestures**: Audio-driven upper/lower arm, shoulder, chest, and hand emphasis synced live to voice energy, attentive forward lean while listening, contemplative thinking poise, natural outward arm clearance, and triggered gestures (`wave`, `nod`, `shake_head`, `tilt`, `lean_in`, `clap`, and raycasted headpat with floating hearts).
3. **Layer 3 — Face, Gaze, Lip-Sync & SpringBone Physics**: 60/40 split head/neck pointer tracking, `VRM.lookAt` micro-saccades, organic single/double blinking, smooth 8-emotion blending (`warm`, `happy`, `proud`, `thinking`, `skeptical`, `concerned`, `surprised`, `neutral`), real-time 60 FPS 5-vowel lip-sync (`aa`, `ih`, `ou`, `ee`, `oh`), and native `SpringBone` hair/clothing physics.

### Studio Lighting & 360° Camera

- **3-Point MToon Studio Lighting**: Switchable `Studio Light`, `Daylight`, and `Golden Hour` presets with sRGB-calibrated celestial backdrop gradient, rotating orbital halo ring, soft bokeh stardust, and contact shadow.
- **Full 360° Damped OrbitControls**: Touch pinch-zoom and horizontal 360° orbit, double-click camera reset, and exact aspect-aware framing (`Portrait`, `Close-Up`, `Full`) calibrated for mobile (`360px` / Galaxy S22 Ultra), tablet, and widescreen desktop.

## 2. Classic Live2D 2.5D Mode

Switchable with a single tap (`2D` toggle in the top bar or via Settings) with 4 bespoke anime portrait styles prepared under `frontend/public/live2d/` via [`prepare_live2d_haerin.py`](../scripts/prepare_live2d_haerin.py):

1. **`haerin_star`** *(Star Knit, Thigh-Up)* — Long jet-black hair, airy wispy bangs, silver star pendant, black knit top with crisp white star.
2. **`haerin_beanie`** *(Pink Beanie, Thigh-Up)* — Pastel ribbed pink knit beanie, star hairpins, chestnut twin-tails, flower choker, white zip hoodie.
3. **`haerin_chic`** *(Parted Chic, Editorial Bust)* — Center-parted jet-black hair, ivory pleated blouse, cream tweed cardigan.
4. **`haerin_cozy`** *(Cozy Knit, Editorial Bust)* — Soft curtain bangs, silver crescent-moon pendant, cream cable-knit cardigan.
