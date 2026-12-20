/*
 * 内容脚本（插件环境）：
 * 1. 接收 net-tap.js 转来的数据分析接口响应，解析后存本地；
 * 2. 在原创内容奖励页读页面文字，解析收益；
 * 3. 在 x.com 页面右下角渲染浮层。
 */
(() => {
  'use strict';
  if (window.__xdataMain) return;
  window.__xdataMain = true;

  const { parse: P, store: S, view: V, log: Log, radar: R, copilot: C, aiBrain: AB, replyGuard: RG, tz: TZ } = window.XP;

  /*
   * 插件被重新加载/更新后，已打开页面里的旧脚本会失去扩展上下文，
   * 之后每次读写 chrome.storage 都会抛 “Extension context invalidated”。
   * 这里在定时器与未捕获错误中检测失效，失效后停掉所有定时器并移除面板，等用户刷新页面后由新脚本接管。
   */
  let ctxDead = false;
  const liveTimers = new Set();
  function ctxAlive() {
    if (ctxDead) return false;
    try { return Boolean(chrome.runtime && chrome.runtime.id); } catch (e) { return false; }
  }
  function isCtxError(err) {
    const msg = String((err && err.message) || err || '');
    return /Extension context invalidated|context invalidated/i.test(msg);
  }
  function shutdownStaleScript() {
    if (ctxDead) return;
    ctxDead = true;
    for (const id of liveTimers) window.clearInterval(id);
    liveTimers.clear();
    try {
      const host = document.getElementById('xdata-root');
      if (host) host.remove();
      document.querySelectorAll('.xdata-vel-badge, [data-xdata-write-btn]').forEach((el) => el.remove());
    } catch (e) { /* 页面可能已在卸载 */ }
  }
  // 本模块内的 setInterval 都经过这里：每次触发前先检查上下文是否还有效
  const setInterval = (fn, ms, ...args) => {
    const id = window.setInterval(() => {
      if (!ctxAlive()) { shutdownStaleScript(); return; }
      try {
        const r = fn(...args);
        if (r && typeof r.catch === 'function') r.catch((e) => { if (isCtxError(e)) shutdownStaleScript(); else throw e; });
      } catch (e) {
        if (isCtxError(e)) shutdownStaleScript(); else throw e;
      }
    }, ms);
    liveTimers.add(id);
    return id;
  };
  const clearInterval = (id) => { liveTimers.delete(id); window.clearInterval(id); };
  window.addEventListener('unhandledrejection', (ev) => {
    if (isCtxError(ev.reason) || (!ctxAlive() && ev.reason)) {
      ev.preventDefault();
      shutdownStaleScript();
    }
  });
  window.addEventListener('error', (ev) => {
    if (isCtxError(ev.error || ev.message)) {
      ev.preventDefault();
      shutdownStaleScript();
    }
  });

  function currentTz() {
    const lang = V && typeof V.resolveLang === 'function' ? V.resolveLang(settings && settings.lang) : 'zh';
    if (TZ && typeof TZ.resolveTimezone === 'function') {
      return TZ.resolveTimezone(settings && settings.timezone, { lang });
    }
    return lang === 'en' ? 'America/New_York' : 'Asia/Shanghai';
  }
  const OCR_PATH = /^\/i\/jf\/creators\/original_content_rewards/;
  const PAYWALL_PATH = /^\/i\/jf\/creators\/analytics_paywall/;
  const CREATOR_PATH = /^\/i\/jf\/creators\//;
  const ANALYTICS_PATH = /^\/i\/account_analytics/;
  const CONTENT_PATH = /^\/i\/account_analytics\/content/;
  const HOME_PATH = /^\/home\/?$/;
  const NOTIFICATIONS_PATH = /^\/notifications/;
  const DEFAULT_OCR_URL = 'https://x.com/i/jfapi/creators/original_content_rewards';

  let handle = null;
  let settings = null;
  let acct = null;
  const ui = {
    collapsed: false,
    showSettings: false,
    settingsTab: 'general',
    syncing: false,
    syncNote: '',
    exportNote: '',
    exposureModal: null,
    onSetupPage: false,
    radarSyncing: false,
    aiKeyMasked: '',
    grokQuotaBusy: false,
    copilot: {
      open: false,
      reqId: 0,
      source: null,
      templateId: 'contrarian',
      generatedTemplateId: '',
      voiceHandle: '',
      generatedVoiceHandle: '',
      draftCache: {},
      contextLoading: false,
      contextPromise: null,
      contextAttempted: false,
      freeWrite: false,
      idea: '',
      generatedIdea: '',
      topic: '',
      generatedTopic: '',
      loading: false,
      text: '',
      drafts: [],
      angles: [],
      draftIdx: 0,
      reason: '',
      error: '',
      needWarmup: false,
      fillNote: '',
      fillNoteKind: '',
      publishing: false,
      userEdited: false,
      personaOpen: false,
      personaDraft: null,
    },
    replyGuard: {
      peekOpen: false,
      modalOpen: false,
      settingsModalOpen: false,
      hasScanned: false,
      loading: false,
      phase: '',
      sending: false,
      stopRequested: false,
      finished: false,
      items: [],
      filteredBlacklistCount: 0,
      totalUnreplied: 0,
      windowHours: 24,
      pendingCount: 0,
      error: '',
      notice: '',
      noticeKind: '',
    },
  };
  let host = null;
  let shadow = null;
  let isEmbedded = false;
  let isModalHost = false;
  let draggedSincePress = false;
  let positionSave = Promise.resolve();
  let scrollLocked = false;
  let prevOverflow = null;
  let mountObserver = null;
  let bootAt = Date.now();
  const startedAt = Date.now();
  let lastHtml = '';
  let pending = []; // handle 识别前收到的数据
  let syncSeq = 0;
  let activeSync = null;
  let syncNoteTimer = null;
  let exportNoteTimer = null;
  let onboardingSyncLock = false;
  const articleFetchAttempted = new Set();
  const articleSkipLogged = new Set();
  let articleWebpackRetries = 0;
  let articleRetryTimer = null;
  let pendingArticleKeys = [];

  function logEvent(level, event, data) {
    if (Log && typeof Log.record === 'function') Log.record(level, event, data);
  }

  const seenGqlLog = new Set();

  /* ---------- 当前账号 ---------- */

  const RESERVED_X_PATHS = new Set([
    'home', 'explore', 'notifications', 'messages', 'settings', 'compose',
    'search', 'i', 'jobs', 'lists', 'bookmarks', 'communities', 'premium',
    'grok', 'tos', 'privacy', 'login', 'logout', 'signup', 'intent',
    'share', 'download', 'about', 'help', 'money', 'calls', 'chat',
    'articles', 'history', 'verified', 'creators',
  ]);

  const GENERIC_AVATAR_ALT_RE = /^(?:avatar|profile|account|user|头像|頭像|账号|帳號|个人资料|個人資料|アカウント|プロフィール)$/i;
  const AVATAR_IMG_SEL = 'img[src*="pbs.twimg.com/profile_images/"]';

  function findAccountSwitcherBtn(currentHandle) {
    const byTestId = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
    if (byTestId) return byTestId;
    const targetAt = currentHandle ? '@' + String(currentHandle).toLowerCase() : null;
    const buttons = document.querySelectorAll('header button, nav button, [role="navigation"] button');
    for (const btn of buttons) {
      if (btn.closest && btn.closest('main, [data-testid="primaryColumn"]')) continue;
      const txt = btn.textContent || '';
      if (targetAt) {
        if (txt.toLowerCase().includes(targetAt)) return btn;
      } else if (/@([A-Za-z0-9_]{1,15})\b/.test(txt)) {
        return btn;
      }
    }
    const menuBtns = document.querySelectorAll(
      'button[aria-label="Account menu" i], button[aria-label="账号菜单"], button[aria-label="帳戶選單"], button[aria-label="アカウントメニュー"], header button[aria-haspopup], nav button[aria-haspopup]'
    );
    let fallbackMenu = null;
    for (const btn of menuBtns) {
      if (btn.querySelector(AVATAR_IMG_SEL)) return btn;
      if (!fallbackMenu) fallbackMenu = btn;
    }
    for (const btn of buttons) {
      if (btn.querySelector(AVATAR_IMG_SEL)) return btn;
    }
    return fallbackMenu;
  }

  function extractSingleSegmentHandle(href) {
    const m = /^\/([A-Za-z0-9_]{1,15})(?:\/|$)/.exec(String(href || '').trim());
    if (!m) return null;
    return RESERVED_X_PATHS.has(m[1].toLowerCase()) ? null : m[1];
  }

  function detectHandle() {
    const btn = findAccountSwitcherBtn(null);
    const m = btn && /@([A-Za-z0-9_]{1,15})/.exec(btn.textContent || '');
    if (m) return m[1];
    const prof = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
    const h = prof && extractSingleSegmentHandle(prof.getAttribute('href'));
    if (h) return h;
    const ariaLinks = document.querySelectorAll(
      'nav a[aria-label="Profile" i], nav a[aria-label="个人资料"], nav a[aria-label="個人資料"], nav a[aria-label="プロフィール"], nav a[aria-label="Perfil" i], nav a[aria-label="Profil" i], nav a[aria-label="프로필"]'
    );
    for (const a of ariaLinks) {
      const ah = extractSingleSegmentHandle(a.getAttribute('href'));
      if (ah) return ah;
    }
    // x-web 无 aria-label/多语言兜底：从含 /home 的主导航中提取单段个人主页链接
    const navs = document.querySelectorAll('nav, [role="navigation"]');
    for (const nav of navs) {
      if (!nav.querySelector('a[href="/home"], a[href="/explore"]')) continue;
      for (const a of nav.querySelectorAll('a[href]')) {
        const href = String(a.getAttribute('href') || '').trim();
        if (!/^\/[A-Za-z0-9_]{1,15}$/.test(href)) continue;
        const cand = extractSingleSegmentHandle(href);
        if (cand) return cand;
      }
    }
    return null;
  }

  function readNodeText(el) {
    let out = '';
    for (const n of el.childNodes) {
      if (n.nodeType === 3) out += n.nodeValue || '';
      else if (n.nodeType === 1) {
        if (n.tagName === 'IMG' && /emoji/i.test(n.getAttribute('src') || '')) out += n.getAttribute('alt') || '';
        else out += readNodeText(n);
      }
    }
    return out.trim();
  }

  function detectDisplayName(currentHandle) {
    const btn = findAccountSwitcherBtn(currentHandle);
    if (!btn) return null;
    // 移除头像容器，彻底排除第三方插件挂在头像上的排名等徽章
    const clone = btn.cloneNode(true);
    clone.querySelectorAll('[data-testid^="UserAvatar-Container-"]').forEach((el) => el.remove());
    const blocks = [...clone.querySelectorAll('div[dir="ltr"]')];
    const lines = [];
    if (blocks.length) {
      for (const el of blocks) {
        const t = readNodeText(el);
        if (t && lines[lines.length - 1] !== t) lines.push(t);
      }
    }
    if (!lines.length) {
      const walk = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walk.nextNode())) {
        const t = (node.nodeValue || '').trim();
        if (t && lines[lines.length - 1] !== t) lines.push(t);
      }
    }
    const fromText = P.extractDisplayNameFromLines(lines, currentHandle);
    if (fromText) return fromText;
    const avatarImg = btn.querySelector(AVATAR_IMG_SEL) || document.querySelector(`header ${AVATAR_IMG_SEL}, nav ${AVATAR_IMG_SEL}`);
    const alt = avatarImg ? (avatarImg.getAttribute('alt') || '').trim() : '';
    if (alt && currentHandle && !alt.startsWith('@') && !GENERIC_AVATAR_ALT_RE.test(alt)) {
      return P.extractDisplayNameFromLines([alt, '@' + currentHandle], currentHandle);
    }
    return null;
  }

  /** 弹窗开关：设置页「弹窗控制」统一管理，未开启时一律不弹 */
  function popupOn(key) {
    return !!(settings && settings[key]);
  }

  async function syncOnboardingState() {
    if (!handle || !acct || onboardingSyncLock) return;
    if (acct.analyticsLocked) return;
    const hasOverview = !!(acct.daily && Object.keys(acct.daily).length > 0);
    const hasContentSynced = !!(acct.posts && acct.posts.length > 0) || !!(acct.updated && acct.updated.content > 0);
    const hasOcr = !!(acct.ocr && acct.ocr.status && acct.ocr.status !== 'unknown');
    if ((!hasOverview || !hasContentSynced || !hasOcr) && !acct.onboardStarted) {
      onboardingSyncLock = true;
      try {
        acct = await S.update(handle, (a) => { a.onboardStarted = true; });
        logEvent('info', 'onboard.started', { hasOverview, hasContentSynced, hasOcr });
      } finally {
        onboardingSyncLock = false;
      }
      return;
    }

  }

  async function setHandle(h, fromCache) {
    if (!h || h === handle) return;
    handle = h;
    logEvent('info', 'handle.set', { handle: h, fromCache: !!fromCache });
    if (!fromCache) S.saveLastHandle(handle).catch(() => {});
    acct = await S.load(handle);
    const queued = pending;
    pending = [];
    for (const msg of queued) await ingest(msg);
    await syncOnboardingState();
    await syncProfileMeta();
    watchAnalyticsPaywall();
    maybeFetchArticleTitles();
    render();
    setTimeout(checkAutoSync, 3000);
  }

  function logArticleSkip(reason, extra) {
    const key = (handle ? handle.toLowerCase() : '') + ':' + reason;
    if (articleSkipLogged.has(key)) return;
    articleSkipLogged.add(key);
    logEvent('info', 'articles.fetch_skip', Object.assign({ reason }, extra));
  }

  function maybeFetchArticleTitles() {
    if (!handle || !acct) return;
    const prefix = handle.toLowerCase() + ':';
    const missing = (acct.posts || []).filter(
      (p) => p && p.kind === 'article' && !p.text && !articleFetchAttempted.has(prefix + (p.articleId || p.id))
    );
    if (!missing.length) return;
    const templates = acct.syncTemplates || {};
    const articleTpl = templates.UserArticlesTweets || templates.ArticleEntitiesSlice || null;
    if (!acct.userId && !articleTpl) {
      logArticleSkip('no_user_id', { missing: missing.length });
      return;
    }
    let auth = null;
    for (const tpl of Object.values(templates)) {
      if (tpl && tpl.headers && tpl.headers.authorization) {
        auth = tpl.headers.authorization;
        break;
      }
    }
    if (!auth) {
      logArticleSkip('no_sync_cred', { missing: missing.length, ops: Object.keys(templates) });
      return;
    }
    pendingArticleKeys = missing.map((p) => prefix + (p.articleId || p.id));
    for (const k of pendingArticleKeys) articleFetchAttempted.add(k);
    logEvent('info', 'articles.fetch_start', { missing: missing.length, retry: articleWebpackRetries, path: location.pathname });
    window.postMessage({ source: 'xdata:fetch-articles', userId: acct.userId || null, auth, tpl: articleTpl }, location.origin);
  }

  /* ---------- 采集：数据分析接口 ---------- */

  function safeUrlPath(rawUrl) {
    try {
      return new URL(String(rawUrl || ''), location.origin).pathname;
    } catch (e) {
      return '';
    }
  }

  function findAuthHeader(templates) {
    for (const tpl of Object.values(templates || {})) {
      if (tpl && tpl.headers && tpl.headers.authorization) return tpl.headers.authorization;
    }
    return null;
  }

  function buildReplayTemplates(a, now) {
    const src = (a && a.syncTemplates) || {};
    const out = {};
    const dailyCount = a && a.daily ? Object.keys(a.daily).length : 0;
    for (const [op, tpl] of Object.entries(src)) {
      if (!tpl || !tpl.url) continue;
      const opts = op === 'accountOverviewDailyQuery' ? { minSpanDays: dailyCount < 60 ? 90 : 0 } : undefined;
      const refreshed = typeof P.refreshTemplate === 'function'
        ? P.refreshTemplate(op, tpl, now, opts)
        : Object.assign({}, tpl, { url: typeof P.refreshTemplateUrl === 'function' ? P.refreshTemplateUrl(op, tpl.url, now, opts) : tpl.url });
      out[op] = refreshed;
    }
    const hasAnyTpl = Object.keys(out).length > 0;
    const hasOcrRecord = !!(a && ((a.ocr && a.ocr.status && a.ocr.status !== 'unknown') || (a.updated && a.updated.ocr > 0)));
    if (!out.ocrApi && (hasAnyTpl || hasOcrRecord)) {
      const auth = findAuthHeader(out);
      out.ocrApi = {
        url: DEFAULT_OCR_URL,
        method: 'GET',
        headers: Object.assign(
          { 'x-twitter-active-user': 'yes', 'x-twitter-auth-type': 'OAuth2Session' },
          auth ? { authorization: auth } : {}
        ),
        body: null,
      };
    }
    return out;
  }

  async function ingest(msg) {
    const now = Date.now();
    if (msg.op === 'accountSettings' || msg.op === 'viewerProfile') {
      let info;
      try {
        info = JSON.parse(msg.body);
      } catch (e) {
        return;
      }
      const sn = info && typeof info.screen_name === 'string' ? info.screen_name.trim() : '';
      if (sn && !handle) await setHandle(sn, false);
      if (sn && handle && acct && sn.toLowerCase() === handle.toLowerCase()) {
        const netName = typeof info.name === 'string' ? info.name.trim() : '';
        const netAvatar = typeof info.avatar === 'string' && info.avatar.startsWith('https://pbs.twimg.com/')
          ? info.avatar.replace('_normal.', '_bigger.')
          : '';
        const needName = !!(netName && !acct.displayName);
        const needAvatar = !!(netAvatar && !acct.avatar);
        if (needName || needAvatar) {
          acct = await S.update(handle, (a) => {
            if (needName) a.displayName = netName;
            if (needAvatar) a.avatar = netAvatar;
          });
          if (settings) renderSoon();
        }
      }
      return;
    }
    if (msg.op === 'ocrApi') {
      let ocr = null;
      let format = 'json';
      if (msg.encoding === 'base64') {
        format = 'jetfuel';
        ocr = P.parseOcrJetfuel(msg.body);
      } else {
        let json;
        try {
          json = JSON.parse(msg.body);
        } catch (e) {
          logEvent('warn', 'ingest.json_error', { op: msg.op, path: safeUrlPath(msg.url) });
          return;
        }
        ocr = P.parseOcrJson(json);
      }
      if (!ocr || ocr.status === 'unknown') {
        logEvent('info', 'ingest.ocr_ignored', {
          format,
          path: safeUrlPath(msg.url),
          status: ocr ? ocr.status : 'null',
          len: msg.body ? msg.body.length : 0,
        });
        return;
      }
      if (!handle) return void pending.push(msg);
      acct = await S.update(handle, (a) => {
        S.mergeOcr(a, ocr, now);
        if (msg.tpl && (!msg.fromReplay || !a.syncTemplates || !a.syncTemplates[msg.op])) {
          a.syncTemplates = Object.assign({}, a.syncTemplates, { ocrApi: msg.tpl });
        }
      });
      logEvent('info', 'ingest.ocr_api_ok', {
        format,
        status: ocr.status,
        payouts: ocr.payouts ? ocr.payouts.length : 0,
        progress: ocr.progress ? ocr.progress.length : 0,
      });
      await syncOnboardingState();
      renderSoon();
      return;
    }

    let json;
    try {
      json = JSON.parse(msg.body);
    } catch (e) {
      logEvent('warn', 'ingest.json_error', { op: msg.op });
      return;
    }
    if (msg.op === 'accountOverviewDailyQuery') {
      const ov = P.parseOverview(json);
      if (!ov) {
        logEvent('warn', 'ingest.overview_empty', { op: msg.op });
        return;
      }
      if (!handle && ov.handle) await setHandle(ov.handle, false);
      if (!handle) return void pending.push(msg);
      acct = await S.update(handle, (a) => {
        S.mergeOverview(a, ov, now);
        if (msg.tpl && (!msg.fromReplay || !a.syncTemplates || !a.syncTemplates[msg.op])) {
          a.syncTemplates = Object.assign({}, a.syncTemplates, { [msg.op]: msg.tpl });
        }
      });
      const ovDays = Object.keys(ov.daily || {}).sort();
      const recentVals = Object.values(ov.recent || {});
      const recentSum = recentVals.reduce((s, v) => s + (Number(v) || 0), 0);
      logEvent('info', 'ingest.overview_ok', {
        days: ovDays.length,
        recent: recentVals.length,
        dataTo: ovDays.length ? ovDays[ovDays.length - 1] : null,
        recentSum,
      });
    } else if (msg.op === 'contentPageQuery') {
      const c = P.parseContent(json);
      if (!c) {
        logEvent('warn', 'ingest.content_empty', { op: msg.op });
        return;
      }
      const h = c.handle || handle;
      if (!h) return void pending.push(msg);
      if (!handle) await setHandle(h);
      if (h.toLowerCase() !== handle.toLowerCase()) {
        logEvent('warn', 'ingest.content_handle_mismatch', { got: h, expected: handle });
        return; // 不是当前登录账号的数据
      }
      acct = await S.update(handle, (a) => {
        S.mergeContent(a, c, now, currentTz());
        if (C) C.reconcileAdopted(a);
        if (msg.tpl && (!msg.fromReplay || !a.syncTemplates || !a.syncTemplates[msg.op])) {
          a.syncTemplates = Object.assign({}, a.syncTemplates, { [msg.op]: msg.tpl });
        }
      });
      if (Array.isArray(c.posts) && c.posts.length) {
        recordFeedMetrics(c.posts.map((p) => ({
          id: p.id,
          authorHandle: h,
          text: p.text || '',
          views: p.impressions || 0,
          likes: p.likes || 0,
          retweets: p.retweets || p.reposts || 0,
          replies: p.replies || 0,
          bookmarks: p.bookmarks || 0,
          createdAt: p.createdAt || 0,
        })));
      }
      const allPosts = acct.posts || [];
      const articlePosts = allPosts.filter((p) => p && p.kind === 'article');
      logEvent('info', 'ingest.content_ok', {
        posts: c.posts ? c.posts.length : 0,
        total: allPosts.length,
        articles: articlePosts.length,
        untitledArticles: articlePosts.filter((p) => !p.text).length,
        hasUserId: !!acct.userId,
      });
    } else if (msg.op === 'UserArticlesTweets' || msg.op === 'ArticleEntitiesSlice') {
      const parsed = P.parseArticleTitles(json);
      if (!parsed) {
        logEvent('warn', 'ingest.article_titles_empty', {
          op: msg.op,
          dataKeys: json && json.data ? Object.keys(json.data) : [],
        });
        return;
      }
      if (!handle) return void pending.push(msg);
      const untitledBefore = (acct && acct.posts ? acct.posts : []).filter((p) => p && p.kind === 'article' && !p.text).length;
      acct = await S.update(handle, (a) => {
        S.mergeArticleTitles(a, parsed);
        if (msg.tpl && (!msg.fromReplay || !a.syncTemplates || !a.syncTemplates[msg.op])) {
          a.syncTemplates = Object.assign({}, a.syncTemplates, { [msg.op]: msg.tpl });
        }
      });
      const remainingUntitled = (acct && acct.posts ? acct.posts : []).filter((p) => p && p.kind === 'article' && !p.text).length;
      logEvent('info', 'ingest.article_titles_ok', {
        op: msg.op,
        parsedCount: Object.keys(parsed.titles).length,
        untitledBefore,
        remainingUntitled,
      });
    }
    if (msg.op === 'contentPageQuery' || msg.op === 'accountOverviewDailyQuery') {
      maybeFetchArticleTitles();
    }
    await syncOnboardingState();
    renderSoon();
  }

  function showSyncNote(text) {
    clearTimeout(syncNoteTimer);
    ui.syncNote = text;
    renderSoon();
    syncNoteTimer = setTimeout(() => {
      ui.syncNote = '';
      renderSoon();
    }, 4000);
  }

  function finishSync(res) {
    if (!activeSync) return;
    const { startedAt, timeout, reason } = activeSync;
    clearTimeout(timeout);
    activeSync = null;
    const elapsed = Date.now() - startedAt;
    const wait = reason === 'manual' ? Math.max(0, 500 - elapsed) : 0;
    setTimeout(() => {
      ui.syncing = false;
      const synced = res && Array.isArray(res.synced) ? res.synced : [];
      const failed = res && Array.isArray(res.failed) ? res.failed : [];
      logEvent(
        failed.length ? 'warn' : 'info',
        'sync.done',
        { reason, synced, failed, timings: res && res.timings ? res.timings : undefined }
      );
      if (failed.length && !synced.length) {
        showSyncNote(V.L('自动同步暂未成功，打开分析页可重新同步', 'Auto sync failed; open Analytics to resync'));
      } else if (reason === 'manual' && !synced.includes('ocrApi') && !OCR_PATH.test(location.pathname)) {
        showSyncNote(V.L('已同步曝光；打开一次「收益」页后可同步收益', 'Views synced; open Rewards once to sync earnings'));
      } else {
        renderSoon();
      }
      if (reason === 'manual') maybeFetchArticleTitles();
    }, wait);
  }

  async function triggerSync(reason) {
    if (ui.syncing || !handle || !acct) return;
    if (reason === 'manual') {
      const prefix = handle.toLowerCase() + ':';
      for (const k of [...articleFetchAttempted]) {
        if (k.startsWith(prefix)) articleFetchAttempted.delete(k);
      }
      articleSkipLogged.clear();
      articleWebpackRetries = 0;
    }
    const templates = acct.syncTemplates || {};
    const replayTemplates = buildReplayTemplates(acct, Date.now());
    const hasTpl = Object.keys(replayTemplates).length > 0;
    const onOcr = OCR_PATH.test(location.pathname);
    if (!hasTpl && !onOcr) {
      logEvent('info', 'sync.skip_no_tpl', { reason, path: location.pathname });
      if (reason === 'manual') showSyncNote(V.L('请先打开一次「分析」页以建立自动同步', 'Open Analytics once to enable auto sync'));
      return;
    }
    logEvent('info', 'sync.start', {
      reason,
      ops: Object.keys(replayTemplates),
      onOcr,
      synthesizedOcr: !templates.ocrApi && !!replayTemplates.ocrApi,
    });
    ui.syncing = true;
    ui.syncNote = '';
    renderSoon();

    const now = Date.now();
    acct = await S.update(handle, (a) => {
      a.updated = Object.assign({ overview: 0, content: 0, ocr: 0, syncAttempt: 0 }, a.updated, { syncAttempt: now });
    });

    if (onOcr) watchOcrPage();
    if (!hasTpl) {
      activeSync = { id: 0, startedAt: now, timeout: setTimeout(() => finishSync({ synced: ['ocr'], failed: [] }), 750) };
      return;
    }

    const id = ++syncSeq;
    const timeout = setTimeout(() => finishSync({ synced: [], failed: [{ op: 'timeout', status: 0 }] }), 20000);
    activeSync = { id, startedAt: now, timeout, reason, hadOcrReq: !!replayTemplates.ocrApi };
    window.postMessage({ source: 'xdata:sync-req', id, templates: replayTemplates }, location.origin);
  }

  function checkAutoSync() {
    if (!handle || !acct || !settings || ui.syncing || ui.showSettings) return;
    if (settings.autoSync === false) return;
    if (document.visibilityState !== 'visible') return;
    const now = Date.now();
    const templates = acct.syncTemplates || {};
    const replayTemplates = buildReplayTemplates(acct, now);
    if (!Object.keys(replayTemplates).length) return;
    const intervalMs = Math.max(3, Number(settings.syncIntervalMin) || 3) * 60000;
    const u = acct.updated || {};
    const lastAttempt = u.syncAttempt || 0;
    const lastCore = Math.max(u.overview || 0, u.content || 0, lastAttempt);
    const needOcrBackfill = !templates.ocrApi && !!replayTemplates.ocrApi && u.ocr > 0 && now - u.ocr >= 10 * 60000 && now - lastAttempt >= 30000;
    if (needOcrBackfill || now - lastCore >= intervalMs) triggerSync('auto');
  }

  /* ---------- 热点雷达同步与副驾出稿 ---------- */

  let radarSeq = 0;
  let activeRadarSync = null;
  let grokSeq = 0;
  const pendingGrokReqs = new Map();
  let grokQuotaSeq = 0;
  const pendingGrokQuotaReqs = new Map();
  let lastGrokQuotaFetchAt = 0;

  function patchGrokQuotaBoxInDom() {
    if (!shadow || !acct || !settings || !V || typeof V.renderGrokQuotaBoxInner !== 'function') return;
    const box = shadow.querySelector('[data-grok-quota-box]');
    if (!box) return;
    box.innerHTML = V.renderGrokQuotaBoxInner(V.buildModel(acct, settings, Date.now()), ui);
  }

  function refreshGrokQuota(force) {
    if (!handle || !acct || ui.grokQuotaBusy) return Promise.resolve(null);
    const now = Date.now();
    const cur = acct.grokQuota && typeof acct.grokQuota === 'object' ? acct.grokQuota : null;
    const resetValid = !cur || !cur.resetAtMs || cur.resetAtMs > now;
    if (!force && cur && cur.updatedAt && (now - cur.updatedAt) < 5 * 60000 && resetValid) {
      return Promise.resolve(cur);
    }
    if (force && (now - lastGrokQuotaFetchAt) < 5000) {
      return Promise.resolve(cur);
    }
    lastGrokQuotaFetchAt = now;
    ui.grokQuotaBusy = true;
    patchGrokQuotaBoxInDom();
    return new Promise((resolve) => {
      const id = ++grokQuotaSeq;
      const timeout = setTimeout(() => {
        if (!pendingGrokQuotaReqs.has(id)) return;
        pendingGrokQuotaReqs.delete(id);
        ui.grokQuotaBusy = false;
        patchGrokQuotaBoxInDom();
        resolve(null);
      }, 10000);
      pendingGrokQuotaReqs.set(id, { timeout, resolve });
      window.postMessage({ source: 'xdata:grok-quota-req', id }, location.origin);
    });
  }

  function isRateLimited(now) {
    return !!(acct && acct.rateLimitUntil && acct.rateLimitUntil > (now || Date.now()));
  }

  async function ingestTimeline(msg) {
    if (!msg || !msg.body) return;
    let json;
    try {
      json = JSON.parse(msg.body);
    } catch (e) {
      return;
    }
    indexTweetGraphFromJson(json);
    const now = Date.now();
    const tweets = R ? R.extractTimelineTweets(json) : [];
    if (recordFeedMetrics(tweets)) scheduleTimelineScan();
    if (!handle || !acct || !R) return;
    const hasRateWarn = msg.rateRemaining != null && Number.isFinite(Number(msg.rateRemaining)) && Number(msg.rateRemaining) <= 2;
    if (!tweets.length && !msg.tpl && !hasRateWarn) return;

    // 热点只在用户点「刷新热点」时更新：只收这次刷新请求的结果；X 页面自己加载的时间线（首页轮询、搜索、主页等）不再写入热点池
    const fromRadarRefresh = Boolean(activeRadarSync && msg.fromReplay && (msg.op === 'HomeTimeline' || msg.op === 'HomeLatestTimeline'));
    acct = await S.update(handle, (a) => {
      if (tweets.length && fromRadarRefresh) S.mergeRadarData(a, tweets, now);
      S.updateRateLimit(a, msg.rateRemaining, msg.rateReset, 200, now);
      if (msg.tpl && (msg.op === 'HomeTimeline' || msg.op === 'HomeLatestTimeline')) {
        a.radarTemplates = Object.assign({}, a.radarTemplates, { [msg.op]: msg.tpl });
      }
      if (msg.tpl && (msg.op === 'UserTweets' || msg.op === 'UserOriginalsTimeline' || msg.op === 'UserByScreenName')) {
        a.gqlTemplates = Object.assign({}, a.gqlTemplates, { [msg.op]: msg.tpl });
      }
    });
    renderSoon();
    maybeTriggerAutoPeek();
  }

  function finishRadarSync(res) {
    if (!activeRadarSync) return;
    clearTimeout(activeRadarSync.timeout);
    activeRadarSync = null;
    ui.radarSyncing = false;
    const now = Date.now();
    if (handle && acct && res) {
      S.update(handle, (a) => {
        S.updateRateLimit(a, res.rateRemaining, res.rateReset, res.status, now);
        if (!a.radar || typeof a.radar !== 'object') a.radar = { items: [], updatedAt: 0, lastAutoSyncAt: 0 };
        a.radar.lastAutoSyncAt = now;
      }).then((updated) => {
        acct = updated;
        renderSoon();
      }).catch(() => renderSoon());
    } else {
      renderSoon();
    }
  }

  /** 热点只在用户点击「刷新热点」时请求 */
  function triggerRadarSync() {
    if (ui.radarSyncing || !handle || !acct || isRateLimited()) return;
    const rTpl = acct.radarTemplates || {};
    const op = rTpl.HomeTimeline ? 'HomeTimeline' : (rTpl.HomeLatestTimeline ? 'HomeLatestTimeline' : 'HomeTimeline');
    const tpl = rTpl[op] || null;
    ui.radarSyncing = true;
    renderSoon();
    const id = ++radarSeq;
    const timeout = setTimeout(() => finishRadarSync({ ok: false, status: 0 }), 18000);
    activeRadarSync = { id, timeout };
    const targetLang = V.resolveLang(settings && settings.lang);
    window.postMessage({ source: 'xdata:radar-sync-req', id, op, tpl, targetLang }, location.origin);
  }

  async function maybeTriggerAutoPeek() {
    if (!handle || !acct || !settings || !C) return;
    if (!HOME_PATH.test(location.pathname)) return;
    if (ui.collapsed || ui.showSettings || ui.exposureModal) return;
    if (ui.copilot && ui.copilot.open) return;
    const now = Date.now();
    const tz = currentTz();
    const hit = C.shouldAutoPeek({ acct, radar: acct.radar, settings, now, tz });
    if (!hit) return;
    acct = await S.update(handle, (a) => { C.markPeekShown(a, hit.id, now, tz); });
    openCopilotForSource(Object.assign({}, hit, { sourceType: 'radar', isAutoPeek: true }), settings.copilotTemplate || 'contrarian');
  }

  let copilotReqSeq = 0;
  let tweetCtxSeq = 0;
  const pendingTweetCtxReqs = new Map();
  const tweetMetaCache = new Map();
  const TWEET_META_CACHE_MAX = 400;
  const FEED_METRICS_CACHE_MAX = 1500;
  const feedMetricsCache = new Map();

  function recordFeedMetrics(tweets) {
    if (!Array.isArray(tweets) || !tweets.length) return false;
    let changed = false;
    for (const t of tweets) {
      if (!t || !t.id) continue;
      const id = String(t.id);
      const views = Math.max(0, Number(t.views) || 0);
      const createdAt = Number(t.createdAt) || 0;
      if (!views || !createdAt) continue;
      const prev = feedMetricsCache.get(id);
      if (prev) feedMetricsCache.delete(id);
      const merged = {
        id,
        authorHandle: t.authorHandle || (prev && prev.authorHandle) || '',
        authorName: t.authorName || (prev && prev.authorName) || '',
        text: (t.text && (!prev || !prev.text || t.text.length >= prev.text.length)) ? t.text : (prev && prev.text) || '',
        translatedText: t.translatedText || (prev && prev.translatedText) || '',
        translatedLang: t.translatedLang || (prev && prev.translatedLang) || '',
        views: Math.max(prev ? prev.views : 0, views),
        likes: Math.max(prev ? prev.likes : 0, Math.max(0, Number(t.likes) || 0)),
        retweets: Math.max(prev ? prev.retweets : 0, Math.max(0, Number(t.retweets) || 0)),
        replies: Math.max(prev ? prev.replies : 0, Math.max(0, Number(t.replies) || 0)),
        bookmarks: Math.max(prev ? prev.bookmarks : 0, Math.max(0, Number(t.bookmarks) || 0)),
        createdAt: createdAt || (prev && prev.createdAt) || 0,
        quotedStatusId: String(t.quotedStatusId || (prev && prev.quotedStatusId) || ''),
        fromGraphql: true,
      };
      feedMetricsCache.set(id, merged);
      changed = true;
    }
    while (feedMetricsCache.size > FEED_METRICS_CACHE_MAX) {
      const oldestKey = feedMetricsCache.keys().next().value;
      if (oldestKey === undefined) break;
      feedMetricsCache.delete(oldestKey);
    }
    return changed;
  }

  function cacheTweetMetaNode(node) {
    if (!node || !node.id) return;
    const id = String(node.id);
    const prev = tweetMetaCache.get(id);
    if (prev) tweetMetaCache.delete(id);
    tweetMetaCache.set(id, Object.assign({}, prev || {}, node, {
      text: node.text || (prev && prev.text) || '',
      translatedText: node.translatedText || (prev && prev.translatedText) || '',
      translatedLang: node.translatedLang || (prev && prev.translatedLang) || '',
      authorHandle: node.authorHandle || (prev && prev.authorHandle) || '',
      authorName: node.authorName || (prev && prev.authorName) || '',
      inReplyToStatusId: node.inReplyToStatusId || (prev && prev.inReplyToStatusId) || '',
      inReplyToScreenName: node.inReplyToScreenName || (prev && prev.inReplyToScreenName) || '',
      conversationId: node.conversationId || (prev && prev.conversationId) || '',
      quotedStatusId: node.quotedStatusId || (prev && prev.quotedStatusId) || '',
    }));
    while (tweetMetaCache.size > TWEET_META_CACHE_MAX) {
      const oldestKey = tweetMetaCache.keys().next().value;
      if (oldestKey === undefined) break;
      tweetMetaCache.delete(oldestKey);
    }
  }

  function indexTweetGraphFromJson(json) {
    if (!C || typeof C.extractTweetGraphFromJson !== 'function' || !json) return null;
    const graph = C.extractTweetGraphFromJson(json);
    if (graph && graph.byId && typeof graph.byId.forEach === 'function') {
      graph.byId.forEach((node) => cacheTweetMetaNode(node));
    }
    return graph;
  }

  async function ingestTweetContextCapture(msg) {
    if (!msg || !msg.body) return;
    let json;
    try {
      json = JSON.parse(msg.body);
    } catch (e) {
      return;
    }
    indexTweetGraphFromJson(json);
    if (R && typeof R.extractTimelineTweets === 'function') {
      if (recordFeedMetrics(R.extractTimelineTweets(json))) scheduleTimelineScan();
    }
    if (msg.tpl && (msg.op === 'TweetDetail' || msg.op === 'TweetResultByRestId' || msg.op === 'NotificationsTimeline') && handle && acct) {
      try {
        acct = await S.update(handle, (a) => {
          a.gqlTemplates = Object.assign({}, a.gqlTemplates, { [msg.op]: msg.tpl });
        });
      } catch (e) { /* 模板缓存失败不影响主流程 */ }
    }
    if (msg.op && /^Notifications/i.test(msg.op)) {
      scheduleReplyGuardAutoCheck(1400);
    }
  }

  function requestTweetContextFromTap(tweetId, parentTweetId) {
    return new Promise((resolve) => {
      if (!tweetId && !parentTweetId) {
        resolve({ ok: false, reason: 'missing_id' });
        return;
      }
      const id = ++tweetCtxSeq;
      const timeout = setTimeout(() => {
        pendingTweetCtxReqs.delete(id);
        resolve({ ok: false, timedOut: true, reason: 'timeout' });
      }, 4500);
      pendingTweetCtxReqs.set(id, { resolve, timeout });
      const targetLang = V.resolveLang(settings && settings.lang);
      window.postMessage({
        source: 'xdata:tweet-ctx-req',
        id,
        tweetId: tweetId ? String(tweetId) : '',
        parentTweetId: parentTweetId ? String(parentTweetId) : '',
        templates: (acct && acct.gqlTemplates) || {},
        targetLang,
      }, location.origin);
    });
  }

  function applyResolvedThreadToSource(src, resolved) {
    if (!src || !resolved) return;
    const f = resolved.focalUpdate;
    if (f) {
      if (f.text && (!src.text || f.text.length > src.text.length)) src.text = f.text;
      if (f.translatedText && !src.translatedText) src.translatedText = f.translatedText;
      if (f.translatedLang && !src.translatedLang) src.translatedLang = f.translatedLang;
      if (f.inReplyToStatusId && !src.inReplyToStatusId) src.inReplyToStatusId = f.inReplyToStatusId;
      if (f.conversationId && !src.conversationId) src.conversationId = f.conversationId;
    }
    if (Array.isArray(resolved.threadContext) && resolved.threadContext.length) {
      src.threadContext = resolved.threadContext;
    }
  }

  async function ensureReplyThreadContext(cp) {
    if (!cp || !cp.source || !C || typeof C.resolveThreadContext !== 'function') return;
    const src = cp.source;
    const syncResolved = C.resolveThreadContext(src.id, {
      graphMap: tweetMetaCache,
      acct,
      domAncestors: src.threadContext,
    });
    applyResolvedThreadToSource(src, syncResolved);
    if (Array.isArray(src.threadContext) && src.threadContext.length) {
      cp.contextAttempted = true;
      return;
    }
    if (!src.id || isRateLimited()) {
      cp.contextAttempted = true;
      return;
    }
    cp.contextAttempted = true;
    cp.contextLoading = true;
    renderCopilotUi();
    let res = null;
    try {
      res = await requestTweetContextFromTap(src.id, src.inReplyToStatusId || '');
    } catch (e) {
      res = null;
    }
    if (res && res.ok && res.body) {
      let json = null;
      try {
        json = JSON.parse(res.body);
      } catch (e) { json = null; }
      if (json) {
        const graph = indexTweetGraphFromJson(json);
        if (res.tpl && (res.op === 'TweetDetail' || res.op === 'TweetResultByRestId') && handle && acct) {
          try {
            acct = await S.update(handle, (a) => {
              a.gqlTemplates = Object.assign({}, a.gqlTemplates, { [res.op]: res.tpl });
            });
          } catch (e) { /* 忽略 */ }
        }
        const fetchedResolved = C.resolveThreadContext(src.id, {
          graphMap: tweetMetaCache,
          acct,
          domAncestors: src.threadContext,
          orderedIds: graph && graph.orderedIds,
        });
        applyResolvedThreadToSource(src, fetchedResolved);
      }
    }
    cp.contextLoading = false;
    if (ui.copilot === cp) renderCopilotUi();
  }

  function renderCopilotUi() {
    if (isPanelAllowed() && handle && acct && settings) renderSoon();
    else renderCopilotPortal();
  }

  function focusTopicInputAtEnd() {
    const scope = copilotShadow || shadow;
    const inp = scope && scope.querySelector('.cp-topic-inp');
    if (!inp || typeof inp.focus !== 'function') return;
    inp.focus();
    const end = String(inp.value || '').length;
    if (typeof inp.setSelectionRange === 'function') {
      try { inp.setSelectionRange(end, end); } catch (e) { /* 忽略 */ }
    }
    inp.scrollLeft = inp.scrollWidth;
  }

  function openCopilotForSource(srcObj, templateId, opts) {
    if (!srcObj || !C) return;
    const o = opts || {};
    const mode = (o.mode === 'reply' || srcObj.isReply) ? 'reply' : 'post';
    const freeWrite = Boolean(o.freeWrite);
    const tpl = templateId || (mode === 'reply'
      ? ((settings && settings.copilotReplyTemplate) || 'witty')
      : ((settings && settings.copilotTemplate) || 'contrarian'));
    const initTopic = o.topic != null
      ? (typeof C.normalizeTopic === 'function' ? C.normalizeTopic(o.topic) : String(o.topic || '').replace(/\s+/g, ' ').trim())
      : '';
    const initIdea = o.idea != null
      ? (typeof C.normalizeIdea === 'function' ? C.normalizeIdea(o.idea) : String(o.idea || '').replace(/\r\n?/g, '\n').trim())
      : '';
    ui.copilot = {
      open: true,
      mode,
      freeWrite,
      replyTargetEl: o.replyTargetEl || null,
      inlineComposerEl: o.inlineComposerEl || null,
      reqId: 0,
      source: srcObj,
      voiceHandle: '',
      generatedVoiceHandle: '',
      draftCache: {},
      contextLoading: false,
      contextPromise: null,
      contextAttempted: false,
      templateId: tpl,
      generatedTemplateId: '',
      idea: initIdea,
      generatedIdea: '',
      topic: initTopic,
      generatedTopic: '',
      loading: false,
      text: '',
      drafts: [],
      angles: [],
      draftIdx: 0,
      reason: '',
      error: '',
      needWarmup: false,
      fillNote: '',
      fillNoteKind: '',
      publishing: false,
      userEdited: false,
      personaOpen: false,
      personaDraft: null,
    };
    renderSoon();
    if (!isPanelAllowed() || !handle || !acct || !settings) {
      renderCopilotPortal();
    }
    if (mode === 'reply' && srcObj.id) {
      ui.copilot.contextPromise = ensureReplyThreadContext(ui.copilot);
    }
    if (freeWrite && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => focusTopicInputAtEnd());
    }
  }

  let rgFetchSeq = 0;
  let rgSendSeq = 0;
  let rgScanSeq = 0;
  let rgAutoTimer = null;
  let rgLastAutoCheckAt = 0;
  const pendingRgFetchReqs = new Map();
  const pendingRgSendReqs = new Map();

  function requestReplyGuardFetch() {
    return new Promise((resolve) => {
      const id = ++rgFetchSeq;
      const timeout = setTimeout(() => {
        pendingRgFetchReqs.delete(id);
        resolve({ ok: false, timedOut: true, reason: 'timeout' });
      }, 9000);
      pendingRgFetchReqs.set(id, { resolve, timeout });
      const targetLang = V.resolveLang(settings && settings.lang);
      window.postMessage({
        source: 'xdata:reply-guard-fetch-req',
        id,
        templates: (acct && acct.gqlTemplates) || {},
        targetLang,
      }, location.origin);
    });
  }

  function requestReplyGuardSend(replyToId, text) {
    return new Promise((resolve) => {
      const id = ++rgSendSeq;
      const timeout = setTimeout(() => {
        pendingRgSendReqs.delete(id);
        resolve({ ok: false, timedOut: true, error: V.L('发送超时，请重试', 'Send timed out') });
      }, 15000);
      pendingRgSendReqs.set(id, { resolve, timeout });
      const targetLang = V.resolveLang(settings && settings.lang);
      window.postMessage({
        source: 'xdata:reply-guard-send-req',
        id,
        replyToId: String(replyToId || ''),
        text: String(text || ''),
        targetLang,
      }, location.origin);
    });
  }

  const sharedAiBrain = AB && typeof AB.createBrain === 'function'
    ? AB.createBrain({
      getSettings: () => settings || S.DEFAULT_SETTINGS,
      loadAiKey: () => (S.loadAiKey ? S.loadAiKey() : Promise.resolve('')),
      sendRuntimeMessage: (msg) => new Promise((resolve) => {
        if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
          resolve({ ok: false, error: 'runtime_unavailable' });
          return;
        }
        chrome.runtime.sendMessage(msg, resolve);
      }),
      callGrok: (prompt, o) => new Promise((resolve) => {
        const id = ++grokSeq;
        const timeoutMs = Number(o && o.timeoutMs) || 45000;
        const timeout = setTimeout(() => {
          const pReq = pendingGrokReqs.get(id);
          if (!pReq) return;
          pendingGrokReqs.delete(id);
          resolve({ ok: false, timedOut: true, error: V.L('Grok 响应超时，请稍后重试', 'Grok timed out, please retry') });
        }, timeoutMs);
        pendingGrokReqs.set(id, {
          timeout,
          onProgress: o && typeof o.onProgress === 'function' ? o.onProgress : null,
          resolve,
        });
        window.postMessage({ source: 'xdata:grok-req', id, prompt, temporaryChat: true }, location.origin);
      }),
      L: (...args) => V.L(...args),
    })
    : null;

  function callAiProvider(prompt, opts) {
    if (sharedAiBrain) return sharedAiBrain.generate(prompt, opts);
    return Promise.resolve({ ok: false, error: V.L('AI 大脑模块未就绪', 'AI Brain unavailable') });
  }

  function cacheCurrentCopilotDraft() {
    const cp = ui.copilot;
    if (!cp || !C || !cp.generatedTemplateId) return;
    const list = Array.isArray(cp.drafts) ? cp.drafts : [];
    if (!list.length) return;
    const isReplyMode = cp.mode === 'reply' || Boolean(cp.source && cp.source.isReply);
    const key = C.buildDraftCacheKey({
      mode: isReplyMode ? 'reply' : 'post',
      voiceHandle: cp.generatedVoiceHandle || '',
      templateId: cp.generatedTemplateId,
      idea: cp.generatedIdea || '',
      topic: cp.generatedTopic || '',
    });
    if (!cp.draftCache || typeof cp.draftCache !== 'object') cp.draftCache = {};
    cp.draftCache[key] = {
      drafts: list.slice(),
      angles: Array.isArray(cp.angles) ? cp.angles.slice() : [],
      reason: cp.reason || '',
      draftIdx: Number(cp.draftIdx) || 0,
      text: String(list[Number(cp.draftIdx) || 0] || cp.text || ''),
      generatedTemplateId: cp.generatedTemplateId,
      generatedVoiceHandle: cp.generatedVoiceHandle || '',
      generatedIdea: cp.generatedIdea || '',
      generatedTopic: cp.generatedTopic || '',
    };
  }

  function tryRestoreCachedDraft() {
    const cp = ui.copilot;
    if (!cp || !C || !cp.draftCache) return false;
    const isReplyMode = cp.mode === 'reply' || Boolean(cp.source && cp.source.isReply);
    const key = C.buildDraftCacheKey({
      mode: isReplyMode ? 'reply' : 'post',
      voiceHandle: cp.voiceHandle || '',
      templateId: cp.templateId,
      idea: cp.idea || '',
      topic: cp.topic || '',
    });
    const hit = cp.draftCache[key];
    if (!hit || !Array.isArray(hit.drafts) || !hit.drafts.length) return false;
    cp.drafts = hit.drafts.slice();
    cp.angles = Array.isArray(hit.angles) ? hit.angles.slice() : [];
    cp.draftIdx = Math.max(0, Math.min(hit.drafts.length - 1, Number(hit.draftIdx) || 0));
    cp.text = hit.drafts[cp.draftIdx] || hit.text || hit.drafts[0];
    cp.reason = hit.reason || '';
    cp.generatedTemplateId = hit.generatedTemplateId;
    cp.generatedVoiceHandle = hit.generatedVoiceHandle || '';
    cp.generatedIdea = hit.generatedIdea || '';
    cp.generatedTopic = hit.generatedTopic || '';
    cp.error = '';
    cp.needWarmup = false;
    cp.userEdited = false;
    return true;
  }

  async function generateCopilotDraft(angleHint) {
    if (!ui.copilot || !ui.copilot.open || !C) return;
    const cp = ui.copilot;
    const lang = V.resolveLang(settings && settings.lang);
    const dna = C.extractDna((acct && acct.posts) || [], Date.now());
    const ideaClean = typeof C.normalizeIdea === 'function'
      ? C.normalizeIdea(cp.idea)
      : String(cp.idea || '').replace(/\r\n?/g, '\n').trim();
    const topicClean = typeof C.normalizeTopic === 'function'
      ? C.normalizeTopic(cp.topic)
      : String(cp.topic || '').replace(/\s+/g, ' ').trim();
    const isReplyMode = cp.mode === 'reply' || Boolean(cp.source && cp.source.isReply);
    if (!isReplyMode && cp.freeWrite && !topicClean) {
      cp.error = V.L('请先填写你要写的创作选题', 'Please enter your topic first');
      renderCopilotUi();
      const scope = copilotShadow || shadow;
      const tInp = scope && scope.querySelector('.cp-topic-inp');
      if (tInp && typeof tInp.focus === 'function') tInp.focus();
      return;
    }

    const reqId = ++copilotReqSeq;
    cp.reqId = reqId;
    cp.loading = true;
    cp.error = '';
    cp.needWarmup = false;
    cp.fillNote = '';
    cp.fillNoteKind = '';
    cp.publishing = false;
    cp.userEdited = false;
    cp.text = '';
    cp.drafts = [];
    cp.angles = [];
    cp.draftIdx = 0;
    cp.reason = '';
    renderCopilotUi();

    const voicePayload = { mode: 'self' };

    if (!ui.copilot || ui.copilot.reqId !== reqId) return;
    if (isReplyMode) {
      if (cp.contextPromise) {
        try { await cp.contextPromise; } catch (e) { /* 忽略 */ }
      } else if (cp.source && cp.source.id && !cp.contextAttempted && (!Array.isArray(cp.source.threadContext) || !cp.source.threadContext.length)) {
        cp.contextPromise = ensureReplyThreadContext(cp);
        try { await cp.contextPromise; } catch (e) { /* 忽略 */ }
      }
      if (!ui.copilot || ui.copilot.reqId !== reqId) return;
    }
    cp.generatedTemplateId = cp.templateId;
    cp.generatedVoiceHandle = '';
    cp.generatedIdea = ideaClean;
    cp.generatedTopic = topicClean;

    const prompt = C.buildDraftPrompt({
      sourceTweet: cp.source,
      dna,
      voice: voicePayload,
      freeWrite: Boolean(cp.freeWrite),
      mode: isReplyMode ? 'reply' : 'post',
      templateId: cp.templateId,
      lang,
      angleHint: !!angleHint,
      idea: ideaClean,
      topic: topicClean,
      customPrompt: (settings && settings.copilotPersona) || '',
    });

    const res = await callAiProvider(prompt, {
      timeoutMs: 45000,
      onProgress: (partialText) => {
        if (!ui.copilot || ui.copilot.reqId !== reqId || ui.copilot.userEdited || !C) return;
        const parsed = C.parseDraftResponse(partialText);
        if (parsed.reason) ui.copilot.reason = parsed.reason;
        if (parsed.drafts.length) {
          ui.copilot.drafts = parsed.drafts;
          ui.copilot.angles = parsed.angles || [];
          const keepIdx = Math.max(0, Math.min(parsed.drafts.length - 1, Number(ui.copilot.draftIdx) || 0));
          ui.copilot.draftIdx = keepIdx;
          ui.copilot.text = parsed.drafts[keepIdx] || parsed.drafts[0];
        }
      },
    });

    if (!ui.copilot || ui.copilot.reqId !== reqId || !C) return;
    ui.copilot.loading = false;
    if (!res || !res.ok) {
      if (!ui.copilot.text) {
        ui.copilot.error = (res && res.error) || V.L('生成失败，请稍后重试', 'Generation failed, please retry');
        ui.copilot.needWarmup = Boolean(res && res.needWarmup);
      }
    } else {
      const parsed = C.parseDraftResponse(res.text);
      if (!parsed.drafts.length) {
        ui.copilot.error = V.L('未能解析出可用草稿，请点「换个角度」再试一次', 'Could not parse draft, please retry');
      } else {
        if (parsed.reason) ui.copilot.reason = parsed.reason;
        ui.copilot.drafts = parsed.drafts;
        ui.copilot.angles = parsed.angles || [];
        const keepIdx = Math.max(0, Math.min(parsed.drafts.length - 1, Number(ui.copilot.draftIdx) || 0));
        ui.copilot.draftIdx = keepIdx;
        if (!ui.copilot.userEdited) ui.copilot.text = parsed.drafts[keepIdx] || parsed.drafts[0];
        cacheCurrentCopilotDraft();
      }
    }
    renderCopilotUi();
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data) return;
    if (ev.data.source === 'xdata:tap-ready') {
      window.postMessage({ source: 'xdata:ready' }, location.origin);
      return;
    }
    if (ev.data.source === 'xdata:capture') ingest(ev.data);
    else if (ev.data.source === 'xdata:timeline-capture') ingestTimeline(ev.data);
    else if (ev.data.source === 'xdata:tweet-ctx-capture') ingestTweetContextCapture(ev.data);
    else if (ev.data.source === 'xdata:tweet-ctx-done') {
      const req = pendingTweetCtxReqs.get(ev.data.id);
      if (req) {
        clearTimeout(req.timeout);
        pendingTweetCtxReqs.delete(ev.data.id);
        req.resolve(ev.data);
      }
    } else if (ev.data.source === 'xdata:reply-guard-fetch-done') {
      const req = pendingRgFetchReqs.get(ev.data.id);
      if (req) {
        clearTimeout(req.timeout);
        pendingRgFetchReqs.delete(ev.data.id);
        req.resolve(ev.data);
      }
    } else if (ev.data.source === 'xdata:reply-guard-send-done') {
      const req = pendingRgSendReqs.get(ev.data.id);
      if (req) {
        clearTimeout(req.timeout);
        pendingRgSendReqs.delete(ev.data.id);
        req.resolve(ev.data);
      }
    } else if (ev.data.source === 'xdata:radar-sync-done' && activeRadarSync && ev.data.id === activeRadarSync.id) {
      finishRadarSync(ev.data);
    } else if (ev.data.source === 'xdata:grok-progress') {
      const pReq = pendingGrokReqs.get(ev.data.id);
      if (pReq && typeof pReq.onProgress === 'function') {
        pReq.onProgress(ev.data.text);
      }
    } else if (ev.data.source === 'xdata:grok-done') {
      const pReq = pendingGrokReqs.get(ev.data.id);
      if (pReq) {
        clearTimeout(pReq.timeout);
        pendingGrokReqs.delete(ev.data.id);
        pReq.resolve({
          ok: Boolean(ev.data.ok),
          text: ev.data.text,
          error: ev.data.error || V.L('Grok 生成失败', 'Grok failed'),
          needWarmup: Boolean(ev.data.needWarmup),
        });
      }
      if (ev.data.ok) refreshGrokQuota(true);
    } else if (ev.data.source === 'xdata:grok-quota-done') {
      const qReq = pendingGrokQuotaReqs.get(ev.data.id);
      if (qReq) {
        clearTimeout(qReq.timeout);
        pendingGrokQuotaReqs.delete(ev.data.id);
        ui.grokQuotaBusy = false;
        let saved = null;
        if (ev.data.ok && ev.data.dataB64 && typeof P.parseGrokCreditsConfig === 'function' && handle && acct) {
          const parsed = P.parseGrokCreditsConfig(ev.data.dataB64);
          if (parsed && parsed.ok) {
            const entry = {
              usedPct: parsed.usedPct,
              remainingPct: parsed.remainingPct,
              periodStartMs: parsed.periodStartMs || null,
              resetAtMs: parsed.resetAtMs || null,
              tier: String(ev.data.tier || ''),
              updatedAt: Date.now(),
            };
            saved = entry;
            S.update(handle, (a) => { a.grokQuota = entry; }).then((updated) => {
              acct = updated;
              patchGrokQuotaBoxInDom();
              if (ui.copilot && ui.copilot.open) renderCopilotUi();
            }).catch(() => {});
          }
        }
        if (!saved) patchGrokQuotaBoxInDom();
        qReq.resolve(saved);
      }
    } else if (ev.data.source === 'xdata:route') handleRouteChange();
    else if (ev.data.source === 'xdata:gql-seen') {
      const { opName, host: gqlHost, method, path } = ev.data;
      const k = `${path}|${gqlHost}|${opName}`;
      if (!seenGqlLog.has(k) && seenGqlLog.size < 40) {
        seenGqlLog.add(k);
        logEvent('info', 'net.gql_unmatched', { opName, host: gqlHost, method, path });
      }
    } else if (ev.data.source === 'xdata:sync-done' && activeSync && ev.data.id === activeSync.id) {
      finishSync(ev.data);
    } else if (ev.data.source === 'xdata:fetch-articles-done') {
      const d = ev.data;
      logEvent(d.ok ? 'info' : 'warn', 'articles.fetch_done', {
        ok: !!d.ok,
        reason: d.reason || null,
        status: d.status || 0,
        queryId: d.queryId || null,
        len: d.len || 0,
        chunks: d.chunks != null ? d.chunks : null,
        errName: d.errName || null,
      });
      if (!d.ok && d.reason === 'no_webpack_op' && articleWebpackRetries < 2) {
        for (const k of pendingArticleKeys) articleFetchAttempted.delete(k);
        articleWebpackRetries++;
        clearTimeout(articleRetryTimer);
        articleRetryTimer = setTimeout(maybeFetchArticleTitles, 3500);
      }
    }
  });
  window.postMessage({ source: 'xdata:ready' }, location.origin);

  /* ---------- 采集：原创内容奖励页文字 ---------- */

  let ocrTimer = null;
  let ocrDomPending = false;

  /** 检查原创内容奖励页中“订阅 X 蓝V”门槛行左侧图标（已勾选 met / 未满足打叉 unmet / 未知 unknown） */
  function detectOcrPremiumStatus(root) {
    if (!root || typeof document === 'undefined' || !document.createTreeWalker) return 'unknown';
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walk.nextNode())) {
      const txt = (node.nodeValue || '').trim();
      if (!txt || !P.isOcrPremiumRow(txt)) continue;
      let el = node.parentElement;
      for (let depth = 0; depth < 6 && el && el !== root.parentElement; depth++, el = el.parentElement) {
        const svgs = el.querySelectorAll('svg');
        if (svgs.length > 3) break; // 限制在单个门槛行容器内，避免跨行误读其他门槛的对勾图标
        for (const svg of svgs) {
          const paths = [...svg.querySelectorAll('path')].map((p) => p.getAttribute('d') || '');
          const st = P.classifyOcrRequirementIcon(paths);
          if (st === 'met' || st === 'unmet') return st;
        }
      }
    }
    return 'unknown';
  }

  function watchOcrPage() {
    clearInterval(ocrTimer);
    if (!OCR_PATH.test(location.pathname)) {
      ocrDomPending = false;
      return;
    }
    ocrDomPending = true;
    let tries = 0;
    let lastSig = '';
    let checking = false;
    const checkOcr = async () => {
      if (checking) return;
      checking = true;
      try {
        tries++;
        if (!OCR_PATH.test(location.pathname) || tries > 30) {
          ocrDomPending = false;
          clearInterval(ocrTimer);
          return;
        }
        const main = document.querySelector('main[role="main"]') || document.querySelector('main');
        if (!main || !handle) return;
        const primary = main.querySelector('[data-testid="primaryColumn"]') || main;
        const lines = (primary.innerText || '').split('\n');
        const ocr = P.parseOcrLines(lines);
        if (ocr.status === 'unknown') return;
        const premStatus = detectOcrPremiumStatus(primary);
        if (premStatus === 'unmet') ocr.needsPremium = true;
        else if (premStatus === 'met') ocr.needsPremium = false;
        if (ocr.status === 'enrolled' || premStatus !== 'unknown' || tries >= 4) {
          ocrDomPending = false;
        }
        const sig = JSON.stringify(ocr);
        if (sig === lastSig) {
          ocrDomPending = false;
          clearInterval(ocrTimer); // 连续两次一致，页面已稳定
          return;
        }
        lastSig = sig;
        acct = await S.update(handle, (a) => S.mergeOcr(a, ocr, Date.now()));
        if (acct.analyticsLocked) {
        }
        logEvent('info', 'ocr.dom_parsed', {
          status: ocr.status,
          payouts: ocr.payouts.length,
          progress: ocr.progress.length,
          needsPremium: ocr.needsPremium != null ? ocr.needsPremium : null,
        });
        await syncOnboardingState();
        renderSoon();
      } finally {
        checking = false;
      }
    };
    checkOcr();
    ocrTimer = setInterval(checkOcr, 700);
  }

  /* ---------- 识别：非蓝V付费墙拦截 ---------- */

  let paywallTimer = null;
  function watchAnalyticsPaywall() {
    clearInterval(paywallTimer);
    if (!PAYWALL_PATH.test(location.pathname) && !ANALYTICS_PATH.test(location.pathname)) return;
    let tries = 0;
    const check = async () => {
      tries++;
      if ((!PAYWALL_PATH.test(location.pathname) && !ANALYTICS_PATH.test(location.pathname)) || tries > 15) {
        clearInterval(paywallTimer);
        return;
      }
      if (!handle || !acct) return;
      const hasOverview = !!(acct.daily && Object.keys(acct.daily).length > 0);
      const hasContentSynced = !!(acct.posts && acct.posts.length > 0) || !!(acct.updated && acct.updated.content > 0);
      const isEnrolled = !!(acct.ocr && acct.ocr.status === 'enrolled');
      if (hasOverview || hasContentSynced || isEnrolled) {
        clearInterval(paywallTimer);
        return;
      }
      const main = document.querySelector('main[role="main"]') || document.querySelector('main');
      const texts = [...document.querySelectorAll('[role="dialog"]')].map((d) => d.innerText || '');
      if (main) texts.push(main.innerText || '');
      if (!P.isAnalyticsPaywall(location.pathname, texts)) return;
      clearInterval(paywallTimer);
      if (!acct.analyticsLocked) {
        acct = await S.update(handle, (a) => { a.analyticsLocked = true; });
        logEvent('info', 'analytics.paywall_detected', { path: location.pathname });
        renderSoon();
      }
    };
    check();
    paywallTimer = setInterval(check, 700);
  }

  /* ---------- SPA 路由 ---------- */

  /* 头像与昵称：读左下角账号按钮（跳过头像区第三方徽章） */
  async function syncProfileMeta() {
    if (!handle || !acct) return;
    const btn = findAccountSwitcherBtn(handle);
    const img = (btn && btn.querySelector(AVATAR_IMG_SEL)) ||
      document.querySelector(`header button ${AVATAR_IMG_SEL}, nav button ${AVATAR_IMG_SEL}`) ||
      document.querySelector(`nav a[href="/${CSS && CSS.escape ? CSS.escape(handle) : handle}"] ${AVATAR_IMG_SEL}`);
    const src = img && /^https:\/\/pbs\.twimg\.com\//.test(img.src) ? img.src.replace('_normal.', '_bigger.') : null;
    const name = detectDisplayName(handle);
    const needAvatar = !!(src && src !== acct.avatar);
    const needName = !!(name && name !== acct.displayName);
    if (needAvatar || needName) {
      acct = await S.update(handle, (a) => {
        if (needAvatar) a.avatar = src;
        if (needName) a.displayName = name;
      });
      if (settings) render();
    }
  }

  let lastPath = location.pathname;
  function handleRouteChange() {
    if (location.pathname === lastPath) return;
    lastPath = location.pathname;
    logEvent('info', 'route.change', { path: lastPath, allowed: isPanelAllowed() });
    bootAt = Date.now();
    watchOcrPage();
    watchAnalyticsPaywall();
    if (ui.copilot && ui.copilot.open) {
      ui.copilot.open = false;
      hideCopilotPortal();
    }
    hideVelocityPopover(true);
    scheduleTimelineScan();
    if (!isPanelAllowed()) {
      hidePanelUi(true);
      return;
    }
    startMountObserver();
    if (handle && acct && settings) render();
  }

  setInterval(() => {
    const detected = detectHandle();
    if (detected && detected !== handle) setHandle(detected, false);
    else if (handle) syncProfileMeta();
    handleRouteChange();
    scheduleTimelineScan();
    if (!isPanelAllowed()) {
      hidePanelUi(true);
      return;
    }
    if (handle && acct && settings) {
      const hostVisible = host && host.isConnected && host.getBoundingClientRect().width >= 200;
      if (!hostVisible || (settings.embedSidebar !== false && !isEmbedded)) {
        render();
      } else if (isEmbedded) {
        applyEmbedMetrics();
      }
    }
  }, 800);

  /* ---------- 浮层 ---------- */

  /*
   * X 刷新时先显示启动页：<body style="background-color:#000"> + #placeholder（黑底 X 标志），
   * 应用加载完才换成真正的主题背景。启动页期间不显示面板，也不按它的黑底判断深浅色，
   * 否则面板会先黑一下再变亮。
   */
  function appReady() {
    if (document.getElementById('placeholder')) return false;
    if (document.querySelector('[data-testid="primaryColumn"], main[role="main"], main')) return true;
    return Date.now() - startedAt > 10000; // 兜底：结构变化时最多等 10 秒
  }

  let readyObserver = null;
  function waitAppReady() {
    if (readyObserver || !document.documentElement) return;
    readyObserver = new MutationObserver(() => {
      if (!appReady()) return;
      readyObserver.disconnect();
      readyObserver = null;
      if (handle && acct && settings) render();
    });
    readyObserver.observe(document.documentElement, { childList: true, subtree: true });
  }

  function isDark() {
    if (document.body && appReady()) {
      const bg = getComputedStyle(document.body).backgroundColor;
      const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/.exec(bg || '');
      if (m && (m[4] == null || Number(m[4]) > 0)) {
        const dark = 0.299 * m[1] + 0.587 * m[2] + 0.114 * m[3] < 128;
        if (settings && settings.lastDark !== dark) {
          settings.lastDark = dark;
          S.saveSettings({ lastDark: dark }).catch(() => {});
        }
        return dark;
      }
    }
    const cs = document.documentElement && document.documentElement.style && document.documentElement.style.colorScheme;
    if (cs === 'dark') return true;
    if (cs === 'light') return false;
    return !!(settings && settings.lastDark);
  }

  function isNoSidebarRoute() {
    return /^\/(messages|i\/account_analytics|i\/jf\/|settings\/)/.test(location.pathname);
  }

  function isPanelAllowed() {
    return P.isAllowedPanelRoute(location.pathname, handle);
  }

  function hidePanelUi(keepTimelineCopilot) {
    hideTip();
    const keepPortal = Boolean(
      keepTimelineCopilot &&
      ui.copilot &&
      ui.copilot.open &&
      ui.copilot.source &&
      ui.copilot.source.sourceType === 'timeline'
    );
    if (keepPortal) renderCopilotPortal();
    else hideCopilotPortal();
    closeExposureModal();
    stopMountObserver();
    setScrollLock(false);
    if (host && host.parentElement) host.remove();
    isEmbedded = false;
    isModalHost = false;
    lastHtml = '';
  }

  let obsRaf = 0;
  function startMountObserver() {
    if (mountObserver || !document.documentElement) return;
    if (!isPanelAllowed()) return;
    if (settings && settings.embedSidebar === false) return;
    mountObserver = new MutationObserver(() => {
      if (obsRaf) return;
      obsRaf = requestAnimationFrame(() => {
        obsRaf = 0;
        if (!handle || !acct || !settings) return;
        if (!isPanelAllowed()) {
          hidePanelUi();
          return;
        }
        if (settings.embedSidebar === false) return stopMountObserver();
        const hostOk = host && host.isConnected && host.getBoundingClientRect().width >= 200;
        if (isEmbedded && hostOk) return;
        if (findSidebarSlot()) render();
      });
    });
    mountObserver.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(() => {
      if (handle && acct && settings && isPanelAllowed()) {
        const hostOk = host && host.isConnected && host.getBoundingClientRect().width >= 200;
        if (!hostOk) render();
      }
      stopMountObserver();
    }, 8000);
  }

  function stopMountObserver() {
    if (!mountObserver) return;
    mountObserver.disconnect();
    mountObserver = null;
  }

  /*
   * X 右侧栏结构：sidebarColumn > … > 粘性容器(position:sticky，X 用 JS 把 top 设成负值，
   * 让整列滚到底部对齐后停住) > 卡片栈。搜索框是卡片栈里 position:fixed 的第一项，后面跟一个等高占位块。
   * 面板如果夹在卡片中间，就会随整列被推出可视区、或滑到搜索框底下被盖住。
   * 所以把面板放在搜索框占位块之后（卡片栈第一张卡片位置），并用 position:sticky 吸附在搜索框下方，
   * X 原生卡片滚动时从面板下方经过，面板始终在最上层可见。
   */
  function findSearchBar(col) {
    const form = col.querySelector('form[role="search"]') || col.querySelector('[data-testid="SearchBox_Search_Input"]');
    if (!form) return null;
    let el = form;
    while (el && el !== col) {
      const pos = getComputedStyle(el).position;
      if (pos === 'fixed') return el;
      if (pos === 'sticky') {
        const r = el.getBoundingClientRect();
        if (r.height >= 24 && r.height <= 120) return el;
      }
      el = el.parentElement;
    }
    // x-web 中搜索框可能为普通流式块（不固定），沿父链找 col 内与其它卡片同级的搜索栏容器
    let candidate = null;
    el = form;
    while (el && el !== col) {
      const p = el.parentElement;
      if (p && p.children.length >= 2 && p.getBoundingClientRect().width >= 240) {
        const r = el.getBoundingClientRect();
        if (r.height >= 24 && r.height <= 120) candidate = el;
      }
      el = p;
    }
    return candidate;
  }

  function findSidebarColumn() {
    const byTestId = document.querySelector('[data-testid="sidebarColumn"]');
    if (byTestId) return byTestId;
    if (typeof window === 'undefined' || window.innerWidth < 980) return null;
    const primary = document.querySelector('[data-testid="primaryColumn"]');
    const header = document.querySelector('header');
    const seeds = [...document.querySelectorAll('aside, [role="complementary"], form[role="search"], [data-testid="SearchBox_Search_Input"]')];
    for (const seed of seeds) {
      if ((header && header.contains(seed)) || (primary && primary.contains(seed))) continue;
      if (seed.closest && seed.closest('nav')) continue;
      const seedMain = seed.closest && seed.closest('main');
      if (seedMain && seedMain.getBoundingClientRect().width <= 760) continue;
      let el = seed;
      let best = null;
      while (el && el.tagName !== 'MAIN' && el !== document.body && el !== document.documentElement) {
        const r = el.getBoundingClientRect();
        if (r.width >= 260 && r.width <= 480 && r.left >= window.innerWidth * 0.5) {
          best = el;
        }
        el = el.parentElement;
      }
      if (best) return best;
    }
    return null;
  }

  const EMBED_GAP = 12;
  function embedTop() {
    const col = findSidebarColumn();
    const bar = col && findSearchBar(col);
    const pos = bar ? getComputedStyle(bar).position : '';
    const pinned = pos === 'fixed' || pos === 'sticky';
    const rawBottom = pinned && bar ? bar.getBoundingClientRect().bottom : 0;
    const bottom = rawBottom > 0 && rawBottom <= 160 ? rawBottom : 0;
    return Math.round(bottom) + EMBED_GAP;
  }

  /* 吸附位置与最大高度：随搜索框高度、窗口高度变化 */
  function applyEmbedMetrics() {
    if (!host || !isEmbedded) return;
    const top = embedTop();
    const maxH = Math.max(240, window.innerHeight - top - 16);
    if (host.style.top !== top + 'px') host.style.top = top + 'px';
    if (host.style.getPropertyValue('--xp-max-h') !== maxH + 'px') host.style.setProperty('--xp-max-h', maxH + 'px');
  }

  function findSidebarSlot() {
    const col = findSidebarColumn();
    if (!col || !col.isConnected) return null;
    const colRect = col.getBoundingClientRect();
    if (colRect.width < 260) return null;

    // 首选：搜索框（及其占位块）正下方
    const bar = findSearchBar(col);
    if (bar && bar.parentElement && bar.parentElement.getBoundingClientRect().width >= 240) {
      let after = bar;
      const next = bar.nextElementSibling;
      if (next && next !== host && next.children.length === 0) after = next; // 搜索框的占位块
      return { container: bar.parentElement, after };
    }

    // 优先定位 sidebarColumn 内带 position:sticky 的滚动跟随容器，保证随右侧栏一起跟随滚动
    const stickyRoot = [...col.querySelectorAll('div')].find((d) => {
      const pos = getComputedStyle(d).position;
      return pos === 'sticky' && d.getBoundingClientRect().width >= 240;
    }) || col;

    // 只匹配顶层卡片（aside / section / article），避免误匹配卡片内部的 UserCell/trend
    const cards = stickyRoot.querySelectorAll('aside, section, article');
    let firstCard = null;
    for (const c of cards) {
      if (c !== col && c.getBoundingClientRect().width >= 200) {
        firstCard = c;
        break;
      }
    }
    if (firstCard) {
      // 在 stickyRoot 内部向上找到卡片所在的纵向 flex 列表，把面板插在第一张卡片正上方（搜索框下方）
      let best = null;
      let el = firstCard;
      while (el && el.parentElement && el.parentElement !== col) {
        const p = el.parentElement;
        if (stickyRoot !== col && !stickyRoot.contains(p)) break;
        if (p.children.length >= 2) {
          const cs = getComputedStyle(p);
          if (cs.display === 'flex' && cs.flexDirection === 'column' && p.getBoundingClientRect().width >= 240) {
            best = { container: p, before: el };
          }
        }
        el = p;
      }
      if (best) return best;
      if (firstCard.parentElement && firstCard.parentElement.getBoundingClientRect().width >= 240) {
        return { container: firstCard.parentElement, before: firstCard };
      }
    }

    // x-web 兜底：当 <aside> 内卡片均为纯 div 时，定位纵向容器并在搜索栏后（或首张卡片前）插入
    const stack = [stickyRoot, ...stickyRoot.querySelectorAll('div')].find((d) => {
      if (d === host) return false;
      const cs = getComputedStyle(d);
      if (cs.display !== 'flex' || cs.flexDirection !== 'column') return false;
      if (d.getBoundingClientRect().width < 240) return false;
      return [...d.children].some((ch) => ch !== host && ch.getBoundingClientRect().height >= 24);
    }) || stickyRoot;
    const firstChild = [...stack.children].find((ch) => ch !== host && ch.getBoundingClientRect().height >= 24 && ch.getBoundingClientRect().width >= 200);
    if (!firstChild) return null;
    if (firstChild.querySelector && firstChild.querySelector('form[role="search"], [data-testid="SearchBox_Search_Input"], input[type="search"]')) {
      return { container: stack, after: firstChild };
    }
    return { container: stack, before: firstChild };
  }

  function setScrollLock(locked) {
    if (locked === scrollLocked) return;
    const html = document.documentElement;
    const body = document.body;
    if (locked) {
      prevOverflow = {
        html: html ? html.style.overflow : '',
        body: body ? body.style.overflow : '',
      };
      if (html) html.style.overflow = 'hidden';
      if (body) body.style.overflow = 'hidden';
      scrollLocked = true;
    } else {
      if (html) html.style.overflow = prevOverflow ? prevOverflow.html : '';
      if (body) body.style.overflow = prevOverflow ? prevOverflow.body : '';
      prevOverflow = null;
      scrollLocked = false;
    }
  }

  function syncScrollLock() {
    const locked = !!ui.exposureModal || !!(ui.replyGuard && (ui.replyGuard.modalOpen || ui.replyGuard.settingsModalOpen));
    setScrollLock(locked);
  }

  function syncMount() {
    if (!host) return;
    syncScrollLock();

    const wantEmbed = settings ? settings.embedSidebar !== false : true;

    // 已稳定嵌入在可见的 sidebarColumn 内时保持原位，避免滚动导致卡片虚拟化时误跳回浮层
    if (wantEmbed && isEmbedded && host.isConnected) {
      const col = findSidebarColumn();
      if (col && col.contains(host) && col.getBoundingClientRect().width >= 260) {
        // 搜索框后出现时（先挂在了备用位置），仍需挪到搜索框正下方
        const bar = findSearchBar(col);
        const prev = host.previousElementSibling;
        const atTop = !bar || prev === bar || (prev && prev.previousElementSibling === bar && prev.children.length === 0);
        if (atTop) {
          applyEmbedMetrics();
          return;
        }
      }
    }

    const slot = wantEmbed ? findSidebarSlot() : null;
    if (slot) {
      const needMove = host.parentElement !== slot.container || !host.isConnected ||
        (slot.after && host.previousElementSibling !== slot.after);
      if (needMove) {
        hideTip();
        if (slot.after && slot.after.parentElement === slot.container) {
          slot.container.insertBefore(host, slot.after.nextSibling);
        } else if (slot.before && slot.before.parentElement === slot.container) {
          slot.container.insertBefore(host, slot.before);
        } else {
          slot.container.prepend(host);
        }
      }
      if (!isEmbedded || isModalHost || needMove) {
        isEmbedded = true;
        isModalHost = false;
        // sticky + z-index:1：吸附在搜索框下方，盖在 X 原生卡片之上；搜索框(z-index:2)及其下拉仍在面板之上
        host.style.cssText = 'all:initial;display:block;position:sticky;z-index:1;width:100%;margin:0 0 16px 0;box-sizing:border-box;';
        if (shadow) {
          const wrap = shadow.querySelector('.wrap');
          if (wrap) wrap.classList.add('embedded');
        }
      }
      applyEmbedMetrics();
    } else {
      // 嵌入模式下页面刚加载前 2.5 秒等待右侧栏出现，避免先在右下角闪烁
      if (wantEmbed && !isNoSidebarRoute() && Date.now() - bootAt < 2500) {
        startMountObserver();
        return;
      }
      const needMove = host.parentElement !== document.documentElement || !host.isConnected;
      if (needMove && document.documentElement) {
        hideTip();
        document.documentElement.appendChild(host);
      }
      const wasModal = isModalHost;
      isModalHost = false;
      if (isEmbedded || wasModal || needMove) {
        isEmbedded = false;
        host.style.cssText = 'all:initial;position:fixed;z-index:2147483000;right:96px;bottom:20px;';
        applyPos();
        if (shadow) {
          const wrap = shadow.querySelector('.wrap');
          if (wrap) wrap.classList.remove('embedded');
        }
      }
    }
  }

  const AUTO_HIDE_SCROLL_SEL = [
    '.content', '.exp-list', '.rg-list', '.rg-set-body',
    '.cp-carousel', '.cp-text',
    '.cp-idea-inp', '.set-textarea', '.cp-persona-inp', '.rg-draft-inp',
  ].join(', ');
  function bindAutoHideScrollbars(root, delayMs = 1100) {
    if (!root || typeof root.addEventListener !== 'function') return;
    const timers = new WeakMap();
    const reveal = (el) => {
      if (!el || !el.classList) return;
      el.classList.add('xp-scrolling');
      const prev = timers.get(el);
      if (prev) clearTimeout(prev);
      timers.set(el, setTimeout(() => {
        timers.delete(el);
        el.classList.remove('xp-scrolling');
      }, delayMs));
    };
    root.addEventListener('scroll', (ev) => {
      const el = ev && ev.target;
      if (el && el.nodeType === 1) reveal(el);
    }, true);
    root.addEventListener('wheel', (ev) => {
      let cur = ev && ev.target;
      while (cur && cur.nodeType === 1) {
        if (cur.matches && cur.matches(AUTO_HIDE_SCROLL_SEL)) {
          const canY = cur.scrollHeight > cur.clientHeight + 1;
          const canX = cur.scrollWidth > cur.clientWidth + 1;
          if (canY || canX) {
            reveal(cur);
            return;
          }
        }
        cur = cur.parentElement;
      }
    }, { passive: true });
  }

  function ensureHost() {
    if (!host) {
      host = document.createElement('div');
      host.id = 'xdata-root';
      host.style.cssText = 'all:initial;position:fixed;z-index:2147483000;right:96px;bottom:20px;';
      shadow = host.attachShadow({ mode: 'open' });
      shadow.innerHTML = `<style>${window.XP.styles}</style><div class="wrap"></div>`;
      shadow.addEventListener('click', onClick);
      shadow.addEventListener('error', (ev) => {
        const el = ev && ev.target;
        if (el && el.tagName === 'IMG' && el.classList && el.classList.contains('preset-ava-img')) {
          el.remove();
        }
      }, true);
      shadow.addEventListener('mouseover', onTipOver);
      shadow.addEventListener('mouseout', onTipOut);
      shadow.addEventListener('focusin', onTipOver);
      shadow.addEventListener('focusout', onTipOut);
      shadow.addEventListener('scroll', () => {
        hideTip();
      }, true);
      bindAutoHideScrollbars(shadow);
      shadow.addEventListener('wheel', (ev) => {
        const sc = ev.target && ev.target.closest && ev.target.closest('.chart-scroll');
        if (!sc || sc.scrollWidth <= sc.clientWidth) return;
        if (Math.abs(ev.deltaY) <= Math.abs(ev.deltaX)) return;
        const prev = sc.scrollLeft;
        sc.scrollLeft += ev.deltaY;
        if (sc.scrollLeft !== prev) {
          ev.preventDefault();
          hideTip();
        }
      }, { passive: false });
      shadow.addEventListener('mousedown', onDragStart);
      shadow.addEventListener('input', (ev) => {
        if (ev.target && ev.target.dataset && ev.target.dataset.tzSearch) {
          filterTimezonePicker(shadow, ev.target.value);
          return;
        }
        handleCopilotInput(shadow, ev.target);
      });
      shadow.addEventListener('change', (ev) => {
        const cb = ev.target;
        if (!cb || !cb.dataset) return;
        const key = cb.dataset.setBool;
        if (key !== 'copilotAutoPeek' && key !== 'replyGuardAutoPeek') return;
        const row = cb.closest('.set-toggle-row');
        const hint = row && row.querySelector(key === 'replyGuardAutoPeek' ? '[data-rg-hint]' : '[data-peek-hint]');
        if (hint) {
          hint.classList.remove('muted');
          hint.textContent = key === 'replyGuardAutoPeek'
            ? (cb.checked
              ? V.L('发现未回复新评论时批量起草并提醒审查', 'Scan unreplied comments & prepare batch drafts')
              : V.L('已关闭自动巡检，仍可从顶栏随时手动开启审查', 'Auto-scan off — still available from the header button'))
            : (cb.checked
              ? V.L('发现高匹配热点时主动探头递稿', 'Pop up with drafts on matching hot posts')
              : V.L('已关闭自动弹出，仍可从热点或推文旁打开', 'Auto-pop off — still available from Hot or tweets'));
        }
      });
      shadow.addEventListener('keydown', (ev) => {
        const t = ev.target;
        if (t && t.dataset && t.dataset.tzSearch) {
          if (ev.key === 'Escape') {
            ev.preventDefault();
            closeTimezonePicker(shadow);
            return;
          }
          if (ev.key === 'Enter') {
            ev.preventDefault();
            const firstOpt = shadow.querySelector('.tz-opt:not(.hidden)');
            if (firstOpt) firstOpt.click();
            return;
          }
        }
        if (ev.key === 'Enter' && t && t.dataset && t.dataset.rgBlInp) {
          ev.preventDefault();
          const btn = shadow.querySelector('[data-act="rg-bl-add"]');
          if (btn) btn.click();
          return;
        }
        if ((ev.key === 'Enter' || ev.key === ' ') && t && t.getAttribute && t.getAttribute('role') === 'button' && t.dataset.act) {
          ev.preventDefault();
          t.click();
        }
      });
    }
    syncMount();
  }

  function isFloatingHost() {
    return !!(host && shadow && !isEmbedded && !isModalHost);
  }

  function measureFloatingSize() {
    const wrap = shadow && shadow.querySelector('.wrap');
    const target = (wrap && wrap.firstElementChild) || host;
    if (!target) return { width: 0, height: 0 };
    const r = target.getBoundingClientRect();
    return {
      width: r.width || target.offsetWidth || 0,
      height: r.height || target.offsetHeight || 0,
    };
  }

  function applyPos(overridePos) {
    if (!isFloatingHost()) return null;
    const desired = overridePos || (settings && settings.pos) || null;
    const clamped = V.clampFloatingPos(
      desired,
      measureFloatingSize(),
      { width: window.innerWidth, height: window.innerHeight },
      8
    );
    // 默认放在 X 右下角悬浮按钮（Grok、私信）的左侧，避免遮挡；仅修正显示坐标，不覆写用户偏好
    host.style.right = clamped.right + 'px';
    host.style.bottom = clamped.bottom + 'px';
    return clamped;
  }

  let raf = 0;
  function renderSoon() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      render();
    });
  }

  function render() {
    syncFeedWriteButtons();
    syncFeedVelocityBadges();
    if (!handle || !acct || !settings) {
      if (ui.copilot && ui.copilot.open) renderCopilotPortal();
      return;
    }
    if (!isPanelAllowed()) {
      hidePanelUi(true);
      return;
    }
    if (!appReady()) return void waitAppReady();
    ui.onSetupPage = OCR_PATH.test(location.pathname) || ANALYTICS_PATH.test(location.pathname);
    ensureHost();
    if (!host) return;
    const wrap = shadow.querySelector('.wrap');
    wrap.className = 'wrap' + (isDark() ? ' dark' : '') + (isEmbedded ? ' embedded' : '');
    const model = V.buildModel(acct, settings, Date.now());
    // 输入框、文本域或下拉框聚焦时不重绘，避免打断输入
    const activeEl = shadow.activeElement;
    const activeTag = activeEl && activeEl.tagName;
    if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;
    const html = V.render(model, Object.assign({}, ui, { copilotInPortal: true }));
    if (html === lastHtml) {
      if (isFloatingHost()) applyPos();
      if (ui.exposureModal) renderExposureModal(model);
      renderCopilotPortal(model);
      return;
    }
    lastHtml = html;
    // 重绘会重建面板内部的滚动区，先记下滚动位置再还原，切换 Tab / 筛选时停在原处
    const oldContent = wrap.querySelector('.content');
    const keepTop = oldContent ? oldContent.scrollTop : 0;
    const pageY = window.scrollY;
    hideTip();
    const isModalWrapNow = Boolean(wrap.firstElementChild && wrap.firstElementChild.classList && wrap.firstElementChild.classList.contains('ob-backdrop'));
    const isModalNext = /^\s*<div[^>]*\bclass="[^"]*\bob-backdrop\b/.test(html);
    if (isModalWrapNow && isModalNext && typeof V.patchOverlayShell === 'function') {
      V.patchOverlayShell(wrap, html, {
        rootShadow: shadow,
        scrollSelectors: ['.ob', '.celeb-body'],
        preserveInputSelector: '[data-celeb-persona]',
      });
    } else {
      wrap.__xpOverlayHtml = '';
      wrap.innerHTML = html;
    }
    if (isFloatingHost()) applyPos();
    const newContent = wrap.querySelector('.content');
    if (newContent && keepTop) newContent.scrollTop = keepTop;
    if (window.scrollY !== pageY) window.scrollTo(window.scrollX, pageY);
    if (ui.exposureModal) renderExposureModal(model);
    if (ui.replyGuard && (ui.replyGuard.modalOpen || ui.replyGuard.settingsModalOpen)) renderRgModalPortal(model);
    renderCopilotPortal(model);
  }

  /* ---------- 蓝V小精灵探头递稿顶层 Portal（脱离 X 侧栏层叠上下文） ---------- */
  function selectCopilotDraft(rootShadow, idx, scrollCard) {
    if (!ui.copilot) return false;
    const n = Number(idx);
    const list = Array.isArray(ui.copilot.drafts) ? ui.copilot.drafts : [];
    const targetIdx = list.length ? Math.max(0, Math.min(list.length - 1, Number.isFinite(n) ? n : 0)) : 0;
    ui.copilot.draftIdx = targetIdx;
    if (list[targetIdx] != null) ui.copilot.text = list[targetIdx];
    const scope = rootShadow || copilotShadow || shadow;
    const bubble = scope && scope.querySelector('.cp-bubble');
    if (bubble) {
      const cards = bubble.querySelectorAll('.cp-draft-card');
      cards.forEach((c, i) => {
        const on = i === targetIdx;
        c.classList.toggle('on', on);
        const pickEl = c.querySelector('.cp-dc-pick');
        if (pickEl) pickEl.textContent = on ? V.L('✓ 已选中', '✓ Selected') : V.L('点击选中', 'Select');
      });
      bubble.querySelectorAll('.cp-dot').forEach((d, i) => {
        const on = i === targetIdx;
        d.classList.toggle('on', on);
        d.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      const fillBtn = bubble.querySelector('[data-act="copilot-fill"]');
      if (fillBtn) fillBtn.disabled = !String(ui.copilot.text || '').trim() || ui.copilot.loading;
      if (scrollCard && cards[targetIdx] && typeof cards[targetIdx].scrollIntoView === 'function') {
        const car = cards[targetIdx].parentElement;
        const isStack = Boolean(car && car.classList && car.classList.contains('stack'));
        if (!isStack) {
          cards[targetIdx].scrollIntoView({ behavior: 'smooth', inline: 'start', block: 'nearest' });
        } else if (car.scrollHeight > car.clientHeight) {
          cards[targetIdx].scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
      if (scope === copilotShadow && V.renderCopilotParts && acct && settings) {
        const nextParts = V.renderCopilotParts(V.buildModel(acct, settings, Date.now()), ui);
        if (nextParts) copilotLastMain = nextParts.mainHtml;
      }
    }
    return true;
  }

  function handleCopilotInput(rootShadow, t) {
    if (!t || !t.classList || !ui.copilot) return;
    if (t.classList.contains('cp-text')) {
      const rawIdx = t.dataset && t.dataset.draftIdx != null ? Number(t.dataset.draftIdx) : ui.copilot.draftIdx;
      const idx = Number.isFinite(rawIdx) ? rawIdx : 0;
      if (Array.isArray(ui.copilot.drafts)) ui.copilot.drafts[idx] = t.value;
      if (ui.copilot.draftIdx !== idx) selectCopilotDraft(rootShadow, idx, false);
      ui.copilot.text = t.value;
      ui.copilot.userEdited = true;
      const fillBtn = rootShadow.querySelector('[data-act="copilot-fill"]');
      if (fillBtn) fillBtn.disabled = !t.value.trim() || ui.copilot.loading;
    } else if (t.classList.contains('cp-topic-inp')) {
      ui.copilot.topic = t.value;
      const clrBtn = rootShadow.querySelector('.cp-topic-clr');
      if (clrBtn) clrBtn.style.display = t.value.trim() ? '' : 'none';
      if (ui.copilot.freeWrite) {
        const startBtn = rootShadow.querySelector('[data-act="copilot-start"]');
        if (startBtn) startBtn.disabled = !t.value.trim();
      }
      if (ui.copilot.generatedTemplateId) {
        if (isPanelAllowed() && handle && acct && settings) renderSoon();
        else renderCopilotPortal();
      }
    } else if (t.classList.contains('cp-idea-inp')) {
      ui.copilot.idea = t.value;
      const clrBtn = rootShadow.querySelector('.cp-idea-clr');
      if (clrBtn) clrBtn.style.display = t.value.trim() ? '' : 'none';
      if (ui.copilot.generatedTemplateId) {
        if (isPanelAllowed() && handle && acct && settings) renderSoon();
        else renderCopilotPortal();
      }
    } else if (t.classList.contains('cp-persona-inp')) {
      ui.copilot.personaDraft = t.value;
      const cnt = rootShadow.querySelector('.cp-p-cnt');
      const maxLen = C && C.MAX_PERSONA_LEN ? C.MAX_PERSONA_LEN : 2000;
      if (cnt) cnt.textContent = `${t.value.length}/${maxLen}`;

    }
  }

  let copilotPortal = null;
  let copilotShadow = null;
  let copilotWrap = null;
  let copilotLastHead = '';
  let copilotLastIdea = '';
  let copilotLastPersona = '';
  let copilotLastMain = '';
  let copilotLastCastCard = '';
  let copilotPosRaf = 0;
  let stopCopilotWaves = null;
  let copilotWavesEl = null;
  let copilotWavesDark = null;

  function stopLoadingEffect() {
    if (stopCopilotWaves) {
      stopCopilotWaves();
      stopCopilotWaves = null;
    }
    copilotWavesEl = null;
    copilotWavesDark = null;
  }

  function syncCopilotWaves() {
    const el = copilotWrap && copilotPortal && copilotPortal.style.display !== 'none'
      ? copilotWrap.querySelector('.cp-loading')
      : null;
    if (!el) {
      stopLoadingEffect();
      return;
    }
    const dark = true;
    if (el === copilotWavesEl && dark === copilotWavesDark) return;
    stopLoadingEffect();
    const fn = window.XP.share && typeof window.XP.share.startLoadingWaves === 'function'
      ? window.XP.share.startLoadingWaves
      : null;
    if (!fn) return;
    copilotWavesEl = el;
    copilotWavesDark = dark;
    stopCopilotWaves = fn(el, dark);
  }

  function syncCopilotMascot() {
    const bubble = copilotWrap && copilotPortal && copilotPortal.style.display !== 'none'
      ? copilotWrap.querySelector('.cp-bubble')
      : null;
    const mascot = bubble && bubble.querySelector('.cp-mascot');
    if (!bubble || !mascot) return;
    const card = bubble.querySelector('.cp-cast-card');
    const hasVoice = Boolean(card && card.dataset.hasVoice === '1' && card.firstElementChild);
    const bRect = bubble.getBoundingClientRect();
    const bubbleW = bubble.offsetWidth || bRect.width;
    const bubbleH = bubble.offsetHeight || bRect.height;
    const scaleX = (bubbleW > 0 && bRect.width > 0) ? (bRect.width / bubbleW) : 1;
    const scaleY = (bubbleH > 0 && bRect.height > 0) ? (bRect.height / bubbleH) : 1;
    if (card && hasVoice && bubbleW > 0) {
      const activeChip = bubble.querySelector('.cp-v-chip.on:not([data-v=""])') || bubble.querySelector('.cp-v-chip.on');
      if (activeChip) {
        const cRect = activeChip.getBoundingClientRect();
        if (cRect.width > 0) {
          const cCenterX = ((cRect.left - bRect.left) + cRect.width / 2) / scaleX;
          const cCenterY = ((cRect.top - bRect.top) + cRect.height / 2) / scaleY;
          card.style.setProperty('--cp-card-home-x', `${Math.round(cCenterX - 28)}px`);
          card.style.setProperty('--cp-card-home-y', `${Math.round(cCenterY - 35)}px`);
        }
      }
    }
    const loading = bubble.querySelector('.cp-loading');
    if (loading) {
      const lRect = loading.getBoundingClientRect();
      if (bubbleW > 0 && lRect.width > 0) {
        // MASCOT_CLOUD_SVG viewBox="0 0 88 80" (66x60) 的云朵主体中心在 x=48（66*48/88=36px），而非 33px
        const homeX = bubbleW - 40 - 66 + 36;
        const homeY = -44 + 30;
        const centerX = ((lRect.left - bRect.left) + lRect.width / 2) / scaleX;
        const loadTop = (lRect.top - bRect.top) / scaleY;
        const loadH = lRect.height / scaleY;
        const copyEl = loading.querySelector('.ld-copy');
        const copyRect = copyEl ? copyEl.getBoundingClientRect() : null;
        const copyTop = (copyRect && copyRect.height > 0) ? ((copyRect.top - bRect.top) / scaleY) : 0;
        const stageY = copyTop > 0
          ? (copyTop - (hasVoice ? 35 : 30))
          : (loadTop + Math.min(86, Math.max(66, loadH * 0.44)));
        const targetX = hasVoice ? (centerX + 26) : centerX;
        mascot.style.setProperty('--cp-cast-x', `${Math.round(targetX - homeX)}px`);
        mascot.style.setProperty('--cp-cast-y', `${Math.round(stageY - homeY)}px`);
        if (card && hasVoice) {
          card.style.setProperty('--cp-card-cast-x', `${Math.round(centerX - 38 - 28)}px`);
          card.style.setProperty('--cp-card-cast-y', `${Math.round(stageY - 37)}px`);
          if (!card.classList.contains('casting')) void card.offsetWidth;
        }
      }
      bubble.classList.add('is-casting');
      bubble.classList.toggle('has-voice-cast', hasVoice);
      mascot.classList.add('casting');
      if (card) card.classList.toggle('casting', hasVoice);
    } else {
      bubble.classList.remove('is-casting', 'has-voice-cast');
      mascot.classList.remove('casting');
      if (card) card.classList.remove('casting');
    }
  }

  function ensureCopilotPortal() {
    if (copilotWrap) {
      if (copilotPortal && copilotPortal.parentElement !== document.documentElement && document.documentElement) {
        document.documentElement.appendChild(copilotPortal);
      }
      return copilotWrap;
    }
    if (!document.documentElement) return null;
    copilotPortal = document.createElement('div');
    copilotPortal.id = 'xdata-copilot';
    copilotPortal.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483400;pointer-events:none;display:none;';
    copilotShadow = copilotPortal.attachShadow({ mode: 'open' });
    const styleEl = document.createElement('style');
    styleEl.textContent = (window.XP && window.XP.styles) || (shadow && shadow.querySelector('style') && shadow.querySelector('style').textContent) || '';
    copilotShadow.appendChild(styleEl);
    copilotWrap = document.createElement('div');
    copilotWrap.className = 'wrap cp-portal-wrap';
    copilotShadow.addEventListener('click', onClick);
    copilotShadow.addEventListener('input', (ev) => {
      handleCopilotInput(copilotShadow, ev.target);
    });
    const stopHotkeys = (ev) => {
      const t = ev.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') && ev.key !== 'Escape') {
        ev.stopPropagation();
      }
    };
    copilotShadow.addEventListener('keydown', (ev) => {
      stopHotkeys(ev);
      const t = ev.target;
      if (t && t.classList && t.classList.contains('cp-topic-inp') && !ev.isComposing && ev.key === 'Enter') {
        ev.preventDefault();
        if (t.value.trim()) generateCopilotDraft(false);
      } else if (t && t.classList && t.classList.contains('cp-idea-inp') && (ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
        ev.preventDefault();
        generateCopilotDraft(false);
      }
    });
    bindAutoHideScrollbars(copilotShadow);
    copilotShadow.addEventListener('keypress', stopHotkeys);
    copilotShadow.addEventListener('keyup', stopHotkeys);
    copilotShadow.addEventListener('focusin', (ev) => {
      const t = ev.target;
      if (t && t.classList && t.classList.contains('cp-text') && t.dataset && t.dataset.draftIdx != null) {
        const idx = Number(t.dataset.draftIdx);
        if (Number.isFinite(idx) && ui.copilot && ui.copilot.draftIdx !== idx) {
          selectCopilotDraft(copilotShadow, idx, false);
        }
      }
    });
    copilotWrap.addEventListener('transitionend', (ev) => {
      if (ev.target && ev.target.classList && ev.target.classList.contains('cp-persona-collapse')) {
        scheduleCopilotPos();
      }
    });
    copilotShadow.appendChild(copilotWrap);
    document.documentElement.appendChild(copilotPortal);
    return copilotWrap;
  }

  function hideCopilotPortal() {
    stopLoadingEffect();
    if (copilotPortal) copilotPortal.style.display = 'none';
    if (copilotWrap) {
      if (V && typeof V.resetOverlayShell === 'function') V.resetOverlayShell(copilotWrap);
      else copilotWrap.innerHTML = '';
    }
    copilotLastHead = '';
    copilotLastIdea = '';
    copilotLastPersona = '';
    copilotLastMain = '';
    copilotLastCastCard = '';
  }

  function positionCopilotPortal() {
    if (!copilotWrap || !copilotPortal || copilotPortal.style.display === 'none') return;
    const bubble = copilotWrap.querySelector('.cp-bubble');
    if (!bubble) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const bubbleW = Math.min(328, Math.max(240, vw - 24));
    const bubbleH = bubble.offsetHeight || 280;
    const hostRect = host && host.isConnected ? host.getBoundingClientRect() : null;
    if (hostRect && hostRect.width > 0 && hostRect.left >= bubbleW + 20) {
      const top = Math.round(Math.max(56, Math.min(vh - bubbleH - 16, hostRect.top + 88)));
      bubble.style.left = Math.round(hostRect.left - bubbleW - 14) + 'px';
      bubble.style.right = 'auto';
      bubble.style.top = top + 'px';
      bubble.style.bottom = 'auto';
    } else if (hostRect && hostRect.width > 0 && vw - hostRect.right >= bubbleW + 20) {
      const top = Math.round(Math.max(56, Math.min(vh - bubbleH - 16, hostRect.top + 88)));
      bubble.style.left = Math.round(hostRect.right + 14) + 'px';
      bubble.style.right = 'auto';
      bubble.style.top = top + 'px';
      bubble.style.bottom = 'auto';
    } else {
      bubble.style.left = 'auto';
      bubble.style.right = '16px';
      bubble.style.top = 'auto';
      bubble.style.bottom = '16px';
    }
  }

  function scheduleCopilotPos() {
    if (copilotPosRaf || !copilotPortal || copilotPortal.style.display === 'none') return;
    copilotPosRaf = requestAnimationFrame(() => {
      copilotPosRaf = 0;
      positionCopilotPortal();
    });
  }

  function renderCopilotPortal(model) {
    const isTimeline = Boolean(ui.copilot && ui.copilot.source && ui.copilot.source.sourceType === 'timeline');
    const showCopilot = Boolean(
      ui.copilot &&
      ui.copilot.open &&
      !ui.showSettings &&
      ((isPanelAllowed() && !ui.collapsed) || isTimeline)
    );
    const showRgPeek = Boolean(
      !showCopilot &&
      ui.replyGuard &&
      ui.replyGuard.peekOpen &&
      !ui.replyGuard.modalOpen &&
      !ui.showSettings &&
      isPanelAllowed() &&
      !ui.collapsed
    );
    if (!showCopilot && !showRgPeek) {
      hideCopilotPortal();
      return;
    }
    const cw = ensureCopilotPortal();
    if (!cw) return;
    cw.className = 'wrap cp-portal-wrap' + (isDark() ? ' dark' : '');
    const m = model || V.buildModel(acct || S.emptyAccount(handle || 'me'), settings || S.DEFAULT_SETTINGS, Date.now());
    if (showRgPeek) {
      const html = V.renderReplyGuardPeek ? V.renderReplyGuardPeek(m, ui) : '';
      if (!html) {
        hideCopilotPortal();
        return;
      }
      copilotLastHead = '';
      copilotLastIdea = '';
      copilotLastPersona = '';
      copilotLastMain = '';
      copilotLastCastCard = '';
      const patchMode = typeof V.patchOverlayShell === 'function'
        ? V.patchOverlayShell(cw, html, { rootShadow: copilotShadow, preserveClasses: ['positioned'] })
        : ((cw.innerHTML = html), 'mounted');
      copilotPortal.style.display = '';
      const b = cw.querySelector('.cp-bubble');
      if (patchMode === 'mounted' || (b && !b.classList.contains('positioned'))) {
        positionCopilotPortal();
        requestAnimationFrame(() => {
          const cur = cw.querySelector('.cp-bubble');
          if (cur) cur.classList.add('positioned');
        });
      }
      return;
    }
    const parts = V.renderCopilotParts ? V.renderCopilotParts(m, ui) : null;
    if (!parts) {
      hideCopilotPortal();
      return;
    }
    const existingBubble = cw.querySelector('.cp-bubble:not(.rg-peek)');
    if (!existingBubble) {
      cw.__xpOverlayHtml = '';
      cw.innerHTML = V.renderCopilotBubble(m, ui);
      copilotLastHead = parts.headHtml;
      copilotLastIdea = parts.ideaHtml;
      copilotLastPersona = parts.personaHtml;
      copilotLastMain = parts.mainHtml;
      copilotLastCastCard = parts.castCardHtml || '';
      copilotPortal.style.display = '';
      positionCopilotPortal();
      syncCopilotWaves();
      syncCopilotMascot();
      requestAnimationFrame(() => {
        const b = cw.querySelector('.cp-bubble');
        if (b) b.classList.add('positioned');
      });
      return;
    }
    const activeEl = copilotShadow && copilotShadow.activeElement;
    const headSlot = existingBubble.querySelector('.cp-slot-head');
    const ideaSlot = existingBubble.querySelector('.cp-slot-idea');
    const personaSlot = existingBubble.querySelector('.cp-slot-persona');
    const mainSlot = existingBubble.querySelector('.cp-slot-main');
    if (headSlot && parts.headHtml !== copilotLastHead) {
      copilotLastHead = parts.headHtml;
      headSlot.innerHTML = parts.headHtml;
    }
    const activeIdeaInput = Boolean(
      activeEl && activeEl.classList &&
      (activeEl.classList.contains('cp-idea-inp') || activeEl.classList.contains('cp-topic-inp'))
    );
    if (ideaSlot && parts.ideaHtml !== copilotLastIdea && !activeIdeaInput) {
      copilotLastIdea = parts.ideaHtml;
      ideaSlot.innerHTML = parts.ideaHtml;
    }
    if (personaSlot && parts.personaHtml !== copilotLastPersona && !(activeEl && activeEl.classList && activeEl.classList.contains('cp-persona-inp'))) {
      copilotLastPersona = parts.personaHtml;
      personaSlot.innerHTML = parts.personaHtml;
    }
    if (mainSlot && parts.mainHtml !== copilotLastMain && !(activeEl && activeEl.classList && activeEl.classList.contains('cp-text'))) {
      const prevCar = mainSlot.querySelector('.cp-carousel');
      const keepLeft = prevCar ? prevCar.scrollLeft : 0;
      const keepTop = prevCar ? prevCar.scrollTop : 0;
      copilotLastMain = parts.mainHtml;
      mainSlot.innerHTML = parts.mainHtml;
      if (keepLeft > 0 || keepTop > 0) {
        const nextCar = mainSlot.querySelector('.cp-carousel');
        if (nextCar) {
          if (keepLeft > 0) nextCar.scrollLeft = keepLeft;
          if (keepTop > 0) nextCar.scrollTop = keepTop;
        }
      }
    }
    const cardSlot = existingBubble.querySelector('.cp-cast-card');
    if (cardSlot) {
      const nextCardHtml = parts.castCardHtml || '';
      cardSlot.dataset.hasVoice = parts.hasVoiceCard ? '1' : '';
      if (nextCardHtml !== copilotLastCastCard) {
        copilotLastCastCard = nextCardHtml;
        cardSlot.innerHTML = nextCardHtml;
      }
    }
    copilotPortal.style.display = '';
    positionCopilotPortal();
    syncCopilotWaves();
    syncCopilotMascot();
  }

  /* 曝光明细全屏遮罩弹窗（独立挂在页面根节点，避免被右侧栏容器裁切） */
  let modalPortal = null;
  let modalShadow = null; // 曝光明细弹窗的 shadow root；原版只在 ensureModal 内声明，渲染时取不到导致点卡片报错
  let modalWrap = null;
  let lastModalViewKey = '';
  function ensureModal() {
    if (modalWrap) return modalWrap;
    modalPortal = document.createElement('div');
    modalPortal.id = 'xdata-modal';
    modalPortal.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483300;display:none;';
    modalShadow = modalPortal.attachShadow({ mode: 'open' });
    modalShadow.appendChild(shadow.querySelector('style').cloneNode(true));
    modalWrap = document.createElement('div');
    modalWrap.className = 'wrap';
    modalShadow.addEventListener('click', (ev) => {
      const b = ev.target.closest && ev.target.closest('[data-act]');
      if (!b || !ui.exposureModal) return;
      const act = b.dataset.act;
      const v = b.dataset.v;
      if (act === 'close-exposure') {
        if (ev.target.closest('[data-stop]') && !b.classList.contains('exp-close')) return;
        closeExposureModal();
      } else if (act === 'exp-kind') {
        ui.exposureModal.kind = v;
        ui.exposureModal.page = 1;
        renderExposureModal();
      } else if (act === 'exp-mode') {
        ui.exposureModal.mode = v;
        ui.exposureModal.page = 1;
        renderExposureModal();
      } else if (act === 'exp-page') {
        const next = Number(v);
        if (Number.isFinite(next) && next >= 1) {
          ui.exposureModal.page = next;
          renderExposureModal();
        }
      } else if (act === 'exp-metric') {
        hideTip();
        ui.exposureModal.chartMetric = v === 'imp' ? 'imp' : 'impV';
        renderExposureModal();
      } else if (act === 'exp-share') {
        hideTip();
        if (window.XP.share) {
          window.XP.share.open(V.buildModel(acct, settings, Date.now()), {
            dark: isDark(),
            exposure: Object.assign({}, ui.exposureModal),
            onPosted: () => closeExposureModal(),
            onClose: () => syncScrollLock(),
          });
        }
      } else if (act === 'exp-sync') {
        triggerSync('manual');
        renderExposureModal();
      }
    });
    modalShadow.addEventListener('mouseover', onTipOver);
    modalShadow.addEventListener('mouseout', onTipOut);
    modalShadow.addEventListener('focusin', onTipOver);
    modalShadow.addEventListener('focusout', onTipOut);
    modalShadow.addEventListener('scroll', hideTip, true);
    bindAutoHideScrollbars(modalShadow);
    modalShadow.appendChild(modalWrap);
    document.documentElement.appendChild(modalPortal);
    return modalWrap;
  }
  function renderExposureModal(model) {
    if (!ui.exposureModal || !acct || !settings) return;
    const w = ensureModal();
    w.className = 'wrap' + (isDark() ? ' dark' : '');
    const m = model || V.buildModel(acct, settings, Date.now());
    const viewKey = `${ui.exposureModal.scope}:${ui.exposureModal.kind}:${ui.exposureModal.mode || ''}:${ui.exposureModal.page || 1}`;
    const sameView = viewKey === lastModalViewKey;
    lastModalViewKey = viewKey;
    const modalHtml = V.renderExposureModal(m, ui.exposureModal, ui);
    if (typeof V.patchOverlayShell === 'function') {
      V.patchOverlayShell(w, modalHtml, {
        rootShadow: modalShadow,
        scrollSelectors: ['.exp-list'],
        preserveScroll: sameView,
      });
    } else {
      const existingModal = w.querySelector('.exp-modal');
      if (!existingModal) {
        w.innerHTML = modalHtml;
      } else {
        const oldList = existingModal.querySelector('.exp-list');
        const keepTop = sameView && oldList ? oldList.scrollTop : 0;
        existingModal.innerHTML = V.renderExposureModalInner(m, ui.exposureModal, ui);
        const newList = existingModal.querySelector('.exp-list');
        if (newList && keepTop) newList.scrollTop = keepTop;
      }
    }
    modalPortal.style.display = '';
  }
  function openExposureModal(scope) {
    if (!acct || !settings) return;
    hideTip();
    lastModalViewKey = '';
    const m = V.buildModel(acct, settings, Date.now());
    const defMode = m.exposure && m.exposure.range7 && m.exposure.range7.delta && m.exposure.range7.delta.coveredDays >= 7
      ? 'delta'
      : 'published';
    ui.exposureModal = { scope: scope === 'today' ? 'today' : '7d', kind: 'all', mode: defMode, page: 1, chartMetric: 'impV' };
    renderExposureModal(m);
    syncScrollLock();
    if (ui.exposureModal.scope === 'today' && !ui.syncing && ((m.exposure && m.exposure.today && !m.exposure.today.hasSnap) || !(m.todayTrace && m.todayTrace.length))) {
      triggerSync('auto');
    }
  }
  function closeExposureModal() {
    if (!ui.exposureModal) return;
    hideTip();
    ui.exposureModal = null;
    lastModalViewKey = '';
    if (modalPortal) modalPortal.style.display = 'none';
    if (modalWrap) {
      if (V && typeof V.resetOverlayShell === 'function') V.resetOverlayShell(modalWrap);
      else modalWrap.innerHTML = '';
    }
    syncScrollLock();
  }

  /* ---------- 评论区巡检批量审查弹窗（独立顶层 Portal） ---------- */
  let rgPortal = null;
  let rgShadow = null;
  let rgWrap = null;

  const rgWaveStops = new Map();
  function stopRgWaves() {
    for (const stop of rgWaveStops.values()) {
      try { stop(); } catch (e) { /* 忽略 */ }
    }
    rgWaveStops.clear();
  }
  function syncRgWaves() {
    if (!rgWrap || !rgPortal || rgPortal.style.display === 'none') {
      stopRgWaves();
      return;
    }
    const live = new Set(rgWrap.querySelectorAll('[data-rg-wave]'));
    for (const [el, stop] of rgWaveStops.entries()) {
      if (!live.has(el) || !el.isConnected) {
        try { stop(); } catch (e) { /* 忽略 */ }
        rgWaveStops.delete(el);
      }
    }
    const fn = window.XP.share && typeof window.XP.share.startLoadingWaves === 'function'
      ? window.XP.share.startLoadingWaves
      : null;
    if (!fn) return;
    for (const el of live) {
      if (!rgWaveStops.has(el)) rgWaveStops.set(el, fn(el, true));
    }
  }

  function ensureRgModal() {
    if (rgWrap) return rgWrap;
    rgPortal = document.createElement('div');
    rgPortal.id = 'xdata-rg-modal';
    rgPortal.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483350;display:none;';
    rgShadow = rgPortal.attachShadow({ mode: 'open' });
    const styleEl = document.createElement('style');
    styleEl.textContent = (window.XP && window.XP.styles) || (shadow && shadow.querySelector('style') && shadow.querySelector('style').textContent) || '';
    rgShadow.appendChild(styleEl);
    rgWrap = document.createElement('div');
    rgWrap.className = 'wrap';
    rgShadow.addEventListener('click', (ev) => {
      const b = ev.target.closest && ev.target.closest('[data-act]');
      if (!b || !ui.replyGuard || (!ui.replyGuard.modalOpen && !ui.replyGuard.settingsModalOpen)) return;
      if ((b.dataset.act === 'rg-close' || b.dataset.act === 'rg-settings-close') && ev.target.closest('[data-stop]') && !b.classList.contains('exp-close') && !b.closest('.rg-foot')) {
        return;
      }
      onClick(ev);
    });
    const stopRgHotkeys = (ev) => {
      const t = ev.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA') && ev.key !== 'Escape') {
        ev.stopPropagation();
      }
    };
    rgShadow.addEventListener('keydown', (ev) => {
      stopRgHotkeys(ev);
      const t = ev.target;
      if (ev.key === 'Enter' && !ev.isComposing && t && t.dataset && t.dataset.rgBlInp) {
        ev.preventDefault();
        const btn = rgShadow.querySelector('[data-act="rg-bl-add"]');
        if (btn) btn.click();
      }
    });
    rgShadow.addEventListener('keypress', stopRgHotkeys);
    rgShadow.addEventListener('keyup', stopRgHotkeys);
    rgShadow.addEventListener('input', (ev) => {
      const ta = ev.target;
      if (!ta || !ui.replyGuard) return;
      if (!ta.dataset || !ta.dataset.rgDraft) return;
      const id = String(ta.dataset.rgDraft);
      const hit = (ui.replyGuard.items || []).find((x) => String(x.id) === id);
      if (hit) hit.replyText = ta.value;
    });
    bindAutoHideScrollbars(rgShadow);
    rgShadow.appendChild(rgWrap);
    document.documentElement.appendChild(rgPortal);
    return rgWrap;
  }

  function renderRgModalPortal(model) {
    if (!ui.replyGuard || (!ui.replyGuard.modalOpen && !ui.replyGuard.settingsModalOpen) || !acct || !settings) return;
    const w = ensureRgModal();
    w.className = 'wrap' + (isDark() ? ' dark' : '');
    const m = model || V.buildModel(acct, settings, Date.now());
    if (ui.replyGuard.settingsModalOpen) {
      const html = V.renderReplyGuardSettingsModal ? V.renderReplyGuardSettingsModal(m, ui) : '';
      if (typeof V.patchOverlayShell === 'function') {
        V.patchOverlayShell(w, html, {
          rootShadow: rgShadow,
          scrollSelectors: ['.rg-set-body'],
          preserveInputSelector: '[data-rg-bl-inp]',
        });
      } else {
        w.innerHTML = html;
      }
    } else {
      const activeEl = rgShadow && rgShadow.activeElement;
      const activeDraftId = activeEl && activeEl.dataset ? activeEl.dataset.rgDraft : '';
      if (!activeDraftId) {
        const html = V.renderReplyGuardModal ? V.renderReplyGuardModal(m, ui) : '';
        if (typeof V.patchOverlayShell === 'function') {
          V.patchOverlayShell(w, html, {
            rootShadow: rgShadow,
            scrollSelectors: ['.rg-list'],
          });
        } else {
          w.innerHTML = html;
        }
      }
    }
    rgPortal.style.display = '';
    syncRgWaves();
  }

  function openReplyGuardSettingsModal() {
    if (!acct || !settings || !ui.replyGuard) return;
    hideTip();
    stopRgWaves();
    ui.replyGuard.modalOpen = false;
    ui.replyGuard.settingsModalOpen = true;
    syncScrollLock();
    renderRgModalPortal();
  }

  function closeReplyGuardSettingsModal() {
    if (!ui.replyGuard || !ui.replyGuard.settingsModalOpen) return;
    ui.replyGuard.settingsModalOpen = false;
    if (!ui.replyGuard.modalOpen) {
      stopRgWaves();
      if (rgPortal) rgPortal.style.display = 'none';
      if (rgWrap) {
        if (V && typeof V.resetOverlayShell === 'function') V.resetOverlayShell(rgWrap);
        else rgWrap.innerHTML = '';
      }
    }
    syncScrollLock();
    renderSoon();
  }

  function openReplyGuardModal() {
    if (!acct || !settings) return;
    hideTip();
    ui.replyGuard.peekOpen = false;
    ui.replyGuard.settingsModalOpen = false;
    ui.replyGuard.modalOpen = true;
    syncScrollLock();
    renderRgModalPortal();
    renderCopilotPortal();
  }

  function closeReplyGuardModal() {
    if (!ui.replyGuard || !ui.replyGuard.modalOpen) return;
    ui.replyGuard.modalOpen = false;
    ui.replyGuard.stopRequested = true;
    stopRgWaves();
    if (rgPortal) rgPortal.style.display = 'none';
    if (rgWrap) {
      if (V && typeof V.resetOverlayShell === 'function') V.resetOverlayShell(rgWrap);
      else rgWrap.innerHTML = '';
    }
    syncScrollLock();
    renderSoon();
  }

  async function runReplyGuardScan(opts) {
    if (!handle || !acct || !settings || !RG || !C) return;
    const o = opts || {};
    const trigger = o.trigger === 'auto' ? 'auto' : 'manual';
    if (ui.replyGuard.loading || ui.replyGuard.sending) return;
    const seq = ++rgScanSeq;
    const now = Date.now();
    const winHours = (settings && Number(settings.replyGuardWindowHours)) || 24;
    const maxBatch = (settings && Number(settings.replyGuardBatchLimit)) || 5;

    ui.replyGuard.hasScanned = true;
    ui.replyGuard.loading = true;
    ui.replyGuard.phase = 'scanning';
    ui.replyGuard.error = '';
    ui.replyGuard.notice = '';
    ui.replyGuard.noticeKind = '';
    ui.replyGuard.finished = false;
    ui.replyGuard.windowHours = winHours;
    if (ui.replyGuard.modalOpen) renderRgModalPortal();

    try {
      const fetchRes = await requestReplyGuardFetch();
      if (seq !== rgScanSeq) return;
      if (fetchRes && (fetchRes.rateRemaining != null || fetchRes.status === 429)) {
        acct = await S.update(handle, (a) => S.updateRateLimit(a, fetchRes.rateRemaining, fetchRes.rateReset, fetchRes.status, Date.now()));
      }
      if (fetchRes && fetchRes.ok && fetchRes.body) {
        try {
          const json = JSON.parse(fetchRes.body);
          indexTweetGraphFromJson(json);
        } catch (e) { /* 忽略畸形响应，退回已缓存节点 */ }
      }

      const pool = [...tweetMetaCache.values()];
      const collected = RG.collectUnrepliedCandidates({
        acct,
        tweets: pool,
        myHandle: handle,
        myPosts: acct.posts,
        now,
        windowHours: winHours,
        maxBatch,
      });

      ui.replyGuard.filteredBlacklistCount = collected.filteredBlacklistCount;
      ui.replyGuard.totalUnreplied = collected.totalUnreplied;

      const verified = [];
      for (const c of collected.candidates) {
        if (seq !== rgScanSeq) return;
        let cand = Object.assign({}, c);
        if (cand.parentId || cand.id) {
          const ctxRes = await requestTweetContextFromTap(cand.id, cand.parentId);
          if (ctxRes && ctxRes.ok && ctxRes.body) {
            try {
              const ctxJson = JSON.parse(ctxRes.body);
              const graph = indexTweetGraphFromJson(ctxJson);
              if (graph && RG.hasOwnReplyInGraph(graph, cand.id, handle)) {
                acct = await S.update(handle, (a) => { RG.markReplied(a, cand.id); });
                continue;
              }
              if (graph && graph.byId && cand.parentId && !cand.parentText) {
                const pNode = graph.byId.get(String(cand.parentId));
                if (pNode && (pNode.translatedText || pNode.text)) {
                  cand.parentText = String(pNode.translatedText || pNode.text).trim();
                }
              }
            } catch (e) { /* 保留原候选 */ }
          }
        }
        verified.push(cand);
      }

      if (seq !== rgScanSeq) return;
      acct = await S.update(handle, (a) => {
        RG.ensureReplyGuardState(a).lastScanAt = Date.now();
      });

      if (!verified.length) {
        ui.replyGuard.items = [];
        ui.replyGuard.pendingCount = 0;
        ui.replyGuard.loading = false;
        ui.replyGuard.phase = '';
        if (ui.replyGuard.modalOpen) renderRgModalPortal();
        renderSoon();
        return;
      }

      ui.replyGuard.phase = 'drafting';
      if (ui.replyGuard.modalOpen) renderRgModalPortal();

      const lang = V.resolveLang(settings.lang);
      const voicePayload = null;
      const prompt = RG.buildBatchReplyPrompt({
        candidates: verified,
        dna: C.extractDna(acct.posts || [], Date.now()),
        voice: voicePayload,
        persona: settings.copilotPersona || '',
        myHandle: handle,
        lang,
      });
      const aiRes = await callAiProvider(prompt, { timeoutMs: 55000 });
      if (seq !== rgScanSeq) return;

      if (!aiRes || !aiRes.ok || !aiRes.text) {
        ui.replyGuard.loading = false;
        ui.replyGuard.phase = '';
        ui.replyGuard.error = (aiRes && aiRes.error) || V.L('AI 批量起草失败，请稍后重试', 'AI batch drafting failed, please retry');
        if (ui.replyGuard.modalOpen) renderRgModalPortal();
        return;
      }

      const items = RG.parseBatchReplyResponse(aiRes.text, verified);
      ui.replyGuard.items = items;
      ui.replyGuard.pendingCount = items.filter((x) => x.decision === 'reply').length;
      ui.replyGuard.loading = false;
      ui.replyGuard.phase = '';

      if (trigger === 'auto') {
        const busyUi = ui.copilot.open || ui.replyGuard.modalOpen || ui.showSettings || ui.exposureModal;
        const tz = currentTz();
        if (!busyUi && RG.shouldAutoPeekReplies({ acct, candidates: items, settings, now: Date.now(), tz })) {
          acct = await S.update(handle, (a) => { RG.markPeekShown(a, Date.now(), tz); });
          ui.replyGuard.peekOpen = true;
        }
      }
      if (ui.replyGuard.modalOpen) renderRgModalPortal();
      renderSoon();
    } catch (e) {
      if (seq !== rgScanSeq) return;
      ui.replyGuard.loading = false;
      ui.replyGuard.phase = '';
      ui.replyGuard.error = (e && e.message) || V.L('巡检失败，请重试', 'Scan failed, please retry');
      if (ui.replyGuard.modalOpen) renderRgModalPortal();
    }
  }

  function scheduleReplyGuardAutoCheck(delayMs = 1500) {
    if (rgAutoTimer) clearTimeout(rgAutoTimer);
    rgAutoTimer = setTimeout(() => {
      rgAutoTimer = null;
      checkReplyGuardAutoScan();
    }, delayMs);
  }

  function checkReplyGuardAutoScan() {
    if (!handle || !acct || !settings || !RG) return;
    if (!HOME_PATH.test(location.pathname) && !NOTIFICATIONS_PATH.test(location.pathname)) return;
    if (document.visibilityState !== 'visible' || isRateLimited()) return;
    if (settings.replyGuardAutoPeek !== true) return;
    if (ui.collapsed || ui.showSettings || ui.exposureModal) return;
    if ((ui.copilot && ui.copilot.open) || ui.replyGuard.modalOpen || ui.replyGuard.peekOpen) return;
    const now = Date.now();
    if (now - rgLastAutoCheckAt < 15 * 60000) return;
    if (!RG.shouldAutoPeekReplies({ acct, candidates: [1], settings, now, tz: currentTz() })) return;
    rgLastAutoCheckAt = now;
    runReplyGuardScan({ trigger: 'auto' });
  }

  async function regenerateOneReplyGuardCard(tweetId) {
    if (!ui.replyGuard || !C || !acct || !settings) return;
    const target = (ui.replyGuard.items || []).find((x) => String(x.id) === String(tweetId));
    if (!target || target.regenBusy || target.sendStatus === 'sent') return;
    target.regenBusy = true;
    renderRgModalPortal();
    const lang = V.resolveLang(settings.lang);
    const voicePayload = { mode: 'self' };
    const prompt = C.buildDraftPrompt({
      source: Object.assign({}, target, {
        isReply: true,
        threadContext: target.parentText ? [{ authorHandle: handle, text: target.parentText }] : [],
      }),
      templateId: (settings && settings.copilotReplyTemplate) || 'witty',
      mode: 'reply',
      dna: C.extractDna(acct.posts || [], Date.now()),
      voice: voicePayload,
      persona: settings.copilotPersona || '',
      lang,
    });
    const res = await callAiProvider(prompt, { timeoutMs: 45000 });
    target.regenBusy = false;
    if (res && res.ok && res.text) {
      const parsed = C.parseDraftResponse(res.text);
      const nextText = (parsed && parsed.drafts && parsed.drafts[0]) || String(res.text).trim();
      if (nextText) target.replyText = nextText;
    } else {
      ui.replyGuard.noticeKind = 'err';
      ui.replyGuard.notice = (res && res.error) || V.L('单条重写失败，请重试', 'Rewrite failed, please retry');
    }
    renderRgModalPortal();
  }

  async function executeBatchReplySend() {
    if (!handle || !acct || !RG || !ui.replyGuard || ui.replyGuard.sending) return;
    const items = Array.isArray(ui.replyGuard.items) ? ui.replyGuard.items : [];
    if (!items.length) return;

    const now = Date.now();
    const toBlock = items.filter((it) => it.decision === 'blacklist' && it.authorHandle);
    const toSkip = items.filter((it) => it.decision === 'skip' && it.id);
    if (toBlock.length || toSkip.length) {
      acct = await S.update(handle, (a) => {
        for (const it of toBlock) RG.addToBlacklist(a, { handle: it.authorHandle, name: it.authorName, reason: it.blacklistReason || 'skip' }, now);
        for (const it of toSkip) RG.markSkipped(a, it.id);
      });
    }

    const queue = items.filter((it) => it.decision === 'reply' && it.sendStatus !== 'sent' && String(it.replyText || '').trim());
    if (!queue.length) {
      ui.replyGuard.finished = true;
      ui.replyGuard.pendingCount = 0;
      ui.replyGuard.noticeKind = '';
      ui.replyGuard.notice = V.L(
        `已保存筛选（跳过 ${toSkip.length} · 拉黑 ${toBlock.length}）`,
        `Saved decisions (${toSkip.length} skipped · ${toBlock.length} blocked)`
      );
      renderRgModalPortal();
      renderSoon();
      return;
    }

    ui.replyGuard.sending = true;
    ui.replyGuard.stopRequested = false;
    ui.replyGuard.notice = '';
    ui.replyGuard.noticeKind = '';
    renderRgModalPortal();

    let sentOk = 0;
    let failedCnt = 0;
    for (let i = 0; i < queue.length; i++) {
      if (ui.replyGuard.stopRequested || !ui.replyGuard.modalOpen) break;
      const item = queue[i];
      item.sendStatus = 'sending';
      item.sendError = '';
      renderRgModalPortal();

      const res = await requestReplyGuardSend(item.id, String(item.replyText || '').trim());
      if (res && res.ok) {
        item.sendStatus = 'sent';
        sentOk++;
        acct = await S.update(handle, (a) => { RG.markReplied(a, item.id); });
      } else {
        item.sendStatus = 'error';
        item.sendError = (res && res.error) || V.L('发送失败', 'Failed');
        failedCnt++;
        if (res && res.rateLimited) {
          acct = await S.update(handle, (a) => S.updateRateLimit(a, '0', null, 429, Date.now()));
          ui.replyGuard.noticeKind = 'err';
          ui.replyGuard.notice = V.L('触发 X 发帖限流，已安全暂停后续发送', 'Rate limited by X — batch send paused safely');
          break;
        }
      }
      renderRgModalPortal();

      if (i < queue.length - 1 && !ui.replyGuard.stopRequested && ui.replyGuard.modalOpen) {
        const waitMs = 2500 + Math.floor(Math.random() * 2000);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }

    ui.replyGuard.sending = false;
    const stopped = ui.replyGuard.stopRequested;
    ui.replyGuard.stopRequested = false;
    ui.replyGuard.pendingCount = items.filter((it) => it.decision === 'reply' && it.sendStatus !== 'sent').length;
    if (!ui.replyGuard.notice) {
      ui.replyGuard.finished = failedCnt === 0 && !stopped;
      ui.replyGuard.noticeKind = failedCnt > 0 ? 'err' : '';
      ui.replyGuard.notice = V.L(
        `本轮完成：成功回复 ${sentOk} 条${failedCnt ? `，失败 ${failedCnt} 条` : ''}${toBlock.length ? `，拉黑 ${toBlock.length} 人` : ''}`,
        `Done: ${sentOk} sent${failedCnt ? `, ${failedCnt} failed` : ''}${toBlock.length ? `, ${toBlock.length} blocked` : ''}`
      );
    }
    renderRgModalPortal();
    renderSoon();
  }

  /* 悬停卡片独立挂在页面根节点，避开 X 侧栏的裁切和层叠上下文。 */
  let tipFor = null;
  let tip = null;
  function ensureTip() {
    if (tip) return tip;
    const portal = document.createElement('div');
    portal.id = 'xdata-tooltip';
    portal.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483500;pointer-events:none;';
    const tipShadow = portal.attachShadow({ mode: 'open' });
    tipShadow.appendChild(shadow.querySelector('style').cloneNode(true));
    const wrap = document.createElement('div');
    wrap.className = 'wrap';
    tip = document.createElement('div');
    tip.className = 'tip-layer';
    wrap.appendChild(tip);
    tipShadow.appendChild(wrap);
    document.documentElement.appendChild(portal);
    return tip;
  }
  function hideTip() {
    if (!tipFor) return;
    tipFor = null;
    tip.classList.remove('show');
  }
  function onTipOver(ev) {
    const t = ev.target.closest && ev.target.closest('[data-tip]');
    if (!t || t === tipFor) return;
    // 关闭悬停说明后，仍可点按 ? / ⓘ（focusin）查看
    if (!popupOn('popupHoverTips') && ev.type !== 'focusin') return;
    const src = t.querySelector(':scope > .tip-src');
    if (!src) return;
    tipFor = t;
    const layer = ensureTip();
    layer.parentElement.classList.toggle('dark', shadow.querySelector('.wrap').classList.contains('dark'));
    layer.innerHTML = src.innerHTML;
    layer.classList.toggle('wide', t.dataset.tip === 'wide');
    layer.classList.remove('show');
    const r = t.getBoundingClientRect();
    const w = layer.offsetWidth;
    const h = layer.offsetHeight;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
    const topRoom = r.top - 18;
    const bottomRoom = window.innerHeight - r.bottom - 18;
    const above = topRoom >= h || topRoom > bottomRoom;
    const top = Math.max(8, Math.min(window.innerHeight - h - 8, above ? r.top - h - 10 : r.bottom + 10));
    layer.style.left = left + 'px';
    layer.style.top = top + 'px';
    layer.dataset.side = above ? 'top' : 'bottom';
    layer.style.setProperty('--ax', Math.max(14, Math.min(w - 14, r.left + r.width / 2 - left)) + 'px');
    layer.classList.add('show');
  }
  function onTipOut(ev) {
    if (!tipFor) return;
    const to = ev.relatedTarget;
    if (to && tipFor.contains(to)) return;
    hideTip();
  }

  async function exportDiagnosticLog() {
    if (!Log) return;
    const logs = await Log.loadLogs();
    let version = '';
    try {
      version = (chrome.runtime && chrome.runtime.getManifest && chrome.runtime.getManifest().version) || '';
    } catch (e) { /* 忽略 */ }
    const model = acct && settings ? V.buildModel(acct, settings, Date.now()) : null;
    const report = Log.buildDiagnosticReport({
      version,
      lang: settings ? settings.lang : 'auto',
      ua: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      path: location.pathname,
      settings,
      acct,
      model,
      logs,
      now: Date.now(),
    });
    const d = new Date();
    const pad2 = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `xdata-diagnostic-${stamp}.json`;
    (document.body || document.documentElement).appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    logEvent('info', 'log.exported', { count: logs.length });
    clearTimeout(exportNoteTimer);
    ui.exportNote = V.L('诊断日志已导出', 'Diagnostic log exported');
    render();
    exportNoteTimer = setTimeout(() => {
      ui.exportNote = '';
      if (ui.showSettings) render();
    }, 4000);
  }

  async function copyTextToClipboard(text) {
    const str = String(text || '');
    if (!str) return false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(str);
        return true;
      }
    } catch (e) { /* 回退 execCommand */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = str;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
      (document.body || document.documentElement).appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return !!ok;
    } catch (e) {
      return false;
    }
  }

  function closeTimezonePicker(rootEl) {
    if (!rootEl) return;
    rootEl.querySelectorAll('.tz-picker.open').forEach((pk) => {
      pk.classList.remove('open');
      const pop = pk.querySelector('[data-tz-pop]');
      if (pop) pop.classList.add('hidden');
      const trig = pk.querySelector('[data-act="tz-toggle"]');
      if (trig) trig.setAttribute('aria-expanded', 'false');
    });
  }

  function filterTimezonePicker(rootEl, rawQuery) {
    if (!rootEl) return;
    const list = rootEl.querySelector('[data-tz-list]');
    if (!list) return;
    const matchFn = TZ && typeof TZ.fuzzyMatchTimezone === 'function'
      ? TZ.fuzzyMatchTimezone
      : (hay, q) => !q || String(hay || '').toLowerCase().includes(String(q || '').trim().toLowerCase());
    const now = Date.now();
    let shown = 0;
    list.querySelectorAll('.tz-opt').forEach((opt) => {
      const tzId = opt.dataset.tzId || opt.dataset.v || '';
      const meta = TZ && typeof TZ.getOptionMeta === 'function' && tzId
        ? TZ.getOptionMeta(tzId, 'zh', now)
        : null;
      const baseText = meta ? meta.searchText : (opt.textContent || '');
      const hay = opt.dataset.tzIsAuto === '1' ? `${baseText} default auto 默认 跟随浏览器` : baseText;
      const ok = matchFn(hay, rawQuery);
      opt.classList.toggle('hidden', !ok);
      if (ok) shown++;
    });
    const emptyEl = list.querySelector('[data-tz-empty]');
    if (emptyEl) emptyEl.classList.toggle('hidden', shown > 0);
  }

  async function onClick(ev) {
    // 同一次按压越过拖动阈值后，松手产生的点击不再执行面板操作。
    if (draggedSincePress && ev.detail > 0) {
      ev.preventDefault();
      ev.stopPropagation();
      return;
    }
    if (shadow && !ev.target.closest('.tz-picker')) {
      closeTimezonePicker(shadow);
    }
    const b = ev.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    const v = b.dataset.v;
    if (act === 'collapse' || act === 'expand') {
      ui.collapsed = act === 'collapse';
      await positionSave;
      settings = await S.saveSettings({ collapsed: ui.collapsed });
    } else if (act === 'sync-now') {
      if (ui.showSettings) ui.showSettings = false;
      triggerSync('manual');
      return;
    } else if (act === 'settings') {
      ui.showSettings = !ui.showSettings;
      ui.settingsTab = 'general';
      if (!ui.showSettings) ui.exportNote = '';
      else if (S.loadAiKey) {
        S.loadAiKey().then((k) => {
          ui.aiKeyMasked = k ? '••••••••' : '';
          renderSoon();
        }).catch(() => {});
      }
    } else if (act === 'settings-tab') {
      ui.settingsTab = v === 'spirit' || v === 'popups' ? v : 'general';
      if (shadow) {
        shadow.querySelectorAll('[data-act="settings-tab"]').forEach((el) => {
          const on = el.dataset.v === ui.settingsTab;
          el.classList.toggle('on', on);
          el.setAttribute('aria-selected', on ? 'true' : 'false');
        });
        shadow.querySelectorAll('[data-set-pane]').forEach((pane) => {
          pane.classList.toggle('hidden', pane.dataset.setPane !== ui.settingsTab);
        });
        closeTimezonePicker(shadow);
      }
      return;
    } else if (act === 'tz-toggle') {
      const pk = b.closest('.tz-picker');
      if (!pk) return;
      const pop = pk.querySelector('[data-tz-pop]');
      const willOpen = !pk.classList.contains('open');
      closeTimezonePicker(shadow);
      if (willOpen && pop) {
        pk.classList.add('open');
        pop.classList.remove('hidden');
        b.setAttribute('aria-expanded', 'true');
        const inp = pk.querySelector('[data-tz-search]');
        if (inp) {
          inp.value = '';
          filterTimezonePicker(shadow, '');
          setTimeout(() => { try { inp.focus(); } catch (e) {} }, 0);
        }
        const activeOpt = pk.querySelector('.tz-opt.on');
        if (activeOpt && typeof activeOpt.scrollIntoView === 'function') {
          activeOpt.scrollIntoView({ block: 'nearest' });
        }
      }
      return;
    } else if (act === 'tz-pick') {
      const pk = b.closest('.tz-picker');
      if (!pk) return;
      pk.dataset.val = v || 'auto';
      pk.querySelectorAll('.tz-opt').forEach((el) => {
        const on = el === b;
        el.classList.toggle('on', on);
        el.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      const flagWrap = pk.querySelector('[data-tz-trig-flag]');
      const cityEl = pk.querySelector('[data-tz-trig-city]');
      const subEl = pk.querySelector('[data-tz-trig-sub]');
      const offEl = pk.querySelector('[data-tz-trig-off]');
      const flagCode = b.dataset.tzFlag || 'UTC';
      if (flagWrap && V && V.FLAG_SVGS) {
        flagWrap.innerHTML = `<span class="tz-flag-wrap" aria-hidden="true">${V.FLAG_SVGS[flagCode] || V.FLAG_SVGS.UTC}</span>`;
      }
      if (cityEl) cityEl.textContent = b.dataset.tzCity || '';
      if (subEl) {
        if (b.dataset.tzIsAuto === '1') {
          subEl.innerHTML = `<span class="tz-tag">${V.esc(V.L('默认', 'Auto'))}</span>`;
        } else if (b.dataset.tzReg) {
          subEl.innerHTML = `<span class="tz-reg">${V.esc(b.dataset.tzReg)}</span>`;
        } else {
          subEl.innerHTML = '';
        }
      }
      if (offEl) offEl.textContent = b.dataset.tzOff || '';
      closeTimezonePicker(shadow);
      return;
    } else if (act === 'open-exposure') {
      openExposureModal(v);
      return;
    } else if (act === 'share') {
      if (window.XP.share) window.XP.share.open(V.buildModel(acct, settings, Date.now()), { dark: isDark() });
      return;
    } else if (act === 'settings-back') {
      ui.showSettings = false;
      ui.settingsTab = 'general';
      ui.exportNote = '';
    } else if (act === 'export-log') {
      await exportDiagnosticLog();
      return;
    } else if (act === 'set-choice') {
      const grp = b.closest('[data-set-choice]');
      if (grp) {
        grp.dataset.val = v;
        grp.querySelectorAll('[data-act="set-choice"]').forEach((el) => el.classList.toggle('on', el === b));
        if (grp.dataset.setChoice === 'aiProvider') {
          const box = shadow.querySelector('[data-api-box]');
          if (box) box.classList.toggle('hidden', v !== 'openai-compatible');
          const grokBox = shadow.querySelector('[data-grok-quota-box]');
          if (grokBox) grokBox.classList.toggle('hidden', v === 'openai-compatible');
        }
      }
      return;
    } else if (act === 'refresh-grok-quota') {
      refreshGrokQuota(true);
      return;
    } else if (act === 'copilot-open-ai-settings') {
      if (ui.copilot) ui.copilot.open = false;
      ui.showSettings = true;
      ui.settingsTab = 'spirit';
      if (S.loadAiKey) {
        S.loadAiKey().then((k) => {
          ui.aiKeyMasked = k ? '••••••••' : '';
          renderSoon();
        }).catch(() => {});
      }
      renderCopilotPortal();
      render();
      return;
    } else if (act === 'panel-tab') {
      settings = await S.saveSettings({ panelTab: v });
    } else if (act === 'radar-filter') {
      settings = await S.saveSettings({ radarFilter: v });
    } else if (act === 'radar-sync') {
      triggerRadarSync();
      return;
    } else if (act === 'copilot-open') {
      let src = null;
      const srcKind = b.dataset.src;
      if (srcKind === 'radar' && acct && acct.radar) {
        const hit = (acct.radar.items || []).find((t) => String(t.id) === String(v));
        if (hit) src = Object.assign({}, hit, { sourceType: 'radar' });
      }
      if (src) openCopilotForSource(src, settings && settings.copilotTemplate);
      return;
    } else if (act === 'copilot-tpl') {
      if (!ui.copilot || !v || ui.copilot.templateId === v) return;
      cacheCurrentCopilotDraft();
      ui.copilot.templateId = v;
      tryRestoreCachedDraft();
      const isReply = ui.copilot.mode === 'reply' || Boolean(ui.copilot.source && ui.copilot.source.isReply);
      settings = await S.saveSettings(isReply ? { copilotReplyTemplate: v } : { copilotTemplate: v });
      renderCopilotUi();
      return;
    } else if (act === 'copilot-start' || act === 'copilot-tpl-regen') {
      if (!ui.copilot) return;
      generateCopilotDraft(false);
      return;
    } else if (act === 'copilot-topic-clear') {
      if (!ui.copilot) return;
      ui.copilot.topic = '';
      const rootScope = copilotWrap && copilotWrap.contains(b) ? copilotShadow : shadow;
      const inp = rootScope && rootScope.querySelector('.cp-topic-inp');
      if (inp) inp.value = '';
      if (isPanelAllowed() && handle && acct && settings) render();
      else renderCopilotPortal();
      const nextInp = rootScope && rootScope.querySelector('.cp-topic-inp');
      if (nextInp && typeof nextInp.focus === 'function') nextInp.focus();
      return;
    } else if (act === 'copilot-idea-clear') {
      if (!ui.copilot) return;
      ui.copilot.idea = '';
      const rootScope = copilotWrap && copilotWrap.contains(b) ? copilotShadow : shadow;
      const inp = rootScope && rootScope.querySelector('.cp-idea-inp');
      if (inp) inp.value = '';
      if (isPanelAllowed() && handle && acct && settings) render();
      else renderCopilotPortal();
      return;
    } else if (act === 'copilot-alt' || act === 'copilot-pick') {
      if (!ui.copilot) return;
      const rootScope = copilotWrap && copilotWrap.contains(b) ? copilotShadow : shadow;
      ui.copilot.userEdited = false;
      selectCopilotDraft(rootScope, Number(v), act === 'copilot-pick');
      if (rootScope === copilotShadow) return;
    } else if (act === 'copilot-regen') {
      const normIdea = C && typeof C.normalizeIdea === 'function'
        ? C.normalizeIdea
        : (s) => String(s || '').replace(/\r\n?/g, '\n').trim();
      const normTopic = C && typeof C.normalizeTopic === 'function'
        ? C.normalizeTopic
        : (s) => String(s || '').replace(/\s+/g, ' ').trim();
      const switched = Boolean(
        ui.copilot &&
        ui.copilot.generatedTemplateId &&
        (ui.copilot.generatedTemplateId !== ui.copilot.templateId ||
          String(ui.copilot.generatedVoiceHandle || '').toLowerCase() !== String(ui.copilot.voiceHandle || '').toLowerCase() ||
          normIdea(ui.copilot.idea) !== normIdea(ui.copilot.generatedIdea) ||
          normTopic(ui.copilot.topic) !== normTopic(ui.copilot.generatedTopic))
      );
      generateCopilotDraft(!switched);
      return;
    } else if (act === 'copilot-persona-toggle') {
      if (!ui.copilot) return;
      const nextOpen = !ui.copilot.personaOpen;
      const saved = String((settings && settings.copilotPersona) || '');
      ui.copilot.personaOpen = nextOpen;
      ui.copilot.personaDraft = nextOpen ? saved : null;
      const bubble = copilotWrap && copilotWrap.querySelector('.cp-bubble');
      if (bubble) {
        const bar = bubble.querySelector('.cp-persona-bar');
        const col = bubble.querySelector('.cp-persona-collapse');
        const actEl = bar && bar.querySelector('.cp-p-act');
        const inp = bubble.querySelector('.cp-persona-inp');
        const cnt = bubble.querySelector('.cp-p-cnt');
        const clearBtn = bubble.querySelector('[data-act="copilot-persona-clear"]');
        const maxLen = C && C.MAX_PERSONA_LEN ? C.MAX_PERSONA_LEN : 2000;
        const savedTrim = saved.trim();
        if (bar) {
          bar.classList.toggle('open', nextOpen);
          bar.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
        }
        if (actEl) {
          actEl.textContent = nextOpen ? V.L('收起 ▴', 'Hide ▴') : (savedTrim ? V.L('编辑 ▾', 'Edit ▾') : V.L('配置 ▾', 'Set ▾'));
        }
        if (col) {
          col.classList.toggle('open', nextOpen);
          col.setAttribute('aria-hidden', nextOpen ? 'false' : 'true');
        }
        if (nextOpen && inp) {
          inp.value = saved;
          if (cnt) cnt.textContent = `${saved.length}/${maxLen}`;
          if (clearBtn) clearBtn.style.display = savedTrim ? '' : 'none';
        }
        if (V.renderCopilotParts && acct && settings) {
          const nextParts = V.renderCopilotParts(V.buildModel(acct, settings, Date.now()), ui);
          if (nextParts) copilotLastPersona = nextParts.personaHtml;
        }
        positionCopilotPortal();
        syncCopilotMascot();
        setTimeout(() => { scheduleCopilotPos(); syncCopilotMascot(); }, 210);
        return;
      }
    } else if (act === 'copilot-persona-clear') {
      if (!ui.copilot) return;
      ui.copilot.personaDraft = '';
      settings = await S.saveSettings({ copilotPersona: '' });
      ui.copilot.fillNote = V.L('已清空小精灵设定，恢复默认写法', 'Cleared spirit instructions');
    } else if (act === 'copilot-persona-save' || act === 'copilot-persona-apply') {
      if (!ui.copilot) return;
      const inp = (copilotShadow && copilotShadow.querySelector('.cp-persona-inp')) || (shadow && shadow.querySelector('.cp-persona-inp'));
      const rawVal = inp ? inp.value : (ui.copilot.personaDraft != null ? ui.copilot.personaDraft : ((settings && settings.copilotPersona) || ''));
      const maxLen = C && C.MAX_PERSONA_LEN ? C.MAX_PERSONA_LEN : 2000;
      const cleanVal = C && typeof C.normalizePersona === 'function'
        ? C.normalizePersona(rawVal)
        : String(rawVal || '').replace(/\r\n?/g, '\n').trim().slice(0, maxLen);
      settings = await S.saveSettings({ copilotPersona: cleanVal });
      ui.copilot.personaOpen = false;
      ui.copilot.personaDraft = null;
      if (act === 'copilot-persona-apply') {
        generateCopilotDraft(false);
        return;
      }
      ui.copilot.fillNote = cleanVal
        ? V.L('已保存小精灵设定，写稿时优先按你的设定执行', 'Spirit instructions saved with top priority')
        : V.L('已保存为默认写法', 'Saved default spirit style');
    } else if (act === 'copilot-fill' || act === 'copilot-publish') {
      if (!ui.copilot || ui.copilot.publishing || ui.copilot.loading) return;
      const autoPublish = act === 'copilot-publish';
      const list = Array.isArray(ui.copilot.drafts) ? ui.copilot.drafts : [];
      const textToFill = String(list[ui.copilot.draftIdx] || ui.copilot.text || '').trim();
      if (!textToFill) return;
      const src = ui.copilot.source || {};
      const isReply = ui.copilot.mode === 'reply' || Boolean(src && src.isReply);
      const quoteUrl = !isReply && ui.copilot.templateId === 'quote' && src.url ? src.url : null;
      let replyButton = null;
      if (isReply && ui.copilot.replyTargetEl && ui.copilot.replyTargetEl.querySelector) {
        const replyEl = ui.copilot.replyTargetEl;
        replyButton = replyEl.querySelector('[data-testid="reply"]');
        if (!replyButton) {
          const grp = replyEl.querySelector('[role="group"]');
          if (grp && grp.querySelectorAll) {
            replyButton = [...grp.querySelectorAll('button, [role="button"]')]
              .find((el) => !el.hasAttribute('data-xdata-write-btn')) || null;
          }
        }
      }
      const fillOpts = isReply
        ? { replyToId: src.id || '', replyButton, inlineComposerEl: ui.copilot.inlineComposerEl || null, autoPublish }
        : { quoteUrl, autoPublish };
      if (autoPublish) {
        ui.copilot.publishing = true;
        ui.copilot.fillNote = '';
        ui.copilot.fillNoteKind = '';
        if (isPanelAllowed() && handle && acct && settings) render();
        else renderCopilotPortal();
      }
      const r = window.XP.share && typeof window.XP.share.fillComposerText === 'function'
        ? await window.XP.share.fillComposerText(textToFill, fillOpts)
        : { ok: false };
      if (!ui.copilot) return;
      ui.copilot.publishing = false;
      if (C && handle && acct && (r.ok || r.published)) {
        acct = await S.update(handle, (a) => {
          C.recordAdoptedDraft(a, {
            text: textToFill,
            templateId: ui.copilot.templateId,
            sourceType: src.sourceType || 'radar',
            sourceHandle: src.authorHandle || '',
            sourceId: src.id || '',
            voiceHandle: ui.copilot.voiceHandle || '',
          }, Date.now());
        });
      }
      if (autoPublish) {
        if (r.published) {
          ui.copilot.fillNoteKind = 'ok';
          ui.copilot.fillNote = isReply
            ? V.L('已一键发布回复到 X', 'Reply posted on X')
            : V.L('已一键发布到 X', 'Posted on X');
        } else if (r.needsCheck) {
          ui.copilot.fillNoteKind = 'err';
          ui.copilot.fillNote = V.L('已提交，请在 X 页面确认是否发布成功', 'Submitted — please check on X');
        } else if (r.intent) {
          ui.copilot.fillNoteKind = 'ok';
          ui.copilot.fillNote = isReply
            ? V.L('未找到页内回复框，已打开回复页带入草稿', 'Opened X reply composer with draft')
            : V.L('未找到页内发帖框，已打开发帖页带入草稿', 'Opened X composer with draft');
        } else {
          ui.copilot.fillNoteKind = 'err';
          ui.copilot.fillNote = isReply
            ? V.L('未能自动发送，请改点「填入回复」后手动发送', 'Could not auto-send — use Fill reply instead')
            : V.L('未能自动发布，请改点「填入到 X」后手动发布', 'Could not auto-post — use Fill in X instead');
        }
      } else {
        ui.copilot.fillNoteKind = 'ok';
        ui.copilot.fillNote = isReply
          ? (r.ok
            ? V.L('已填入 X 回复框，确认无误后点击回复即可', 'Loaded into X reply box — review and reply')
            : V.L('已打开回复页并带入草稿', 'Opened X reply composer with draft'))
          : (r.ok
            ? V.L('已填入 X 发帖框，确认无误后点击发布即可', 'Loaded into X composer — review and post')
            : V.L('已打开发帖页并带入草稿', 'Opened X composer with draft'));
      }
      if (isPanelAllowed() && handle && acct && settings) render();
      else renderCopilotPortal();
      return;
    } else if (act === 'copilot-peek-off') {
      settings = await S.saveSettings({ copilotAutoPeek: false });
      if (ui.copilot) {
        ui.copilot.open = false;
      }
    } else if (act === 'reply-guard-open') {
      openReplyGuardModal();
      return;
    } else if (act === 'rg-settings-open') {
      openReplyGuardSettingsModal();
      return;
    } else if (act === 'rg-settings-close') {
      closeReplyGuardSettingsModal();
      return;
    } else if (act === 'rg-settings-scan') {
      if (ui.replyGuard) ui.replyGuard.settingsModalOpen = false;
      ui.showSettings = false;
      ui.settingsTab = 'general';
      openReplyGuardModal();
      if (ui.replyGuard && !ui.replyGuard.loading) runReplyGuardScan({ trigger: 'manual' });
      renderSoon();
      return;
    } else if (act === 'rg-set-opt') {
      const grp = b.closest('.segs');
      if (grp) {
        grp.querySelectorAll('[data-act="rg-set-opt"]').forEach((el) => el.classList.toggle('on', el === b));
      }
      const k = b.dataset.k;
      if (k === 'replyGuardWindowHours' || k === 'replyGuardBatchLimit') {
        settings = await S.saveSettings({ [k]: Number(v) });
      }
      renderRgModalPortal();
      renderSoon();
      return;
    } else if (act === 'rg-open-modal') {
      openReplyGuardModal();
      return;
    } else if (act === 'rg-peek-close') {
      if (ui.replyGuard) {
        ui.replyGuard.peekOpen = false;
      }
      renderCopilotPortal();
      return;
    } else if (act === 'rg-close') {
      closeReplyGuardModal();
      return;
    } else if (act === 'rg-rescan') {
      runReplyGuardScan({ trigger: 'manual' });
      return;
    } else if (act === 'rg-open-settings') {
      closeReplyGuardModal();
      ui.showSettings = true;
      ui.settingsTab = 'spirit';
      openReplyGuardSettingsModal();
      syncMount();
    } else if (act === 'rg-decide') {
      const target = ui.replyGuard && (ui.replyGuard.items || []).find((x) => String(x.id) === String(b.dataset.id));
      if (target && target.sendStatus !== 'sent' && !(ui.replyGuard && ui.replyGuard.sending)) {
        target.decision = v === 'reply' || v === 'blacklist' ? v : 'skip';
        ui.replyGuard.pendingCount = ui.replyGuard.items.filter((x) => x.decision === 'reply' && x.sendStatus !== 'sent').length;
        renderRgModalPortal();
      }
      return;
    } else if (act === 'rg-bl-reason') {
      const target = ui.replyGuard && (ui.replyGuard.items || []).find((x) => String(x.id) === String(b.dataset.id));
      if (target && target.sendStatus !== 'sent') {
        target.blacklistReason = RG ? RG.normalizeReason(v) : v;
        renderRgModalPortal();
      }
      return;
    } else if (act === 'rg-regen-one') {
      regenerateOneReplyGuardCard(v);
      return;
    } else if (act === 'rg-select-normal') {
      if (ui.replyGuard && Array.isArray(ui.replyGuard.items)) {
        for (const it of ui.replyGuard.items) {
          if (it.sendStatus === 'sent') continue;
          it.decision = it.risk === 'none' && String(it.replyText || '').trim() ? 'reply' : 'skip';
        }
        ui.replyGuard.pendingCount = ui.replyGuard.items.filter((x) => x.decision === 'reply' && x.sendStatus !== 'sent').length;
        renderRgModalPortal();
      }
      return;
    } else if (act === 'rg-skip-all') {
      if (ui.replyGuard && Array.isArray(ui.replyGuard.items)) {
        for (const it of ui.replyGuard.items) {
          if (it.sendStatus === 'sent') continue;
          it.decision = 'skip';
        }
        ui.replyGuard.pendingCount = 0;
        renderRgModalPortal();
      }
      return;
    } else if (act === 'rg-send-batch') {
      executeBatchReplySend();
      return;
    } else if (act === 'rg-send-stop') {
      if (ui.replyGuard) ui.replyGuard.stopRequested = true;
      renderRgModalPortal();
      return;
    } else if (act === 'rg-peek-off') {
      settings = await S.saveSettings({ replyGuardAutoPeek: false });
      if (ui.replyGuard) {
        ui.replyGuard.peekOpen = false;
      }
      renderCopilotPortal();
    } else if (act === 'rg-bl-add') {
      const inp = (rgShadow && rgShadow.querySelector('[data-rg-bl-inp]')) || (shadow && shadow.querySelector('[data-rg-bl-inp]'));
      const clean = RG && inp ? RG.normalizeHandle(inp.value) : '';
      if (!clean || !handle || !acct) return;
      acct = await S.update(handle, (a) => {
        RG.addToBlacklist(a, { handle: clean, reason: 'skip' }, Date.now());
      });
      if (inp) inp.value = '';
      if (ui.replyGuard && ui.replyGuard.settingsModalOpen) {
        renderRgModalPortal();
        return;
      }
    } else if (act === 'rg-bl-remove') {
      if (RG && v && handle && acct) {
        acct = await S.update(handle, (a) => { RG.removeFromBlacklist(a, v); });
      }
      if (ui.replyGuard && ui.replyGuard.settingsModalOpen) {
        renderRgModalPortal();
        return;
      }
    } else if (act === 'copilot-close') {
      if (ui.copilot) ui.copilot.open = false;
    } else if (act === 'set-mode') {
      const grp = b.closest('[data-set-mode]');
      if (grp) {
        grp.dataset.val = v;
        grp.querySelectorAll('.mode-card').forEach((el) => el.classList.toggle('on', el === b));
      }
      return;
    } else if (act === 'tab') {
      settings = await S.saveSettings({ tab: v });
    } else if (act === 'range') {
      settings = await S.saveSettings({ range: Number(v) });
    } else if (act === 'sort') {
      settings = await S.saveSettings({ sortBy: v });
    } else if (act === 'save-settings') {
      const patch = {};
      shadow.querySelectorAll('input[data-set]').forEach((i) => {
        let n = Number(i.value);
        if (!Number.isFinite(n) || n <= 0) return;
        if (i.dataset.set === 'syncIntervalMin') n = Math.min(30, Math.max(3, Math.round(n)));
        patch[i.dataset.set] = n;
      });
      shadow.querySelectorAll('[data-set-mode]').forEach((grp) => {
        if (grp.dataset.val) patch[grp.dataset.setMode] = grp.dataset.val === 'sidebar';
      });
      shadow.querySelectorAll('[data-set-choice]').forEach((grp) => {
        if (grp.dataset.val) patch[grp.dataset.setChoice] = grp.dataset.val;
      });
      shadow.querySelectorAll('[data-set-select]').forEach((el) => {
        if (!el.dataset.setSelect) return;
        const val = el.tagName === 'SELECT' ? el.value : el.dataset.val;
        patch[el.dataset.setSelect] = String(val || '').trim() || 'auto';
      });
      shadow.querySelectorAll('input[data-set-bool]').forEach((cb) => {
        const key = cb.dataset.setBool;
        if (key === 'copilotAutoPeek') {
          patch.copilotAutoPeek = !!cb.checked;
        } else if (key === 'replyGuardAutoPeek') {
          patch.replyGuardAutoPeek = !!cb.checked;
        } else {
          patch[key] = !!cb.checked;
        }
      });
      shadow.querySelectorAll('input[data-set-str]').forEach((i) => {
        patch[i.dataset.setStr] = String(i.value || '').trim();
      });
      shadow.querySelectorAll('textarea[data-set-textarea]').forEach((ta) => {
        const maxLen = C && C.MAX_PERSONA_LEN ? C.MAX_PERSONA_LEN : 2000;
        patch[ta.dataset.setTextarea] = C && typeof C.normalizePersona === 'function'
          ? C.normalizePersona(ta.value)
          : String(ta.value || '').replace(/\r\n?/g, '\n').trim().slice(0, maxLen);
      });
      const keyInp = shadow.querySelector('input[data-set-aikey]');
      if (keyInp && keyInp.value && keyInp.value !== '••••••••' && S.saveAiKey) {
        await S.saveAiKey(keyInp.value);
      }
      if (patch.aiProvider === 'openai-compatible' && patch.aiBaseUrl && typeof chrome !== 'undefined' && chrome.permissions && chrome.permissions.request) {
        try {
          const u = new URL(patch.aiBaseUrl);
          await chrome.permissions.request({ origins: [`${u.protocol}//${u.host}/*`] });
        } catch (e) { /* 忽略 */ }
      }
      const prevTz = currentTz();
      settings = await S.saveSettings(patch);
      const nextTz = currentTz();
      if (nextTz !== prevTz && handle && acct) {
        acct = await S.update(handle, (a) => {
          S.recordPostSnaps(a, a.posts || [], Date.now(), nextTz);
        });
      }
      ui.showSettings = false;
      ui.settingsTab = 'general';
      syncMount();
      syncFeedWriteButtons();
      syncFeedVelocityBadges();
      if (settings.copilotFeedBtn === true || settings.feedVelocityBadge === true) scheduleTimelineScan();
    } else if (act === 'clear') {
      if (!confirm(V.L('清空 xdata 在本机保存的所有数据？', 'Clear all xdata data stored on this device?'))) return;
      await S.clearAll();
      if (Log && typeof Log.clearLogs === 'function') await Log.clearLogs();
      settings = await S.loadSettings();
      acct = await S.load(handle);
      ui.showSettings = false;
      ui.settingsTab = 'general';
      ui.exportNote = '';
      await syncOnboardingState();
    }
    render();
  }

  /* 拖动：按住标题栏（仅悬浮模式） */
  function onDragStart(ev) {
    if (ev.button !== 0) return;
    draggedSincePress = false;
    if (!isFloatingHost()) return;
    const head = ev.target.closest('[data-drag], .pill');
    if (!head || ev.target.closest('button[data-act]:not(.pill)')) return;
    const sx = ev.clientX;
    const sy = ev.clientY;
    const size = measureFloatingSize();
    const r0 = parseFloat(host.style.right) || 0;
    const b0 = parseFloat(host.style.bottom) || 0;
    const move = (e) => {
      const dx = e.clientX - sx;
      const dy = e.clientY - sy;
      if (!draggedSincePress) {
        if (Math.abs(dx) + Math.abs(dy) <= 3) return;
        draggedSincePress = true;
        hideTip();
      }
      const clamped = V.clampFloatingPos(
        { right: r0 - dx, bottom: b0 - dy },
        size,
        { width: window.innerWidth, height: window.innerHeight },
        8
      );
      host.style.right = clamped.right + 'px';
      host.style.bottom = clamped.bottom + 'px';
    };
    const finish = () => {
      window.removeEventListener('mousemove', move, true);
      window.removeEventListener('mouseup', finish, true);
      window.removeEventListener('blur', finish);
      if (!draggedSincePress) return;
      const pos = { right: parseFloat(host.style.right), bottom: parseFloat(host.style.bottom) };
      if (settings) settings = Object.assign({}, settings, { pos });
      positionSave = positionSave.then(async () => {
        settings = await S.saveSettings({ pos });
      }).catch(() => {});
    };
    window.addEventListener('mousemove', move, true);
    window.addEventListener('mouseup', finish, true);
    window.addEventListener('blur', finish);
  }

  /* 其他标签页或本页写入存储后同步刷新 */
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== 'local') return;
    if (changes.settings) {
      settings = Object.assign({}, S.DEFAULT_SETTINGS, changes.settings.newValue || {});
      syncFeedWriteButtons();
      syncFeedVelocityBadges();
      if (settings.copilotFeedBtn === true || settings.feedVelocityBadge === true) scheduleTimelineScan();
    }
    if (handle && changes['acct:' + handle.toLowerCase()]) {
      acct = changes['acct:' + handle.toLowerCase()].newValue || S.emptyAccount(handle);
      await syncOnboardingState();
    }
    renderSoon();
  });

  /* 时间相关文字（"N 分钟前"）每分钟刷新；每 30 秒检查一次看板数据同步（热点仅手动刷新） */
  setInterval(renderSoon, 60000);
  setInterval(() => {
    checkAutoSync();
    checkReplyGuardAutoScan();
  }, 30000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkAutoSync();
      checkReplyGuardAutoScan();
    }
  });
  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      hideTip();
      hideVelocityPopover(true);
    }
    if (ev.key === 'Escape' && ui.replyGuard && ui.replyGuard.settingsModalOpen) {
      closeReplyGuardSettingsModal();
      return;
    }
    if (ev.key === 'Escape' && ui.replyGuard && ui.replyGuard.modalOpen) {
      closeReplyGuardModal();
      return;
    }
    if (ev.key === 'Escape' && ui.replyGuard && ui.replyGuard.peekOpen) {
      ui.replyGuard.peekOpen = false;
      renderCopilotPortal();
      return;
    }
    if (ev.key === 'Escape' && ui.copilot && ui.copilot.open) {
      ui.copilot.open = false;
      renderSoon();
      return;
    }
    if (ev.key === 'Escape' && ui.exposureModal) {
      closeExposureModal();
    } else if (ev.key === 'Escape' && ui.showSettings) {
      ui.showSettings = false;
      ui.settingsTab = 'general';
      ui.exportNote = '';
      renderSoon();

    }
  });

  window.addEventListener('resize', () => {
    hideTip();
    hideVelocityPopover(true);
    if (host) syncMount();
    if (isEmbedded) applyEmbedMetrics();
    else if (isFloatingHost()) applyPos();
    scheduleCopilotPos();
  });
  window.addEventListener('scroll', () => {
    hideTip();
    hideVelocityPopover(true);
    scheduleCopilotPos();
  }, true);

  document.addEventListener('DOMContentLoaded', () => {
    scheduleTimelineScan();
    if (handle && acct && settings) render();
  });
  window.addEventListener('load', () => {
    scheduleTimelineScan();
    if (handle && acct && settings) render();
  });

  /* ---------- 信息流推文流速徽章与悬停仪表盘 ---------- */
  const FEED_VEL_STYLE_ID = 'xdata-feed-vel-style';
  const FEED_VEL_CSS = `
    .xdata-vel-badge {
      position: relative; z-index: 1;
      margin-left: auto; margin-right: 4px; flex: 0 0 auto; align-self: center;
      display: inline-flex; align-items: center; gap: 4px; height: 20px; padding: 2px 7px 2px 6px;
      border-radius: 999px; border: 0; box-shadow: none;
      background: rgba(22, 163, 74, 0.25); color: #0f6b32;
      font-family: inherit;
      font-size: 12px; font-weight: 700; line-height: 16px; white-space: nowrap; font-variant-numeric: tabular-nums;
      cursor: pointer; box-sizing: border-box;
      transition: transform .15s ease, filter .15s ease;
    }
    .xdata-vel-badge + [data-xdata-write-btn] { margin-left: 2px !important; }
    .xdata-vel-badge.xdata-in-quoted { margin-left: auto; margin-right: 0; }
    .xdata-vel-badge .xdata-vel-ic {
      display: block; flex: none; width: 16px; height: 14px; overflow: visible;
      transition: transform .18s cubic-bezier(.22,1,.36,1);
    }
    .xdata-vel-badge:hover { transform: translateY(-1px); filter: brightness(1.06); }
    .xdata-vel-badge:hover .xdata-vel-ic { transform: scale(1.12) rotate(-4deg); }
    .xdata-vel-badge.t-sprout {
      color: #0f6b32; background: rgba(22, 163, 74, 0.25);
    }
    .xdata-vel-badge.t-surging {
      color: #c2410c; background: rgba(234, 88, 12, 0.25);
    }
    .xdata-vel-badge.t-viral {
      color: #b91c1c; background: rgba(220, 38, 38, 0.25);
    }
    .xdata-vel-badge.t-viral .xdata-vm-star,
    .xdata-vel-badge.t-viral .xdata-vm-star2 {
      transform-box: fill-box; transform-origin: center;
      animation: xdata-vel-twinkle 1.6s ease-in-out infinite;
    }
    .xdata-vel-badge.t-surging .xdata-vm-bolt {
      transform-box: fill-box; transform-origin: center;
      animation: xdata-vel-twinkle 1.8s ease-in-out infinite;
    }
    .xdata-vel-badge.t-surging .xdata-vm-jet {
      transform-box: fill-box; transform-origin: 85% 15%;
      animation: xdata-vel-flicker 1.1s ease-in-out infinite;
    }
    .xdata-vel-badge.t-viral .xdata-vm-flame {
      transform-box: fill-box; transform-origin: 50% 90%;
      animation: xdata-vel-flicker 1.2s ease-in-out infinite;
    }
    @keyframes xdata-vel-twinkle {
      0%, 100% { transform: scale(.9) rotate(0deg); opacity: .78; }
      50% { transform: scale(1.16) rotate(10deg); opacity: 1; }
    }
    @keyframes xdata-vel-flicker {
      0%, 100% { transform: scaleY(1) rotate(-2deg); }
      50% { transform: scaleY(1.1) rotate(2deg); }
    }
    @media (prefers-reduced-motion: reduce) {
      .xdata-vel-badge, .xdata-vel-badge * { animation: none !important; transition: none !important; }
    }
  `;

  const VEL_POPOVER_CSS = `
    :host { all: initial; }
    .xdata-vp-wrap {
      --bg: #ffffff; --fg: #0f1419; --mute: #536471; --line: #eff3f4; --soft: #f7f9f9;
      --blue: #1d9bf0; --gold: #f5b301; --ok: #00ba7c;
      font: 12.5px/1.4 -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", Roboto, sans-serif;
      color: var(--fg);
    }
    .xdata-vp-wrap.dark { --bg: #16181c; --fg: #e7e9ea; --mute: #8b98a5; --line: #2f3336; --soft: #202327; }
    .xdata-vp-card {
      width: 274px; padding: 12px; border-radius: 14px; box-sizing: border-box;
      background: var(--bg); color: var(--fg);
      border: 1px solid var(--line);
      box-shadow: 0 12px 32px rgba(0,0,0,.20), 0 0 0 1px rgba(0,0,0,.04);
      animation: vp-in .14s cubic-bezier(.2,.8,.2,1);
    }
    .xdata-vp-wrap.dark .xdata-vp-card { box-shadow: 0 14px 36px rgba(0,0,0,.55); }
    @keyframes vp-in { from { opacity: 0; transform: translateY(-3px) scale(.98); } to { opacity: 1; transform: none; } }
    .xdata-vp-head { display: flex; align-items: center; gap: 9px; margin-bottom: 10px; }
    .xdata-vp-mascot {
      width: 38px; height: 34px; border-radius: 10px; flex: none;
      display: inline-flex; align-items: center; justify-content: center;
      background: var(--soft); border: 0;
    }
    .xdata-vp-mascot .xdata-vel-ic { width: 30px; height: 27px; display: block; overflow: visible; }
    .xdata-vp-card.t-sprout .xdata-vp-mascot { background: rgba(22, 163, 74, 0.25); }
    .xdata-vp-card.t-surging .xdata-vp-mascot { background: rgba(234, 88, 12, 0.25); }
    .xdata-vp-card.t-viral .xdata-vp-mascot { background: rgba(220, 38, 38, 0.25); }
    .xdata-vp-main { flex: 1; min-width: 0; }
    .xdata-vp-vel-row { display: flex; align-items: center; gap: 6px; }
    .xdata-vp-vel { font-size: 18px; font-weight: 800; letter-spacing: -.3px; font-variant-numeric: tabular-nums; }
    .xdata-vp-tier {
      font-size: 10.5px; font-weight: 700; padding: 1px 7px; border-radius: 999px; border: 0;
      background: var(--soft); color: var(--mute);
    }
    .xdata-vp-card.t-sprout .xdata-vp-tier { background: rgba(22, 163, 74, 0.25); color: #0f6b32; }
    .xdata-vp-card.t-surging .xdata-vp-tier { background: rgba(234, 88, 12, 0.25); color: #c2410c; }
    .xdata-vp-card.t-viral .xdata-vp-tier { background: rgba(220, 38, 38, 0.25); color: #b91c1c; }
    .xdata-vp-mood { font-size: 11.5px; color: var(--mute); margin-top: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .xdata-vp-score-card {
      padding: 8px 9px; border-radius: 10px; background: var(--soft); border: 1px solid var(--line); margin-bottom: 9px;
    }
    .xdata-vp-score-top { display: flex; justify-content: space-between; align-items: center; font-size: 11.5px; margin-bottom: 5px; }
    .xdata-vp-score-top span { color: var(--mute); font-weight: 600; }
    .xdata-vp-score-top b { font-weight: 800; font-variant-numeric: tabular-nums; color: var(--fg); }
    .xdata-vp-bar { height: 5px; border-radius: 999px; background: rgba(15, 20, 25, .07); overflow: hidden; }
    .xdata-vp-wrap.dark .xdata-vp-bar { background: rgba(255, 255, 255, .1); }
    .xdata-vp-bar i { display: block; height: 100%; border-radius: 999px; background: var(--blue); }
    .xdata-vp-card.t-sprout .xdata-vp-bar i { background: linear-gradient(90deg, #34d399, #00ba7c); }
    .xdata-vp-card.t-surging .xdata-vp-bar i { background: linear-gradient(90deg, #fbbf24, #f97316); }
    .xdata-vp-card.t-viral .xdata-vp-bar i { background: linear-gradient(90deg, #fb923c, #f4212e); }
    .xdata-vp-attr { margin-top: 6px; font-size: 11px; font-weight: 600; color: var(--blue); }
    .xdata-vp-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 5px; margin-bottom: 10px; }
    .xdata-vp-cell {
      padding: 5px 6px; border-radius: 8px; background: var(--soft); border: 1px solid var(--line);
      display: flex; flex-direction: column; gap: 1px; min-width: 0;
    }
    .xdata-vp-k { font-size: 10px; color: var(--mute); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .xdata-vp-v { font-size: 12px; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--fg); }
    .xdata-vp-foot {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding-top: 8px; border-top: 1px solid var(--line);
    }
    .xdata-vp-time-wrap {
      position: relative; min-width: 0; max-width: 100%; display: inline-flex; align-items: center;
    }
    .xdata-vp-time {
      font-size: 10.5px; color: var(--mute); min-width: 0; overflow: hidden; text-overflow: ellipsis;
      white-space: nowrap; font-variant-numeric: tabular-nums;
    }
    .xdata-vp-time-wrap.is-rel { cursor: default; }
    .xdata-vp-time-wrap.is-rel .xdata-vp-time {
      border-bottom: 1px dashed rgba(83, 100, 113, .45); transition: color .12s ease, border-color .12s ease;
    }
    .xdata-vp-wrap.dark .xdata-vp-time-wrap.is-rel .xdata-vp-time { border-bottom-color: rgba(139, 152, 165, .45); }
    .xdata-vp-time-wrap.is-rel:hover .xdata-vp-time { color: var(--fg); border-bottom-color: currentColor; }
    .xdata-vp-time-wrap[data-tip]::after {
      content: attr(data-tip); position: absolute; left: 0; bottom: calc(100% + 6px);
      padding: 4px 8px; border-radius: 7px; background: #0f1419; color: #fff;
      font-size: 10.5px; font-weight: 600; line-height: 1.3; white-space: nowrap;
      font-variant-numeric: tabular-nums; box-shadow: 0 6px 16px rgba(0, 0, 0, .24);
      opacity: 0; transform: translateY(3px); pointer-events: none; z-index: 4;
      transition: opacity .12s ease, transform .12s ease;
    }
    .xdata-vp-wrap.dark .xdata-vp-time-wrap[data-tip]::after {
      background: #2f3336; color: #e7e9ea; box-shadow: 0 8px 20px rgba(0, 0, 0, .48);
    }
    .xdata-vp-time-wrap[data-tip]:hover::after { opacity: 1; transform: translateY(0); }
  `;

  function ensureFeedVelStyle() {
    if (!document || document.getElementById(FEED_VEL_STYLE_ID)) return;
    const parent = document.head || document.documentElement;
    if (!parent) return;
    const st = document.createElement('style');
    st.id = FEED_VEL_STYLE_ID;
    st.textContent = FEED_VEL_CSS;
    parent.appendChild(st);
  }

  const badgeMetaMap = new WeakMap();
  let velPopoverHost = null;
  let velPopoverShadow = null;
  let velPopoverWrap = null;
  let velActiveBadge = null;
  let velActivePayload = null;
  let velHideTimer = 0;

  function ensureVelocityPopover() {
    if (velPopoverWrap) return velPopoverWrap;
    if (!document || !document.body) return null;
    velPopoverHost = document.createElement('div');
    velPopoverHost.id = 'xdata-vel-popover';
    velPopoverHost.style.cssText = 'all:initial;position:fixed;left:0;top:0;z-index:2147483350;display:none;pointer-events:auto;';
    velPopoverShadow = velPopoverHost.attachShadow({ mode: 'open' });
    const st = document.createElement('style');
    st.textContent = VEL_POPOVER_CSS;
    velPopoverShadow.appendChild(st);
    velPopoverWrap = document.createElement('div');
    velPopoverWrap.className = 'xdata-vp-wrap';
    velPopoverShadow.appendChild(velPopoverWrap);
    velPopoverHost.addEventListener('mouseenter', () => {
      clearTimeout(velHideTimer);
    });
    velPopoverHost.addEventListener('mouseleave', () => {
      scheduleHideVelocityPopover(140);
    });
    document.body.appendChild(velPopoverHost);
    return velPopoverWrap;
  }

  function hideVelocityPopover(immediate) {
    clearTimeout(velHideTimer);
    if (!velPopoverHost) return;
    if (immediate) {
      velPopoverHost.style.display = 'none';
      velActiveBadge = null;
      velActivePayload = null;
    } else {
      scheduleHideVelocityPopover(140);
    }
  }

  function scheduleHideVelocityPopover(delayMs) {
    clearTimeout(velHideTimer);
    velHideTimer = setTimeout(() => {
      if (velPopoverHost) velPopoverHost.style.display = 'none';
      velActiveBadge = null;
      velActivePayload = null;
    }, Number.isFinite(delayMs) ? delayMs : 160);
  }

  function showVelocityPopover(badgeEl) {
    if (!badgeEl || !badgeEl.isConnected || !V || typeof V.renderVelocityPopover !== 'function') return;
    const payload = badgeMetaMap.get(badgeEl);
    if (!payload) return;
    clearTimeout(velHideTimer);
    const wrap = ensureVelocityPopover();
    if (!wrap || !velPopoverHost) return;
    const lang = settings ? V.resolveLang(settings.lang) : 'zh';
    const createdAt = Number((payload.insight && payload.insight.createdAt) || (payload.tweet && payload.tweet.createdAt)) || 0;
    const liveInsight = createdAt > 0
      ? Object.assign({}, payload.insight || {}, { ageMs: Math.max(0, Date.now() - createdAt) })
      : payload.insight;
    wrap.className = 'xdata-vp-wrap' + (isDark() ? ' dark' : '');
    wrap.innerHTML = V.renderVelocityPopover(payload.tweet, liveInsight, lang, currentTz());
    velActiveBadge = badgeEl;
    velActivePayload = payload;
    velPopoverHost.style.display = 'block';
    velPopoverHost.style.visibility = 'hidden';
    const rect = badgeEl.getBoundingClientRect();
    const card = wrap.firstElementChild;
    const cardW = (card && card.offsetWidth) || 274;
    const cardH = (card && card.offsetHeight) || 220;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = Math.round(rect.left + rect.width / 2 - cardW / 2);
    left = Math.max(8, Math.min(vw - cardW - 8, left));
    let top = Math.round(rect.bottom + 8);
    if (top + cardH > vh - 8 && rect.top - cardH - 8 >= 8) {
      top = Math.round(rect.top - cardH - 8);
    }
    velPopoverHost.style.left = `${left}px`;
    velPopoverHost.style.top = `${top}px`;
    velPopoverHost.style.visibility = 'visible';
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('pointerdown', (ev) => {
      if (!velPopoverHost || velPopoverHost.style.display === 'none') return;
      const t = ev.target;
      if (t === velPopoverHost || (t && t.closest && t.closest('[data-xdata-vel-badge]'))) return;
      hideVelocityPopover(true);
    }, true);
  }

  function resolveFeedMetricsForTarget(target, now) {
    let tid = String((target && target.linkInfo && target.linkInfo.id) || '').trim();
    let cached = tid ? feedMetricsCache.get(tid) : null;
    if (!cached && target && target.isQuoted && target.parentTweetId) {
      const pKey = String(target.parentTweetId);
      const parentMetrics = feedMetricsCache.get(pKey);
      const parentMeta = tweetMetaCache.get(pKey);
      const quotedId = String((parentMetrics && parentMetrics.quotedStatusId) || (parentMeta && parentMeta.quotedStatusId) || '').trim();
      if (quotedId) {
        tid = quotedId;
        cached = feedMetricsCache.get(quotedId) || null;
      }
    }
    const dom = R && typeof R.extractDomTweetMetrics === 'function' ? R.extractDomTweetMetrics(target, now) : null;
    if (cached && dom) {
      return Object.assign({}, cached, {
        views: Math.max(cached.views || 0, dom.views || 0),
        likes: Math.max(cached.likes || 0, dom.likes || 0),
        retweets: Math.max(cached.retweets || 0, dom.retweets || 0),
        replies: Math.max(cached.replies || 0, dom.replies || 0),
        bookmarks: Math.max(cached.bookmarks || 0, dom.bookmarks || 0),
      });
    }
    if (cached) return cached;
    if (dom) {
      const containerSrc = (!target || !target.isQuoted) && C && typeof C.extractTweetFromContainer === 'function'
        ? C.extractTweetFromContainer(target, acct)
        : null;
      return Object.assign({}, containerSrc || {}, dom);
    }
    return null;
  }

  function syncFeedVelocityBadges() {
    if (!document || !document.documentElement) return;
    document.documentElement.dataset.xdataTheme = isDark() ? 'dark' : 'light';
    if (!(settings && settings.feedVelocityBadge === true)) {
      document.querySelectorAll('[data-xdata-vel-badge]').forEach((el) => el.remove());
      hideVelocityPopover(true);
    }
  }

  function findOwnVelocityBadge(target) {
    if (!target) return null;
    if (target.insertParent && target.insertParent.children) {
      for (const ch of target.insertParent.children) {
        if (ch && ch.getAttribute && ch.getAttribute('data-xdata-vel-badge') === '1') return ch;
      }
    }
    if (target.headerRow && target.headerRow.querySelectorAll) {
      for (const b of target.headerRow.querySelectorAll('[data-xdata-vel-badge]')) {
        if (target.isQuoted) return b;
        if (!(C && typeof C.isInsideQuotedCard === 'function' && C.isInsideQuotedCard(b, target.tweetContainer))) {
          return b;
        }
      }
    }
    return null;
  }

  function injectFeedVelocityBadges(targets) {
    if (!document || !document.body || !R || typeof R.buildVelocityInsight !== 'function') return;
    if (!(settings && settings.feedVelocityBadge === true)) {
      document.querySelectorAll('[data-xdata-vel-badge]').forEach((el) => el.remove());
      hideVelocityPopover(true);
      return;
    }
    if (/^\/(i\/account_analytics|i\/jf\/|settings\/|messages)/.test(location.pathname)) return;
    ensureFeedVelStyle();
    document.documentElement.dataset.xdataTheme = isDark() ? 'dark' : 'light';
    const lang = settings ? V.resolveLang(settings.lang) : 'zh';
    const now = Date.now();
    for (const target of targets || []) {
      if (!target || !target.insertParent) continue;
      const metrics = resolveFeedMetricsForTarget(target, now);
      const existingBadge = findOwnVelocityBadge(target);
      if (!metrics || !metrics.views || !metrics.createdAt) {
        if (existingBadge) existingBadge.remove();
        continue;
      }
      const insight = R.buildVelocityInsight(metrics, now, lang);
      const velKey = `${insight.tier}|${insight.velocityLabel}|${lang}`;
      let badge = existingBadge;
      if (!badge) {
        badge = document.createElement('button');
        badge.type = 'button';
        badge.setAttribute('data-xdata-vel-badge', '1');
        badge.addEventListener('mouseenter', (ev) => {
          if (target.isQuoted) ev.stopPropagation();
          if (popupOn('popupVelocityHover')) showVelocityPopover(badge);
        });
        badge.addEventListener('mouseleave', () => scheduleHideVelocityPopover(180));
        badge.addEventListener('click', (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          if (velActiveBadge === badge && velPopoverHost && velPopoverHost.style.display === 'block') {
            hideVelocityPopover(true);
          } else {
            showVelocityPopover(badge);
          }
        });
        const writeBtn = target.insertParent.querySelector('[data-xdata-write-btn]');
        target.insertParent.insertBefore(badge, writeBtn || target.insertBefore || null);
      }
      badge.className = `xdata-vel-badge t-${insight.tier}`
        + (target.insertMode === 'prependRight' ? ' xdata-in-right' : '')
        + (target.isQuoted ? ' xdata-in-quoted' : '');
      badge.setAttribute('aria-label', `${insight.velocityLabel} · ${insight.score}/100`);
      if (badge.dataset.xdataVelKey !== velKey) {
        badge.dataset.xdataVelKey = velKey;
        badge.innerHTML = V.renderVelocityBadgeInner(insight);
      }
      badgeMetaMap.set(badge, { tweet: metrics, insight, target });
      if (velActiveBadge === badge && velPopoverHost && velPopoverHost.style.display === 'block') {
        velActivePayload = { tweet: metrics, insight, target };
      }
    }
  }

  /* ---------- 信息流推文旁「帮我写稿 / 帮我评价」小精灵入口 ---------- */
  const FEED_BTN_STYLE_ID = 'xdata-feed-btn-style';
  const FEED_BTN_CSS = `
    .xdata-feed-write-btn {
      position: relative; z-index: 1;
      margin-left: auto; margin-right: 6px; flex: 0 0 auto; align-self: center;
      display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 5px;
      border-radius: 999px; border: 0;
      background: transparent; color: #536471;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", sans-serif;
      font-size: 12px; font-weight: 700; line-height: 1; white-space: nowrap;
      cursor: pointer; box-sizing: border-box;
      transition: background-color .15s ease, color .15s ease, transform .1s ease;
    }
    .xdata-feed-write-btn.xdata-in-right { margin-left: auto; margin-right: 6px; }
    .xdata-feed-write-btn.xdata-inline-reply { margin-left: auto; margin-right: 8px; height: 32px; padding: 0 8px; font-size: 13px; }
    .xdata-feed-write-btn:hover { background: rgba(29,155,240,.10); color: #1d9bf0; }
    .xdata-feed-write-btn:active { transform: scale(.96); }
    .xdata-feed-mascot { display: block; flex: none; width: 22px; height: 20px; }
    html[data-xdata-theme="dark"] .xdata-feed-write-btn {
      background: transparent; border: 0; color: #8b98a5;
    }
    html[data-xdata-theme="dark"] .xdata-feed-write-btn:hover {
      background: rgba(29,155,240,.14); color: #5bc0ff;
    }
  `;

  function feedBtnCopy(isReply) {
    return isReply
      ? {
          mode: 'reply',
          lbl: V.L('帮我评价', 'Reply'),
          aria: V.L('用蓝V小精灵帮我评价', 'Reply with xdata Copilot'),
        }
      : {
          mode: 'post',
          lbl: V.L('帮我写稿', 'Draft'),
          aria: V.L('用蓝V小精灵帮我写稿', 'Draft with xdata Copilot'),
        };
  }

  function ensureFeedBtnStyle() {
    if (!document || document.getElementById(FEED_BTN_STYLE_ID)) return;
    const parent = document.head || document.documentElement;
    if (!parent) return;
    const st = document.createElement('style');
    st.id = FEED_BTN_STYLE_ID;
    st.textContent = FEED_BTN_CSS;
    parent.appendChild(st);
  }

  function applyFeedBtnCopy(btn, isReply) {
    const copy = feedBtnCopy(isReply);
    if (btn.dataset.xdataMode !== copy.mode) btn.dataset.xdataMode = copy.mode;
    const span = btn.querySelector('span');
    if (span && span.textContent !== copy.lbl) span.textContent = copy.lbl;
    if (btn.getAttribute('aria-label') !== copy.aria) btn.setAttribute('aria-label', copy.aria);
  }

  function syncFeedWriteButtons() {
    if (!document || !document.documentElement) return;
    document.documentElement.dataset.xdataTheme = isDark() ? 'dark' : 'light';
    if (!(settings && settings.copilotFeedBtn === true)) {
      document.querySelectorAll('[data-xdata-write-btn]').forEach((btn) => btn.remove());
      return;
    }
    if (settings) V.setLang(V.resolveLang(settings.lang));
    document.querySelectorAll('[data-xdata-write-btn]').forEach((btn) => {
      applyFeedBtnCopy(btn, btn.dataset.xdataMode === 'reply');
    });
  }

  function injectTweetWriteButtons(preTargets, preGetStyle) {
    if (!document || !document.body || !C || typeof C.findFeedTweetTargets !== 'function') return;
    if (!(settings && settings.copilotFeedBtn === true)) {
      document.querySelectorAll('[data-xdata-write-btn]').forEach((btn) => btn.remove());
      return;
    }
    if (/^\/(i\/account_analytics|i\/jf\/|settings\/|messages)/.test(location.pathname)) return;
    ensureFeedBtnStyle();
    document.documentElement.dataset.xdataTheme = isDark() ? 'dark' : 'light';
    if (settings) V.setLang(V.resolveLang(settings.lang));
    const getStyle = preGetStyle || (typeof window.getComputedStyle === 'function' ? window.getComputedStyle : null);
    const targets = preTargets || C.findFeedTweetTargets(document, getStyle, { pathname: location.pathname });
    for (const target of targets) {
      const existingBtn = (target.headerRow && target.headerRow.querySelector('[data-xdata-write-btn]'))
        || (target.tweetContainer && target.tweetContainer.querySelector('[data-xdata-write-btn]'));
      if (existingBtn) {
        applyFeedBtnCopy(existingBtn, Boolean(target.isReply));
        continue;
      }
      const copy = feedBtnCopy(Boolean(target.isReply));
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'xdata-feed-write-btn' + (target.insertMode === 'prependRight' ? ' xdata-in-right' : '');
      btn.setAttribute('data-xdata-write-btn', '1');
      btn.dataset.xdataMode = copy.mode;
      btn.setAttribute('aria-label', copy.aria);
      btn.innerHTML = `${V.MASCOT_MINI_SVG || ''}<span>${V.esc(copy.lbl)}</span>`;
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const src = C.extractTweetFromContainer(target, acct);
        if (!src) return;
        const isReply = btn.dataset.xdataMode === 'reply';
        if (isReply) {
          src.isReply = true;
          if (typeof C.extractThreadContextFromTargets === 'function') {
            src.threadContext = C.extractThreadContextFromTargets(target, targets, acct, { pathname: location.pathname });
          }
        }
        const tpl = isReply
          ? (settings && settings.copilotReplyTemplate)
          : (settings && settings.copilotTemplate);
        openCopilotForSource(src, tpl, {
          mode: isReply ? 'reply' : 'post',
          replyTargetEl: target.tweetContainer,
        });
      });
      target.insertParent.insertBefore(btn, target.insertBefore || null);
    }
    injectInlineReplyButtons(targets, getStyle);
  }

  function injectInlineReplyButtons(feedTargets, getStyle) {
    if (!document || !document.body || !C || typeof C.findInlineReplyComposerTargets !== 'function') return;
    const inlineTargets = C.findInlineReplyComposerTargets(document, getStyle, { pathname: location.pathname });
    for (const it of inlineTargets) {
      const existing = it.composerContainer.querySelector('[data-xdata-inline-reply-btn]');
      if (existing) {
        applyFeedBtnCopy(existing, true);
        if (existing.parentElement !== it.insertParent || existing.nextSibling !== it.insertBefore) {
          it.insertParent.insertBefore(existing, it.insertBefore || null);
        }
        continue;
      }
      const copy = feedBtnCopy(true);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'xdata-feed-write-btn xdata-inline-reply';
      btn.setAttribute('data-xdata-write-btn', '1');
      btn.setAttribute('data-xdata-inline-reply-btn', '1');
      btn.dataset.xdataMode = copy.mode;
      btn.setAttribute('aria-label', copy.aria);
      btn.innerHTML = `${V.MASCOT_MINI_SVG || ''}<span>${V.esc(copy.lbl)}</span>`;
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const latestTargets = (typeof C.findFeedTweetTargets === 'function')
          ? C.findFeedTweetTargets(document, getStyle, { pathname: location.pathname })
          : feedTargets;
        const focal = (latestTargets || []).find((t) => t.linkInfo && t.linkInfo.id === it.detailId) || null;
        const src = (focal && C.extractTweetFromContainer(focal, acct)) || {
          id: it.detailId,
          url: `https://x.com/${it.detailAuthor}/status/${it.detailId}`,
          authorHandle: it.detailAuthor,
          authorName: it.detailAuthor,
          text: '',
          sourceType: 'timeline',
          isReply: true,
          replyToHandles: [],
        };
        src.isReply = true;
        if (focal && typeof C.extractThreadContextFromTargets === 'function') {
          src.threadContext = C.extractThreadContextFromTargets(focal, latestTargets, acct, { pathname: location.pathname });
        }
        openCopilotForSource(src, settings && settings.copilotReplyTemplate, {
          mode: 'reply',
          replyTargetEl: focal ? focal.tweetContainer : null,
          inlineComposerEl: it.composerContainer,
        });
      });
      it.insertParent.insertBefore(btn, it.insertBefore || null);
    }
  }

  let timelineScanRaf = 0;
  let timelineObserver = null;
  function injectFeedDecorations() {
    if (!document || !document.body || !C || typeof C.findFeedTweetTargets !== 'function') return;
    const needWrite = Boolean(settings && settings.copilotFeedBtn === true);
    const needVel = Boolean(settings && settings.feedVelocityBadge === true);
    if (!needWrite) document.querySelectorAll('[data-xdata-write-btn]').forEach((btn) => btn.remove());
    if (!needVel) {
      document.querySelectorAll('[data-xdata-vel-badge]').forEach((el) => el.remove());
      hideVelocityPopover(true);
    }
    if (!needWrite && !needVel) return;
    if (/^\/(i\/account_analytics|i\/jf\/|settings\/|messages)/.test(location.pathname)) return;
    const getStyle = typeof window.getComputedStyle === 'function' ? window.getComputedStyle : null;
    const targets = C.findFeedTweetTargets(document, getStyle, { pathname: location.pathname });
    if (needVel) {
      const quotedTargets = typeof C.findQuotedTweetTargets === 'function'
        ? C.findQuotedTweetTargets(document, getStyle, targets)
        : [];
      injectFeedVelocityBadges(quotedTargets.length ? targets.concat(quotedTargets) : targets);
    }
    if (needWrite) injectTweetWriteButtons(targets, getStyle);
  }
  function scheduleTimelineScan() {
    if (timelineScanRaf) return;
    timelineScanRaf = requestAnimationFrame(() => {
      timelineScanRaf = 0;
      injectFeedDecorations();
    });
  }
  function startTimelineObserver() {
    if (timelineObserver || !document.documentElement) return;
    injectFeedDecorations();
    timelineObserver = new MutationObserver(() => {
      scheduleTimelineScan();
    });
    timelineObserver.observe(document.documentElement, { childList: true, subtree: true });
  }

  (async () => {
    logEvent('info', 'boot', { path: location.pathname });
    chrome.storage.local.remove('xguruProToken').catch(() => {}); // 清理旧版 Pro 凭证
    const [s, cachedHandle] = await Promise.all([S.loadSettings(), S.loadLastHandle()]);
    settings = s;
    ui.collapsed = !!settings.collapsed;
    if (settings.embedSidebar !== false) startMountObserver();
    const detected = detectHandle();
    if (detected) await setHandle(detected, false);
    else if (cachedHandle) await setHandle(cachedHandle, true);
    watchOcrPage();
    watchAnalyticsPaywall();
    startTimelineObserver();
  })();
})();
