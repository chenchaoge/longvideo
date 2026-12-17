// ================= 动画工具（菜单启动）：文本转 UTF-8 / 开场核对检查 / 文稿转字幕 / 配音字幕预览 / 初始化项目 / 并行渲染 / 抽帧检查（带量尺）/ 接缝筛查 / 改动预览图和美术设定预览页 / 导出音效表 / 出片 / 预览 / 成片质检 / 出封面 =================
// 作者：陈朝歌chen（GitHub chenchaoge）
// 在用户工作目录里运行（cd 过去再 node <本脚本>）：工作目录 = 一条视频，用户只准备 文稿（任何格式）和素材；
// 要给用户看的（超长字幕清单、配音字幕预览、美术设定预览页、片段预览、改动预览图、成片、封面）放工作目录顶层，其余都放 工程文件/：各稿通用的（开场核对、进度记录、初版 SRT、剪映导出的配音和 SRT）放 工程文件/ 下，随稿变化的（动画大纲、画面检查.md、project.json、AI 写的字幕、场景脚本/、中间文件/）放 工程文件/第N稿文件/
// 配乐、音效、混音另用 audio/make_audio.py
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { txtToCues, toSRT, width, WARN_LEN } from './srt.mjs';
import { srtToPortraitAss } from './portrait_subs.mjs';
import { checkOpening, NONE, STAGE } from './opening_check.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const WORK = process.cwd();                                    // 用户工作目录（运行时所在目录）
const ENG_DIR = '工程文件';                                     // 工作目录里放不给用户看的文件的子目录
const ENG = path.join(WORK, ENG_DIR);
const SCENE_DIR = '场景脚本', BUILD_DIR = '中间文件';             // 每稿目录里由工具生成的两个子目录
const AUDIO_EXT = ['.mp3', '.wav', '.m4a', '.aac', '.flac'];
const DRAFT_TAG = '_初版';                                       // 文稿转字幕生成的初版 SRT 的文件名后缀
const notDraft = f => !path.parse(f).name.endsWith(DRAFT_TAG);   // 找对齐好的字幕时，初版 SRT 不算
const LONG_FILE = `超过每行${WARN_LEN}个字的字幕.txt`;               // 超长清单的文件名（放工作目录顶层）
const END_MARK = '【结束】', ERR_MARK = '【出错】';                 // 程序最后一行打印其中一个，调用方只认这两个判断跑完没有
const CHECK_FILE = '开场核对.json';                              // 开场核对结果（在 工程文件/ 里），菜单 9 从这里取要转字幕的稿：voiceScript（要念的文字稿），没有就用 script（整篇文稿，只认 TXT）
const CHECK_RECORD = '画面检查.md';                              // 每段画面按部门写的检查记录（AI 写在本稿目录里）：菜单 1、5 先查它齐不齐才跑，格式见 references/流程/画面检查记录.md
const QUALITY_DOC = path.join(ROOT, '..', 'references', '规范', '画面质量要求.md');   // 菜单 3 抽帧后把它的「5 条要求」原文打印出来，让检查时规则在眼前；文字只存文档这一处
const LAYOUT_DOC = path.join(ROOT, '..', 'references', '规范', '画面排版和素材检查.md');   // 菜单 3 还打印它的「5 条要求」
const LECTURE_DOC = path.join(ROOT, '..', 'references', '规范', '讲解视频画面要求.md');   // 开场核对 readAll 为 true（讲解类）时，菜单 3 还打印它的「5 条做法」
const RECORD_DOC = path.join(ROOT, '..', 'references', '流程', '画面检查记录.md');   // 菜单 3 还把它整份打印出来：怎么写、哪条写哪行
const RECORD_LABELS = ['美术', '镜头', '动效', '特效', '剪辑', '素材', '结论'];   // 检查记录每段必有的 7 行：六个部门各一行加结论；开场核对有 replicate（逐帧复刻）时在结论前再加一行「复刻」（见 recordLabels）
const RECORD_SKIP = ['特效', '素材', '复刻'];                     // 这几行可以写「不用」加原因（这段没素材、导演阐述定了不用特效、这段不在复刻范围）
const REPLICATE_LABEL = '复刻';                                 // 逐帧复刻的检查行：写对比报告里这段的数（哪几项达标、不达标的帧区间），见 references/流程/逐帧复刻.md
const REPLICATE_DOC = path.join(ROOT, '..', 'references', '规范', '逐帧复刻标准.md');   // 开场核对有 replicate 时，菜单 3 还打印它的「标准」
const OUTLINE = '动画大纲.md';                                   // 导演案头工作写在本稿的这个文件里：菜单 1、5 先查四节都在、台本写到了每一句，格式见 references/流程/导演案头工作.md
const OUTLINE_SECS = ['剧本分析', '导演阐述', '美术设定', '分镜头台本'];   // 动画大纲.md 必有的四节（## 标题）
const RECORD_MIN = 10;                                        // 每行标签后至少几个字才算写了（结论行、写「不用」的同步和素材行除外）
const RECORD_TOL = 0.5;                                       // 各段起止盖住全片的容差（秒）
const OS_NAME = { win32: 'Windows', darwin: 'Mac' }[process.platform];   // 只支持 Windows、Mac；和 browsers.json 的键一致
const BROWSERS = path.join(ROOT, 'browsers.json');               // 渲染用的浏览器：各系统按顺序找的位置（开工检查 start_check.py 也读它）
const FPS = 30;
const WORKERS = 2;                                            // 并行渲染进程数（内存紧张，取 2）
const SEG_FRAMES = 900;                                       // 每个分段帧数（30 秒）
const JPEG_Q = 0.95;
// 出片格式标准（详见 references/规范/视频动画出片格式标准.md）：横竖版都是 5 分钟以内 1080P、超过 720P；30 帧、x264 slow + 动画优化 + CRF 23、AAC 256k
const CANVAS = { 横版: [1920, 1080], 竖版: [1080, 1440] };      // 母版画布（project.json 的 orientation）：横版 16:9，竖版 3:4
const SMALL_AFTER = 300;                                      // 成片超过这么多秒就缩到 720P（横竖版一样；控制体积，免得平台二次压缩）；不超过的不缩，出 1080P
const SMALL_SIZE = { 横版: [1280, 720], 竖版: [720, 960] };
const X264_STD = ['-c:v', 'libx264', '-preset', 'slow', '-tune', 'animation', '-crf', '23', '-pix_fmt', 'yuv420p'];
const AUDIO_STD = ['-c:a', 'aac', '-b:a', '256k'];
const PREVIEW_FILE = '配音字幕预览.mp4';                          // 第 4 步对齐后给用户看的预览（放顶层）；只有配音没经过剪映的 B 才出，A1、A2 让用户在剪映草稿里看
const PREVIEW_SIZE = { 横版: [1280, 720], 竖版: [720, 960] };     // 预览只看字幕和配音对不对得上，小画面出得快；字幕随画面等比缩放，样子和成片一样
const PREVIEW_X264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28', '-pix_fmt', 'yuv420p'];
const CHANGE_TAG = '改动预览';                                  // 按用户意见改了画面后给用户看的预览图：顶层 <第X稿>改动预览_<标题>.png（第 9 步清理会删，名字要和 clean.mjs 一致）
const CHANGE_COLS = { 横版: 2, 竖版: 4 };                        // 改动预览图每行几张（每张按画布一半大小）
const SAMPLE_TAG = '样张';                                      // 菜单 12 标题「样张<版本>」= 出这一版的美术设定预览页（第 5 步第 3 小步给用户看，至少 3 版、每版至少 SAMPLE_MIN_PAGES 页）；各版的样张脚本也按 场景脚本/样张<版本>.js 命名
const SAMPLE_DIR_TAG = '美术设定';                               // 预览页放顶层 <第X稿>美术设定/版本<版本>_<页>.png，每页按画布原尺寸单独一张（第 9 步清理会删整个文件夹，名字要和 clean.mjs 一致）
const SAMPLE_MIN_PAGES = 5;                                   // 每版至少几页（references/流程/导演案头工作.md「美术设定」的硬性要求），少于它不出图
const SAMPLE_CAP = 64;                                        // 预览页上方写页号、时间和说明的那条的高度（像素）
const SEG_PREVIEW_TAG = '预览';                                 // 菜单 14 片段预览：顶层 <第X稿>预览_<起>-<止>.mp4（第 5 步第 5 小步定标段做完给用户看；第 9 步清理会删，名字要和 clean.mjs 一致）
const COVER_SIZES = { '16比9': [1920, 1080], '4比3': [1440, 1080], '3比4': [1080, 1440], '9比16': [1080, 1920] };   // 封面比例和像素（第 7 步，见 references/规范/封面标准.md）
const COVER_DIR = '封面制作', COVER_RE = /^封面_(\d+)\.js$/;     // 封面脚本：工程文件/封面制作/封面_<版本号>.js，一版一个、旧版不删；目录第 7 步定了要做封面才建，这里不建
const COVER_MAX = 2 * 1024 * 1024;                            // 封面上限 2MB（YouTube 的限制，三个平台都按它）
const COVER_Q = [0.92, 0.87, 0.82, 0.77, 0.72];               // 封面 JPG 质量，超过上限就往下降一档
const QA_SPOTS = 9;                                           // 质检时全片均匀抽帧张数
const STAMP_VER = 'lv-2f9c7a-1218';                           // 渲染指纹的版本号：改了它所有已渲分段作废重渲（引擎画法变了但文件没变时用）
const TEXT_MIN_PX = 36;                                       // 菜单 3 量尺：要观众读的字在画面上的最低字高（规范/画面质量要求.md「素材」看得清的标准），低于它的列出来
const SEAM_DIR = 'seam';                                      // 菜单 15 接缝筛查的输出目录（中间文件/seam/，名字要和 clean.mjs 一致）
const SEAM_STEP = 0.2;                                        // 接缝筛查每隔几秒看 1 帧（规范/画面排版和素材检查.md「切换」：切换点前后每 0.2 秒 1 帧）
const SEAM_JUMP = 28;                                         // 相邻两帧的平均亮度差（0～255）超过它算画面突跳
const SEAM_NEAR = 0.45;                                       // 突跳离场景或元素的起止点不到这么多秒算计划内的切换，其余算场景内的突跳
const SEAM_DARK = 8, SEAM_FLAT = 3;                           // 平均亮度低于 SEAM_DARK 算黑场；亮度起伏（标准差）低于 SEAM_FLAT 算空屏（只有底色）
const SEAM_STILL = 5, SEAM_MOVE = 0.6;                        // 画面连续 SEAM_STILL 秒帧差都低于 SEAM_MOVE（几乎没动）就列出来
const SEAM_ROWS = 8;                                          // 接缝总览图：每处可疑一行 5 帧，一张图最多几行
const IMG_EXT = ['.png', '.jpg', '.jpeg', '.bmp', '.webp', '.gif'];
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.bmp': 'image/bmp', '.webp': 'image/webp', '.gif': 'image/gif',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.srt': 'text/plain; charset=utf-8', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.mp4': 'video/mp4', '.webm': 'video/webm', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json' };

// ---------- 输入（兼容管道输入） ----------
const piped = !process.stdin.isTTY;
const pipedLines = piped ? fs.readFileSync(0, 'utf8').split(/\r?\n/) : null;
let rl = null;
function ask(q) {
  if (piped) { const v = (pipedLines.shift() ?? '').trim(); console.log(q + v); return Promise.resolve(v); }
  rl = rl || readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(res => rl.question(q, a => res(a.trim())));
}

