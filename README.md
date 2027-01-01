# Catchword

> 名字取自 **catch + word**：把屏幕上、耳机里遇到的生词接住，译好、收进自己的词库。

Catchword 是一款面向英语学习者的 **Windows 桌面应用**，把「读」与「听」时遇到的生词集中到一个本地词库里：

- **摘词**：截屏 / 输入文本 / 划词三种方式取英文内容 → AI 大模型或翻译引擎翻译并提取关键生词 → 存入笔记与生词本。
- **播客**：订阅 RSS / Apple Podcasts / 小宇宙，或从内置推荐列表一键订阅英文播客；支持后台播放、离线下载、双语字幕（官方字幕或 AI 识别）、流式翻译与关键词、点词入生词本、本集总结。
- **单词卡片复习**：把生词本做成卡片，按简化 SM-2 间隔重复复习（忘记 / 模糊 / 记得 / 简单），带今日计划与统计。
- **本地优先**：笔记、生词、字幕、译文、下载与设置全部存在本机 SQLite；API Key 用系统加密（DPAPI）保存，仅在主进程使用。
- **自动更新**：安装版可从 GitHub Releases 检查、下载并重启安装新版本。

## 平台与技术栈

- 平台：Windows 10 1903+ / Windows 11 x64
- 技术栈：Electron + TypeScript（strict）+ React + `node:sqlite`
- OCR：Windows 系统 OCR + PP-OCR 端侧引擎（ONNX，离线）
- 翻译：OpenAI 兼容大模型（DeepSeek / 硅基流动 / ModelScope / Ollama / 智谱 / Cerebras）或 DeepL / Google
- 本机语音识别：可选下载 Whisper 模型离线转写字幕（音频不出本机）

## 快速开始

```bash
npm install          # 安装依赖
npm run dev          # 启动开发
npm run check        # 类型检查 + Lint + 单元测试
npm run test:e2e     # 构建 + Playwright 端到端测试
npm run build:win    # 打包 Windows 安装包（产物在 release/）
```

> 国内网络首次安装或打包可设置镜像：
> `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`、`ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/`。

## 数据与隐私

- 所有用户数据保存在 `%APPDATA%\catchword\`，卸载应用不会删除。
- 只有需要翻译 / 总结的文本会发送到用户自行配置的 AI 服务商；云端语音转写字幕仅在用户点击对应按钮时才上传该集音频。

## 许可证

本项目基于 [MIT License](LICENSE) 开源。
