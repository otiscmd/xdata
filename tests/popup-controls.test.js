const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const V = require('../src/content/view.js');
const S = require('../src/core/store.js');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const AUTO_POPUPS = ['popupVelocityHover', 'copilotAutoPeek', 'replyGuardAutoPeek'];

async function withStorage(mem, fn) {
  const prev = global.chrome;
  global.chrome = { storage: { local: {
    async get(k) { return { [k]: mem[k] }; },
    async set(o) { Object.assign(mem, o); },
  } } };
  try { return await fn(); } finally { global.chrome = prev; }
}

test('自动弹窗默认全部关闭，且「弹窗控制」中每种弹窗恰有一个开关（中英文）', () => {
  for (const k of AUTO_POPUPS) assert.equal(S.DEFAULT_SETTINGS[k], false, k);
  assert.equal(S.DEFAULT_SETTINGS.popupHoverTips, false);
  const acct = S.emptyAccount('tester');
  for (const lang of ['zh', 'en']) {
    const m = V.buildModel(acct, Object.assign({}, S.DEFAULT_SETTINGS, { lang }), Date.now());
    const html = V.render(m, { showSettings: true, settingsTab: 'popups' });
    assert.ok(html.includes('class="set-pane" data-set-pane="popups"'));
    const pane = html.slice(html.indexOf('data-set-pane="popups"'));
    for (const k of AUTO_POPUPS.concat('popupHoverTips')) {
      assert.equal(html.split(`data-set-bool="${k}"`).length, 2, `${k} 开关应唯一`);
      assert.equal(pane.includes(`data-set-bool="${k}" checked`), false, k);
    }
    if (lang === 'en') assert.ok(!/[\u4e00-\u9fa5]/.test(html.replace(/简体中文/g, '')));
  }
});

test('每个弹窗开关都在 main.js 中真正生效', () => {
  const main = read('src/content/main.js');
  for (const k of ['popupVelocityHover', 'popupHoverTips']) {
    assert.ok(main.includes(`popupOn('${k}')`), k);
  }
});

test('旧设置升级：自动弹窗重置一次、Pro 字段清除，之后保留用户选择', async () => {
  const mem = { settings: { lang: 'en', aiProvider: 'xguru-pro', proActive: true, proEmail: 'x', copilotAutoPeek: true, replyGuardAutoPeek: true } };
  await withStorage(mem, async () => {
    const s = await S.loadSettings();
    assert.equal(s.lang, 'en');
    assert.equal(s.aiProvider, 'x-grok');
    assert.equal(s.copilotAutoPeek, false);
    assert.equal(s.replyGuardAutoPeek, false);
    assert.ok(!('proActive' in s) && !('proEmail' in s));
    await S.saveSettings({ copilotAutoPeek: true, popupVelocityHover: true });
    const again = await S.loadSettings();
    assert.equal(again.copilotAutoPeek, true);
    assert.equal(again.popupVelocityHover, true);
    assert.equal(again.replyGuardAutoPeek, false);
  });
});

test('Pro 与 xguru.org 已彻底移除', () => {
  const files = ['manifest.json', 'src/background.js', 'src/content/main.js', 'src/content/view.js', 'src/content/styles.js', 'src/core/ai-brain.js'];
  for (const f of files) {
    assert.ok(!/xguru\.org|xguru:pro-|pro-panel|proActive|runProCloud|officialPack/.test(read(f)), f);
  }
  const acct = S.emptyAccount('tester');
  const m = V.buildModel(acct, Object.assign({}, S.DEFAULT_SETTINGS, { lang: 'zh' }), Date.now());
  for (const ui of [{}, { showSettings: true, settingsTab: 'spirit' }]) {
    assert.ok(!/\bPro\b|官方精选/.test(V.render(m, ui)));
  }
});

test('AI 引擎仅剩 X Grok 与自定义 API', () => {
  assert.deepEqual(Object.keys(V.AI_ENGINE_SPIRITS), ['grok', 'custom']);
  const m = V.buildModel(S.emptyAccount('tester'), Object.assign({}, S.DEFAULT_SETTINGS, { lang: 'zh', aiProvider: 'openai-compatible' }), Date.now());
  const html = V.render(m, { showSettings: true, settingsTab: 'spirit' });
  assert.equal(html.split('class="ai-engine-card').length - 1, 2);
  assert.ok(html.includes('class="ai-engine-card on" data-act="set-choice" data-v="openai-compatible"'));
});

test('热点与对标只由用户手动刷新，定时任务仅同步看板数据', () => {
  const main = read('src/content/main.js');
  assert.ok(!/checkRadarAutoSync|checkBenchmarkAutoSync/.test(main));
  assert.equal(main.split('triggerRadarSync()').length - 1, 2, '仅声明与「刷新热点」点击各一处');
  const timer = main.slice(main.lastIndexOf('setInterval(() => {'), main.indexOf("window.addEventListener('keydown'"));
  assert.ok(timer.includes('checkAutoSync()'));
  assert.ok(!/adar|enchmark/.test(timer));
});

