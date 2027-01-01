# 变更与交付记录（CHANGELOG）

> 按时间倒序记录 Catchword 的里程碑交付、修复与验证结果（提交号见各条）。详细设计见 `docs/`，各文档末尾另有细粒度变更记录；每次交付 / 修复在此追加一条。

## 2027-01-01

### 文档 · 精简 README 并添加 MIT 许可证（未提交）

- `README.md` 重写为项目基本信息：一句话介绍、核心功能（摘词 / 播客 / 单词卡片复习 / 本地优先 / 自动更新）、平台与技术栈、快速开始命令、数据与隐私说明、许可证；移除里程碑状态、发布流程与本地文档导航。
- 新增根目录 `LICENSE`（MIT License，Copyright (c) 2027 Catchword）；`package.json` 与 `package-lock.json` 的 `license` 由 `UNLICENSED` 改为 `MIT`。

### 修复 · 下载单测在仓库根目录残留临时目录（未提交）

- `tests/unit/podcast-download.test.ts` 有 4 个用例在 `setup()` 之前用模块级 `root` 计算下载目录，而 `afterEach` 已把 `root` 清空，导致路径退化为相对路径，每次 `npm run check` 都会在仓库根目录生成 `cancel-dir/`、`custom-dir/`、`resume-dir/`、`remove-dir/`（3–6 字节 mp3）。改为独立临时目录 `makeTempDir()` 并随 `afterEach` 清理；`npm run check` 42 文件 313 通过 / 1 跳过，测试后仓库根目录无残留。

### 优化 · 更换软件图标（二次元蓝发学习少女，未提交）

- **新图标**：使用用户提供的二次元插画（`resources/icon-source.png`，1254×1254）替换原扁平蓝底图标。新增 `scripts/process-icon.mjs`（基于项目已有 `pngjs`，无新增依赖）：自动裁掉原图白色外边距与圆角外白底（洪水填充为透明，透明边缘用预乘 alpha 盒式滤波缩放避免白边）、四周留约 1.2% 透明安全边，输出 `resources/icon.png`（512×512，透明圆角）与 `resources/tray.png`（32×32，取头部 + 耳机 + 词卡特写并套圆角遮罩，保证托盘小尺寸可辨认）。
- **打包验证**：`npm run build:win` 重建通过，`release/win-unpacked/Catchword.exe` 图标与 `resources/tray.png` 均已更新；解析生成的 `.icon-ico/icon.ico`（7 帧：16/24/32/48/64/128/256，均为 PNG 帧）确认 256 帧为新年图标；已用新构建覆盖 `release/`（`Catchword-0.1.0-setup.exe`、`.blockmap`、`latest.yml`、`win-unpacked`）。
- **脚本说明**：`scripts/gen-icon.mjs` 顶部标注为旧版程序化图标脚本（运行会覆盖新图标）；`resources/icon-source.png` 保留为图标源文件，后续替换图标只需替换源图后重跑 `node scripts/process-icon.mjs`。
- **验证**：`npm run check` 全绿（42 文件 313 通过 / 1 跳过）；打包产物托盘图标 32×32（3342 B）与 ico 256 帧目视核对通过。

### 新增 · 播客推荐订阅（M9 · T-906，未提交）

- **内置推荐**：`src/shared/podcast/recommendations.ts` 新增 12 档精选英文播客（RSS 直链 2027-01-01 实测可用），按「教学精听（BBC Learning English 5 档）/ 新闻泛听（BBC Global News Podcast、NPR Up First、NYT The Daily）/ 口语与兴趣（All Ears English、TED Talks Daily、Luke's English Podcast、Culips）」分组，每项含口音、难度、时长与更新频率、中文简介；纯函数 `normalizeFeedUrl` / `isSubscribedFeed` 用于已订阅判断（忽略协议 / 主机大小写 / 默认端口 / 末尾斜杠）。
- **主进程与契约**：`recommendation-service` 把推荐列表与 `podcasts` 表合并，返回 `PodcastRecommendationView[]`（`subscribed` + `podcastId`，本地 `local://` 节目不参与匹配）；新增 `podcast:recommendations` 通道与 `window.api.podcast.recommendations()`；一键订阅复用现有 `podcast:add`（抓取 RSS、事务写入节目与单集、广播刷新）。
- **播客页 UI**：新增「推荐订阅」面板（`data-testid="podcast-recommend-panel"`）：分组卡片 + 首字母封面占位（不预加载外部封面）+ 「订阅 / 订阅中… / 已订阅」按钮；没有订阅时面板默认展开（空态推荐），已有订阅时由头部「推荐订阅 / 收起推荐」按钮切换；订阅成功后保持面板展开、提示「已订阅「xxx」（N 集）」、自动选中新节目并刷新列表；失败在面板内提示中文原因。
- **文档**：`01 §8.2 / §8.3.2`、`02 §11.2 / §11.3`、`04 §10.1 / §10.2`、`05 §8.5 T-906`、`06 R40`、`00-index`、`08-handoff`、`AGENTS.md`、`README.md`。
- **验证**：`npm run check` 全绿（42 文件 313 通过 / 1 跳过，新增 `tests/unit/podcast-recommend.test.ts` 4 例：推荐数据完整性、地址归一化、未订阅状态、订阅后匹配与取消恢复）；`npm run test:e2e` 9 条通过（新增 `tests/e2e/recommend.spec.ts`：空态面板、分类分组、12 张卡片、订阅按钮可用、IPC 列表与订阅状态）；真机探针通过系统代理一键订阅 BBC 6 Minute English 成功（356 集，卡片变为「已订阅」，单集列表加载 60 条）。

### 新增 · M11 软件更新（GitHub Releases 自动更新，待 H11 验收，未提交）

