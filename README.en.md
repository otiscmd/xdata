<div align="center">

<img src="icons/icon128.png" alt="xdata" width="96" />

# xdata

**See how much you've earned so far, your next payout estimate, and your top posts right inside X**

[![Manifest V3](https://img.shields.io/badge/Manifest-V3-00ba7c)](#privacy--boundaries)
[![Zero Dependencies](https://img.shields.io/badge/Dependencies-Zero-536471)](#fork--customize)
[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-f5b301)](LICENSE)

[简体中文](README.md) | English

[Features](#features) · [Install](#install) · [Fork & Customize](#fork--customize) · [Privacy & Boundaries](#privacy--boundaries) · [License](#license--brand-notice)

</div>

> Built with plain JavaScript and Chrome Manifest V3. Zero build step, zero runtime dependencies, and 100% local `chrome.storage.local`. If you find it useful, consider giving the repo a **Star ⭐** or **Fork** it to customize for your own workflow.

## Features

| Module | What it gives you |
| --- | --- |
| **Earned-So-Far & Full-Cycle Estimate** | Calibrates your personal rate per 1K verified views from past payouts and Tuesday-cutoff windows; fills the upcoming payout bar with solid blue for **Earned so far** inside the dashed **Full est.** outline |
| **14-Day Cycle & Verified Ratio** | Tracks days remaining until payout, your current verified-view share against the 10% industry benchmark, and today's live breakdown |
| **Eligibility Countdown** | Before joining Original Content Rewards, tracks your 90-day verified views, verified followers, and estimated days to qualify |
| **Top 5 Posts & X Articles** | Ranks your best short posts and X Articles (7d / 30d by views or engagement rate) and flags a high reply-view share |
| **One-Click Share Cards** | Generates a high-resolution stats poster with your payout chart, verified share, top 3 posts, and 8 mood copy templates |
| **Focused Route Allowlist** | Renders only on Home, Explore, Notifications, History, Creator Studio, Analytics, and your own profile tabs so DMs, article composer, and Grok stay unobstructed |

## Install

```bash
git clone https://github.com/otiscmd/xdata.git
```

1. Open `chrome://extensions/` in Chrome and enable **Developer mode**.
2. Click **Load unpacked** and select the cloned `xdata` directory (no build step required).
3. Visit [X Analytics](https://x.com/i/account_analytics) (3-month range recommended), [Analytics › Content](https://x.com/i/account_analytics/content), and [Creator Rewards](https://x.com/i/jf/creators/original_content_rewards) once to initialize sync. Dashboard data then stays in sync; radar and watchlist refresh only when you ask.

## Fork & Customize

The codebase uses plain browser JavaScript with zero bundler overhead. Edit any file under `src/`, hit reload on `chrome://extensions/`, and see changes immediately.

1. Click **Fork** at the top right of this repository.
2. Run tests and syntax checks after making your changes:

```bash
npm test    # Node built-in test runner (zero dependencies)
npm run check   # Syntax check across all source files
npm run pack    # Build a distributable zip under dist/
```

| Path | Role |
| --- | --- |
| `manifest.json` | MV3 manifest: `storage` permission only; `x.com` / `twitter.com` hosts, plus on-demand `optional_host_permissions` for custom AI endpoints |
| `src/page/net-tap.js` | MAIN-world read-only response tap, timeline velocity capture, route watcher, and same-origin replay |
| `src/core/parse.js` | Analytics & Rewards parsers, dual classic/Relay adapters, and route allowlist |
| `src/core/estimate.js` / `tz.js` | Tuesday-cutoff RPM calibration, cycle projections, and multi-timezone rollups |
| `src/core/radar.js` | 24h hot-post radar and viral velocity badges |
| `src/core/copilot.js` / `ai-brain.js` / `reply-guard.js` | Drafting prompts, AI routing (X Grok / BYO key), and smart replies |
| `src/core/store.js` | Per-account serialized `chrome.storage.local` store |
| `src/content/view.js` / `styles.js` | Shadow DOM dashboard UI, AI Spirit controls, and automatic dark/light & ZH/EN support |
| `src/content/share.js` / `qr.js` | Stats poster Canvas renderer, QR generator, and X composer helper |
| `tests/*.test.js` | Unit tests for parsers, estimator, velocity, timezone, reply guard, benchmarks, pop-up switches, and sharing |

If xdata helps you track your X creator growth, a **Star ⭐** is always appreciated, and PRs or forks are very welcome.

## Privacy & Boundaries

- **Local-First Core**: Requests only the `storage` permission (no `tabs`, `cookies`, or `<all_urls>`). All free core features—payout calibration, eligibility tracking, velocity radar, creator benchmarks, X Grok, and bring-your-own-key drafting—run strictly inside your browser's `chrome.storage.local`.
- **Network Access**: No third-party cloud is contacted. Custom OpenAI-compatible endpoints request `optional_host_permissions` on demand, only when you configure one.
- **Pop-ups & AI Are Opt-in**: Automatic pop-ups are off by default and each has its own switch under Settings → Pop-ups. AI runs only when you click, or after you enable Auto-show Spirit or Auto-scan comments.
- **Unofficial Tool**: Payout estimates are derived solely from your own historical payout records; actual payouts are determined by X.

## License & Brand Notice

- **Source Code License (GNU AGPLv3)**: The codebase in this repository is licensed under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`). You are free to use, study, fork, and contribute to it. Any modified, redistributed, or network-hosted derivative work must also remain open-source under AGPLv3; closed-source repackaging or proprietary redistribution is not permitted.
- **Origin**: xdata is a modified version (since December 2026) of [mileson/xguru](https://github.com/mileson/xguru) by Mileson, who holds the copyright to the original code. It removes Pro and cloud features, turns automatic pop-ups off by default, and uses its own name and icons. It is not affiliated with or endorsed by the original project or author.
