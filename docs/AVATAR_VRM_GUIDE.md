<p align="center">
  <img src="assets/rin-banner.gif" alt="Rin, the animated virtual assistant: blinking, talking with lip-sync and reacting to a headpat" width="100%">
</p>

# RIN Stylized Anime Live2D 2.5D Studio & Natural Voice Architecture

RIN runs a **Single-Mesh WebGL2 Live2D 2.5D Studio Engine** ([`HaerinCustom3DEngine.ts`](../frontend/src/avatar/HaerinCustom3DEngine.ts)) built in pure Three.js GLSL (**zero VRM/clay 3D dolls** and **zero multi-image cross-fade ghosting**), delivering crisp **cel-shaded digital anime illustration** fidelity paired with sub-second **Gemini Live** cloud audio (plus optional local **48 kHz studio-quality neural voice** via `mlx-community/VoxCPM2-8bit` on Apple Silicon MLX), automatically adapting to whichever language the user speaks or writes.

## 4 Bespoke Anime Portrait Live2D Styles

Prepared and sub-pixel landmark-calibrated via [`prepare_live2d_haerin.py`](../scripts/prepare_live2d_haerin.py), generating clean alpha-matted RGBA sheets (`character.png`), anatomical depth-relief heightmaps (`depth.png`), thumbnails (`thumb.jpg`), and facial landmark rigs (`rig.json`) under `frontend/public/live2d/`:

1. **`haerin_star`** *(Default — Star Knit, Thigh-Up)* — Long glossy jet-black hair, airy wispy bangs, feline eyes, delicate silver star pendant, black knit top with white trim & crisp white chest star, dark indigo denim, and fine gold bracelets.
2. **`haerin_beanie`** *(Pink Beanie, Thigh-Up)* — Pastel ribbed pink knit beanie (`W-A` patch), star hairpins, bouncing chestnut twin-tails, starry lavender-brown cat-eyes, metallic silver choker with pastel-pink golden-gem flower, open white sporty zip hoodie, and sky-blue pleated skirt.
3. **`haerin_chic`** *(Parted Chic, Editorial Bust)* — Center-parted sleek jet-black hair, pearl ear cuff, mandarin-collar ivory pleated blouse, and cream tweed cardigan with crisp black lapel.
4. **`haerin_cozy`** *(Cozy Knit, Editorial Bust)* — Soft curtain bangs, silver crescent-moon pendant, and cream cable-knit cardigan.

## Single-Mesh Live2D 2.5D WebGL2 Pipeline

- **96×128 Anatomical Depth-Relief Mesh**: Smooth 2.5D head turn, subtle breathing ribcage lift, independent neck-joint head tilt/nod, articulated shoulder/arm/forearm conversational motion, and live spring-damped flowing hair physics driven by head velocity.
- **Zero-Ghosting 5-Vowel Lip-Sync**: Real-time GLSL jaw & lower-lip warp synchronized at 60 FPS to live audio spectrum (`aa / ih / ou / ee / oh`), revealing a clean stylized anime mouth interior without ever cross-fading multiple face images.
- **Autonomous Human Motion & Expressive Eyes**: 60 FPS iris gaze tracking + natural eye saccades, organic double-blinking with curved lashes, spontaneous posture/shoulder shifts and conversational hand gestures while speaking, attentive listening nods, joyful `^ ^` eyes on headpat, and asymmetrical skeptical eyebrow arch during critical pushback.
- **3-Point Luminous Studio Stage**: Switchable `Studio Light`, `Daylight`, and `Golden Hour` lighting, mood-reactive starlight backdrop, rotating orbital halo ring, and floating bokeh motes.
- **Responsive Camera & Touch**: Dynamic aspect-aware framing from compact mobile (`360px` / Galaxy S22 Ultra) to ultrawide desktop, gentle 2.5D drag parallax, double-click reset, and `Portrait` / `Close-Up` / `Full` camera presets.
