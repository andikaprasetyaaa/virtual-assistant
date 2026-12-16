# /// script
# requires-python = ">=3.10"
# dependencies = ["numpy", "opencv-python-headless", "pillow", "torch"]
# ///
"""Haerin 360° turntable asset pipeline: 16 keyframes -> smooth, ghost-free symmetric-morph turntable.

The 16 source views (every 22.5°) were generated independently, so they are not geometrically
consistent: arm pose, hair fall and posture differ from view to view. Cross-fading them shows double
arms, and local optical flow tears apart in the flat black outfit. This pipeline instead:

  1. extracts each view from its studio backdrop and normalizes crown height / spine center,
  2. removes the left-right jitter between views by pulling head, torso and legs onto a smooth
     two-harmonic turntable trajectory (sub-10 px per-row shifts),
  3. solves, for every neighbouring pair, a smooth *symmetric registration*: one displacement field u
     defined halfway between the two views that pulls both onto a common shape (silhouette, skin/arms,
     white trims, luminance) with edge-aware, fold-free regularization, so a limb slides as one piece
     instead of fading out in one place and in at another,
  4. measures where the two registered views still disagree (e.g. a hand posed differently),
  5. stores the 16 fields + mismatch masks in a small 8-bit atlas. The browser renders any angle by
     warping both neighbours toward that angle and dissolving only around the midpoint: softly where
     the views agree, quickly where they do not, so no double limbs or logos are ever held on screen.

Outputs in frontend/public/live2d/haerin_360/:
  view_000.webp    768x1152 front view (Live2D face rig; keyframe 0 of the morph)
  atlas_kf.webp    16 aligned keyframes, 4x4 cells of 640x960
  morph_field.png  16 midpoint fields, 4x4 cells of 160x240 (R = dx, G = dy, 128 = no motion; B = mismatch)
  depth_000.png, thumb.jpg, rig.json

Run from the repo root (uv installs the dependencies listed above):
  uv run scripts/prepare_haerin_360.py
QA contact sheets and a frame-to-frame smoothness report are written to <tmp>/haerin_morph_qa.
"""

from __future__ import annotations

import json
import tempfile
import time
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import torch
import torch.nn.functional as F
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
SESSION_DIR = Path("/Users/dika/.gemini/antigravity/brain/af7062dd-d382-4df8-9089-2181b749654e")
UPLOAD_DIR = SESSION_DIR / ".user_uploaded"

OUT_DIR = ROOT / "frontend" / "public" / "live2d" / "haerin_360"
BG_DIR = ROOT / "frontend" / "public" / "live2d" / "bg"
QA_DIR = Path(tempfile.gettempdir()) / "haerin_morph_qa"

TARGET_W = 768
TARGET_H = 1152
HEAD_TOP_ANCHOR = 64  # Normalized crown Y pixel inside 768x1152 frame

KF_COUNT = 16
CELL_W = 640
CELL_H = 960
ATLAS_COLS = 4
ATLAS_ROWS = 4

FIELD_DIV = 4  # morph field resolution = cell / 4 -> 160x240 per pair
FIELD_W = CELL_W // FIELD_DIV
FIELD_H = CELL_H // FIELD_DIV
FIELD_RANGE_X_PX = 128.0  # +-px (in 640-wide cell pixels) representable by the 8-bit field
FIELD_RANGE_Y_PX = 32.0
# Per-pixel cross-dissolve around each pair's midpoint (t = 0.5), as half-widths in t. Where both warped
# views agree the dissolve is soft (warp-only outside t = 0.35..0.65); where they still disagree (a hand
# that sits differently in the two generations, a logo) it switches within t = 0.475..0.525 instead of
# showing a double image. The per-pair mismatch mask is stored in the field atlas' blue channel.
DISSOLVE_SOFT_HW = 0.15
DISSOLVE_SHARP_HW = 0.025
MISMATCH_LO = 0.10
MISMATCH_HI = 0.30
ASSET_VER = "hsym1"

# 16 real keyframes spaced every 22.5°: (angle_deg, source_path, flip_horizontal)
# 67.5° mirrors 292.5° and 112.5° mirrors 247.5° (symmetric outfit/bangs; the raw 67.5°/112.5°
# generations stopped short of the target angle).
KEYFRAMES_SRC: list[tuple[float, Path, bool]] = [
    (0.0, SESSION_DIR / "front_0deg_portrait_1797394795423.jpg", False),
    (22.5, SESSION_DIR / "view_022_deg_jpg_1797399585840.jpg", False),
    (45.0, UPLOAD_DIR / "media_1797394304024_b4440cd1.jpg", False),
    (67.5, SESSION_DIR / "view_292_deg_1797399601484.jpg", True),
    (90.0, UPLOAD_DIR / "media_1797394287406_4dc54dec.jpg", False),
    (112.5, SESSION_DIR / "view_247_deg_1797399584672.jpg", True),
    (135.0, UPLOAD_DIR / "media_1797394309792_17bc9d2e.jpg", False),
    (157.5, SESSION_DIR / "view_157_deg_jpg_1797399587356.jpg", False),
    (180.0, UPLOAD_DIR / "media_1797394273628_e36c3399.jpg", False),
    (202.5, SESSION_DIR / "view_202_deg_v2_1797399624724.jpg", False),
    (225.0, UPLOAD_DIR / "media_1797394326505_afbb6089.jpg", False),
    (247.5, SESSION_DIR / "view_247_deg_1797399584672.jpg", False),
    (270.0, UPLOAD_DIR / "media_1797394295420_39f2ae04.jpg", False),
    (292.5, SESSION_DIR / "view_292_deg_1797399601484.jpg", False),
    (315.0, UPLOAD_DIR / "media_1797394317626_024ec772.jpg", False),
    (337.5, SESSION_DIR / "view_337_deg_1797399576235.jpg", False),
]

FLORAL_BG_SRC = UPLOAD_DIR / "media_1797394279956_2822efd8.jpg"


