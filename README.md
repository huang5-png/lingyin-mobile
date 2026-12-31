# 聆音手机版（Lingyin Mobile）

沉浸式 ASMR / 同人音声 Android 播放器，基于 **Capacitor 6 + React 18 + Vite + Android 原生 Java 插件**构建，与桌面端 [聆音（lingyin）](https://github.com/huang5-png/lingyin) 保持核心体验对齐，并针对手机竖屏与平板横竖屏进行了全面适配。

## ✨ 主要特性

- **本地音声库与离线播放**：支持本地文件夹扫描、多格式音频（MP3 / WAV / FLAC / M4A / OGG 等）、波形预览、倍速、A-B 循环、章节与书签、台本/画集、定时/播放队列及使用报告。
- **发现页在线播放与下载**：支持 ASMR-One 在线浏览、搜索、在线试听、在线字幕自动匹配、在线作品收藏与后台多线程下载。
- **低延迟在线流媒体引擎（v1.61.3）**：
  - 原生本地回环代理支持自动感知网络拓扑与系统直连权限，兼容 Android 16 + VPN 环境，启用 HTTPS 长连接池（Keep-Alive / HTTP/2 + TLS 会话复用）与域名分流；
  - 详情页自动预热 CDN 连接，前端低延迟即时起播与代理分块即时 flush，大幅压缩起播与拖进度条耗时。
- **移动端精修 UI**：暖色调阅读系视觉、统一线性 SVG 图标、单行悬浮迷你播放条、流畅的底部弹层与深色/浅色/跟随系统主题。
- **诊断日志导出**：内置前端与原生双层诊断日志导出，方便排查播放与网络问题。

## 📥 下载安装

前往本仓库的 [Releases](https://github.com/huang5-png/lingyin-mobile/releases) 页面下载最新版 APK（如 `聆音手机版-v1.61.3.apk`）直接安装。

> **首次使用本地音频库**：进入「我的库 → 添加」时，按引导开启「所有文件访问权限」后即可浏览并导入本地音声目录。

## 🛠️ 本地构建

环境要求：Node.js ≥ 20、JDK 17、Android SDK（compileSdk 34）。

```bash
# 1. 安装依赖并构建前端
npm install
npm run build

# 2. 同步资源到 Android 工程
npx cap sync android

# 3. 编译 Release APK（Windows PowerShell）
cd android
.\gradlew.bat :app:clean :app:assembleRelease
# 产物：android/app/build/outputs/apk/release/app-release.apk
```

更多架构与修订细节见 [手机版说明.md](./手机版说明.md)。

## 🔗 相关项目

- 桌面版（Windows / Electron）：[huang5-png/lingyin](https://github.com/huang5-png/lingyin)
