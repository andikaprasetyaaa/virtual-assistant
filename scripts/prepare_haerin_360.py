"""48-Frame 360° Live2D & Conservatory Asset Pipeline for Haerin Interactive Virtual Assistant.

Processes the 16-keyframe Haerin turnaround (8 master + 8 exact 22.5° midpoints) and
Floral Conservatory background into crisp, zero-outline, aligned WebP texture atlases:
  - Exterior flood-fill backdrop removal + interior arm/waist gap cutout
  - Protects off-white ribbed collar, sleeve cuffs, silver star & buckles from holes
  - Physical luminosity-matched sub-pixel matting + RGB Voronoi edge bleeding
  - Consistent head-crown & horizontal spine normalization across all 16 keyframes
  - Bidirectional DIS optical-flow synthesis (fixed-point backward pull on premultiplied RGBA)
    to generate 32 intermediate frames (+7.5°, +15.0° per 22.5° pair -> 48 frames total)
  - Packs 48 cells (512x768) into 3 lightweight 4x4 WebP atlases (2048x3072, exact=True)
    plus full-res crisp view_000.webp (768x1152) for Live2D front-facing facial acting
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import cv2
import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
SESSION_DIR = Path("/Users/dika/.gemini/antigravity/brain/af7062dd-d382-4df8-9089-2181b749654e")
UPLOAD_DIR = SESSION_DIR / ".user_uploaded"

OUT_DIR = ROOT / "frontend" / "public" / "live2d" / "haerin_360"
BG_DIR = ROOT / "frontend" / "public" / "live2d" / "bg"
QA_DIR = Path("/tmp/haerin48_qa")

TARGET_W = 768
TARGET_H = 1152
HEAD_TOP_ANCHOR = 64  # Normalized crown Y pixel inside 768x1152 frame

CELL_W = 512
CELL_H = 768
ATLAS_COLS = 4
ATLAS_ROWS = 4
FRAMES_PER_ATLAS = ATLAS_COLS * ATLAS_ROWS
ASSET_VER = "h48"

# 16 real keyframes spaced every 22.5°: (angle_deg, source_path, flip_horizontal)
# 67.5° mirrors spotless 292.5° v2 and 112.5° mirrors spotless 247.5° (symmetric outfit/bangs;
# the raw 67.5°/112.5° generations stopped slightly short / split head-torso angle before 429 quota).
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


def _save_landmark_qa(rgba_000: np.ndarray, rig: dict[str, Any], bg_rgb: np.ndarray, out_path: Path) -> None:
    H, W = rgba_000.shape[:2]
    # Show side-by-side: over floral conservatory crop AND over dark midnight backdrop
    bg_crop = cv2.resize(bg_rgb, (int(W * 1.4), H), interpolation=cv2.INTER_AREA)
    cx0 = (bg_crop.shape[1] - W) // 2
    floral_panel = bg_crop[:, cx0 : cx0 + W].astype(np.float32)
    dark_panel = np.full((H, W, 3), [18, 22, 38], dtype=np.float32)

    a = rgba_000[..., 3:4].astype(np.float32) / 255.0
    rgb = rgba_000[..., :3].astype(np.float32)

    comp_floral = np.clip(rgb * a + floral_panel * (1.0 - a), 0, 255).astype(np.uint8)
    comp_dark = np.clip(rgb * a + dark_panel * (1.0 - a), 0, 255).astype(np.uint8)

    bgr_dark = cv2.cvtColor(comp_dark, cv2.COLOR_RGB2BGR)
    for ek in ("eyeL", "eyeR"):
        e = rig[ek]
        cv2.ellipse(
            bgr_dark,
            (int(e["u"] * W), int(e["v"] * H)),
            (int(e["rx"] * W), int(e["ry"] * H)),
            0, 0, 360, (0, 255, 120), 2,
        )
        cv2.circle(bgr_dark, (int(e["u"] * W), int(e["v"] * H)), 3, (0, 255, 255), -1)

    m = rig["mouth"]
    cv2.ellipse(
        bgr_dark,
        (int(m["u"] * W), int(m["v"] * H)),
        (int(m["rx"] * W), int(m["ry"] * H)),
        0, 0, 360, (80, 170, 255), 2,
    )
    cv2.line(bgr_dark, (int((rig["faceCx"] - 0.12) * W), int(rig["chinV"] * H)), (int((rig["faceCx"] + 0.12) * W), int(rig["chinV"] * H)), (255, 110, 255), 2)
    cv2.line(bgr_dark, (int((rig["faceCx"] - 0.15) * W), int(rig["neckV"] * H)), (int((rig["faceCx"] + 0.15) * W), int(rig["neckV"] * H)), (255, 210, 80), 2)
    cv2.line(bgr_dark, (int((rig["faceCx"] - 0.18) * W), int(rig["shoulderV"] * H)), (int((rig["faceCx"] + 0.18) * W), int(rig["shoulderV"] * H)), (120, 220, 255), 2)

    bgr_floral = cv2.cvtColor(comp_floral, cv2.COLOR_RGB2BGR)
    out = np.hstack([bgr_floral, bgr_dark])
    cv2.imwrite(str(out_path), out)


def _save_turntable_strip(views: list[tuple[int, np.ndarray]], bg_mode: str, bg_rgb: np.ndarray, out_path: Path) -> None:
    cell_w, cell_h = 384, 576
    cols, rows = 4, 2
    grid = np.zeros((rows * cell_h, cols * cell_w, 3), dtype=np.uint8)

    if bg_mode == "floral":
        bg_tile = cv2.resize(bg_rgb, (cell_w * 2, cell_h), interpolation=cv2.INTER_AREA)[:, cell_w // 2 : cell_w // 2 + cell_w]
    else:
        bg_tile = np.full((cell_h, cell_w, 3), [16, 20, 36], dtype=np.uint8)

    for idx, (deg, rgba) in enumerate(views):
        r, c = divmod(idx, cols)
        small = np.array(Image.fromarray(rgba, mode="RGBA").resize((cell_w, cell_h), Image.Resampling.LANCZOS), dtype=np.float32)
        a = small[..., 3:4] / 255.0
        comp = np.clip(small[..., :3] * a + bg_tile.astype(np.float32) * (1.0 - a), 0, 255).astype(np.uint8)
        bgr = cv2.cvtColor(comp, cv2.COLOR_RGB2BGR)
        cv2.putText(bgr, f"{deg} deg", (14, 34), cv2.FONT_HERSHEY_SIMPLEX, 0.85, (255, 255, 255), 2, cv2.LINE_AA)
        grid[r * cell_h : (r + 1) * cell_h, c * cell_w : (c + 1) * cell_w] = bgr

    cv2.imwrite(str(out_path), grid)


def _to_flow_gray(rgba: np.ndarray) -> np.ndarray:
    """Composites RGBA over studio #E8E9EE gray so black hair & skin keep maximum edge contrast for optical flow."""
    a = rgba[..., 3:4].astype(np.float32) / 255.0
    bg = np.array([232.0, 233.0, 238.0], dtype=np.float32)
    comp = np.clip(rgba[..., :3].astype(np.float32) * a + bg * (1.0 - a), 0, 255).astype(np.uint8)
    return cv2.cvtColor(comp, cv2.COLOR_RGB2GRAY)