- **方案**：引入 `electron-updater`（依赖登记见 `docs/02-architecture.md §2`，决策 D67，架构 §12）；更新源固定为公开仓库 GitHub Releases `shuhai65/Catchword`（免 Token）；`electron-builder.yml` 增加 `publish`（构建生成 `latest.yml` / `Catchword-<version>-setup.exe.blockmap` 并内嵌 `resources/app-update.yml`），新增 `npm run release:win`（`--publish always`，需 `GH_TOKEN`）用于发布；本地 `npm run build:win` 只构建不发布。
- **共享状态机（`src/shared/update.ts`）**：`UpdateState` / `UpdateEvent` / `reduceUpdateState` 纯函数（`unsupported / idle / checking / available / not-available / downloading / downloaded / error`；进度钳制 0–100；取消回 `available`；错误区分 `check / download` 阶段）、`compareVersions` / `isNewerVersion` / `normalizeTag`、`formatBytes`、`normalizeReleaseNotes`、`describeUpdateError`（英文错误 → 中文提示：未发布 Release / 缺 `latest.yml` / 网络或代理 / 签名 / sha512 / 超时等）；单测 `tests/unit/update.test.ts` 10 例。
- **主进程**：`update-service`（`autoDownload=false` 只检查不自动下载、`autoInstallOnAppQuit=true`、`allowPrerelease=false`、feed 固定 github；启动 10 秒后自动检查 + 每 6 小时、单次检查超时 45 秒、手动检查、下载 / 取消（`CancellationToken`）/ 重启并静默安装（`quitAndInstall(true, true)` → `--updated /S --force-run`）、GitHub API 拉 Release 正文补更新说明与发布页链接）；`ipc/update.ts` 提供 `update:getState / check / download / cancelDownload / install / openReleasePage` 与 `update:stateChanged` 广播；config v5 新增 `update.autoCheck`（默认 `true`，旧配置深合并写回）；`before-quit` 清理定时器；`openReleasePage` 仅允许打开本项目 GitHub 地址。
- **渲染层**：`update-store`（模块级 store + `useSyncExternalStore`，preload 以 Set 多播）；设置页新增「软件更新」分区（当前版本 / 最新版本 / 上次检查 / 状态文案 / 进度条与速度 / 下载更新 / 取消下载 / 重试 / 重启并安装 / 打开发布页 / 自动检查开关 / 开发模式提示）；顶栏更新提示胶囊（「发现新版本 vX」「更新下载 xx%」「重启以更新」），点击跳到设置页该分区；`main.tsx` 传递 `focusSection` 触发平滑滚动。
- **文档**：`01 §10`、`02 §2 / D67 / §12`、`03 §7`（config v5）、`04 §12`（契约与 Release 产物）、`05 §10`（M11 任务 / 验收 / H11）、`06 §4`（R34–R39）、`00-index`、`08-handoff`、`AGENTS.md`、`README.md`（发布新版本说明）。
- **验证**：`npm run check` 全绿（41 文件 309 通过 / 1 跳过）；`npm run test:e2e` 8 条通过（新增 `tests/e2e/update.spec.ts`：设置页分区、当前版本、开发模式提示与按钮状态、IPC 状态 / 检查安全返回、自动检查开关持久化到 config v5）；`npm run build:win` 通过并产出 `release/latest.yml`、`Catchword-0.1.0-setup.exe.blockmap`、`win-unpacked/resources/app-update.yml`（electron-updater 128 个文件已打入 asar）；打包版探针确认 `updater initialized`、启动 10 秒后自动检查 GitHub，无 Release 时给出中文提示「尚未发布可用版本（GitHub 仓库还没有 Release）」；已用新构建覆盖 `release/` 安装包与 `win-unpacked`。

## 2026-12-30

### 优化 · 全局 UI 打磨与性能优化（未提交）

- **启动优化**：结果窗预热延后 1.2s、生词本词典释义刷新延后 1.8s、PP-OCR 预热从 2.5s 延后到 6s，不再与首屏渲染争抢主进程与磁盘；探针实测启动到可交互约 1.2s（原约 5.3s）。
- **查询优化**：词典 `lookupWord` 增加进程内结果缓存（上限 5000 条，含未命中；删除 / 安装 / 关闭时清空），重复查词与生词本刷新更快；复习概览把近 7 天与连续天数的两次日志扫描合并为一次（IPC 约 14ms → 10ms）。
- **列表性能**：笔记页改为每页 20 条分页（原一次 100 条）；播客单集列表新增标题 / 简介筛选与每次 60 条增量渲染（303 集节目首屏 246ms，底部「显示更多」），并更新过时的副标题文案。
- **UI 打磨**：笔记 / 生词本统一页头（大标题 + 数量 + 搜索 + 清空）；翻译页新增「新闻 / 学术 / 日常」示例句芯片与清空按钮；设置页新增吸顶分区导航（点击平滑跳转、滚动高亮、底部自动定位最后一项）；单集筛选栏吸顶；统一按钮 / 链接 / 分段的 `:focus-visible` 焦点样式。
- **测试**：E2E 增加单集筛选与设置页导航断言；`npm run check` 全绿（40 文件 294 通过 / 1 跳过）；`npm run test:e2e` 7 条通过；已重建并覆盖 `release/win-unpacked` 与 `release/Catchword-0.1.0-setup.exe`；未提交 git。

### 优化 · M10 单词卡片复习 UI 与体验增强（未提交）

- **概览页**：统计卡片增加语义色与说明；新增「今日计划」面板（今日新词进度条 `已学 / 上限`、下次到期时间、到期提示）与「近 7 天复习量」柱状图（今天高亮）、连续复习天数；非标准每日新词上限也会出现在下拉中。
- **卡片交互**：正面新增系统朗读按钮（Web Speech API，`speak.ts`，零依赖，快捷键 P）；切卡淡入动画与答案淡入；背面按「释义 / 例句 / 播客例句 / 来源与出现次数 / 当前间隔 / 已复习次数」分区展示。
- **撤销上一张**：评分后写入 `review_logs.prev_state` 快照（迁移 v5），工具栏与完成页均可撤销上一张（Ctrl+Z），删除最近日志并恢复评分前状态（新词回到新词，已学回到旧间隔 / ease / 到期时间）；同时回退本轮进度与统计。
- **完成页**：显示本轮张数、记住率（记得 + 简单占比）、四档评分次数与跳过数；提供撤销上一张 / 再来一轮 / 返回概览。
- **测试与稳定性**：新增 `review:undo` 契约与单测（撤销新词 / 撤销回上一次状态 / 无日志报错）；E2E 增加撤销与今日计划 / 连续天数断言，并新增 `tests/e2e/helpers.ts` 等待主窗页面，修复隐藏结果窗与主窗的 `firstWindow()` 竞态导致的偶发启动超时。
- 验证：`npm run check` 全绿（40 文件 294 通过 / 1 跳过）；`npm run test:e2e` 7 条通过；真实数据副本探针核对概览 / 正反面 / 960 宽布局 / 撤销按钮；已重建并覆盖 `release/win-unpacked` 与 `release/Catchword-0.1.0-setup.exe`；未提交 git。

