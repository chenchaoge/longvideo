# -*- coding: utf-8 -*-
"""逐帧复刻的量和比（菜单启动，在用户工作目录里运行；只有 工程文件/开场核对.json 里有 replicate 的项目才用）
菜单 1 量原片：按 replicate 指的原片和范围，逐帧量颜色（调色板、分区平均色）、形状（边缘、大色块外接框）、亮度（整帧和分区平均）、动态（相邻帧的运动），
    存 工程文件/复刻测量/原片/（帧指标.json、曲线图、调色板图、摘要.txt）；再用原片模拟压缩噪声（按原片码率压一次、再按出片参数压一次）和原片逐帧比，差值最大值乘余量当达标线存 基线.json
菜单 2 量成片：对渲好的片段或成片用同一套量法，存 工程文件/复刻测量/<第X稿>/，曲线和原片画在一起
菜单 3 逐帧对比：原片 ↔ 成片按时间对齐，逐帧算四项差值和达标线比，列不达标的帧区间，差最大的帧出并排图到本稿 中间文件/replicate/，报告写顶层 第X稿复刻对比报告.md
菜单 4 导出原片帧：输入帧号或秒，放大后出 工程文件/复刻测量/原片帧/，拆解特效时放大看
标准见 references/规范/逐帧复刻标准.md，什么时候跑见 references/流程/逐帧复刻.md；解码、压片都限线程（load_check.py 的线程上限）"""
import json
import os
import re
import subprocess
import sys
import time
import traceback

import cv2
import numpy as np

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))   # scripts/：load_check.py 在那里
import load_check  # noqa: E402

WORK = os.getcwd()                                            # 用户工作目录（运行时所在目录）
ENG = os.path.join(WORK, '工程文件')
CHECK_FILE = os.path.join(ENG, '开场核对.json')                  # replicate 字段在这里：source 原片、range 范围、offset 在成片里的起点
MEASURE_DIR = os.path.join(ENG, '复刻测量')                       # 测量结果（各稿通用的放 原片/，随稿的放 第X稿/；第 9 步不清）
SRC_DIR = os.path.join(MEASURE_DIR, '原片')
FRAMES_DIR = os.path.join(MEASURE_DIR, '原片帧')                  # 菜单 4 导出的原片帧
SELF_STAGE1 = os.path.join(SRC_DIR, '自压_原码率.mp4')            # 定达标线用（定完就删）：原片按自己的码率再压一次（模拟原片自带的压缩噪声）
SELF_ENCODE = os.path.join(SRC_DIR, '自压.mp4')                   # 再按出片参数压一次（模拟成片的压缩噪声）；它和原片的差就是「做得一模一样也会有的差」
BUILD_DIR, OUT_SUBDIR = '中间文件', 'replicate'                   # 对比图放本稿 中间文件/replicate/（clean.mjs 认这个名字）
REPORT_NAME = '复刻对比报告.md'                                   # 顶层 第X稿复刻对比报告.md
KEEP_SECTION = '## 改动记录'                                      # 报告里这一节由 AI 追加，重写报告时保留
DRAFT_RE = re.compile(r'^第([一二三四五六七八九十]+)稿文件$')
CN_DIGIT = '零一二三四五六七八九'
ANALYSIS_W = 640                                              # 分析时两边都缩到这个宽度（高按原片比例算）
ASPECT_TOL = 0.02                                             # 原片和成片的宽高比相差超过它就报错（比例不同没法逐帧比）
GRID = 8                                                      # 分区数：8×8
FLOW_W = 320                                                  # 算运动（光流）时再缩到这个宽度，快
CANNY_LO, CANNY_HI = 60, 160                                  # 边缘检测阈值
PALETTE_K = 5                                                 # 调色板取几个主色
PALETTE_W = 64                                                # 取调色板时缩到这个宽度
CONTOUR_N = 6                                                 # 每帧记最大的几个色块外接框
X264_OUT = ['-c:v', 'libx264', '-preset', 'slow', '-tune', 'animation', '-crf', '23', '-pix_fmt', 'yuv420p', '-r', '30']   # 和 render.mjs 出片一样的编码参数（定达标线用）
BASE_MARGIN = 1.5                                             # 达标线 = 模拟压缩噪声的逐帧差最大值 × 这个余量（同样的噪声换一次实现最大值会有出入，留余量免得抓着一帧噪声改）
# 各项达标线的下限（模拟出的噪声接近 0 时用它，免得达标线为 0 谁都过不了）：颜色是 CIE76 色差的最小可觉差，亮度是 8 比特的 2 级，形状和动态是本工具定的
FLOOR = {'color': 2.3, 'shape': 0.03, 'luma': 2.0, 'motion': 0.25}
METRIC_NAMES = {'color': '颜色', 'shape': '形状', 'luma': '亮度', 'motion': '动态'}
METRIC_HOW = {'color': '每个像素的 Lab 色差（CIE76）取平均', 'shape': '边缘图的不重合度（1 − 两边边缘的交并比）',
              'luma': f'{GRID}×{GRID} 分区平均亮度差的最大值（0～255）', 'motion': '相邻帧运动向量的差，按分区取平均（分析尺寸的像素）'}
