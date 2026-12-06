# -*- coding: utf-8 -*-
"""素材打码（菜单启动，在用户工作目录里运行）：录屏整段打一次码出母带，之后片段、定格帧都从母带来，不再一帧帧认字
菜单 1 出母带：按 工程文件/打码配置.json 列的录屏，隔 STEP 秒取一帧，画面变了才认字（没变的沿用上一帧的框），按名单算要遮的框，
    整段打码出 工程文件/打码母带/<录屏名>.mp4（时间和原录屏一致，没做的段是黑的）和 .json（每个时刻遮了哪几块）；做过的跳过，配置或名单改了重做
菜单 2 只重新打码：名单或配置改了，认字结果不变，重算框、重出母带
菜单 3 定格帧：配置里「定格帧」列的时刻，从录屏原帧取、按母带的框打码、放大锐化，出 工程文件/定格帧/<键名>.jpg（推近时字才清楚）
菜单 4 查漏：列出认出来的带英文、@、长数字的字，遮了的和没遮的分开，给补名单用
名单在 工程文件/打码名单.json（遮什么的规矩见 references/规范/动画制作原则.md「视频里不能出现的内容」），两份文件的样例在 skill 的 assets/
认字、ffmpeg 都限线程：按 load_check.py 的线程上限来，不把 CPU 吃满；中间产物（样本帧、认字结果、预览、总览）在 工程文件/临时文件/打码/，第 9 步会清掉"""
import bisect
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import traceback

import cv2
import numpy as np
import onnxruntime as ort

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))   # scripts/：load_check.py 在那里
import load_check  # noqa: E402
from mask_rules import NAMES_KEYS, find_spans, rects_of  # noqa: E402

THREAD_LIMIT = {'n': 1}                                       # 认字用几个线程：开跑时按设备负载算出来填进去（load_check.thread_budget）
_ORIG_OPT = ort.SessionOptions


class _SessOpt(_ORIG_OPT):
    """认字库建会话时拿到的是这个：线程数按 THREAD_LIMIT 来，不然一跑就吃满全部核心"""

    def __init__(self):
        super().__init__()
        self.intra_op_num_threads = THREAD_LIMIT['n']
        self.inter_op_num_threads = 1


ort.SessionOptions = _SessOpt
from rapidocr_onnxruntime import RapidOCR  # noqa: E402  要在换掉 SessionOptions 之后再导入

WORK = os.getcwd()                                            # 用户工作目录（运行时所在目录）
ENG = os.path.join(WORK, '工程文件')
CONFIG = os.path.join(ENG, '打码配置.json')                      # 每条录屏的裁切、固定遮挡、分段遮挡、只做哪几段；定格帧清单
NAMES = os.path.join(ENG, '打码名单.json')                       # 要遮的名单和白名单（用户数据）
OUT_DIR = os.path.join(ENG, '打码母带')                          # 母带 mp4 和 json（重新出片要靠它，不算中间文件）
FREEZE_DIR = os.path.join(ENG, '定格帧')                        # 放大后的定格帧（给画面用）
TMP = os.path.join(ENG, '临时文件', '打码')                       # 样本帧、认字结果、预览、总览（第 9 步清掉）
STEP = 0.5                                                    # 隔几秒取一帧认字
UPSCALE = 2.0                                                 # 认字前放大倍数（录屏里的小字只有十几像素高，放大了认得准）
PAD = 2                                                       # 矩形四周多遮几像素
DIFF_T = 1.5                                                  # 相邻样本的灰度平均差（0～255）超过它算画面变了，要重新认字
MAX_GAP = 8.0                                                 # 画面一直没变也至少隔这么多秒认一次（防慢慢淡入的字漏掉）
CELL = 7                                                      # 马赛克格子大小（像素）
CRF = 14                                                      # 母带画质（越小越清楚；母带还要被推近，给高一点）
ZOOM, JPG_Q = 3, 95                                           # 定格帧放大倍数、JPG 质量
SHEET_COLS, SHEET_ROWS, SHEET_W = 4, 4, 480                   # 总览图每行几张、每张几行、每张多宽
THREADS = None                                                # 写死线程数就填数字；None = 开跑时按设备负载算
END_MARK, ERR_MARK = '【结束】', '【出错】'