### 新增 · M10 单词卡片复习（待 H10 验收，未提交）

- **设计**：01 §9（交互与简化 SM-2 调度表）、02 D66、03 §11（迁移 v4 / config v4）、04 §11（类型与 IPC 契约）、05 §9（M10 任务与验收）、06 R27–R30。
- **调度算法（`shared/review.ts`）**：四档评分（忘记 / 模糊 / 记得 / 简单），ease 2.5（钳制 1.3–3.0），间隔上限 365 天；新词 good 1 天 / easy 3 天 / hard 1 天 / again 10 分钟后到期；已学 good ×ease、hard ×1.2 降 ease、easy ×ease×1.3 升 ease、again 归零 10 分钟并记 lapses；间隔 ≥ 21 天计为已掌握；按钮显示下次间隔预览。
- **数据与后端**：迁移 v4 新增 `word_reviews`（每词状态）与 `review_logs`（评分日志，级联删除）；`review-service` 提供概览（待复习 / 新词 / 今日已复习 / 今日已学新词 / 已掌握 / 下次到期）、队列（到期复习按 `due_at` 升序在前，新词按每日上限取最近出现）与评分；`review:overview / queue / grade` 通道与 zod 校验；config v4 新增 `review.newPerDay`（默认 20，0–100）；`WordRecord.review` 返回复习状态供生词本展示。
- **界面（`ReviewPage` + 生词本联动）**：主窗新增「复习」标签；概览统计卡片、每日新词上限下拉、开始复习；卡片正面显示单词 / 音标 / 词性 / 状态，点击或空格 / Enter 翻面，背面显示完整释义、例句、播客例句「去听原句」、来源与出现次数；四档评分按钮带间隔预览，支持 1–4 评分、S 跳过、忘记的卡片本轮后移第 3 张再次出现；本轮完成统计；生词本头部新增「卡片复习」按钮、卡片显示新词 / 待复习 / 已掌握徽标、复习间隔与下次复习时间。
- 验证：`npm run check` 全绿（40 文件 293 通过 / 1 跳过，新增 `tests/unit/review.test.ts` 8 例，迁移与设置测试更新至 v4）；`npm run test:e2e` 7 条通过（新增 `tests/e2e/review.spec.ts`）；真机数据副本探针核对概览 / 正反面 / 评分 / 生词本徽标截图；已重建并覆盖 `release/win-unpacked` 与 `release/Catchword-0.1.0-setup.exe`；未提交 git。

### 优化 · 播放页 UI：字幕区加宽、工具条整理与操作便捷性（未提交）

- **字幕区更大**：双栏改为可拖动分隔条，默认右侧字幕区占 58%（960×660 窗口下可见约 9–10 句，原约 5 句）；字幕面板高度随窗口拉满并吸顶；拖动分隔条可调宽（36%–72%），比例持久化，双击恢复默认；窗口 < 900px 退回单列。
- **头部瘦身**：原文 / 译文 / 双语与完整翻译 / 关键词改为分段按钮一键切换；「翻译」主按钮并入工具条；来源徽标 + 操作提示一行显示；本机模型与重新识别收进可折叠的「识别设置」面板；新增上一句 / 下一句按钮。
- **不挤压内容**：暂停自动跟随提示条改为悬浮在字幕列表底部的胶囊（含「回到当前句」）；关键词词卡改为悬浮卡片，不再把字幕列表挤小；对应给列表底部预留滚动空间。
- **操作便捷**：播放快捷键（空格播放 / 暂停，←/→ ±5 秒，Shift+←/→ ±15 秒，输入框聚焦不拦截）；返回按钮移入左栏卡片；倍速 / 睡眠定时 / 稍后听改为三列紧凑布局；本集总结头部常驻生成按钮，已有总结时可「收起总结 / 展开总结」和「调整选项」。
- 验证：`npm run check` 全绿（39 文件 284 通过 / 1 跳过）；`npm run test:e2e` 6 条通过（同步更新识别设置展开与分段模式切换选择器）；探针验证分隔条拖动 597→721、双击恢复 597，空格暂停、下一句跳转、跟随暂停浮条显示与恢复；截图核对 960×660 / 1100×700 / 1280×800 布局；已重建并覆盖 `release/win-unpacked` 与 `release/Catchword-0.1.0-setup.exe`；未提交 git。

### 修复 · 字幕自动跟随在长字幕下错位（未提交）

- **根因**：`.cue-item` 使用了 `content-visibility: auto` + `contain-intrinsic-size: auto 44px` 做渲染虚拟化；离屏字幕句未真正布局，高度按 44px 估算，`getBoundingClientRect` 计算出的滚动目标严重偏离真实位置。长字幕（303 句 BBC 单集）实测跳到 2:30 后 active 句位于可视区外（`relTop -666px`），自动跟随乱跳 / 找不到当前句；短字幕（24 句 LRC）不明显。
- **修复**：移除 `.cue-item` 的 `content-visibility` / `contain-intrinsic-size`，所有字幕句参与真实布局，滚动目标按真实高度计算；保留 `CueList` memo（只有 activeIndex / 字幕 / 译文变化才重渲染）控制性能。
- **交互细节**：点击词片 / 按钮不触发暂停跟随；点击字幕句跳转后恢复跟随（直接由 activeIndex 变化触发滚动，避免两次平滑滚动叠加）。
- 验证：`npm run check` 全绿（39 文件 284 通过 / 1 跳过）；`npm run test:e2e` 6 条通过；BBC 303 句单集探针（跳到 2:30 后连续观察 14 秒）：active 句 `relTop` 稳定在 74 / 133 / 103 px（列表高 337px，居中显示），修复前为 -666 / 1338 px 乱跳；本地 24 句 LRC 单集跟随正常；已重建并覆盖 `release/win-unpacked` 与 `release/Catchword-0.1.0-setup.exe`；未提交 git。