def _extract_gray_backdrop_rgba(rgb: np.ndarray, angle: float) -> np.ndarray:
    """Removes the flat #E8E9EE backdrop cleanly with zero white hair halo or collar holes."""
    H, W = rgb.shape[:2]
    rgb_f = rgb.astype(np.float32)

    # Sample top-left & top-right corner patches to estimate exact studio backdrop RGB
    corner_tl = rgb_f[4:28, 4:28].reshape(-1, 3)
    corner_tr = rgb_f[4:28, W - 28 : W - 4].reshape(-1, 3)
    bg_rgb = np.median(np.concatenate([corner_tl, corner_tr], axis=0), axis=0)

    diff_rgb = np.linalg.norm(rgb_f - bg_rgb[None, None, :], axis=2)

    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    grad = np.hypot(gx, gy)

    # Neutral cool-gray check: skin has warm R > B + 8; backdrop is neutral |R - B| <= 16
    chroma = np.max(rgb_f, axis=2) - np.min(rgb_f, axis=2)
    neutral_chroma = chroma <= 16.0
    lum = 0.299 * rgb_f[..., 0] + 0.587 * rgb_f[..., 1] + 0.114 * rgb_f[..., 2]
    bg_lum = float(0.299 * bg_rgb[0] + 0.587 * bg_rgb[1] + 0.114 * bg_rgb[2])

    # 1) Exterior background candidates connected to image outer edges
    # Do NOT let Sobel grad block border gray pixels; guard white collar/cuffs strictly via tight diff_rgb < 25.0
    ext_cand = (diff_rgb < 25.0) & neutral_chroma & (lum > 188.0)
    cc_n, labels, stats, _ = cv2.connectedComponentsWithStats(ext_cand.astype(np.uint8), connectivity=4)

    bg_mask = np.zeros((H, W), dtype=bool)
    for cid in range(1, cc_n):
        x, y, cw, ch, _area = stats[cid]
        touches_top = y == 0
        touches_sides = (x == 0) or (x + cw >= W)
        if touches_top or touches_sides:
            bg_mask |= labels == cid

    # 2) Interior pockets between arms, waist, pleated skirt, and between thighs
    # Ambient occlusion inside tight waist-arm gaps shades backdrop gray down to ~155 (neutral chroma!)
    # Strictly below sleeve cuffs (y > 0.50 * H) and outside central torso (|x - W/2| > 0.085*W above y=0.85*H)
    yy, xx = np.mgrid[0:H, 0:W]
    core_protected = (np.abs(xx - W * 0.5) < (W * 0.085)) & (yy < int(H * 0.85))
    waist_pocket = (
        (yy > int(H * 0.50))
        & (~core_protected)
        & (~bg_mask)
        & (chroma <= 18.0)
        & ((rgb_f[..., 0] - rgb_f[..., 2]) <= 12.0)
        & (lum >= 145.0)
    )
    cc_in, labels_in, stats_in, _ = cv2.connectedComponentsWithStats(waist_pocket.astype(np.uint8), connectivity=4)
    for cid in range(1, cc_in):
        x, y, cw, ch, area = stats_in[cid]
        if area >= 10:
            bg_mask |= labels_in == cid

    # Also open thigh-gap triangle at bottom center if present (y > 0.85*H, bright neutral gray)
    thigh_gap = (yy > int(H * 0.84)) & (~bg_mask) & (diff_rgb < 26.0) & neutral_chroma
    cc_tg, labels_tg, stats_tg, _ = cv2.connectedComponentsWithStats(thigh_gap.astype(np.uint8), connectivity=4)
    for cid in range(1, cc_tg):
        if stats_tg[cid, cv2.CC_STAT_AREA] >= 12:
            bg_mask |= labels_tg == cid

    # 3) Remove isolated < 64px speckles floating inside bg & close 1px cuff/sleeve notches
    fg_hard = (~bg_mask).astype(np.uint8)
    cc_fg, labels_fg, stats_fg, _ = cv2.connectedComponentsWithStats(fg_hard, connectivity=4)
    clean_fg = np.zeros((H, W), dtype=np.uint8)
    for cid in range(1, cc_fg):
        if stats_fg[cid, cv2.CC_STAT_AREA] >= 64:
            clean_fg[labels_fg == cid] = 1
    clean_fg = cv2.morphologyEx(clean_fg, cv2.MORPH_CLOSE, np.ones((3, 3), dtype=np.uint8))
    bg_mask = clean_fg == 0

    # 4) Tightened physical luminosity-matched sub-pixel alpha matting along perimeter
    dist_in = cv2.distanceTransform(clean_fg, cv2.DIST_L2, 5)
    dist_out = cv2.distanceTransform(bg_mask.astype(np.uint8), cv2.DIST_L2, 5)

    alpha = clean_fg.astype(np.float32)
    is_sleeve_cuff = (yy > int(H * 0.41)) & (yy < int(H * 0.51)) & (lum > 180.0) & (chroma <= 18.0) & (dist_in >= 1.5)
    is_neutral_edge = (chroma <= 18.0) & (lum > 105.0)
    hair_skin_rim = ((dist_in <= 5.5) & is_neutral_edge | (dist_in <= 2.6)) & (~is_sleeve_cuff) & clean_fg.astype(bool)

    lum_alpha = np.clip((bg_lum - lum - 14.0) / max(80.0, bg_lum - 78.0), 0.0, 1.0)
    geom_alpha = np.clip((dist_in - 0.35) / 1.65, 0.0, 1.0)
    rim_alpha = np.where(is_neutral_edge, np.minimum(geom_alpha, lum_alpha), geom_alpha)

    alpha = np.where(hair_skin_rim, np.minimum(alpha, rim_alpha), alpha)
    alpha = np.clip((alpha - 0.14) / 0.80, 0.0, 1.0)
    alpha = cv2.GaussianBlur(alpha, (3, 3), 0.48)
    alpha = np.where(dist_out > 0.8, 0.0, alpha)
    alpha = np.where((dist_in > 5.5) | ((~is_neutral_edge) & (dist_in > 3.0)), 1.0, alpha)

    # 5) Pro VFX foreground color unmixing + dark hair cleanup
    out_rgb = rgb_f.copy()
    boundary = ((dist_in <= 5.5) & is_neutral_edge | (dist_in <= 3.2)) & (alpha > 0.01) & (~is_sleeve_cuff)
    safe_a = np.maximum(alpha, 0.25)[..., None]
    unmixed = np.clip((out_rgb - (1.0 - alpha[..., None]) * bg_rgb[None, None, :]) / safe_a, 0.0, 255.0)
    unmix_w = np.clip((5.5 - dist_in) / 4.5, 0.0, 1.0) * boundary.astype(np.float32)
    out_rgb = out_rgb * (1.0 - unmix_w[..., None]) + unmixed * unmix_w[..., None]

    dark_hair_fringe = (dist_in <= 4.5) & (chroma <= 18.0) & (~is_sleeve_cuff) & (alpha > 0.01) & (alpha < 0.96)
    out_rgb[dark_hair_fringe] = np.clip(out_rgb[dark_hair_fringe] * 0.58, 0.0, 255.0)

    rgba = np.concatenate(
        [np.clip(out_rgb, 0, 255), np.clip(alpha * 255.0, 0, 255)[..., None]],
        axis=2,
    ).astype(np.uint8)
    print(f"  [{angle:05.1f}] bg_rgb=({bg_rgb[0]:.1f},{bg_rgb[1]:.1f},{bg_rgb[2]:.1f})")
    return rgba


def _bleed_rgb_edges(rgba: np.ndarray) -> np.ndarray:
    """Extends core solid foreground RGB outward into all AA & alpha=0 pixels so WebGL LinearFilter never bleeds backdrop gray."""
    rgb = rgba[..., :3].astype(np.float32)
    a = rgba[..., 3].astype(np.float32) / 255.0
    solid = (a > 0.90).astype(np.uint8)
    dist_in = cv2.distanceTransform(solid, cv2.DIST_L2, 5)
    core = (dist_in >= 3.2).astype(np.uint8)
    cy, cx = np.where(core > 0)
    if len(cy) == 0:
        return rgba
    _, labels = cv2.distanceTransformWithLabels((1 - core).astype(np.uint8), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL)
    idx = np.clip(labels - 1, 0, len(cy) - 1)
    bled_rgb = rgb[cy[idx], cx[idx]]
    out_rgb = np.where((dist_in < 3.2)[..., None], bled_rgb, rgb)
    return np.concatenate([np.clip(out_rgb, 0, 255).astype(np.uint8), rgba[..., 3:4]], axis=2)


