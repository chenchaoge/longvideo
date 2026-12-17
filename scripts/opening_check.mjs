// ================= 开场核对检查：工程文件/开场核对.json 里要用户给的 6 项填没填、填得对不对，有一项不对就停 =================
// render.mjs 菜单 16 跑它；菜单 9（转字幕）、菜单 0（给一稿建工程）一开头自动再跑，AI 漏跑菜单 16 也拦得住
// 规矩：空着 = 还没复查，先翻进度记录、再问用户，有了结果就填；每项怎么填只写在 references/流程/开场核对.md「开场核对.json 怎么填」
import fs from 'node:fs';
import path from 'node:path';

export const NONE = 'NONE';                                   // 复查后确认真的没有：只有文稿、素材、配音能填，一字不差（export_align.py 也认它）
export const STAGE = { prep: '准备阶段', subs: '转字幕前', build: '做动画前' };
const ORIENTATIONS = ['横版', '竖版'];
const SAME_AS_VOICE = '和配音一样长';                           // 时长备注里有这句：配音做好以前秒数可以先空着
const VOICE_TOL = 1;                                          // 写了「和配音一样长」的，秒数和配音实际长度最多差几秒
const MEDIA_EXT = ['.png', '.jpg', '.jpeg', '.bmp', '.webp', '.gif', '.svg', '.heic', '.heif', '.avif', '.tif', '.tiff',
  '.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi', '.wmv', '.flv'];   // 算素材的：图片、视频
const DOC_EXT = ['.txt', '.md', '.doc', '.docx', '.pdf', '.rtf'];     // 可能是文稿的文件
const AUDIO_EXT = ['.mp3', '.wav', '.m4a', '.aac', '.flac'];          // 与 render.mjs 一致
const IDEA_EMPTY = /^(none|null|无|没有|暂无|没说|待定)$/i;              // 这些不算想法
const IDEA_FAKE = /用户(没|未)(有|另|再|单独|明确)*(说|提|给)/;          // AI 自己写的旁注：用户没说过，这项就不能填
const LIST_MAX = 10;                                          // 对不上的文件最多列几个

const isEmpty = v => v === undefined || v === null || (typeof v === 'string' && !v.trim());
const show = v => typeof v === 'string' ? `「${v}」` : JSON.stringify(v);

function readOpening(file, rel) {
  if (!fs.existsSync(file)) throw new Error(`没有 ${rel}：先完成开场核对`);
  let ck;
  try { ck = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { throw new Error(`${rel} 格式坏了，读不出来：${e.message}`); }
  if (!ck || typeof ck !== 'object' || Array.isArray(ck)) throw new Error(`${rel} 里应该是一组字段`);
  return ck;
}
// 图片、视频一共有哪些（子文件夹里的也算；. 开头的隐藏文件、工程文件/ 和 skip 里的不算），返回完整路径
function mediaFiles(dir, eng, skip) {
  const out = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, d.name);
    if (d.name.startsWith('.') || f === eng || skip.has(f)) continue;
    if (d.isDirectory()) out.push(...mediaFiles(f, eng, skip));
    else if (MEDIA_EXT.includes(path.extname(d.name).toLowerCase())) out.push(f);
  }
  return out;
}