// ---------- 项目 ----------
let PJ = null;                                                // 当前项目 {name, dir 工作目录, cfg, build 中间文件目录}；project.json 里的路径都相对工作目录
async function choose(list, q) {
  list.forEach((n, i) => console.log(`  ${i + 1}. ${n}`));
  const k = Number(await ask(q));
  if (!list[k - 1]) throw new Error('编号无效');
  return list[k - 1];
}
// ---------- 分稿：工程文件/第一稿文件、第二稿文件…，放随稿变化的大纲、project.json、字幕、场景脚本、中间文件 ----------
const CN_DIGIT = '零一二三四五六七八九';
const cnNum = (n) => n < 10 ? CN_DIGIT[n] : `${n >= 20 ? CN_DIGIT[Math.floor(n / 10)] : ''}十${n % 10 ? CN_DIGIT[n % 10] : ''}`;   // 1～99 转中文数字
const draftOf = (n) => { const name = `第${cnNum(n)}稿文件`; return { n, name, dir: path.join(ENG, name) }; };
function drafts() {                                           // 工程文件/ 里已有的稿，按稿号从小到大
  const byName = new Map(Array.from({ length: 99 }, (_, i) => [draftOf(i + 1).name, i + 1]));
  if (!fs.existsSync(ENG)) return [];
  return fs.readdirSync(ENG).filter(n => byName.has(n) && fs.statSync(path.join(ENG, n)).isDirectory()).map(n => draftOf(byName.get(n))).sort((a, b) => a.n - b.n);
}
function loadProject() {                                      // 当前稿 = 有 project.json 的最大号稿
  const d = drafts().filter(x => fs.existsSync(path.join(x.dir, 'project.json'))).at(-1);
  if (!d) throw new Error(`当前目录（${WORK}）的 ${ENG_DIR}/ 里没有已初始化的稿：要在用户工作目录里运行，并先选 0 初始化项目`);
  PJ = { name: path.basename(WORK), dir: WORK, draft: d.dir, draftName: d.name, cfg: JSON.parse(fs.readFileSync(path.join(d.dir, 'project.json'), 'utf8')), build: path.join(d.dir, BUILD_DIR) };
  console.log(`当前稿：${ENG_DIR}/${d.name}`);
  if (!CANVAS[PJ.cfg.orientation]) throw new Error(`${ENG_DIR}/${d.name}/project.json 的 orientation 只能是 横版 或 竖版，现在是：${PJ.cfg.orientation}`);
  fs.mkdirSync(PJ.build, { recursive: true });
}
// 成片按序号出到工作目录顶层：<片名>_1.mp4、<片名>_2.mp4…，每次出片序号递增、不覆盖旧版；带字幕版同号加 _字幕
const outSeq = () => {                                        // 工作目录里本片已有的最大序号，没有为 0
  const pre = `${PJ.cfg.name}_`;
  const ns = fs.readdirSync(WORK)
    .filter(f => f.startsWith(pre) && f.endsWith('.mp4')).map(f => f.slice(pre.length, -4)).filter(s => /^\d+$/.test(s)).map(Number);
  return ns.length ? Math.max(...ns) : 0;
};
const outFile = (n) => path.join(WORK, `${PJ.cfg.name}_${n}.mp4`);           // 无字幕版（要放进剪辑软件再加工时用）
const subFile = (n) => path.join(WORK, `${PJ.cfg.name}_${n}_字幕.mp4`);      // 带字幕版（有字幕的项目才出）
// 烧字幕：思源黑体 Bold 白字黑边贴底（assets/fonts/ 里的静态粗体，从系统思源黑体可变字体导出，SIL OFL；系统那个可变字体烧字幕只认得最细一档）
// 字号、描边、边距按 libass 默认 288 行高换算（字号随画面高度缩放）：横版 21.33 ≈ 720P 画面 53 像素、1080P 画面 80 像素（实测一个字约 55 像素宽，
// 30 个字一行 1654 像素；白字上沿 y 931、下沿 y 982，含描边 y 924～989；字的下沿离底 97 由 MarginV=23 定（按剪映草稿里的字幕位置定的，参数只有整数档，98 取不到）；
// 一行容许宽 1710 像素由 MarginL=MarginR=21 定（左右各空 105），31 个字一行放得下、32 个字折两行）；
// 竖版不走这套：先用 portrait_subs.mjs 转成 ASS（自己折行、每行单独定位，行距才能做到 60），样式写在 ASS 里
const SUB_FONT_DIR = path.join(ROOT, '..', 'assets', 'fonts');
const SUB_FONT = path.join(SUB_FONT_DIR, 'NotoSansSC-Bold.ttf');   // 竖版折行量字宽用，和烧字幕是同一个字体
const SUB_STYLE = 'FontName=Noto Sans SC,Bold=1,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Shadow=0,FontSize=21.33,Outline=1.65,MarginV=23,MarginL=21,MarginR=21';   // 横版

// ---------- 文本编码：用户给的文本不一定是 UTF-8（记事本存的 ANSI 即 GBK、UTF-16），先转成 UTF-8 再用，原件备份 ----------
const TEXT_EXT = ['.txt', '.md', '.srt', '.csv'];
const BACKUP_DIR = '原编码备份';                                 // 转换前的原件放 工程文件/原编码备份/（保持原来的相对路径）
let ANSI = null;
function ansiEncoding() {                                     // 不是 UTF-8 的文本按什么解：Windows 取系统 ANSI 编码（记事本「ANSI」存的就是它，简体中文是 936 即 GBK）
  if (ANSI) return ANSI;
  if (OS_NAME === 'Mac') return (ANSI = { label: 'gb18030', name: 'GBK' });   // Mac 自己存的文本都是 UTF-8，不是的基本是 Windows 电脑传来的，按 GBK 解
  const r = spawnSync('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'ACP'], { encoding: 'utf8' });
  const cp = ((r.stdout || '').match(/ACP\s+REG_SZ\s+(\d+)/) || [])[1];
  if (!cp) throw new Error('读不出系统的 ANSI 编码（注册表 Nls\\CodePage 的 ACP）');
  const label = { 936: 'gb18030', 950: 'big5', 932: 'shift_jis', 949: 'euc-kr' }[cp] || `windows-${cp}`;
  ANSI = { label, name: { 936: 'GBK', 950: 'Big5', 932: 'Shift-JIS', 949: 'EUC-KR' }[cp] || `ANSI ${cp}` };
  return ANSI;
}
function decodeText(buf, rel) {                               // → {text, enc}；enc 为 null 表示本来就是 UTF-8（带不带 BOM 都算，BOM 自动去掉）
  if (buf[0] === 0xFF && buf[1] === 0xFE) return { text: new TextDecoder('utf-16le').decode(buf.subarray(2)), enc: 'UTF-16' };
  if (buf[0] === 0xFE && buf[1] === 0xFF) return { text: new TextDecoder('utf-16be').decode(buf.subarray(2)), enc: 'UTF-16' };
  try { return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), enc: null }; } catch { /* 不是 UTF-8，按系统 ANSI 编码解 */ }
  const a = ansiEncoding();
  try { return { text: new TextDecoder(a.label, { fatal: true }).decode(buf), enc: a.name }; }
  catch { throw new Error(`${rel} 认不出编码（不是 UTF-8、UTF-16，也不是系统的 ${a.name}）`); }
}
function toUtf8(rel) {                                        // 不是 UTF-8 就原地转成 UTF-8（先备份原件），返回原来的编码；本来就是 UTF-8 返回 null
  const f = path.join(WORK, rel);
  const { text, enc } = decodeText(fs.readFileSync(f), rel);
  if (!enc) return null;
  const bak = path.join(ENG, BACKUP_DIR, rel);
  fs.mkdirSync(path.dirname(bak), { recursive: true });
  if (!fs.existsSync(bak)) fs.copyFileSync(f, bak);           // 已有备份不覆盖，留最早的原件
  fs.writeFileSync(f, text);
  console.log(`已转成 UTF-8：${rel}（原来是 ${enc}，原件备份在 ${ENG_DIR}/${BACKUP_DIR}/）`);
  return enc;
}
// 菜单 10：工作目录顶层和一级子目录（工程文件/ 除外）里的文本文件，不是 UTF-8 的都转成 UTF-8
function textsToUtf8() {
  let n = 0;
  for (const sub of ['', ...fs.readdirSync(WORK).filter(d => d !== ENG_DIR && fs.statSync(path.join(WORK, d)).isDirectory())]) {
    for (const f of fs.readdirSync(path.join(WORK, sub))) {
      const rel = sub ? `${sub}/${f}` : f;
      if (TEXT_EXT.includes(path.extname(f).toLowerCase()) && fs.statSync(path.join(WORK, rel)).isFile() && toUtf8(rel)) n++;
    }
  }
  console.log(n ? `共转换 ${n} 个文件` : '文本文件都已是 UTF-8，不用转换');
}

// 菜单 16 开场核对检查；菜单 9、菜单 0 建第一稿时一开头也自动跑（规则见 opening_check.mjs）。made 是建第一稿以前工具自己出在顶层的文件，不当成用户给的
const openingCheck = (stage) => checkOpening(stage, { work: WORK, eng: ENG, file: CHECK_FILE, made: [PREVIEW_FILE, LONG_FILE], ask, mediaDur });
async function openingMenu() {
  const keys = ['prep', 'build'];
  const stage = await choose(keys.map(k => STAGE[k]), '现在是哪一次检查，选编号: ');
  await openingCheck(keys.find(k => STAGE[k] === stage));
}

// 文稿转字幕：要念的稿（开场核对记录的 voiceScript 文字稿：非口播类的台词稿，或口播类文稿不是 TXT 时 AI 提取的文字版；没有就用整篇文稿 script，只认 TXT）一行一条 → 有超长先只出顶层 超过每行30个字的字幕.txt（给用户看）；
// 没有超长或用户明确不改，才出 工程文件/<稿名>_初版.srt（时间是占位的，导入剪映配音后再对轴）
async function txtToSrt() {
  const ckRel = `${ENG_DIR}/${CHECK_FILE}`;
  const ckv = await openingCheck('subs');                     // 没有文稿、不要配音的项目在这里就停
  const txt = ckv.voiceScript || ckv.script;
  if (!fs.existsSync(path.join(WORK, txt))) throw new Error(`${ckRel} 记录的稿 ${txt} 不在工作目录里`);
  if (!ckv.voiceScript && path.extname(txt).toLowerCase() !== '.txt') throw new Error(`文稿 ${txt} 不是 TXT：先把全文提取成 ${ENG_DIR}/${path.parse(txt).name}_文字版.txt（UTF-8，一段一行），填进 ${ckRel} 的 voiceScript 再转`);
  console.log(`转字幕的稿：${txt}${ckv.voiceScript ? '（要念的文字稿）' : '（整篇文稿）'}`);
  toUtf8(txt);                                                // 用户改稿后可能又存成了别的编码
  const cues = txtToCues(decodeText(fs.readFileSync(path.join(WORK, txt)), txt).text);
  if (!cues.length) throw new Error(`${txt} 里没有文字`);
  const name = path.parse(txt).name;
  // 先查超长：超长字幕不拆，只列清单让用户自己改，用户明确不改才往下生成字幕；没有超长就不出清单，并删掉上一次留下的旧清单
  const long = cues.map((c, i) => ({ i: i + 1, w: width(c.text), text: c.text })).filter(c => c.w > WARN_LEN);
  const rep = path.join(WORK, LONG_FILE);
  if (long.length) {
    const lines = long.map(c => `第 ${c.i} 条（${c.w} 字）：${c.text}`);
    fs.writeFileSync(rep, [`超过 ${WARN_LEN} 字的有 ${long.length} 条（英文、数字按半个字算）。`, `建议修改文稿，控制每一行字幕在 ${WARN_LEN} 字以内，这是为了避免字幕一次性出现太多。`, '', ...lines].join('\r\n') + '\r\n');
    console.log(`警告：超过 ${WARN_LEN} 字的有 ${long.length} 条，清单已写到 ${rep}`);   // 具体字幕只写进清单，不在屏幕上列
    if ((await ask('用户明确不修改文稿就输入 y 继续生成字幕，其他先退出（改完文稿再选 9）: ')) !== 'y') { console.log('已退出，没有生成字幕'); return; }
  } else {
    if (fs.existsSync(rep)) fs.unlinkSync(rep);
    console.log(`没有超过 ${WARN_LEN} 字的字幕`);
  }
  const out = path.join(ENG, name + DRAFT_TAG + '.srt'), outRel = `${ENG_DIR}/${path.basename(out)}`;
  if (fs.existsSync(out) && (await ask(`${outRel} 已存在，覆盖吗？（输入 y 覆盖，其他取消）: `)) !== 'y') { console.log('已取消'); return; }
  fs.mkdirSync(ENG, { recursive: true });
  fs.writeFileSync(out, toSRT(cues));
  console.log(`已生成：${out}\n共 ${cues.length} 条，占位总长 ${cues.at(-1).e.toFixed(1)} 秒（时间只是占位，剪映里按配音重调）`);
}