def _normalize_turnaround_view(rgba: np.ndarray, angle: float = 0.0) -> np.ndarray:
    """Normalizes crown vertical height & horizontal center across all 16 angles into 768x1152."""
    H, W = rgba.shape[:2]
    alpha = rgba[..., 3]
    ys, xs = np.where(alpha > 90)
    top_y = int(ys.min())
    bot_y = int(ys.max())
    fg_h = max(100, bot_y - top_y)

    # Target: top of hair crown at HEAD_TOP_ANCHOR, figure reaches bottom of 768x1152 frame cleanly
    target_fg_h = TARGET_H - HEAD_TOP_ANCHOR
    scale = target_fg_h / float(fg_h)

    new_w = int(round(W * scale))
    new_h = int(round(H * scale))
    resized = np.array(
        Image.fromarray(rgba, mode="RGBA").resize((new_w, new_h), Image.Resampling.LANCZOS),
        dtype=np.uint8,
    )

    rys, rxs = np.where(resized[..., 3] > 90)
    r_top = int(rys.min())
    # Horizontal anchor from balanced upper-body & crown bbox center so rotation pivots smoothly around spine!
    mid_band = (rys > r_top + int(target_fg_h * 0.05)) & (rys < r_top + int(target_fg_h * 0.65))
    mid_xs = rxs[mid_band]
    cx_src = int(round(0.5 * (int(mid_xs.min()) + int(mid_xs.max()))))
    print(f"    norm [{angle:05.1f}] fg_h={fg_h} scale={scale:.3f} cx_src={cx_src}")

    canvas = np.zeros((TARGET_H, TARGET_W, 4), dtype=np.uint8)
    dst_x0 = TARGET_W // 2 - cx_src
    dst_y0 = HEAD_TOP_ANCHOR - r_top

    src_x0 = max(0, -dst_x0)
    src_y0 = max(0, -dst_y0)
    dst_x_clamped = max(0, dst_x0)
    dst_y_clamped = max(0, dst_y0)
    copy_w = min(new_w - src_x0, TARGET_W - dst_x_clamped)
    copy_h = min(new_h - src_y0, TARGET_H - dst_y_clamped)

    if copy_w > 0 and copy_h > 0:
        canvas[
            dst_y_clamped : dst_y_clamped + copy_h,
            dst_x_clamped : dst_x_clamped + copy_w,
        ] = resized[src_y0 : src_y0 + copy_h, src_x0 : src_x0 + copy_w]

    return _bleed_rgb_edges(canvas)


def _detect_landmarks_front(rgba: np.ndarray) -> dict[str, Any]:
    """Calibrates sub-pixel eye, iris, brow, lip, chin & neck landmarks on normalized view_000."""
    H, W = rgba.shape[:2]
    rgb = rgba[..., :3]
    alpha = rgba[..., 3].astype(np.float32) / 255.0
    rgb_f = rgb.astype(np.float32) / 255.0
    lum = 0.299 * rgb_f[..., 0] + 0.587 * rgb_f[..., 1] + 0.114 * rgb_f[..., 2]
    red = rgb_f[..., 0] - 0.5 * (rgb_f[..., 1] + rgb_f[..., 2])

    ys_fg, _ = np.where(alpha > 0.5)
    top_y = int(ys_fg.min())
    bot_y = int(ys_fg.max())
    fg_h = max(200, bot_y - top_y)
    cx = W // 2

    # 1) Detect bright porcelain face oval inside upper head region (y in 8%..34% of fg)
    y0 = top_y + int(fg_h * 0.08)
    y1 = top_y + int(fg_h * 0.34)
    hw = int(W * 0.18)
    sub = rgb_f[y0:y1, cx - hw : cx + hw]
    skin_m = (sub[..., 0] > 0.72) & (sub[..., 1] > 0.58) & (sub[..., 2] > 0.52) & (sub[..., 0] >= sub[..., 2])
    cc_n, labels, stats, centroids = cv2.connectedComponentsWithStats(skin_m.astype(np.uint8), connectivity=4)

    best_cid, best_sc = 1, -1e9
    for cid in range(1, cc_n):
        area = stats[cid, cv2.CC_STAT_AREA]
        cdx = abs(centroids[cid][0] - hw)
        # Prefer largest skin mass closest to head horizontal center (excludes neck below chin)
        cy_rel = centroids[cid][1] / max(1, y1 - y0)
        sc = area - cdx * 90.0 - max(0.0, cy_rel - 0.65) * 4000.0
        if sc > best_sc:
            best_sc = sc
            best_cid = cid

    fx0, fy0, fw, fh, _ = stats[best_cid]
    face_cx = (cx - hw) + int(round(fx0 + fw * 0.5))
    face_top_y = y0 + fy0

    row_widths = np.sum(labels == best_cid, axis=1)
    max_fw = max(40, int(row_widths.max()))
    face_w = float(max_fw)

    chin_y = y0 + fy0 + fh
    for rr in range(int(fh * 0.52), len(row_widths)):
        if row_widths[rr] < max_fw * 0.38:
            chin_y = y0 + rr
            break
    chin_y = min(chin_y, face_top_y + int(face_w * 1.15))

    # 2) Locate left & right dark irises/lashes cleanly inside cheek band
    best_es = -1e9
    eye_y = chin_y - int(face_w * 0.50)
    eye_dx = int(face_w * 0.25)
    win = max(5, int(face_w * 0.065))

    for cy_c in range(chin_y - int(face_w * 0.65), chin_y - int(face_w * 0.36), 1):
        bridge = float(np.mean(lum[cy_c - 3 : cy_c + 4, face_cx - 5 : face_cx + 6]))
        if bridge < 0.72:
            continue
        for dx_c in range(int(face_w * 0.20), int(face_w * 0.33), 1):
            lp = lum[cy_c - win : cy_c + win + 1, face_cx - dx_c - win : face_cx - dx_c + win + 1]
            rp = lum[cy_c - win : cy_c + win + 1, face_cx + dx_c - win : face_cx + dx_c + win + 1]
            chk_y = min(H - 6, cy_c + int(face_w * 0.19))
            lc = float(np.mean(lum[chk_y - 4 : chk_y + 5, face_cx - dx_c - 4 : face_cx - dx_c + 5]))
            rc = float(np.mean(lum[chk_y - 4 : chk_y + 5, face_cx + dx_c - 4 : face_cx + dx_c + 5]))
            if min(lc, rc) < 0.68:
                continue
            ldark = 1.0 - float(np.percentile(lp, 18))
            rdark = 1.0 - float(np.percentile(rp, 18))
            sym = 1.0 - abs(ldark - rdark) * 2.5
            sc = (min(ldark, rdark) * 2.4 + 0.4 * (ldark + rdark)) * sym + 0.3 * bridge
            if sc > best_es:
                best_es = sc
                eye_y = cy_c
                eye_dx = dx_c

    # Sub-pixel centroid refinement on dark iris+lash cluster per eye
    eye_l_x = face_cx - eye_dx
    eye_r_x = face_cx + eye_dx
    box_h = max(7, int(face_w * 0.11))
    box_w = max(9, int(face_w * 0.14))
    refined_xs = []
    refined_ys = []
    for ex_i in (eye_l_x, eye_r_x):
        patch = lum[eye_y - box_h : eye_y + box_h, ex_i - box_w : ex_i + box_w]
        dys, dxs = np.where(patch < 0.52)
        if len(dys) > 8:
            refined_xs.append(ex_i - box_w + float(np.median(dxs)))
            refined_ys.append(eye_y - box_h + float(np.median(dys)))
    if len(refined_ys) == 2:
        eye_y = int(round(0.5 * (refined_ys[0] + refined_ys[1])))
        eye_l_x = int(round(refined_xs[0]))
        eye_r_x = int(round(refined_xs[1]))
        face_cx = int(round(0.5 * (eye_l_x + eye_r_x)))

    eye_rx = max(10.0, face_w * 0.142)
    eye_ry = max(6.5, face_w * 0.075)

    # 3) Locate natural rose lips cleanly between eyes and chin
    best_ls = -1e9
    mouth_y = eye_y + int(face_w * 0.38)
    lip_hw = max(6, int(face_w * 0.09))
    for my_c in range(eye_y + int(face_w * 0.28), min(H - 8, chin_y - int(face_w * 0.06)), 1):
        r_val = float(np.mean(red[my_c - 2 : my_c + 3, face_cx - lip_hw : face_cx + lip_hw + 1]))
        l_val = float(np.mean(lum[my_c - 2 : my_c + 3, face_cx - lip_hw : face_cx + lip_hw + 1]))
        if l_val < 0.38 or l_val > 0.85:
            continue
        sc = r_val * 4.5 + (0.68 - abs(l_val - 0.62)) * 0.15
        if sc > best_ls:
            best_ls = sc
            mouth_y = my_c

    chin_y = int(round(mouth_y + face_w * 0.22))
    neck_y = int(round(chin_y + face_w * 0.18))
    shoulder_y = int(round(chin_y + face_w * 0.56))

    skin_patch = rgb_f[
        max(0, eye_y + int(eye_ry * 1.4)) : min(H, eye_y + int(eye_ry * 2.6)),
        max(0, face_cx - int(face_w * 0.10)) : min(W, face_cx + int(face_w * 0.10)),
    ].reshape(-1, 3)
    bright_skin = skin_patch[skin_patch[:, 0] > 0.72]
    skin_rgb = np.median(bright_skin, axis=0).tolist() if len(bright_skin) > 10 else [0.95, 0.85, 0.82]

    lip_patch = rgb_f[mouth_y - 2 : mouth_y + 3, face_cx - lip_hw : face_cx + lip_hw + 1].reshape(-1, 3)
    lip_rgb = np.median(lip_patch, axis=0).tolist() if len(lip_patch) else [0.84, 0.49, 0.47]

    return {
        "width": W,
        "height": H,
        "aspect": round(W / H, 5),
        "fullBody": True,
        "faceCx": round(face_cx / W, 5),
        "faceW": round(face_w / W, 5),
        "headTopV": round(top_y / H, 5),
        "eyeL": {
            "u": round(eye_l_x / W, 5),
            "v": round(eye_y / H, 5),
            "rx": round(eye_rx / W, 5),
            "ry": round(eye_ry / H, 5),
        },
        "eyeR": {
            "u": round(eye_r_x / W, 5),
            "v": round(eye_y / H, 5),
            "rx": round(eye_rx / W, 5),
            "ry": round(eye_ry / H, 5),
        },
        "mouth": {
            "u": round(face_cx / W, 5),
            "v": round(mouth_y / H, 5),
            "rx": round((face_w * 0.125) / W, 5),
            "ry": round((face_w * 0.056) / H, 5),
        },
        "chinV": round(chin_y / H, 5),
        "neckV": round(neck_y / H, 5),
        "shoulderV": round(shoulder_y / H, 5),
        "skinRGB": [round(float(c), 4) for c in skin_rgb],
        "lipRGB": [round(float(c), 4) for c in lip_rgb],
    }