LUMA_JUMP = 12                                                # 摘要里：相邻帧整帧亮度差超过它算亮度突变
MOTION_ON = 0.3                                               # 摘要里：运动量超过它算在动
HEAT_MAX = 20.0                                               # 并排图的色差热图：色差到这个数就是最亮
MAX_SHEETS = 24                                               # 对比图最多出几张（差最大的优先）
ZOOM = 2                                                      # 菜单 4 导出原片帧放大倍数
CURVE_W, CURVE_H = 1400, 420                                  # 曲线图尺寸
COLOR_SRC, COLOR_OUT = (255, 255, 255), (0, 165, 255)        # 曲线图里原片白线、成片橙线（BGR）
END_MARK, ERR_MARK = '【结束】', '【出错】'
THREADS = {'n': 1}                                            # 开跑时按设备负载算出来填进去


def cn_to_int(s):
    """中文数字 1～99 → 整数（和 render.mjs 的 cnNum 对应）"""
    if '十' not in s:
        return CN_DIGIT.index(s)
    a, b = s.split('十')
    return (CN_DIGIT.index(a) if a else 1) * 10 + (CN_DIGIT.index(b) if b else 0)


def current_draft():
    """当前稿 = 有 project.json 的最大号稿目录，返回 (稿名如 第一稿文件, 目录)"""
    best = None
    for n in os.listdir(ENG) if os.path.isdir(ENG) else []:
        m = DRAFT_RE.match(n)
        if m and os.path.exists(os.path.join(ENG, n, 'project.json')):
            k = cn_to_int(m.group(1))
            if best is None or k > best[0]:
                best = (k, n)
    if best is None:
        raise FileNotFoundError('工程文件/ 里没有已初始化的稿（有 project.json 的 第X稿文件/）：先用 render.mjs 菜单 0 初始化')
    return best[1], os.path.join(ENG, best[1])


def load_json(path, what):
    if not os.path.exists(path):
        raise FileNotFoundError(f'找不到 {os.path.relpath(path, WORK)}：{what}')
    with open(path, encoding='utf-8') as fp:
        return json.load(fp)


def save_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as fp:
        json.dump(data, fp, ensure_ascii=False)


def write_img(path, img):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    cv2.imencode(os.path.splitext(path)[1], img)[1].tofile(path)   # 中文路径用 tofile 写


def replicate_cfg():
    """开场核对.json 的 replicate：原片路径（绝对）、范围 [起, 止]、offset、scope"""
    ck = load_json(CHECK_FILE, '第 1 步开场核对写的文件')
    rep = ck.get('replicate')
    if not isinstance(rep, dict) or not rep.get('source'):
        raise ValueError('开场核对.json 里没有 replicate（原片路径）：这条视频没有逐帧复刻的部分，不用这个工具；字段怎么填见 references/流程/开场核对.md')
    src = os.path.join(WORK, rep['source'])
    if not os.path.exists(src):
        raise FileNotFoundError(f"原片不存在：{rep['source']}（相对工作目录）")
    dur, fps, w, h = probe(src)
    rng = rep.get('range')
    a, b = (0.0, dur) if not rng else (float(rng[0]), float(rng[1]))
    if not (0 <= a < b <= dur + 1e-3):
        raise ValueError(f'replicate.range {rng} 不在原片时长 0～{dur:.3f} 秒内')
    b = min(b, dur)
    return {'src': src, 'rel': rep['source'], 'a': a, 'b': b, 'offset': float(rep.get('offset') or 0), 'scope': rep.get('scope') or '',
            'fps': fps, 'w': w, 'h': h, 'dur': dur}


def probe(src):
    """(时长秒, 帧率, 宽, 高)"""
    p = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate:format=duration',
                        '-of', 'json', src], capture_output=True, text=True, encoding='utf-8')
    if p.returncode != 0:
        raise RuntimeError(f'ffprobe 读不了 {os.path.relpath(src, WORK)}：{p.stderr.strip()}')
    d = json.loads(p.stdout)
    st = d['streams'][0]
    num, den = st['r_frame_rate'].split('/')
    return float(d['format']['duration']), float(num) / float(den), int(st['width']), int(st['height'])


def stream_bitrate(src, a, b):
    """原片 a～b 秒视频流的码率（bit/s）：把这一段的视频包大小累加，按时长算"""
    p = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'packet=pts_time,dts_time,size', '-of', 'json', src],
                       capture_output=True, text=True, encoding='utf-8')
    if p.returncode != 0:
        raise RuntimeError(f'ffprobe 读不了 {os.path.relpath(src, WORK)} 的包：{p.stderr.strip()}')
    total = 0
    for pk in json.loads(p.stdout).get('packets', []):
        t = pk.get('pts_time', pk.get('dts_time'))           # 有的包没有 pts，用 dts
        if t is not None and a <= float(t) < b:
            total += int(pk['size'])
    if total == 0:
        raise RuntimeError('读不到原片这一段的视频包，算不出码率：查 replicate.range')
    return total * 8 / (b - a)


def run_ffmpeg(args, what):
    """跑一条 ffmpeg（限线程、覆盖输出），出错带上原因"""
    p = subprocess.run(['ffmpeg', '-v', 'error', '-y', '-threads', str(THREADS['n']), *args], capture_output=True, text=True, encoding='utf-8', errors='replace')
    if p.returncode != 0:
        raise RuntimeError(f'{what}出错：{p.stderr.strip()}')


def analysis_size(w, h):
    """分析尺寸：宽固定 ANALYSIS_W，高按比例"""
    return ANALYSIS_W, max(2, int(round(ANALYSIS_W * h / w)))


