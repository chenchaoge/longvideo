# -*- coding: utf-8 -*-
"""现成音效的搜、下、量（菜单启动，在用户工作目录里运行；只有音效库模式用，模式和怎么挑见 references/规范/音效选用.md）
菜单 1 搜索：用 Freesound 官方接口按英文声源词搜，按相关度取一批再按下载量排，列名字、时长、下载量、评分和人数、许可、作者、描述、试听链接；结果存 工程文件/临时文件/音效搜索/
菜单 2 下载：按搜索结果的编号把试听 MP3 下到本稿 音效/<音效名>.mp3，来源、许可追加进 工程文件/音效来源.md
菜单 3 量音频：时长、峰值、起音、尾音、能量前后、开头空白；现成的、自制的都能量
菜单 4 密钥：查个人用户习惯档案文件夹里的 Freesound密钥.txt 填没填、能不能用；没有这个文件就照 assets/Freesound密钥_样例.txt 建一个带说明的空文件，用户自己填
密钥在文件里写成 FREESOUND_API_KEY=密钥，程序按变量名取；密钥不打印、不写进任何输出"""
import json
import os
import re
import shutil
import ssl
import subprocess
import sys
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request

import numpy as np

sys.dont_write_bytecode = True
WORK = os.getcwd()                                            # 用户工作目录（运行时所在目录）
ENG = os.path.join(WORK, '工程文件')
HERE = os.path.dirname(os.path.abspath(__file__))
LV_HOME = os.path.join(os.path.expanduser('~'), '.longvideo')                 # 用户主目录下的 .longvideo/
ARCHIVE_DEFAULT = os.path.join(LV_HOME, '个人用户习惯档案')                      # 个人用户习惯档案的默认文件夹
ARCHIVE_POINTER = os.path.join(LV_HOME, '个人用户习惯档案位置.txt')               # 档案放别处时，这个文件第一行写档案文件夹路径
KEY_NAME = 'Freesound密钥.txt'                                                # 密钥文件，放在档案文件夹里
KEY_TEMPLATE = os.path.normpath(os.path.join(HERE, '..', '..', 'assets', 'Freesound密钥_样例.txt'))   # 带说明的空文件样例
KEY_VAR = 'FREESOUND_API_KEY'                                                 # 密钥文件里的变量名，写成 FREESOUND_API_KEY=密钥；程序和文档都用变量名指代密钥
KEY_LINE_RE = re.compile(rf'^\s*{KEY_VAR}\s*=(.*)$')
KEY_RE = re.compile(r'[A-Za-z0-9_\-]+')                                       # 密钥只有字母数字
KEY_STATE_TEXT = {'nofile': '还没有密钥文件', 'empty': '密钥文件里还没填', 'bad': '密钥文件里填的格式不对'}
API = 'https://freesound.org/apiv2'
SEARCH_DIR = os.path.join(ENG, '临时文件', '音效搜索')          # 搜索结果（程序用的中间文件，第 9 步清掉）
LAST_SEARCH = os.path.join(SEARCH_DIR, '最近搜索.json')         # 菜单 2 默认从这里按编号找
SOURCE_MD = os.path.join(ENG, '音效来源.md')                     # 给用户看的来源记录（各稿通用）
SFX_SUBDIR = '音效'                                           # 下载到本稿 音效/
DRAFT_RE = re.compile(r'^第([一二三四五六七八九十]+)稿文件$')
CN_DIGIT = '零一二三四五六七八九'
FIELDS = 'id,name,duration,num_downloads,avg_rating,num_ratings,license,username,description,previews,url'
N_FETCH = 60                                                  # 按相关度取多少条再按下载量排（接口一页最多 150）
N_SHOW = 12                                                   # 列出前几条
DESC_LEN = 90                                                 # 描述只留开头这么多字
TIMEOUT = 60                                                  # 接口和下载超时秒
UA = 'longvideo-sfx-search'
SR = 48000                                                    # 量音频时解码到这个采样率（单声道）
ENV_WIN = 0.005                                               # 包络块长秒（每块取绝对值最大）
TAIL_DB = -40.0                                               # 尾音：最响之后包络降到比峰值低这么多算听不见
SILENCE_DB = -50.0                                            # 开头空白：电平比峰值低这么多算还没响
END_MARK, ERR_MARK = '【结束】', '【出错】'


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


class KeyRejected(RuntimeError):
    """Freesound 不认这个密钥"""