// 初始化项目：配音和 SRT 先找本稿目录（AI 按剧本拼的配音、写的字幕），再找 工程文件/（剪映导出的，各稿通用）；在工作目录里找图片（原地引用，不拷贝），算出时长，生成配置和空的场景文件
const SCENE_STUB = `'use strict';\nBUILD.push(() => {\n});\n`;
// 在某目录顶层找某类文件（keep 再筛一道）：只有一个直接用，多个让人选；没有返回 null
async function findOne(dir, exts, label, keep = () => true) {
  if (!fs.existsSync(dir)) return null;
  const fs0 = fs.readdirSync(dir).filter(f => exts.includes(path.extname(f).toLowerCase()) && keep(f) && fs.statSync(path.join(dir, f)).isFile());
  if (!fs0.length) return null;
  if (fs0.length === 1) return fs0[0];
  console.log(`找到多个${label}：`);
  return choose(fs0, `选择${label}编号: `);
}
// 菜单 0：最大号的稿还没有 project.json 就初始化它（没有稿就建第一稿）；已有 project.json 就复制成下一稿
async function initProject() {
  const last = drafts().at(-1);
  if (!last) return initDraft(draftOf(1));
  if (!fs.existsSync(path.join(last.dir, 'project.json'))) return initDraft(last);
  copyDraft(last, draftOf(last.n + 1));
}
// 复制上一稿成下一稿：大纲、project.json、字幕、场景脚本都带上，中间文件不带；project.json 里指向上一稿的路径改成新稿
function copyDraft(src, dst) {
  fs.cpSync(src.dir, dst.dir, { recursive: true, filter: f => f !== path.join(src.dir, BUILD_DIR) });
  const f = path.join(dst.dir, 'project.json');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replaceAll(`${ENG_DIR}/${src.name}/`, `${ENG_DIR}/${dst.name}/`));
  fs.mkdirSync(path.join(dst.dir, BUILD_DIR), { recursive: true });
  console.log(`已建 ${ENG_DIR}/${dst.name}（从 ${src.name} 复制，中间文件不带）`);
}
function checkOrientation() {                                 // 开场核对记录的横竖版
  const ck = path.join(ENG, CHECK_FILE);
  if (!fs.existsSync(ck)) throw new Error(`没有 ${ENG_DIR}/${CHECK_FILE}：先完成开场核对`);
  const o = JSON.parse(fs.readFileSync(ck, 'utf8')).orientation;
  if (!CANVAS[o]) throw new Error(`${ENG_DIR}/${CHECK_FILE} 的 orientation 只能是 横版 或 竖版，现在是：${o}`);
  return o;
}
async function initDraft(d) {
  const ck = await openingCheck('build');                     // 开场核对没填齐就不建
  const { orientation } = ck, noVoice = ck.voice === NONE;
  fs.mkdirSync(d.dir, { recursive: true });
  const dVoice = noVoice ? null : await findOne(d.dir, AUDIO_EXT, '配音');   // 本稿里拼好的配音（和全片一样长）：非口播类按剧本摆的台词，或口播类视频比配音长时句子之间插了空档的
  const voice = noVoice ? null : dVoice || path.relative(ENG, path.resolve(WORK, ck.voice)).replaceAll('\\', '/');   // 口播类视频和配音一样长：开场核对填的那条，在 工程文件/ 里（A1、B 对齐好的，A2 剪映导出的）
  const dSrt = await findOne(d.dir, ['.srt'], '字幕');             // AI 写在本稿里的字幕（无配音项目、非口播类、口播类视频比配音长的）
  const srt = dSrt || (dVoice || noVoice ? null : await findOne(ENG, ['.srt'], '字幕', notDraft));   // 口播类视频和配音一样长：工程文件/ 里的字幕（A1、B 对齐好的，A2 剪映导出的），各稿通用；本稿里拼了配音的、不要配音的只认本稿的字幕
  if (dVoice && !dSrt && ck.readAll === true)                  // 口播类靠字幕时间排画面，漏了本稿字幕会变成没有字幕的项目
    throw new Error(`口播类在本稿里拼了配音（视频比配音长），本稿里还要有字幕（.srt，时间和拼好的配音对上）：写好再初始化`);
  const voiceFile = voice && path.join(dVoice ? d.dir : ENG, voice);
  let duration = ck.durationSec;                              // 不要配音的项目（宣传片等）：用开场核对填的秒数
  if (voice) {
    duration = mediaDur(voiceFile);
    if (!(duration > 0)) throw new Error('读不出配音时长: ' + voice);
  }
  if (voice && !dVoice && !srt) throw new Error(`有剪映导出的配音，但 ${ENG_DIR}/ 里找不到剪映导出的字幕（.srt）`);   // 非口播类（本稿里拼的配音）可以不显示台词字幕
  const images = {};                                          // 工作目录顶层和一级子目录（工程文件/ 除外）里的图片，键名 = 文件名（不含扩展名）
  for (const sub of ['', ...fs.readdirSync(WORK).filter(n => n !== ENG_DIR && fs.statSync(path.join(WORK, n)).isDirectory())]) {
    for (const f of fs.readdirSync(path.join(WORK, sub))) {
      if (IMG_EXT.includes(path.extname(f).toLowerCase())) images[path.parse(f).name] = sub ? `${sub}/${f}` : f;
    }
  }
  const now = new Date();
  const pname = `${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}视频`;   // 默认片名：当天日期视频，如 0920视频
  const name = (await ask(`片名（成片文件名，回车=${pname}）: `)) || pname;
  const eng = (f) => `${ENG_DIR}/${f}`;                       // project.json 里的路径都相对工作目录
  const dr = (f) => `${ENG_DIR}/${d.name}/${f}`;
  const subs = srt && (dSrt ? dr(srt) : eng(srt));
  const cfg = {                                               // 配乐（music_file 或 music_py）、音效（sfx_files 或 sfx_py）由 AI 为这条视频自己做，做好再填
    name, orientation, duration: +duration.toFixed(3), ...(voice ? { voice: dVoice ? dr(voice) : eng(voice) } : {}), ...(srt ? { subs } : {}), images,
    scripts: [dr(`${SCENE_DIR}/s1.js`)],
  };
  fs.mkdirSync(path.join(d.dir, SCENE_DIR), { recursive: true });
  fs.mkdirSync(path.join(d.dir, BUILD_DIR), { recursive: true });
  fs.writeFileSync(path.join(d.dir, 'project.json'), JSON.stringify(cfg, null, 2));
  const stub = path.join(d.dir, SCENE_DIR, 's1.js');
  if (!fs.existsSync(stub)) fs.writeFileSync(stub, SCENE_STUB);
  console.log(`已初始化：${ENG_DIR}/${d.name}\n${orientation}，字幕 ${subs || '无'}，配音 ${voice ? cfg.voice : '无'}，时长 ${cfg.duration} 秒，图片 ${Object.keys(images).length} 张`);
  console.log(`下一步：按动画大纲写场景（${dr(SCENE_DIR)}/），配乐、音效做好后填进 ${dr('project.json')}（配乐 music_file 或 music_py，音效 sfx_files 或 sfx_py）`);
}

// 引擎目录：默认是工具目录；旧项目在 project.json 的 engine 里指向自己存的旧版引擎快照（里面有 index.html 和 js/），照旧版画面渲染
const engineDir = () => PJ.cfg.engine ? path.join(PJ.dir, PJ.cfg.engine) : ROOT;

// ---------- 静态服务器：/work/ 指向用户工作目录，/draft/ 指向当前稿目录，页面和 js/ 指向引擎目录，其余指向工具目录 ----------
function startServer(port = 0) {
  const srv = http.createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const isIndex = p === '/' || p === '/index.html';
    let base = ROOT, rel = isIndex ? 'index.html' : p;
    if (p === '/draft/project.json' && SAMPLE_ONLY !== null) {   // 出某一版美术设定预览页：scripts 只留这一版的样张脚本和不以「样张」开头的公用脚本，别的版本不加载，免得几版画在一起
      const cfg = JSON.parse(fs.readFileSync(path.join(PJ.draft, 'project.json'), 'utf8'));
      const keep = `${SAMPLE_TAG}${SAMPLE_ONLY}.js`;
      cfg.scripts = (cfg.scripts || []).filter(s => { const b = path.basename(s); return !b.startsWith(SAMPLE_TAG) || b === keep; });
      res.writeHead(200, { 'Content-Type': MIME['.json'], 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(cfg));
      return;
    }
    if (p.startsWith('/work/')) { base = PJ.dir; rel = p.slice(6); }
    else if (p.startsWith('/draft/')) { base = PJ.draft; rel = p.slice(7); }   // /draft/ 指向当前稿目录
    else if (isIndex || p.startsWith('/js/')) base = engineDir();
    const f = path.join(base, rel);
    if (!f.startsWith(base) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    if (isIndex) {                                             // 画布尺寸按项目横竖版写进页面，引擎从画布读尺寸
      const [w, h] = CANVAS[PJ.cfg.orientation];
      res.end(fs.readFileSync(f, 'utf8').replace('width="1920" height="1080"', `width="${w}" height="${h}"`));
      return;
    }
    fs.createReadStream(f).pipe(res);
  });
  return new Promise(res => srv.listen(port, '127.0.0.1', () => res(srv)));
}

function browserPath() {                                      // browsers.json 里本系统第一个存在的浏览器
  if (!OS_NAME) throw new Error(`只支持 Windows 和 Mac，这台电脑是 ${process.platform}`);
  const list = JSON.parse(fs.readFileSync(BROWSERS, 'utf8'))[OS_NAME] || [];
  const found = list.map(p => p.replace(/^~(?=\/)/, os.homedir())).find(p => fs.existsSync(p));
  if (!found) throw new Error(`没找到渲染用的浏览器：照 references/工具/装软件.md 装好再跑（找过的位置见 ${BROWSERS}）`);
  return found;
}

async function openPage(port) {
  const browser = await chromium.launch({ executablePath: browserPath(), headless: true, args: ['--disable-gpu-vsync', '--force-device-scale-factor=1'] });
  const [w, h] = CANVAS[PJ.cfg.orientation];
  const page = await browser.newPage({ viewport: { width: w, height: h } });
  const logs = [];
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') logs.push(m.text()); });
  page.on('pageerror', e => logs.push('PAGEERROR ' + e.message));
  await page.goto(`http://127.0.0.1:${port}/index.html?render=1`);
  await page.waitForFunction(() => window.ENGINE_READY || window.BOOT_ERROR, null, { timeout: 120000 });
  const err = await page.evaluate(() => window.BOOT_ERROR);
  if (err) throw new Error('页面启动失败: ' + err + '\n' + logs.join('\n'));
  return { browser, page, logs };
}

// ---------- 渲染一段帧到 mp4（母版：1080P 高画质，只做中间文件） ----------
async function encodeRange(page, f0, f1, file, tag) {
  const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', '-threads', '2', '-rc-lookahead', '20', '-r', String(FPS), file], { stdio: ['pipe', 'inherit', 'inherit'] });
  const t0 = Date.now();
  for (let f = f0; f < f1; f++) {
    const b64 = await page.evaluate(([fr, q]) => window.frameJPEG(fr, q), [f, JPEG_Q]);
    if (!ff.stdin.write(Buffer.from(b64, 'base64'))) await once(ff.stdin, 'drain');
    if ((f - f0) % 300 === 0 && f > f0) {
      const sp = (f - f0) / ((Date.now() - t0) / 1000);
      console.log(`[${tag}] ${f - f0}/${f1 - f0} 帧  ${sp.toFixed(1)} 帧/秒`);
    }
  }
  ff.stdin.end();
  const [code] = await once(ff, 'close');
  if (code !== 0) throw new Error(`[${tag}] ffmpeg 编码失败，退出码 ${code}`);
}

