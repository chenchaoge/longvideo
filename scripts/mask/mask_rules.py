# -*- coding: utf-8 -*-
"""打码的文字规则：一行认出来的字里，哪几个字要遮、遮在框的哪一段（mask_video.py 用）
自动认三种：邮箱、网址、电话；名单里的字（别人的账号名等）按名单遮；规矩见 references/规范/动画制作原则.md「视频里不能出现的内容」"""
import re

PART_FROM = 0.42                                              # 「遮一部分」从词的这个比例处遮到词尾（前面露着，看得出是真的）
EMAIL_RE = re.compile(r'[\w.+-]+@[\w-]+(?:\.[\w-]+)+')
TLDS = sorted(('com org net ai app io co cn cc me info dev tv xyz top site online tech store run gg fm ly to sh im one tools so video art pro club ru us uk de jp fr in ca au '
               'biz edu gov link cloud live news shop space vip wiki world zone team studio design digital agency media group life today email').split(), key=len, reverse=True)
URL_RE = re.compile(rf"(https?://)?((?:[\w-]+\.)+(?:{'|'.join(TLDS)}))(?:/[^\s，。、）)]*)?", re.I)   # 可选的 http 头 + 域名（按常见后缀认，长的先试；后面不设边界，认字常把下一个词连上来）+ 路径
PHONE_RE = re.compile(r'(?<![\d.])(?:1[3-9]\d{9}|0\d{2,3}-\d{7,8}|[48]00-\d{3}-\d{4}'            # 手机号、座机、400/800
                      r'|\+\d{1,3}[\s-]?\d{2,4}(?:[\s-]?\d{2,4}){1,3}|\(?\d{3}\)?[\s-]\d{3}-\d{4})(?![\d.])')   # 带国家码的、美式；纯数字串（订单号、时间戳）和日期不算
NAMES_KEYS = ('不遮的域名', '含@但不遮', '全遮的字', '遮一部分的名字', '不遮的字')   # 名单文件的五个键，缺的按空算


def char_w(ch):
    """一个字大概占多宽（汉字算 1），用来把一行的框按字切开"""
    if ord(ch) > 0x2E7F:
        return 1.0
    if ch == ' ':
        return 0.3
    if ch in "il.,:;'|!":
        return 0.28
    if ch in 'mwMW@':
        return 0.85
    if ch.isupper() or ch.isdigit():
        return 0.62
    return 0.52


def sub_box(box, text, a, b):
    """整行的框 box=(x,y,w,h)，取第 a～b 个字（不含 b）所占的那一段"""
    ws = [char_w(ch) for ch in text]
    total = sum(ws) or 1.0
    x, y, w, h = box
    x0 = x + w * sum(ws[:a]) / total
    x1 = x + w * sum(ws[:b]) / total
    return [x0, y, x1 - x0, h]


def digits_only(s):
    return re.sub(r'\D', '', s)


def find_spans(text, names):
    """这一行里要遮的字的位置 [(起, 止), ...]；names 是名单（键见 NAMES_KEYS）"""
    names = {k: names.get(k, []) for k in NAMES_KEYS}
    spans = []
    low = text.lower()
    keep = [k.lower() for k in names['不遮的字']]
    if any(k in low for k in keep):                           # 整行里有不遮的字（如自己的电话）就跳过自动规则，名单里的字照遮
        auto = False
    else:
        auto = True
    if auto:
        for m in EMAIL_RE.finditer(text):                     # 邮箱：全遮
            spans.append((m.start(), m.end()))
        if '@' in text and not spans and not any(k in text for k in names['含@但不遮']):   # 认字常把邮箱认残，带 @ 又不在白名单的整行遮
            spans.append((0, len(text)))
        for m in URL_RE.finditer(text):                       # 网址：遮开头的 https://，域名从中间遮到整段结尾（露前半截）
            host = m.group(2).lower()
            if any(host == k or host.endswith('.' + k) for k in names['不遮的域名']):
                continue
            if m.group(1):
                spans.append((m.start(1), m.end(1)))
            hs = m.start(2)
            name_len = host.rfind('.')                        # 后缀前面那段的长度
            spans.append((hs + max(2, int(name_len * PART_FROM)), m.end()))
        for m in PHONE_RE.finditer(text):                     # 电话：全遮
            if 7 <= len(digits_only(m.group(0))) <= 15:
                spans.append((m.start(), m.end()))
    for name in names['遮一部分的名字']:                       # 名单：遮后半截
        n = name.lower()
        i = low.find(n)
        while i >= 0:
            spans.append((i + max(2, int(len(n) * PART_FROM)), i + len(n)))
            i = low.find(n, i + len(n))
    for name in names['全遮的字']:                             # 名单：整个遮
        n = name.lower()
        i = low.find(n)
        while i >= 0:
            spans.append((i, i + len(n)))
            i = low.find(n, i + len(n))
    return spans


def merge(rects):
    """同一行上挨着或重叠的矩形并成一个"""
    rects = sorted(rects, key=lambda r: (round(r[1] / 6), r[0]))
    out = []
    for r in rects:
        if out:
            p = out[-1]
            if abs(p[1] - r[1]) < 6 and r[0] <= p[0] + p[2] + 4 and p[0] <= r[0] + r[2] + 4:   # 两头都要挨着才并（同一行隔得远的两块各遮各的）
                x0 = min(p[0], r[0])
                x1 = max(p[0] + p[2], r[0] + r[2])
                p[3] = max(p[3], r[3])
                p[0], p[2] = x0, x1 - x0
                continue
        out.append(list(r))
    return out


def rects_of(rows, names, pad):
    """一帧认出来的字行 rows=[[x,y,w,h,字],...] → 要遮的矩形（四周多遮 pad 像素）"""
    rects = []
    for x, y, w, h, text in rows:
        for a, b in find_spans(text, names):
            sx, sy, sw, sh = sub_box((x, y, w, h), text, a, b)
            rects.append([sx - pad, sy - pad, sw + 2 * pad, sh + 2 * pad])
    return [[round(v) for v in r] for r in merge(rects)]