### 修复 · 播放页仍无法上滑：双栏布局 + 字幕跟随持久暂停（未提交）

- **补充根因**：① 字幕列表（46vh 高）与外层页面嵌套滚动：在字幕区滚轮向上会先滚字幕列表，滚轮被列表吃掉，页面像卡住无法上滑到播放控制区；② 字幕自动跟随只在 4 秒内暂停，切句后会把正在往上翻看的字幕列表重新拉回当前句。
- **布局**：`PlayerPage` 改为双栏（`.player-layout`）：左栏播放控制 / 本集总结 / 稍后听队列整页滚动；右栏吸顶字幕面板（`position: sticky`，高度 `clamp(360px, calc(100vh - 220px), 720px)`）内部独立滚动，两列互不抢滚轮；窗口 < 760px 退回单列。总结与字幕可同时看到，生成总结后左栏滚动定位、右栏字幕保持可见。
- **字幕跟随**：用户手动滚动字幕列表（wheel / touch / pointerdown）后**持久暂停**自动跟随并显示「已暂停自动跟随 + 回到当前句」提示条；点击「回到当前句」/ 点击某句 / 切换单集恢复跟随，不再定时自动弹回。
- 验证：`npm run check` 全绿（39 文件 284 通过 / 1 跳过）；`npm run test:e2e` 6 条通过；探针（真实数据，1280×800 / 960×660 / 800×600）：左栏滚轮页面 `scrollTop` 0 ↔ 284 正常；右栏滚轮上滑立即暂停、8 秒后位置不回弹；截图核对双栏布局；已重建并覆盖 `release/win-unpacked` 与 `release/Catchword-0.1.0-setup.exe`；未提交 git。

### 修复 · 播放页滚动跳动与 UI 优化（未提交）

- **根因**：`TranscriptView` 当前句自动跟随使用 `el.scrollIntoView({ block: 'center', behavior: 'smooth' })`，会连带滚动所有可滚动祖先（包括外层 `.content`），导致播放时每次切句都把整页拽回字幕区；生成总结后页面变长，滚动到底看总结时会被再次拽回，表现为「上下滑动有问题」。同时 `PlayerPage` 每 ~250ms 随播放进度重渲染，`TranscriptView` 全量渲染几百条字幕造成滚动卡顿。
- **滚动修复**：当前句跟随改为基于 `getBoundingClientRect` 只滚动 `.transcript-list` 容器内部；手动滚动列表暂停跟随 4 秒；进入播放页 / 切换单集时把 `.content` 滚动位置重置到顶部；生成总结完成后自动把总结滚入视野（只滚 `.content`）。
- **性能**：抽出 `memo(CueList)`（仅 activeIndex / 字幕 / 译文 / 关键词变化才重渲染），`SummaryPanel` 也 memo 化，播放进度刷新不再全量 diff 字幕列表。
- **UI 优化**：播放传输区（进度 / 控制 / 倍速 / 睡眠定时 / 稍后听）合并为 `.player-transport` 浅色卡片；封面 / 标题 / 间距打磨；字幕头部拆成主行（字幕来源 + 翻译模式 / 显示切换）与识别工具条（本机模型选择 + 重新识别），紧凑模式下下载按钮文案缩短；字幕列表最大高度提升到 `min(46vh, 440px)`；总结区标题独立、正文 `overflow-wrap: anywhere`、行高与留白优化；播放页宽度 960px。
- 验证：`npm run check` 全绿（39 文件 284 通过 / 1 跳过）；`npm run test:e2e` 6 条通过；滚动探针（真实本地节目播放中把页面滚到底，等待 9 秒跨句后 `scrollTop` 保持 567 不变，字幕列表内部自行滚动到 78；生成总结视图 `scrollTop` 前后一致）；已重建并覆盖 `release/win-unpacked` 与 `release/Catchword-0.1.0-setup.exe`；未提交 git。

### 新增 · 播客本地音频导入（MP3 + LRC 等字幕）（未提交）

- **入口**：播客页顶部新增「导入本地」面板：「选择文件夹…」或「选择文件（可多选）…」；文件夹导入把该目录下的音频（mp3 / m4a / aac / ogg / opus / flac / wav）归为一个本地节目（`source = local`，作者「本地文件」），自动配对同目录同名 / 同前缀字幕（`.lrc` / `.srt` / `.vtt` / `.json`）；只选音频文件时也会自动配对同目录字幕。
- **LRC 解析**：`shared/podcast/transcript-parser.ts` 新增 `parseLrc`（支持 `[mm:ss.xx]` / `[mm:ss.xxx]` / `[mm:ss]`、一行多时间标签、忽略 `[ar:]` 等元数据；结束时间取下一条开始，末条按文本长度估算）；`parseTranscript` 自动识别 LRC；字幕来源显示「本地字幕 · LRC」。
- **数据与播放**：无需 DB 迁移——本地节目 `feed_url = local://<目录>`（`source` 列沿用 rss、接口映射 `local`），`episodes.audio_url` 存音频绝对路径、`guid` 存文件名（单集按文件名升序，标题去掉开头序号）、`published_at` 空串；字幕写入 `episode_transcripts`（`source=feed`、`format=lrc/srt/vtt/json`）；`Episode.localFile` 标记本地单集，`catchword://media/<episodeId>` 放行本地文件，`mediaUrlFor` 走本地协议；本地节目不参与联网刷新、不显示下载按钮、移除只删库记录不动原文件；重复导入去重更新。
- **IPC**：新增 `podcast:importLocalFolder` / `podcast:importLocalFiles` → `LocalImportOutcome`（取消 / 导入摘要 `LocalImportSummary`）。
- 验证：`npm run check` 全绿（39 文件 284 通过 / 1 跳过；新增 `podcast-local.test.ts` 3 例与 LRC 解析用例）；`npm run test:e2e` 6 条通过（新增 `tests/e2e/local.spec.ts`：本地文件夹导入、LRC 字幕、本地协议播放）；用 `C:\code\New-Concept-English\新概念英语第3册美音（MP3+LRC）\NCE3-美音-(MP3+LRC)`（60 MP3 + 60 LRC）验证导入 60 集全部带字幕、播放与 LRC 高亮正常；`release/Catchword-0.1.0-setup.exe` 与 `release/win-unpacked` 重建并覆盖；未提交 git。

