# RIN Genshin-Style Live2D 2.5D Haerin Studio & Natural Voice Architecture

RIN runs a **Single-Mesh WebGL2 Live2D 2.5D Studio Engine** ([`HaerinCustom3DEngine.ts`](../frontend/src/avatar/HaerinCustom3DEngine.ts)) built in pure Three.js GLSL (**zero VRM/clay 3D dolls** and **zero multi-image cross-fade ghosting**), delivering **100% unmistakable Haerin NewJeans likeness** with AAA Genshin Impact / Honkai: Star Rail / Live2D VTuber visual fidelity, paired with local **48 kHz studio-quality fluent Bahasa Indonesia voice** via **`mlx-community/VoxCPM2-8bit`** on Apple Silicon MLX.

## 4 Bespoke Genshin / Live2D Haerin Styles

Prepared and sub-pixel landmark-calibrated via [`prepare_live2d_haerin.py`](../scripts/prepare_live2d_haerin.py), generating clean alpha-matted RGBA sheets (`character.png`), anatomical depth-relief heightmaps (`depth.png`), thumbnails (`thumb.jpg`), and facial landmark rigs (`rig.json`) under `frontend/public/live2d/`:

1. **`haerin_star`** *(Default — Star Knit, Thigh-Up)* — Long glossy jet-black hair, airy Korean see-through bangs, Haerin feline eyes, delicate silver star pendant, black Dior-inspired knit top with white trim & crisp white chest star, dark indigo denim, and fine gold bracelets.
2. **`haerin_beanie`** *(Pink Beanie, Thigh-Up)* — Pastel ribbed pink knit beanie (`W-A` patch), star hairpins, bouncing chestnut twin-tails, starry lavender-brown cat-eyes, metallic silver choker with pastel-pink golden-gem flower, open white sporty zip hoodie, and sky-blue pleated skirt.
3. **`haerin_chic`** *(Parted Chic, Editorial Bust)* — Center-parted sleek jet-black hair, pearl ear cuff, mandarin-collar ivory pleated blouse, and cream tweed cardigan with bold black lapel.
4. **`haerin_cozy`** *(Cozy Knit, Editorial Bust)* — Soft curtain bangs, silver crescent-moon pendant, and cream cable-knit cardigan.

## Single-Mesh Live2D 2.5D WebGL2 Pipeline

- **96×128 Anatomical Depth-Relief Mesh**: Smooth 2.5D head turn, subtle breathing ribcage lift, independent neck-joint head tilt/nod, and live spring-damped flowing hair physics driven by head velocity.
- **Zero-Ghosting 5-Vowel Lip-Sync**: Real-time GLSL jaw & lower-lip warp synchronized at 60 FPS to VoxCPM2 48 kHz audio spectrum (`aa / ih / ou / ee / oh`), revealing a crisp anime mouth interior (subtle teeth glint + rose tongue) without ever cross-fading multiple face images.
- **Skin-Matched Live2D Eyes**: 60 FPS iris gaze tracking following the cursor, natural double-blinking with curved Korean winged lashes, playful wink (`💘 Wink`), joyful upward `^ ^` crescent eyes + rosy blush on headpat (`🫶 Headpat`), and asymmetrical skeptical eyebrow arch during critical task pushback.
- **3D Genshin Celestia Stage**: Mood-reactive starlight backdrop, rotating celestial constellation halo ring, 140 floating 3D starlight motes, and dainty floating heart/sparkle reaction bursts.
- **Direct Interactive Controls**: Click head for shy headpat (`^ ^` eyes + hearts), click body to cycle interactive reactions (`Greet`, `Happy`, `Headpat`, `Idol Charm`, `Wink`, `2.5D Sway`, `Dance`), drag for 2.5D parallax tilt, double-click to reset, or switch `Portrait` / `Close-Up` / `Full View`.