// 渲染版本指纹：引擎、项目配置、场景脚本、字幕、图片、第三方库、场景自己读的文件、实机片段任一变了，旧分段作废重渲（防止续渲把旧版画面拼进来）
function renderStamp() {
  const h = crypto.createHash('sha1').update(STAMP_VER);
  const eat = (f) => { if (fs.existsSync(f)) h.update(f).update(fs.readFileSync(f)); };
  const jsIn = (d) => fs.existsSync(d) ? fs.readdirSync(d).filter(n => n.endsWith('.js')).sort().map(n => path.join(d, n)) : [];
  const subs = PJ.cfg.subs ? [path.join(PJ.dir, PJ.cfg.subs)] : [];   // 场景按字幕时间 c(i) 排，字幕改了画面也要重渲
  const scripts = (PJ.cfg.scripts || []).map(s => path.join(PJ.dir, s));   // 场景脚本也可能放在 场景脚本/ 以外
  [path.join(engineDir(), 'index.html'), ...jsIn(path.join(engineDir(), 'js')), path.join(PJ.draft, 'project.json'), ...jsIn(path.join(PJ.draft, SCENE_DIR)), ...subs, ...scripts].forEach(eat);
  const filesIn = (f) => !fs.existsSync(f) ? [] : fs.statSync(f).isDirectory() ? fs.readdirSync(f).sort().flatMap(n => filesIn(path.join(f, n))) : [f];
  const libs = [...(PJ.cfg.libs || []).map(l => typeof l === 'string' ? l : l.src), ...Object.values(PJ.cfg.importmap || {})];
  for (const p of [...Object.values(PJ.cfg.images || {}), ...libs, ...(PJ.cfg.assets || [])]) {   // 图片、库、assets（文件或文件夹）只看大小和修改时间，不读内容
    if (/^https?:\/\//.test(p)) { h.update(p); continue; }    // 网上的库只认网址
    for (const f of filesIn(path.join(PJ.dir, p))) { const s = fs.statSync(f); h.update(`${f}|${s.size}|${s.mtimeMs}`); }
  }
  for (const k of Object.keys(PJ.cfg.clips || {})) eat(path.join(PJ.build, 'clips', k, 'done.json'));
  return h.digest('hex');
}

async function renderAll(t0s = 0, t1s = null) {
  if (PJ.cfg.voice) {                                         // 配音改过（重新生成某句、加减句子）duration 没跟着改：结尾会被截掉或多出一截
    const vd = mediaDur(path.join(PJ.dir, PJ.cfg.voice));
    if (Math.abs(vd - PJ.cfg.duration) > 1 / FPS) throw new Error(`配音长 ${vd.toFixed(3)} 秒，project.json 的 duration 是 ${PJ.cfg.duration} 秒，对不上：口播类视频和配音一样长的，把 duration 改成 ${vd.toFixed(3)}；非口播类、口播类视频比配音长的，重新拼本稿的配音，拼到和全片一样长（时长不变）`);
  }
  const chunkDir = path.join(PJ.build, 'chunks');
  fs.mkdirSync(chunkDir, { recursive: true });
  const srv = await startServer();
  const port = srv.address().port;
  const probe = await openPage(port);
  const dur = await probe.page.evaluate(() => window.DURATION);
  const missing = await probe.page.evaluate(() => window.getMissing());
  await probe.browser.close();
  if (missing.length) console.log('缺失资源:', missing.join(', '));
  const fStart = Math.round(t0s * FPS), fEnd = t1s ? Math.round(t1s * FPS) : Math.ceil(dur * FPS);
  // 切成 30 秒一段的小分段，工作进程排队领取；每段完成即标记，中断后可续渲
  const segs = [];
  for (let a = fStart; a < fEnd; a += SEG_FRAMES) segs.push([a, Math.min(fEnd, a + SEG_FRAMES)]);
  const files = segs.map(([a, b]) => path.join(chunkDir, `c_${String(a).padStart(6, '0')}_${String(b).padStart(6, '0')}.mp4`));
  const tStart = Date.now();
  const stamp = renderStamp();
  const isDone = (f) => fs.existsSync(f + '.done') && fs.readFileSync(f + '.done', 'utf8') === stamp;   // 标记里的指纹对得上才算完成
  let next = 0, doneCnt = files.filter(isDone).length;
  const segMs = [];                                             // 本次渲完的每段用时，用来估剩余时间
  const worker = async (wi) => {
    let ctx = null;
    for (;;) {
      const k = next++;
      if (k >= segs.length) break;
      if (isDone(files[k])) continue;
      ctx = ctx || await openPage(port);
      const t0 = Date.now();
      await encodeRange(ctx.page, segs[k][0], segs[k][1], files[k], 'W' + wi);
      fs.writeFileSync(files[k] + '.done', stamp);
      doneCnt++;
      segMs.push(Date.now() - t0);
      const eta = segMs.reduce((s, v) => s + v, 0) / segMs.length * (segs.length - doneCnt) / WORKERS / 60000;   // 粗估：本次每段平均用时 × 剩余段数 ÷ 并行数
      console.log(`[W${wi}] 分段 ${k + 1} 完成，进度 ${doneCnt}/${segs.length}，已用 ${((Date.now() - tStart) / 60000).toFixed(1)} 分钟，预计还要约 ${Math.ceil(eta)} 分钟`);
    }
    if (ctx) {
      if (ctx.logs.length) console.log(`[W${wi}] 页面警告:\n` + [...new Set(ctx.logs)].slice(0, 20).join('\n'));
      await ctx.browser.close();
    }
  };
  console.log(`共 ${segs.length} 段，已完成 ${doneCnt} 段，${WORKERS} 路并行`);
  await Promise.all(Array.from({ length: WORKERS }, (_, i) => worker(i)));
  srv.close();
  const list = path.join(chunkDir, 'list.txt');
  fs.writeFileSync(list, files.map(f => `file '${f.replace(/\\/g, '/')}'`).join('\n'));
  const outV = path.join(PJ.build, t1s ? `片段_${t0s}_${t1s}.mp4` : 'video_noaudio.mp4');
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', outV], { stdio: 'inherit' });
  console.log(`完成：${outV}  用时 ${((Date.now() - tStart) / 60000).toFixed(1)} 分钟`);
  return outV;
}

// ---------- 画面检查记录（本稿 画面检查.md）：AI 每段抽帧后按部门写的结论；菜单 1、5 先查它和动画大纲.md 齐不齐，菜单 3 抽帧后打印要对照的各条（讲解类再打印 5 条做法） ----------
function docSection(doc, heading) {                           // references 文档里某一节（## 标题）的原文
  if (!fs.existsSync(doc)) return null;
  const m = fs.readFileSync(doc, 'utf8').replace(/^﻿/, '').match(new RegExp(`(?:^|\\n)## ${heading}[^\\n]*\\n([\\s\\S]*?)(?=\\n## |$)`));   // 到下一节标题或文件末尾为止（不开 m 标志，$ 只认文件末尾）
  return m ? m[1].trim() : null;
}
function checkInfo() {                                        // 工程文件/开场核对.json 的内容（没有或读不了按空对象）
  const ck = path.join(ENG, CHECK_FILE);
  if (!fs.existsSync(ck)) return {};
  try { return JSON.parse(fs.readFileSync(ck, 'utf8')) || {}; } catch { return {}; }
}
const isLecture = () => checkInfo().readAll === true;         // 开场核对的 readAll 为 true = 有配音的讲解类（规范/讲解视频画面要求.md「什么视频用」）
const isReplicate = () => { const r = checkInfo().replicate; return !!(r && typeof r === 'object' && r.source); };   // 开场核对有 replicate（原片路径）= 这条视频里有逐帧复刻的部分（references/流程/逐帧复刻.md「什么时候进来」）
const recordLabels = () => isReplicate() ? [...RECORD_LABELS.slice(0, -1), REPLICATE_LABEL, RECORD_LABELS.at(-1)] : RECORD_LABELS;   // 检查记录每段要有的行：逐帧复刻时多一行「复刻」
function checkRecord() {
  const where = `${ENG_DIR}/${PJ.draftName}/${CHECK_RECORD}`;
  const f = path.join(PJ.draft, CHECK_RECORD);
  if (!fs.existsSync(f)) throw new Error(`没有 ${where}：第 5 小步每段抽帧后要按部门把结论写进去（格式见 references/流程/画面检查记录.md），写完再渲染、出片`);
  const labels = recordLabels();                              // 逐帧复刻的项目多一行「复刻」
  const secs = [];                                            // 每段 {t0, t1, title, lines: {标签: 内容}}
  let cur = null;
  for (const raw of fs.readFileSync(f, 'utf8').replace(/^﻿/, '').split(/\r?\n/)) {
    const h = raw.match(/^##\s*(\d+(?:\.\d+)?)\s*[～~\-–—]+\s*(\d+(?:\.\d+)?)/);   // 节标题「## 起～止 ……」
    if (h) { cur = { t0: Number(h[1]), t1: Number(h[2]), title: raw.replace(/^##\s*/, '').trim(), lines: {} }; secs.push(cur); continue; }
    if (!cur) continue;
    const m = raw.match(/^\s*-\s*\**([^*：:]+?)\**\s*[：:]\s*(.*)$/);   // 「- 标签：内容」，标签加不加粗都认
    if (m && labels.includes(m[1].trim())) cur.lines[m[1].trim()] = m[2].trim();
  }
  if (!secs.length) throw new Error(`${where} 里没有按「## 起～止」写的段落：每个制作段一节，标题写起止秒，如「## 0～16.10 S1 开头」（格式见 references/流程/画面检查记录.md）`);
  const bad = [];
  for (const s of secs) {
    if (!(s.t1 > s.t0)) bad.push(`「${s.title}」的起止秒不对`);
    for (const k of labels) {
      const v = s.lines[k];
      if (v === undefined) { bad.push(`「${s.title}」缺「${k}」这一行`); continue; }
      const ok = k === '结论' ? v.length > 0 : v.length >= RECORD_MIN || (/^不用/.test(v) && RECORD_SKIP.includes(k));
      if (!ok) bad.push(`「${s.title}」的「${k}」没写内容（要写画面里的事实和时间点，至少 ${RECORD_MIN} 个字）`);
    }
  }
  const dur = PJ.cfg.duration;
  let end = 0;
  for (const s of [...secs].sort((a, b) => a.t0 - b.t0)) {   // 各段起止连起来要盖住 0～全片时长，重叠不算错
    if (s.t0 > end + RECORD_TOL) bad.push(`${end.toFixed(2)}～${s.t0.toFixed(2)} 秒没有检查记录`);
    end = Math.max(end, s.t1);
  }
  if (end < dur - RECORD_TOL) bad.push(`${end.toFixed(2)}～${dur} 秒没有检查记录`);
  if (bad.length) throw new Error(`${where} 不齐，补完再跑（格式见 references/流程/画面检查记录.md）：\n  ${bad.join('\n  ')}`);
  console.log(`画面检查记录齐全：${secs.length} 段，盖住全片 ${dur} 秒`);
}
function checkOutline() {                                     // 菜单 1、5 先查本稿 动画大纲.md：四节都在、都写了内容；有字幕时分镜头台本用「第 N 句」「第 N～M 句」写到了每一句（格式见 references/流程/导演案头工作.md）
  const where = `${ENG_DIR}/${PJ.draftName}/${OUTLINE}`;
  const f = path.join(PJ.draft, OUTLINE);
  if (!fs.existsSync(f)) throw new Error(`没有 ${where}：第 2、3 小步按 references/流程/导演案头工作.md 写好四节再渲染、出片`);
  const bad = [];
  const secs = Object.fromEntries(OUTLINE_SECS.map(s => [s, docSection(f, s)]));
  for (const s of OUTLINE_SECS) {
    if (secs[s] === null) bad.push(`缺「## ${s}」这一节`);
    else if (secs[s].length < RECORD_MIN) bad.push(`「## ${s}」没写内容`);
  }
  if (PJ.cfg.subs && secs['分镜头台本']) {
    const n = fs.readFileSync(path.join(PJ.dir, PJ.cfg.subs), 'utf8').split('-->').length - 1;   // 字幕有几句
    const got = new Set();
    for (const m of secs['分镜头台本'].matchAll(/第\s*(\d+)\s*(?:[～~\-–—至到]\s*(?:第\s*)?(\d+))?\s*句/g)) {
      const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
      for (let i = a; i <= b; i++) got.add(i);
    }
    const miss = [];
    for (let i = 1; i <= n; i++) if (!got.has(i)) miss.push(i);
    if (miss.length) bad.push(`分镜头台本没写到第 ${miss.slice(0, 20).join('、')}${miss.length > 20 ? '…' : ''} 句（共 ${miss.length} 句没写；每个镜头写「第 N 句」或「第 N～M 句」）`);
  }
  if (bad.length) throw new Error(`${where} 不齐，补完再跑（格式见 references/流程/导演案头工作.md）：\n  ${bad.join('\n  ')}`);
  console.log(`动画大纲齐全：四节都在${PJ.cfg.subs ? '，分镜头台本写到了每一句' : ''}`);
}

// ---------- 抽帧检查（直接从引擎出单帧 PNG，不用渲染整片） ----------
async function checkFrames(times) {
  const dir = path.join(PJ.build, 'check');
  fs.mkdirSync(dir, { recursive: true });
  const srv = await startServer();
  const { browser, page, logs } = await openPage(srv.address().port);
  const t0 = Date.now();
  for (const t of times) {
    const r = await page.evaluate(async (tt) => {              // 画这一帧顺便量尺（旧版引擎快照没有 measureFrame，只抽帧）
      if (typeof window.measureFrame !== 'function') return { b64: await window.framePNG(tt), m: null };
      const m = await window.measureFrame(tt);
      return { b64: document.querySelector('canvas').toDataURL('image/png').slice(22), m };
    }, t);
    const f = path.join(dir, `f_${t.toFixed(2).padStart(7, '0')}.png`);
    fs.writeFileSync(f, Buffer.from(r.b64, 'base64'));
    console.log(f);
    if (r.m) printMeasure(r.m);
  }
  console.log(`抽帧 ${times.length} 张，耗时 ${Date.now() - t0} ms`);
  const missing = await page.evaluate(() => window.getMissing());
  if (missing.length) console.log('缺失资源:', missing.join(', '));
  if (logs.length) console.log('页面警告:\n' + [...new Set(logs)].slice(0, 30).join('\n'));
  await browser.close(); srv.close();
  const rules = docSection(QUALITY_DOC, '5 条要求');          // 看图的这一刻把要对照的各条摆在眼前，结论按部门写进本稿的检查记录
  if (rules) console.log(`\n对照 references/规范/画面质量要求.md「5 条要求」：\n${rules}`);
  const layout = docSection(LAYOUT_DOC, '5 条要求');
  if (layout) console.log(`\n对照 references/规范/画面排版和素材检查.md「5 条要求」：\n${layout}`);
  const lecture = isLecture() ? docSection(LECTURE_DOC, '5 条做法') : null;   // 讲解类再把表现方法摆在眼前，结论写进检查记录对应的行
  if (lecture) console.log(`\n讲解类（开场核对 readAll 为 true），再对照 references/规范/讲解视频画面要求.md「5 条做法」：\n${lecture}`);
  const rep = isReplicate() ? docSection(REPLICATE_DOC, '标准') : null;   // 逐帧复刻的项目再把复刻标准摆在眼前，这段的结论写进「复刻」行（范围外的段写「不用」加原因）
  if (rep) console.log(`\n逐帧复刻（开场核对有 replicate），复刻范围内的段再对照 references/规范/逐帧复刻标准.md「标准」，对比的数见 replicate_check.py 菜单 3 的报告：\n${rep}`);
  const record = fs.existsSync(RECORD_DOC) ? fs.readFileSync(RECORD_DOC, 'utf8').replace(/^﻿/, '').trim() : null;   // 怎么写、哪条写哪行，整份打印
  if (record) console.log(`\n怎么写（references/流程/画面检查记录.md）：\n${record}`);
  if (rules) console.log(`\n→ 按部门把这段的结论写进 ${ENG_DIR}/${PJ.draftName}/${CHECK_RECORD}（各部门审什么见 references/流程/部门分工.md「部门」），写完才算查过`);
}

// 量尺（菜单 3 每帧附带）：引擎画这一帧时登记的每段字实际多高（draw.js 的 txt）、每处素材推近了几倍（clip.js 的 drawView），字高不够的和素材的倍数列出来；只报告，是不是要观众读的字由人定
function printMeasure(m) {
  const txts = m.filter(x => x.kind === 'txt'), views = m.filter(x => x.kind === 'view');
  const small = txts.filter(x => x.px < TEXT_MIN_PX);
  const lines = small.map(x => `    字高 ${x.px} 像素（不到 ${TEXT_MIN_PX}）：「${x.text}」在 (${x.x}, ${x.y})`);
  for (const v of views) lines.push(`    素材 ${v.key} 推近 ${v.sc} 倍：取源图 [${v.v.join(', ')}] 画到 [${v.box.join(', ')}]；源图里的字要 ${Math.ceil(TEXT_MIN_PX / v.sc)} 像素高以上，在画面上才够 ${TEXT_MIN_PX}`);
  console.log(`  量尺：自己画的字 ${txts.length} 处${small.length ? `，${small.length} 处不到 ${TEXT_MIN_PX} 像素高（要观众读的才算问题）` : txts.length ? '，都够高' : ''}；素材取景 ${views.length} 处${lines.length ? '\n' + lines.join('\n') : ''}`);
}

// ---------- 接缝筛查（菜单 15）：一段里每 0.2 秒看 1 帧，相邻帧比亮度差，筛出黑场、空屏、场景内的突跳、长时间不动，场景起止点再逐帧看 3 帧；可疑处前后帧拼成总览图放 中间文件/seam/，只报告不改 ----------
// 替人一帧帧翻（规范/画面排版和素材检查.md「切换」「视频素材」说的 0.2 秒一帧）：切换点多的段先跑它，再按总览图去看可疑处；计划内的切换（场景、元素的起止点附近）只数、只列，顺便给导演案头数切换点用
async function seamCheck() {
  const inp = await ask(`起止秒（场景脚本里的时间，如 0,106.1；回车=全片 0,${PJ.cfg.duration}）: `);
  const [a, b] = inp ? inp.split(',').map(Number) : [0, PJ.cfg.duration];
  if (!(a >= 0 && b > a)) throw new Error('起止秒要写成 起,止，止要大于起');
  const dir = path.join(PJ.build, SEAM_DIR);
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) if (/\.(png|txt)$/.test(f)) fs.unlinkSync(path.join(dir, f));   // 上次的结果清掉，免得新旧混着看
  const srv = await startServer();
  const { browser, page, logs } = await openPage(srv.address().port);
  const old = !await page.evaluate(() => typeof window.getBounds === 'function');   // 旧版引擎快照没有这个接口：照样筛，只是分不出计划内的切换
  const bounds = old ? { scenes: [], els: [], cuts: [] } : await page.evaluate(() => window.getBounds());
  const near = (t, list) => list.some(([x, y]) => Math.abs(t - x) < SEAM_NEAR || Math.abs(t - y) < SEAM_NEAR);
  const inCut = (t) => bounds.cuts.some(([x, y]) => t > x && t < y);
  const tMax = PJ.cfg.duration - 1 / FPS;
  const sig = (t) => page.evaluate(async (tt) => {            // 画这一帧，缩成 96 像素宽的小图算亮度：平均、起伏（标准差）、和上一帧的平均差
    if (window.renderOnly) await window.renderOnly(tt); else await window.framePNG(tt);
    const cv = document.querySelector('canvas'), sw = 96, sh = Math.round(sw * cv.height / cv.width);
    const c = window.__seam || (window.__seam = document.createElement('canvas'));
    c.width = sw; c.height = sh;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(cv, 0, 0, sw, sh);
    const d = g.getImageData(0, 0, sw, sh).data, n = sw * sh, lum = new Float32Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) { lum[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]; sum += lum[i]; }
    const mean = sum / n;
    let v = 0;
    for (let i = 0; i < n; i++) v += (lum[i] - mean) ** 2;
    const prev = window.__seamPrev;
    let diff = null;
    if (prev) { let s = 0; for (let i = 0; i < n; i++) s += Math.abs(lum[i] - prev[i]); diff = s / n; }
    window.__seamPrev = lum;
    return { mean, sd: Math.sqrt(v / n), diff };
  }, t);
  const resetPrev = () => page.evaluate(() => { window.__seamPrev = null; });
  const ts = Array.from({ length: Math.floor((b - a) / SEAM_STEP + 1e-6) + 1 }, (_, k) => +(a + k * SEAM_STEP).toFixed(3)).filter(t => t <= tMax);
  console.log(`${a}～${b} 秒，每 ${SEAM_STEP} 秒看 1 帧，共 ${ts.length} 帧…`);
  const t0 = Date.now();
  const S = [];                                               // 每个采样点 {t, prevT 上一个比过的点, mean, sd, diff}
  await resetPrev();
  let lastT = null;
  for (const [i, t] of ts.entries()) {
    if (inCut(t)) { await resetPrev(); lastT = null; continue; }   // 剪掉的段不看，两边的帧也不比（成片里本来就是一刀）
    S.push({ t, prevT: lastT, ...(await sig(t)) });
    lastT = t;
    if (i && i % 500 === 0) console.log(`  ${i}/${ts.length} 帧，${((Date.now() - t0) / 1000).toFixed(0)} 秒`);
  }
  const dark = (s) => s.mean < SEAM_DARK, flat = (s) => s.sd < SEAM_FLAT;
  const findings = [];                                        // {kind, t0, t1, ...}
  let run = null;                                             // 黑场 / 空屏：连着的并成一段
  const endRun = () => { if (run) findings.push(run); run = null; };
  for (const s of S) {
    const k = dark(s) ? '黑场' : flat(s) ? '空屏' : null;
    if (k && run && run.kind === k && s.prevT === run.t1) run.t1 = s.t;
    else { endRun(); if (k) run = { kind: k, t0: s.t, t1: s.t }; }
  }
  endRun();
  const switches = [];                                        // 计划内的切换（换场、元素进出）：只数、只列
  for (const s of S) {
    if (s.diff === null || s.diff < SEAM_JUMP) continue;
    const where = near(s.t, bounds.scenes) || near(s.prevT, bounds.scenes) ? '换场' : near(s.t, bounds.els) || near(s.prevT, bounds.els) ? '元素进出' : null;
    if (where) switches.push({ t: s.t, diff: s.diff, where });
    else findings.push({ kind: '突跳', t0: s.prevT, t1: s.t, diff: s.diff });
  }
  let st = null;                                              // 长时间不动（黑场、空屏那种不动已经单独列了，不重复算）
  const endStill = () => { if (st && st.t1 - st.t0 >= SEAM_STILL) findings.push({ kind: '不动', t0: st.t0, t1: st.t1 }); st = null; };
  for (const s of S) {
    const quiet = s.diff !== null && s.diff < SEAM_MOVE && !dark(s) && !flat(s);
    if (quiet && st && s.prevT === st.t1) st.t1 = s.t;
    else { endStill(); if (quiet) st = { t0: s.prevT, t1: s.t }; }
  }
  endStill();
  // 场景起止点逐帧看 3 帧（前一帧、这一帧、后一帧）：两个场景之间差一帧没盖住，就是一帧黑场，0.2 秒一帧抽不到
  const edges = [...new Set(bounds.scenes.flat().map(t => +t.toFixed(3)))].filter(t => t > a && t < b).sort((x, y) => x - y);
  for (const tb of edges) {
    const bad = [];
    for (const t of [tb - 1 / FPS, tb, tb + 1 / FPS]) {
      if (t < 0 || t > tMax || inCut(t)) continue;
      const r = await sig(t);
      if (dark(r) || flat(r)) bad.push({ t, kind: dark(r) ? '黑场' : '空屏' });
    }
    if (bad.length && !findings.some(f => (f.kind === '黑场' || f.kind === '空屏') && tb >= f.t0 - SEAM_STEP && tb <= f.t1 + SEAM_STEP))   // 已经在一段黑场、空屏里的不重复列
      findings.push({ kind: '边界' + bad[0].kind, t0: bad[0].t, t1: bad.at(-1).t, tb, frames: bad.length });
  }
  findings.sort((x, y) => x.t0 - y.t0);
  const fr = 1 / FPS, cl = (t) => Math.min(Math.max(0, t), tMax);
  const rows = findings.map((f, i) => {                      // 每处可疑一行 5 帧：突跳是跳前 3 帧、跳后 2 帧；边界黑场逐帧；一段黑场、空屏、不动看起止和中间
    const ts5 = f.kind === '突跳' ? [f.t0 - 2 * SEAM_STEP, f.t0 - SEAM_STEP, f.t0, f.t1, f.t1 + SEAM_STEP]
      : f.kind.startsWith('边界') ? [f.tb - 2 * fr, f.tb - fr, f.tb, f.tb + fr, f.tb + 2 * fr]
        : [f.t0 - SEAM_STEP, f.t0, (f.t0 + f.t1) / 2, f.t1, f.t1 + SEAM_STEP];
    const cap = f.kind === '突跳' ? `突跳 ${f.t0.toFixed(1)}→${f.t1.toFixed(1)} 秒（亮度差 ${f.diff.toFixed(0)}）`
      : f.kind.startsWith('边界') ? `场景边界 ${f.tb.toFixed(3)} 秒附近有 ${f.frames} 帧${f.kind.slice(2)}`
        : f.kind === '不动' ? `${(f.t1 - f.t0).toFixed(1)} 秒没动 ${f.t0.toFixed(1)}～${f.t1.toFixed(1)} 秒`
          : `${f.kind} ${f.t0.toFixed(1)}～${f.t1.toFixed(1)} 秒`;
    f.cap = cap; f.sheet = `接缝_${String(Math.floor(i / SEAM_ROWS) + 1).padStart(2, '0')}.png`; f.row = i % SEAM_ROWS + 1;
    return { cap: `${i + 1}. ${cap}`, ts: ts5.map(cl) };
  });
  for (let k = 0; k < rows.length; k += SEAM_ROWS) {
    const b64 = await page.evaluate(async ({ rows }) => {
      const cv = document.querySelector('canvas'), CAP = 44, fw = Math.round(cv.width / 4), fh = Math.round(cv.height / 4);
      const sheet = document.createElement('canvas');
      sheet.width = fw * 5; sheet.height = (fh + CAP) * rows.length;
      const g = sheet.getContext('2d');
      g.fillStyle = '#151515'; g.fillRect(0, 0, sheet.width, sheet.height);
      await document.fonts.load('bold 24px "Noto Sans SC"');
      g.textBaseline = 'middle';
      for (const [ri, r] of rows.entries()) {
        const y = ri * (fh + CAP);
        g.fillStyle = '#ffd23f'; g.font = 'bold 24px "Noto Sans SC"'; g.textAlign = 'left';
        g.fillText(r.cap, 8, y + CAP / 2);
        for (const [i, t] of r.ts.entries()) {
          if (window.renderOnly) await window.renderOnly(t); else await window.framePNG(t);
          const x = i * fw;
          g.drawImage(cv, x, y + CAP, fw, fh);
          g.fillStyle = 'rgba(0,0,0,0.65)'; g.fillRect(x + 4, y + CAP + fh - 30, 96, 26);   // 每帧左下角写时间
          g.fillStyle = '#fff'; g.font = 'bold 20px "Noto Sans SC"'; g.textAlign = 'left';
          g.fillText(t.toFixed(2), x + 10, y + CAP + fh - 17);
          g.strokeStyle = '#000'; g.lineWidth = 3; g.strokeRect(x, y + CAP, fw, fh);
        }
      }
      return sheet.toDataURL('image/png').slice(22);
    }, { rows: rows.slice(k, k + SEAM_ROWS) });
    fs.writeFileSync(path.join(dir, findings[k].sheet), Buffer.from(b64, 'base64'));
  }
  const missing = await page.evaluate(() => window.getMissing());
  await browser.close(); srv.close();
  const byWhere = (w) => switches.filter(s => s.where === w).length;
  const lines = [`接缝筛查 ${a}～${b} 秒（每 ${SEAM_STEP} 秒 1 帧，看了 ${S.length} 帧，场景边界 ${edges.length} 处各逐帧看了 3 帧${old ? '；旧版引擎分不出计划内的切换，突跳里含换场' : ''}）`,
    `计划内的切换 ${switches.length} 处（换场 ${byWhere('换场')}、元素进出 ${byWhere('元素进出')}）：${switches.map(s => s.t.toFixed(1)).join('、') || '无'}`,
    `要看的可疑处 ${findings.length} 处${findings.length ? `，总览图在 ${path.join(dir, '接缝_*.png')}：` : ''}`,
    ...findings.map((f, i) => `  ${i + 1}. ${f.cap}  → ${f.sheet} 第 ${f.row} 行`),
    `判断标准：黑场=平均亮度<${SEAM_DARK}，空屏=亮度起伏<${SEAM_FLAT}，突跳=相邻帧亮度差>${SEAM_JUMP} 且不在场景、元素起止点 ${SEAM_NEAR} 秒内，不动=连续 ${SEAM_STILL} 秒帧差<${SEAM_MOVE}；只是筛出来给人看，是不是问题要看图定`];
  if (missing.length) lines.push(`缺失资源: ${missing.join(', ')}`);
  fs.writeFileSync(path.join(dir, '接缝筛查.txt'), lines.join('\n') + '\n');
  console.log(lines.join('\n'));
  console.log(`结果已写 ${path.join(dir, '接缝筛查.txt')}  用时 ${((Date.now() - t0) / 60000).toFixed(1)} 分钟`);
  if (logs.length) console.log('页面警告:\n' + [...new Set(logs)].slice(0, 30).join('\n'));
}

// ---------- 改动预览图和美术设定预览页（菜单 12） ----------
// 改动预览图：按用户意见改了画面后，把改动处的几帧拼成一张图放顶层，每帧上面写时间和说明，给用户看改对没有
// 美术设定预览页（标题「样张<版本>」）：第 5 步第 3 小步给用户看的，每版至少 SAMPLE_MIN_PAGES 页，每页按画布原尺寸单独一张（上方一条写页号、时间、说明），出到顶层 <第X稿>美术设定/版本<版本>_<页>.png；
//   只加载这一版的样张脚本 场景脚本/样张<版本>.js 和不以「样张」开头的公用脚本（startServer 按 SAMPLE_ONLY 过滤 scripts）；这一版上次出的页先删掉再出
let SAMPLE_ONLY = null;                                      // 正在出哪一版的预览页（版本名），不出时为 null
async function changePreview() {
  const title = (await ask(`标题（改了哪里，放进文件名，如 第59句；出美术设定预览页就输入 ${SAMPLE_TAG}+版本名，如 ${SAMPLE_TAG}A）: `)).replace(/[\\/:*?"<>|\s]+/g, '');
  if (!title) throw new Error('要输入标题');
  const sample = title.startsWith(SAMPLE_TAG);               // 样张<版本>：美术设定预览页；其余是改动预览图
  const ver = sample ? title.slice(SAMPLE_TAG.length) : null;
  if (sample && !ver) throw new Error(`出美术设定预览页要带版本名，如 ${SAMPLE_TAG}A、${SAMPLE_TAG}B、${SAMPLE_TAG}C（至少 3 版、每版至少 ${SAMPLE_MIN_PAGES} 页，见 references/流程/导演案头工作.md「美术设定」）`);
  if (sample) {
    const want = `${SAMPLE_TAG}${ver}.js`;
    if (!(PJ.cfg.scripts || []).some(s => path.basename(s) === want)) throw new Error(`project.json 的 scripts 里没有这一版的样张脚本 ${SCENE_DIR}/${want}：每版一个脚本都填进 scripts，出图时只加载这一版的和不以「${SAMPLE_TAG}」开头的公用脚本`);
    SAMPLE_ONLY = ver;
  }
  console.log(sample ? `逐行输入每一页：秒数 + 空格 + 这一页的说明（场景脚本里的时间；5 页各是什么见 references/流程/导演案头工作.md「美术设定」），空行结束` : '逐行输入时间点：秒数 + 空格 + 这一帧的说明（场景脚本里的时间），空行结束');
  const pts = [];
  for (let line; (line = await ask(sample ? '页: ' : '时间点: '));) {
    const m = line.match(/^(\d+(?:\.\d+)?)\s*(.*)$/);
    if (!m) throw new Error(`这行格式不对：${line}（要写成 秒数 空格 说明，如 148.2 看到第三段就停住）`);
    pts.push({ t: Number(m[1]), cap: m[2] });
  }
  if (!pts.length) throw new Error('没有输入时间点');
  if (sample && pts.length < SAMPLE_MIN_PAGES) throw new Error(`美术设定预览页每版至少 ${SAMPLE_MIN_PAGES} 页，现在只输入了 ${pts.length} 页（哪几页见 references/流程/导演案头工作.md「美术设定」）`);
  const draftTag = PJ.draftName.replace(/文件$/, '');        // 第一稿文件 → 第一稿
  const srv = await startServer();
  const { browser, page, logs } = await openPage(srv.address().port);
  if (sample) {
    const dir = path.join(WORK, `${draftTag}${SAMPLE_DIR_TAG}`);
    fs.mkdirSync(dir, { recursive: true });
    const oldRe = new RegExp(`^版本${ver.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}_\\d+\\.png$`);
    const olds = fs.readdirSync(dir).filter(f => oldRe.test(f));
    for (const f of olds) fs.unlinkSync(path.join(dir, f));   // 这一版上次出的页全换掉，免得页数少了旧图还留着
    for (const [i, p] of pts.entries()) {
      const b64 = await page.evaluate(async ({ p, i, cap }) => {
        const cv = document.querySelector('canvas');
        await window.framePNG(p.t);                            // 这一帧画到画布上（返回的 PNG 不用）
        const sheet = document.createElement('canvas');
        sheet.width = cv.width; sheet.height = cv.height + cap;
        const g = sheet.getContext('2d');
        g.fillStyle = '#151515'; g.fillRect(0, 0, sheet.width, sheet.height);
        g.drawImage(cv, 0, cap);
        await document.fonts.load('bold 30px "Noto Sans SC"');
        const ds = Math.round(p.t * 10);
        const label = `第 ${i + 1} 页  ${Math.floor(ds / 600)}:${((ds % 600) / 10).toFixed(1).padStart(4, '0')}  ${p.cap}`.trim();
        let size = 30;
        do g.font = `bold ${size}px "Noto Sans SC"`; while (g.measureText(label).width > sheet.width - 24 && --size > 14);
        g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(label, sheet.width / 2, cap / 2);
        return sheet.toDataURL('image/png').slice(22);
      }, { p, i, cap: SAMPLE_CAP });
      const out = path.join(dir, `版本${ver}_${i + 1}.png`);
      fs.writeFileSync(out, Buffer.from(b64, 'base64'));
      console.log(out);
    }
    console.log(`美术设定预览页 版本${ver}（${pts.length} 页，每页按画布原尺寸）：${dir}${olds.length ? `（换掉了这一版的 ${olds.length} 张旧图）` : ''}；至少 3 版都出好再请用户选`);
    const missing = await page.evaluate(() => window.getMissing());
    if (missing.length) console.log('缺失资源:', missing.join(', '));
    if (logs.length) console.log('页面警告:\n' + [...new Set(logs)].slice(0, 30).join('\n'));
    await browser.close(); srv.close();
    SAMPLE_ONLY = null;
    return;
  }
  const out = path.join(WORK, `${draftTag}${CHANGE_TAG}_${title}.png`);
  const had = fs.existsSync(out);
  const b64 = await page.evaluate(async ({ pts, cols }) => {
    const cv = document.querySelector('canvas'), CAP = 64;      // CAP：每帧上面写说明的那条的高度
    const fw = Math.round(cv.width / 2), fh = Math.round(cv.height / 2), n = Math.min(cols, pts.length);
    const sheet = document.createElement('canvas');
    sheet.width = fw * n; sheet.height = (fh + CAP) * Math.ceil(pts.length / n);
    const g = sheet.getContext('2d');
    g.fillStyle = '#151515'; g.fillRect(0, 0, sheet.width, sheet.height);
    await document.fonts.load('bold 30px "Noto Sans SC"');
    for (const [i, p] of pts.entries()) {
      await window.framePNG(p.t);                              // 这一帧画到画布上（返回的 PNG 不用）
      const x = (i % n) * fw, y = Math.floor(i / n) * (fh + CAP);
      g.drawImage(cv, x, y + CAP, fw, fh);
      const ds = Math.round(p.t * 10);                         // 按 0.1 秒取整再拆分秒，免得 59.96 写成 0:60.0
      const label = `${Math.floor(ds / 600)}:${((ds % 600) / 10).toFixed(1).padStart(4, '0')} ${p.cap}`.trim();
      let size = 30;
      do g.font = `bold ${size}px "Noto Sans SC"`; while (g.measureText(label).width > fw - 24 && --size > 14);   // 说明太长就缩小字号
      g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(label, x + fw / 2, y + CAP / 2);
      g.strokeStyle = '#000'; g.lineWidth = 4; g.strokeRect(x, y, fw, fh + CAP);   // 格子之间的分隔线
    }
    return sheet.toDataURL('image/png').slice(22);
  }, { pts, cols: CHANGE_COLS[PJ.cfg.orientation] });
  fs.writeFileSync(out, Buffer.from(b64, 'base64'));
  console.log(`改动预览图（${pts.length} 帧）：${out}${had ? '（换掉了同名的旧图）' : ''}`);
  const missing = await page.evaluate(() => window.getMissing());
  if (missing.length) console.log('缺失资源:', missing.join(', '));
  if (logs.length) console.log('页面警告:\n' + [...new Set(logs)].slice(0, 30).join('\n'));
  await browser.close(); srv.close();
}

// ---------- 封面（第 7 步）：工程文件/封面制作/ 里号最大的 封面_<版本号>.js 按输入的比例各画一张，出到顶层 <片名>_封面_<比例>_<版本号>.jpg ----------
// 封面脚本在当前稿的动画页面里、所有场景脚本之后加载，提供 drawCover(g, w, h, size)：画布已换成这个比例的尺寸（w×h），场景脚本里的函数、图片都能用
// 不放进 project.json、场景脚本/：改封面不会让已渲好的画面作废；图名带版本号，旧版的图不会被盖掉
async function exportCovers() {
  const names = Object.keys(COVER_SIZES).join('、');
  const sizes = (await ask(`封面比例（逗号分隔，可选 ${names}）: `)).split(/[,，、\s]+/).filter(Boolean);
  if (!sizes.length) throw new Error(`要输入封面比例，如 4比3,3比4（可选 ${names}）`);
  const bad = sizes.filter(s => !COVER_SIZES[s]);
  if (bad.length) throw new Error(`认不出的比例：${bad.join('、')}（只能是 ${names}）`);
  const dir = path.join(WORK, ENG_DIR, COVER_DIR);
  const vers = fs.existsSync(dir) ? fs.readdirSync(dir).map(f => COVER_RE.exec(f)).filter(Boolean).map(m => +m[1]) : [];
  if (!vers.length) throw new Error(`没有封面脚本：要先建 ${dir}，写第一版 封面_1.js（之后每改一版另存 封面_2.js……）`);
  const ver = Math.max(...vers);
  const sp = path.join(dir, `封面_${ver}.js`);
  console.log(`封面脚本：第 ${ver} 版 ${sp}`);
  const srv = await startServer();
  const { browser, page, logs } = await openPage(srv.address().port);
  await page.evaluate(() => window.framePNG(0));               // 先走一帧，图片、字体都备好
  await page.addScriptTag({ content: fs.readFileSync(sp, 'utf8') });
  if (!await page.evaluate(() => typeof drawCover === 'function'))   // 脚本加载出错（如和场景脚本重名）也会走到这里，带上页面报错
    throw new Error(`封面脚本没加载成功，或里面没有 drawCover(g, w, h, size) 函数：${sp}${logs.length ? '\n页面报错:\n' + [...new Set(logs)].join('\n') : ''}`);
  for (const size of sizes) {
    const [w, h] = COVER_SIZES[size];
    await page.evaluate(async ({ w, h, size }) => {
      const cv = document.querySelector('canvas');
      cv.width = w; cv.height = h;                               // 换成封面尺寸（画布状态跟着重置）
      const g = cv.getContext('2d');
      g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1;
      await drawCover(g, w, h, size);
    }, { w, h, size }).catch(e => { throw new Error(`画 ${size} 封面出错：${e.message}`); });
    let buf = null, q = 0;
    for (q of COVER_Q) {
      const b64 = await page.evaluate((qq) => document.querySelector('canvas').toDataURL('image/jpeg', qq).slice(23), q);
      buf = Buffer.from(b64, 'base64');
      if (buf.length <= COVER_MAX) break;
    }
    const out = path.join(WORK, `${PJ.cfg.name}_封面_${size}_${ver}.jpg`);
    const had = fs.existsSync(out);
    fs.writeFileSync(out, buf);
    const over = buf.length > COVER_MAX ? `，降到最低质量还是超过 ${COVER_MAX / 1048576}MB，画面细碎的纹理要减少` : '';
    console.log(`封面 ${size}（${w}×${h}）：${out}  ${(buf.length / 1048576).toFixed(2)}MB，质量 ${q}${had ? `（换掉了第 ${ver} 版同名的旧图）` : ''}${over}`);
  }
  const missing = await page.evaluate(() => window.getMissing());
  if (missing.length) console.log('缺失资源:', missing.join(', '));
  if (logs.length) console.log('页面警告:\n' + [...new Set(logs)].slice(0, 30).join('\n'));
  await browser.close(); srv.close();
}

// ---------- 导出音效事件表（给 make_audio.py 合成音效轨） ----------
async function exportSfx() {
  const srv = await startServer();
  const { browser, page } = await openPage(srv.address().port);
  const list = await page.evaluate(() => window.getSfx());
  const f = path.join(PJ.build, 'sfx_events.json');
  fs.writeFileSync(f, JSON.stringify(list, null, 0));
  const kinds = {};
  for (const s of list) kinds[s.name] = (kinds[s.name] || 0) + 1;
  console.log(`已导出 ${list.length} 个音效事件 → ${f}\n`, kinds);
  const sp = await page.evaluate(() => window.getSamples());    // 音频采样（游戏原声、实机原声）+ 配乐闪避
  fs.writeFileSync(path.join(PJ.build, 'samples.json'), JSON.stringify(sp, null, 0));
  console.log(`已导出 ${sp.samples.length} 个采样事件、${sp.ducks.length} 段配乐闪避 → samples.json`);
  await browser.close(); srv.close();
}

// ---------- 抽取实机片段帧（project.json 的 clips → 中间文件/clips/<键名>/f_00001.jpg…，30 帧/秒） ----------
function extractClips() {
  const clips = PJ.cfg.clips || {};
  const keys = Object.keys(clips);
  if (!keys.length) { console.log('project.json 里没有 clips'); return; }
  for (const k of keys) {
    const c = clips[k], dir = path.join(PJ.build, 'clips', k), sig = JSON.stringify(c);
    const mark = path.join(dir, 'done.json');
    if (fs.existsSync(mark) && fs.readFileSync(mark, 'utf8') === sig) { console.log(`[${k}] 已是最新，跳过`); continue; }
    fs.rmSync(dir, { recursive: true, force: true });           // 只清本工具生成的帧目录
    fs.mkdirSync(dir, { recursive: true });
    const vf = [c.crop ? `crop=${c.crop[2]}:${c.crop[3]}:${c.crop[0]}:${c.crop[1]}` : null, `fps=${FPS}`].filter(Boolean).join(',');   // crop 按 [x,y,w,h] 写
    const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-ss', String(c.ss), '-i', path.join(PJ.dir, c.file), '-t', String(c.dur),
      '-vf', vf, '-q:v', '2', path.join(dir, 'f_%05d.jpg')], { stdio: 'inherit' });
    if (r.status !== 0) throw new Error(`[${k}] 抽帧失败`);
    fs.writeFileSync(mark, sig);
    console.log(`[${k}] ${fs.readdirSync(dir).filter(f => f.endsWith('.jpg')).length} 帧`);
  }
}

// ---------- 出片（按出片格式标准：渲染母版 + 混音 → 超过 5 分钟缩到 720P（横竖版一样），5 分钟以内不缩）：无字幕版（要放进剪辑软件再加工时用）；有字幕的项目再出一版烧好字幕的 ----------
function mediaDur(f) {                                        // ffprobe 读媒体时长（秒），读不出返回 NaN
  const r = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f], { encoding: 'utf8' });
  return Number((r.stdout || '').trim());
}
function encodeFinal(v, a, out, size, subs = '') {            // size：缩放到的 [宽, 高]，null 不缩
  const t0 = Date.now();
  const vf = [size ? `scale=${size[0]}:${size[1]}:flags=lanczos` : '', subs].filter(Boolean).join(',');
  const r = spawnSync('ffmpeg', ['-v', 'error', '-stats', '-stats_period', '15', '-y', '-i', v, '-i', a, '-map', '0:v', '-map', '1:a',
    ...(vf ? ['-vf', vf] : []), ...X264_STD, '-r', String(FPS), ...AUDIO_STD, '-shortest', '-movflags', '+faststart', out],
  { stdio: 'inherit', cwd: PJ.build });                         // 在中间文件目录里跑：字幕滤镜用相对路径，免转义
  if (r.status !== 0) throw new Error(`${path.basename(out)} 出片失败，退出码 ${r.status}`);
  console.log(`完成：${out}  用时 ${((Date.now() - t0) / 60000).toFixed(1)} 分钟`);
}
function exportFinal() {
  const v = path.join(PJ.build, 'video_noaudio.mp4'), a = path.join(PJ.build, 'mix.wav');
  for (const f of [v, a]) if (!fs.existsSync(f)) throw new Error('缺少 ' + f + '（先渲染全片、做完混音）');
  const dur = mediaDur(v);
  if (!(dur > 0)) throw new Error('读不出母版时长: ' + v);
  const size = dur > SMALL_AFTER ? SMALL_SIZE[PJ.cfg.orientation] : null;   // 5 分钟以内不缩
  console.log(`全片 ${dur.toFixed(1)} 秒，成片 ${(size || CANVAS[PJ.cfg.orientation]).join('×')}`);
  const n = outSeq() + 1;                                     // 新序号 = 已有最大序号 + 1，两版同号
  encodeFinal(v, a, outFile(n), size);
  if (!PJ.cfg.subs) return;
  const burn = burnFile(path.join(PJ.dir, PJ.cfg.subs), PJ.build, 'burn', PJ.cfg.orientation);
  encodeFinal(v, a, subFile(n), size, subFilter(burn, PJ.cfg.orientation));
}
// 烧字幕用的文件：横版把 SRT 的每条并成一行存成 <base>.srt，竖版转成 <base>.ass；都放 dir 里、用简单文件名，免得路径里的特殊字符要转义；返回文件名
function burnFile(srt, dir, base, orientation) {
  const txt = fs.readFileSync(srt, 'utf8');
  if (orientation === '竖版') {
    fs.writeFileSync(path.join(dir, `${base}.ass`), srtToPortraitAss(txt, SUB_FONT));
    return `${base}.ass`;
  }
  fs.writeFileSync(path.join(dir, `${base}.srt`), landscapeSrt(txt));
  return `${base}.srt`;
}
// 横版字幕只放一行：一行放得下 30 个字、不会拆词，字幕区（底部留空 160）也只够一行；字幕里手动换的行并成一行（两边都是英文数字时中间补空格）
function landscapeSrt(txt) {
  return txt.replace(/^﻿/, '').replace(/\r/g, '').split(/\n\s*\n/).map(blk => {
    const ls = blk.split('\n'), k = ls.findIndex(l => l.includes('-->'));
    if (k < 0) return blk;
    const text = ls.slice(k + 1).map(l => l.trim()).filter(Boolean)
      .reduce((a, l) => a + (/[\x21-\x7e]$/.test(a) && /^[\x21-\x7e]/.test(l) ? ' ' : '') + l, '');
    return [...ls.slice(0, k + 1), text].join('\n');
  }).join('\n\n') + '\n';
}
function subFilter(file, orientation) {                       // 烧字幕滤镜：file 是 ffmpeg 运行目录里的简单文件名
  const fd = SUB_FONT_DIR.replace(/\\/g, '/').replace(/:/g, '\\:');   // 字体目录用绝对路径（skill 和工作目录可能不在同一个盘），盘符冒号要转义
  return orientation === '竖版' ? `subtitles=${file}:fontsdir='${fd}'` : `subtitles=${file}:fontsdir='${fd}':force_style='${SUB_STYLE}'`;
}

// ---------- 配音字幕预览（菜单 11）：第 4 步对齐后（只有 B），深灰底 + 烧好的字幕 + 配音合成一个视频放顶层，给用户看字幕和配音对不对得上 ----------
// 配音、字幕取 工程文件/ 里的（A1、B 对齐好的，A2 剪映导出的），和菜单 0 初始化口播类时找的一样
async function previewVoice() {
  const orientation = checkOrientation();
  const voice = await findOne(ENG, AUDIO_EXT, '配音'), srt = await findOne(ENG, ['.srt'], '字幕', notDraft);
  if (!voice || !srt) throw new Error(`${ENG_DIR}/ 里要有对齐好的配音和字幕（.srt，初版不算）：这个预览只给 B 现成配音用，先把配音和字幕对齐好，出成 ${ENG_DIR}/配音.wav、字幕.srt`);
  const dur = mediaDur(path.join(ENG, voice));
  if (!(dur > 0)) throw new Error('读不出配音时长: ' + voice);
  const out = path.join(WORK, PREVIEW_FILE);
  if (fs.existsSync(out) && (await ask(`${PREVIEW_FILE} 已存在，覆盖吗？（输入 y 覆盖，其他取消）: `)) !== 'y') { console.log('已取消'); return; }
  const n = fs.readFileSync(path.join(ENG, srt), 'utf8').split('-->').length - 1;
  console.log(`配音：${ENG_DIR}/${voice}（${dur.toFixed(1)} 秒）\n字幕：${ENG_DIR}/${srt}（${n} 条）\n开始合成预览…`);
  const tmp = burnFile(path.join(ENG, srt), ENG, 'preview_burn', orientation);   // 用完删掉
  const [w, h] = PREVIEW_SIZE[orientation];
  const r = spawnSync('ffmpeg', ['-v', 'error', '-stats', '-stats_period', '15', '-y', '-f', 'lavfi', '-i', `color=c=0x202020:s=${w}x${h}:r=${FPS}:d=${dur}`,
    '-i', voice, '-map', '0:v', '-map', '1:a', '-vf', subFilter(tmp, orientation), ...PREVIEW_X264, ...AUDIO_STD, '-shortest', '-movflags', '+faststart', out],
  { stdio: 'inherit', cwd: ENG });
  fs.unlinkSync(path.join(ENG, tmp));
  if (r.status !== 0) throw new Error(`${PREVIEW_FILE} 合成失败，退出码 ${r.status}`);
  console.log(`已生成：${out}`);
}

// ---------- 片段预览（菜单 14）：定标段（流程/导演案头工作.md「分镜头台本」）做完，渲这一段 + 截这一段的配音 + 烧字幕，缩成预览尺寸出顶层 <第X稿>预览_<起>-<止>.mp4 给用户看；还没有配乐音效 ----------
async function previewRange() {
  const [a, b] = (await ask('起止秒(如 0,106.1): ')).split(',').map(Number);
  if (!(a >= 0 && b > a)) throw new Error('起止秒要写成 起,止，止要大于起');
  const v = await renderAll(a, b);                              // 本稿 中间文件/片段_<起>_<止>.mp4（无声）
  const o = PJ.cfg.orientation, out = path.join(WORK, `${PJ.draftName.replace(/文件$/, '')}${SEG_PREVIEW_TAG}_${a}-${b}.mp4`);
  const args = ['-v', 'error', '-stats', '-stats_period', '15', '-y', '-i', v];
  if (PJ.cfg.voice) args.push('-ss', String(a), '-t', String(b - a), '-i', path.join(PJ.dir, PJ.cfg.voice), '-map', '0:v', '-map', '1:a');   // 配音只截这一段
  const vf = [`scale=${PREVIEW_SIZE[o].join(':')}:flags=lanczos`];
  if (PJ.cfg.subs) {                                            // 字幕整体前移到片段起点，烧进画面
    const shifted = path.join(PJ.build, 'preview_shift.srt');
    fs.writeFileSync(shifted, shiftSrt(fs.readFileSync(path.join(PJ.dir, PJ.cfg.subs), 'utf8'), a, b));
    vf.push(subFilter(burnFile(shifted, PJ.build, 'preview_burn', o), o));
  }
  const r = spawnSync('ffmpeg', [...args, '-vf', vf.join(','), ...PREVIEW_X264, ...(PJ.cfg.voice ? [...AUDIO_STD, '-shortest'] : ['-an']), '-movflags', '+faststart', out], { stdio: 'inherit', cwd: PJ.build });
  if (r.status !== 0) throw new Error(`${path.basename(out)} 合成失败，退出码 ${r.status}`);
  console.log(`已生成：${out}（${(b - a).toFixed(1)} 秒，有配音字幕、没有配乐音效）`);
}
// 字幕整体前移 a 秒，只留 a～b 里的条（跨边界的截到边界），序号重排
function shiftSrt(txt, a, b) {
  const fmtT = (s) => { const ms = Math.max(0, Math.round(s * 1000)); const p = (n, w) => String(n).padStart(w, '0'); return `${p(Math.floor(ms / 3600000), 2)}:${p(Math.floor(ms / 60000) % 60, 2)}:${p(Math.floor(ms / 1000) % 60, 2)},${p(ms % 1000, 3)}`; };
  const toS = (s) => { const m = s.match(/(\d+):(\d+):(\d+)[,.](\d+)/); return +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000; };
  let n = 0;
  return txt.replace(/^﻿/, '').replace(/\r/g, '').trim().split(/\n\s*\n/).map(blk => {
    const ls = blk.split('\n'), k = ls.findIndex(l => l.includes('-->'));
    if (k < 0) return null;
    const [s0, s1] = ls[k].split('-->').map(toS);
    if (s1 <= a || s0 >= b) return null;
    return [String(++n), `${fmtT(Math.max(s0, a) - a)} --> ${fmtT(Math.min(s1, b) - a)}`, ...ls.slice(k + 1)].join('\n');
  }).filter(Boolean).join('\n\n') + '\n';
}

// ---------- 成片质检：流信息 + 时长核对 + 全屏图片出现前后抽帧 + 均匀抽帧，拼成 3x3 总览图 ----------
async function qaFinal() {
  const srv = await startServer();
  const { browser, page } = await openPage(srv.address().port);
  const shows = await page.evaluate(() => window.getImageShows());
  const dur = await page.evaluate(() => window.DURATION);
  const clipSec = await page.evaluate(() => window.getClipSeconds());
  await browser.close(); srv.close();
  if (clipSec > 0) console.log(`实机画面在屏 ${clipSec.toFixed(1)} 秒，占全片 ${(clipSec / dur * 100).toFixed(1)}%`);
  if (!outSeq()) { console.log('没有找到成片，请先出片'); return; }
  const n = outSeq();                                         // 质检序号最大的那版（两版都核流信息和时长）
  for (const f of [outFile(n), subFile(n)].filter(f => fs.existsSync(f))) {
    const p = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size:stream=codec_name,width,height,r_frame_rate,sample_rate,channels', '-of', 'compact', f], { encoding: 'utf8' });
    const d = Number((p.stdout.match(/duration=([\d.]+)/) || [])[1]);
    const mb = Number((p.stdout.match(/size=(\d+)/) || [])[1]) / 1048576;
    console.log(`== ${path.basename(f)}  ${mb.toFixed(1)} MB  时长 ${d} 秒（工程 ${dur.toFixed(3)}，差 ${(d - dur).toFixed(3)}）\n${p.stdout.trim()}`);
  }
  const src = fs.existsSync(subFile(n)) ? subFile(n) : outFile(n);   // 抽帧用带字幕版（同时看字幕清不清楚）
  const pts = [];
  for (const s of shows) {                                    // 每张图：出现前、刚出现、快结束、结束后
    pts.push([s.t0 - 0.1, `${s.key} before`], [s.t0 + 0.1, `${s.key} in`], [s.t1 - 0.1, `${s.key} end`], [s.t1 + 0.1, `${s.key} after`]);
  }
  for (let k = 1; k <= QA_SPOTS; k++) pts.push([dur * k / (QA_SPOTS + 1), 'spot']);
  const keep = pts.filter(([t]) => t >= 0 && t < dur - 0.5 / FPS);   // 片头之前、最后一帧之后抽不到帧，这些点跳过
  const dir = path.join(PJ.build, 'qa');
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) if (f.endsWith('.png')) fs.unlinkSync(path.join(dir, f));
  let got = 0;                                                // 按实际抽到的图连续编号：编号一断，拼总览图就停在断的地方，后面的图都拼不进去
  for (const [t, tag] of keep) {
    const label = `${t.toFixed(2)}s ${tag}`.replace(/[':\\]/g, ' ');   // drawtext 里去掉会被当成语法的字符
    const out = path.join(dir, `q_${String(got).padStart(3, '0')}.png`);
    spawnSync('ffmpeg', ['-v', 'error', '-y', '-ss', t.toFixed(3), '-i', src, '-frames:v', '1',
      '-vf', `scale=${PJ.cfg.orientation === '竖版' ? '360:480' : '640:360'},drawtext=fontfile='NotoSansSC-Bold.ttf':text='${label}':fontsize=26:fontcolor=yellow:box=1:boxcolor=black@0.6:x=10:y=10`,
      out], { stdio: 'inherit', cwd: SUB_FONT_DIR });         // 在字体目录里跑：drawtext 读不了带中文的字体路径
    if (fs.existsSync(out)) got++;
  }
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-framerate', '1', '-i', path.join(dir, 'q_%03d.png'), '-vf', 'tile=3x3:padding=4',
    path.join(dir, 'sheet_%02d.png')], { stdio: 'inherit' });
  const skip = pts.length - got;
  console.log(`抽帧 ${got} 张（来源 ${path.basename(src)}）${skip ? `，${skip} 个点在片头之前、片尾之后或没抽到，已跳过` : ''}，总览图：${path.join(dir, 'sheet_*.png')}`);
}