def _to_premult(rgba: np.ndarray) -> np.ndarray:
    a = rgba[..., 3:4].astype(np.float32) / 255.0
    return np.concatenate([rgba[..., :3].astype(np.float32) * a, a], axis=2)


def _warp_fixed_point(
    pm_src: np.ndarray,
    flow_fwd: np.ndarray,
    t: float,
    grid_x: np.ndarray,
    grid_y: np.ndarray,
) -> np.ndarray:
    """1-step fixed-point backward-pull warp along flow_fwd (maps src -> dst) at fraction t in [0, 1]."""
    guess_x = np.clip(grid_x - t * flow_fwd[..., 0], 0.0, flow_fwd.shape[1] - 1.0).astype(np.float32)
    guess_y = np.clip(grid_y - t * flow_fwd[..., 1], 0.0, flow_fwd.shape[0] - 1.0).astype(np.float32)
    f_ref = cv2.remap(flow_fwd, guess_x, guess_y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    map_x = (grid_x - t * f_ref[..., 0]).astype(np.float32)
    map_y = (grid_y - t * f_ref[..., 1]).astype(np.float32)
    return cv2.remap(
        pm_src,
        map_x,
        map_y,
        cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(0.0, 0.0, 0.0, 0.0),
    )


def _silhouette_bounds(alpha: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Extracts smoothly-filtered horizontal outer silhouette [left(y), right(y)] per row."""
    H, W = alpha.shape
    left = np.zeros(H, dtype=np.float32)
    right = np.full(H, W - 1.0, dtype=np.float32)
    valid = np.zeros(H, dtype=bool)
    for y in range(H):
        xs = np.where(alpha[y] > 120)[0]
        if len(xs) >= 8:
            left[y] = float(xs[0])
            right[y] = float(xs[-1])
            valid[y] = True
    if np.any(valid):
        idx = np.arange(H)
        left = np.interp(idx, idx[valid], left[valid]).astype(np.float32)
        right = np.interp(idx, idx[valid], right[valid]).astype(np.float32)
    left = cv2.GaussianBlur(left.reshape(-1, 1), (1, 61), 16.0).ravel()
    right = cv2.GaussianBlur(right.reshape(-1, 1), (1, 61), 16.0).ravel()
    return left, right


def _warp_silhouette_row(
    pm: np.ndarray,
    src_l: np.ndarray,
    src_r: np.ndarray,
    dst_l: np.ndarray,
    dst_r: np.ndarray,
    grid_y: np.ndarray,
    grid_x: np.ndarray,
) -> np.ndarray:
    """Smoothly warps premultiplied RGBA horizontally per row from [src_l, src_r] into [dst_l, dst_r]."""
    sl = src_l[:, None]
    sr = src_r[:, None]
    dl = dst_l[:, None]
    dr = dst_r[:, None]
    dw = np.maximum(dr - dl, 8.0)
    sw = np.maximum(sr - sl, 8.0)
    u = np.clip((grid_x - dl) / dw, 0.0, 1.0)
    mx = np.where(
        grid_x < dl,
        grid_x - (dl - sl),
        np.where(grid_x > dr, grid_x - (dr - sr), sl + u * sw),
    ).astype(np.float32)
    return cv2.remap(
        pm,
        mx,
        grid_y,
        cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(0.0, 0.0, 0.0, 0.0),
    )


def _pm_to_flow_gray(pm: np.ndarray) -> np.ndarray:
    a = np.clip(pm[..., 3:4], 0.0, 1.0)
    rgb = np.where(a > 1e-3, pm[..., :3] / np.maximum(a, 1e-3), 0.0)
    comp = np.clip(rgb * a + np.array([232.0, 233.0, 238.0], dtype=np.float32) * (1.0 - a), 0, 255).astype(np.uint8)
    return cv2.cvtColor(comp, cv2.COLOR_RGB2GRAY)


def _smooth_turntable_flow(
    dis: cv2.DISOpticalFlow,
    g0: np.ndarray,
    g1: np.ndarray,
    max_x: float = 34.0,
) -> tuple[np.ndarray, np.ndarray]:
    """Computes horizontal-biased, FB-consistency-damped smooth turntable optical flow between silhouette-aligned views."""
    H, W = g0.shape
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)

    f01 = dis.calc(g0, g1, None)
    f10 = dis.calc(g1, g0, None)

    # Turntable yaw rotates around vertical axis -> damp vertical noise strongly
    f01[..., 1] *= 0.22
    f10[..., 1] *= 0.22
    f01 = cv2.GaussianBlur(f01, (25, 25), 7.5)
    f10 = cv2.GaussianBlur(f10, (25, 25), 7.5)
    f01[..., 0] = np.clip(f01[..., 0], -max_x, max_x)
    f10[..., 0] = np.clip(f10[..., 0], -max_x, max_x)
    f01[..., 1] = np.clip(f01[..., 1], -6.0, 6.0)
    f10[..., 1] = np.clip(f10[..., 1], -6.0, 6.0)

    # Forward-backward consistency confidence suppresses occlusion-edge ripping cleanly
    gx0 = np.clip(xx + f01[..., 0], 0.0, W - 1.0).astype(np.float32)
    gy0 = np.clip(yy + f01[..., 1], 0.0, H - 1.0).astype(np.float32)
    f10_w = cv2.remap(f10, gx0, gy0, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    err0 = np.hypot(f01[..., 0] + f10_w[..., 0], f01[..., 1] + f10_w[..., 1])
    conf0 = cv2.GaussianBlur(np.exp(-((err0 / 10.0) ** 2)).astype(np.float32), (17, 17), 5.0)

    gx1 = np.clip(xx + f10[..., 0], 0.0, W - 1.0).astype(np.float32)
    gy1 = np.clip(yy + f10[..., 1], 0.0, H - 1.0).astype(np.float32)
    f01_w = cv2.remap(f01, gx1, gy1, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    err1 = np.hypot(f10[..., 0] + f01_w[..., 0], f10[..., 1] + f01_w[..., 1])
    conf1 = cv2.GaussianBlur(np.exp(-((err1 / 10.0) ** 2)).astype(np.float32), (17, 17), 5.0)

    return f01 * conf0[..., None], f10 * conf1[..., None]


def _synthesize_48_frames(keyframes: list[tuple[float, np.ndarray]]) -> list[tuple[float, np.ndarray]]:
    """Interpolates 16 keyframes (22.5° step) into 48 crisp, zero-ghost frames (7.5° step) at 512x768.

    Each intermediate frame uses silhouette-anchored horizontal warping + FB-damped DIS residual flow
    on its dominant neighbor (100% crisp texture at +7.5° from A, and -7.5° from B) -> ZERO double-arm
    ghosting, ZERO polygon tearing, and silky geometric progression across every 360° sector including profiles!
    """
    cells: list[np.ndarray] = []
    for _, rgba in keyframes:
        small = np.array(
            Image.fromarray(rgba, mode="RGBA").resize((CELL_W, CELL_H), Image.Resampling.LANCZOS),
            dtype=np.uint8,
        )
        cells.append(_bleed_rgb_edges(small))

    premults = [_to_premult(c) for c in cells]
    silhouettes = [_silhouette_bounds(c[..., 3]) for c in cells]

    dis = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
    dis.setUseSpatialPropagation(True)
    dis.setFinestScale(2)
    dis.setPatchSize(12)
    dis.setPatchStride(4)

    yy, xx = np.mgrid[0:CELL_H, 0:CELL_W].astype(np.float32)
    n_kf = len(keyframes)
    frames_48: list[tuple[float, np.ndarray]] = []

    for i in range(n_kf):
        j = (i + 1) % n_kf
        deg0 = keyframes[i][0]
        deg1 = keyframes[j][0]
        frames_48.append((deg0, cells[i]))

        l0, r0 = silhouettes[i]
        l1, r1 = silhouettes[j]
        # Peak silhouette shift diagnoses steep profile occlusion transitions (e.g. 67.5° <-> 90° <-> 112.5°)
        sil_shift = float(max(np.percentile(np.abs(l1 - l0), 95), np.percentile(np.abs(r1 - r0), 95)))

        # Build two razor-sharp intermediate frames at +7.5° (t=1/3, dominant A) & +15.0° (t=2/3, dominant B)
        for t, offset, use_a in ((1.0 / 3.0, 7.5, True), (2.0 / 3.0, 15.0, False)):
            lt = l0 * (1.0 - t) + l1 * t
            rt = r0 * (1.0 - t) + r1 * t
            s0 = _warp_silhouette_row(premults[i], l0, r0, lt, rt, yy, xx)
            s1 = _warp_silhouette_row(premults[j], l1, r1, lt, rt, yy, xx)

            # Milder residual flow on steep profile jumps avoids any edge wobble while preserving smooth turn
            res_gain = 0.55 if sil_shift > 30.0 else 0.85
            g0 = _pm_to_flow_gray(s0)
            g1 = _pm_to_flow_gray(s1)
            f01, f10 = _smooth_turntable_flow(dis, g0, g1, max_x=28.0)

            if use_a:
                pm = _warp_fixed_point(s0, f01 * res_gain, t, xx, yy)
            else:
                pm = _warp_fixed_point(s1, f10 * res_gain, 1.0 - t, xx, yy)

            a = np.clip(pm[..., 3], 0.0, 1.0)
            rgb = np.where(a[..., None] > 1e-3, pm[..., :3] / np.maximum(pm[..., 3:4], 1e-3), 0.0)
            rgba_i = np.concatenate(
                [np.clip(rgb, 0, 255), np.clip(a * 255.0, 0, 255)[..., None]],
                axis=2,
            ).astype(np.uint8)
            rgba_i = _bleed_rgb_edges(rgba_i)
            frames_48.append(((deg0 + offset) % 360.0, rgba_i))

        print(f"  sil+flow [{deg0:05.1f} -> {deg1:05.1f}] sil_p95={sil_shift:.1f}px")

    return frames_48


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
        cv2.putText(bgr, f"{deg:.1f}d", (10, 26), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (255, 255, 255), 2, cv2.LINE_AA)
        grid[r * cell_h : (r + 1) * cell_h, c * cell_w : (c + 1) * cell_w] = bgr

    cv2.imwrite(str(out_path), grid, [cv2.IMWRITE_JPEG_QUALITY, 86])


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    BG_DIR.mkdir(parents=True, exist_ok=True)
    QA_DIR.mkdir(parents=True, exist_ok=True)

    # 1) Save crisp Retina-ready 1600x900 Floral Conservatory backdrop
    bg_im = Image.open(FLORAL_BG_SRC).convert("RGB").resize((1600, 900), Image.Resampling.LANCZOS)
    bg_im = bg_im.filter(ImageFilter.UnsharpMask(radius=1.0, percent=55, threshold=2))
    bg_path = BG_DIR / "floral_conservatory.jpg"
    bg_im.save(bg_path, quality=93, optimize=True)
    bg_rgb = np.array(bg_im, dtype=np.uint8)
    print(f"Saved conservatory background: {bg_path} ({bg_im.size})")

    # 2) Extract clean zero-outline RGBA & normalize all 16 real keyframes into 768x1152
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
        norm = _normalize_turnaround_view(rgba, deg)
        normalized_keyframes.append((deg, norm))

    # 3) Save full-res crisp 0° WebP master for Live2D front-facing Close-Up & Portrait mode
    front_rgba = normalized_keyframes[0][1]
    view_000_path = OUT_DIR / "view_000.webp"
    Image.fromarray(front_rgba, mode="RGBA").save(
        view_000_path, format="WEBP", quality=93, method=4, exact=True
    )
    print(f"Saved crisp 0° master: {view_000_path} ({view_000_path.stat().st_size / 1024:.1f} KB)")

    # 4) Synthesize 48 ultra-smooth frames (7.5° per frame!) via bidirectional DIS optical flow
    print("Synthesizing 48 frames (16 keyframes + 32 optical-flow intermediates)...")
    frames_48 = _synthesize_48_frames(normalized_keyframes)
    assert len(frames_48) == 48

    # 5) Pack into 3 lightweight 4x4 WebP atlases (2048x3072 each, exact=True preserves bled edge RGB!)
    atlas_urls: list[str] = []
    total_atlas_bytes = 0
    for a_idx in range(3):
        atlas = np.zeros((ATLAS_ROWS * CELL_H, ATLAS_COLS * CELL_W, 4), dtype=np.uint8)
        chunk = frames_48[a_idx * FRAMES_PER_ATLAS : (a_idx + 1) * FRAMES_PER_ATLAS]
        for slot, (_deg, cell) in enumerate(chunk):
            r, c = divmod(slot, ATLAS_COLS)
            atlas[r * CELL_H : (r + 1) * CELL_H, c * CELL_W : (c + 1) * CELL_W] = cell
        a_path = OUT_DIR / f"atlas_{a_idx}.webp"
        Image.fromarray(atlas, mode="RGBA").save(
            a_path, format="WEBP", quality=90, method=4, exact=True
        )
        sz = a_path.stat().st_size
        total_atlas_bytes += sz
        atlas_urls.append(f"/live2d/haerin_360/atlas_{a_idx}.webp?v={ASSET_VER}")
        print(f"Saved {a_path.name}: {sz / 1024:.1f} KB")
    print(f"Total 3-atlas payload: {total_atlas_bytes / (1024 * 1024):.2f} MB")

    # Quick roundtrip check that WebP exact=True preserved bled RGB in alpha=0 pixels near hair!
    decoded_a0 = np.array(Image.open(OUT_DIR / "atlas_0.webp").convert("RGBA"), dtype=np.uint8)
    cell0 = decoded_a0[:CELL_H, :CELL_W]
    zero_a_near_fg = (cell0[..., 3] == 0) & (
        cv2.dilate((cell0[..., 3] > 200).astype(np.uint8), np.ones((7, 7), np.uint8)) > 0
    )
    if np.any(zero_a_near_fg):
        mean_rgb = cell0[zero_a_near_fg][:, :3].mean(axis=0)
        print(f"WebP alpha=0 edge RGB check (near fg): mean=({mean_rgb[0]:.1f},{mean_rgb[1]:.1f},{mean_rgb[2]:.1f})")

    # 6) Delete legacy unused view_*.png files so Cloudflare doesn't upload stale assets
    for legacy_png in sorted(OUT_DIR.glob("view_*.png")):
        legacy_png.unlink()
        print(f"Removed legacy {legacy_png.name}")

    # 7) Calibrate front landmarks & depth map on view_000
    rig = _detect_landmarks_front(front_rgba)
    depth = _build_depth_map(front_rgba, rig)
    Image.fromarray(depth, mode="L").save(OUT_DIR / "depth_000.png", optimize=True)

    # Save square portrait thumbnail over conservatory backdrop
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
        "subtitle": "48-Frame 360° Interactive Live2D · Floral Conservatory",
        "accent": "#f472b6",
        "characterUrl": f"/live2d/haerin_360/view_000.webp?v={ASSET_VER}",
        "depthUrl": f"/live2d/haerin_360/depth_000.png?v={ASSET_VER}",
        "thumbUrl": f"/live2d/haerin_360/thumb.jpg?v={ASSET_VER}",
        "backgroundUrl": f"/live2d/bg/floral_conservatory.jpg?v={ASSET_VER}",
        "frameCount": 48,
        "atlasCols": ATLAS_COLS,
        "atlasRows": ATLAS_ROWS,
        "cellWidth": CELL_W,
        "cellHeight": CELL_H,
        "atlases": atlas_urls,
        "rig": rig,
    }
    (OUT_DIR / "rig.json").write_text(json.dumps(rig_json, indent=2), encoding="utf-8")

    # 8) Render compact diagnostic QA strips into /tmp/haerin48_qa/
    _save_grid_qa(normalized_keyframes, 4, 4, 240, 360, "dark", bg_rgb, QA_DIR / "keyframes_16_dark.jpg")
    _save_grid_qa(frames_48[0:7], 7, 1, 240, 360, "floral", bg_rgb, QA_DIR / "interp_0_to_45_strip.jpg")
    # Check mirrored 67.5° -> 90° -> 112.5° -> 135° region (frames 8..18, step 2 -> 60°, 75°, 90°, 105°, 120°, 135°)
    mid_check = [frames_48[k] for k in (9, 10, 11, 12, 13, 14, 15)]
    _save_grid_qa(mid_check, 7, 1, 240, 360, "floral", bg_rgb, QA_DIR / "interp_67_to_112_strip.jpg")
    mid_check_r = [frames_48[k] for k in (33, 34, 35, 36, 37, 38, 39)]
    _save_grid_qa(mid_check_r, 7, 1, 240, 360, "floral", bg_rgb, QA_DIR / "interp_247_to_292_strip.jpg")

    # 250%-zoomed bilinear edge check directly on decoded WebP atlas_0 cell 0!
    c0f = cell0.astype(np.float32)
    w_s = cv2.resize(c0f, (int(CELL_W * 0.73), int(CELL_H * 0.73)), interpolation=cv2.INTER_LINEAR)
    w_u = cv2.resize(w_s, (CELL_W, CELL_H), interpolation=cv2.INTER_LINEAR)
    crop = w_u[200:400, 95:245]
    al = crop[..., 3:4] / 255.0
    c_dark = np.clip(crop[..., :3] * al + np.array([18.0, 24.0, 46.0]) * (1.0 - al), 0, 255).astype(np.uint8)
    c_sky = np.clip(crop[..., :3] * al + np.array([210.0, 228.0, 248.0]) * (1.0 - al), 0, 255).astype(np.uint8)
    edge_zoom = np.hstack(
        [cv2.resize(c_dark, (360, 480), interpolation=cv2.INTER_NEAREST), cv2.resize(c_sky, (360, 480), interpolation=cv2.INTER_NEAREST)]
    )
    Image.fromarray(edge_zoom).save(QA_DIR / "edge_zoom_48.jpg", quality=92)

    print("Landmarks 000:", json.dumps(rig, indent=2))
    print("HAERIN_48_PIPELINE_DONE")


if __name__ == "__main__":
    main()