def _build_depth_map(rgba: np.ndarray, rig: dict[str, Any]) -> np.ndarray:
    """Builds a smooth 2.5D anatomical relief depth map for real parallax."""
    H, W = rgba.shape[:2]
    alpha = rgba[..., 3].astype(np.float32) / 255.0
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    u = xx / W
    v = yy / H

    fcx = rig["faceCx"]
    fw = rig["faceW"]
    eye_v = 0.5 * (rig["eyeL"]["v"] + rig["eyeR"]["v"])
    nose_v = 0.5 * (eye_v + rig["mouth"]["v"])
    chin_v = rig["chinV"]
    sh_v = rig["shoulderV"]

    head_r = np.sqrt(((u - fcx) / (fw * 0.62)) ** 2 + ((v - (eye_v - 0.01)) / ((chin_v - rig["headTopV"]) * 0.58)) ** 2)
    head_d = np.clip(1.0 - head_r * head_r, 0.0, 1.0) ** 0.65 * 0.78
    nose_d = np.exp(-((u - fcx) / (fw * 0.13)) ** 2 - ((v - nose_v) / (fw * 0.14)) ** 2) * 0.22
    torso_r = np.sqrt(((u - fcx) / (fw * 1.35)) ** 2 + ((v - (sh_v + 0.18)) / 0.34) ** 2)
    torso_d = np.clip(1.0 - torso_r * torso_r, 0.0, 1.0) ** 0.7 * 0.58
    base_d = 0.26 + np.maximum(head_d + nose_d, torso_d)

    edge_d = cv2.distanceTransform((alpha > 0.3).astype(np.uint8), cv2.DIST_L2, 5)
    edge_c = np.clip(edge_d / (W * 0.04), 0.0, 1.0)
    depth = np.clip((0.18 + 0.82 * base_d) * (0.45 + 0.55 * edge_c), 0.0, 1.0)
    depth = cv2.GaussianBlur(depth.astype(np.float32), (25, 25), 8.0)
    return (np.clip(depth, 0.0, 1.0) * 255.0).astype(np.uint8)


# ---------------------------------------------------------------------------------------------
# 2) Turntable jitter removal
# ---------------------------------------------------------------------------------------------

ALIGN_BANDS = (("head", 0.05, 0.17), ("torso", 0.30, 0.62), ("legs", 0.80, 1.00))