test('品牌已统一为 xdata，源码与界面不含原名称或原商店链接', () => {
  const walk = (d) => fs.readdirSync(path.join(root, d), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
  for (const f of walk('src').concat(walk('_locales'), 'manifest.json')) {
    const src = read(f)
      .replace(/xguruProToken|xguruAiKey|'xguru-pro'/g, ''); // 仅用于兼容旧数据
    assert.ok(!/xguru|蓝 ?V ?大神|chromewebstore/i.test(src), f);
  }
  V.setLang('en');
  assert.equal(V.brandName(), 'xdata');
  V.setLang('zh');
  assert.equal(V.brandName(), 'xdata');
});

test('改名后仍能读取旧的 API Key', async () => {
  await withStorage({ xguruAiKey: 'sk-old' }, async () => assert.equal(await S.loadAiKey(), 'sk-old'));
  await withStorage({ xguruAiKey: 'sk-old', xdataAiKey: '' }, async () => assert.equal(await S.loadAiKey(), ''));
});

test('「爆款公式解读」卡片及其 AI 调用已移除，爆款榜单保留', () => {
  for (const f of ['src/content/main.js', 'src/content/view.js', 'src/core/copilot.js', 'src/core/store.js']) {
    assert.ok(!/TopFormula|topFormula|refresh-formula|formula-topic|爆款公式解读/.test(read(f)), f);
  }
  const now = Date.now();
  const acct = S.emptyAccount('tester');
  acct.posts = [1, 2, 3, 4].map((i) => ({ id: String(i), kind: 'post', text: `示例帖子 ${i}`, media: 'image', impressions: 50000 / i, engagements: 900, likes: 1, bookmarks: 1, createdAt: now - i * 3600000 }));
  acct.updated = { overview: now, content: now, ocr: now, syncAttempt: now };
  acct.ocr = { status: 'enrolled', total: 10, payouts: [], progress: [] };
  acct.topFormula = { 'post:30:impressions:zh': { bullets: ['旧缓存'], topics: ['旧选题'] } };
  const html = V.render(V.buildModel(acct, Object.assign({}, S.DEFAULT_SETTINGS, { lang: 'zh' }), now), { collapsed: false });
  assert.ok(html.includes('示例帖子 1') && html.includes('示例帖子 4'));
  assert.ok(!/class="insight|旧缓存|旧选题/.test(html));
});

test('对标模块已整体移除，旧设置与旧对标数据会被清掉', async () => {
  assert.ok(!fs.existsSync(path.join(__dirname, '..', 'src', 'core', 'benchmarks.js')));
  assert.ok(!read('manifest.json').includes('benchmarks.js'));
  assert.ok(!/bm-fetch|syncBenchmarkBatch|fetchBenchmarkOne|renderBenchmarksTab|renderVoicePicker|copilot-voice|rg-voice/.test(read('src/content/main.js') + read('src/content/view.js') + read('src/page/net-tap.js')));
  for (const k of ['bmTrack', 'bmRange', 'bmSort', 'copilotVoiceHandle', 'replyGuardVoiceHandle']) assert.ok(!(k in S.DEFAULT_SETTINGS), k);
  await withStorage({ settings: { panelTab: 'benchmarks', bmTrack: 'indie', copilotVoiceHandle: 'alice' }, 'acct:tester': { handle: 'tester', benchmarks: { list: [{ handle: 'alice' }] } } }, async () => {
    const s = await S.loadSettings();
    assert.equal(s.panelTab, 'me');
    assert.ok(!('bmTrack' in s) && !('copilotVoiceHandle' in s));
    const a = await S.load('tester');
    assert.ok(!('benchmarks' in a));
  });
  const now = Date.now();
  const acct = S.emptyAccount('tester');
  assert.ok(!('benchmarks' in acct));
  const html = V.render(V.buildModel(acct, Object.assign({}, S.DEFAULT_SETTINGS, { lang: 'zh', panelTab: 'radar' }), now), {});
  assert.ok(html.includes('data-v="radar"') && !html.includes('data-v="benchmarks"') && !html.includes('对标'));
});

test('新手引导弹窗、高亮引导与同步完成弹窗已移除，只保留面板内引导', async () => {
  const main = read('src/content/main.js');
  const view = read('src/content/view.js');
  for (const k of ['popupOnboard', 'popupSpotlight', 'popupCelebrate']) {
    assert.ok(!(k in S.DEFAULT_SETTINGS), k);
    assert.ok(!main.includes(k) && !view.includes(k), k);
  }
  assert.ok(!/Spotlight|celebrateModal|onboardModal|renderCelebrateModal|renderOnboardingModal/.test(main + view));
  assert.ok(!/\.spot-|\.celeb-|\.ob-modal/.test(read('src/content/styles.js')));
  await withStorage({ settings: { popupOnboard: true, popupSpotlight: true, popupCelebrate: true } }, async () => {
    const s = await S.loadSettings();
    for (const k of ['popupOnboard', 'popupSpotlight', 'popupCelebrate']) assert.ok(!(k in s), k);
  });
  const html = V.render(V.buildModel(S.emptyAccount('tester'), Object.assign({}, S.DEFAULT_SETTINGS, { lang: 'zh' }), Date.now()), { collapsed: false });
  assert.ok(html.includes('data-onboard-target="step1"'));
});

test('除自动同步外的开关默认全部关闭；旧版本升级时重置一次，之后保留用户选择', async () => {
  const OFF = ['popupVelocityHover', 'popupHoverTips', 'copilotAutoPeek', 'copilotFeedBtn', 'feedVelocityBadge', 'replyGuardAutoPeek'];
  for (const k of OFF) assert.equal(S.DEFAULT_SETTINGS[k], false, k);
  assert.equal(S.DEFAULT_SETTINGS.autoSync, true);
  const mem = { settings: { popupPrefsV: 1, autoSync: true, popupHoverTips: true, copilotFeedBtn: true, feedVelocityBadge: true } };
  await withStorage(mem, async () => {
    const s = await S.loadSettings();
    for (const k of OFF) assert.equal(s[k], false, k);
    assert.equal(s.autoSync, true);
    await S.saveSettings({ feedVelocityBadge: true, autoSync: false });
    const again = await S.loadSettings();
    assert.equal(again.feedVelocityBadge, true);
    assert.equal(again.autoSync, false);
    assert.equal(again.copilotFeedBtn, false);
  });
});

test('关掉的开关不会被自动重新打开：缺省/旧值都按关闭处理，免打扰期间关掉就是彻底关闭', async () => {
  const C = require('../src/core/copilot.js');
  const RG = require('../src/core/reply-guard.js');
  const main = read('src/content/main.js');
  // 自动弹出只认明确的 true
  for (const v of [undefined, null, false, 'true', 1]) {
    assert.equal(C.shouldAutoPeek({ acct: S.emptyAccount('t'), radar: { items: [] }, settings: { copilotAutoPeek: v }, now: Date.now() }), null, String(v));
    assert.equal(RG.shouldAutoPeekReplies({ acct: S.emptyAccount('t'), candidates: [1], settings: { replyGuardAutoPeek: v }, now: Date.now() }), false, String(v));
  }
  assert.ok(!/(copilotFeedBtn|feedVelocityBadge|AutoPeek)\s*!==\s*false/.test(main + read('src/content/view.js')));
  // 设置页保存：开关是什么就存什么，不会因为免打扰而保留开启
  assert.ok(main.includes('patch.copilotAutoPeek = !!cb.checked;'));
  assert.ok(main.includes('patch.replyGuardAutoPeek = !!cb.checked;'));
  // 代码里没有任何地方把开关写成 true（只能来自设置页用户勾选）
  for (const k of ['copilotAutoPeek', 'replyGuardAutoPeek', 'copilotFeedBtn', 'feedVelocityBadge', 'popupHoverTips', 'popupVelocityHover', 'autoSync']) {
    assert.ok(!new RegExp(`saveSettings\\(\\{[^}]*${k}:\\s*true`).test(main), k);
  }
  // 已保存的关闭值：重复加载、保存其他设置后仍为关闭
  const off = { popupPrefsV: 2, autoSync: false, popupHoverTips: false, popupVelocityHover: false, copilotAutoPeek: false, copilotFeedBtn: false, feedVelocityBadge: false, replyGuardAutoPeek: false };
  await withStorage({ settings: Object.assign({}, off) }, async () => {
    await S.loadSettings();
    await S.saveSettings({ lang: 'en', panelTab: 'radar', collapsed: true });
    const s = await S.loadSettings();
    for (const k of Object.keys(off)) if (k !== 'popupPrefsV') assert.equal(s[k], false, k);
  });
});

test('热点只在点「刷新热点」时更新：刷新看板数据、X 页面自己加载的时间线都不写入热点池', () => {
  const main = read('src/content/main.js');
  const i = main.indexOf('async function ingestTimeline(msg)');
  const body = main.slice(i, main.indexOf('\n  }\n', i));
  assert.ok(body.includes("const fromRadarRefresh = Boolean(activeRadarSync && msg.fromReplay && (msg.op === 'HomeTimeline' || msg.op === 'HomeLatestTimeline'));"));
  assert.ok(body.includes('if (tweets.length && fromRadarRefresh) S.mergeRadarData(a, tweets, now);'));
  assert.equal((main.match(/S\.mergeRadarData\(/g) || []).length, 1);
  // 「刷新数据」的同步流程不碰热点
  const t = main.indexOf('async function triggerSync(reason)');
  const syncBody = main.slice(t, main.indexOf('\n  }\n', t));
  assert.ok(!/radar/i.test(syncBody));
  // 热点页文案不再提示“刷首页自动捕获”
  const view = read('src/content/view.js');
  assert.ok(!view.includes('浏览主页或点刷新') && !view.includes('刷一下 X 首页时间线'));
});