def read_img(path):
    return cv2.imdecode(np.fromfile(path, np.uint8), cv2.IMREAD_COLOR)


def write_img(path, img, q=88):
    ext = os.path.splitext(path)[1]
    cv2.imencode(ext, img, [cv2.IMWRITE_JPEG_QUALITY, q] if ext == '.jpg' else [])[1].tofile(path)


def sha(*parts):
    return hashlib.sha1('|'.join(json.dumps(p, ensure_ascii=False, sort_keys=True) for p in parts).encode('utf-8')).hexdigest()[:12]


def load_json(path, default=None):
    if not os.path.exists(path):
        if default is None:
            raise FileNotFoundError(f'找不到 {os.path.relpath(path, WORK)}（样例在 skill 的 assets/）')
        return default
    with open(path, encoding='utf-8') as fp:
        return json.load(fp)


def save_json(path, data, indent=None):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as fp:
        json.dump(data, fp, ensure_ascii=False, indent=indent)


def probe(src):
    """(时长秒, 帧率, 宽, 高)"""
    p = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate:format=duration',
                        '-of', 'json', src], capture_output=True, text=True, encoding='utf-8', check=True)
    d = json.loads(p.stdout)
    st = d['streams'][0]
    a, b = st['r_frame_rate'].split('/')
    return float(d['format']['duration']), float(a) / float(b), int(st['width']), int(st['height'])