## 2026-12-27

### 修复 · 云端语音转写（AI 字幕模型）缺少 API Key 与快速选择（未提交）

- **问题**：设置页「AI 字幕模型」只有一个模型名输入框 + 「保存模型」，只能复用当前 AI 服务商的 Base URL / Key，既不能单独配置语音转写服务的 API Key，也没有服务商 / 模型快速选择。
- **独立配置**：新增共享预设 `src/shared/podcast/cloud-asr.ts`：`跟随当前 AI 服务商`（默认，保持旧行为）/ `OpenAI Whisper`（`whisper-1`）/ `Groq Whisper`（`whisper-large-v3`、`whisper-large-v3-turbo`）/ `硅基流动 SenseVoice`（`FunAudioLLM/SenseVoiceSmall`）/ `自定义转写接口`（Base URL + 模型名，本地地址 Key 可留空）。
- **API Key**：`config.json` 的 `podcast` 新增 `cloudAsrProvider`、`cloudAsrBaseUrl` 与 `cloudAsrKeys`（各服务商独立 DPAPI 加密保存，`follow` 不存 Key，视图只暴露掩码 `cloudAsrApiKeyMask` 与已保存 Key 的服务商列表 `cloudAsrKeyedProviders`）；`settings:update` 支持 `podcast.cloudAsrApiKey`；主进程 `getCloudAsrRuntime()` 按服务商解析 Base URL / Key / 模型，专用服务商缺 Key 时给出明确提示。
- **设置页 UI**：该分区重做为卡片（服务商芯片 + 提示 + Base URL / 模型输入 + 模型快速选择芯片 + 独立 API Key 输入与「已保存」掩码 + 保存设置），点服务商芯片即切换并回填默认模型。
- 验证：`npm run check` 全绿（38 文件 280 通过 / 1 跳过；`settings-podcast.test.ts` 新增云端转写服务商 / Key 加密落盘 / 切换服务商 Key 互不覆盖 / `getCloudAsrRuntime` 用例）；`npm run test:e2e` 5 条通过（`transcript.spec.ts` 增加设置页云端转写分区与服务商 / 模型芯片断言）；`npm run build` 通过；`release/Catchword-0.1.0-setup.exe` 与 `release/win-unpacked` 重建并覆盖；未提交 git。

### 修复 · 本机识别长音频超时与后台运行（未提交）

- **问题**：28 分钟单集用 `small` 模型识别超过 10 分钟被强制停止（`asr-runner` 固定 10 分钟总超时）；且识别状态绑在 `TranscriptView` 组件内，离开播放页 / 切换单集会在卸载时调用 `asrCancel` 取消任务。
- **超时**：`asr-runner` 移除 10 分钟总超时，改为 ready 30 秒超时 + 单块（25 秒音频）3 分钟无进展卡死检测；每完成一块（`podcast:asrProgress`）重置计时，长音频可一直跑到完成；真正卡死时提示「本机识别长时间没有进展，已停止（可换更小模型或稍后重试）」，仍可随时取消。
- **后台运行**：新增 `renderer/main/podcast/asr-job.ts` 模块级 store（`useAsrJob` / `startLocalAsrJob` / `cancelLocalAsrJob`），识别任务脱离组件生命周期；离开播放页、切换单集、切换标签页都不取消（同一时间只跑一集，另一集点击会提示）；`TranscriptView` 卸载只取消翻译不取消识别，重进该集可继续看到逐块进度、百分比与已用时；单集列表行新增「本机识别中 xx% / 准备音频」徽标，底部播放条显示「本机识别中 xx%」；任务完成写入缓存并刷新列表，回到该集即显示 `本机识别 · small.en`。
- 验证：`npm run check` 全绿（38 文件 279 通过 / 1 跳过）；真机探针（真实 small 模型 + 6 秒 WAV 单集）：开始本机识别后立即返回单集列表，列表行与播放条显示识别中，后台 6 秒完成，重新进入该集显示「本机识别 · small.en」1 句字幕；`npm run build`、`npm run test:e2e` 5 条通过；`release/Catchword-0.1.0-setup.exe` 与 `release/win-unpacked` 重建并覆盖；未提交 git。

### 修复 · 本机 Whisper 模型选择与设置页（未提交）

- **问题 1（字幕识别选不了本地模型）**：`TranscriptView` 只在「完全没有字幕」的空态显示 `LocalModelPicker`，且已有字幕时只有 `format='local'` 才显示选择器、`format='cloud'` 只能「重新识别（云端）」。用户已用云端识别过的单集（`format='cloud'`）或官方字幕单集无法切到已下载的本机模型。现改为：已有字幕（官方 / 云端 / 本机）时字幕区头部常驻紧凑版 `LocalModelPicker`，并提供「本机重新识别」「云端重新识别」两个入口（未下载本机模型时本机入口禁用并给出提示）；本机识别进行中在进度行旁提供「取消本机识别」；重跑后按新字幕重新对齐已缓存译文。
- **问题 2（设置页「本机 Whisper」未做好）**：新增 `podcast:asrDownloadProgress` 事件与 `AsrDownloadProgress` 类型（`asr-assets` 对运行时 + 模型所有待下载文件按总字节折算整体百分比，`asr-service` 节流广播）；设置页显示运行时状态 + 「当前模型：small.en」徽标、模型卡片列表间距、下载中整体进度条（阶段 · 当前文件名 · 百分比）与按钮百分比；`AsrModelStatus.active` 仅在模型安装完整时为 true（修复「使用中 + 未下载」矛盾状态）；下载开始 / 结束 / 失败均广播 `settingsChanged`，跨页面状态一致；`LocalModelPicker` 同步显示下载百分比；并发下载不同模型返回 `E_PODCAST_ASR`。
- 验证：`npm run check` 全绿（38 文件 279 通过 / 1 跳过；`podcast-asr.test.ts` 补充「配置残留指向未安装模型时 active=false」断言）；`npm run test:e2e` 5 条通过（`transcript.spec.ts` 增加云端字幕单集头部显示本机模型选择器、「本机重新识别」在无模型时禁用的断言）；`npm run build` 通过；用真实缓存数据（云端字幕 + small 模型已安装）截图核对播放页头部与设置页显示；`release/Catchword-0.1.0-setup.exe` 与 `release/win-unpacked` 已用含本次修复的构建覆盖（打包经 npmmirror 镜像完成，并启动打包后的 exe 核对头部选择器与「本机重新识别」可用）；未提交 git。

