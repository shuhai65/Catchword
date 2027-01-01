# AGENTS.md — Catchword AI 开发入口

> 任何 AI 助手在本仓库开始工作前，必须先读完本文件。本文件是硬约束；`docs/` 是唯一事实来源。

## 项目一句话

Windows 桌面端英语学习工作台（Catchword，原名 摘词 / Zhaici）：**摘词模块**（截屏 / 输入 / 划词三种方式获取英文内容 → 大模型翻译并提取关键生词 → 存入本地 SQLite 笔记与生词本）+ **播客模块**（订阅、后台播放、双语字幕、翻译、生词、总结；文档见 `01 §8` / `02 §11` / `03 §10` / `04 §10` / `05 §8`；**M5–M8 已实现，待 H7–H9 真机验收；M9 已开始：T-901 本机 Whisper 离线 ASR 已实现（未提交，待验收），其余按需**）。

## 必读顺序

1. 本文件
2. `docs/00-index.md`（文档地图 + 当前待确认问题）
3. 任务相关文档（按需，不要全读）：
   - 需求 / 交互 → `docs/01-product.md`
   - 架构 / 目录 / 窗口 → `docs/02-architecture.md`
   - 数据库 → `docs/03-data-model.md`
   - 接口 / 类型 / prompt → `docs/04-contracts.md`
   - 里程碑 / 验收 → `docs/05-roadmap.md`
   - 难点 → `docs/06-risks.md`
   - 规范 → `docs/07-ai-dev-rules.md`

## 常用命令（M0 完成后生效）

> 所有命令都在仓库根目录执行，`src/`、`tests/`、`native/` 等路径均相对它；设计文档 `docs/` 仅本地保留、不纳入 git。

```bash
npm run dev          # 启动开发（electron-vite，含 HMR）
npm run build        # 仅构建（electron-vite build，产物在 out/）
npm run typecheck    # tsc --noEmit（node + web 两份配置）
npm run lint         # eslint
npm run test         # vitest run
npm run check        # typecheck + lint + test（提交前必跑）
npm run build:win    # electron-builder 打包 NSIS 安装包（产物在 release/）
npm run format       # prettier 格式化
```

> OCR helper 是 PowerShell 脚本（`native/ocr-helper/ocr-helper.ps1`，调用系统 `Windows.Media.Ocr`），无需构建步骤；打包时由 `electron-builder.yml` 的 extraResources 复制到 `resources/ocr-helper/`。
> 国内网络首次安装或打包若下载缓慢，设置镜像：`ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`、`ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`。

## 硬约束

1. **文档先行**：改变行为、接口、数据结构前，先改对应文档，再改代码。
2. **类型安全**：TypeScript `strict`；禁止 `any`、`@ts-ignore`、`@ts-expect-error`（有注释说明的第三方类型缺陷除外）。
3. **边界校验**：所有跨进程（IPC）数据与所有大模型输出，必须经过 `src/shared/schemas.ts` 的 zod 校验。
4. **进程边界**：`src/shared` 不得 import `electron` 或 Node 模块；`src/renderer` 不得 import `src/main`；API Key 只允许出现在主进程。
5. **依赖管控**：新增依赖前先更新 `docs/02-architecture.md` 的依赖清单并写明理由；能用 Node/Electron 内置能力解决的不加依赖。
6. **最小改动**：只改与任务相关的文件；不重构无关代码；不删除或弱化既有测试来让测试通过。
7. **每次交付必须绿**：`npm run check` 通过；里程碑任务还需通过 `docs/05-roadmap.md` 中对应的验收项。
8. **提交规范**：Conventional Commits；一次提交只做一件事；里程碑完成打 tag（如 `v0.1.0-m1`）。
9. **日志脱敏**：日志中不得出现原文、译文、API Key；只记录长度、耗时、错误码、请求 id。
10. **不猜测**：文档未定义或互相矛盾时，停止实现，列出冲突点，等人工确认。

## 工作流（每次会话固定执行）

1. 读 AGENTS.md → `docs/00-index.md` → 任务相关文档
2. 用 ≤ 10 行复述：任务目标、要改的文件、验收标准
3. 实现：小步；单文件建议 ≤ 300 行；纯逻辑优先写成纯函数（便于单测）
4. 跑 `npm run check`，修到绿
5. 同步文档：契约变更 → `04`；进度勾选 → `05`；架构决策 → `02` 决策记录；在各文档末尾的变更记录表追加一行；每次交付 / 修复在仓库根 `CHANGELOG.md` 顶部追加一条（里程碑、提交号、验证结果）
6. 汇报：改了什么、怎么验证的、遗留风险与未完成项