def mosaic(img, rect, cell=CELL):
    h, w = img.shape[:2]
    x0, y0 = max(0, int(rect[0])), max(0, int(rect[1]))
    x1, y1 = min(w, int(rect[0] + rect[2])), min(h, int(rect[1] + rect[3]))
    if x1 <= x0 or y1 <= y0:
        return
    roi = img[y0:y1, x0:x1]
    small = cv2.resize(roi, (max(1, (x1 - x0) // cell), max(1, (y1 - y0) // cell)), interpolation=cv2.INTER_AREA)
    img[y0:y1, x0:x1] = cv2.resize(small, (x1 - x0, y1 - y0), interpolation=cv2.INTER_NEAREST)


def ocr_rows(engine, img):
    """认一帧：[[x, y, w, h, 字], ...]（坐标是原大小的）"""
    big = cv2.resize(img, None, fx=UPSCALE, fy=UPSCALE, interpolation=cv2.INTER_CUBIC)
    res, _ = engine(big)
    rows = []
    for pts, text, _score in res or []:
        xs = [p[0] / UPSCALE for p in pts]
        ys = [p[1] / UPSCALE for p in pts]
        rows.append([round(min(xs), 1), round(min(ys), 1), round(max(xs) - min(xs), 1), round(max(ys) - min(ys), 1), text])
    return rows


def small_gray(img):
    g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    return cv2.resize(g, (240, max(1, round(240 * g.shape[0] / g.shape[1]))), interpolation=cv2.INTER_AREA).astype(np.int16)


class Clip:
    """一条录屏：配置、路径、样本时刻"""

    def __init__(self, file, entry):
        self.file = file
        self.name = os.path.splitext(file)[0]
        self.src = os.path.join(WORK, entry.get('路径', os.path.join('素材', file)))
        if not os.path.isfile(self.src):
            self.src = next((os.path.join(r, file) for r, _d, fs in os.walk(os.path.join(WORK, '素材')) if file in fs), self.src)   # 素材里的子文件夹也找
        if not os.path.isfile(self.src):
            raise FileNotFoundError(f'找不到录屏 {file}（在 素材/ 及其子文件夹里找过）')
        self.dur, self.fps, w, h = probe(self.src)
        self.crop = entry.get('crop') or [0, 0, w, h]
        self.ranges = [[max(0.0, float(a)), min(self.dur, float(b))] for a, b in entry.get('只做这几段') or [[0, self.dur]]]
        self.fixed = entry.get('固定遮挡', [])
        self.segs = entry.get('分段遮挡', [])
        self.extra_names = entry.get('全遮的字', [])
        self.entry = entry
        self.tmp = os.path.join(TMP, self.name)
        self.times = []                                       # 所有样本时刻（按先后）
        self.range_of = []                                    # 每个样本属于第几段
        for k, (a, b) in enumerate(self.ranges):
            n = int((b - a) / STEP) + 1
            for i in range(n):
                t = round(a + i * STEP, 3)
                if t <= b:
                    self.times.append(t)
                    self.range_of.append(k)
        self.ocr_sig = sha(self.crop, self.ranges, STEP, UPSCALE)

    def sample_path(self, t):
        return os.path.join(self.tmp, '样本', f'{t:09.3f}.png')

    def extract_samples(self):
        """每段按 STEP 抽帧、裁成窗口，存到 临时文件/打码/<录屏名>/样本/；抽过的不重抽"""
        mark = os.path.join(self.tmp, '样本完成.json')
        if os.path.exists(mark) and load_json(mark, {}).get('sig') == self.ocr_sig and all(os.path.exists(self.sample_path(t)) for t in self.times):
            return
        d = os.path.join(self.tmp, '样本')
        os.makedirs(d, exist_ok=True)
        x, y, w, h = self.crop
        for k, (a, b) in enumerate(self.ranges):
            seq = os.path.join(self.tmp, f'_seq{k}')
            os.makedirs(seq, exist_ok=True)
            subprocess.run(['ffmpeg', '-v', 'error', '-y', '-ss', f'{a:.3f}', '-t', f'{b - a + STEP / 2:.3f}', '-i', self.src,
                            '-vf', f'fps=1/{STEP},crop={w}:{h}:{x}:{y}', os.path.join(seq, '%06d.png')], check=True)
            files = sorted(os.listdir(seq))
            ts = [t for t, r in zip(self.times, self.range_of) if r == k]
            if not files:
                raise RuntimeError(f'{self.file} 第 {a}～{b} 秒抽不出帧')
            for i, t in enumerate(ts):
                if i < len(files):
                    os.replace(os.path.join(seq, files[i]), self.sample_path(t))
                else:                                         # 末尾差一帧时用最后一帧顶上
                    write_img(self.sample_path(t), read_img(self.sample_path(ts[len(files) - 1])))
            for f in os.listdir(seq):
                os.remove(os.path.join(seq, f))
            os.rmdir(seq)
        save_json(mark, {'sig': self.ocr_sig, 'n': len(self.times)})
        print(f'  {self.name}：抽了 {len(self.times)} 个样本（每 {STEP} 秒一个）')

    def ocr_all(self, engine):
        """认字只认变化的帧：返回 {样本时刻: 字行}（没变的样本指向它沿用的那个时刻），结果存 认字.json，每 10 帧存一次"""
        path = os.path.join(self.tmp, '认字.json')
        cache = load_json(path, {})
        if cache.get('sig') != self.ocr_sig:
            cache = {'sig': self.ocr_sig, 'rows': {}, 'from': {}}
        rows, frm = cache['rows'], cache['from']
        last_t, last_g, done, n_ocr = None, None, 0, 0
        todo = [t for t in self.times if str(t) not in rows and str(t) not in frm]
        if not todo:
            return cache
        t0 = time.time()
        for i, t in enumerate(self.times):
            key = str(t)
            img = None
            if key in rows:
                last_t, last_g = t, small_gray(read_img(self.sample_path(t)))
                continue
            if key in frm:
                continue
            img = read_img(self.sample_path(t))
            g = small_gray(img)
            new_range = i > 0 and self.range_of[i] != self.range_of[i - 1]
            changed = last_g is None or new_range or float(np.abs(g - last_g).mean()) > DIFF_T or t - last_t >= MAX_GAP
            if changed:
                rows[key] = ocr_rows(engine, img)
                last_t, last_g = t, g
                n_ocr += 1
            else:
                frm[key] = str(last_t)
            done += 1
            if done % 10 == 0 or done == len(todo):
                save_json(path, cache)
                el = time.time() - t0
                print(f'  {self.name}：样本 {done}/{len(todo)}，认字 {n_ocr} 帧，用时 {el / 60:.1f} 分钟，预计还要约 {el / done * (len(todo) - done) / 60:.1f} 分钟')
        save_json(path, cache)
        return cache

    def rows_at(self, cache, t):
        """t 时刻用的字行（没变的样本沿用前面的）"""
        key = str(t)
        key = cache['from'].get(key, key)
        return cache['rows'].get(key, []), float(key)

    def names_for(self, names):
        nm = {k: list(names.get(k, [])) for k in NAMES_KEYS}
        nm['全遮的字'] = nm['全遮的字'] + self.extra_names   # 这条录屏自己要全遮的字（如地址栏里自己的完整网址）
        return nm

    def timeline(self, cache, names):
        """每个样本要遮的框：[{t, 认字: 是不是这一帧认的, 框}]"""
        nm = self.names_for(names)
        out = []
        for t in self.times:
            rows, src_t = self.rows_at(cache, t)
            out.append({'t': t, '认字': src_t == t, '框': rects_of(rows, nm, PAD)})
        return out

    def rects_at(self, tl, t):
        """t 时刻要遮的全部框 [(框, 格)]：前后两个样本的框都遮（过渡中两边的字都在），加固定遮挡和分段遮挡"""
        out = [(r, CELL) for r in self.fixed]
        for s in self.segs:
            if s['秒'][0] <= t <= s['秒'][1]:
                out += [(r, s.get('格', CELL)) for r in s['框']]
        i = bisect.bisect_right(self.times, t + 1e-6) - 1
        if i < 0:
            return out
        picks = [i]
        if i + 1 < len(self.times) and self.range_of[i + 1] == self.range_of[i]:
            picks.append(i + 1)
        for k in picks:
            out += [(r, CELL) for r in tl[k]['框']]
        return out

    def in_ranges(self, t):
        return any(a <= t <= b for a, b in self.ranges)


def apply_rects(img, rects):
    for r, cell in rects:
        mosaic(img, r, cell)


def previews(clip, tl):
    """认过字的样本：画红框的预览图（查遮得对不对），和打好码的总览图（快速过一遍）"""
    pd, sd = os.path.join(clip.tmp, '预览'), os.path.join(clip.tmp, '总览')
    for d in (pd, sd):
        os.makedirs(d, exist_ok=True)
        for f in os.listdir(d):
            os.remove(os.path.join(d, f))
    thumbs = []
    for s in tl:
        if not s['认字']:
            continue
        img = read_img(clip.sample_path(s['t']))
        rects = clip.rects_at(tl, s['t'])
        prev = img.copy()
        for r, _c in rects:
            cv2.rectangle(prev, (int(r[0]), int(r[1])), (int(r[0] + r[2]), int(r[1] + r[3])), (0, 0, 255), 2)
        write_img(os.path.join(pd, f"{s['t']:09.3f}.jpg"), prev, 85)
        apply_rects(img, rects)
        th = cv2.resize(img, (SHEET_W, round(img.shape[0] * SHEET_W / img.shape[1])), interpolation=cv2.INTER_AREA)
        cv2.putText(th, f"{s['t']:.1f}s", (8, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.7, (0, 255, 255), 2)
        thumbs.append(th)
    per = SHEET_COLS * SHEET_ROWS
    for i in range(0, len(thumbs), per):
        part = thumbs[i:i + per]
        th_h = part[0].shape[0]
        rows_n = (len(part) + SHEET_COLS - 1) // SHEET_COLS
        sheet = np.zeros((rows_n * th_h, SHEET_COLS * SHEET_W, 3), np.uint8)
        for j, th in enumerate(part):
            sheet[(j // SHEET_COLS) * th_h:(j // SHEET_COLS + 1) * th_h, (j % SHEET_COLS) * SHEET_W:(j % SHEET_COLS + 1) * SHEET_W] = th
        write_img(os.path.join(sd, f'总览_{i // per + 1:02d}.jpg'), sheet)
    return len(thumbs)


def x264(threads):
    return ['-c:v', 'libx264', '-preset', 'medium', '-crf', str(CRF), '-pix_fmt', 'yuv420p', '-threads', str(threads)]


def encode_master(clip, tl, threads):
    """整段打码出母带：做的段逐帧打码，没做的段用黑场，拼成和原录屏等长、同帧率的一条"""
    x, y, w, h = clip.crop
    fps = clip.fps
    parts, cur = [], 0
    out = os.path.join(OUT_DIR, clip.name + '.mp4')
    os.makedirs(OUT_DIR, exist_ok=True)
    pdir = os.path.join(clip.tmp, '_parts')
    os.makedirs(pdir, exist_ok=True)
    t_start = time.time()
    total = int(round(clip.dur * fps))

    def black(n_frames, path):
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', f'color=c=black:s={w}x{h}:r={fps}', '-frames:v', str(n_frames),
                        *x264(threads), path], check=True)

    for k, (a, b) in enumerate(clip.ranges):
        fa, fb = int(round(a * fps)), int(round(b * fps))
        if fa > cur:
            p = os.path.join(pdir, f'gap{k}.mp4')
            black(fa - cur, p)
            parts.append(p)
        p = os.path.join(pdir, f'part{k}.mp4')
        dec = subprocess.Popen(['ffmpeg', '-v', 'error', '-threads', str(threads), '-ss', f'{a:.3f}', '-i', clip.src, '-frames:v', str(fb - fa),
                                '-vf', f'fps={fps},crop={w}:{h}:{x}:{y}', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-'], stdout=subprocess.PIPE, bufsize=w * h * 3 * 8)
        enc = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-s', f'{w}x{h}', '-r', str(fps), '-i', '-',
                                *x264(threads), p], stdin=subprocess.PIPE)
        size, last = w * h * 3, None
        for i in range(fb - fa):
            buf = dec.stdout.read(size)
            if len(buf) < size:
                if last is None:
                    raise RuntimeError(f'{clip.file} 第 {a} 秒起解不出帧')
                frame = last.copy()                           # 源片尾差几帧，用最后一帧顶上，保证时长对得上
            else:
                frame = np.frombuffer(buf, np.uint8).reshape(h, w, 3).copy()
                last = frame
            t = (fa + i) / fps
            apply_rects(frame, clip.rects_at(tl, t))
            enc.stdin.write(frame.tobytes())
            if (i + 1) % 1500 == 0:
                sp = (i + 1) / (time.time() - t_start)
                print(f'  {clip.name}：第 {k + 1}/{len(clip.ranges)} 段 {i + 1}/{fb - fa} 帧，{sp:.0f} 帧/秒')
        dec.stdout.close()
        dec.wait()
        enc.stdin.close()
        if enc.wait() != 0:
            raise RuntimeError(f'{clip.file} 母带编码失败')
        parts.append(p)
        cur = fb
    if total > cur:                                           # 最后一段到片尾之间也补黑场，母带和原录屏等长
        p = os.path.join(pdir, 'tail.mp4')
        black(total - cur, p)
        parts.append(p)
    lst = os.path.join(pdir, 'list.txt')
    with open(lst, 'w', encoding='utf-8') as fp:
        fp.write('\n'.join(f"file '{p.replace(os.sep, '/')}'" for p in parts))
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', lst, '-c', 'copy', out], check=True)
    for f in os.listdir(pdir):
        os.remove(os.path.join(pdir, f))
    os.rmdir(pdir)
    return out


def master_json(clip, tl, names_sig):
    return {'录屏': clip.file, '裁切': clip.crop, '做的段': clip.ranges, '每隔秒': STEP, '帧率': clip.fps, '时长': clip.dur,
            '固定遮挡': clip.fixed, '分段遮挡': clip.segs, '配置签名': sha(clip.entry, STEP, UPSCALE, PAD, CELL, CRF), '名单签名': names_sig,
            '样本': [{'t': s['t'], '认字': s['认字'], '框': s['框']} for s in tl]}


def setup_threads():
    if THREADS:
        n = THREADS
    else:
        d = load_check.sample()
        n = load_check.thread_budget(d['cores'], d['cpu'])
        print(f"设备：{d['cores']} 核，CPU {load_check.SAMPLE_SEC} 秒平均 {d['cpu']:.0f}%")
    THREAD_LIMIT['n'] = n
    cv2.setNumThreads(n)
    print(f'线程上限：{n}')
    return n


def pick(cfg, key, prompt):
    only = input(prompt).strip()
    items = cfg.get(key, {})
    if only:
        miss = [k for k in only.split(',') if k.strip() not in items]
        if miss:
            raise KeyError(f"配置里没有 {'、'.join(miss)}")
        items = {k.strip(): items[k.strip()] for k in only.split(',')}
    if not items:
        raise ValueError(f'配置里「{key}」是空的')
    return items


def do_master(cfg, names, names_sig, redo):
    threads = setup_threads()
    items = pick(cfg, '录屏', '只做哪几条录屏（文件名用逗号隔开，直接回车 = 全部）: ')
    engine = None
    for file, entry in items.items():
        clip = Clip(file, entry)
        mj = os.path.join(OUT_DIR, clip.name + '.json')
        mp4 = os.path.join(OUT_DIR, clip.name + '.mp4')
        sig = sha(clip.entry, STEP, UPSCALE, PAD, CELL, CRF)
        if not redo and os.path.exists(mp4) and os.path.exists(mj):
            old = load_json(mj)
            if old.get('配置签名') == sig and old.get('名单签名') == names_sig:
                print(f'  {clip.name}：母带已是最新，跳过')
                continue
        print(f'{clip.file}：{clip.dur:.1f} 秒，做 {len(clip.ranges)} 段，共 {len(clip.times)} 个样本')
        clip.extract_samples()
        engine = engine or RapidOCR()
        cache = clip.ocr_all(engine)
        tl = clip.timeline(cache, names)
        n_ocr = sum(1 for s in tl if s['认字'])
        n_rect = sum(len(s['框']) for s in tl if s['认字'])
        n_prev = previews(clip, tl)
        out = encode_master(clip, tl, threads)
        save_json(mj, master_json(clip, tl, names_sig))
        rel = os.path.relpath(clip.tmp, WORK)
        print(f'  {clip.name}：认字 {n_ocr} 帧（{len(clip.times)} 个样本里画面变了的），认字帧上共遮 {n_rect} 处；预览 {n_prev} 张在 {rel}/预览，总览在 {rel}/总览')
        print(f'  母带：{os.path.relpath(out, WORK)}（和原录屏等长，没做的段是黑的）')


def sharpen(img):
    """反锐化掩模：放大后的字边缘收紧"""
    blur = cv2.GaussianBlur(img, (0, 0), 2.2)
    return cv2.addWeighted(img, 2.4, blur, -1.4, 0)


def do_freeze(cfg, names):
    threads = setup_threads()
    items = pick(cfg, '定格帧', '只做哪几个定格帧（键名用逗号隔开，直接回车 = 全部）: ')
    os.makedirs(FREEZE_DIR, exist_ok=True)
    pdir = os.path.join(TMP, '定格帧预览')
    os.makedirs(pdir, exist_ok=True)
    clips, masters, caches, engine = {}, {}, {}, None
    for key, item in items.items():
        file, t = item['录屏'], float(item['t'])
        if file not in clips:
            clips[file] = Clip(file, cfg['录屏'][file])
            mj = os.path.join(OUT_DIR, clips[file].name + '.json')
            if not os.path.exists(mj):
                raise FileNotFoundError(f'{file} 还没有母带，先跑菜单 1')
            masters[file] = load_json(mj)['样本']
            caches[file] = load_json(os.path.join(clips[file].tmp, '认字.json'), {})
        clip, tl, cache = clips[file], masters[file], caches[file]
        x, y, w, h = clip.crop
        raw = os.path.join(TMP, '定格帧原帧', key + '.png')
        os.makedirs(os.path.dirname(raw), exist_ok=True)
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-threads', str(threads), '-ss', f'{t:.3f}', '-i', clip.src, '-frames:v', '1',
                        '-vf', f'crop={w}:{h}:{x}:{y}', raw], check=True)
        img = read_img(raw)
        rects = clip.rects_at(tl, t) if clip.in_ranges(t) else [(r, CELL) for r in clip.fixed]
        rows = []
        if item.get('全遮的字') or not clip.in_ranges(t):      # 这一帧另外要全遮的字，或这个时刻不在母带做过的段里：要这一帧自己的字行
            i = bisect.bisect_right(clip.times, t + 1e-6) - 1
            rows = clip.rows_at(cache, clip.times[i])[0] if (clip.in_ranges(t) and i >= 0 and cache.get('rows')) else []
            if not rows:
                engine = engine or RapidOCR()
                rows = ocr_rows(engine, img)
            nm = clip.names_for(names)
            nm['全遮的字'] = nm['全遮的字'] + item.get('全遮的字', [])
            rects += [(r, CELL) for r in rects_of(rows, nm, PAD)]
        rects += [(r, CELL) for r in item.get('遮', [])]
        prev = img.copy()
        for r, _c in rects:
            cv2.rectangle(prev, (int(r[0]), int(r[1])), (int(r[0] + r[2]), int(r[1] + r[3])), (0, 0, 255), 2)
        write_img(os.path.join(pdir, key + '.jpg'), prev, 85)
        apply_rects(img, rects)
        big = sharpen(cv2.resize(img, None, fx=ZOOM, fy=ZOOM, interpolation=cv2.INTER_LANCZOS4))
        out = os.path.join(FREEZE_DIR, key + '.jpg')
        write_img(out, big, JPG_Q)
        if not rows:
            i = bisect.bisect_right(clip.times, t + 1e-6) - 1
            rows = clip.rows_at(cache, clip.times[i])[0] if (clip.in_ranges(t) and i >= 0 and cache.get('rows')) else []
        hs = sorted(r[3] for r in rows)
        med = f'，字行高中位数 {hs[len(hs) // 2]:.0f} 像素（原帧），放大 {ZOOM} 倍后 {hs[len(hs) // 2] * ZOOM:.0f}' if hs else ''
        print(f'  {key}：{file} 第 {t} 秒，遮了 {len(rects)} 处{med} → {os.path.relpath(out, WORK)}')
    print(f'预览（画了红框的原帧）在 {os.path.relpath(pdir, WORK)}')


def do_review(cfg, names):
    """查漏：认出来的带英文、@、长数字的字，遮了的和没遮的分开列"""
    items = pick(cfg, '录屏', '查哪几条录屏（文件名用逗号隔开，直接回车 = 全部）: ')
    for file, entry in items.items():
        clip = Clip(file, entry)
        cache = load_json(os.path.join(clip.tmp, '认字.json'), {})
        if not cache.get('rows'):
            print(f'{file}：还没认过字，先跑菜单 1')
            continue
        nm = clip.names_for(names)
        seen = {}
        for key, rows in cache['rows'].items():
            for x, y, w, h, text in rows:
                if not (any(ch.isascii() and ch.isalpha() for ch in text) or '@' in text or any(len(d) >= 7 for d in re.findall(r'\d+', text))):
                    continue
                k = (text, bool(find_spans(text, nm)))
                e = seen.setdefault(k, [0, 0, float(key)])
                e[0] += 1
                e[1] = max(e[1], h)
                e[2] = min(e[2], float(key))
        for masked in (False, True):
            print(f"--- {file} {'已遮的' if masked else '没遮的'}（出现帧数 | 字高 | 第一次出现的秒 | 字）---")
            for (text, m), (cnt, hh, t) in sorted(seen.items(), key=lambda kv: -kv[1][1]):
                if m == masked and hh >= 12:
                    print(f'{cnt:4d} | {hh:3.0f} | {t:8.1f} | {text}')


def main():
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    print('==== 素材打码 ====\n1. 出母带（录屏整段打一次码；画面变了才认字；做过的跳过，配置或名单改了重做）\n'
          '2. 只重新打码（名单或配置改了，不重新认字）\n3. 定格帧（按配置里的时刻从原帧取，用母带的框打码，放大锐化）\n4. 查漏（列出认出来的带英文、@、长数字的字，补名单用）')
    ch = input('请选择: ').strip()
    if ch not in ('1', '2', '3', '4'):
        raise ValueError('编号无效')
    if not os.path.isdir(ENG):
        raise FileNotFoundError(f'当前目录（{WORK}）不是视频工作目录（没有 工程文件/）')
    cfg = load_json(CONFIG)
    names = load_json(NAMES)
    with open(NAMES, encoding='utf-8') as fp:
        names_sig = sha(json.load(fp))
    if ch in ('1', '2'):
        do_master(cfg, names, names_sig, redo=ch == '2')
    elif ch == '3':
        do_freeze(cfg, names)
    else:
        do_review(cfg, names)
    print(END_MARK)


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        traceback.print_exc()
        print(f'{ERR_MARK}{e}')