class NoNetwork(RuntimeError):
    """连不上 Freesound"""


class CertMissing(RuntimeError):
    """这台电脑的 Python 缺 HTTPS 证书（Mac 用 python.org 安装包装的 Python 常见）"""


def net_error(e):
    """连接出错 → 缺证书或连不上，说清怎么办"""
    if isinstance(e.reason, ssl.SSLCertVerificationError) or 'CERTIFICATE_VERIFY_FAILED' in str(e.reason):
        return CertMissing('这台电脑的 Python 缺 HTTPS 证书，连不上 Freesound（CERTIFICATE_VERIFY_FAILED）：Mac 上请用户双击「应用程序」里 Python 3.x 文件夹的 '
                           'Install Certificates.command，跑完再试，见 references/工具/装软件.md「Python」')
    return NoNetwork(f'连不上 Freesound：{e.reason}（接口走当前终端的 http_proxy/https_proxy 代理设置）')


def archive_dir():
    """个人用户习惯档案文件夹：有位置文件按它第一行，没有就用默认（和流程/个人用户习惯档案.md「在哪」一致）"""
    if os.path.exists(ARCHIVE_POINTER):
        with open(ARCHIVE_POINTER, encoding='utf-8-sig', errors='ignore') as fp:
            p = fp.readline().strip().strip('"')
        if p:
            return os.path.expanduser(p)
    return ARCHIVE_DEFAULT


def key_status():
    """查密钥文件，按变量名取 FREESOUND_API_KEY= 后面的值，返回 (状态, 密钥, 文件路径)；状态：nofile 没文件、empty 没填、bad 格式不对、filled 填了"""
    path = os.path.join(archive_dir(), KEY_NAME)
    if not os.path.exists(path):
        return 'nofile', None, path
    with open(path, encoding='utf-8-sig', errors='ignore') as fp:   # 用户可能用记事本另存成别的编码，说明行读坏了也不影响
        found = [KEY_LINE_RE.match(ln) for ln in fp if not ln.lstrip().startswith('#')]
    vals = [m.group(1).strip().strip('"\'“”').strip() for m in found if m]
    if len(vals) != 1:                                        # 没有这个变量，或写了好几次
        return 'bad', None, path
    if not vals[0]:
        return 'empty', None, path
    if not KEY_RE.fullmatch(vals[0]):
        return 'bad', None, path
    return 'filled', vals[0], path


def read_key():
    """搜索要用的密钥；没填好就报错，说清文件在哪（密钥本身不打印）"""
    state, key, path = key_status()
    if state != 'filled':
        raise RuntimeError(f'没有能用的 Freesound 密钥（{KEY_STATE_TEXT[state]}）：先跑菜单 4 查密钥；密钥文件 {path}，'
                           f'怎么填见文件里的说明和 references/规范/音效选用.md「密钥放哪」')
    return key


def api_get(path, params, key):
    """调 Freesound 接口，密钥走请求头不进网址"""
    url = f'{API}/{path}?' + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={'Authorization': f'Token {key}', 'User-Agent': UA})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
            return json.loads(r.read().decode('utf-8'))
    except urllib.error.HTTPError as e:
        if e.code == 401:
            raise KeyRejected('Freesound 不认这个密钥（401）：查密钥文件里是不是「Client secret/Api key」那一栏的长串、有没有少复制')
        if e.code == 429:
            raise RuntimeError('Freesound 接口限额到了（429）：等一会再搜，不要换密钥绕限额')
        raise RuntimeError(f'Freesound 接口出错 HTTP {e.code}：{e.read().decode("utf-8", "replace")[:200]}')
    except urllib.error.URLError as e:
        raise net_error(e)


def check_key():
    """菜单 4：查密钥填没填、能不能用（不打印密钥）；没有密钥文件就照样例建一个带说明的空文件，已有的不覆盖"""
    state, key, path = key_status()
    if state == 'nofile':
        os.makedirs(os.path.dirname(path), exist_ok=True)
        shutil.copyfile(KEY_TEMPLATE, path)
        print('还没有密钥文件，已照样例建好带说明的空文件，用户照里面的说明申请、填写')
        state = 'empty'
    print(f'密钥文件：{path}')
    if state == 'empty':
        result, mode = '没填', '自制'
    elif state == 'bad':
        result, mode = f'格式不对（要有且只有一行 {KEY_VAR}=「Client secret/Api key」那一长串，等号后面不带空格、引号）', '自制'
    else:
        try:
            api_get('search/text/', {'query': 'click', 'page_size': 1, 'fields': 'id'}, key)   # 发一次最小的搜索试试
            result, mode = '能用', '音效库'
        except KeyRejected:
            result, mode = 'Freesound 不认（多半是复制成了 Client id，或少复制了几位）', '自制'
        except CertMissing as e:
            result, mode = f'填了，但{e}', '自制'
        except NoNetwork as e:
            result, mode = f'填了，这次没连上 Freesound，没法确认能不能用（{e}）', '音效库'
    print(f'密钥：{result}')
    print(f'sfxMode 填：{mode}')