def _align_turntable(frames: list[tuple[float, np.ndarray]]) -> list[tuple[float, np.ndarray]]:
    """Shifts rows so head, torso and legs follow a smooth two-harmonic path around the circle.

    Each band's alpha-weighted center is measured in every view and fitted with a Fourier series
    (mean + 2 harmonics). The residual is the generator's per-view jitter; it is removed with a
    per-row horizontal shift interpolated between the band centers.
    """
    n = len(frames)
    th = np.deg2rad(np.array([deg for deg, _ in frames]))
    cols = [np.ones(n)]
    for k in (1, 2):
        cols += [np.cos(k * th), np.sin(k * th)]
    basis = np.stack(cols, axis=1)

    H, W = frames[0][1].shape[:2]
    xs = np.arange(W, dtype=np.float64)[None, :]
    residuals = np.zeros((n, len(ALIGN_BANDS)), dtype=np.float64)
    for b, (_, y0, y1) in enumerate(ALIGN_BANDS):
        centers = []
        for _, rgba in frames:
            a = rgba[int(y0 * H) : int(y1 * H), :, 3].astype(np.float64)
            centers.append(float((a * xs).sum() / max(a.sum(), 1.0)))
        centers_arr = np.array(centers)
        coef, *_ = np.linalg.lstsq(basis, centers_arr, rcond=None)
        residuals[:, b] = centers_arr - basis @ coef

    band_y = np.array([0.5 * (y0 + y1) * H for _, y0, y1 in ALIGN_BANDS])
    rows = np.arange(H, dtype=np.float64)
    grid_x = np.tile(np.arange(W, dtype=np.float32), (H, 1))
    grid_y = np.tile(np.arange(H, dtype=np.float32)[:, None], (1, W))
    aligned: list[tuple[float, np.ndarray]] = []
    for i, (deg, rgba) in enumerate(frames):
        shift_rows = np.interp(rows, band_y, residuals[i]).astype(np.float32)
        map_x = grid_x + shift_rows[:, None]
        out = cv2.remap(rgba, map_x, grid_y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0, 0))
        aligned.append((deg, out))
        print(
            f"  align [{deg:05.1f}] head {residuals[i, 0]:+5.1f}px  torso {residuals[i, 1]:+5.1f}px  legs {residuals[i, 2]:+5.1f}px"
        )
    return aligned


# ---------------------------------------------------------------------------------------------
# 3) Symmetric, fold-free multi-channel registration between neighbouring keyframes
# ---------------------------------------------------------------------------------------------

DEVICE = torch.device("mps" if torch.backends.mps.is_available() else "cuda" if torch.cuda.is_available() else "cpu")

REG_LEVELS = (32, 16, 8, 4, 2)
REG_ITERS = (250, 250, 250, 200, 150)
REG_LAMBDA = (0.10, 0.10, 0.085, 0.07, 0.055)
# channel weights: alpha, skin, white trims, gray, wide alpha, wide skin
REG_WEIGHTS = (3.0, 15.0, 2.0, 1.5, 2.0, 12.0)
REG_WIDE_SIGMA = 3.0
REG_EDGE_DISCOUNT = 0.45
REG_JACOBIAN_MIN = 0.2
REG_CAP_PX = 64.0
REG_SKIN_RIGID = 4.0
REG_VSMOOTH = 10.0  # vertical smoothness relative to horizontal (rows must not shear apart)
REG_VSMOOTH_EDGE = 4.0


def _reg_features(rgba01: np.ndarray) -> np.ndarray:
    """Feature stack that drives the registration: silhouette, skin (arms/face/legs), white trims, gray."""
    a = rgba01[..., 3]
    r, g, b = rgba01[..., 0], rgba01[..., 1], rgba01[..., 2]
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    skin = a * np.clip((r - b - 0.06) / 0.18, 0, 1) * np.clip((lum - 0.40) / 0.25, 0, 1)
    chroma = np.max(rgba01[..., :3], axis=2) - np.min(rgba01[..., :3], axis=2)
    white = a * np.clip((lum - 0.70) / 0.15, 0, 1) * np.clip((0.12 - chroma) / 0.06, 0, 1)
    gray = lum * a + 0.45 * (1 - a)
    return np.stack([a, skin, white, gray], axis=0).astype(np.float32)


def _t(x: np.ndarray) -> torch.Tensor:
    return torch.from_numpy(np.ascontiguousarray(x))[None].float().to(DEVICE)


def _sample(img: torch.Tensor, pos_px: torch.Tensor) -> torch.Tensor:
    H, W = img.shape[-2:]
    gx = pos_px[..., 0] / (W - 1) * 2 - 1
    gy = pos_px[..., 1] / (H - 1) * 2 - 1
    return F.grid_sample(img, torch.stack([gx, gy], dim=-1), mode="bilinear", padding_mode="border", align_corners=True)


def _grid(H: int, W: int) -> torch.Tensor:
    ys, xs = torch.meshgrid(
        torch.arange(H, device=DEVICE, dtype=torch.float32),
        torch.arange(W, device=DEVICE, dtype=torch.float32),
        indexing="ij",
    )
    return torch.stack([xs, ys], dim=-1)[None]


def _charb(x: torch.Tensor, eps: float) -> torch.Tensor:
    return torch.sqrt(x * x + eps * eps)