### 播客 M9 · 本机 Whisper 快速模型选择（未提交）

- 字幕区新增快速选择模型 UI：`src/renderer/main/podcast/LocalModelPicker.tsx`，挂在无官方字幕的「本机识别（Whisper）」旁（完整模式：本机模型下拉 + 状态 + 下载按钮）与已用本机识别的「重新识别（本机）」旁（紧凑模式）；选项显示 Tiny / Base / Small 的「使用中 / 已下载 / 未下载（约 N MB）」，选中未下载模型时显示「下载并使用（约 N MB）」并提示首次安装约 112 MB 运行时，下载完成自动启用。
- 接口：新增 `podcast:asrSelect`（`{ model }` → `AsrStatus`）；主进程 `selectAsrModel` 只切到已安装模型并写入 `podcast.asrModel`，未下载返回 `E_PODCAST_ASR`；`shared/ipc.ts` / `shared/api.ts` / `preload` / zod / IPC handler 同步；设置页已下载模型的「使用」按钮改走 `asrSelect`。
- 验证：`npm run check` 全绿（38 文件 279 通过 / 1 跳过；`tests/unit/podcast-asr.test.ts` 新增「`asrSelect` 只切换已安装模型，未下载报 `E_PODCAST_ASR` 且保持原模型」用例）；`npm run test:e2e` 5 条通过（`transcript.spec.ts` 新增快速选择器三档大小与下载按钮文案随选择更新、`asrSelect` 未下载返回 `E_PODCAST_ASR` 断言）；`npm run build:win` 重建通过（NSIS 安装包含本次 UI）；未提交 git。

### 播客 M9 · 本机 Whisper 离线 ASR（T-901，未提交）

- 共享契约与资产清单：新增 `src/shared/podcast/asr-models.ts`（Node `22.23.4`、`sherpa-onnx-node@2.0.4`、`sherpa-onnx-win-x64@2.0.4`、英文 tiny / base / small int8 模型的 URL、精确大小与 SHA-256）与 `src/shared/podcast/asr-audio.ts`（16k 单声道 16bit WAV 编码 / 校验）；新增 `AsrModelId` / `AsrStatus` / `AsrProgress` / `AsrAudioPayload` 与 zod schema；IPC 通道 `podcast:asrStatus / asrDownload / asrRemove / asrAudio / asrRun / asrCancel / asrProgress`。
- 主进程：`asr-archive`（安全 tar.gz 解压，拒绝绝对路径 / 盘符 / `..` / 特殊项）、`asr-assets`（流式下载 + SHA-256 / 大小校验 + 原子安装 / 删除）、`asr-runner`（Node 22 sidecar：ready / 10 分钟超时、stdout JSON 行 zod 校验、进度、取消与退出清理）、`asr-service`（本地已下载音频优先，否则主进程 `httpFetch`；WAV 校验与受控临时 WAV；文本清洗 / `splitLongCues`；字幕缓存 `source='asr'`、`format='local'`）；新增 `native/asr-sidecar/{main.js,package.json}` 并由 `electron-builder.yml` 复制；数据目录新增 `asr/`；应用退出终止全部 ASR 子进程。
- 渲染层：`renderer/main/podcast/asr-audio.ts`（`AudioContext.decodeAudioData` + `OfflineAudioContext` 重采样 16k 单声道 → WAV 字节）；`TranscriptView` 无官方字幕时新增「本机识别（Whisper）」入口（未下载模型时禁用并提示、按块进度、取消、来源「本机识别 · tiny.en」、重新识别按来源走本机 / 云端）；`SettingsPage` 新增「本机 Whisper」分区（运行时状态 + tiny / base / small 卡片，下载 / 使用 / 删除）；`preload` / `api` 同步。
- 验证：`npm run check` 全绿（38 文件 278 通过 / 1 跳过，新增 `tests/unit/podcast-asr.test.ts` 7 例）；`npm run build` 通过；`npm run test:e2e` 5 条通过（`transcript.spec.ts` 增加本机按钮禁用、`Uint8Array` WAV 经 IPC / zod 到达 `asrRun` 业务校验、`asrAudio` 字节、设置页模型卡片断言）；`npm run build:win` 通过（`release/Catchword-0.1.0-setup.exe` 162 MB，`release/win-unpacked/resources/asr-sidecar/{main.js,package.json}` 就位）；`CATCHWORD_ASR_INTEGRATION=1` 可选集成测试通过（真实下载 Node 22 + sherpa-onnx + tiny.en 模型，sidecar 识别 16k WAV 输出 cues）；未提交 git。
- 待验收：应用内真实模型下载与离线识别由用户真机验收（E2E 不下载 200MB+ 模型）；`build:win` 安装包尚未在干净目录安装运行。

### 文档记录 · README 重写与 CHANGELOG 建立（`9d041cc`）

