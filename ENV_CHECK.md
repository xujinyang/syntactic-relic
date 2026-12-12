# QQ6 本地开发运行依赖核查报告（YCMA 游戏赛道 Starter）

- **核查时间**：2026-12-12（`windows-qq6` / `DESKTOP-QQ6TADR\wu`）
- **目录**：`E:\competition-radar-work\wave2-plan\ycma-starter\`
- **磁盘空间**：`E:` 剩余 **67.08 GB**，`C:` 剩余 **45.01 GB**；WSL2 剩余 **885 GB**

## 实测依赖矩阵

| 组件 | 实测版本 / 路径 | 状态 | 使用说明 |
|---|---|---|---|
| **Node.js** | `v26.13.0` (`C:\Program Files\nodejs\node.exe`) | ✅ 就绪 | 高性能运行 Vite 6、Vitest 及 10,000 局纯 TS 蒙特卡洛平衡仿真 |
| **npm** | `11.20.0` (`npm.cmd`，直连 `registry.npmjs.org` HTTP 200) | ✅ 就绪 | 零运行时重型依赖（`dependencies: {}`），极速拉起 |
| **Python (uv 托管)** | `Python 3.12.16` (`C:\Users\wu\.local\bin\python3.12.exe`) + `uv 0.13.7` | ✅ 就绪 | 用于平衡数据分析绘表与录屏后处理脚本（避开系统 PATH 空壳 `python`） |
| **Git** | `2.47.0.windows.1` (`D:\Git\cmd\git.exe`) | ✅ 就绪 | 全程记录演进历史作为 YCMA 抽查原创与 AI 过程佐证 |
| **Playwright Chromium** | `chromium-1254` (`v158.0.8127.18`) + `chrome-headless-shell.exe` | ✅ 烟测通过 | 支持无头 E2E 冒烟、0 `console.error` 门禁及自动截图/录屏 |
| **系统浏览器** | Chrome `158.0.8127.108` / Edge `158.0.4370.61` | ✅ 烟测通过 | 与官网要求“Chrome/Edge 打开即玩”100% 同款实测 |
| **FFmpeg** | `n7.0.1-playwright-build-1013` (`C:\Users\wu\AppData\Local\ms-playwright\ffmpeg-1013\ffmpeg-win64.exe`) | ✅ 就绪 | 直接将 Playwright 录制素材封装为 1080p 60fps MP4 提交视频 |
| **GPU** | `NVIDIA GeForce RTX 4060 Ti 16GB` (空闲 13.7 GB) | ✅ 就绪 | Canvas 2D / 可选 WebGL 流畅 60fps，且可用于本地视频硬编码或生成辅助美术资产 |

## 依赖缺口结论
- **零阻断缺口！** 本赛道 100% 开发、平衡仿真、浏览器 E2E、1080p 录屏封装所需底层工具链在 `windows-qq6` 上已全部齐备。用户拍板后执行 `npm.cmd install` 即可秒级开卷。

## 拍板后一键拉起（禁止未经授权外推）

```powershell
$env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1"
cd E:\competition-radar-work\wave2-plan\ycma-starter
npm.cmd install
```