def lic_short(s):
    """接口给的许可（名字或网址）→ CC0 / CC BY / CC BY-NC"""
    low = (s or '').lower()
    if 'zero' in low or 'creative commons 0' in low or low.endswith('cc0'):
        return 'CC0'
    if 'noncommercial' in low or 'by-nc' in low:
        return 'CC BY-NC'
    if 'attribution' in low or '/by/' in low:
        return 'CC BY'
    return s or '?'


def row_of(s):
    """接口返回的一条 → 本工具用的字段"""
    desc = re.sub(r'\s+', ' ', s.get('description') or '').strip()
    rating = s.get('avg_rating') or 0
    votes = s.get('num_ratings') or 0
    return {'id': s['id'], 'name': s.get('name') or '', 'duration': float(s.get('duration') or 0), 'downloads': int(s.get('num_downloads') or 0),
            'rating': round(float(rating), 2), 'votes': int(votes), 'license': lic_short(s.get('license')), 'license_raw': s.get('license') or '',
            'author': s.get('username') or '', 'desc': desc[:DESC_LEN] + ('…' if len(desc) > DESC_LEN else ''),
            'preview': (s.get('previews') or {}).get('preview-hq-mp3') or '', 'page': s.get('url') or f'https://freesound.org/s/{s["id"]}/'}


def stats_text(r):
    """下载量和评分一段：↓1234 ★4.4(380)"""
    return f"↓{r['downloads']} " + (f"★{r['rating']:.1f}({r['votes']})" if r['votes'] else '★-')


def save_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8') as fp:
        json.dump(data, fp, ensure_ascii=False, indent=1)


def search():
    """菜单 1：搜索，按相关取一批再按下载量排"""
    key = read_key()
    q = input('声源词（英文，两三个词，如 paper slide）: ').strip()
    if not q:
        raise ValueError('要输入声源词')
    dur = input('最长时长秒（回车 = 不限）: ').strip()
    params = {'query': q, 'fields': FIELDS, 'page_size': N_FETCH, 'sort': 'score'}   # 不按许可筛选，商用与否用户自己处理
    if dur:
        params['filter'] = f'duration:[0 TO {float(dur):g}]'
    data = api_get('search/text/', params, key)
    rows = sorted((row_of(s) for s in data.get('results', [])), key=lambda r: -r['downloads'])   # 相关的里面下载多的靠前
    shown = rows[:N_SHOW]
    for i, r in enumerate(shown, 1):
        r['n'] = i
    rec = {'query': q, 'maxDuration': dur or None, 'time': time.strftime('%Y-%m-%d %H:%M:%S'), 'total': data.get('count'),
           'rows': shown, 'all': rows}
    save_json(LAST_SEARCH, rec)
    save_json(os.path.join(SEARCH_DIR, f"{time.strftime('%Y%m%d_%H%M%S')}_{re.sub(r'[^A-Za-z0-9]+', '_', q).strip('_')}.json"), rec)
    print(f"「{q}」匹配 {data.get('count', 0)} 条；按相关度取前 {len(rows)} 条、再按下载量排，列前 {len(shown)} 条"
          f"{'（最长 ' + dur + ' 秒）' if dur else ''}：")
    if not shown:
        print('（没有结果：换声源词，或放宽时长）')
    for r in shown:
        print(f"{r['n']:>2}. fs:{r['id']}  {r['name']}  {r['duration']:.1f}秒  {stats_text(r)}  {r['license']}  作者 {r['author']}")
        if r['desc']:
            print(f"    描述：{r['desc']}")
        print(f"    试听 {r['preview'] or r['page']}")
    print('下一步：按 references/规范/音效选用.md「挑」选，菜单 2 输入编号下载；结果已存 工程文件/临时文件/音效搜索/')