- 重写 `README.md`：项目定位（摘词 + 播客）、当前状态（M5–M8 已交付，待 H7–H9，M9 按需）、功能清单、下载目录与 AI 字幕模型等关键设置、开发 / 验证命令、文档导航（新增 `CHANGELOG.md`）。
- 新增本文件：按时间倒序汇总 2026-12-27 的交付（M8、T-708、M7、M6、M5、播客文档、项目重命名）与摘词 M0–M3.6。
- 状态同步：`docs/01 §8` / `docs/02 §11` / `docs/04 §10` / `docs/05 §8` 统一为「M5–M8 已实现、待 H7–H9、M9 按需」；`docs/00-index.md` 升至 v0.54；`docs/08-handoff.md` 升至 v3.6 并补 M8 提交号 `525b0b9`；`AGENTS.md` 同步当前状态、H6 已通过，并在工作流中要求每次交付追加 CHANGELOG。

### 播客 M8 · 翻译 / 关键词 / 生词 / 本集总结（`525b0b9`）

- **流式分段翻译**：从当前播放句起，45 句/段、12 句/批串行请求，SSE 流式解析、逐批显示；可停止 / 继续；段尾剩余 ≤ 12 句且开启「自动续段」时自动继续；译文按原文归一化 hash 缓存（`episode_translations`），重新切句后按原文对齐复用（部分缓存同样生效）；字幕原文 / 译文 / 双语三态真正可用。
- **关键词模式**：复用英语水平（`keywordLevel`），只标超出水平的词；字幕下方词片（词 + 词性）→ 词卡（词 / 音标 / 词性 / 释义 / 例句）→「加入生词本」。
- **生词本共享**：播客生词写入共享 `words`（词典优先释义、`lookups + 1`，与摘词保存的同一词自动合并）+ `episode_words` 快照；生词本卡片显示来源徽标（笔记 / 播客），播客例句可「去听原句」跳回该集时间点播放。
- **本集总结**：字幕按 ≤ 6000 字符分块 → 并发 2 路提炼要点 → 合成【一句话】【要点】【能拿走的】三段式（项目符号清洗）；支持侧重选择 + 额外要求；按集缓存、可重新生成、显示分块进度。
- 失败处理：单批重试 1 次；无字幕 / 未配置 Key / 401 / 429 / 超时中文提示；取消后已落库批次保留。
- 验证：`npm run check` 37 文件 271 单测全绿（新增 translate 15 例 + summary 3 例）；`npm run test:e2e` 5 条通过（新增 `tests/e2e/translate.spec.ts`）。
- 文档：01 §8、02、03、04 §10.5–10.6、05 §8、07、08-handoff v3.5、00-index v0.53、AGENTS。

### 修复 T-708 · AI 识别字幕清洗与分句（`26ea3c6`）

- 背景：用户反馈硅基流动 `FunAudioLLM/SenseVoiceSmall` 识别结果有奇怪字符 / 表情、标点后缺空格、整段未分句（该模型只返回整段 `{"text"}`，无 `segments` / 时间戳）。
- `cleanAsrText`：去 `<|...|>` 特殊 token、表情 / 象形符号（含变体选择符 / ZWJ / 肤色修饰）、`[laughter]` / `[Music]` 等噪音标签、控制字符；修正标点前空格与标点后缺空格（`absolutely.Reject` → `absolutely. Reject`）。
- `splitSentences` + `estimateCuesFromText`：无时间戳时清洗 → 按句拆分 → 按 `duration_sec`（WAV 头解析兜底）按字数占比估算时间轴，未知时长按约 14 字符/秒估算。
- `TranscriptResult.warning` + 界面提示条 +「重新识别（换模型后重跑）」；设置页提示英文播客优先 Whisper 类模型（`whisper-1` / `whisper-large-v3`）。
- 验证：`npm run check` 35 文件 256 单测全绿；`npm run test:e2e` 4 条通过（`transcript.spec.ts` 改为 mock 整段返回，验证清洗 + 分句 + 提示）。
- 文档：01 §8、02、04 §10.4 / §10.4.1、05 §8（T-708）、07、08-handoff v3.4、00-index v0.52、AGENTS。

### 播客 M7 · 字幕与云端 AI 识别（`da01f6b`）

- 官方字幕：`transcript-parser`（VTT / SRT / JSON → `Cue[]`，去标签 / 排序 / 去重；`findActiveCueIndex` / `splitLongCues` / `parseTranscriptionResponse`）；`transcript-service.getTranscript`（缓存 → 抓取 `podcast:transcript` URL → 解析 → 缓存，失败返回空不抛错）。
- 字幕视图 `TranscriptView`：当前句高亮跟随播放位置并自动滚动（手动滚动暂停跟随 3s）、点句跳转、三态切换（`subtitleDisplay` 持久化）、`content-visibility` 长列表优化。
- 无官方字幕兜底（D65：用语音识别而非聊天模型「生成」文本）：`podcast:transcribeStart` → `POST {baseUrl}/audio/transcriptions`（multipart：`file` / `model = podcast.cloudAsrModel` 默认 `whisper-1` / `response_format=verbose_json`，400 降级 `srt` 重试）→ 写 `episode_transcripts`（`source='asr'`、`format='cloud'`）；优先读已下载本地音频（≤ 30MB）；仅用户点按钮时上传；设置页新增「AI 字幕模型」。
- 验证：`npm run check` 35 文件 252 单测全绿；`npm run test:e2e` 4 条通过（新增 `tests/e2e/transcript.spec.ts`）。
- 文档：01 §8、02（D65）、03（`cloudAsrModel`）、04 §10（`transcriptGet` / `transcribeStart` / §10.4.1）、05 §8、07、08-handoff v3.3、00-index v0.51、AGENTS。

### 播客 M6 · 播放与离线下载（`fb972e6`）