def _gblur(x: torch.Tensor, sigma: float) -> torch.Tensor:
    if sigma <= 0.3:
        return x
    k = int(sigma * 3) * 2 + 1
    ax = torch.arange(k, device=DEVICE, dtype=torch.float32) - k // 2
    g = torch.exp(-ax * ax / (2 * sigma * sigma))
    g = g / g.sum()
    C = x.shape[1]
    x = F.conv2d(F.pad(x, (k // 2, k // 2, 0, 0), mode="replicate"), g.view(1, 1, 1, k).repeat(C, 1, 1, 1), groups=C)
    x = F.conv2d(F.pad(x, (0, 0, k // 2, k // 2), mode="replicate"), g.view(1, 1, k, 1).repeat(C, 1, 1, 1), groups=C)
    return x


def _register_pair(fa: torch.Tensor, fb: torch.Tensor) -> torch.Tensor:
    """Midpoint displacement field u (1, 2, FIELD_H, FIELD_W) in cell pixels.

    Minimizes  sum_c w_c * rho(A_c(x - u/2) - B_c(x + u/2))  +  edge-aware anisotropic TV(u)
    with a fold-over guard (both half-maps keep a Jacobian >= REG_JACOBIAN_MIN), extra rigidity
    inside skin so an arm or hand moves as one piece, and soft caps on vertical / huge motion.
    Solved coarse-to-fine with Adam.
    """
    H, W = fa.shape[-2:]
    u: torch.Tensor | None = None
    wts = torch.tensor(REG_WEIGHTS, device=DEVICE).view(1, 6, 1, 1)
    jlim = 2.0 * (1.0 - REG_JACOBIAN_MIN)
    for li, s in enumerate(REG_LEVELS):
        h, w = H // s, W // s
        A0 = F.interpolate(fa, size=(h, w), mode="area")
        B0 = F.interpolate(fb, size=(h, w), mode="area")
        A = torch.cat([_gblur(A0, 1.0), _gblur(A0[:, :2], REG_WIDE_SIGMA)], dim=1)
        B = torch.cat([_gblur(B0, 1.0), _gblur(B0[:, :2], REG_WIDE_SIGMA)], dim=1)
        gh, gw = (h, w) if s >= FIELD_DIV else (FIELD_H, FIELD_W)
        p = torch.zeros(1, 2, gh, gw, device=DEVICE) if u is None else F.interpolate(u, size=(gh, gw), mode="bilinear", align_corners=False)
        p = p.clone().requires_grad_(True)
        opt = torch.optim.Adam([p], lr=0.35 * s)
        sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, REG_ITERS[li], eta_min=0.05 * s)
        grid = _grid(h, w)
        cell_px = W / gw
        edges = F.interpolate(torch.maximum(A0, B0)[:, :3], size=(gh, gw), mode="area")
        wx = torch.exp(-(edges[..., :, 1:] - edges[..., :, :-1]).abs().amax(dim=1, keepdim=True) / 0.10)
        wy = torch.exp(-(edges[..., 1:, :] - edges[..., :-1, :]).abs().amax(dim=1, keepdim=True) / 0.10)
        for _ in range(REG_ITERS[li]):
            opt.zero_grad()
            d = (F.interpolate(p, size=(h, w), mode="bilinear", align_corners=False) / s).permute(0, 2, 3, 1)
            wa = _sample(A, grid - 0.5 * d)
            wb = _sample(B, grid + 0.5 * d)
            data = (wts * _charb(wa - wb, 1e-2)).mean()
            dx = (p[..., :, 1:] - p[..., :, :-1]) / cell_px
            dy = (p[..., 1:, :] - p[..., :-1, :]) / cell_px
            with torch.no_grad():
                limb = F.max_pool2d(F.interpolate(torch.maximum(wa[:, 1:2], wb[:, 1:2]), size=(gh, gw), mode="area"), 3, 1, 1)
            rx = 1.0 + REG_SKIN_RIGID * torch.minimum(limb[..., :, 1:], limb[..., :, :-1])
            ry = 1.0 + REG_SKIN_RIGID * torch.minimum(limb[..., 1:, :], limb[..., :-1, :])
            smooth = (
                (rx * wx * _charb(dx, 0.08)).mean()
                + REG_EDGE_DISCOUNT * (rx * (1 - wx) * _charb(dx, 0.08)).mean()
                + REG_VSMOOTH * (ry * wy * _charb(dy, 0.35)).mean()
                + REG_VSMOOTH_EDGE * (ry * (1 - wy) * _charb(dy, 0.35)).mean()
            )
            fold = F.relu(dx[:, 0].abs() - jlim).pow(2).mean() + F.relu(dy[:, 1].abs() - jlim).pow(2).mean()
            vert = (p[:, 1] / 40.0).pow(2).mean()
            cap = F.relu(p[:, 0].abs() - REG_CAP_PX).div(16.0).pow(2).mean()
            loss = data + REG_LAMBDA[li] * smooth + 0.05 * vert + 0.5 * cap + 8.0 * fold
            loss.backward()
            opt.step()
            sched.step()
        u = p.detach()
    assert u is not None
    if u.shape[-2:] != (FIELD_H, FIELD_W):
        u = F.interpolate(u, size=(FIELD_H, FIELD_W), mode="bilinear", align_corners=False)
    return u


def _encode_field(u: torch.Tensor, mismatch: np.ndarray) -> np.ndarray:
    """(1,2,FH,FW) cell-pixel field + (FH,FW) mismatch mask -> uint8 RGB.

    R = dx, G = dy (128 = zero, +-127 = +-range), B = mismatch mask (0..255).
    """
    f = u[0].permute(1, 2, 0).cpu().numpy()
    r = np.clip(np.round(128.0 + f[..., 0] / FIELD_RANGE_X_PX * 127.0), 1, 255).astype(np.uint8)
    g = np.clip(np.round(128.0 + f[..., 1] / FIELD_RANGE_Y_PX * 127.0), 1, 255).astype(np.uint8)
    b = np.clip(np.round(mismatch * 255.0), 0, 255).astype(np.uint8)
    return np.stack([r, g, b], axis=2)


def _decode_field(rgb: np.ndarray) -> np.ndarray:
    """Exact inverse of _encode_field (what the shader sees): (1,3,FH,FW) = dx px, dy px, mismatch."""
    f = rgb.astype(np.float32)
    return np.stack(
        [
            (f[..., 0] - 128.0) / 127.0 * FIELD_RANGE_X_PX,
            (f[..., 1] - 128.0) / 127.0 * FIELD_RANGE_Y_PX,
            f[..., 2] / 255.0,
        ],
        axis=0,
    )[None]


def _smoothstep(e0: float, e1: float, x: torch.Tensor) -> torch.Tensor:
    y = ((x - e0) / (e1 - e0)).clamp(0.0, 1.0)
    return y * y * (3.0 - 2.0 * y)


def _warp_pair(
    pm_a: torch.Tensor, pm_b: torch.Tensor, f: torch.Tensor, t: float
) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
    """Same math as the WebGL shader: advect the midpoint field (and mask) to t, warp both ends.

    Returns warped A, warped B and the per-pixel dissolve weight of B.
    """
    H, W = pm_a.shape[-2:]
    ff = F.interpolate(f, size=(H, W), mode="bilinear", align_corners=False)
    ff = torch.cat([ff[:, :2] * (W / CELL_W), ff[:, 2:]], dim=1)
    grid = _grid(H, W)
    ft = _sample(ff, grid - (t - 0.5) * ff[:, :2].permute(0, 2, 3, 1))
    ut = ft[:, :2].permute(0, 2, 3, 1)
    hw = DISSOLVE_SOFT_HW + (DISSOLVE_SHARP_HW - DISSOLVE_SOFT_HW) * ft[:, 2:3]
    w = ((t - (0.5 - hw)) / (2.0 * hw)).clamp(0.0, 1.0)
    w = w * w * (3.0 - 2.0 * w)
    a = _sample(pm_a, grid - t * ut)
    b = _sample(pm_b, grid + (1.0 - t) * ut)
    return a, b, w


def _morph_frame(pm_a: torch.Tensor, pm_b: torch.Tensor, f: torch.Tensor, t: float) -> torch.Tensor:
    a, b, w = _warp_pair(pm_a, pm_b, f, t)
    return a * (1.0 - w) + b * w


def _mismatch_mask(pm_a: torch.Tensor, pm_b: torch.Tensor, u: torch.Tensor) -> np.ndarray:
    """Where the two views still disagree after registration (at the midpoint), in field resolution."""
    H, W = pm_a.shape[-2:]
    uu = F.interpolate(u, size=(H, W), mode="bilinear", align_corners=False).permute(0, 2, 3, 1)
    grid = _grid(H, W)
    wa = _sample(pm_a, grid - 0.5 * uu)
    wb = _sample(pm_b, grid + 0.5 * uu)
    diff = torch.maximum((wa[:, :3] - wb[:, :3]).abs().amax(dim=1, keepdim=True), 0.5 * (wa[:, 3:] - wb[:, 3:]).abs())
    diff = F.interpolate(_gblur(diff, 3.0), size=(FIELD_H, FIELD_W), mode="area")
    diff = _gblur(F.max_pool2d(diff, 5, 1, 2), 1.5)
    return _smoothstep(MISMATCH_LO, MISMATCH_HI, diff)[0, 0].cpu().numpy()


def _premult01(rgba_u8: np.ndarray) -> np.ndarray:
    f = rgba_u8.astype(np.float32) / 255.0
    return np.concatenate([f[..., :3] * f[..., 3:4], f[..., 3:4]], axis=2)


def _qa_turntable(cells: list[np.ndarray], fields_rgb: list[np.ndarray], bg_rgb: np.ndarray) -> None:
    """Renders the full 360° with the shader math (quantized fields) for visual + numeric QA."""
    QA_DIR.mkdir(parents=True, exist_ok=True)
    qa_w, qa_h = 320, 480
    pms = [_t(cv2.resize(_premult01(c), (qa_w, qa_h), interpolation=cv2.INTER_AREA).transpose(2, 0, 1)) for c in cells]
    fields = [_t(_decode_field(f)[0]) for f in fields_rgb]

    def frame(deg: float) -> torch.Tensor:
        kf = (deg % 360.0) / (360.0 / KF_COUNT)
        i = int(np.floor(kf)) % KF_COUNT
        t = kf - np.floor(kf)
        return _morph_frame(pms[i], pms[(i + 1) % KF_COUNT], fields[i], float(t))

    # (a) frame-to-frame change at 1° steps: spikes = visible pops
    prev = frame(0.0)
    diffs = []
    for k in range(1, 361):
        cur = frame(float(k))
        diffs.append(float((cur - prev).abs().mean().item()) * 255.0)
        prev = cur
    diffs_arr = np.array(diffs)
    worst = np.argsort(diffs_arr)[::-1][:6]
    print(
        f"  QA 1°-step change: mean={diffs_arr.mean():.2f} p95={np.percentile(diffs_arr, 95):.2f} "
        f"max={diffs_arr.max():.2f} (worst at {', '.join(f'{w + 1}°' for w in worst)})"
    )
    (QA_DIR / "step_diffs.csv").write_text("deg,mean_abs_diff_255\n" + "\n".join(f"{k + 1},{d:.4f}" for k, d in enumerate(diffs)))

    # (b) contact sheets: whole turn every 7.5°, and the four profile turns every 2.8125°
    def sheet(degs: list[float], cols: int, tw: int, path: Path) -> None:
        th = int(tw * 1.5)
        rows = (len(degs) + cols - 1) // cols
        out = Image.new("RGB", (cols * tw, rows * th))
        bg = np.array([18, 21, 40], dtype=np.float32) / 255.0
        for idx, deg in enumerate(degs):
            pm = frame(deg)[0].permute(1, 2, 0).cpu().numpy()
            rgb = np.clip(pm[..., :3] + bg * (1.0 - pm[..., 3:4]), 0, 1)
            im = Image.fromarray((rgb * 255).astype(np.uint8)).resize((tw, th), Image.Resampling.LANCZOS)
            ImageDraw.Draw(im).text((4, 3), f"{deg:.1f}", fill=(255, 230, 0))
            r, c = divmod(idx, cols)
            out.paste(im, (c * tw, r * th))
        out.save(path, quality=88)

    sheet([k * 7.5 for k in range(48)], 12, 150, QA_DIR / "turntable_48.jpg")
    profile = [67.5 + k * 2.8125 for k in range(17)] + [247.5 + k * 2.8125 for k in range(17)]
    sheet(profile, 17, 120, QA_DIR / "profile_turns.jpg")
    print(f"  QA sheets: {QA_DIR / 'turntable_48.jpg'} , {QA_DIR / 'profile_turns.jpg'}")


def _save_grid_qa(
    items: list[tuple[float, np.ndarray]],
    cols: int,
    rows: int,
    cell_w: int,
    cell_h: int,
    bg_mode: str,
    bg_rgb: np.ndarray,
    out_path: Path,
) -> None:
    grid = np.zeros((rows * cell_h, cols * cell_w, 3), dtype=np.uint8)
    if bg_mode == "floral":
        bg_tile = cv2.resize(bg_rgb, (cell_w * 2, cell_h), interpolation=cv2.INTER_AREA)[
            :, cell_w // 2 : cell_w // 2 + cell_w
        ]
    else:
        bg_tile = np.full((cell_h, cell_w, 3), [16, 20, 36], dtype=np.uint8)

    for idx, (deg, rgba) in enumerate(items[: cols * rows]):
        r, c = divmod(idx, cols)
        small = np.array(
            Image.fromarray(rgba, mode="RGBA").resize((cell_w, cell_h), Image.Resampling.LANCZOS),
            dtype=np.float32,
        )
        a = small[..., 3:4] / 255.0
        comp = np.clip(small[..., :3] * a + bg_tile.astype(np.float32) * (1.0 - a), 0, 255).astype(np.uint8)
        bgr = cv2.cvtColor(comp, cv2.COLOR_RGB2BGR)
        cv2.putText(bgr, f"{deg:.1f}d", (10, 26), cv2.FONT_HERSHEY_SIMPLEX, 0.62, (255, 255, 255), 2, cv2.LINE_AA)
        grid[r * cell_h : (r + 1) * cell_h, c * cell_w : (c + 1) * cell_w] = bgr

    cv2.imwrite(str(out_path), grid, [cv2.IMWRITE_JPEG_QUALITY, 86])


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    BG_DIR.mkdir(parents=True, exist_ok=True)
    QA_DIR.mkdir(parents=True, exist_ok=True)

    # 1) Crisp 1600x900 Floral Conservatory backdrop
    bg_im = Image.open(FLORAL_BG_SRC).convert("RGB").resize((1600, 900), Image.Resampling.LANCZOS)
    bg_im = bg_im.filter(ImageFilter.UnsharpMask(radius=1.0, percent=55, threshold=2))
    bg_path = BG_DIR / "floral_conservatory.jpg"
    bg_im.save(bg_path, quality=93, optimize=True)
    bg_rgb = np.array(bg_im, dtype=np.uint8)
    print(f"Saved conservatory background: {bg_path} ({bg_im.size})")

    # 2) Extract clean RGBA, normalize all 16 keyframes into 768x1152, then remove turntable jitter
    normalized_keyframes: list[tuple[float, np.ndarray]] = []
    for deg, src_path, flip_h in KEYFRAMES_SRC:
        raw_im = Image.open(src_path).convert("RGB")
        if flip_h:
            raw_im = raw_im.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
        if raw_im.height != 1024:
            raw_im = raw_im.resize(
                (int(round(raw_im.width * (1024 / raw_im.height))), 1024),
                Image.Resampling.LANCZOS,
            )
        rgb = np.array(raw_im, dtype=np.uint8)
        rgba = _extract_gray_backdrop_rgba(rgb, deg)
        normalized_keyframes.append((deg, _normalize_turnaround_view(rgba, deg)))
    print("Removing per-view turntable jitter...")
    keyframes = [(deg, _bleed_rgb_edges(rgba)) for deg, rgba in _align_turntable(normalized_keyframes)]

    # 3) Full-res crisp 0° master (Live2D face rig + keyframe 0 of the morph)
    front_rgba = keyframes[0][1]
    view_000_path = OUT_DIR / "view_000.webp"
    Image.fromarray(front_rgba, mode="RGBA").save(view_000_path, format="WEBP", quality=93, method=4, exact=True)
    print(f"Saved crisp 0° master: {view_000_path.name} ({view_000_path.stat().st_size / 1024:.1f} KB)")

    # 4) 16 keyframes -> one 2560x3840 WebP atlas (640x960 cells)
    cells: list[np.ndarray] = []
    atlas_kf = np.zeros((ATLAS_ROWS * CELL_H, ATLAS_COLS * CELL_W, 4), dtype=np.uint8)
    for idx, (_deg, rgba) in enumerate(keyframes):
        sm = np.array(Image.fromarray(rgba, mode="RGBA").resize((CELL_W, CELL_H), Image.Resampling.LANCZOS), dtype=np.uint8)
        sm = _bleed_rgb_edges(sm)
        cells.append(sm)
        r, c = divmod(idx, ATLAS_COLS)
        atlas_kf[r * CELL_H : (r + 1) * CELL_H, c * CELL_W : (c + 1) * CELL_W] = sm
    kf_path = OUT_DIR / "atlas_kf.webp"
    Image.fromarray(atlas_kf, mode="RGBA").save(kf_path, format="WEBP", quality=91, method=4, exact=True)
    print(f"Saved 16-keyframe atlas ({ATLAS_COLS * CELL_W}x{ATLAS_ROWS * CELL_H}): {kf_path.stat().st_size / 1024:.1f} KB")

    # 5) Symmetric registration for every neighbouring pair -> 8-bit midpoint field atlas
    print(f"Registering {KF_COUNT} neighbouring pairs on {DEVICE}...")
    field_atlas = np.zeros((ATLAS_ROWS * FIELD_H, ATLAS_COLS * FIELD_W, 3), dtype=np.uint8)
    fields_rgb: list[np.ndarray] = []
    feats = [_t(_reg_features(c.astype(np.float32) / 255.0)) for c in cells]
    pms_full = [_t(_premult01(c).transpose(2, 0, 1)) for c in cells]
    for i in range(KF_COUNT):
        j = (i + 1) % KF_COUNT
        t0 = time.time()
        u = _register_pair(feats[i], feats[j])
        u_q = _t(_decode_field(_encode_field(u, np.zeros((FIELD_H, FIELD_W), np.float32)))[0, :2])
        mismatch = _mismatch_mask(pms_full[i], pms_full[j], u_q)
        enc = _encode_field(u, mismatch)
        fields_rgb.append(enc)
        r, c = divmod(i, ATLAS_COLS)
        field_atlas[r * FIELD_H : (r + 1) * FIELD_H, c * FIELD_W : (c + 1) * FIELD_W] = enc
        mag = u.norm(dim=1)
        clipped = float((u[:, 0].abs() > FIELD_RANGE_X_PX).float().mean().item() * 100.0)
        print(
            f"  pair [{keyframes[i][0]:05.1f} -> {keyframes[j][0]:05.1f}] {time.time() - t0:4.1f}s "
            f"|u| p95={torch.quantile(mag.flatten(), 0.95).item():5.1f}px max={mag.max().item():5.1f}px clipped={clipped:.2f}% "
            f"mismatch={float((mismatch > 0.5).mean()) * 100.0:4.1f}%"
        )
    field_path = OUT_DIR / "morph_field.png"
    Image.fromarray(field_atlas, mode="RGB").save(field_path, optimize=True)
    print(f"Saved morph field atlas ({field_atlas.shape[1]}x{field_atlas.shape[0]}): {field_path.stat().st_size / 1024:.1f} KB")

    # 6) Remove assets of earlier turntable generations
    legacy = (
        list(OUT_DIR.glob("view_*.png"))
        + list(OUT_DIR.glob("atlas_[0-9].webp"))
        + [OUT_DIR / n for n in ("anchors_a.png", "anchors_b.png", "flow_fwd.png", "flow_bwd.png")]
    )
    for path in legacy:
        if path.exists():
            path.unlink()
            print(f"Removed legacy {path.name}")

    # 7) Calibrate front landmarks & depth map on view_000
    rig = _detect_landmarks_front(front_rgba)
    depth = _build_depth_map(front_rgba, rig)
    Image.fromarray(depth, mode="L").save(OUT_DIR / "depth_000.png", optimize=True)

    # Square portrait thumbnail over the conservatory backdrop
    H, W = front_rgba.shape[:2]
    eye_y_px = int(0.5 * (rig["eyeL"]["v"] + rig["eyeR"]["v"]) * H)
    cx_px = int(rig["faceCx"] * W)
    half_crop = int(rig["faceW"] * W * 1.32)
    y0 = max(0, eye_y_px - int(half_crop * 0.92))
    x0 = max(0, cx_px - half_crop)
    y1 = min(H, y0 + half_crop * 2)
    x1 = min(W, x0 + half_crop * 2)
    bg_thumb = cv2.resize(bg_rgb, (int(W * 1.4), H), interpolation=cv2.INTER_AREA)
    bx0 = (bg_thumb.shape[1] - W) // 2
    bg_panel = bg_thumb[:, bx0 : bx0 + W].astype(np.float32)
    af = front_rgba[..., 3:4].astype(np.float32) / 255.0
    comp_thumb = np.clip(front_rgba[..., :3].astype(np.float32) * af + bg_panel * (1.0 - af), 0, 255).astype(np.uint8)
    Image.fromarray(comp_thumb).crop((x0, y0, x1, y1)).resize((256, 256), Image.Resampling.LANCZOS).save(
        OUT_DIR / "thumb.jpg", quality=92
    )

    rig_json = {
        "id": "haerin_360",
        "name": "Haerin Conservatory 360",
        "subtitle": "Smooth 360° Turntable · Floral Conservatory",
        "accent": "#f472b6",
        "characterUrl": f"/live2d/haerin_360/view_000.webp?v={ASSET_VER}",
        "depthUrl": f"/live2d/haerin_360/depth_000.png?v={ASSET_VER}",
        "thumbUrl": f"/live2d/haerin_360/thumb.jpg?v={ASSET_VER}",
        "backgroundUrl": f"/live2d/bg/floral_conservatory.jpg?v={ASSET_VER}",
        "mode": "sym_morph",
        "keyframeCount": KF_COUNT,
        "atlasCols": ATLAS_COLS,
        "atlasRows": ATLAS_ROWS,
        "cellWidth": CELL_W,
        "cellHeight": CELL_H,
        "kfAtlasUrl": f"/live2d/haerin_360/atlas_kf.webp?v={ASSET_VER}",
        "fieldUrl": f"/live2d/haerin_360/morph_field.png?v={ASSET_VER}",
        "fieldWidth": FIELD_W,
        "fieldHeight": FIELD_H,
        "fieldRangeX": round(FIELD_RANGE_X_PX / CELL_W, 6),
        "fieldRangeY": round(FIELD_RANGE_Y_PX / CELL_H, 6),
        "dissolveSoft": DISSOLVE_SOFT_HW,
        "dissolveSharp": DISSOLVE_SHARP_HW,
        "rig": rig,
    }
    (OUT_DIR / "rig.json").write_text(json.dumps(rig_json, indent=2), encoding="utf-8")
    print("Saved rig.json")

    # 8) QA: replay the exact shader math over the whole circle
    _qa_turntable(cells, fields_rgb, bg_rgb)
    _save_grid_qa(list(zip([d for d, _ in keyframes], cells)), 8, 2, 160, 240, "dark", bg_rgb, QA_DIR / "keyframes_aligned.jpg")
    print("HAERIN_SYM_MORPH_PIPELINE_DONE")


if __name__ == "__main__":
    main()