def find_row(ref):
    """按编号（最近一次搜索）或 fs:编号（所有搜过的）找那条"""
    files = sorted(os.listdir(SEARCH_DIR)) if os.path.isdir(SEARCH_DIR) else []
    if not files:
        raise FileNotFoundError('还没搜过：先跑菜单 1')
    m = re.fullmatch(r'fs:?(\d+)', ref)
    if m:
        sid = int(m.group(1))
        for f in reversed(files):
            with open(os.path.join(SEARCH_DIR, f), encoding='utf-8') as fp:
                for r in json.load(fp).get('all', []):
                    if r['id'] == sid:
                        return r
        raise ValueError(f'搜过的结果里没有 fs:{sid}：先用菜单 1 搜到它')
    if not ref.isdigit():
        raise ValueError(f'「{ref}」不是编号：写菜单 1 列表里的编号，或 fs:编号')
    with open(LAST_SEARCH, encoding='utf-8') as fp:
        rows = json.load(fp).get('rows', [])
    for r in rows:
        if r.get('n') == int(ref):
            return r
    raise ValueError(f'最近一次搜索里没有编号 {ref}（只有 1～{len(rows)}）')


def fetch_file(url, dst):
    """下载到临时名再改名，下一半的不留"""
    tmp = dst + '.part'
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as r, open(tmp, 'wb') as fp:
            while True:
                buf = r.read(1 << 16)
                if not buf:
                    break
                fp.write(buf)
    except Exception as e:
        if os.path.exists(tmp):
            os.remove(tmp)
        if isinstance(e, urllib.error.URLError) and not isinstance(e, urllib.error.HTTPError):
            raise net_error(e)
        raise
    os.replace(tmp, dst)


def append_source(lines):
    """追加进 工程文件/音效来源.md（没有就建，带说明头）"""
    os.makedirs(ENG, exist_ok=True)
    new = not os.path.exists(SOURCE_MD)
    with open(SOURCE_MD, 'a', encoding='utf-8') as fp:
        if new:
            fp.write('# 音效来源（音效库模式：下载的现成音效从哪来、什么许可；sfx_search.py 菜单 2 自动记，「用在哪」和备选由 AI 填；规矩见规范/音效选用.md）\n\n')
        fp.write(''.join(lines))


def download():
    """菜单 2：按编号下载试听 MP3 到本稿 音效/，记来源"""
    draft_name, draft_dir = current_draft()
    raw = input('下载哪几条：编号或 fs:编号，空格后接音效名（场景里 sfx() 用的名字），多条逗号分开，如 1 whoosh_in, 3 click: ').strip()
    if not raw:
        raise ValueError('要输入编号')
    out_dir = os.path.join(draft_dir, SFX_SUBDIR)
    lines, snippet = [], {}
    logged = ''                                               # 音效来源.md 里已经记过的，不重复记
    if os.path.exists(SOURCE_MD):
        with open(SOURCE_MD, encoding='utf-8') as fp:
            logged = fp.read()
    for tok in [t.strip() for t in re.split(r'[,，]', raw) if t.strip()]:
        parts = tok.split()
        r = find_row(parts[0])
        name = re.sub(r'[\\/:*?"<>|\s]+', '', parts[1]) if len(parts) > 1 else f"fs{r['id']}"
        if not r['preview']:
            print(f"fs:{r['id']} 没有试听文件，跳过")
            continue
        os.makedirs(out_dir, exist_ok=True)                   # 真要下了才建文件夹，编号写错不留空文件夹
        dst = os.path.join(out_dir, f'{name}.mp3')
        rel = f'工程文件/{draft_name}/{SFX_SUBDIR}/{name}.mp3'
        if os.path.exists(dst):
            print(f'{rel} 已有，不重下')
        else:
            fetch_file(r['preview'], dst)
            print(f"{name} ← fs:{r['id']}「{r['name']}」{r['duration']:.1f}秒 {stats_text(r)} {r['license']} → {rel}")
        snippet[name] = rel
        if f'｜文件 {rel}｜' in logged:
            continue
        line = (f"- {name}｜文件 {rel}｜Freesound {r['id']}「{r['name']}」作者 {r['author']}｜许可 {r['license']}｜{stats_text(r)} {r['duration']:.1f}秒"
                f"｜试听 {r['preview']}｜页面 {r['page']}｜用在哪：（AI 填：哪几句、什么动作；备选 fs:… fs:…）\n")
        lines.append(line)
        logged += line
    if lines:
        append_source(lines)
        print(f'来源已记进 工程文件/音效来源.md（{len(lines)} 条，「用在哪」和备选由 AI 补）')
    if snippet:
        print('贴进 project.json 的 sfx_files：' + json.dumps(snippet, ensure_ascii=False))