def decode(src, start, dur, fps, w, h):
    """逐帧解码 src 从 start 起 dur 秒（None = 到结尾），按 fps 重采样、缩到 w×h，生成 BGR 帧"""
    cmd = ['ffmpeg', '-v', 'error', '-threads', str(THREADS['n']), '-ss', f'{start:.3f}', '-i', src]
    if dur is not None:
        cmd += ['-t', f'{dur:.3f}']
    cmd += ['-an', '-vf', f'fps={fps:.6f},scale={w}:{h}:flags=area', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-']
    size = w * h * 3
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=size * 4)
    try:
        while True:
            buf = proc.stdout.read(size)
            if len(buf) < size:
                break
            yield np.frombuffer(buf, np.uint8).reshape(h, w, 3)
        proc.stdout.close()
        err = proc.stderr.read().decode('utf-8', 'replace').strip()
        proc.wait()
        if proc.returncode != 0:
            raise RuntimeError(f'ffmpeg 解码 {os.path.relpath(src, WORK)} 出错：{err}')
    finally:
        if proc.poll() is None:                               # 没读完就不要了（如和更短的一路一起 zip）：悄悄结束进程
            proc.kill()
            proc.wait()


def single_frame(src, t, w, h):
    """取 src 在 t 秒的那一帧，缩到 w×h；取不到返回 None"""
    cmd = ['ffmpeg', '-v', 'error', '-threads', str(THREADS['n']), '-ss', f'{t:.3f}', '-i', src, '-frames:v', '1', '-an',
           '-vf', f'scale={w}:{h}:flags=area', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-']
    p = subprocess.run(cmd, capture_output=True)
    if p.returncode != 0 or len(p.stdout) < w * h * 3:
        return None
    return np.frombuffer(p.stdout[:w * h * 3], np.uint8).reshape(h, w, 3)


def counted(gen, box, key):
    """包一层数帧数：box[key] 是已出的帧数"""
    for x in gen:
        box[key] = box.get(key, 0) + 1
        yield x


def to_lab(bgr):
    """BGR → Lab 浮点（L 0～100，a、b ±128）"""
    lab = cv2.cvtColor(bgr, cv2.COLOR_BGR2LAB).astype(np.float32)
    lab[..., 0] *= 100.0 / 255.0
    lab[..., 1:] -= 128.0
    return lab


def edges_of(gray):
    """边缘图（0/255），膨胀一次让两边细微错位不算差"""
    e = cv2.Canny(cv2.GaussianBlur(gray, (3, 3), 0), CANNY_LO, CANNY_HI)
    return cv2.dilate(e, np.ones((3, 3), np.uint8))


def flow_grid(prev_gray, gray):
    """相邻帧的光流，按 GRID×GRID 分区取平均向量（分析尺寸的像素）；没有上一帧返回 None"""
    if prev_gray is None:
        return None
    scale = gray.shape[1] / FLOW_W
    fh = max(2, int(round(gray.shape[0] / scale)))
    a = cv2.resize(prev_gray, (FLOW_W, fh), interpolation=cv2.INTER_AREA)
    b = cv2.resize(gray, (FLOW_W, fh), interpolation=cv2.INTER_AREA)
    flow = cv2.calcOpticalFlowFarneback(a, b, None, 0.5, 3, 15, 3, 5, 1.2, 0) * scale
    return cv2.resize(flow, (GRID, GRID), interpolation=cv2.INTER_AREA)


def palette_of(bgr):
    """主色：缩小后 k-means，返回 [[#rrggbb, 占比], …]，按占比从大到小"""
    small = cv2.resize(bgr, (PALETTE_W, max(2, int(round(PALETTE_W * bgr.shape[0] / bgr.shape[1])))), interpolation=cv2.INTER_AREA)
    pts = small.reshape(-1, 3).astype(np.float32)
    crit = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 10, 1.0)
    _ret, labels, centers = cv2.kmeans(pts, PALETTE_K, None, crit, 2, cv2.KMEANS_PP_CENTERS)
    counts = np.bincount(labels.ravel(), minlength=PALETTE_K) / len(pts)
    order = np.argsort(-counts)
    return [['#%02x%02x%02x' % (int(centers[i][2]), int(centers[i][1]), int(centers[i][0])), round(float(counts[i]), 3)] for i in order]