// stage：prep 准备阶段、subs 转字幕前、build 做动画前。前两个配音空着只提醒；build 全部硬查
// env：work 工作目录、eng 工程文件目录、file 开场核对.json 的文件名、made 工具自己出在顶层的文件名、ask 提问、mediaDur 读媒体时长
export async function checkOpening(stage, { work, eng, file, made, ask, mediaDur }) {
  const engDir = path.basename(eng), rel = `${engDir}/${file}`;
  const ck = readOpening(path.join(eng, file), rel);
  const bad = [], doubts = [], notes = [];                    // 不通过的、填了 NONE 但和实际文件对不上的、只提醒的
  const locate = (label, v, isRight, what) => {               // 查填的路径：在工作目录里、真的有；对就返回完整路径
    if (typeof v !== 'string') { bad.push(`${label}填的是 ${show(v)}，要填路径`); return null; }
    const f = path.resolve(work, v), r = path.relative(work, f);
    if (path.isAbsolute(v) || r.startsWith('..') || path.isAbsolute(r)) { bad.push(`${label}填的是 ${show(v)}，要填工作目录里的相对路径`); return null; }
    if (!fs.existsSync(f) || !isRight(fs.statSync(f))) { bad.push(`${label}填的是 ${show(v)}，工作目录里没有这个${what}`); return null; }
    return f;
  };
  const isFile = s => s.isFile(), isDir = s => s.isDirectory();
  const skip = new Set(made.map(n => path.join(work, n)));
  for (const v of [ck.assetNote, ck.replicate?.source]) if (typeof v === 'string' && v) skip.add(path.resolve(work, v));   // 素材说明、复刻的原片有自己的字段

  // 文稿
  if (isEmpty(ck.script)) bad.push('文稿（script）空着');
  else if (ck.script !== NONE) locate('文稿（script）', ck.script, isFile, '文件');
  else if (stage === 'subs') bad.push(`文稿（script）是 ${NONE}：没有文稿的项目不用转字幕`);
  else {
    const docs = fs.readdirSync(work).filter(n => !n.startsWith('.') && DOC_EXT.includes(path.extname(n).toLowerCase()) && !skip.has(path.join(work, n)));
    if (docs.length) doubts.push(['文稿（script）', '工作目录里有这些文档', docs]);
  }
  // 素材：目录 + 图片视频的个数
  if (isEmpty(ck.assets)) bad.push('素材（assets）空着');
  else if (ck.assets === NONE) {
    if (!isEmpty(ck.assetCount) && ck.assetCount !== 0) bad.push(`素材（assets）是 ${NONE}，个数（assetCount）却填了 ${show(ck.assetCount)}`);
    const media = mediaFiles(work, eng, skip).map(f => path.relative(work, f));
    if (media.length) doubts.push(['素材（assets）', '工作目录里有这些图片、视频', media]);
  } else {
    const dir = locate('素材（assets）', ck.assets, isDir, '文件夹');
    const n = ck.assetCount;
    if (isEmpty(n)) bad.push('素材个数（assetCount）空着');
    else if (!Number.isInteger(n) || n < 1) bad.push(`素材个数（assetCount）填的是 ${show(n)}，要填大于 0 的整数，不加引号`);
    else if (dir && mediaFiles(dir, eng, new Set(made.map(m => path.join(work, m)))).length !== n)   // 不把实际个数说出来，免得没看就照抄
      bad.push(`素材个数（assetCount）填的是 ${n}，和素材文件夹里实际的对不上：打开文件夹重新数，每个都看一眼（只数图片和视频，子文件夹里的也算，. 开头的隐藏文件不算）`);
  }
  // 动画想法
  if (isEmpty(ck.idea)) bad.push('动画想法（idea）空着');
  else if (typeof ck.idea !== 'string' || IDEA_EMPTY.test(ck.idea.trim())) bad.push(`动画想法（idea）填的是 ${show(ck.idea)}，这不算想法：要填用户的话，用户说没想法也填他的原话`);
  else if (IDEA_FAKE.test(ck.idea)) bad.push(`动画想法（idea）里写着用户没说过：${show(ck.idea)}。用户没说就不能替他填，先去问`);
  // 配音
  let voice = null;
  if (isEmpty(ck.voice)) {
    if (stage === 'build') bad.push('配音（voice）空着：查清是用户不要配音，还是配音没做完、做完了没填');
    else notes.push('配音（voice）空着：没问过用户要不要配音的，现在就问；要配音的，第 3、4 步做好再填路径');
  } else if (ck.voice === NONE) {
    if (stage === 'subs') bad.push(`配音（voice）是 ${NONE}：不要配音的项目不用转字幕；用户又要配音了，先把这项清空`);
    const audio = fs.readdirSync(eng).filter(n => !n.startsWith('.') && AUDIO_EXT.includes(path.extname(n).toLowerCase()));
    if (audio.length) doubts.push(['配音（voice）', `${engDir}/ 里有这些音频`, audio]);
  } else {
    voice = locate('配音（voice）', ck.voice, isFile, '文件');
    if (voice && !AUDIO_EXT.includes(path.extname(voice).toLowerCase())) { bad.push(`配音（voice）填的是 ${show(ck.voice)}，不是音频文件`); voice = null; }
    if (voice && stage === 'build' && path.relative(eng, voice).startsWith('..')) { bad.push(`配音（voice）填的是 ${show(ck.voice)}：做动画前要填 ${engDir}/ 里对齐好的那条`); voice = null; }
  }
  // 时长：秒数 + 备注
  const sec = ck.durationSec, note = isEmpty(ck.durationNote) ? '' : String(ck.durationNote), same = note.includes(SAME_AS_VOICE);
  if (same && ck.voice === NONE) bad.push(`时长备注（durationNote）是「${SAME_AS_VOICE}」，可是不要配音：问用户具体多长`);
  else if (isEmpty(sec)) {
    if (stage === 'build' || !same) bad.push(`时长（durationSec）空着${same ? `：配音做好了，按配音的实际长度填秒数` : ''}`);
  } else if (typeof sec !== 'number' || !(sec > 0)) bad.push(`时长（durationSec）填的是 ${show(sec)}，要填大于 0 的秒数，不加引号`);
  else {
    const min = Math.max(0, ...[...note.matchAll(/(\d+(?:\.\d+)?)\s*分/g)].map(m => Number(m[1])));
    if (min >= 1 && sec <= min) bad.push(`时长（durationSec）填的是 ${sec}，备注是「${note}」：单位是秒，不是分钟`);
    else if (stage === 'build' && same && voice) {
      const real = mediaDur(voice);
      if (!(real > 0)) bad.push(`读不出配音的长度：${ck.voice}`);
      else if (Math.abs(real - sec) > VOICE_TOL) bad.push(`时长（durationSec）填的是 ${sec} 秒，备注说${SAME_AS_VOICE}，配音实际是 ${real.toFixed(1)} 秒`);
    }
  }
  // 横竖版
  if (isEmpty(ck.orientation)) bad.push('横竖版（orientation）空着');
  else if (!ORIENTATIONS.includes(ck.orientation)) bad.push(`横竖版（orientation）填的是 ${show(ck.orientation)}，只能是 横版 或 竖版`);

  if (bad.length) {
    throw new Error([`${rel} 没通过检查（${STAGE[stage]}），先别往下做：`, ...bad.map(b => `- ${b}`),
      `空着 = 还没复查：先翻 ${engDir}/进度记录.md 和前面的对话，查到就填；查不到就问用户，不许猜、不许替用户填。每项怎么填见 references/流程/开场核对.md「开场核对.json 怎么填」`].join('\n'));
  }
  for (const [label, where, list] of doubts) {
    console.log(`${label}填的是 ${NONE}，但${where}：${list.slice(0, LIST_MAX).join('、')}${list.length > LIST_MAX ? ` 等 ${list.length} 个` : ''}`);
    if ((await ask('逐个看过、也和用户确认过真的没有，就输入 y，其他退出去复查: ')) !== 'y') throw new Error(`${label}填的 ${NONE} 和实际文件对不上：去复查，真的没有再重跑、输入 y`);
  }
  notes.forEach(n => console.log(`提醒：${n}`));
  console.log(`开场核对检查通过（${STAGE[stage]}）`);
  return ck;
}