def decode_mono(path):
    """ffmpeg 解成单声道浮点数组"""
    p = subprocess.run(['ffmpeg', '-v', 'error', '-i', path, '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True)
    if p.returncode != 0:
        raise RuntimeError(f'ffmpeg 读不了 {os.path.relpath(path, WORK)}：{p.stderr.decode("utf-8", "replace").strip()}')
    return np.frombuffer(p.stdout, np.float32)


def measure():
    """菜单 3：量音频"""
    raw = input('音频文件（相对工作目录，多个用逗号分开）: ').strip()
    if not raw:
        raise ValueError('要输入文件')
    win = max(1, int(SR * ENV_WIN))
    for rel in [t.strip().replace('\\', '/') for t in re.split(r'[,，]', raw) if t.strip()]:
        p = os.path.join(WORK, rel)
        if not os.path.exists(p):
            raise FileNotFoundError(f'文件不存在：{rel}（相对工作目录）')
        x = decode_mono(p)
        n = len(x)
        if n == 0:
            print(f'{rel}：没有声音数据')
            continue
        dur = n / SR
        peak = float(np.max(np.abs(x)))
        if peak <= 0:
            print(f'{rel}：时长 {dur:.2f} 秒，全程无声')
            continue
        blocks = int(np.ceil(n / win))
        env = np.max(np.abs(np.pad(x, (0, blocks * win - n))).reshape(blocks, win), axis=1)   # 包络：每块的最大值
        k_peak = int(np.argmax(env))
        t_peak = k_peak * ENV_WIN
        heard = env > peak * 10 ** (SILENCE_DB / 20)
        t_start = int(np.argmax(heard)) * ENV_WIN                                              # 第一次响起来
        above = np.nonzero(env > peak * 10 ** (TAIL_DB / 20))[0]
        t_end = (int(above[-1]) + 1) * ENV_WIN                                                  # 最后一次还听得见
        e = x.astype(np.float64) ** 2
        total = float(e.sum())
        first_half = float(e[: n // 2].sum()) / total
        centroid = float((e * (np.arange(n) / SR)).sum()) / total
        rms_db = 20 * np.log10(max(1e-9, float(np.sqrt(e.mean()))))
        print(f'{rel}：时长 {dur:.2f} 秒  峰值 {20 * np.log10(peak):.1f} dBFS  响度均值 {rms_db:.1f} dBFS  开头空白 {t_start:.3f} 秒  '
              f'起音 {max(0.0, t_peak - t_start):.3f} 秒（最响在 {t_peak:.3f} 秒）  尾音 {max(0.0, t_end - t_peak):.2f} 秒（最响后降到 {TAIL_DB:.0f} dB 用时）  '
              f'能量前半 {first_half:.0%}  能量重心 {centroid:.2f} 秒')
    print('怎么看这些数见 references/规范/音效选用.md「量过再用」')


def main():
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')   # Windows 默认按 GBK 输出，AI 平台按 UTF-8 读会乱码
    print(f'''==== 现成音效的搜、下、量（工作目录：{WORK}）====
1. 搜索（Freesound 官方接口，英文声源词；按相关取一批再按下载量排，列名字、时长、下载量、评分和人数、许可、作者、描述、试听链接 → 工程文件/临时文件/音效搜索/）
2. 下载（按编号把试听 MP3 下到本稿 {SFX_SUBDIR}/<音效名>.mp3，来源记进 工程文件/音效来源.md，打印 sfx_files 片段）
3. 量音频（时长、峰值、起音、尾音、能量前后、开头空白；现成的、自制的都能量）
4. 密钥（查个人用户习惯档案文件夹里的 {KEY_NAME} 填没填、能不能用，不打印密钥；没有这个文件就建一个带说明的空文件）''')
    ch = input('请选择: ').strip()
    if ch == '1':
        search()
    elif ch == '2':
        download()
    elif ch == '3':
        measure()
    elif ch == '4':
        check_key()
    else:
        raise ValueError('编号无效')
    print(END_MARK)


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        traceback.print_exc()
        print(f'{ERR_MARK}{e}')