## 人工审核点（必须停下等确认）

| 编号 | 时机 | 确认内容 |
|---|---|---|
| H1 | 已完成（2026-12-26） | 文档评审通过：Q1 定名（现 Catchword）；Q6 生词数量由模型按英语水平决定（结论见 `docs/00-index.md §3`） |
| H2 | M0 完成（待确认） | 脚手架可运行、可打包 |
| H3 | M1 完成 | prompt 效果与生词质量 |
| H4 | M2 完成 | 截屏体验、DPI / 多屏实测 |
| H5 | M3 完成 | 发布前检查（安装包、隐私、错误提示） |
| H6 | 已通过（2026-12-27） | 播客模块文档评审（`01 §8`、`02 §11`、`03 §10`、`04 §10`、`05 §8`、`06`）：范围、交互、数据模型、契约、里程碑与待确认问题 Q9–Q13（结论写入 `docs/00-index.md §3`） |
| H11 | M11 完成（待确认） | 软件更新真机验收：安装新版安装包 → 发布递增版本 Release（tag `v<version>` + exe / blockmap / latest.yml）→ 应用内「检查更新 → 下载 → 重启并安装」全流程 |

## 当前状态

- 阶段：**项目重命名为 Catchword（2026-12-27）**；**M11 软件更新（GitHub Releases 自动更新）已实现（待 H11 验收）**；**M10 单词卡片复习已实现（待 H10 验收）**；播客模块 H6 通过，**M5（订阅）、M6（播放与离线下载）、M7（字幕 + 云端 AI 识别）、M8（翻译 / 关键词 / 生词 / 总结）已交付，待 H7 / H8 / H9 真机验收**；M9 已开始：**T-901 本机 Whisper 离线 ASR 已实现（未提交，待验收）**，T-902 离线下载已在 M6 完成，其余按需
- 摘词模块：M3.6 内置考纲词表 + 开源词典下载 + 选词逻辑优化已交付，等待用户验收（设置页「考纲词表与词典」查看各级词数、下载/删除 ECDICT；引擎模式按考纲选词并用本地词典补音标释义）；M3.5 / M3.4 / M3.3 / 划词 / 截屏两步式一并待验收
- 当前里程碑：**H11 验收 M11 软件更新**（安装版自动检查 GitHub Releases → 下载 → 重启并静默安装；发布用 `npm run release:win` 或手动 Release 上传 exe + blockmap + latest.yml）+ **H10 验收 M10 单词卡片复习**（复习标签 / 卡片翻面 / 四档评分 / 每日新词上限 / 生词本徽标）+ H7 / H8 / H9 验收 M5–M8（订阅 / 播放 / 下载 / 字幕与 AI 识别 / 翻译 / 关键词入生词本 / 本集总结）+ M9 T-901 本机 Whisper 验收 → M9 其余按需（收听统计 / YouTube / OPML / 推荐订阅）；摘词 M3 剩余仅打包（T-308：NSIS 安装包已产出，待干净目录安装运行验证）
- 已完成验证：`npm run check` 全绿（42 文件 313 通过 / 1 跳过，新增 `podcast-recommend` 4 例 + `update` 10 例 + `review` 9 例 + `podcast-asr` 8 例 + `podcast-local` 3 例 + LRC 解析；其余含改名迁移 2、播客 RSS 13、迁移 v3/v4 2、feed-service 5、播客设置 7、playback 5、progress 6、download 9、transcript 16、translate 15、summary 3）；`npm run build` 通过；`npm run test:e2e` 9 条通过（摘词冒烟、播客订阅重启保留、播放/下载/本地播放、本地音频导入 + LRC 字幕 + 单集筛选、单词卡片复习、官方字幕与 AI 识别 + 本机 ASR 入口/快速模型选择器/IPC 数据通路 + 设置页分区导航、翻译/总结/关键词入生词本/去听原句、软件更新设置分区与自动检查开关、**推荐订阅空态面板与订阅状态接口**）；性能探针：启动约 1.2s、页签切换 40–160ms、303 集节目首屏 246ms（增量 60 条）、303 句字幕播放页 279ms；真机探针验证推荐订阅一键订阅 BBC 6 Minute English 成功（356 集）；`npm run build:win` 通过（`release/Catchword-0.1.0-setup.exe` 170 MB，`release/latest.yml`、`.blockmap`、`win-unpacked/resources/app-update.yml` 已生成，electron-updater 已打入 asar）；打包版探针确认 `updater initialized`、启动 10 秒后自动检查 GitHub 并在无 Release 时给出中文提示「尚未发布可用版本」；`CATCHWORD_ASR_INTEGRATION=1` 真实集成测试通过（下载 Node 22.23.4 + sherpa-onnx 2.0.4 + tiny.en 模型并校验 SHA-256，sidecar 识别 16k WAV 输出 cues）；OCR 脚本实测 `-ListLangs` 返回 `en-US / zh-Hans-CN`、对截屏 PNG 识别约 1.2s 输出合法 JSON；两张低对比度字幕截图经增强二值化后分别 133 词 0 乱码、123 词 1 乱码；划词助手实测启动约 1.8s 输出 `{"type":"ready"}`，应用开启开关后日志出现 `selection helper ready`；引擎模式本地生词提取实测同一句：初中 6 词 → 四级 5 → 六级 4 → 母语 3；Electron `net.fetch` 实测走系统代理 `127.0.0.1:7890` 访问 Google 免 Key 接口返回 200 与译文（Node fetch 失败）；真实 ECDICT 词典全流程实测 770,237 词条、建库 9.7s、DB 65 MB、查询毫秒级
- 实现进度：M0.5 截屏预览、热键录制；M1 翻译 + 生词 + 笔记 + 设置页；M1.1 右键菜单、本地模型；M1.2 考试体系水平、短语、词形还原、生词本页；M2 截屏 → OCR（PowerShell 脚本，含乱码率评估 + 对比度增强二值化兜底）→ 版面还原；M2.5 结果窗两步式；M3.2 划词翻译（鼠标钩子 + 模拟 Ctrl+C 取词 + 浮动「译」图标 + 点击翻译）；M3.3 翻译引擎（DeepL / Google）+ 引擎模式本地生词提取；M3.4 AI 服务商 6 个 + 每服务商独立 Key/URL/模型（config v2 自动迁移）；M3.5 引擎精简为 DeepL / Google，Google 未填 Key 走免 Key 网页接口，主进程 HTTP 统一走 net.fetch 自动使用系统代理；M3.6 内置 6 级考纲词表 + 选词逻辑优化 + ECDICT 词典下载与本地查询 + 硅基流动免费模型芯片（默认 Hunyuan-MT-7B）+ LLM 输出解析容错 + 小模型兼容（Hunyuan 纯文本翻译专用路径、GLM 去 JSON 模式与引号/换行修复）；T-401/403/405 OCR 增强（PP-OCR 第二引擎、置信度策略、版面多栏/表格/竖排）；M3 收尾（笔记搜索、导出、窗口设置、孤儿截图清理、E2E）；**播客 M5**：迁移 v3（10 张表）、RSS/Atom 解析（`fast-xml-parser`）、链接解析（Apple / 小宇宙 / YouTube / 直链）、feed-service（条件请求 + 事务 upsert）、8 个 `podcast:*` IPC、主窗 5 标签 + PodcastPage、刷新调度、设置页「播客」分区、config v3、E2E；**播客 M6**：播放器（模块级 store + 常驻 Audio + mediaSession）、播放条、播放页、进度/已听/自动下一集、稍后听队列、睡眠定时、任务栏按钮（`setThumbarButtons`）与托盘控制、离线下载（下载目录可配置 `podcast.downloadDir` + 设置页选择文件夹、Range 断点续传、`catchword://media/` 本地播放、单集下载入口）、E2E；**播客 M7**：官方字幕解析（VTT / SRT / JSON）、`transcript-service`（抓取 + 缓存 + 云端 `/audio/transcriptions` 转写）、`TranscriptView`（当前句高亮跟随 / 点句跳转 / 三态 / 自动滚动）、无字幕时「AI 识别字幕（云端）」兜底（`cloudAsrModel` 默认 whisper-1）、E2E；**播客 M8**：`prompts` / `translate-parse` / `translation-align` / `summary-chunks`、`podcast-llm`（SSE 流式）、`podcast-translate-service`（45 句/段、12 句/批、自动续段、缓存）、`podcast-word-service`（共享 `words` + `episode_words`）、`summary-service`（分块并发 notes → final）、`TranscriptView` 译文/关键词词片/词卡、`SummaryPanel`、生词本来源与「去听原句」、E2E；**播客 M9 · T-901**：本机 Whisper 离线 ASR（独立 Node 22 sidecar + sherpa-onnx 2.0.4 + 英文 tiny/base/small int8 模型按需下载校验、`podcast:asr*` 通道、设置页模型管理、无字幕单集本机识别、`format='local'` 缓存）、E2E；**M9 T-901 补充**：字幕区快速模型选择 `LocalModelPicker`（三档状态 / 大小、已安装即切、未安装「下载并使用」）与 `podcast:asrSelect` 通道；**修复**：已有字幕（官方 / 云端 / 本机）时字幕区头部常驻模型选择与「本机重新识别 / 云端重新识别」，设置页「本机 Whisper」新增当前模型徽标、整体下载进度条（`podcast:asrDownloadProgress`）与正确禁用态；**本机识别后台化**：`asr-job.ts` 模块级 store 持有任务（离开播放页 / 切换单集 / 标签页继续跑，单集列表与播放条显示进度），取消 10 分钟总超时改为单块 3 分钟无进展检测（长音频可跑完）；**云端语音转写独立配置**：设置页「云端语音转写」支持服务商快速选择（跟随当前 AI / OpenAI / Groq / 硅基流动 / 自定义）、每个服务商独立加密 API Key 与模型快速选择芯片；**本地音频导入**：播客页「导入本地」支持文件夹 / 多选文件（MP3 等音频 + 同名 LRC/SRT/VTT/JSON 字幕，LRC 解析 `parseLrc`），本地节目按文件名排序、本地协议播放、不联网刷新；**播放页滚动 / UI 修复**：双栏布局（左栏播放控制 / 总结 / 队列可整页滚动，右侧吸顶字幕面板内部滚动，避免嵌套滚动抢滚轮）；字幕手动滚动后持久暂停跟随 + 「回到当前句」；移除字幕项 `content-visibility` 虚拟化修复长字幕自动跟随错位；字幕列表 / 总结面板 memo 化，播放区卡片化与工具条整理；**播放页 UI 优化**：右侧字幕面板默认 58% 宽并拉满窗口高度、可拖动分隔条调宽（双击恢复），字幕工具条分段切换 + 折叠「识别设置」+ 上一句 / 下一句，跟随提示条 / 词卡悬浮覆盖，本集总结可收起与选项折叠，播放快捷键（空格 / ←→ / Shift+←→）；**M10 单词卡片复习**：新增「复习」标签（`ReviewPage`）与生词本「卡片复习」入口 / 状态徽标；`shared/review.ts` 简化 SM-2 四档评分与间隔预览、迁移 v4（`word_reviews` / `review_logs`）、`review-service` 与 `review:overview / queue / grade`、config v4 `review.newPerDay`（默认 20）；支持空格翻面、P 朗读、1–4 评分、S 跳过、Ctrl+Z 撤销上一张、忘记本轮重排、播客例句去听原句；概览含今日计划 / 近 7 天 / 连续天数；待 H10 验收；**M11 软件更新**：`electron-updater` + GitHub Releases（`shuhai65/Catchword`）；`shared/update.ts` 状态机（`UpdateState` / `reduceUpdateState` / `compareVersions` / `describeUpdateError`）、`update-service`（启动 10 秒后自动检查 + 每 6 小时、检查超时 45 秒、手动检查、下载进度 / 取消、重启并静默安装、GitHub Release 正文）、`update:getState / check / download / cancelDownload / install / openReleasePage / stateChanged`、设置页「软件更新」分区 + 顶栏提示胶囊、config v5 `update.autoCheck`、`electron-builder.yml` `publish` 与 `release:win` 脚本；待 H11 验收；**M9 · T-906 推荐订阅**：`shared/podcast/recommendations.ts`（12 档精选英文播客 + `normalizeFeedUrl` / `isSubscribedFeed`）、`recommendation-service`（推荐 + 已订阅状态）、`podcast:recommendations` 通道、`PodcastPage` 推荐订阅面板（教学精听 / 新闻泛听 / 口语与兴趣分组，一键订阅、已订阅标记，空态默认展开、已有订阅时头部按钮切换）
- 本地库驱动：`node:sqlite`（Electron/Node 内置，零原生依赖，见 02 D14）；当前 DB 迁移 v5（播客 v3 + 单词卡片复习 v4/v5），config v5（新增 `review.newPerDay`、`update.autoCheck`）
- 产品名「Catchword」（原名 摘词 / Zhaici），appId `com.catchword.app`，npm 包名 `catchword`，数据目录 `%APPDATA%\catchword\`（启动时自动迁移旧 `%APPDATA%\zhaici\`，见 03 §1；命名决策见 `docs/00-index.md` Q1）