async function main() {
  console.log(`==== 动画工具（工作目录：${WORK}）====
10. 文本转 UTF-8（第 1 步先跑：工作目录里用户给的 txt、md、srt、csv 不是 UTF-8 的都转成 UTF-8，原件备份到 工程文件/${BACKUP_DIR}/）
16. 开场核对检查（查 ${ENG_DIR}/${CHECK_FILE} 里文稿、素材、动画想法、配音、时长、横竖版填没填、填得对不对；选是哪一次：1 ${STAGE.prep}，2 ${STAGE.build}；不通过就先别往下做）
9. 文稿转字幕（先自动查一遍开场核对；要念的文字稿或整篇 TXT 文稿；有超 30 字的先只在顶层出清单；没有或用户明确不改，才出 工程文件/ 初版 SRT，导入剪映配音、对轴用）
11. 配音字幕预览（只有 B 现成配音：对齐后用 工程文件/ 里对齐好的配音和字幕，在顶层出 ${PREVIEW_FILE} 给用户看；A1、A2 在剪映草稿里看）
0. 初始化项目（先自动查一遍开场核对；配音 + SRT 放好后 → 生成配置和空场景文件；不要配音的项目用开场核对填的秒数；已有稿就复制成下一稿）
1. 渲染全片（并行，中断后可续渲；先查本稿 ${CHECK_RECORD} 盖住全片、每段都写了，不齐不渲）
2. 渲染片段（输入起止秒）
14. 片段预览（输入起止秒：渲这一段 + 截这一段的配音、烧字幕，出顶层 第X稿${SEG_PREVIEW_TAG}_<起>-<止>.mp4 给用户看；定标段做完用，没有配乐音效）
3. 抽帧检查（输入时间点；每帧附量尺：自己画的字不到 ${TEXT_MIN_PX} 像素高的、素材推近的倍数；抽完打印画面质量要求、画面排版和素材检查各 5 条，讲解类再打印讲解视频画面要求的 5 条做法，这段的结论按部门写进本稿 ${CHECK_RECORD}）
15. 接缝筛查（输入起止秒，回车=全片：每 ${SEAM_STEP} 秒看 1 帧，筛黑场、空屏、场景内的突跳、长时间不动，场景边界再逐帧看；可疑处前后帧拼成总览图放本稿 ${BUILD_DIR}/${SEAM_DIR}/，另写 接缝筛查.txt；只报告不改）
12. 改动预览图和美术设定预览页（按用户意见改了画面后：输入标题和改动处的时间点，拼成一张图放顶层 第X稿${CHANGE_TAG}_<标题>.png 给用户看；标题输入 ${SAMPLE_TAG}+版本名（如 ${SAMPLE_TAG}A）就出这一版的美术设定预览页，每页一张原尺寸图放顶层 第X稿${SAMPLE_DIR_TAG}/版本<版本>_<页>.png，至少 ${SAMPLE_MIN_PAGES} 页，至少出 3 版）
4. 导出音效事件表
5. 出片（横竖版都是 5 分钟以内 1080P、超过 720P：无字幕版；有字幕的项目同时出 _字幕 版；先查本稿 ${CHECK_RECORD}，不齐不出）
6. 启动预览服务器
7. 成片质检
8. 抽取实机片段帧（project.json 的 clips）
13. 出封面（输入比例：${ENG_DIR}/${COVER_DIR}/ 里号最大的 封面_<版本号>.js 每个比例画一张，出到顶层 <片名>_封面_<比例>_<版本号>.jpg）
（配乐、音效、混音：在工作目录里运行 audio/make_audio.py）`);
  const ch = await ask('请选择: ');
  if (ch === '10') textsToUtf8();
  else if (ch === '16') await openingMenu();
  else if (ch === '9') await txtToSrt();
  else if (ch === '11') await previewVoice();
  else if (ch === '0') { await initProject(); }
  else if (['1', '2', '3', '4', '5', '6', '7', '8', '12', '13', '14', '15'].includes(ch)) {
    loadProject();
    if (ch === '1') { checkOutline(); checkRecord(); await renderAll(); }
    else if (ch === '2') { const [a, b] = (await ask('起止秒(如 0,30): ')).split(',').map(Number); await renderAll(a, b); }
    else if (ch === '14') await previewRange();
    else if (ch === '15') await seamCheck();
    else if (ch === '3') { const ts = (await ask('时间点(场景脚本里的时间，逗号分隔): ')).split(',').map(Number).filter(v => !isNaN(v)); await checkFrames(ts); }
    else if (ch === '4') await exportSfx();
    else if (ch === '5') { checkOutline(); checkRecord(); exportFinal(); }
    else if (ch === '6') {
      await startServer(8765);
      console.log(`预览地址: http://127.0.0.1:8765/  （项目：${PJ.name}）\n【预览已启动】会一直开着，看完马上关掉（Ctrl+C 或结束这个进程）`);
      return;
    }
    else if (ch === '7') await qaFinal();
    else if (ch === '8') extractClips();
    else if (ch === '12') await changePreview();
    else if (ch === '13') await exportCovers();
  }
  else throw new Error('编号无效');                             // 输错编号不能打印【结束】，免得被当成这一步跑成了
  if (rl) rl.close();
  console.log(END_MARK);
  process.exit(0);
}
main().catch(e => { console.error(e); console.error(`${ERR_MARK} ${e.message}`); process.exit(1); });
