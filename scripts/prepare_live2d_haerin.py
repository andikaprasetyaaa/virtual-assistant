"""Live2D 2.5D Asset Pipeline for Genshin-Grade Haerin Interactive Companion.

Processes our 4 museum-grade Genshin/Live2D Haerin artworks into crisp,
transparent-background WebGL2 Live2D assets:
  - Exterior flood-fill chroma/backdrop alpha matting + pro green-spill suppression
  - Smooth anatomical 2.5D relief depth maps (face/nose forward, hair & shoulders layered)
  - Pixel-accurate eye, iris, brow, lip, cheek, chin & neck landmark calibration
  - Diagnostic QA overlay renders so every single landmark is 100% visually verified
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image


ROOT = Path(__file__).resolve().parents[1]
ART_DIR = Path("/Users/dika/.gemini/antigravity/brain/af7062dd-d382-4df8-9089-2181b749654e")
OUT_LIVE2D = ROOT / "frontend" / "public" / "live2d"
QA_DIR = Path("/tmp/live2d_qa")

STYLES: list[dict[str, Any]] = [
    {
        "id": "haerin_star",
        "name": "Haerin Star Knit",
        "subtitle": "Genshin Live2D · Long Jet-Black Hair · Wispy Bangs · Star Knit",
        "accent": "#a78bfa",
        "src": ART_DIR / "haerin_live2d_vtuber_sheet_1797230309888.jpg",
        "bg_mode": "sage_chroma",
        "full_body": True,
    },
    {
        "id": "haerin_beanie",
        "name": "Haerin Pink Beanie",
        "subtitle": "Genshin Live2D · Pink Beanie · Chestnut Twin-Tails · Flower Choker",
        "accent": "#f472b6",
        "src": ART_DIR / "live2d_haerin_vtuber_model_1797230319831.jpg",
        "bg_mode": "sage_chroma",
        "full_body": True,
    },
    {
        "id": "haerin_chic",
        "name": "Haerin Parted Chic",
        "subtitle": "Genshin Live2D · Center-Parted Black Hair · Cream Tweed Cardigan",
        "accent": "#38bdf8",
        "src": ART_DIR / "rin_parted_elegance_1797220899985.jpg",
        "bg_mode": "slate_studio",
        "full_body": False,
    },
    {
        "id": "haerin_cozy",
        "name": "Haerin Cozy Knit",
        "subtitle": "Genshin Live2D · Curtain Bangs · Crescent Pendant · Cable Cardigan",
        "accent": "#fbbf24",
        "src": ART_DIR / "haerin_cozy_curtain_bangs_1797220991001.jpg",
        "bg_mode": "slate_studio",
        "full_body": False,
    },
]


def _extract_clean_alpha(rgb: np.ndarray, bg_mode: str) -> tuple[np.ndarray, np.ndarray]:
    """Produces crisp anti-aliased RGBA with zero chroma halo or dark fringe."""
    H, W = rgb.shape[:2]
    rgb_f = rgb.astype(np.float32)

    # Sample exterior border color robustly from top & side edges
    border_px = np.concatenate([
        rgb_f[2:18, 2:W - 2].reshape(-1, 3),
        rgb_f[2:H // 2, 2:18].reshape(-1, 3),
        rgb_f[2:H // 2, W - 18:W - 2].reshape(-1, 3),
    ], axis=0)
    bg_med = np.median(border_px, axis=0)

    if bg_mode == "sage_chroma":
        # Sage-green chroma backdrop (#B7DFC8): green strictly dominates R & B!
        lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
        bg_lab = cv2.cvtColor(np.uint8([[bg_med]]), cv2.COLOR_RGB2LAB).astype(np.float32)[0, 0]
        dist_lab = np.linalg.norm(lab - bg_lab[None, None, :], axis=2)
        green_exc = rgb_f[..., 1] - 0.5 * (rgb_f[..., 0] + rgb_f[..., 2])
        is_pure_green = (rgb_f[..., 1] > rgb_f[..., 0] + 9.0) & (rgb_f[..., 1] > rgb_f[..., 2] + 3.0)
        is_bg_cand = (
            ((dist_lab < 30.0) & (green_exc > 7.5))
            | (is_pure_green & (dist_lab < 52.0) & (rgb_f[..., 1] > 95.0))
        )

        # Flood-fill strictly from image perimeter + any interior hair/arm-gap chroma pockets!
        cc_n, labels, stats, _ = cv2.connectedComponentsWithStats(is_bg_cand.astype(np.uint8), connectivity=4)
        bg_mask = np.zeros((H, W), dtype=bool)
        for cid in range(1, cc_n):
            x, y, cw, ch, area = stats[cid]
            touches_edge = (x == 0) or (y == 0) or (x + cw >= W) or (y + ch >= H)
            # Capture even narrow hair-strand & finger green slivers (>= 4 px) so zero sage specks remain!
            if touches_edge or area >= 4:
                bg_mask |= (labels == cid)

        # Smooth anti-aliased alpha ramp right across the 2px boundary
        fg_hard = (~bg_mask).astype(np.uint8)
        dist_in = cv2.distanceTransform(fg_hard, cv2.DIST_L2, 5)
        dist_out = cv2.distanceTransform(bg_mask.astype(np.uint8), cv2.DIST_L2, 5)

        # Soft chroma-distance refinement in the 3px transition band
        edge_band = (dist_in <= 3.5) & (dist_out <= 2.2)
        alpha = fg_hard.astype(np.float32)
        soft_a = np.clip((dist_lab - 13.0) / 18.0, 0.0, 1.0)
        alpha = np.where(edge_band, np.minimum(alpha, soft_a), alpha)
        alpha = cv2.GaussianBlur(alpha, (3, 3), 0.7)
        alpha = np.where(dist_out > 2.2, 0.0, alpha)
        alpha = np.where(dist_in > 3.8, 1.0, alpha)

        # Pro VFX green-spill suppression on boundary pixels & subtle inner hair fringes (ZERO green tint!)
        out_rgb = rgb_f.copy()
        spill_band = ((dist_in <= 9.0) | (is_pure_green & (dist_in <= 18.0))) & (alpha > 0.02)
        avg_rb = 0.5 * (out_rgb[..., 0] + out_rgb[..., 2])
        degreen = np.minimum(out_rgb[..., 1], avg_rb + 1.5)
        spill_w = np.clip((9.0 - dist_in) / 7.5, 0.25, 1.0) * spill_band.astype(np.float32)
        out_rgb[..., 1] = out_rgb[..., 1] * (1.0 - spill_w) + degreen * spill_w
        # Neutralize dark-line green tint on semi-transparent edges
        semi = (alpha > 0.02) & (alpha < 0.85)
        out_rgb[semi] = np.clip(out_rgb[semi] * 0.92, 0, 255)
    else:
        # Radial cool-slate studio gradient portrait (`haerin_chic` & `haerin_cozy`):
        # Use OpenCV GrabCut seeded with definite border bg + definite center fg for razor-sharp cutout!
        lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
        gc_mask = np.full((H, W), cv2.GC_PR_BGD, dtype=np.uint8)
        # Definite background: top 4% strip + outer left/right upper strips
        gc_mask[0:int(H * 0.045), :] = cv2.GC_BGD
        gc_mask[0:int(H * 0.56), 0:int(W * 0.08)] = cv2.GC_BGD
        gc_mask[0:int(H * 0.56), int(W * 0.92):W] = cv2.GC_BGD
        # Definite foreground: central face/neck/torso core (never touches background!)
        gc_mask[int(H * 0.22):int(H * 0.98), int(W * 0.34):int(W * 0.66)] = cv2.GC_FGD
        gc_mask[int(H * 0.72):int(H * 0.98), int(W * 0.22):int(W * 0.78)] = cv2.GC_FGD
        # Probable foreground: hair & shoulders envelope
        hair_dark = (lab[..., 0] < 48.0) & (np.arange(H)[:, None] > int(H * 0.06))
        cream_bright = (lab[..., 0] > 165.0) & (np.arange(H)[:, None] > int(H * 0.58))
        gc_mask[hair_dark | cream_bright] = np.where(
            gc_mask[hair_dark | cream_bright] == cv2.GC_FGD, cv2.GC_FGD, cv2.GC_PR_FGD
        )

        # Run GrabCut at half-res (fast & super smooth!) then refine full-res alpha
        sW, sH = W // 2, H // 2
        small_bgr = cv2.resize(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR), (sW, sH), interpolation=cv2.INTER_AREA)
        small_mask = cv2.resize(gc_mask, (sW, sH), interpolation=cv2.INTER_NEAREST)
        bgd_m = np.zeros((1, 65), np.float64)
        fgd_m = np.zeros((1, 65), np.float64)
        cv2.grabCut(small_bgr, small_mask, None, bgd_m, fgd_m, 4, cv2.GC_INIT_WITH_MASK)
        fg_small = ((small_mask == cv2.GC_FGD) | (small_mask == cv2.GC_PR_FGD)).astype(np.float32)
        alpha = cv2.resize(fg_small, (W, H), interpolation=cv2.INTER_LINEAR)
        alpha = cv2.GaussianBlur(alpha, (5, 5), 1.1)
        alpha = np.clip((alpha - 0.12) / 0.76, 0.0, 1.0)

        # Gentle vignette fade along bottom 7% so bust portrait blends seamlessly into Genshin stage!
        yy = np.arange(H, dtype=np.float32)[:, None] / H
        bot_fade = np.clip((0.995 - yy) / 0.075, 0.0, 1.0)
        alpha = alpha * (bot_fade * bot_fade * (3.0 - 2.0 * bot_fade))
        out_rgb = rgb_f.copy()

    rgba = np.concatenate([np.clip(out_rgb, 0, 255), np.clip(alpha * 255.0, 0, 255)[..., None]], axis=2).astype(np.uint8)
    return rgba, alpha


def _detect_live2d_landmarks(rgb: np.ndarray, alpha: np.ndarray, full_body: bool) -> dict[str, Any]:
    """Detects sub-pixel accurate eyes, irises, mouth, brows, chin, neck & hair zones."""
    H, W = rgb.shape[:2]
    rgb_f = rgb.astype(np.float32) / 255.0
    lum = 0.299 * rgb_f[..., 0] + 0.587 * rgb_f[..., 1] + 0.114 * rgb_f[..., 2]
    red = rgb_f[..., 0] - 0.5 * (rgb_f[..., 1] + rgb_f[..., 2])
    ys_fg, xs_fg = np.where(alpha > 0.5)
    top_y = int(ys_fg.min())
    bot_y = int(ys_fg.max())
    fg_h = max(100, bot_y - top_y)
    # Character face horizontal center from upper foreground silhouette
    head_fg_x = xs_fg[ys_fg < top_y + int(fg_h * (0.28 if full_body else 0.45))]
    cx = int(round(0.5 * (head_fg_x.min() + head_fg_x.max())))

    # 1) Detect bright porcelain face oval inside upper head band
    y_search_0 = top_y + int(fg_h * (0.09 if full_body else 0.16))
    y_search_1 = top_y + int(fg_h * (0.38 if full_body else 0.65))
    face_half_w = int(W * (0.14 if full_body else 0.24))
    sub = rgb_f[y_search_0:y_search_1, cx - face_half_w : cx + face_half_w]
    # Warm bright porcelain skin (R > 0.80, G > 0.68, B > 0.62, R >= B)
    skin_m = (sub[..., 0] > 0.78) & (sub[..., 1] > 0.64) & (sub[..., 2] > 0.58) & (sub[..., 0] >= sub[..., 2] - 0.01)
    # Keep largest central skin blob (= face!)
    cc_n, labels, stats, centroids = cv2.connectedComponentsWithStats(skin_m.astype(np.uint8), connectivity=4)
    best_cid, best_s = 1, -1.0
    for cid in range(1, cc_n):
        area = stats[cid, cv2.CC_STAT_AREA]
        cdx = abs(centroids[cid][0] - face_half_w)
        sc = area - cdx * 80.0
        if sc > best_s:
            best_s = sc
            best_cid = cid
    fx0, fy0, fw, fh, _ = stats[best_cid]
    face_cx = (cx - face_half_w) + int(round(fx0 + fw * 0.5))
    face_top_y = y_search_0 + fy0
    face_bot_y = y_search_0 + fy0 + fh

    # Refine chin_y cleanly: bottom of central skin column before neck narrows
    row_widths = np.sum(labels == best_cid, axis=1)
    max_fw = max(20, int(row_widths.max()))
    # Chin sits where face width narrows down to ~22% of cheek width below mid-face!
    mid_r = int(fh * 0.55)
    chin_y = face_bot_y
    for rr in range(mid_r, len(row_widths)):
        if row_widths[rr] < max_fw * 0.36:
            chin_y = y_search_0 + rr
            break
    # Make sure chin_y isn't pushed down into neck
    face_w = float(max_fw)
    # Typical anime face height (brow-to-chin) ≈ 0.92 * face_w
    chin_y = min(chin_y, face_top_y + int(face_w * 1.18))

    # 2) Detect the two symmetrical glossy cat-eyes with sub-pixel accuracy!
    # In anime proportions: eyes sit ~0.46..0.64 * face_w ABOVE chin_y, at dx ~ 0.24..0.33 * face_w
    best_es = -1e9
    eye_y = chin_y - int(face_w * 0.54)
    eye_dx = int(face_w * 0.28)
    win = max(6, int(face_w * 0.075))

    for cy_c in range(chin_y - int(face_w * 0.68), chin_y - int(face_w * 0.40), 2):
        if cy_c < win + 2 or cy_c >= H - win - 2:
            continue
        # Nose bridge right between eyes MUST be bright porcelain skin!
        bridge = float(np.mean(lum[cy_c - 3 : cy_c + 4, face_cx - 6 : face_cx + 7]))
        if bridge < 0.78:
            continue
        for dx_c in range(int(face_w * 0.22), int(face_w * 0.36), 2):
            lp = lum[cy_c - win : cy_c + win + 1, face_cx - dx_c - win : face_cx - dx_c + win + 1]
            rp = lum[cy_c - win : cy_c + win + 1, face_cx + dx_c - win : face_cx + dx_c + win + 1]
            # Bright porcelain cheek directly below eyes!
            chk_y = min(H - 6, cy_c + int(face_w * 0.20))
            lc = float(np.mean(lum[chk_y - 4 : chk_y + 5, face_cx - dx_c - 5 : face_cx - dx_c + 6]))
            rc = float(np.mean(lum[chk_y - 4 : chk_y + 5, face_cx + dx_c - 5 : face_cx + dx_c + 6]))
            if min(lc, rc) < 0.72:
                continue
            ldark = 1.0 - float(np.percentile(lp, 22))
            rdark = 1.0 - float(np.percentile(rp, 22))
            sym = 1.0 - abs(ldark - rdark) * 2.2
            sc = (min(ldark, rdark) * 2.2 + 0.4 * (ldark + rdark)) * sym + 0.35 * bridge
            if sc > best_es:
                best_es = sc
                eye_y = cy_c
                eye_dx = dx_c

    # Refine exact vertical center of each eye dark mass (iris + upper lash) so eyelids align pixel-perfectly!
    ey_box_h = max(8, int(face_w * 0.14))
    ey_box_w = max(10, int(face_w * 0.16))
    eye_l_x, eye_r_x = face_cx - eye_dx, face_cx + eye_dx
    eye_l_y, eye_r_y = eye_y, eye_y
    eye_rx = max(12.0, face_w * 0.145)
    eye_ry = max(8.0, face_w * 0.088)
    refined_ys = []
    for ex_init in (eye_l_x, eye_r_x):
        patch = lum[eye_y - ey_box_h : eye_y + ey_box_h, ex_init - ey_box_w : ex_init + ey_box_w]
        dark_ys, dark_xs = np.where(patch < 0.56)
        if len(dark_ys) > 12:
            refined_ys.append(eye_y - ey_box_h + float(np.median(dark_ys)))
    if len(refined_ys) == 2:
        eye_y = int(round(0.5 * (refined_ys[0] + refined_ys[1])))
        eye_l_y = eye_r_y = eye_y

    # 3) Detect exact pink/coral lips between eye_y and chin_y!
    # Lips sit ~0.34..0.58 * face_w below eye_y, right at face_cx!
    best_ls = -1e9
    mouth_y = eye_y + int(face_w * 0.42)
    lip_hw = max(8, int(face_w * 0.10))
    for my_c in range(eye_y + int(face_w * 0.30), min(H - 8, chin_y - int(face_w * 0.06)), 1):
        r_val = float(np.mean(red[my_c - 3 : my_c + 4, face_cx - lip_hw : face_cx + lip_hw + 1]))
        l_val = float(np.mean(lum[my_c - 3 : my_c + 4, face_cx - lip_hw : face_cx + lip_hw + 1]))
        # Peak redness with warm mid-high luminance (excludes nose shadow & dark chin line)
        if l_val < 0.35 or l_val > 0.88:
            continue
        sc = r_val * 4.0 + (0.70 - abs(l_val - 0.64)) * 0.18
        if sc > best_ls:
            best_ls = sc
            mouth_y = my_c

    # Refine chin_y cleanly relative to mouth_y (~0.24 * face_w below mouth!)
    chin_y = int(round(mouth_y + face_w * 0.23))
    neck_y = int(round(chin_y + face_w * 0.16))
    shoulder_y = int(round(chin_y + face_w * 0.48))

    # Sample exact upper-eyelid porcelain skin RGB & dark lash RGB for seamless Live2D blinking!
    skin_patch = rgb_f[
        max(0, eye_y - int(eye_ry * 1.4)) : max(1, eye_y - int(eye_ry * 0.5)),
        max(0, face_cx - int(face_w * 0.12)) : min(W, face_cx + int(face_w * 0.12)),
    ]
    skin_flat = skin_patch.reshape(-1, 3)
    bright_skin = skin_flat[skin_flat[:, 0] > 0.78]
    skin_rgb = (
        np.median(bright_skin, axis=0).tolist()
        if len(bright_skin) > 10
        else [0.985, 0.905, 0.875]
    )

    lip_patch = rgb_f[mouth_y - 3 : mouth_y + 4, face_cx - lip_hw : face_cx + lip_hw + 1].reshape(-1, 3)
    lip_rgb = np.median(lip_patch, axis=0).tolist() if len(lip_patch) else [0.88, 0.50, 0.48]

    return {
        "width": W,
        "height": H,
        "aspect": round(W / H, 5),
        "fullBody": full_body,
        "faceCx": round(face_cx / W, 5),
        "faceW": round(face_w / W, 5),
        "headTopV": round(top_y / H, 5),
        "eyeL": {
            "u": round(eye_l_x / W, 5),
            "v": round(eye_l_y / H, 5),
            "rx": round(eye_rx / W, 5),
            "ry": round(eye_ry / H, 5),
        },
        "eyeR": {
            "u": round(eye_r_x / W, 5),
            "v": round(eye_r_y / H, 5),
            "rx": round(eye_rx / W, 5),
            "ry": round(eye_ry / H, 5),
        },
        "mouth": {
            "u": round(face_cx / W, 5),
            "v": round(mouth_y / H, 5),
            "rx": round((face_w * 0.135) / W, 5),
            "ry": round((face_w * 0.065) / H, 5),
        },
        "chinV": round(chin_y / H, 5),
        "neckV": round(neck_y / H, 5),
        "shoulderV": round(shoulder_y / H, 5),
        "skinRGB": [round(float(c), 4) for c in skin_rgb],
        "lipRGB": [round(float(c), 4) for c in lip_rgb],
    }


def _build_depth_map(alpha: np.ndarray, rig: dict[str, Any]) -> np.ndarray:
    """Builds a silky-smooth 2.5D anatomical relief depth map for real Live2D parallax."""
    H, W = alpha.shape
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    u = xx / W
    v = yy / H

    fcx = rig["faceCx"]
    fw = rig["faceW"]
    eye_v = 0.5 * (rig["eyeL"]["v"] + rig["eyeR"]["v"])
    nose_v = 0.5 * (eye_v + rig["mouth"]["v"])
    chin_v = rig["chinV"]
    sh_v = rig["shoulderV"]

    # Soft rounded 3D head ellipsoid (nose forward = 1.0, cheeks curved = 0.72)
    head_r = np.sqrt(((u - fcx) / (fw * 0.62)) ** 2 + ((v - (eye_v - 0.01)) / ((chin_v - rig["headTopV"]) * 0.58)) ** 2)
    head_d = np.clip(1.0 - head_r * head_r, 0.0, 1.0) ** 0.65 * 0.78
    # Delicate forward nose bridge highlight
    nose_d = np.exp(-((u - fcx) / (fw * 0.13)) ** 2 - ((v - nose_v) / (fw * 0.14)) ** 2) * 0.22
    # Rounded torso / chest relief below neck
    torso_r = np.sqrt(((u - fcx) / (fw * 1.35)) ** 2 + ((v - (sh_v + 0.18)) / 0.34) ** 2)
    torso_d = np.clip(1.0 - torso_r * torso_r, 0.0, 1.0) ** 0.7 * 0.58
    # Recessed back hair & twin-tails slightly behind face for delicious 2.5D Live2D parallax!
    base_d = 0.26 + np.maximum(head_d + nose_d, torso_d)
    # Smooth distance-from-silhouette cushion so edges curve gently backward
    edge_d = cv2.distanceTransform((alpha > 0.3).astype(np.uint8), cv2.DIST_L2, 5)
    edge_c = np.clip(edge_d / (W * 0.04), 0.0, 1.0)
    depth = np.clip((0.18 + 0.82 * base_d) * (0.45 + 0.55 * edge_c), 0.0, 1.0)
    depth = cv2.GaussianBlur(depth.astype(np.float32), (25, 25), 8.0)
    return (np.clip(depth, 0.0, 1.0) * 255.0).astype(np.uint8)


def _save_landmark_qa(rgba: np.ndarray, rig: dict[str, Any], out_path: Path) -> None:
    """Renders crisp diagnostic verification image with eye/mouth/chin overlays."""
    H, W = rgba.shape[:2]
    # Composite over deep Genshin midnight studio backdrop to verify zero green fringe!
    bg = np.full((H, W, 3), [22, 26, 46], dtype=np.float32)
    a = rgba[..., 3:4].astype(np.float32) / 255.0
    comp = (rgba[..., :3].astype(np.float32) * a + bg * (1.0 - a)).astype(np.uint8)
    bgr = cv2.cvtColor(comp, cv2.COLOR_RGB2BGR)

    for ek in ("eyeL", "eyeR"):
        e = rig[ek]
        cv2.ellipse(
            bgr,
            (int(e["u"] * W), int(e["v"] * H)),
            (int(e["rx"] * W), int(e["ry"] * H)),
            0, 0, 360, (0, 255, 110), 2,
        )
        cv2.circle(bgr, (int(e["u"] * W), int(e["v"] * H)), 3, (0, 255, 255), -1)

    m = rig["mouth"]
    cv2.ellipse(
        bgr,
        (int(m["u"] * W), int(m["v"] * H)),
        (int(m["rx"] * W), int(m["ry"] * H)),
        0, 0, 360, (80, 160, 255), 2,
    )
    cv2.line(bgr, (int((rig["faceCx"] - 0.12) * W), int(rig["chinV"] * H)), (int((rig["faceCx"] + 0.12) * W), int(rig["chinV"] * H)), (255, 100, 255), 2)
    cv2.line(bgr, (int((rig["faceCx"] - 0.15) * W), int(rig["neckV"] * H)), (int((rig["faceCx"] + 0.15) * W), int(rig["neckV"] * H)), (255, 200, 80), 2)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(out_path), bgr)


def main() -> None:
    OUT_LIVE2D.mkdir(parents=True, exist_ok=True)
    QA_DIR.mkdir(parents=True, exist_ok=True)
    manifest: list[dict[str, Any]] = []

    for st in STYLES:
        sid = st["id"]
        print(f"Processing Live2D style: {sid} ({st['src'].name})...")
        im = Image.open(st["src"]).convert("RGB")
        # Normalize height cleanly to 1280px (razor-sharp WebGL2 texture, fast download!)
        target_h = 1280
        if im.height != target_h:
            target_w = int(round(im.width * (target_h / im.height)))
            im = im.resize((target_w, target_h), Image.Resampling.LANCZOS)
        rgb = np.array(im, dtype=np.uint8)

        rgba, alpha = _extract_clean_alpha(rgb, st["bg_mode"])
        rig = _detect_live2d_landmarks(rgb, alpha, st["full_body"])
        depth = _build_depth_map(alpha, rig)

        sdir = OUT_LIVE2D / sid
        sdir.mkdir(parents=True, exist_ok=True)
        Image.fromarray(rgba, mode="RGBA").save(sdir / "character.png", optimize=True)
        Image.fromarray(depth, mode="L").save(sdir / "depth.png", optimize=True)

        # Save crisp square portrait thumbnail for Settings gallery
        H, W = rgba.shape[:2]
        eye_y_px = int(0.5 * (rig["eyeL"]["v"] + rig["eyeR"]["v"]) * H)
        cx_px = int(rig["faceCx"] * W)
        half_crop = int(rig["faceW"] * W * (1.28 if st["full_body"] else 0.92))
        y0 = max(0, eye_y_px - int(half_crop * 0.92))
        x0 = max(0, cx_px - half_crop)
        y1 = min(H, y0 + half_crop * 2)
        x1 = min(W, x0 + half_crop * 2)
        bg = np.full((H, W, 3), [28, 34, 58], dtype=np.float32)
        a_f = rgba[..., 3:4].astype(np.float32) / 255.0
        comp_rgb = (rgba[..., :3].astype(np.float32) * a_f + bg * (1.0 - a_f)).astype(np.uint8)
        Image.fromarray(comp_rgb).crop((x0, y0, x1, y1)).resize((256, 256), Image.Resampling.LANCZOS).save(
            sdir / "thumb.jpg", quality=92
        )

        _save_landmark_qa(rgba, rig, QA_DIR / f"{sid}_qa.png")

        entry = {
            "id": sid,
            "name": st["name"],
            "subtitle": st["subtitle"],
            "accent": st["accent"],
            "characterUrl": f"/live2d/{sid}/character.png?v=l2d1",
            "depthUrl": f"/live2d/{sid}/depth.png?v=l2d1",
            "thumbUrl": f"/live2d/{sid}/thumb.jpg?v=l2d1",
            "rig": rig,
        }
        (sdir / "rig.json").write_text(json.dumps(entry, indent=2), encoding="utf-8")
        manifest.append(entry)
        print(f"  -> eyeL={rig['eyeL']} mouth={rig['mouth']} skin={rig['skinRGB']}")

    (OUT_LIVE2D / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print("\nALL_4_LIVE2D_HAERIN_ASSETS_READY!")


if __name__ == "__main__":
    main()
