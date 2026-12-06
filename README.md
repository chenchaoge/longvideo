<div align="center">

# LongVideo · 专注口播教程、获客的长视频SKILL 更新日期：1206

[![Version](https://img.shields.io/badge/version-1.8-2563EB.svg?style=flat-square)](VERSION)
[![License](https://img.shields.io/badge/license-All%20Rights%20Reserved-16A34A.svg?style=flat-square)](LICENSE)

### 我制作的成品长视频示例

<table><tr>
<td width="50%" align="center"><img src="assets/showcase/0926-opening-v2.gif" alt="SKILL：LongVideo制作的成品长视频示例：一个外行人用AI做小游戏" width="100%" /><br/><b>一个外行人用AI做小游戏</b><br/>播放67万；2.1万多点赞；2.1万多收藏；5100多转发<br/><a href="https://www.douyin.com/video/7689842892655209125">看完整版</a></td>
<td width="50%" align="center"><img src="assets/showcase/1104-opening.gif" alt="SKILL：LongVideo制作的成品长视频示例：用AI自动发外链的SEO SKILL" width="100%" /><br/><b>用AI自动发外链的SEO SKILL</b><br/>播放12万；2900多点赞；3600多收藏；1000多转发<br/><a href="https://www.douyin.com/video/7704592339959912889">看完整版</a></td>
</tr></table>

<br>
LongVideo · 专注口播教程、获客的长视频SKILL<br>
<br>
不套任何模版，不做同质化视频<br>
每一次AI制作视频，都根据你的文稿主题，重新思考<br>
画面、剧本、分镜、配乐、音效、动效 —— 所有<br>
<br>

```sh
git clone https://github.com/chenchaoge/longvideo.git ~/.claude/skills/longvideo
```
以 Claude Code 为例；用别的 AI 工具，换成它读取 skill 的目录
</div>

<br>

### 最近主要更新

1. 做动画按 10 个部门分工：编剧、导演、美术、素材、镜头、动效、特效、剪辑、声音、出片
2. 新增影片形式清单和画面手法、声音手法清单：每条视频自己选、逐条取舍，不套模板
3. 所有视频有画面质量的最低标准，做完逐条对照排版和素材检查清单
4. 新增发布合规检查，避免视频上传平台时违规：画面里不出现他人账号、完整网址、联系方式；素材自带的水印和字幕先处理再用
5. 个人用户习惯档案不用你自己建：你说过「以后都这样」的要求，AI 自动记下，下一条视频照着做
6. 封面文案分三层：吸引点击的主标题、视频核心重点、补充说明，由 AI 按视频内容撰写，按发布平台（抖音、视频号、YouTube）出对应比例
7. 流程新增「视频文案总结」：出片后自动写短视频标题、平台介绍和 200 字视频介绍
8. 支持 Windows 和 Mac；适用于 Claude、Codex、Gemini、DeepSeek，其中 Opus 5.5 及以上、Neon 及以上模型最优
9. 录屏素材整段打一次码出母带，片段、定格帧都从母带来：邮箱、网址、电话自动认出来遮掉，别人的账号名按名单遮；看完素材就开始，和案头工作同时做
10. 相互独立的活交给子 agent 同时做（打码、分段写场景、后台检查、配乐音效、封面、文案）：开之前查电脑负载，认字、渲染、编码都限线程，不把 CPU 吃满；平台开不了子 agent 的照原顺序做，流程不变
11. 检查先交给工具量：抽帧时报每段字实际多高、素材推近了几倍，接缝筛查替人一帧帧翻切换点，只看筛出来的可疑处

## LongVideo skill 说明

从文稿到成片分 9 步：准备工作 → 文稿转字幕 → 取得配音 → 对齐配音和字幕 → 做动画 → 出片 → 做封面 → 视频文案总结 → 清理中间文件。文稿格式不限（TXT、Word、PDF、Markdown 都行），横版竖版都能做，配音可要可不要；没有文稿时按你的视频想法做。每一步做完才进下一步，进度随做随写进工作目录，换对话、换 AI 都能接着做。

配音可以用剪映文本朗读、在剪映里自己录，或用你现成的配音。Windows 上，AI 直接读写剪映草稿：在草稿里把字幕对上配音（草稿先备份，配音还是一段一段的，不剪不改）。Mac 上，你在剪映里做好配音、导出音频和字幕，AI 把字幕对上配音后放进 OpenChatCut 项目给你看。成片做好后默认不放回剪映草稿或 OpenChatCut 项目，你要放就说一声。没装剪映也能开工，用现成配音全程不用剪映。

做动画按 10 个部门分工：编剧、导演、美术、素材、镜头、动效、特效、剪辑、声音、出片，各交自己的、审自己的。动手前导演先写好案头工作：剧本分析（每段要观众明白什么）、导演阐述（基调、画风、表现形式、动画技法、叙述方式、节奏，画面手法和声音手法逐条取舍）、美术设定、分镜头台本（每句字幕对哪个镜头、镜头怎么动、踩在哪个词）。素材看整体还是看重点由导演按文稿定，重点处推近到字看得清。

画面、配乐、音效用什么技术，由 AI 按视频主题深度思考后定：画面可以用 Canvas 2D、three.js、SVG，也可以用 Manim、Blender 这类工具做好再接进来；配乐、音效可以用 Python 合成，也可以交任何工具做好的音频文件。混音时配乐自动给人声让位，响度统一到 -14 LUFS。

做动画中途有两次给你看：建工程前先看样张（全片画面的样子），开头几段做完先看一段带配音字幕的预览视频，你说可以，AI 才按这个标准做其余的段。

每段画面做完都抽帧，按部门写检查记录，对照画面质量要求和排版、素材检查清单；抽帧时工具顺便量出每段字实际多高、素材推近了几倍，切换点由接缝筛查先筛、人只看可疑处；大纲和检查记录不齐，工具不让渲染、出片。

录屏素材用之前先整段打码出母带：邮箱、网址、电话自动认出来遮掉，别人的账号名按名单遮，片段和定格帧都从母带来。打码、分段写场景、后台检查这类相互独立的活可以交给子 agent 同时做，开之前先查电脑负载、重活都限线程；平台开不了子 agent 的照原顺序做。

出片后有一道质检：核对成片时长和工程差多少，在每张素材图出现前后抽帧，再全片均匀抽 9 帧，拼成 3×3 总览图检查。

成片定稿后做封面：封面文字分三层，吸引点击的主标题（字最大）、视频核心重点（也是大字）、几行补充说明；三层都由 AI 按视频内容撰写，只问你发哪几个平台或要哪几种尺寸，交图时说清每层为什么这么写。默认是黑底暗纹、只放字的风格，按平台出对应比例：横版出 4:3 和 3:4（视频号、抖音用），发 YouTube 再加 16:9；竖版出 3:4，发 YouTube Shorts 再加 9:16。每改一次另出一版，图名带版本号，旧版的封面都留着。

封面之后写视频文案：短视频标题、发在短视频平台的介绍、视频本身的 200 字介绍，存成工作目录里的 `<工作目录名>的视频总结.txt`，交给你时说清每样是怎么想的。

项目完成后清理：AI 先统计制作过程留下的中间文件、临时文件、样张和预览视频一共多大，问你要不要删；你说清理才删，成片、封面、视频文案、配音、字幕、文稿和工程脚本都不动。

个人用户习惯档案：你做视频的固定习惯，比如账号昵称、头像在视频里怎么出现、求关注收藏的动画、喜欢的视频和封面风格，还可以带现成的脚本、图片和音效。不用你自己建：做视频时你说了以后都要这样的要求（比如昵称怎么写、头像放哪个角、不要什么样的背景），AI 会记进档案并告诉你，下一条视频开场悄悄读、自动照做。档案在你电脑的用户主目录 `.longvideo/个人用户习惯档案/` 里，想放别处就在 `.longvideo/` 下放一个 `个人用户习惯档案位置.txt`，第一行写文件夹路径；都只在你的电脑上，不会上传。字段见 `assets/个人用户习惯档案样例.md`，怎么用见 `references/流程/个人用户习惯档案.md`。

---

```
longvideo/
├── SKILL.md             # 主流程和规矩
├── LICENSE              # 版权与使用条款
├── VERSION              # 当前版本号
├── references/
│   ├── 规范/            # 视频必须满足什么：画面、声音、出片格式、可选手法、影片形式、封面和文案的标准
│   ├── 流程/            # 每一步什么时候做、读什么、写哪里、谁查、对用户的话术
│   └── 工具/            # 脚本菜单、引擎接口、装软件、剪映加解密
├── assets/
│   ├── showcase/        # README 的示例动图
│   ├── fonts/           # 烧字幕和质检标注用的思源黑体粗体
│   ├── 个人用户习惯档案样例.md  # AI 建你的习惯档案时照它的字段
│   └── 打码名单样例.json, 打码配置样例.json  # 素材打码的名单和配置，复制到工作目录改
└── scripts/
    ├── render.mjs       # 渲染、样张和片段预览、抽帧量尺、接缝筛查、出片、质检、封面（菜单启动）
    ├── mask/            # 素材打码：录屏整段认字打码出母带、定格帧（菜单启动）
    ├── load_check.py    # 设备负载检查：开子 agent、起重活之前查 CPU 和内存（菜单启动）
    ├── srt.mjs          # 文稿转字幕
    ├── portrait_subs.mjs  # 竖版烧字幕（自己折行、按行定位）
    ├── index.html, js/  # 画面引擎
    ├── audio/           # 混音和合成零件
    ├── jianying/        # 剪映：读写草稿（只 Windows）、剪映导出的配音对齐（Windows、Mac）
    ├── clean.mjs        # 项目完成后清理中间文件和临时文件（菜单启动）
    ├── avatar.py        # 作者头像按脸的比例裁切（菜单启动）
    ├── start_check.py   # 开工检查：缺什么软件、照哪一节装
    ├── package.json, requirements.txt  # 要装的 Node、Python 库
    └── browsers.json    # 渲染用的浏览器在 Windows、Mac 上找哪些位置
```

适用于 Claude、Codex、Gemini、DeepSeek，其中 Opus 5.5 及以上、Neon 及以上模型最优。Windows 和 Mac 都能用，编辑软件各用一套：Windows 用剪映草稿，Mac 用 OpenChatCut 项目。Mac 项目的创建、再次修改和导出已做基础测试，完整视频制作仍需装齐下述依赖。

依赖：Node.js 18 或更新（测过 22）、Python 3.11 或更新（测过 3.13）、带 libass 的 ffmpeg 和 ffprobe（放进 PATH）、浏览器（Windows 用自带的 Edge，Mac 用 Edge 或 Chrome）、剪映（只有用剪映配音时才用，没装也能开工；Windows 用电脑版剪映，AI 读写草稿测过 11.5 版，读写时要退出剪映；Mac 用 Mac 版剪映，只用来做配音、导出音频和字幕）、OpenChatCut（只有 Mac 要装，第 1 步就装好、连上）、字体 Noto Sans SC 和 Noto Serif SC（要 Google 版，Adobe 版叫 Source Han，画面认不到）。各系统的装法见 `references/工具/装软件.md`。安装（以 Claude Code 为例；用别的 AI 工具，把 `~/.claude/skills` 换成它读取 skill 的目录；Mac 上把 `python` 换成 `python3`）：

```sh
git clone https://github.com/chenchaoge/longvideo.git ~/.claude/skills/longvideo
cd ~/.claude/skills/longvideo/scripts
npm install
python -m pip install -r requirements.txt
python start_check.py
```


---

## 关于作者

| | |
|:---|:---|
| 作者 | 陈朝歌chen |
| GitHub | [chenchaoge](https://github.com/chenchaoge) |
| 抖音 | [陈朝歌chen](https://www.douyin.com/user/MS4wLjABAAAAkZOGJtVUaec6vsz1qgF_xnYhgNRvZVoON--_Zl7sGw94dOK2neTeOauA3RYIbD72?from_tab_name=main&vid=7689842892655209125) |

## 许可证

本项目版权归陈朝歌chen 所有，保留所有权利，完整条款见 [LICENSE](LICENSE)

- 用户可以免费安装和使用这个 Skill，包括给自己的账号做视频、用做出的视频赚钱、给自己的客户代做视频，也可以在自己的设备上修改后自用
- 未经书面许可，不得打包进其他产品、出售或公开发布修改版，不得部署成供他人调用的服务（包括但不限于 agent、小程序、API 等），也不得用于训练 AI 模型。分享本仓库链接不受限制
- 例外：`assets/fonts/NotoSansSC-Bold.ttf` 是思源黑体粗体，沿用 SIL OFL 1.1 许可，见 [assets/fonts/OFL.txt](assets/fonts/OFL.txt)

---

<div align="center">

版权所有 © 2026 [陈朝歌chen](https://github.com/chenchaoge)，保留所有权利

</div>

---