- 播放：`renderer/main/podcast/player.ts`（模块级 store + `useSyncExternalStore` + 常驻 `Audio`，不引 zustand）；`PlayerBar`（底部常驻）+ `PlayerPage`（进度拖动、±15s、7 档倍速记忆、睡眠定时、稍后听、队列）；`navigator.mediaSession`（SMTC）；`win.setThumbarButtons`（图标 `resources/thumb-*.png`）+ 托盘播放控制；进度每 5s 保存、≥ 95% 或播完自动标已听、断点续播、播完自动下一集（队列优先）。
- 离线下载（提前到 M6，用户要求下载目录可设置）：`podcast.downloadDir`（空 = `%APPDATA%\catchword\downloads`，设置页「下载位置」选择文件夹 / 恢复默认）；`download-service`（`<episodeId>.<ext>`、Range 断点续传、进度事件、取消保留部分文件可续传、删除、失败重试）；自定义协议 `catchword://media/<episodeId>` 本地播放（仅放行 completed 单集、支持 Range）；`Episode.downloaded`；播客页单集行「播放 / 下载 / 进度 / 删除下载」。
- 验证：`npm run check` 34 文件 241 单测全绿；`npm run test:e2e` 3 条通过（新增 `tests/e2e/playback.spec.ts`）。
- 文档：01 §8、02（D63、D64）、03、04 §10（新通道 + §10.8）、05 §8、07、08-handoff v3.2、00-index v0.50、AGENTS。

### 播客 M5 · 骨架与订阅（`fa6f87d`）

- DB 迁移 v3（10 张表：`podcasts` / `episodes` / `episode_progress` / `episode_transcripts` / `episode_translations` / `episode_summaries` / `episode_queue` / `episode_downloads` / `episode_words` / `listen_daily`，不改动既有表）；`fast-xml-parser` 5.12.2。
- `shared/podcast/{types,schemas,hash,feed-resolver,rss-parser}`（RSS 2.0 / Atom 解析、Apple / 小宇宙 / YouTube / RSS 链接解析、稳定 id）；`feed-service`（预览 / 订阅 / 刷新条件请求 / 取消订阅）；`podcast-scheduler`（启动 + 定时刷新）。
- 主窗 5 标签（翻译 / 笔记 / **播客** / 生词本 / 设置）+ `PodcastPage`（订阅弹层：粘贴 → 预览 → 确认；订阅列表 + 单集列表 + 未听数 / 有字幕 / 已听标记；刷新 / 取消订阅二次确认）；设置页「播客」分区；config v3 深合并（旧 v2 自动升级）。
- 8 个 `podcast:*` 通道（单冒号命名，符合 `foundation.test.ts` 约定）。
- 验证：`npm run check` 31 文件 221 单测全绿；`npm run test:e2e` 2 条通过（新增 `tests/e2e/podcast.spec.ts`）。
- 文档：01 §8、02 §11（D49–D62）、03 §10、04 §10、05 §8、06、07、08-handoff v3.1、00-index v0.49、AGENTS。

### 播客模块设计文档（H6 通过）（`1d9ef17`）

- 新增播客模块全套设计：`01 §8` 产品与交互；`02 §11` 架构 + D49–D62 + 依赖 `fast-xml-parser`；`03 §10` 迁移 v3 + config v3；`04 §10` 契约；`05 §8` 里程碑 M5–M9；`06` R18–R26 + §2.7–2.8；`07` 测试与门禁 H6–H9；`00-index` Q9–Q13；README / AGENTS 同步。
- 仅文档、未编码；`npm run check` 仍全绿（197 单测）。

### 项目重命名 摘词 / Zhaici → Catchword（`d056d3a`）

- 目录 `zhaici/` → `Catchword/`；npm 包名 `catchword`；appId `com.catchword.app`；productName / 快捷方式 / 托盘 / 窗口标题 / 导出前缀 `Catchword-` / 安装包名；数据目录 `%APPDATA%\catchword\`、DB `data/catchword.db`、环境变量 `CATCHWORD_USER_DATA`；`ZhaiciMouseHook` → `CatchwordMouseHook`、`ZhaiciApi` → `CatchwordApi`。
- 启动时 `migrateLegacyUserData` 自动迁移旧 `%APPDATA%\zhaici\`（含 DB / WAL / SHM 重命名）；新增 `tests/unit/paths-migration.test.ts`（2 例）。
- 验证：`npm run check` 27 文件 197 单测全绿；`npm run build` 通过；`npm run test:e2e` 通过。

### 摘词模块 M0–M3.6 与 OCR 增强（2026-12-26 ～ 27，含 `7a51b7b` 等）

- M0 / M0.5：Electron 45 + TS strict + React 19 + electron-vite 6 + electron-builder 26 脚手架；三窗口（main / overlay / result）、托盘、全局热键（`Ctrl+Alt+D`，设置页可录制）、单实例、日志；截屏预览、结果窗对齐选区。
- M1 / M1.1 / M1.2：`node:sqlite` 迁移 v1（`notes` / `words` / `note_words`）；翻译 + 生词 + 笔记 + 设置页；全局右键菜单；本地模型（本机 / 局域网可空 Key）；考试体系英语水平、短语、词形还原双保险、生词本页。
- M2 / M2.5：OCR helper（PowerShell 5.1 + `Windows.Media.Ocr`）；质量评估 + 局部对比度增强二值化；版面还原；两步式结果窗（先识别原文，点「翻译」再翻）。
- M3.1 → M3.6：划词翻译（全局鼠标钩子 + 模拟 Ctrl+C 取词 + 浮动「译」图标）；翻译引擎（DeepL / Google，Google 可免 Key）；AI 服务商 6 个各自独立 Key / URL / 模型（config v2）；内置 6 级考纲词表；ECDICT 离线词典下载与查询；硅基流动免费模型芯片；LLM 解析容错与小模型兼容。
- OCR 增强：PP-OCR 端侧第二引擎（`@gutenye/ocr-node`）、置信度驱动重试 / 放大 / 换引擎、版面增强（多栏 / 表格 / 竖排）。
- 收尾与体验：笔记搜索、导出 CSV / Anki、窗口与截图设置、孤儿截图清理、Playwright E2E；UI 整理与批量管理；生词释义统一与摘要展示；生词本词典优先 + 点击查词典；生词本分页 + 标签页懒挂载。
- 验证（重命名前）：`npm run check` 27 文件 197 单测全绿；`npm run build`、E2E 通过；`npm run build:win` 未在本机验证（代理下载打包工具链超时，需用户网络执行）。

## 2026-12-26

- 项目立项与文档初稿（H1 通过：Q1–Q8）；M0 → M3.6 主体交付（详见 `docs/05-roadmap.md` 与 `docs/00-index.md` 变更记录）。
