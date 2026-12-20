<div align="center">

<img src="icons/icon128.png" alt="xdata" width="96" />

# xdata

**刷 X 时直接看清：已经赚了多少、下一笔大概发多少、最近哪几篇最爆**

[![Manifest V3](https://img.shields.io/badge/Manifest-V3-00ba7c)](#隐私与安全边界)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-536471)](#自己动手改一版Fork--开发)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-f5b301)](LICENSE)

简体中文 | [English](README.en.md)

[核心能力](#核心能力) · [安装使用](#安装使用) · [自己动手改一版](#自己动手改一版Fork--开发) · [隐私与边界](#隐私与安全边界) · [开源协议](#开源协议与品牌说明)

</div>

> 原生 JavaScript + Chrome Manifest V3 编写，无构建步骤、零第三方运行时依赖，所有数据仅保存在本机 `chrome.storage.local`。如果你觉得顺手，欢迎右上角点个 **Star ⭐**，或者直接 **Fork** 一份按自己的习惯改造。

## 核心能力

| 模块 | 能帮你看清什么 |
| --- | --- |
| **已赚水位与整期预估** | 用你过往真实发放金额与对应周二截止窗口的蓝V曝光反推千次单价；周期柱子内直接用实心蓝色填充标出当前「已赚」，虚线框高度对应「整期预估」 |
| **14 天发放周期与蓝V占比** | 直观显示距离下次发放还有几天、本期蓝V曝光占总曝光比例（附 10% 行业均值刻度），以及今日实时曝光拆解 |
| **冲刺达标倒计时** | 尚未加入 Original Content Rewards 时，跟踪近 90 天认证曝光、认证粉丝进度，并按日均净增速推算预计达标天数 |
| **短帖与文章 Top 5** | 分别统计短帖和 X 长文章（7 天 / 30 天，按曝光或互动率），并提醒回复曝光占比 |
| **一键生成数据海报** | 生成含历史柱状图、本期蓝V占比、Top 3 与项目二维码的高清海报，配合 8 套创作者情绪模板直接发帖 |
| **仅在指定页面显示** | 仅在主页、探索、通知、历史、创作者后台、数据分析及本人主页等白名单路由展示面板，不遮挡私信、发文章或 Grok 对话页 |

## 安装使用

```bash
git clone https://github.com/otiscmd/xdata.git
```

1. 在 Chrome 地址栏打开 `chrome://extensions/` 并开启右上角 **开发者模式**。
2. 点击 **加载已解压的扩展程序**，直接选中克隆下来的 `xdata` 根目录（无需打包或编译）。
3. 在 X 上依次打开一次 [数据分析](https://x.com/i/account_analytics)（时间范围建议选 3 个月）、[数据分析 › 内容](https://x.com/i/account_analytics/content) 与 [原创内容奖励](https://x.com/i/jf/creators/original_content_rewards) 完成初始化，之后看板数据会自动保持同步；热点与对标由你手动刷新。

## 自己动手改一版（Fork & 开发）

项目刻意保持纯原生 JS 结构（无 Webpack / Vite / React 构建链），改完代码后在 `chrome://extensions/` 点一下刷新就能立刻生效。如果你想调整估算规则、新增晒数模板或自定义显示页面：

1. 点击仓库右上角的 **Fork** 复制一份到自己的 GitHub。
2. 本地修改后运行内置测试和语法检查：

```bash
npm test    # 运行 Node 内置单元测试（zero dependencies）
npm run check   # 全量脚本语法检查
npm run pack    # 打出可上传或分发的 zip 包到 dist/
```

| 目录与文件 | 职责 |
| --- | --- |
| `manifest.json` | MV3 清单：仅申请 `storage`，`host_permissions` 默认聚焦 `x.com` / `twitter.com`，自定义 API 域名按需触发 `optional_host_permissions` |
| `src/page/net-tap.js` | MAIN world 只读拦截页面自身分析请求、时间线爆款数据与路由切换，支持跨天同源重放 |
| `src/core/parse.js` | 解析分析与收益页数据、Relay / classic 双协议适配与面板白名单路由判断 |
| `src/core/estimate.js` / `tz.js` | 周二截止窗口校准、单价区间估算、滚动 90 天预测与多时区统计切分 |
| `src/core/radar.js` | 24h 热点雷达与爆款流速徽章 |
| `src/core/copilot.js` / `ai-brain.js` / `reply-guard.js` | 写稿提示词、AI 引擎路由（X Grok / 自带 Key）与评论区智能回复 |
| `src/core/store.js` | `chrome.storage.local` 按账号隔离存储与串行合并 |
| `src/content/view.js` / `styles.js` | Shadow DOM 看板渲染、小精灵状态条、深浅色与中英文自适应 |
| `src/content/share.js` / `qr.js` | 海报 Canvas 绘制、二维码生成与发帖框一键填入 |
| `tests/*.test.js` | 解析、估算、流速、时区、回复、写稿、弹窗开关与分享模块单元测试 |

如果这个小工具对你有帮助，欢迎 **Star ⭐** 支持一下，也欢迎提 Issue 或 PR 一起打磨。

## 隐私与安全边界

- **本地免费为主**：扩展仅声明 `storage` 权限，不申请 `tabs`、`cookies` 或 `<all_urls>`。所有免费核心能力（收益校准、达标追踪、流速雷达、对标库、X Grok 与自带 API Key 创作）全部在你的浏览器本机 `chrome.storage.local` 运行。
- **外网连接**：不连接任何第三方云端。只有当你配置自己的 OpenAI 兼容接口时，才会按需向 Chrome 申请对应站点的 `optional_host_permissions`。
- **弹窗与 AI 由你决定**：自动弹窗默认全部关闭，可在「设置 → 弹窗控制」逐项开启；AI 只在你主动点击，或开启「小精灵自动弹出」「评论区自动巡检」后调用。
- **非官方工具**：收益预估基于你本人的历史实发记录推算，实际结算以 X 官方为准。

## 开源协议与品牌说明

- **源码协议（GNU AGPLv3）**：本仓库代码基于 [GNU Affero General Public License v3.0](LICENSE)（`AGPL-3.0-only`）开源，欢迎个人免费使用、学习、Fork 和提交 PR。任何修改、分发或在线托管的衍生版本都必须以同一 AGPLv3 协议完整开源，禁止闭源套壳或私有化二次分发。
- **来源说明**：xdata 基于 [mileson/xguru](https://github.com/mileson/xguru) 修改（2026 年 12 月起），原作者为 Mileson，原始代码版权归其所有。本项目移除了 Pro 与云端功能、默认关闭自动弹窗，并更换了名称与图标；与原项目及其作者无隶属或背书关系。