def boxes_of(edges):
    """边缘围成的大色块外接框 [x, y, w, h]，按面积取最大的 CONTOUR_N 个"""
    closed = cv2.morphologyEx(edges, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
    cnts, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    rects = sorted((cv2.boundingRect(c) for c in cnts), key=lambda r: r[2] * r[3], reverse=True)
    return [list(map(int, r)) for r in rects[:CONTOUR_N]]


def measure(frames, fps, t0, label):
    """逐帧量四样，返回每帧一条记录的列表（f 帧号、t 秒）"""
    recs, prev_gray, last_print = [], None, time.time()
    for k, bgr in enumerate(frames):
        gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
        lab = to_lab(bgr)
        cell_lab = cv2.resize(lab, (GRID, GRID), interpolation=cv2.INTER_AREA)   # 分区平均色（Lab）
        cell_luma = cv2.resize(gray, (GRID, GRID), interpolation=cv2.INTER_AREA).astype(np.float32)
        edges = edges_of(gray)
        fl = flow_grid(prev_gray, gray)
        recs.append({'f': k, 't': round(t0 + k / fps, 4), 'luma': round(float(gray.mean()), 2), 'luma_grid': [round(float(v), 1) for v in cell_luma.ravel()],
                     'lab_grid': [[round(float(v), 1) for v in c] for c in cell_lab.reshape(-1, 3)], 'palette': palette_of(bgr),
                     'edge_density': round(float((edges > 0).mean()), 4), 'boxes': boxes_of(edges),
                     'motion': 0.0 if fl is None else round(float(np.linalg.norm(fl, axis=2).mean()), 3),
                     'flow_grid': None if fl is None else [[round(float(v), 2) for v in c] for c in fl.reshape(-1, 2)]})
        prev_gray = gray
        if time.time() - last_print > 10:
            print(f'  {label} 已量 {k + 1} 帧')
            last_print = time.time()
    return recs


def diff_frames(pairs):
    """逐帧算四项差值：pairs 生成 (帧A, 帧B)，返回 [{f, color, shape, luma, motion}]"""
    out, pa, pb = [], None, None
    for k, (a, b) in enumerate(pairs):
        ga, gb = cv2.cvtColor(a, cv2.COLOR_BGR2GRAY), cv2.cvtColor(b, cv2.COLOR_BGR2GRAY)
        de = np.linalg.norm(to_lab(a) - to_lab(b), axis=2)
        ea, eb = edges_of(ga) > 0, edges_of(gb) > 0
        union = np.logical_or(ea, eb).sum()
        shape = 0.0 if union == 0 else 1.0 - np.logical_and(ea, eb).sum() / union
        la = cv2.resize(ga, (GRID, GRID), interpolation=cv2.INTER_AREA).astype(np.float32)
        lb = cv2.resize(gb, (GRID, GRID), interpolation=cv2.INTER_AREA).astype(np.float32)
        fa, fb = flow_grid(pa, ga), flow_grid(pb, gb)
        motion = 0.0 if fa is None else float(np.linalg.norm(fa - fb, axis=2).mean())
        out.append({'f': k, 'color': round(float(de.mean()), 3), 'shape': round(float(shape), 4), 'luma': round(float(np.abs(la - lb).max()), 2),
                    'motion': round(motion, 3)})
        pa, pb = ga, gb
    return out


def heat_image(a, b, header):
    """并排图：左原片、中成片、右色差热图（越亮差越大），上方一条写数字"""
    de = np.linalg.norm(to_lab(a) - to_lab(b), axis=2)
    heat = cv2.applyColorMap(np.clip(de / HEAT_MAX * 255, 0, 255).astype(np.uint8), cv2.COLORMAP_INFERNO)
    h, w = a.shape[:2]
    cap = 40
    sheet = np.zeros((h + cap, w * 3, 3), np.uint8)
    sheet[cap:, :w], sheet[cap:, w:2 * w], sheet[cap:, 2 * w:] = a, b, heat
    cv2.putText(sheet, header, (10, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.75, (0, 255, 255), 2)
    for x in (w, 2 * w):
        cv2.line(sheet, (x, cap), (x, cap + h), (80, 80, 80), 2)
    return sheet


def curve_image(series, fps, title):
    """曲线图：series = [(值列表, 颜色)]，横轴帧号（每秒一格），纵轴自动；只画数字和线"""
    img = np.zeros((CURVE_H, CURVE_W, 3), np.uint8)
    left, right, top, bottom = 70, CURVE_W - 20, 40, CURVE_H - 50
    n = max(len(s[0]) for s in series)
    vmax = max(max(s[0]) if s[0] else 0 for s in series) or 1.0
    cv2.putText(img, title, (left, 26), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (200, 200, 200), 1)
    cv2.rectangle(img, (left, top), (right, bottom), (90, 90, 90), 1)
    step = max(1, int(round(fps)))                            # 每秒一条竖线
    for f in range(0, n, step):
        x = int(left + (right - left) * f / max(1, n - 1))
        cv2.line(img, (x, top), (x, bottom), (50, 50, 50), 1)
        cv2.putText(img, str(f), (x - 10, bottom + 20), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (160, 160, 160), 1)
    for frac in (0, 0.5, 1):
        y = int(bottom - (bottom - top) * frac)
        cv2.putText(img, f'{vmax * frac:.1f}', (6, y + 5), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (160, 160, 160), 1)
    for vals, color in series:
        pts = [(int(left + (right - left) * i / max(1, n - 1)), int(bottom - (bottom - top) * v / vmax)) for i, v in enumerate(vals)]
        if len(pts) > 1:
            cv2.polylines(img, [np.array(pts, np.int32)], False, color, 1, cv2.LINE_AA)
    return img


def palette_image(recs, fps):
    """调色板图：每秒一列，列里按占比从上到下摆主色"""
    cols = recs[::max(1, int(round(fps)))]
    cw, ch = 24, 200
    img = np.zeros((ch + 30, max(1, len(cols)) * cw, 3), np.uint8)
    for i, r in enumerate(cols):
        y = 0
        for hexc, wgt in r['palette']:
            hgt = int(round(ch * wgt))
            bgr = tuple(int(hexc[j:j + 2], 16) for j in (5, 3, 1))
            cv2.rectangle(img, (i * cw, y), ((i + 1) * cw - 1, min(ch, y + hgt)), bgr, -1)
            y += hgt
        if i % 5 == 0:
            cv2.putText(img, str(r['f']), (i * cw, ch + 20), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (200, 200, 200), 1)
    return img


def runs(flags):
    """连续为真的区间 [(起, 止)]（帧下标，含止）"""
    out, start = [], None
    for i, v in enumerate(flags):
        if v and start is None:
            start = i
        if not v and start is not None:
            out.append((start, i - 1))
            start = None
    if start is not None:
        out.append((start, len(flags) - 1))
    return out


def summary_text(recs, cfg):
    """摘要：原片信息、亮度突变帧、运动起止、每秒主色"""
    lines = [f"原片：{cfg['rel']}  范围 {cfg['a']:.3f}～{cfg['b']:.3f} 秒  帧率 {cfg['fps']:.3f}  共 {len(recs)} 帧  分辨率 {cfg['w']}×{cfg['h']}",
             f"帧号从 0 起，第 k 帧 = 原片 {cfg['a']:.3f} + k/{cfg['fps']:.3f} 秒；在成片里从 {cfg['offset']:.3f} 秒开始", '']
    jumps = [(r['f'], recs[i - 1]['luma'], r['luma']) for i, r in enumerate(recs) if i and abs(r['luma'] - recs[i - 1]['luma']) > LUMA_JUMP]
    lines.append(f'亮度突变（相邻帧整帧亮度差超过 {LUMA_JUMP}）：' + ('、'.join(f'第 {f} 帧 {a:.0f}→{b:.0f}' for f, a, b in jumps) or '无'))
    moving = runs([r['motion'] > MOTION_ON for r in recs])
    lines.append(f'在动的帧段（运动量超过 {MOTION_ON} 像素）：' + ('、'.join(f'第 {a}～{b} 帧' for a, b in moving) or '无'))
    lines.append('')
    lines.append('每秒的主色（占比从大到小）：')
    for r in recs[::max(1, int(round(cfg['fps'])))]:
        lines.append(f"  第 {r['f']} 帧（{r['t']:.2f} 秒）：" + '  '.join(f'{c} {w:.0%}' for c, w in r['palette']))
    lines.append('')
    lines.append('文件：帧指标.json（每帧的分区亮度、分区平均色 Lab、调色板、边缘密度、色块外接框、分区运动向量）、曲线_亮度.png、曲线_运动.png、调色板.png、基线.json（达标线）')
    return '\n'.join(lines) + '\n'


def set_threads(job):
    """按设备负载定线程数（重活前查一次，10 秒）"""
    print(f'查设备负载（{load_check.SAMPLE_SEC} 秒）……')
    d = load_check.sample()
    THREADS['n'] = load_check.thread_budget(d['cores'], d['cpu'])
    cv2.setNumThreads(THREADS['n'])
    print(f"线程上限：{THREADS['n']}（CPU 现在 {d['cpu']:.0f}%，{job}）")


def measure_source():
    """菜单 1：量原片 + 定达标线"""
    cfg = replicate_cfg()
    set_threads('量原片、压一遍原片')
    w, h = analysis_size(cfg['w'], cfg['h'])
    dur = cfg['b'] - cfg['a']
    print(f"原片 {cfg['rel']}：{cfg['a']:.3f}～{cfg['b']:.3f} 秒，帧率 {cfg['fps']:.3f}，分析尺寸 {w}×{h}")
    recs = measure(decode(cfg['src'], cfg['a'], dur, cfg['fps'], w, h), cfg['fps'], cfg['a'], '原片')
    if not recs:
        raise RuntimeError('原片这一段没解出帧：查 replicate.range 和原片文件')
    os.makedirs(SRC_DIR, exist_ok=True)
    save_json(os.path.join(SRC_DIR, '帧指标.json'), {'source': cfg['rel'], 'range': [cfg['a'], cfg['b']], 'fps': cfg['fps'], 'size': [w, h],
                                                      'orig_size': [cfg['w'], cfg['h']], 'frames': recs})
    write_img(os.path.join(SRC_DIR, '曲线_亮度.png'), curve_image([([r['luma'] for r in recs], COLOR_SRC)], cfg['fps'], 'luma (src)'))
    write_img(os.path.join(SRC_DIR, '曲线_运动.png'), curve_image([([r['motion'] for r in recs], COLOR_SRC)], cfg['fps'], 'motion px (src)'))
    write_img(os.path.join(SRC_DIR, '调色板.png'), palette_image(recs, cfg['fps']))
    with open(os.path.join(SRC_DIR, '摘要.txt'), 'w', encoding='utf-8') as fp:
        fp.write(summary_text(recs, cfg))
    print(f'量了 {len(recs)} 帧 → {os.path.relpath(SRC_DIR, WORK)}/（帧指标.json、曲线_亮度.png、曲线_运动.png、调色板.png、摘要.txt）')
    br = stream_bitrate(cfg['src'], cfg['a'], cfg['b'])
    print(f'模拟压缩噪声定达标线：原片先按自己的码率（{br / 1000:.0f} kbps）压一次，再按出片参数压一次，和原片逐帧比……')
    run_ffmpeg(['-ss', f"{cfg['a']:.3f}", '-i', cfg['src'], '-t', f'{dur:.3f}', '-an', '-c:v', 'libx264', '-preset', 'slow', '-b:v', str(int(br)),
                '-pix_fmt', 'yuv420p', SELF_STAGE1], '按原码率压原片')
    run_ffmpeg(['-i', SELF_STAGE1, '-an', *X264_OUT, SELF_ENCODE], '按出片参数压')
    diffs = diff_frames(zip(decode(cfg['src'], cfg['a'], dur, cfg['fps'], w, h), decode(SELF_ENCODE, 0, dur, cfg['fps'], w, h)))
    if not diffs:
        raise RuntimeError('模拟压缩后没解出帧，定不了达标线')
    base = {'margin': BASE_MARGIN, 'frames': len(diffs), 'bitrate': int(br), 'threshold': {}, 'self_max': {}, 'floor': FLOOR, 'how': METRIC_HOW,
            'x264': ' '.join(X264_OUT)}
    for m in METRIC_NAMES:
        mx = max(d[m] for d in diffs)
        base['self_max'][m] = round(mx, 4)
        base['threshold'][m] = round(max(mx * BASE_MARGIN, FLOOR[m]), 4)
    save_json(os.path.join(SRC_DIR, '基线.json'), base)
    print(f'达标线（成片和原片的差不能超过它 = 模拟压缩噪声的逐帧差最大值 × {BASE_MARGIN}，不低于下限）：')
    for m, name in METRIC_NAMES.items():
        print(f"  {name}：{base['threshold'][m]}（噪声最大 {base['self_max'][m]}，下限 {FLOOR[m]}）  {METRIC_HOW[m]}")
    for tmp in (SELF_STAGE1, SELF_ENCODE):                    # 模拟压缩的两条片只为定达标线，定完就删
        if os.path.exists(tmp):
            os.remove(tmp)
    print(f"→ {os.path.relpath(os.path.join(SRC_DIR, '基线.json'), WORK)}；先读 摘要.txt 和两张曲线图，再写拆解表（references/流程/逐帧复刻.md）")


def out_file_info(rel, cfg):
    """成片文件：返回 (绝对路径, 文件里对应原片起点的秒数)；片段_<起>_<止>.mp4 按名字知道它从成片第几秒开始"""
    f = os.path.join(WORK, rel)
    if not os.path.exists(f):
        raise FileNotFoundError(f'成片文件不存在：{rel}（相对工作目录）')
    m = re.match(r'^片段_([\d.]+)_([\d.]+)\.mp4$', os.path.basename(f))
    seg_start = float(m.group(1)) if m else 0.0
    start = cfg['offset'] - seg_start                         # 原片范围的起点在这个文件里的秒数
    if start < -1e-3:
        raise ValueError(f"这个文件从成片 {seg_start} 秒开始，复刻段在成片里 {cfg['offset']} 秒开始，文件里没有复刻段的开头：渲含 {cfg['offset']} 秒起的片段")
    return f, max(0.0, start)


def latest_out(draft_dir):
    """菜单 2 最近量过的成片文件（相对路径），没有返回 None"""
    p = os.path.join(MEASURE_DIR, os.path.basename(draft_dir), '最近成片.txt')
    return open(p, encoding='utf-8').read().strip() if os.path.exists(p) else None


def measure_output():
    """菜单 2：量成片，曲线和原片画在一起"""
    cfg = replicate_cfg()
    src_rec = load_json(os.path.join(SRC_DIR, '帧指标.json'), '先跑菜单 1 量原片')
    draft_name, draft_dir = current_draft()
    rel = input('成片文件（相对工作目录，如 工程文件/第一稿文件/中间文件/片段_0_30.mp4 或 顶层成片）: ').strip().replace('\\', '/')
    if not rel:
        raise ValueError('要输入成片文件')
    f, start = out_file_info(rel, cfg)
    set_threads('量成片')
    _dur, _fps, ow, oh = probe(f)
    if abs(ow / oh - cfg['w'] / cfg['h']) > ASPECT_TOL:
        raise ValueError(f"成片比例 {ow}×{oh} 和原片 {cfg['w']}×{cfg['h']} 不同，没法逐帧比：复刻范围内的画面要和原片同比例")
    w, h = src_rec['size']
    recs = measure(decode(f, start, cfg['b'] - cfg['a'], cfg['fps'], w, h), cfg['fps'], cfg['offset'], '成片')
    if not recs:
        raise RuntimeError('成片这一段没解出帧：查文件和 replicate.offset')
    out_dir = os.path.join(MEASURE_DIR, draft_name)
    stem = os.path.splitext(os.path.basename(f))[0]
    save_json(os.path.join(out_dir, f'成片指标_{stem}.json'), {'file': rel, 'start_in_file': start, 'fps': cfg['fps'], 'size': [w, h], 'frames': recs})
    src = src_rec['frames']
    write_img(os.path.join(out_dir, f'曲线_亮度_{stem}.png'), curve_image([([r['luma'] for r in src], COLOR_SRC), ([r['luma'] for r in recs], COLOR_OUT)], cfg['fps'], 'luma  src=white  out=orange'))
    write_img(os.path.join(out_dir, f'曲线_运动_{stem}.png'), curve_image([([r['motion'] for r in src], COLOR_SRC), ([r['motion'] for r in recs], COLOR_OUT)], cfg['fps'], 'motion px  src=white  out=orange'))
    os.makedirs(out_dir, exist_ok=True)
    with open(os.path.join(out_dir, '最近成片.txt'), 'w', encoding='utf-8') as fp:
        fp.write(rel)
    print(f'量了 {len(recs)} 帧（原片 {len(src)} 帧{"" if len(recs) == len(src) else "，帧数不一样：成片这一段比原片短或长"}）→ {os.path.relpath(out_dir, WORK)}/：成片指标_{stem}.json、曲线_亮度_{stem}.png、曲线_运动_{stem}.png（原片白线、成片橙线）')
    print('下一步：菜单 3 逐帧对比')


def compare():
    """菜单 3：原片 ↔ 成片逐帧对比，出并排图和报告"""
    cfg = replicate_cfg()
    base = load_json(os.path.join(SRC_DIR, '基线.json'), '先跑菜单 1 量原片（它顺便定达标线）')
    draft_name, draft_dir = current_draft()
    last = latest_out(draft_dir)
    rel = input(f"成片文件（相对工作目录；回车 = 菜单 2 最近量的 {last or '（还没有）'}）: ").strip().replace('\\', '/') or last
    if not rel:
        raise ValueError('要输入成片文件，或先跑菜单 2')
    f, start = out_file_info(rel, cfg)
    set_threads('逐帧对比')
    _dur, _fps, ow, oh = probe(f)
    if abs(ow / oh - cfg['w'] / cfg['h']) > ASPECT_TOL:
        raise ValueError(f"成片比例 {ow}×{oh} 和原片 {cfg['w']}×{cfg['h']} 不同，没法逐帧比")
    w, h = analysis_size(cfg['w'], cfg['h'])
    dur = cfg['b'] - cfg['a']
    cnt = {}                                                  # 两路各解出多少帧（流式比，不把整段帧留在内存里）
    diffs = diff_frames(zip(counted(decode(cfg['src'], cfg['a'], dur, cfg['fps'], w, h), cnt, 'src'),
                            counted(decode(f, start, dur, cfg['fps'], w, h), cnt, 'out')))
    n = len(diffs)
    if n == 0:
        raise RuntimeError('没解出可比的帧：查成片文件和 replicate 的 range、offset')
    n_src, n_out = cnt.get('src', 0), cnt.get('out', 0)
    th = base['threshold']
    bad = {m: [d[m] > th[m] for d in diffs] for m in METRIC_NAMES}
    sheet_dir = os.path.join(draft_dir, BUILD_DIR, OUT_SUBDIR)
    os.makedirs(sheet_dir, exist_ok=True)
    for old in os.listdir(sheet_dir):
        if old.startswith('对比_') and old.endswith('.png'):
            os.remove(os.path.join(sheet_dir, old))       # 上次的对比图清掉，只留这次的
    worst = []                                              # 每个不达标区间差最大的帧 (超出倍数, 帧号, 项)
    ranges = {}
    for m in METRIC_NAMES:
        ranges[m] = []
        for a, b in runs(bad[m]):
            k = max(range(a, b + 1), key=lambda i: diffs[i][m])
            ranges[m].append({'a': a, 'b': b, 'worst': k, 'max': diffs[k][m]})
            worst.append((diffs[k][m] / th[m], k, m))
    chosen = []                                             # 要出图的帧号：差超出达标线倍数最大的优先，最多 MAX_SHEETS 个
    for _ratio, k, _m in sorted(worst, reverse=True):
        if k not in chosen:
            chosen.append(k)
        if len(chosen) >= MAX_SHEETS:
            break
    sheets = {}
    if chosen:                                              # 再解一遍，只在要出图的帧停下来拼并排图
        want = set(chosen)
        for k, (a, b) in enumerate(zip(decode(cfg['src'], cfg['a'], dur, cfg['fps'], w, h), decode(f, start, dur, cfg['fps'], w, h))):
            if k not in want:
                continue
            d = diffs[k]
            t_src, t_out = cfg['a'] + k / cfg['fps'], cfg['offset'] + k / cfg['fps']
            header = f"f={k} src={t_src:.2f}s out={t_out:.2f}s dE={d['color']:.2f} shape={d['shape']:.3f} luma={d['luma']:.1f} motion={d['motion']:.2f}"
            name = f'对比_f{k:06d}.png'
            write_img(os.path.join(sheet_dir, name), heat_image(a, b, header))
            sheets[k] = name
            if len(sheets) == len(want):
                break
    report = os.path.join(WORK, f"{draft_name.replace('文件', '')}{REPORT_NAME}")
    keep = ''
    if os.path.exists(report):
        old = open(report, encoding='utf-8').read()
        i = old.find(KEEP_SECTION)
        keep = old[i:].rstrip() + '\n' if i >= 0 else ''
    save_json(os.path.join(MEASURE_DIR, draft_name, f"对比_{os.path.splitext(os.path.basename(f))[0]}.json"),
              {'file': rel, 'frames': n, 'threshold': th, 'diffs': diffs, 'ranges': ranges})
    lines = [f"# {draft_name.replace('文件', '')} 复刻对比报告（工具生成，每次对比整份重写，只保留「{KEEP_SECTION[3:]}」一节）", '',
             f"- 原片：{cfg['rel']}  范围 {cfg['a']:.3f}～{cfg['b']:.3f} 秒（{cfg['scope'] or '范围原话没填'}）；成片：{rel}，复刻段在成片里从 {cfg['offset']:.3f} 秒开始",
             f"- 比了 {n} 帧（原片 {n_src} 帧、成片这一段 {n_out} 帧{'' if n_src == n_out else '，帧数不一样，多出的没比'}），按原片帧率 {cfg['fps']:.3f} 对齐，第 k 帧 = 原片 {cfg['a']:.3f} + k/帧率 秒 = 成片 {cfg['offset']:.3f} + k/帧率 秒",
             f"- 达标线（用原片模拟「做得一模一样也会有的差」：按自己的码率压一次、再按出片参数压一次，和原片逐帧比，每项差值的最大值 × {base['margin']}，不低于下限）："
             + '，'.join(f"{METRIC_NAMES[m]} {th[m]}（噪声最大 {base['self_max'][m]}）" for m in METRIC_NAMES),
             '- 四项怎么算：' + '；'.join(f'{METRIC_NAMES[m]} = {METRIC_HOW[m]}' for m in METRIC_NAMES), '', '## 结论', '']
    verdict = []
    all_ok = True
    for m, name in METRIC_NAMES.items():
        over = sum(bad[m])
        mx = max(diffs, key=lambda d: d[m])
        ok = over == 0
        all_ok = all_ok and ok
        verdict.append(f"- {name}：{'达标' if ok else '不达标'}，{over}/{n} 帧超过达标线 {th[m]}；最大 {mx[m]}（第 {mx['f']} 帧）")
    verdict.append(f"- 总结论：{'四项都达标' if all_ok else '有不达标的项，按下面的帧区间改，改完重渲、重跑菜单 2 和 3'}")
    lines += verdict + ['', '## 不达标的帧区间', '']
    any_range = False
    for m, name in METRIC_NAMES.items():
        for r in ranges[m]:
            any_range = True
            ta, tb = cfg['offset'] + r['a'] / cfg['fps'], cfg['offset'] + r['b'] / cfg['fps']
            sa, sb = cfg['a'] + r['a'] / cfg['fps'], cfg['a'] + r['b'] / cfg['fps']
            where = (f"第 {r['a']} 帧（成片 {ta:.2f} 秒，原片 {sa:.2f} 秒）" if r['a'] == r['b'] else
                     f"第 {r['a']}～{r['b']} 帧（成片 {ta:.2f}～{tb:.2f} 秒，原片 {sa:.2f}～{sb:.2f} 秒）")
            img = sheets.get(r['worst'])
            lines.append(f"- {name}：{where}，最大 {r['max']} 在第 {r['worst']} 帧" + (f"，看 {BUILD_DIR}/{OUT_SUBDIR}/{img}" if img else ''))
    if not any_range:
        lines.append('- 无')
    lines += ['', '## 对比图怎么看', '',
              f"- 在本稿 `{BUILD_DIR}/{OUT_SUBDIR}/`，每个不达标区间差最大的那帧一张（最多 {MAX_SHEETS} 张，差大的优先）：左原片、中成片、右颜色差热图（越亮差越大，色差 {HEAT_MAX:.0f} 以上最亮）",
              '- 图上方的数字：f 帧号，src 原片秒，out 成片秒，dE 颜色差，shape 形状差，luma 亮度差，motion 动态差', '',
              keep or f'{KEEP_SECTION}\n\n- （AI 每轮改完在这里追加：改了什么、哪一项从多少变成多少；工具重写报告时保留这一节）\n']
    with open(report, 'w', encoding='utf-8') as fp:
        fp.write('\n'.join(lines))
    print('\n'.join(verdict))
    print(f'报告：{os.path.relpath(report, WORK)}；对比图 {len(sheets)} 张在 {os.path.relpath(sheet_dir, WORK)}/')


def export_frames():
    """菜单 4：导出原片的某几帧（放大 ZOOM 倍）"""
    cfg = replicate_cfg()
    raw = input('帧号或秒（逗号分隔，带 s 的算原片秒，如 120,4.5s）: ').strip()
    if not raw:
        raise ValueError('要输入帧号或秒')
    frames = []
    for tok in re.split(r'[,，\s]+', raw):
        if not tok:
            continue
        frames.append(int(round((float(tok[:-1]) - cfg['a']) * cfg['fps'])) if tok.endswith('s') else int(tok))
    THREADS['n'] = 2                                          # 只取几帧，不用查负载
    os.makedirs(FRAMES_DIR, exist_ok=True)
    for k in frames:
        t = cfg['a'] + k / cfg['fps']
        if not (0 <= k and t < cfg['b']):
            print(f'第 {k} 帧不在范围内，跳过')
            continue
        got = single_frame(cfg['src'], t, cfg['w'], cfg['h'])
        if got is None:
            print(f'第 {k} 帧没解出来，跳过')
            continue
        big = cv2.resize(got, None, fx=ZOOM, fy=ZOOM, interpolation=cv2.INTER_CUBIC)
        out = os.path.join(FRAMES_DIR, f'f_{k:06d}.png')
        write_img(out, big)
        print(f'第 {k} 帧（原片 {t:.3f} 秒）→ {os.path.relpath(out, WORK)}（放大 {ZOOM} 倍）')


def main():
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')   # Windows 默认按 GBK 输出，AI 平台按 UTF-8 读会乱码
    print(f'''==== 逐帧复刻的量和比（工作目录：{WORK}）====
1. 量原片（按开场核对.json 的 replicate：逐帧量颜色、形状、亮度、动态 → 工程文件/复刻测量/原片/；再用原片模拟压缩噪声，定达标线 基线.json）
2. 量成片（输入渲好的片段或成片，同一套量法 → 工程文件/复刻测量/<第X稿>/，曲线和原片画在一起）
3. 逐帧对比（原片 ↔ 成片按时间对齐，四项差值对达标线，列不达标帧区间，并排图放本稿 {BUILD_DIR}/{OUT_SUBDIR}/，报告写顶层 第X稿{REPORT_NAME}）
4. 导出原片帧（输入帧号或秒，放大 {ZOOM} 倍 → 工程文件/复刻测量/原片帧/，拆解特效时放大看）''')
    ch = input('请选择: ').strip()
    if ch == '1':
        measure_source()
    elif ch == '2':
        measure_output()
    elif ch == '3':
        compare()
    elif ch == '4':
        export_frames()
    else:
        raise ValueError('编号无效')
    print(END_MARK)


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        traceback.print_exc()
        print(f'{ERR_MARK}{e}')
