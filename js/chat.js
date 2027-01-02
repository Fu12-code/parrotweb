/**
 * ============================================
 * chat.js - 聊天页面逻辑（自建后端，IM 布局）
 * ============================================
 *
 * 布局：
 *   左侧窄导航栏（.nav-rail）= 头像/金币 + 7 个 Tab
 *   右侧主区域（#pageMain）= 按 activeTab 切换 7 种视图
 *
 * Tab：
 *   - all（总群）：聊天列表 + 消息区；支持文字、图片、视频、语音/音频、
 *     B站嵌入、≤1MB 文件（HTML/Markdown 直接渲染）、红包、转账与转金币
 *   - users（用户）：所有成员的卡片网格
 *   - tickets（工单）：聊天风格的工单视图，可附带 1 张图片（自己可提交，其他人可看）
 *   - settings（设置）：改名/密码/头像/背景/系统通知/站内消息/红包领取者显示/自定义样式入口
 *   - profile（我的）：个人信息卡 + 按账号存云端的链接夹（支持聊天气泡一键存入）
 *   - transfer（文件）：文件互传视图（5 通道，≤20MB）
 *   - tasks（任务）：服务端权威判定的成就任务，完成后解锁限定头像框
 *
 * 消息渲染与发送：
 *   - 普通文本走 parseRichContent（@关联 / #悄悄话 / 自动链接）；
 *     Markdown 与 HTML 仅用于历史消息和文件预览，发送端不提供 MD/富文本入口
 *   - 违禁词不在前端替换成诗句：原文提交服务端，命中即拦截并按服务器时间禁言 5 分钟
 *   - 站内同源链接在当前页打开（保留 sessionStorage 登录态），外站链接新标签打开
 *
 * 轮询策略（自建服务器，每 2 秒一轮）：
 *   - 当前 Tab 内容 + 总群预览 + 心跳：每轮刷新
 *   - 用户列表 / @提醒：每 3 轮刷新一次
 *   - 任务进度：每 4 轮刷新一次
 *   - 标签页切到后台时暂停 UI 刷新，但站内新消息弹窗检测照常运行
 */

/**
 * 兼容兜底：frameStyleSpec 定义在 common.js，
 * 若用户浏览器缓存了旧版 common.js（没有该函数），chat.js 直接调用会抛
 * ReferenceError，导致整个聊天页崩掉（表现为「云端连接失败: frameStyleSpec is not defined」）。
 * 这里检测到缺失就降级成单色描边——旧缓存也能正常聊天，只是少了新样式。
 * 根本解决靠部署脚本给静态资源加版本号（缓存破坏），让浏览器强制重新下载。
 */
function frameStyleSpecSafe(custom) {
  if (typeof frameStyleSpec === 'function') return frameStyleSpec(custom);
  const c = custom || {};
  const color = c.color || '#e6a23c';
  let glow = 'rgba(230,162,60,.55)';
  try { if (typeof hexToRgba === 'function') glow = hexToRgba(color, 0.6); } catch (e) { /* 忽略 */ }
  return { cls: 'cfx-solid', style: '--cfx-color:' + color + ';--cfx-glow:' + glow + ';' };
}

// ========== 统一线性 SVG 图标（导航 + 设置页共用一份，颜色跟随 currentColor） ==========
// 生成 24x24 描边图标；不依赖外链字体或系统 emoji 字形，Win10 / 手机显示一致
const _svgIcon = (paths) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ` +
  `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;

const ICONS = {
  // 左侧导航
  chat: _svgIcon('<path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5z"/>'),
  users: _svgIcon('<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>'),
  tickets: _svgIcon('<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/>'),
  settings: _svgIcon('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'),
  profile: _svgIcon('<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>'),
  transfer: _svgIcon('<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>'),
  shop: _svgIcon('<path d="M3 9l1.5-5h15L21 9"/><path d="M3 9h18v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9z"/><path d="M9 21v-7h6v7"/>'),
  tasks: _svgIcon('<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>'),
  forum: _svgIcon('<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/><line x1="8" y1="7" x2="16" y2="7"/><line x1="8" y1="11" x2="14" y2="11"/>'),
  admin: _svgIcon('<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>'),

  // 设置页卡片
  rename: _svgIcon('<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>'),
  password: _svgIcon('<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>'),
  avatar: _svgIcon('<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>'),
  background: _svgIcon('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/>'),
  notify: _svgIcon('<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>'),
  insite: _svgIcon('<path d="M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/><polyline points="22 6 12 13 2 6"/>'),
  gift: _svgIcon('<polyline points="20 12 20 22 4 22 4 12"/><rect x="2" y="7" width="20" height="5"/><line x1="12" y1="22" x2="12" y2="7"/><path d="M12 7H7.5a2.5 2.5 0 0 1 0-5C11 2 12 7 12 7z"/><path d="M12 7h4.5a2.5 2.5 0 0 0 0-5C13 2 12 7 12 7z"/>'),
  css: _svgIcon('<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>'),
};

// 全局状态
let currentUser = null;       // 当前登录用户
let usersCache = [];          // 所有用户
let activeTab = 'all';        // 当前左侧 Tab
let activeChatId = null;      // 总群 Tab 内选中的聊天
let activeMessages = [];      // 总群当前聊天消息
let lastByChat = {};          // 各聊天最后一条消息
let pollTimer = null;
let tickCount = 0;
let lastMutedState = false;
let mentionChats = new Set();  // @红点的聊天
let forceScrollNext = false;
let notifyEnabled = false;     // 系统通知开关
let showRpTakers = true;       // 红包领取者列表显示开关（默认开启）
let inSiteNotifyEnabled = true; // 站内消息弹窗开关（默认开启，独立于系统通知）
let lastNotifiedMsgId = null;  // 上次已通知的总群最新消息 id（用于去重）
let inSiteKnownMsgIds = new Set(); // 站内弹窗已见过的消息 id（去重）
let inSiteInit = false;        // 首次轮询只记录历史消息，不弹窗
let myGroups = [];             // 我加入的群聊列表
let groupMembersCache = {};    // 群成员数缓存 groupId -> count
let signingIn = false;         // 签到进行中标志，防连点 + 防金币被轮询覆盖
let customFramesList = [];     // 管理员自定义上架的框列表缓存
let framePrices = {};          // 每个头像框的单独价格（id -> 金币，-1 表示不可购买）
let lastStockPrice = 0;        // 最新股价缓存（悬停信息卡用，renderStockPanel 里更新）

// 性能缓存
let usersById = new Map();
let usernamesSet = new Set();
let lastUsersGridSig = '';     // 用户列表网格签名
let lastTicketsSig = '';       // 工单列表签名
let ticketsCache = [];         // 工单列表缓存（撤回时取回原内容用）
let ticketImageUrl = '';       // 工单待提交的配图 URL（空表示没附图）
let lastChatListSig = '';      // 会话列表签名（总群+群聊+私聊）
let usersSubTab = 'list';      // 用户 Tab 子标签：'list' 成员列表 / 'memorial' 留念册
let memorialsCache = [];       // 留念册缓存
let lastMemorialsSig = '';     // 留念册渲染签名
let memorialImageUrl = '';     // 留念册待提交配图 URL
// 论坛状态：分类筛选、当前打开的帖子、评论回复目标与渲染签名
const FORUM_CATEGORIES = [
  { key: 'general', label: '综合讨论' },
  { key: 'tech', label: '技术分享' },
  { key: 'study', label: '学习交流' },
  { key: 'fun', label: '灌水闲聊' },
  { key: 'suggest', label: '建议反馈' },
];
let forumCategory = 'all';     // 'all' 或某个分类 key
let forumOpenPostId = '';      // 空 = 帖子列表，非空 = 帖子详情
let forumReplyTo = null;       // { id, name } 当前回复的评论
let lastForumSig = '';         // 渲染签名：数据没变就不重建 DOM，避免打断输入
let forumDraft = { category: 'general', format: 'markdown', title: '', content: '', comment: '' };

// 路由状态（hash 路由：刷新/分享/后退都能回到对应 Tab、会话或帖子）
let routeApplying = false;      // 正在按 URL 回放路由：期间不往历史里写新 hash，防止死循环
let routerReady = false;        // 首屏路由是否已应用
const ROUTABLE_TABS = ['tickets', 'settings', 'profile', 'transfer', 'tasks', 'shop'];

/** 根据最新 usersCache 重建性能缓存 */
function rebuildUserCaches() {
  usersById = new Map(usersCache.map(u => [u.id, u]));
  usernamesSet = new Set(usersCache.map(u => u.username));
}

/** 刷新自定义框缓存：从云端拉一次，供头像框/消息框渲染查颜色 */
async function refreshCustomFrames() {
  try {
    customFramesList = await CloudDB.getCustomFrames();
  } catch (e) {
    customFramesList = [];
  }
}

/** 刷新头像框价格表（进商店时调用，管理员改价后无需重登） */
async function refreshFramePrices() {
  try {
    framePrices = await CloudDB.getFramePrices();
  } catch (e) {
    framePrices = {};
  }
}

/** 查头像框价格：未设置用默认价，-1 = 不可购买，0 = 免费 */
function framePriceOf(id) {
  return Object.prototype.hasOwnProperty.call(framePrices, id) ? framePrices[id] : FRAME_PRICE;
}

/** 按 id 查自定义框（找不到返回 null） */
function findCustomFrame(id) {
  return customFramesList.find(f => f.id === id) || null;
}

document.addEventListener('DOMContentLoaded', boot);

async function boot() {
  if (!cloudConfigured()) {
    showCloudConfigError();
    return;
  }

  currentUser = getCachedUser();
  if (!currentUser) {
    window.location.href = 'index.html';
    return;
  }

  // 读系统通知开关、站内消息开关 & 红包领取者显示开关
  loadNotifySetting();
  loadInSiteNotifySetting();
  loadRpTakersSetting();

  // 读自定义 CSS 皮肤（仅网页版）
  loadCustomCss();

  // ===== 首屏优化：先用缓存的 currentUser 立即渲染骨架，不阻塞等网络 =====
  // 头像/用户名/金币/导航栏/Tab 都只读 sessionStorage 缓存，同步就能画出来，
  // 用户一打开页面立刻看到完整界面，不用干等云端请求返回。

  // 顶部/侧栏固定 UI 渲染（同步，不依赖网络）
  renderHeaderIdentity();
  renderCoins();

  // 初始化 Tab 路由 + 弹窗类（同步，纯绑事件/建 DOM）
  initNavTabs();
  initBroadcast();
  initBackgroundSettings();
  initAvatarSettings();
  initSignIn();
  initUsernameModal();
  initPasswordModal();
  initBioModal();
  initCreateGroupModal();
  initCssModal();

  initPolling();
  initDelegatedEvents();
  initForumFrameHeightSync();
  initImageViewer();
  initPkTips();

  // 按 URL hash 进入对应路由（#/chat、#/forum/<id> 等）；无 hash 默认总群
  await initRouter();

  // 处理 URL 邀请码（点邀请链接打开时自动加入群聊）
  handleInviteFromUrl().catch(() => {});

  // ===== 网络数据后台异步加载，不阻塞首屏 =====
  // 先拉自定义框缓存（修复：之前只在进商店时加载，导致刷新后头像框/消息框消失），
  // 拉完再刷新用户列表，保证渲染消息/头像时 customFramesList 已就绪。
  refreshCustomFrames().catch(() => {}).finally(() => {
    refreshUsers().then(() => {
      // 用户列表拉到后，总群标题的「人数」、头像颜色等会更新
      CloudDB.updateHeartbeat(currentUser.id).catch(() => {});
    }).catch(err => {
      showToast('云端连接失败：' + err.message);
    });
  });

  refreshMentions().catch(() => {});
}

// ========== Hash 路由（刷新 / 分享 / 前进后退都能还原页面） ==========
//
// 路由表（chat.html 后接 hash）：
//   #/chat/all            群聊 Tab · 总群
//   #/chat/<chatId>       群聊 Tab · 指定群聊 / 私聊（grp_xxx、dm_xxx）
//   #/users               用户 Tab · 成员列表
//   #/users/memorial      用户 Tab · 留念册
//   #/tickets             工单
//   #/forum               论坛 · 帖子列表
//   #/forum/<postId>      论坛 · 帖子详情
//   #/settings / #/profile / #/transfer / #/tasks / #/shop
// 说明：用 history.pushState 写 hash（不会触发 hashchange，避免回调自己），
//       浏览器前进/后退走 popstate + hashchange，手动改 hash 也能识别。

/** 根据当前页面状态生成规范 hash */
function buildRouteFromState() {
  if (activeTab === 'all') {
    return '#/chat/' + encodeURIComponent(activeChatId || 'all');
  }
  if (activeTab === 'users') {
    return usersSubTab === 'memorial' ? '#/users/memorial' : '#/users';
  }
  if (activeTab === 'forum') {
    return forumOpenPostId ? '#/forum/' + encodeURIComponent(forumOpenPostId) : '#/forum';
  }
  return '#/' + activeTab;
}

/** 把当前状态写进地址栏（replace=true 只替换当前历史记录，不新增） */
function writeRoute(replace) {
  if (routeApplying) return;
  const hash = buildRouteFromState();
  if (window.location.hash === hash) return;
  if (replace) window.history.replaceState(null, '', hash);
  else window.history.pushState(null, '', hash);
}

/** 解析地址栏 hash，未知路径返回 null */
function parseRouteFromHash() {
  const raw = String(window.location.hash || '').replace(/^#\/?/, '');
  if (!raw) return { tab: 'all', chatId: 'all' };
  const parts = raw.split('/').filter(Boolean).map(s => {
    try { return decodeURIComponent(s); } catch (e) { return s; }
  });
  const head = parts[0] || '';
  if (head === 'chat' || head === 'all') {
    return { tab: 'all', chatId: parts[1] || 'all' };
  }
  if (head === 'users') {
    return { tab: 'users', sub: parts[1] === 'memorial' ? 'memorial' : 'list' };
  }
  if (head === 'forum') {
    return { tab: 'forum', postId: parts[1] || '' };
  }
  if (ROUTABLE_TABS.includes(head)) {
    return { tab: head };
  }
  return null;
}

/** 按当前地址栏 hash 还原页面（首屏、浏览器前进后退、手动改 hash 共用） */
async function applyHashRoute() {
  if (routeApplying) return;
  const route = parseRouteFromHash() || { tab: 'all', chatId: 'all' };
  // 已经处于目标状态（如 popstate 与 hashchange 连续触发）就不重复渲染
  if (routerReady && window.location.hash === buildRouteFromState()) return;

  routeApplying = true;
  try {
    if (route.tab === 'all') {
      // 首屏时 activeTab 默认就是 'all'，但骨架还没渲染，必须看 #chatMain 在不在
      if (activeTab !== 'all' || !document.getElementById('chatMain')) await switchTab('all');
      const want = route.chatId || 'all';
      if (activeChatId !== want || !document.getElementById('messageArea')) {
        await selectChat(want);
      }
    } else if (route.tab === 'users') {
      const wantSub = route.sub || 'list';
      const subChanged = usersSubTab !== wantSub;
      usersSubTab = wantSub;
      if (activeTab !== 'users') {
        await switchTab('users');
      } else if (subChanged) {
        lastUsersGridSig = '';
        lastMemorialsSig = '';
        await refreshUsersGrid();
      }
    } else if (route.tab === 'forum') {
      forumOpenPostId = route.postId || '';
      forumReplyTo = null;
      lastForumSig = '';
      if (activeTab !== 'forum') {
        await switchTab('forum');
      } else {
        await renderForumPage();
      }
    } else if (activeTab !== route.tab) {
      await switchTab(route.tab);
    }
  } finally {
    routeApplying = false;
    routerReady = true;
    // 规范化地址栏：无效帖子 ID 被 renderForumPage 清掉、未知路径回退默认等
    const canonical = buildRouteFromState();
    if (window.location.hash !== canonical) {
      window.history.replaceState(null, '', canonical);
    }
  }
}

/** 初始化路由：首屏按 hash 进入，监听浏览器前进/后退与手动改 hash */
async function initRouter() {
  window.addEventListener('popstate', () => { applyHashRoute(); });
  window.addEventListener('hashchange', () => { applyHashRoute(); });
  await applyHashRoute();
}

// ========== Tab 路由 ==========

function initNavTabs() {
  // 把导航里的单字占位替换成统一 SVG 图标（HTML 里保留汉字作脚本未加载时的降级）
  document.querySelectorAll('.nav-tab-icon[data-icon]').forEach(el => {
    const svg = ICONS[el.dataset.icon];
    if (svg) el.innerHTML = svg;
  });
  document.getElementById('navTabs').addEventListener('click', e => {
    const btn = e.target.closest('.nav-tab');
    if (!btn) return;
    // 点论坛 Tab 回到帖子列表（不带具体帖子 id）
    if (btn.dataset.tab === 'forum') {
      forumOpenPostId = '';
      forumReplyTo = null;
    }
    switchTab(btn.dataset.tab);
  });
}

/**
 * 切换左侧 Tab
 */
async function switchTab(tab) {
  // 切 Tab 时关掉麻雀面板，避免上屏目标指向已销毁的输入框
  if (window.PkIME && window.PkIME.isOpen()) window.PkIME.hide();

  // 「控制」Tab 直接跳管理员界面（不切换主区域）
  if (tab === 'admin') {
    window.location.href = 'admin.html';
    return;
  }

  activeTab = tab;
  // Tab 高亮
  document.querySelectorAll('.nav-tab').forEach(el => {
    el.classList.toggle('active', el.dataset.tab === tab);
  });

  const main = document.getElementById('pageMain');
  // 重置 main（不同 Tab 的根容器不同）
  if (tab === 'all') {
    // 群聊 Tab：左侧会话列表（总群 + 我加入的群聊 + 私聊）+ 右侧消息区
    main.innerHTML = `
      <div class="chat-body">
        <div class="chat-sidebar">
          <div class="sidebar-tools" id="sidebarTools">
            <button class="btn btn-primary btn-sm" id="createGroupBtn" title="新建群聊">+ 新建群</button>
            <button class="btn btn-outline btn-sm" id="joinGroupBtn" title="通过邀请码加入群聊">加入群</button>
          </div>
          <div class="chat-list" id="chatList"></div>
        </div>
        <div class="chat-main" id="chatMain"></div>
      </div>
    `;
    // 先渲染会话列表骨架，再选中总群
    lastChatListSig = ''; // 切 Tab 后强制重建
    await renderChatList();
    await selectChat('all');
  } else if (tab === 'users') {
    main.innerHTML = '<div class="users-page" id="usersPage"></div>';
    lastUsersGridSig = ''; // Tab 切换后强制重建
    lastMemorialsSig = '';
    await refreshUsersGrid();
  } else if (tab === 'tickets') {
    main.innerHTML = `
      <div class="tickets-page">
        <div class="tickets-page-header">
          <div class="users-page-title">更新建议（工单）</div>
          <div class="tickets-page-hint" style="font-size:12px;color:var(--text-light);">
            被管理员采纳可 +10 金币
          </div>
        </div>
        <div class="tickets-list" id="ticketsList"></div>
        <div class="tickets-input-area">
          <div class="ticket-image-preview" id="ticketImagePreview" hidden></div>
          <div class="tickets-input-row">
            <textarea id="ticketInput" placeholder="写下你的更新建议（最多 400 字，可附图）" maxlength="400"></textarea>
            <button class="btn btn-text" id="ticketImgBtn" title="附带图片（≤1MB）">🖼️</button>
            <button class="btn btn-text ime-btn" id="ticketImeBtn" title="麻雀输入法（NoiLinux 无中文输入法时用）">🕊️ 麻雀</button>
            <button class="btn btn-primary send-btn" id="ticketSubmitBtn">提交</button>
          </div>
          <input type="file" id="ticketImgInput" accept="image/*" style="display:none;">
          <div class="ticket-count" style="text-align:right;font-size:12px;color:var(--text-light);margin-top:4px;">
            <span id="ticketCount">0</span>/400
          </div>
        </div>
      </div>
    `;
    initTicketsPage();
    lastTicketsSig = ''; // Tab 切换后强制重建
    await refreshTicketsList();
  } else if (tab === 'forum') {
    main.innerHTML = `
      <div class="forum-page-wrap">
        <div class="forum-page" id="forumPage"></div>
        ${scrollBottomBtnHtml('forumScrollBottomBtn')}
      </div>
    `;
    // 论坛页「回到底部」按钮（#forumPage 内部会反复重建，按钮绑在容器外层）
    bindScrollBottom(document.getElementById('forumPage'), document.getElementById('forumScrollBottomBtn'));
    lastForumSig = ''; // Tab 切换后强制重建
    await renderForumPage();
  } else if (tab === 'settings') {
    main.innerHTML = `
      <div class="settings-page">
        <h2 class="settings-page-title">设置</h2>
        <div class="settings-grid">
          <div class="settings-card" data-act="username">
            <div class="settings-card-icon">${ICONS.rename}</div>
            <div class="settings-card-title">修改用户名</div>
            <div class="settings-card-desc" id="renameCardDesc">改一个大家都能认得的名字</div>
          </div>
          <div class="settings-card" data-act="password">
            <div class="settings-card-icon">${ICONS.password}</div>
            <div class="settings-card-title">修改密码</div>
            <div class="settings-card-desc">定期换密码更安全</div>
          </div>
          <div class="settings-card" data-act="avatar">
            <div class="settings-card-icon">${ICONS.avatar}</div>
            <div class="settings-card-title">修改头像</div>
            <div class="settings-card-desc">上传一张图片，全班都能看到</div>
          </div>
          <div class="settings-card" data-act="background">
            <div class="settings-card-icon">${ICONS.background}</div>
            <div class="settings-card-title">聊天背景</div>
            <div class="settings-card-desc">换个主题色或图片当聊天背景</div>
          </div>
          <div class="settings-card notify-card" data-act="notify">
            <div class="settings-card-icon" id="notifyIcon">${ICONS.notify}</div>
            <div class="settings-card-title">系统通知</div>
            <div class="settings-card-desc" id="notifyDesc">关闭</div>
            <div class="notify-switch" id="notifySwitch"><span class="notify-switch-dot"></span></div>
          </div>
          <div class="settings-card notify-card" data-act="insite-notify">
            <div class="settings-card-icon" id="inSiteNotifyIcon">${ICONS.insite}</div>
            <div class="settings-card-title">站内消息</div>
            <div class="settings-card-desc" id="inSiteNotifyDesc">已开启，来新消息会弹站内提醒</div>
            <div class="notify-switch" id="inSiteNotifySwitch"><span class="notify-switch-dot"></span></div>
          </div>
          <div class="settings-card notify-card" data-act="rp-takers">
            <div class="settings-card-icon" id="rpTakersIcon">${ICONS.gift}</div>
            <div class="settings-card-title">红包领取者显示</div>
            <div class="settings-card-desc" id="rpTakersDesc">已开启，显示谁领了红包</div>
            <div class="notify-switch" id="rpTakersSwitch"><span class="notify-switch-dot"></span></div>
          </div>
          ${isElectronEnv() ? '' : `
          <div class="settings-card" data-act="css">
            <div class="settings-card-icon">${ICONS.css}</div>
            <div class="settings-card-title">自定义样式</div>
            <div class="settings-card-desc">用 CSS 自己改论坛外观</div>
          </div>`}
        </div>
      </div>
    `;
    initSettingsPage();
  } else if (tab === 'profile') {
    main.innerHTML = '<div class="profile-page" id="profilePage"></div>';
    renderProfilePage();
  } else if (tab === 'transfer') {
    main.innerHTML = `
      <div class="transfer-page">
        <div class="transfer-page-header">
          <div class="transfer-page-title">文件互传</div>
          <div class="transfer-tip">5 通道 | ≤20MB | 下载后清除 | 3 天未领自动清</div>
          <button class="btn btn-outline" id="transferRefreshBtn">刷新</button>
        </div>
        <div class="transfer-channels" id="transferChannels"></div>
      </div>
    `;
    initTransferPage();
    await refreshTransferChannels();
  } else if (tab === 'tasks') {
    main.innerHTML = `
      <div class="tasks-page">
        <div class="tasks-page-header">
          <div>
            <div class="tasks-page-title">任务中心</div>
            <div class="tasks-page-sub">完成互动任务，解锁限定头像框（商店买不到）</div>
          </div>
          <button class="btn btn-outline btn-sm" id="tasksRefreshBtn">刷新进度</button>
        </div>
        <div class="tasks-grid" id="tasksGrid"></div>
      </div>
    `;
    renderTasksPage();
  } else if (tab === 'shop') {
    main.innerHTML = `
      <div class="shop-page">
        <div class="shop-page-header">
          <div class="shop-page-title">金币商店</div>
          <div class="shop-coins" id="shopCoins">我的金币：0</div>
        </div>
        <div class="game-entry" id="gameEntry"></div>
        <div id="stockPanel"></div>
        <div class="coin-rank-panel" id="coinRankPanel"></div>
        <div class="shop-grid" id="shopGrid"></div>
      </div>
    `;
    renderShopPage();
  }

  // 文件 Tab 不用总群预览，但还是要拉一次最新用户数据
  if (tab !== 'all') {
    lastByChat = {};
  }

  // 当前 Tab 主区域应用已保存的背景
  applyChatBackground(loadBgSetting());

  // Tab 切换淡入：只动 opacity/transform，走合成层不掉帧
  main.classList.remove('tab-fade-in');
  void main.offsetWidth; // 强制回流以重启动画
  main.classList.add('tab-fade-in');

  // 地址栏同步当前 Tab（路由回放期间不写）
  writeRoute(false);
}

// ========== 数据刷新（走云端） ==========

async function refreshUsers() {
  const prevCount = usersCache.length; // 记录刷新前人数，用于首屏「0 人」→ 真实人数的重绘
  const users = await CloudDB.getUsers();
  usersCache = users;
  rebuildUserCaches();
  prunePmShortcuts(); // 顺手清掉快捷私聊里已删号的用户

  const me = users.find(u => u.id === currentUser.id);
  if (!me || me.banned) {
    showToast(me && me.banned ? '你的账号已被封禁' : '账号不存在');
    logout();
    setTimeout(() => window.location.href = 'index.html', 1000);
    return;
  }

  const mutedNow = isUserMuted(me) && !me.isAdmin;
  const muteChanged = mutedNow !== lastMutedState;
  const roleChanged = me.role !== currentUser.role;
  // 签到/转账等本地金币操作进行中时，不要用轮询快照覆盖 currentUser.coins，
  // 否则会回退掉刚加/刚扣的金币（吞金币 bug）。
  if (signingIn) {
    me.coins = currentUser.coins;
  }
  currentUser = me;
  setCurrentUser(me);
  renderCoins();

  if (roleChanged) renderHeaderIdentity();

  // 当前 Tab 重新渲染
  if (activeTab === 'all') {
    if (roleChanged) {
      const area = document.getElementById('messageArea');
      if (area) area.dataset.messageCount = '-1';
    }
    // 首屏优化：人数变化时重绘总群标题（否则「0 人」会一直卡着）
    if (activeChatId === 'all' && usersCache.length !== prevCount) {
      renderChatMain();
    }
    // 用户数据更新后重绘会话列表（私聊头像/名字依赖 usersById，首次加载完成后才能显示）
    renderChatList().catch(() => {});
    if (activeChatId && muteChanged) {
      await selectChat(activeChatId);
    }
  } else if (activeTab === 'users') {
    await refreshUsersGrid();
  } else if (activeTab === 'tickets') {
    // 禁言状态可能随时变化（管理员禁言/到期），工单页输入框要跟着实时切换
    if (muteChanged) {
      lastMutedState = mutedNow;
      updateTicketMuteState();
    }
    await refreshTicketsList();
  } else if (activeTab === 'profile') {
    renderProfilePage();
  } else if (activeTab === 'transfer') {
    await refreshTransferChannels();
  }
}

async function refreshActiveMessages() {
  if (activeTab !== 'all' || !activeChatId) return;
  let msgs = await CloudDB.getMessages(activeChatId, 100);
  // 过滤掉当前用户不可见的定向悄悄话
  msgs = msgs.filter(m => canSeeWhisper(m));
  activeMessages = msgs;
  renderMessages(activeMessages);
}

/**
 * 判断当前用户能否看到某条消息
 * 定向悄悄话：只有发送者和目标用户可见。
 * 管理员、大管理也看不到（尊重隐私）。
 */
function canSeeWhisper(msg) {
  if (!msg.visibleTo) return true;
  if (msg.senderId === currentUser.id) return true;
  if (msg.visibleTo === currentUser.id) return true;
  return false;
}

/**
 * 判断某聊天当前用户是否参与（修复：别人私聊的消息也会站内弹窗的隐私漏洞）。
 * 数据库里所有聊天消息对前端可见，只是在渲染/通知层按 chatId 过滤，
 * 所以凡是「遍历全站最近消息」的地方都必须先过这一关。
 * - all：总群，人人可见
 * - pm_<idA>_<idB>：私聊，必须包含自己的 id（严格按 _ 拆分，不用 includes 防止 id 子串误判）
 * - grp_<groupId>：群聊，必须是我加入的群
 */
function isMyChat(chatId) {
  if (!chatId) return false;
  if (chatId === 'all') return true;
  if (chatId.startsWith('pm_')) {
    const pair = chatId.slice(3).split('_');
    // 两段里必须精确有一段是自己的 id（严格相等，不用 includes 防子串误判）
    return pair.length === 2 && (pair[0] === currentUser.id || pair[1] === currentUser.id);
  }
  if (chatId.startsWith('grp_')) {
    const gid = chatId.slice(4);
    return myGroups.some(g => g.id === gid);
  }
  return false;
}

/**
 * 从消息原文里解析 #用户名 的定向目标
 * 规则：扫描第一个有效的 #用户名（## 转义跳过，不能定向给自己）。
 * @returns {{targetId: string, targetName: string}|null}
 */
function extractWhisperTarget(text) {
  text = String(text || '');
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '#') { i++; continue; }
    // ## 转义：跳过
    if (text[i + 1] === '#') { i += 2; continue; }
    // 提取 # 后到空格/换行/下一个 # 的一段
    let j = i + 1;
    while (j < text.length && text[j] !== ' ' && text[j] !== '\n' && text[j] !== '#') j++;
    const name = text.slice(i + 1, j);
    if (name && name !== currentUser.username) {
      const target = usersCache.find(u => u.username === name);
      if (target) return { targetId: target.id, targetName: name };
    }
    i = j;
  }
  return null;
}

async function refreshPreviews() {
  if (activeTab !== 'all') return;
  try {
    const recent = await CloudDB.getRecentMessages(100);
    lastByChat = {};
    recent.forEach(m => {
      // 定向悄悄话对当前用户不可见时，不放进会话预览，防止泄露内容
      if (!canSeeWhisper(m)) return;
      // 只缓存自己参与的聊天，别人私聊/未加入群聊的内容不进预览（隐私修复）
      if (!isMyChat(m.chatId)) return;
      if (!lastByChat[m.chatId]) lastByChat[m.chatId] = m;
    });
    // 更新 @红点到总群 Tab 上
    updateTabMentionDots();
  } catch (err) { /* 静默 */ }
}

// ========== @我 提醒（红点） ==========

const MENTION_WINDOW_MS = 24 * 60 * 60 * 1000;

async function refreshMentions() {
  const sinceTs = Date.now() - MENTION_WINDOW_MS;
  let mentions = [];
  try {
    mentions = await CloudDB.getMessagesMentioning(currentUser.username, sinceTs);
  } catch (err) { return; }

  const next = new Set();
  const seenCache = {};
  for (const m of mentions) {
    if (m.senderId === currentUser.id) continue;
    if (extractMentions(m.content, [currentUser.username]).length === 0) continue;
    if (seenCache[m.chatId] === undefined) {
      seenCache[m.chatId] = parseInt(localStorage.getItem('chat_seen_' + m.chatId) || '0', 10);
    }
    if (m.timestamp > seenCache[m.chatId]) next.add(m.chatId);
  }

  // @所有人：广播消息，给所有人（除发送者）都亮红点
  try {
    const allMsgs = await CloudDB.getMessagesMentioningAll(sinceTs);
    for (const m of allMsgs) {
      if (m.senderId === currentUser.id) continue;
      if (!hasMentionAll(m.content)) continue;
      if (seenCache[m.chatId] === undefined) {
        seenCache[m.chatId] = parseInt(localStorage.getItem('chat_seen_' + m.chatId) || '0', 10);
      }
      if (m.timestamp > seenCache[m.chatId]) next.add(m.chatId);
    }
  } catch (err) { /* 静默 */ }

  if (activeTab === 'all' && activeChatId && next.has(activeChatId)) {
    markChatSeen(activeChatId);
    next.delete(activeChatId);
  }
  mentionChats = next;
  updateTabMentionDots();

  // 登录特效（炫酷登录 / 烟花登录）：检测到「自己没见过」的新事件才播放。
  // 已看过的事件时间戳持久化在 localStorage，跨刷新/重新登录都生效，
  // 这样特效用户登录后，其他用户不会因为读旧事件而误播。
  // 两种事件取时间戳更新的一个播，避免同一时刻特效叠放。
  try {
    const [coolEvt, fwEvt] = await Promise.all([
      CloudDB.getCoolLoginEvent(),
      CloudDB.getFireworkLoginEvent(),
    ]);
    const events = [];
    if (coolEvt) events.push({ kind: 'cool', username: coolEvt.username, ts: coolEvt.ts });
    if (fwEvt) events.push({ kind: 'firework', username: fwEvt.username, ts: fwEvt.ts });
    if (events.length) {
      events.sort((a, b) => b.ts - a.ts);
      const evt = events[0];
      const seenTs = parseInt(localStorage.getItem('login_fx_seen_ts')
        || localStorage.getItem('cool_login_seen_ts') || '0', 10);
      if (evt.ts > seenTs) {
        localStorage.setItem('login_fx_seen_ts', String(evt.ts));
        localStorage.setItem('cool_login_seen_ts', String(evt.ts)); // 兼容旧键名
        if (evt.kind === 'firework') playFireworkLoginEffect(evt.username);
        else playCoolLoginEffect(evt.username);
      }
    }
  } catch (err) { /* 静默 */ }
}

/**
 * 炫酷登录特效：全屏播放一段光效 + 显示「xxx 闪亮登场」。
 * 播放完自动清理，不影响正常操作。
 * @param {string} username - 登录者用户名
 */
function playCoolLoginEffect(username) {
  // 若已有其他特效在播，先清掉旧的
  ['coolLoginFx', 'fireworkLoginFx'].forEach(id => {
    const node = document.getElementById(id);
    if (node) node.remove();
  });

  const fx = document.createElement('div');
  fx.id = 'coolLoginFx';
  fx.className = 'cool-login-fx';
  fx.innerHTML = `
    <div class="cool-login-banner">
      <div class="cool-login-title">✨ ${escapeHtml(username)} 闪亮登场 ✨</div>
      <div class="cool-login-sub">炫酷登录特效</div>
    </div>
  `;
  document.body.appendChild(fx);

  // 3.2 秒后自动移除
  setTimeout(() => {
    if (fx.parentNode) fx.parentNode.removeChild(fx);
  }, 3200);
}

/**
 * 烟花登录特效：全屏 Canvas 绽放多轮彩色烟花 + 显示「xxx 烟花登录」。
 * 纯 Canvas 粒子实现，不依赖外部图片/字体；播放完自动停帧并清理 DOM。
 * @param {string} username - 登录者用户名
 */
function playFireworkLoginEffect(username) {
  // 与炫酷登录互斥，同一时刻只播一个
  ['coolLoginFx', 'fireworkLoginFx'].forEach(id => {
    const node = document.getElementById(id);
    if (node) node.remove();
  });

  const fx = document.createElement('div');
  fx.id = 'fireworkLoginFx';
  fx.className = 'firework-login-fx';
  fx.innerHTML = `
    <canvas class="firework-canvas"></canvas>
    <div class="firework-login-banner">
      <div class="firework-login-title">🎆 ${escapeHtml(username)} 烟花登录 🎆</div>
      <div class="firework-login-sub">烟花登录特效</div>
    </div>
  `;
  document.body.appendChild(fx);

  const canvas = fx.querySelector('canvas');
  const ctx = canvas.getContext('2d');
  const DURATION = 4200; // 总时长 4.2 秒，CSS 在末尾做淡出
  const start = performance.now();
  let rafId = 0;
  let lastLaunch = 0;
  const particles = [];
  const colors = ['#ff5e7e', '#ffd166', '#4cc9f0', '#a78bfa', '#7bed9f', '#ffffff'];

  function resize() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }
  resize();
  window.addEventListener('resize', resize);

  /** 在 (x, y) 炸开一朵烟花：每个粒子带随机角度与初速度 */
  function burst(x, y) {
    const color = colors[Math.floor(Math.random() * colors.length)];
    const count = 55 + Math.floor(Math.random() * 35);
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 1.5 + Math.random() * 4.5;
      particles.push({
        x, y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        life: 1,
        decay: 0.010 + Math.random() * 0.012,
        size: 1.5 + Math.random() * 2,
        color,
      });
    }
  }

  // 开场先来一发，之后每 320~520ms 补一发
  burst(canvas.width * 0.5, canvas.height * 0.3);

  let nextLaunch = 380;
  function frame(now) {
    const elapsed = now - start;
    // 每帧完全清空画布：不铺深色底，聊天界面始终能从烟花间隙透出来
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    // 给粒子加一点点暗晕，浅色主题下彩色烟花也能看清
    ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
    ctx.shadowBlur = 3;

    if (elapsed - lastLaunch >= nextLaunch && elapsed < DURATION - 700) {
      lastLaunch = elapsed;
      nextLaunch = 320 + Math.random() * 200;
      burst(canvas.width * (0.15 + Math.random() * 0.7), canvas.height * (0.12 + Math.random() * 0.45));
    }

    // 更新粒子：重力 + 阻力 + 寿命衰减；拖尾由「上一帧 → 当前帧」线段画出
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      const prevX = p.x, prevY = p.y;
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.055; // 重力
      p.vx *= 0.982; // 空气阻力
      p.vy *= 0.982;
      p.life -= p.decay;
      if (p.life <= 0) { particles.splice(i, 1); continue; }
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.strokeStyle = p.color;
      ctx.lineWidth = p.size;
      ctx.beginPath();
      ctx.moveTo(prevX, prevY);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * 0.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    if (elapsed < DURATION) rafId = requestAnimationFrame(frame);
  }
  rafId = requestAnimationFrame(frame);

  // 到时清理 canvas、监听器和整个特效层
  setTimeout(() => {
    cancelAnimationFrame(rafId);
    window.removeEventListener('resize', resize);
    if (fx.parentNode) fx.parentNode.removeChild(fx);
  }, DURATION);
}

/** 把 @红点同步到对应 Tab 按钮上（仅总群 Tab 用得到，但接口统一了） */
function updateTabMentionDots() {
  const dot = document.getElementById('mentionAllDot');
  if (!dot) return;
  // 总群 chatId 是 'all'
  const has = mentionChats.has('all');
  dot.classList.toggle('hidden', !has);
}

function markChatSeen(chatId) {
  localStorage.setItem('chat_seen_' + chatId, String(Date.now()));
}

// ========== 轮询 ==========

function initPolling() {
  pollTimer = setInterval(async () => {
    tickCount++;

    // 站内弹窗 + 系统通知检测：后台（切到别的标签页）也要跑，这样来新消息才能弹
    checkInSiteNotify().catch(() => {});
    checkNotify().catch(() => {});

    if (document.hidden) return; // 后台不再刷新界面 UI，省资源
    try {
      if (activeTab === 'all') {
        await Promise.all([refreshActiveMessages(), refreshPreviews()]);
      } else if (activeTab === 'users') {
        await refreshUsersGrid();
      } else if (activeTab === 'tickets') {
        await refreshTicketsList();
      } else if (activeTab === 'forum' && tickCount % 2 === 0) {
        await renderForumPage();
      } else if (activeTab === 'transfer') {
        await refreshTransferChannels();
      } else if (activeTab === 'tasks' && tickCount % 4 === 0) {
        // 每 8 秒刷新一次任务进度：红包被领满后自动点亮「领取奖励」
        await renderTasksPage();
      }
      CloudDB.updateHeartbeat(currentUser.id).catch(() => {});
      if (tickCount % 3 === 0) await refreshUsers();
      if (tickCount % 3 === 1) await refreshMentions();
    } catch (err) { /* 静默 */ }
  }, 2000);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && pollTimer) {
      CloudDB.updateHeartbeat(currentUser.id).catch(() => {});
      if (activeTab === 'all') {
        refreshActiveMessages().catch(() => {});
        refreshPreviews().catch(() => {});
      }
    }
  });
}

// ========== 事件委托 ==========

function initDelegatedEvents() {
  document.addEventListener('click', e => {
    // 总群 Tab：消息按钮
    const delBtn = e.target.closest('.message-delete');
    if (delBtn) { e.stopPropagation(); deleteMessage(delBtn.dataset.msgId); return; }
    const recallBtn = e.target.closest('.message-recall');
    if (recallBtn) { e.stopPropagation(); recallMessage(recallBtn.dataset.msgId); return; }
    // 红包：拆红包按钮（全局委托，消息重绘后无需重绑）
    const claimRpBtn = e.target.closest('[data-claim-rp]');
    if (claimRpBtn) { e.stopPropagation(); claimRedpacketAction(claimRpBtn.dataset.claimRp, claimRpBtn); return; }
    // 一键把消息里的链接 / 文件存入「我的」链接夹
    const saveLinkBtn = e.target.closest('.msg-save-link');
    if (saveLinkBtn) { e.stopPropagation(); saveMessageToLinks(saveLinkBtn.dataset.saveLinkMsg, saveLinkBtn); return; }

    // 用户 Tab：私聊按钮
    const pmBtn = e.target.closest('.user-card-pm-btn');
    if (pmBtn) {
      e.stopPropagation();
      const userId = pmBtn.dataset.userId;
      // 加入快捷私聊 + 切到总群并选中该用户
      addPmShortcut(userId);
      switchTab('all').then(() => selectChat(getPrivateChatId(userId)));
      return;
    }

    // 消息图片：点击在客户端内放大预览（不新开标签，避免丢登录态与浏览器报毒）
    const chatImg = e.target.closest('.chat-image');
    if (chatImg) {
      e.stopPropagation();
      e.preventDefault();
      openImageViewer(chatImg.dataset.imgSrc || chatImg.src);
      return;
    }

    // 用户 Tab：点击用户行（头像/名字/金币等区域）→ 查看个人主页
    const userRow = e.target.closest('.user-row[data-profile="1"]');
    if (userRow) {
      e.stopPropagation();
      showProfileModal(userRow.dataset.userId);
      return;
    }

    // 工单 Tab：管理员采纳/删除按钮
    const adoptBtn = e.target.closest('.ticket-msg-action.adopt');
    if (adoptBtn) { e.stopPropagation(); adoptTicket(adoptBtn.dataset.ticketId); return; }
    const delTicketBtn = e.target.closest('.ticket-msg-action.delete');
    if (delTicketBtn) { e.stopPropagation(); deleteTicket(delTicketBtn.dataset.ticketId); return; }
    // 工单 Tab：撤回自己的工单
    const withdrawBtn = e.target.closest('.ticket-msg-action.withdraw');
    if (withdrawBtn) { e.stopPropagation(); withdrawTicket(withdrawBtn.dataset.ticketId); return; }
  });
}

// ========== 悬停信息卡（PkTip） ==========

/**
 * 用户悬停卡：头像 / 名字 / 用户行 hover 时显示身份、金币、在线状态、简介
 * @param {object} user - 用户对象（本站字段：username/coins/role/bio/stockCount/lastSeenAt/createdAt）
 */
function tipUserHtml(user) {
  if (!user) return null;
  const online = isUserOnline(user);
  const nameColor = roleNameColor(user) || '#fff';
  const roleColor = roleAvatarColor(user);
  const coins = user.coins || 0;
  const stockCount = user.stockCount || 0;

  let lastLine = '';
  if (online) {
    lastLine = '<div class="pk-tip-row"><span>当前状态</span><b>在线中</b></div>';
  } else if (user.lastSeenAt) {
    lastLine = '<div class="pk-tip-row"><span>最后在线</span><b>' + escapeHtml(formatTime(user.lastSeenAt)) + '</b></div>';
  } else {
    lastLine = '<div class="pk-tip-row"><span>当前状态</span><b>离线</b></div>';
  }

  return '' +
    '<div class="pk-tip-head">' +
      '<span class="pk-tip-name" style="color:' + nameColor + '">' + escapeHtml(user.username) + '</span>' +
      '<span class="pk-tip-dot ' + (online ? 'on' : 'off') + '"></span>' +
      '<span class="pk-tip-state">' + (online ? '在线' : '离线') + '</span>' +
    '</div>' +
    '<div class="pk-tip-rows">' +
      '<div class="pk-tip-row"><span>身份</span><b style="color:' + roleColor + '">' + roleName(user) + '</b></div>' +
      '<div class="pk-tip-row"><span>金币</span><b class="pk-tip-coin">' + formatCoins(coins) + '</b></div>' +
      (stockCount > 0 ? '<div class="pk-tip-row"><span>持股</span><b>' + stockCount + ' 股</b></div>' : '') +
      '<div class="pk-tip-row"><span>注册时间</span><b>' + formatDate(user.createdAt) + '</b></div>' +
      lastLine +
    '</div>' +
    (user.bio ? '<div class="pk-tip-bio">' + escapeHtml(user.bio) + '</div>' : '');
}

/** 计算以当前金币最多能买几股 */
function maxBuyableShares() {
  if (!lastStockPrice) return 0;
  return Math.floor((currentUser.coins || 0) / lastStockPrice);
}

/**
 * 股票悬停卡：显示现价、今日涨跌、最多可买几股
 */
function tipStockHtml() {
  if (!lastStockPrice) return null;
  const coins = currentUser.coins || 0;
  const diff = Math.round((lastStockPrice - STOCK_INIT_PRICE) * 10) / 10;
  const pct = STOCK_INIT_PRICE ? (diff / STOCK_INIT_PRICE * 100) : 0;
  const cls = diff >= 0 ? 'up' : 'down';
  const sign = diff >= 0 ? '+' : '';
  const max = maxBuyableShares();

  return '' +
    '<div class="pk-tip-head">' +
      '<span class="pk-tip-name">鹦鹉股票</span>' +
      '<span class="pk-tip-code">PK</span>' +
    '</div>' +
    '<div class="pk-tip-rows">' +
      '<div class="pk-tip-row"><span>现价</span><b>¥' + lastStockPrice.toFixed(1) + '</b></div>' +
      '<div class="pk-tip-row"><span>今日</span><b class="' + cls + '">' + sign + diff.toFixed(1) + '（' + sign + pct.toFixed(2) + '%）</b></div>' +
      '<div class="pk-tip-row"><span>我的金币</span><b class="pk-tip-coin">' + formatCoins(coins) + '</b></div>' +
      '<div class="pk-tip-row"><span>最多可买</span><b class="pk-tip-buy">' + max + ' 股</b></div>' +
    '</div>' +
    (max > 0
      ? '<div class="pk-tip-note">买满 ' + max + ' 股需 ' + formatCoins(Math.round(max * lastStockPrice * 10) / 10) + ' 金币，买完剩 ' + formatCoins(Math.round((coins - max * lastStockPrice) * 10) / 10) + '</div>'
      : '<div class="pk-tip-note warn">金币不够买 1 股（还差 ' + formatCoins(Math.round((lastStockPrice - coins) * 10) / 10) + '）</div>');
}

/**
 * 初始化悬停信息卡：在 pageMain 上用事件委托绑定用户 + 股票两类规则。
 * 只在 boot 时调用一次；内部元素频繁重建不影响（事件委托）。
 */
function initPkTips() {
  const main = document.getElementById('pageMain');
  if (!main || !window.PkTip) return;

  PkTip.bind(main, [
    {
      selector: '[data-tip-user]',
      resolver: function (el) {
        const id = el.getAttribute('data-tip-user');
        const u = usersById.get(id);
        if (!u) return null;
        return tipUserHtml(u);
      }
    },
    {
      selector: '[data-stock-tip]',
      resolver: function () { return tipStockHtml(); }
    }
  ]);
}

// ========== 顶部栏 / 头像 ==========

function renderHeaderIdentity() {
  const avatarWrap = document.getElementById('myAvatarWrap');
  if (avatarWrap) {
    avatarWrap.innerHTML = avatarHtml(currentUser, 'user-avatar');
  }
  const myName = document.getElementById('myName');
  if (myName) {
    myName.textContent = currentUser.username;
    myName.style.color = roleNameColor(currentUser);
  }

  // 控制台入口，仅「大管理」可见
  renderAdminEntry();
}

/** 侧边栏「控制」按钮：只有大管理能看见，点击跳转管理员界面 */
function renderAdminEntry() {
  const tab = document.getElementById('adminEntryTab');
  if (!tab) return;
  if (currentUser && currentUser.isSuperAdmin) {
    tab.classList.remove('hidden');
  } else {
    tab.classList.add('hidden');
  }
}

/**
 * 头像 HTML：有 avatarUrl 显示图片，否则颜色方块+首字母
 */
function avatarHtml(user, sizeClass) {
  const name = user && user.username ? user.username.charAt(0).toUpperCase() : '?';
  const frame = user && user.avatarFrame ? user.avatarFrame : '';
  let inner;
  if (user && user.avatarUrl) {
    inner = `<img class="${sizeClass} avatar-img" src="${escapeHtml(user.avatarUrl)}" alt="${escapeHtml(name)}" loading="lazy">`;
  } else {
    inner = `<div class="${sizeClass}" style="background: ${roleAvatarColor(user)};">${name}</div>`;
  }
  // 有头像框就包一层边框圆环（商店）
  if (frame) {
    // 自定义头像框（管理员上架）：支持单色/彩虹多色/修仙光效
    const custom = findCustomFrame(frame);
    if (custom) return customFrameWrap(inner, custom);
    return `<span class="avatar-frame-wrap avatar-frame-${escapeHtml(frame)}">${inner}</span>`;
  }
  return inner;
}

// ========== 总群 Tab ==========

function getPrivateChatId(otherUserId) {
  const ids = [currentUser.id, otherUserId].sort();
  return 'pm_' + ids[0] + '_' + ids[1];
}

/** 快捷私聊的 localStorage key（按当前用户隔离） */
function pmShortcutKey() {
  return 'pm_shortcut_' + currentUser.id;
}

/** 读取快捷私聊用户 id 列表 */
function getPmShortcuts() {
  try {
    const raw = localStorage.getItem(pmShortcutKey());
    const arr = JSON.parse(raw || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

/** 把某个用户加入快捷私聊（已存在则跳过，去重） */
function addPmShortcut(userId) {
  if (!userId || userId === currentUser.id) return;
  const list = getPmShortcuts();
  if (list.includes(userId)) return;
  list.push(userId);
  try {
    localStorage.setItem(pmShortcutKey(), JSON.stringify(list));
  } catch (e) { /* 静默 */ }
}

/** 清理快捷私聊里已删号的用户 id（用户列表刷新后调用） */
function prunePmShortcuts() {
  if (usersCache.length === 0) return;
  const list = getPmShortcuts();
  const kept = list.filter(id => usersById.has(id));
  if (kept.length !== list.length) {
    try {
      localStorage.setItem(pmShortcutKey(), JSON.stringify(kept));
    } catch (e) { /* 静默 */ }
  }
}

/** 群聊 chatId 前缀，和 all / pm_ 区分 */
function getGroupChatId(groupId) {
  return 'grp_' + groupId;
}

/**
 * 刷新「我加入的群聊」列表 + 各群成员数
 * 管理员自动加入所有群（进页面时执行一次）
 */
async function refreshMyGroups() {
  try {
    myGroups = await CloudDB.getMyGroups(currentUser.id);
    // 管理员自动加入所有群（只补缺，不重复）
    if (currentUser.isAdmin || currentUser.isSuperAdmin) {
      await CloudDB.adminJoinAllGroups(currentUser.id);
      myGroups = await CloudDB.getMyGroups(currentUser.id);
    }
    // 拉各群成员数
    groupMembersCache = {};
    for (const g of myGroups) {
      const cnt = await CloudDB.getGroupMemberCount(g.id);
      groupMembersCache[getGroupChatId(g.id)] = cnt;
    }
  } catch (err) { /* 静默 */ }
}

/** 把 Markdown 原文压成纯文本预览（去掉标记，代码块显示 [代码]） */
function mdPreview(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, '[代码]')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/[#>*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 会话列表预览文本：图片消息显示 [图片]，其余显示内容
 */
/** 从文件消息 JSON 里取文件名，用于会话列表 / 通知预览 */
function fileDisplayName(raw) {
  try { return String(JSON.parse(raw).name || '文件'); }
  catch (e) { return '文件'; }
}

function previewText(m) {
  if (!m) return '';
  if (m.type === 'image') return '[图片]';
  if (m.type === 'video') return '[视频]';
  if (m.type === 'audio') return '[语音]';
  if (m.type === 'bilibili') return '[B站视频]';
  if (m.type === 'markdown') return '[MD] ' + mdPreview(m.content);
  if (m.type === 'file') return '[文件] ' + fileDisplayName(m.content);
  if (m.type === 'redpacket') return '[红包]';
  if (m.type === 'recall') return m.content;
  return m.content;
}

/**
 * 渲染会话列表（总群 + 我加入的群聊 + 私聊）
 * 私聊项从「有聊天记录的最近消息」里提取，避免列表爆炸
 */
async function renderChatList() {
  const list = document.getElementById('chatList');
  if (!list) return;

  // 先确保群聊列表已加载
  if (myGroups.length === 0) await refreshMyGroups().catch(() => {});

  // 收集私聊会话（从最近消息里找 pm_ 开头的）
  const privateChatIds = new Set();
  try {
    const recent = await CloudDB.getRecentMessages(200);
    recent.forEach(m => {
      if (m.chatId && m.chatId.startsWith('pm_') && m.chatId !== activeChatId) {
        // 只保留包含自己的私聊（严格拆分判断，不用 includes 防 id 子串误判）
        if (isMyChat(m.chatId)) privateChatIds.add(m.chatId);
      }
    });
  } catch (err) { /* 静默 */ }

  // 快捷私聊：把存过的人固定加进列表（即使最近消息里没有，也一直显示，方便快捷打开）
  // 已删号的用户在下方 privateItems 构建时统一过滤
  getPmShortcuts().forEach(otherId => {
    if (otherId && otherId !== currentUser.id) {
      privateChatIds.add(getPrivateChatId(otherId));
    }
  });

  // 私聊会话
  const privateItems = [];
  // 用户列表是否已加载（未加载时不做删号过滤，避免首屏误杀）
  const usersLoaded = usersCache.length > 0;
  privateChatIds.forEach(cid => {
    // chatId 格式 pm_<idA>_<idB>，去掉 "pm_" 前缀后按 _ 拆分（用户 id 是 uuid，不含下划线）
    const pair = cid.slice(3).split('_');
    const otherId = pair[0] === currentUser.id ? pair[1] : pair[0];
    const other = usersById.get(otherId);
    // 用户列表已加载但对方不存在（已被删号）→ 跳过，不显示僵尸私聊项
    if (usersLoaded && !other) return;
    const name = other ? other.username : '私聊';
    const online = other ? isUserOnline(other) : false;
    privateItems.push({ cid, other, name, online });
  });

  // 签名短路：列表内容没变就跳过 DOM 重建（轮询时省请求也防闪烁）
  const sig = JSON.stringify({
    active: activeChatId,
    groups: myGroups.map(g => [g.id, g.name, g.icon, groupMembersCache[getGroupChatId(g.id)]]),
    allPreview: lastByChat['all'] ? previewText(lastByChat['all']) : '',
    privates: privateItems.map(p => [
      p.cid,
      p.other ? [p.other.id, p.other.username, p.other.avatarUrl, p.other.avatarFrame, isUserOnline(p.other)] : null,
      lastByChat[p.cid] ? previewText(lastByChat[p.cid]) : '',
    ]),
  });
  if (sig === lastChatListSig) return;
  lastChatListSig = sig;

  let html = '';

  // 总群（固定第一项）
  html += `
    <div class="chat-item ${activeChatId === 'all' ? 'active' : ''}" data-chat-id="all">
      <div class="chat-item-avatar group">总</div>
      <div class="chat-item-info">
        <div class="chat-item-name">总群</div>
        <div class="chat-item-preview">${lastByChat['all'] ? escapeHtml(previewText(lastByChat['all'])) : '全班都在这里'}</div>
      </div>
    </div>
  `;

  // 我加入的群聊
  myGroups.forEach(g => {
    const cid = getGroupChatId(g.id);
    const cnt = groupMembersCache[cid];
    const iconHtml = g.icon
      ? `<img src="${escapeHtml(g.icon)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:var(--radius-md);">`
      : escapeHtml(g.name.charAt(0));
    html += `
      <div class="chat-item group ${activeChatId === cid ? 'active' : ''}" data-chat-id="${cid}">
        <div class="chat-item-avatar group">${iconHtml}</div>
        <div class="chat-item-info">
          <div class="chat-item-name">${escapeHtml(g.name)}</div>
          <div class="chat-item-preview">${lastByChat[cid] ? escapeHtml(previewText(lastByChat[cid])) : (cnt ? cnt + ' 人' : '')}</div>
        </div>
      </div>
    `;
  });

  // 私聊会话
  privateItems.forEach(p => {
    const { cid, other, name, online } = p;
    html += `
      <div class="chat-item ${activeChatId === cid ? 'active' : ''}" data-chat-id="${cid}">
        <div class="chat-item-avatar-wrap">
          ${other ? avatarHtml(other, 'chat-item-avatar') : '<div class="chat-item-avatar">?</div>'}
          ${other ? `<span class="online-dot ${online ? 'online' : ''}"></span>` : ''}
        </div>
        <div class="chat-item-info">
          <div class="chat-item-name">${escapeHtml(name)}</div>
          <div class="chat-item-preview">${lastByChat[cid] ? escapeHtml(previewText(lastByChat[cid])) : ''}</div>
        </div>
      </div>
    `;
  });

  list.innerHTML = html;

  // 事件委托：点击会话项切换
  list.onclick = (e) => {
    const item = e.target.closest('.chat-item');
    if (!item) return;
    const cid = item.dataset.chatId;
    if (cid) selectChat(cid);
  };

  // 绑定新建群 / 加入群按钮
  bindGroupTools();
}

/** 绑定侧边栏「新建群」「加入群」按钮 */
function bindGroupTools() {
  const createBtn = document.getElementById('createGroupBtn');
  const joinBtn = document.getElementById('joinGroupBtn');
  if (createBtn && !createBtn.__bound) {
    createBtn.__bound = true;
    createBtn.addEventListener('click', () => {
      openCreateGroupModal();
    });
  }
  if (joinBtn && !joinBtn.__bound) {
    joinBtn.__bound = true;
    joinBtn.addEventListener('click', () => {
      const code = prompt('输入邀请码');
      if (code === null) return;
      joinGroupAction(code);
    });
  }
}

/** 打开新建群聊弹窗 */
function openCreateGroupModal() {
  const overlay = document.getElementById('createGroupModal');
  if (!overlay) return;
  const nameInput = document.getElementById('groupNameInput');
  const iconInput = document.getElementById('groupIconInput');
  if (nameInput) nameInput.value = '';
  if (iconInput) iconInput.value = '';
  updateGroupIconPreview();
  overlay.classList.add('active');
  if (nameInput) nameInput.focus();
}

/** 更新群标志图片预览 */
function updateGroupIconPreview() {
  const iconInput = document.getElementById('groupIconInput');
  const preview = document.getElementById('groupIconPreview');
  const previewImg = document.getElementById('groupIconPreviewImg');
  if (!iconInput || !preview || !previewImg) return;
  const file = iconInput.files && iconInput.files[0];
  if (file) {
    previewImg.src = URL.createObjectURL(file);
    preview.style.display = 'block';
  } else {
    preview.style.display = 'none';
  }
}

/** 初始化新建群聊弹窗事件 */
function initCreateGroupModal() {
  const overlay = document.getElementById('createGroupModal');
  if (!overlay || overlay.__bound) return;
  overlay.__bound = true;

  const nameInput = document.getElementById('groupNameInput');
  const iconInput = document.getElementById('groupIconInput');

  if (iconInput) iconInput.addEventListener('change', updateGroupIconPreview);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.classList.remove('active');
  });
  document.getElementById('createGroupCancel').addEventListener('click', () => {
    overlay.classList.remove('active');
  });
  document.getElementById('createGroupConfirm').addEventListener('click', async () => {
    const name = nameInput.value.trim();
    if (!name) { showToast('群聊名称不能为空'); return; }
    const file = iconInput.files && iconInput.files[0];
    if (file && file.size > 1024 * 1024) { showToast('群聊标志不能超过 1MB'); return; }
    const confirmBtn = document.getElementById('createGroupConfirm');
    confirmBtn.disabled = true;
    try {
      await createGroupAction(name, file);
      overlay.classList.remove('active');
    } finally {
      confirmBtn.disabled = false;
    }
  });
}

/** 新建群聊 */
async function createGroupAction(name, iconFile) {
  try {
    const res = await CloudDB.createGroup(name, currentUser);
    if (!res.ok) { showToast(res.msg || '创建失败'); return; }
    // 有标志图片则上传
    if (iconFile) {
      try {
        await CloudDB.uploadGroupIcon(res.group.id, iconFile);
      } catch (e) {
        showToast('群已创建，但标志上传失败：' + e.message);
      }
    }
    showToast('群聊「' + res.group.name + '」创建成功');
    await refreshMyGroups();
    await renderChatList();
    await selectChat(getGroupChatId(res.group.id));
  } catch (err) {
    if (!(await onAutoMuteError(err))) showToast('创建失败：' + err.message);
  }
}

/** 通过邀请码加入群聊 */
async function joinGroupAction(code) {
  try {
    const res = await CloudDB.joinGroupByInvite(code, currentUser);
    if (!res.ok) { showToast(res.msg || '加入失败'); return; }
    showToast('已加入群聊「' + res.group.name + '」');
    await refreshMyGroups();
    await renderChatList();
    await selectChat(getGroupChatId(res.group.id));
  } catch (err) {
    showToast('加入失败：' + err.message);
  }
}

/** 复制文本到剪贴板（兼容 HTTP 站点：优先 clipboard API，失败退回 execCommand） */
function copyToClipboard(text, okMsg, failMsg) {
  // 方案 1：现代 Clipboard API（需要 HTTPS 或 localhost）
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text).then(() => {
      showToast(okMsg);
      return true;
    }).catch(() => fallbackCopy(text, okMsg, failMsg));
  }
  // 方案 2：execCommand('copy')，HTTP 站点也能用
  return Promise.resolve(fallbackCopy(text, okMsg, failMsg));
}

/** execCommand 降级复制（HTTP 下 Clipboard API 被禁时用） */
function fallbackCopy(text, okMsg, failMsg) {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    ta.setAttribute('readonly', '');
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (ok) { showToast(okMsg); return true; }
    showToast(failMsg || text);
    return false;
  } catch (e) {
    showToast(failMsg || text);
    return false;
  }
}

/** 显示群聊邀请信息（邀请码 + 邀请链接） */
function showGroupInvite(chatId) {
  const group = myGroups.find(g => getGroupChatId(g.id) === chatId);
  if (!group) { showToast('群聊信息不存在'); return; }
  const code = group.inviteCode || '';
  // 邀请链接 = 当前地址 + ?invite=邀请码
  const url = window.location.origin + window.location.pathname + '?invite=' + code;
  const text = '群聊「' + group.name + '」邀请\n邀请码：' + code + '\n邀请链接：' + url + '\n\n别人打开链接或输入邀请码即可加入';
  // 复制邀请链接（优先复制链接，比邀请码更方便直接点开）
  copyToClipboard(url, '邀请链接已复制，发给同学吧', text);
}

/** 显示群成员管理弹窗（可退出 / 踢人 / 解散） */
async function showGroupMembers(chatId) {
  const group = myGroups.find(g => getGroupChatId(g.id) === chatId);
  if (!group) { showToast('群聊信息不存在'); return; }
  const modal = document.getElementById('groupMembersModal');
  const listEl = document.getElementById('groupMembersList');
  const descEl = document.getElementById('groupMembersDesc');
  const actionsEl = document.getElementById('groupMembersActions');
  if (!modal || !listEl) return;

  const isOwner = group.ownerId === currentUser.id;
  const isAdmin = currentUser.isAdmin || currentUser.isSuperAdmin;
  const canManage = isOwner || isAdmin;

  descEl.textContent = '群聊「' + group.name + '」 · ' + (groupMembersCache[chatId] || 0) + ' 人';

  // 拉取成员列表
  let memberIds = [];
  try {
    memberIds = await CloudDB.getGroupMembers(group.id);
  } catch (err) {
    listEl.innerHTML = '<div style="text-align:center;color:var(--text-secondary);padding:16px;">加载成员失败</div>';
    modal.classList.add('active');
    return;
  }

  // 渲染成员列表
  listEl.innerHTML = memberIds.map(id => {
    const u = usersById.get(id);
    const name = u ? u.username : '（已注销）';
    const isMe = id === currentUser.id;
    const isThisOwner = id === group.ownerId;
    let actionHtml = '';
    if (canManage && !isMe && !isThisOwner) {
      actionHtml = `<button class="btn btn-outline btn-sm group-kick-btn" data-user-id="${escapeHtml(id)}">踢出</button>`;
    }
    const tag = isThisOwner ? '<span class="group-owner-tag">群主</span>' : '';
    return `
      <div class="group-member-row">
        <div class="group-member-name">${escapeHtml(name)}${isMe ? '（我）' : ''} ${tag}</div>
        ${actionHtml}
      </div>
    `;
  }).join('');

  // 底部操作按钮：所有人都能退出（群主退出会自动转让）；群主/管理员额外可解散
  let actionButtons = '<button class="btn btn-outline" id="groupMembersClose">关闭</button>';
  actionButtons += '<button class="btn btn-text" id="groupLeaveBtn" style="color:var(--danger);">退出群聊</button>';
  if (canManage) {
    actionButtons += '<button class="btn btn-text" id="groupDisbandBtn" style="color:var(--danger);">解散群聊</button>';
  }
  actionsEl.innerHTML = actionButtons;

  modal.classList.add('active');

  // 绑定踢人（事件委托）
  listEl.onclick = (e) => {
    const btn = e.target.closest('.group-kick-btn');
    if (!btn) return;
    const targetId = btn.dataset.userId;
    kickGroupMember(group, targetId);
  };

  // 关闭
  const closeBtn = document.getElementById('groupMembersClose');
  if (closeBtn) closeBtn.addEventListener('click', () => modal.classList.remove('active'));
  modal.onclick = (e) => { if (e.target === modal) modal.classList.remove('active'); };

  // 退出
  const leaveBtn = document.getElementById('groupLeaveBtn');
  if (leaveBtn) leaveBtn.addEventListener('click', () => leaveGroupAction(group));

  // 解散
  const disbandBtn = document.getElementById('groupDisbandBtn');
  if (disbandBtn) disbandBtn.addEventListener('click', () => disbandGroupAction(group));
}

/** 踢出群成员 */
async function kickGroupMember(group, targetId) {
  const target = usersById.get(targetId);
  const name = target ? target.username : '该成员';
  if (!confirm('确定把「' + name + '」踢出群聊吗？')) return;
  try {
    const res = await CloudDB.removeGroupMember(group.id, targetId, currentUser);
    if (!res.ok) { showToast(res.msg || '踢出失败'); return; }
    showToast('已把「' + name + '」踢出群聊');
    document.getElementById('groupMembersModal').classList.remove('active');
    await refreshMyGroups();
    await renderChatList();
    // 如果当前看的正是这个群，刷新成员数标题
    if (activeChatId === getGroupChatId(group.id)) renderChatMain();
  } catch (err) {
    showToast('踢出失败：' + err.message);
  }
}

/** 退出群聊（群主退出会自动转让给其他成员，无其他成员则解散空群） */
async function leaveGroupAction(group) {
  const isOwner = group.ownerId === currentUser.id;
  const tip = isOwner
    ? '你是群主，退出后群主会自动转让给其他成员（若群里没有别人则解散群聊）。\n确定退出「' + group.name + '」吗？'
    : '确定退出群聊「' + group.name + '」吗？';
  if (!confirm(tip)) return;
  try {
    const res = await CloudDB.leaveGroup(group.id, currentUser);
    if (!res.ok) { showToast(res.msg || '退出失败'); return; }
    const modal = document.getElementById('groupMembersModal');
    if (modal) modal.classList.remove('active');
    if (res.disbanded) {
      showToast('群里没有其他成员，群聊「' + group.name + '」已解散');
    } else if (res.transferredTo) {
      const u = usersById.get(res.transferredTo);
      showToast('已退出群聊，群主已转让给「' + (u ? u.username : '其他成员') + '」');
    } else {
      showToast('已退出群聊「' + group.name + '」');
    }
    await refreshMyGroups();
    await renderChatList();
    // 切回总群
    await selectChat('all');
  } catch (err) {
    showToast('退出失败：' + err.message);
  }
}

/** 解散群聊 */
async function disbandGroupAction(group) {
  if (!confirm('确定解散群聊「' + group.name + '」吗？\n解散后所有成员和聊天记录都会被删除，无法恢复！')) return;
  try {
    const res = await CloudDB.disbandGroup(group.id, currentUser);
    if (!res.ok) { showToast(res.msg || '解散失败'); return; }
    showToast('群聊「' + group.name + '」已解散');
    document.getElementById('groupMembersModal').classList.remove('active');
    await refreshMyGroups();
    await renderChatList();
    await selectChat('all');
  } catch (err) {
    showToast('解散失败：' + err.message);
  }
}

/** 处理 URL 里的 ?invite= 邀请码（点链接打开时自动加入） */
async function handleInviteFromUrl() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('invite');
  if (!code) return;
  // 去掉 URL 参数，避免刷新重复触发（保留 hash 路由不丢）
  window.history.replaceState({}, '', window.location.pathname + window.location.hash);
  try {
    const res = await CloudDB.joinGroupByInvite(code, currentUser);
    if (!res.ok) {
      showToast(res.msg || '加入失败');
      return;
    }
    showToast('已加入群聊「' + res.group.name + '」');
    await refreshMyGroups();
    await renderChatList();
    await selectChat(getGroupChatId(res.group.id));
  } catch (err) {
    showToast('加入失败：' + err.message);
  }
}

async function selectChat(chatId) {
  if (activeTab !== 'all') return;
  activeChatId = chatId;
  markChatSeen(chatId);
  if (mentionChats.delete(chatId)) {
    updateTabMentionDots();
  }
  renderChatMain();
  writeRoute(false); // 选中会话同步到地址栏（群聊/私聊可刷新、可分享）
  try {
    await refreshActiveMessages();
  } catch (err) {
    showToast('消息加载失败：' + err.message);
  }
}

function renderChatMain() {
  if (activeTab !== 'all') return;
  const main = document.getElementById('chatMain');
  if (!main) return;

  if (!activeChatId) {
    main.innerHTML = `<div class="chat-empty"><p style="font-size:16px;font-weight:600;">选择一个聊天开始对话</p></div>`;
    return;
  }

  let title = '总群';
  let sub = '';
  let subColor = '';
  if (activeChatId.startsWith('grp_')) {
    // 群聊：显示群名 + 成员数
    const group = myGroups.find(g => 'grp_' + g.id === activeChatId);
    title = group ? group.name : '群聊';
    const cnt = groupMembersCache[activeChatId];
    sub = (typeof cnt === 'number') ? cnt + ' 人' : '';
  } else if (activeChatId !== 'all') {
    const otherUser = usersCache.find(u =>
      u.id !== currentUser.id && getPrivateChatId(u.id) === activeChatId
    );
    if (otherUser) {
      title = otherUser.username;
      if (otherUser.banned) {
        sub = '（已封禁）';
      } else {
        const online = isUserOnline(otherUser);
        sub = online ? '在线' : '离线';
        subColor = online ? 'var(--primary)' : '#999';
      }
    }
  } else {
    sub = `${usersCache.length} 人`;
  }

  const muted = isUserMuted(currentUser) && !currentUser.isAdmin;
  lastMutedState = muted;
  const muteRemaining = muted ? getMuteRemaining(currentUser) : 0;

  main.innerHTML = `
    <div class="chat-main-header">
      <div>
        <div class="chat-main-title">${escapeHtml(title)}</div>
        <div class="chat-main-sub"${subColor ? ` style="color:${subColor};"` : ''}>${escapeHtml(sub)}</div>
      </div>
      <div style="display:flex;align-items:center;gap:8px;">
        ${activeChatId.startsWith('grp_') ? '<button class="btn btn-outline btn-sm" id="groupMembersBtn">成员</button>' : ''}
        ${activeChatId.startsWith('grp_') ? '<button class="btn btn-outline btn-sm" id="inviteBtn">邀请</button>' : ''}
        ${activeChatId.startsWith('grp_') ? '<button class="btn btn-text btn-sm" id="groupLeaveHeaderBtn" style="color:var(--danger);">退出群聊</button>' : ''}
        ${currentUser.isAdmin ? '<button class="btn btn-text" id="broadcastBtn" style="color:var(--danger);">发布广播</button>' : ''}
      </div>
    </div>
    <div class="chat-messages-wrap">
      <div class="chat-messages" id="messageArea"></div>
      ${scrollBottomBtnHtml('chatScrollBottomBtn')}
    </div>
    <div class="chat-input-area">
      <div class="chat-input-toolbar">
        ${muted ? `<span class="mute-notice">你被禁言了，剩余 ${muteRemaining} 分钟</span>` : '<span></span>'}
        <button class="btn btn-text ime-btn" id="imeBtn" title="麻雀输入法（NoiLinux 无中文输入法时用）" ${muted ? 'disabled' : ''}>🕊️ 麻雀</button>
      </div>
      <div class="chat-input-row">
        <textarea id="msgInput" data-ime-target placeholder="${muted ? '禁言中...' : '输入消息，回车发送（最多 200 字）'}"
                  ${muted ? 'disabled' : ''}></textarea>
        <div class="insert-wrap">
          <button class="btn btn-outline img-btn" id="insertBtn" title="插入图片 / 视频 / 语音 / 文件 / 链接" ${muted ? 'disabled' : ''}>＋</button>
          <div class="insert-menu" id="insertMenu">
            <button type="button" data-insert="image">🖼️ 图片</button>
            <button type="button" data-insert="video">🎬 视频</button>
            <button type="button" data-insert="audio">🎵 音频文件</button>
            <button type="button" data-insert="record">🎤 录语音</button>
            <button type="button" data-insert="file">📎 文件（≤1MB）</button>
            <button type="button" data-insert="url">🔗 链接 / B站</button>
          </div>
        </div>
        <input type="file" id="imgFileInput" accept="image/*" style="display:none;">
        <input type="file" id="videoFileInput" accept="video/*" style="display:none;">
        <input type="file" id="audioFileInput" accept="audio/*,.mp3,.wav,.m4a,.ogg,.flac,.webm" style="display:none;">
        <input type="file" id="chatFileInput" style="display:none;">
        <button class="btn btn-outline img-btn rp-tool-btn" id="rpBtn" title="发红包" ${muted ? 'disabled' : ''}>红包</button>
        <button class="btn btn-primary send-btn" id="sendBtn" ${muted ? 'disabled' : ''}>发送</button>
      </div>
    </div>
  `;

  renderMessages(activeMessages);
  // 消息区「回到底部」按钮（消息区随 Tab 重建，每次重新绑定）
  bindScrollBottom(document.getElementById('messageArea'), document.getElementById('chatScrollBottomBtn'));

  // 群聊邀请按钮
  const inviteBtn = document.getElementById('inviteBtn');
  if (inviteBtn) {
    inviteBtn.addEventListener('click', () => showGroupInvite(activeChatId));
  }

  // 群成员管理按钮
  const membersBtn = document.getElementById('groupMembersBtn');
  if (membersBtn) {
    membersBtn.addEventListener('click', () => showGroupMembers(activeChatId));
  }

  // 聊天头部直接退出群聊（不必点进成员弹窗）
  const leaveHeaderBtn = document.getElementById('groupLeaveHeaderBtn');
  if (leaveHeaderBtn) {
    leaveHeaderBtn.addEventListener('click', () => {
      const group = myGroups.find(g => getGroupChatId(g.id) === activeChatId);
      if (group) leaveGroupAction(group);
    });
  }

  // 发送按钮（每次重建 DOM 都重绑）
  const textarea = document.getElementById('msgInput');
  const sendBtn = document.getElementById('sendBtn');
  sendBtn.addEventListener('click', sendMessage);
  textarea.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
  });

  // 麻雀输入法入口（NoiLinux 无中文输入法时用，纯前端虚拟键盘）
  const imeBtn = document.getElementById('imeBtn');
  if (imeBtn) {
    imeBtn.addEventListener('click', () => {
      if (window.PkIME) {
        // 先把上屏目标指向聊天输入框，再切换面板
        textarea.focus();
        window.PkIME.toggle();
      } else {
        showToast('输入法模块未加载，请刷新页面');
      }
    });
  }

  // 插入菜单：图片 / 视频 / 音频 / 录音 / 链接 收进一个「＋」按钮（DOM 重建后重绑）
  const insertBtn = document.getElementById('insertBtn');
  const insertMenu = document.getElementById('insertMenu');
  const imgFileInput = document.getElementById('imgFileInput');
  const videoFileInput = document.getElementById('videoFileInput');
  const audioFileInput = document.getElementById('audioFileInput');
  const chatFileInput = document.getElementById('chatFileInput');
  if (insertBtn && insertMenu) {
    insertBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      insertMenu.classList.toggle('active');
    });
    insertMenu.addEventListener('click', (e) => {
      const item = e.target.closest('[data-insert]');
      if (!item) return;
      e.stopPropagation();
      insertMenu.classList.remove('active');
      const kind = item.dataset.insert;
      if (kind === 'image' && imgFileInput) imgFileInput.click();
      else if (kind === 'video' && videoFileInput) videoFileInput.click();
      else if (kind === 'audio' && audioFileInput) audioFileInput.click();
      else if (kind === 'file' && chatFileInput) chatFileInput.click();
      else if (kind === 'record') openRecordModal();
      else if (kind === 'url') showUrlModal();
    });
    // 点空白处关闭菜单（只绑定一次，避免每次重建输入框重复绑定）
    if (!window.__insertMenuDocBound) {
      document.addEventListener('click', () => {
        const m = document.getElementById('insertMenu');
        if (m) m.classList.remove('active');
      });
      window.__insertMenuDocBound = true;
    }
  }
  if (imgFileInput) {
    imgFileInput.addEventListener('change', () => {
      const file = imgFileInput.files && imgFileInput.files[0];
      if (file) sendImage(file);
      imgFileInput.value = ''; // 清空，允许重复选同一张
    });
  }
  if (videoFileInput) {
    videoFileInput.addEventListener('change', () => {
      const file = videoFileInput.files && videoFileInput.files[0];
      if (file) sendVideo(file);
      videoFileInput.value = ''; // 清空，允许重复选同一个
    });
  }
  if (audioFileInput) {
    audioFileInput.addEventListener('change', () => {
      const file = audioFileInput.files && audioFileInput.files[0];
      if (file) sendAudioBlob(file);
      audioFileInput.value = ''; // 清空，允许重复选同一个
    });
  }
  if (chatFileInput) {
    chatFileInput.addEventListener('change', () => {
      const file = chatFileInput.files && chatFileInput.files[0];
      if (file) sendChatFile(file);
      chatFileInput.value = ''; // 清空，允许重复选同一个
    });
  }

  // 红包按钮（DOM 重建后需重新绑定）
  const rpBtn = document.getElementById('rpBtn');
  if (rpBtn) {
    rpBtn.addEventListener('click', () => {
      if (currentUser.isAdmin || !isUserMuted(currentUser)) openRedpacketModal();
      else showToast('你被禁言了，无法发红包');
    });
  }

  // 管理员发布广播按钮（DOM 重建后需重新绑定）
  const broadcastBtn = document.getElementById('broadcastBtn');
  if (broadcastBtn) {
    broadcastBtn.addEventListener('click', () => {
      const modal = document.getElementById('broadcastModal');
      const textarea = document.getElementById('broadcastText');
      modal.classList.add('active');
      textarea.value = '';
      setTimeout(() => textarea.focus(), 200);
    });
  }
}

/** 离底部超过这个像素才显示「回到底部」按钮，避免轻微滚动就闪出来 */
const SCROLL_BOTTOM_SHOW_AFTER = 160;

/** 「回到底部」悬浮按钮（消息区 / 论坛共用） */
function scrollBottomBtnHtml(id) {
  return `<button type="button" class="scroll-bottom-btn hidden" id="${id}" title="回到底部" aria-label="回到底部">` +
    _svgIcon('<path d="M12 5v14"/><path d="M19 12l-7 7-7-7"/>') + '</button>';
}

/**
 * 把滚动容器和「回到底部」按钮绑在一起：
 * 滚动时离开底部超过阈值就显示按钮，点击平滑滚到底；滚动期间按钮随位置自动显隐。
 * 内容异步撑高时（图片/预览/新消息）由调用方 refreshScrollBottom() 重新判定。
 */
function bindScrollBottom(scroller, btn) {
  if (!scroller || !btn) return;
  const update = () => {
    const far = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > SCROLL_BOTTOM_SHOW_AFTER;
    btn.classList.toggle('hidden', !far);
  };
  scroller._sbUpdate = update;
  scroller.addEventListener('scroll', update, { passive: true });
  btn.addEventListener('click', () => {
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' });
    // 平滑滚动过程中 scroll 事件会继续修正显隐；先立刻隐藏避免停留一瞬
    btn.classList.add('hidden');
  });
  update();
}

/** 内容高度变化后重新判定「回到底部」按钮显隐 */
function refreshScrollBottom(scroller) {
  if (scroller && typeof scroller._sbUpdate === 'function') scroller._sbUpdate();
}

function isNearBottom() {
  const area = document.getElementById('messageArea');
  if (!area) return true;
  return area.scrollHeight - area.scrollTop - area.clientHeight < 150;
}

/**
 * 图片加载完成回调（兜底）：
 * 图片消息里的 <img> 异步加载，若用户本就在底部附近，图片加载完成后重新滚到底，
 * 避免刷新时图片撑高内容导致滚动停在半路。（图片按原始比例显示、不裁剪，因此不靠固定高度，靠此回调兜底）
 */
window.onChatImageLoad = function (img) {
  const area = document.getElementById('messageArea');
  if (!area) return;
  // 只在用户离底部很近时才追滚，避免打断用户往上翻看历史
  if (area.scrollHeight - area.scrollTop - area.clientHeight < 220) {
    area.scrollTo({ top: area.scrollHeight, behavior: 'smooth' });
  }
  // 图片撑高内容后，更新「回到底部」按钮显隐（翻历史时图片加载完按钮仍在）
  refreshScrollBottom(area);
};

/** 图片查看器：客户端内全屏放大预览（点图片不跳浏览器） */
let imageViewerEl = null;
function openImageViewer(src) {
  if (!imageViewerEl) {
    imageViewerEl = document.getElementById('imageViewer');
  }
  if (!imageViewerEl) return;
  const img = imageViewerEl.querySelector('.image-viewer-img');
  if (img) img.src = src;
  imageViewerEl.classList.add('active');
}

function closeImageViewer() {
  if (imageViewerEl) imageViewerEl.classList.remove('active');
}

function initImageViewer() {
  imageViewerEl = document.getElementById('imageViewer');
  if (!imageViewerEl) return;
  // 点遮罩任意处、点关闭按钮、按 ESC 都关闭
  imageViewerEl.addEventListener('click', closeImageViewer);
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && imageViewerEl.classList.contains('active')) {
      closeImageViewer();
    }
  });
}

function renderMessages(messages) {
  const area = document.getElementById('messageArea');
  if (!area) return;

  const currentCount = messages.length;
  const currentLastId = currentCount > 0 ? messages[currentCount - 1].id : '';
  // 一次遍历同时统计撤回数与红包领取数，避免每轮轮询多次全表扫描
  let currentRecalled = 0, currentRpClaimed = 0;
  for (let i = 0; i < currentCount; i++) {
    const m = messages[i];
    if (m.type === 'recall') { currentRecalled++; continue; }
    if (m.type === 'redpacket') {
      try { currentRpClaimed += Object.keys(JSON.parse(m.content).claimed || {}).length; }
      catch (e) { /* 红包数据损坏忽略，按 0 算 */ }
    }
  }
  // 签名带上最后一条的内容长度 + 红包领取总数：
  // 撤回/领红包只改 content、不改条数和 id，靠这个签名变化触发重绘
  const currentLastLen = currentCount > 0 ? String(messages[currentCount - 1].content || '').length : 0;

  const renderedCount = parseInt(area.dataset.messageCount || '0', 10);
  const renderedLastId = area.dataset.lastMessageId || '';
  const renderedRecalled = parseInt(area.dataset.recalledCount || '0', 10);
  const renderedLastLen = parseInt(area.dataset.lastContentLen || '0', 10);
  const renderedRpClaimed = parseInt(area.dataset.rpClaimedCount || '0', 10);

  if (currentCount === renderedCount && currentLastId === renderedLastId &&
      currentRecalled === renderedRecalled && currentLastLen === renderedLastLen &&
      currentRpClaimed === renderedRpClaimed) {
    return;
  }

  area.dataset.messageCount = String(currentCount);
  area.dataset.lastMessageId = currentLastId;
  area.dataset.recalledCount = String(currentRecalled);
  area.dataset.lastContentLen = String(currentLastLen);
  area.dataset.rpClaimedCount = String(currentRpClaimed);

  if (currentCount === 0) {
    area.innerHTML = `<div class="chat-empty" style="margin:auto;"><p>还没有消息，说点什么吧</p></div>`;
    return;
  }

  const shouldScroll = forceScrollNext || isNearBottom();
  forceScrollNext = false;

  // 增量追加：只在「纯尾部新增、条数变多、无撤回、DOM 条数对得上」时只插尾部，
  // 避免每来一条消息就销毁重建整张列表（长聊天记录时明显卡顿）
  const canAppend = renderedCount > 0 && currentCount > renderedCount &&
                    currentCount - renderedCount <= 20 && currentRecalled === renderedRecalled &&
                    currentRpClaimed === renderedRpClaimed &&
                    area.children.length === renderedCount;
  if (canAppend) {
    const frag = document.createDocumentFragment();
    for (let i = renderedCount; i < currentCount; i++) {
      const wrap = document.createElement('div');
      wrap.innerHTML = renderMessageHtml(messages[i]);
      while (wrap.firstChild) frag.appendChild(wrap.firstChild);
    }
    area.appendChild(frag);
  } else {
    // 全量重建会销毁所有 <video>/<audio>，导致正在看的视频强制回到开头。
    // 重建前按消息 id 记下播放进度与播放状态，重建后恢复。
    const mediaStates = captureMediaStates(area);
    area.innerHTML = messages.map(msg => renderMessageHtml(msg)).join('');
    restoreMediaStates(area, mediaStates);
  }

  // 异步加载 HTML / Markdown 文件预览内容（传入是否贴底，供预览撑开后补滚）
  hydrateFilePreviews(area, shouldScroll);

  // 平滑滚动；配合尾部增量追加，只插新消息不整表重绘
  if (shouldScroll) {
    area.scrollTo({ top: area.scrollHeight, behavior: 'smooth' });
    // 自动追底时按钮应隐藏，避免平滑滚动途中闪一下
    const sb = document.getElementById('chatScrollBottomBtn');
    if (sb) sb.classList.add('hidden');
  } else {
    // 停在上面翻历史时有新消息进来，内容变长，按钮可能需要显示
    refreshScrollBottom(area);
  }
}

/**
 * 记录消息区里视频/音频的播放进度与状态，用于全量重绘后恢复。
 * 只记「播过或正在播」的媒体，避免给所有消息都做无谓的 seek。
 * @param {HTMLElement} area - #messageArea
 * @returns {Map<string, {time:number, playing:boolean, volume:number, muted:boolean}>}
 */
function captureMediaStates(area) {
  const states = new Map();
  area.querySelectorAll('video[data-msg-id], audio[data-msg-id]').forEach(el => {
    if (el.currentTime > 0.1 || !el.paused) {
      states.set(el.dataset.msgId, {
        time: el.currentTime,
        playing: !el.paused,
        volume: el.volume,
        muted: el.muted,
      });
    }
  });
  return states;
}

/**
 * 按消息 id 恢复视频/音频播放位置；currentTime 需等元数据就绪后才生效。
 * 若原本在播放则续播（浏览器自动播放策略拦截时静默忽略）。
 */
function restoreMediaStates(area, states) {
  if (!states || !states.size) return;
  area.querySelectorAll('video[data-msg-id], audio[data-msg-id]').forEach(el => {
    const st = states.get(el.dataset.msgId);
    if (!st) return;
    el.volume = st.volume;
    el.muted = st.muted;
    const seek = () => {
      try { if (Math.abs(el.currentTime - st.time) > 0.2) el.currentTime = st.time; }
      catch (e) { /* 媒体尚未可 seek，忽略 */ }
      if (st.playing) el.play().catch(() => {});
    };
    if (el.readyState >= 1) seek();
    else el.addEventListener('loadedmetadata', seek, { once: true });
  });
}

/**
 * 拉取聊天中的 HTML / Markdown 文件并直接渲染：
 * - HTML：放进 <iframe sandbox="">（无 allow-scripts / allow-same-origin），纯展示不可执行脚本
 * - Markdown：走已做 XSS 转义的 parseMarkdown()
 */
async function hydrateFilePreviews(area, shouldScroll) {
  const nodes = area.querySelectorAll('.chat-file-preview[data-preview-state="pending"]');
  // 预览（iframe / Markdown）是异步撑开高度的：若渲染时用户本就贴着底部，
  // 内容到位后要补滚到底，否则会停在预览上方，下一轮轮询还会误判「不在底部」不再追滚。
  // 只在 shouldScroll 为真时补底，避免打断用户往上翻历史。
  const keepBottom = () => {
    if (shouldScroll && area.isConnected) area.scrollTop = area.scrollHeight;
    refreshScrollBottom(area);
  };
  nodes.forEach(node => {
    node.dataset.previewState = 'loading';
    const url = node.dataset.fileUrl || '';
    const ext = node.dataset.fileExt || '';
    let safeUrl;
    try { safeUrl = new URL(url, window.location.href); } catch (e) { safeUrl = null; }
    if (!safeUrl || safeUrl.origin !== window.location.origin) {
      node.innerHTML = '<div class="chat-file-preview-error">预览地址无效</div>';
      node.dataset.previewState = 'error';
      requestAnimationFrame(keepBottom);
      return;
    }
    fetch(safeUrl.href, { credentials: 'omit' })
      .then(res => { if (!res.ok) throw new Error('HTTP ' + res.status); return res.text(); })
      .then(text => {
        if (!node.isConnected) return;
        if (ext === 'html' || ext === 'htm') {
          const frame = document.createElement('iframe');
          frame.className = 'chat-file-html';
          frame.setAttribute('sandbox', '');
          frame.setAttribute('referrerpolicy', 'no-referrer');
          frame.srcdoc = text;
          // iframe 文档加载完成后高度才最终稳定，再补一次底
          frame.addEventListener('load', keepBottom, { once: true });
          node.innerHTML = '';
          node.appendChild(frame);
        } else {
          node.innerHTML = '<div class="md-body">' + ((typeof parseMarkdown === 'function')
            ? parseMarkdown(text, usernamesSet)
            : escapeHtml(text)) + '</div>';
        }
        node.dataset.previewState = 'done';
        requestAnimationFrame(keepBottom);
      })
      .catch(err => {
        if (!node.isConnected) return;
        node.innerHTML = '<div class="chat-file-preview-error">预览加载失败：' + escapeHtml(err.message) + '</div>';
        node.dataset.previewState = 'error';
        requestAnimationFrame(keepBottom);
      });
  });
}

// ========== 红包（服务端原子判定，前端只负责展示与调用） ==========

/** 红包消息卡片 HTML（content 是 JSON：total/count/mode/wish/claimed） */
function redpacketHtml(msg) {
  let data;
  try { data = JSON.parse(msg.content); }
  catch (e) { return '<div class="message-gift">🧧 红包</div>'; }

  const claimed = data.claimed || {};
  const claimedCount = Object.keys(claimed).length;
  const mine = claimed[currentUser.id];
  const usedUp = claimedCount >= data.count;
  let takers = '';
  Object.keys(claimed).forEach(uid => {
    const u = usersById.get(uid);
    takers += `<div class="rp-taker"><span>${escapeHtml(u ? u.username : '某同学')}</span><b>+${claimed[uid]}</b></div>`;
  });

  const opened = (mine != null || usedUp);
  let btnText = '🧧 拆红包';
  if (mine != null) btnText = '已领 ' + mine + ' 金币';
  else if (usedUp) btnText = '已领完';

  return `
    <div class="redpacket-card${opened ? ' rp-opened' : ''}" data-rp-id="${escapeHtml(msg.id)}">
      <div class="rp-main">
        <div class="rp-icon">🧧</div>
        <div class="rp-info">
          <div class="rp-wish">${escapeHtml(data.wish || '恭喜发财')}</div>
          <div class="rp-sub">${escapeHtml(msg.senderName)} 的红包 · ${claimedCount}/${data.count} 已领</div>
        </div>
        <button class="rp-btn" data-claim-rp="${escapeHtml(msg.id)}" ${opened ? 'disabled' : ''}>${btnText}</button>
      </div>
      ${(showRpTakers && takers) ? `<div class="rp-takers">${takers}</div>` : ''}
    </div>
  `;
}

/** 拆红包：调用服务端原子接口，成功后刷新消息与金币 */
async function claimRedpacketAction(msgId, btn) {
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  const oldText = btn.textContent;
  btn.textContent = '领取中…';
  try {
    const res = await CloudDB.claimRedpacket(msgId, currentUser);
    if (!res.ok) {
      showToast(res.msg || '领取失败');
      // 已领过/已领完：把服务端返回的金额显示出来，按钮保持禁用
      if (res.amount != null) { btn.textContent = '已领 ' + res.amount + ' 金币'; return; }
      btn.disabled = false;
      btn.textContent = oldText;
      return;
    }
    currentUser.coins = res.coins;
    setCurrentUser(currentUser);
    renderCoins();
    showToast('🎉 抢到 ' + res.amount + ' 金币！');
    forceScrollNext = true;
    await refreshActiveMessages();
  } catch (err) {
    showToast('领取失败：' + err.message);
    btn.disabled = false;
    btn.textContent = oldText;
  }
}

/** 打开发红包弹窗 */
function openRedpacketModal() {
  const old = document.getElementById('redpacketModal');
  if (old) old.remove();
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay active';
  overlay.id = 'redpacketModal';
  overlay.innerHTML = `
    <div class="modal rp-modal">
      <h2 class="modal-title">发红包</h2>
      <div class="form-item">
        <label>金币总数</label>
        <input class="input" id="rpTotal" type="number" min="0.1" step="0.1" placeholder="例如 10">
      </div>
      <div class="form-item">
        <label>红包个数</label>
        <input class="input" id="rpCount" type="number" min="1" max="100" step="1" value="1">
      </div>
      <div class="form-item">
        <label>分配方式</label>
        <select class="input" id="rpMode">
          <option value="lucky">拼手气（金额随机）</option>
          <option value="equal">等额（每个一样）</option>
        </select>
      </div>
      <div class="form-item">
        <label>祝福语</label>
        <input class="input" id="rpWish" maxlength="30" placeholder="恭喜发财" value="恭喜发财">
        <div class="rp-balance" id="rpBalance"></div>
      </div>
      <div class="modal-actions">
        <button class="btn btn-outline" id="rpCancel">取消</button>
        <button class="btn btn-primary" id="rpConfirm">塞钱进红包</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);
  const bal = document.getElementById('rpBalance');
  if (bal) bal.textContent = '我的余额：' + formatCoins(currentUser.coins || 0) + ' 金币';
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  document.getElementById('rpCancel').addEventListener('click', () => overlay.remove());
  document.getElementById('rpConfirm').addEventListener('click', async () => {
    const total = parseFloat(document.getElementById('rpTotal').value);
    const count = parseInt(document.getElementById('rpCount').value, 10);
    const mode = document.getElementById('rpMode').value;
    const wish = (document.getElementById('rpWish').value || '恭喜发财').trim();
    if (!(total > 0)) { showToast('请输入金币总数'); return; }
    if (!(count >= 1 && count <= 100)) { showToast('红包个数需在 1~100 之间'); return; }
    if (total < count * 0.1) { showToast('每个红包至少 0.1 金币'); return; }

    const confirmBtn = document.getElementById('rpConfirm');
    confirmBtn.disabled = true;
    try {
      const res = await CloudDB.addRedpacket(activeChatId, currentUser, { total, count, mode, wish });
      if (!res.ok) {
        showToast(res.msg || '发红包失败');
        await onAutoMuteError({ message: res.msg || '' });
        return;
      }
      currentUser.coins = res.coins;
      setCurrentUser(currentUser);
      renderCoins();
      overlay.remove();
      forceScrollNext = true;
      showToast('红包已发出，快让同学们来领');
      // 关键修复：发红包成功后，直接把服务端返回的红包消息插入当前列表并强制重绘。
      // 不再单纯依赖 refreshActiveMessages 里的「签名变化才重绘」判断——
      // 当消息数刚好到上限、或签名碰巧相同时，那条判断会跳过重绘，
      // 导致红包已写入数据库但页面不显示（Elements 里找不到 redpacket-card）。
      if (res.message && res.message.id) {
        const rp = res.message;
        if (!activeMessages.some(m => m.id === rp.id)) {
          activeMessages.push({
            id: rp.id, chatId: rp.chatId, senderId: rp.senderId,
            senderName: rp.senderName, senderAvatar: rp.senderAvatar,
            content: rp.content, type: 'redpacket', visibleTo: '',
            timestamp: rp.timestamp || Date.now(),
          });
        }
        // 清掉渲染签名，强制 renderMessages 走全量重建（含新红包）
        const areaEl = document.getElementById('messageArea');
        if (areaEl) {
          areaEl.dataset.messageCount = '0';
          areaEl.dataset.lastMessageId = '';
          areaEl.dataset.lastContentLen = '0';
          areaEl.dataset.rpClaimedCount = '0';
        }
        renderMessages(activeMessages);
      }
      await Promise.all([refreshActiveMessages(), refreshPreviews()]);
    } catch (err) {
      showToast('发红包失败：' + err.message);
    } finally {
      confirmBtn.disabled = false;
    }
  });
}

/**
 * 从一条消息里提取可存入链接夹的 { title, url }；没有可保存链接时返回 null。
 * 文件卡片取文件名 + 本站文件地址；媒体取直链；文本取第一个 http(s) 链接（Markdown 链接优先取显示文字）。
 */
function extractSaveLink(msg) {
  if (!msg || !msg.content) return null;
  const raw = String(msg.content);
  if (msg.type === 'file') {
    try {
      const meta = JSON.parse(raw);
      const u = new URL(meta.url, window.location.href);
      if (u.origin === window.location.origin && /^https?:$/.test(u.protocol)) {
        return { title: String(meta.name || u.pathname.split('/').pop() || '文件'), url: u.href };
      }
    } catch (e) { /* 非法文件消息，忽略 */ }
    return null;
  }
  if (msg.type === 'bilibili') {
    try {
      const u = new URL(raw, window.location.href);
      if (/^https?:$/.test(u.protocol)) return { title: 'B站视频', url: u.href };
    } catch (e) { /* 忽略 */ }
    return null;
  }
  if (['image', 'video', 'audio'].includes(msg.type)) {
    try {
      const u = new URL(raw, window.location.href);
      if (/^https?:$/.test(u.protocol)) {
        let name = '';
        try { name = decodeURIComponent(u.pathname.split('/').pop() || ''); } catch (e) { name = u.pathname.split('/').pop() || ''; }
        return { title: name || u.hostname, url: u.href };
      }
    } catch (e) { /* 忽略 */ }
    return null;
  }
  // 文本类消息：Markdown 链接 [文字](url) 优先，否则找第一个裸链接
  const md = raw.match(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/i);
  if (md) return { title: md[1], url: md[2] };
  const m = raw.match(/https?:\/\/[^\s<>"'，。！？；）】]+/i);
  if (m) return { title: '', url: m[0] }; // 标题留空，addUserLink 会自动用域名
  return null;
}

/** 一键把消息里的链接 / 文件存入当前用户的云端链接夹 */
async function saveMessageToLinks(msgId, btn) {
  if (!currentUser) return;
  const msg = (activeMessages || []).find(m => m.id === msgId);
  const info = extractSaveLink(msg);
  if (!info) { showToast('这条消息里没有可保存的链接'); return; }
  if (btn) { btn.disabled = true; btn.textContent = '保存中...'; }
  try {
    // 先查一次，避免重复收藏同一条链接
    const list = await CloudDB.getUserLinks(currentUser.id);
    if (list.some(x => x.url === info.url)) { showToast('链接夹里已经有了'); return; }
    const res = await CloudDB.addUserLink(currentUser.id, info.title, info.url);
    if (!res.ok) { showToast(res.msg || '保存失败'); return; }
    setCachedUserLinks(res.list);
    if (activeTab === 'profile') paintUserLinks(res.list);
    showToast('已存入链接夹');
  } catch (err) {
    if (!(await onAutoMuteError(err))) showToast('保存失败：' + err.message);
  } finally {
    if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = '📌 存链接'; }
  }
}

function renderMessageHtml(msg) {
  if (msg.type === 'recall') {
    return `<div class="message-recalled">${escapeHtml(msg.content)}</div>`;
  }
  // 转账系统提示：金色高亮显示，不带头像气泡
  if (msg.type === 'gift') {
    return `<div class="message-gift">🎁 ${escapeHtml(msg.content)}</div>`;
  }
  const isSelf = msg.senderId === currentUser.id;
  // 红包也像普通消息一样带发送者头像 / 名字 / 时间，只是内容换成红色卡片
  const isRedpacket = msg.type === 'redpacket';
  // 聊天内管理权限：真管理员，或购买了一日管理员且未到期
  const isAdmin = currentUser.isAdmin || currentUser.isDayAdmin;
  const sender = usersById.get(msg.senderId) || { role: 'user' };
  const senderAvatar = roleAvatarColor(sender);
  const senderNameColor = roleNameColor(sender);
  // 显示名：优先用「当前用户名」（按 senderId 实时查），这样改名后历史消息跟着变；
  // 查不到（用户已注销等）才回退到发送时的名字快照 msg.senderName。
  const displayName = (sender && sender.username) ? sender.username : msg.senderName;
  const initial = displayName.charAt(0).toUpperCase();
  let senderAvatarHtml = (sender && sender.avatarUrl)
    ? `<img class="message-avatar avatar-img" src="${escapeHtml(sender.avatarUrl)}" alt="${escapeHtml(initial)}" loading="lazy">`
    : `<div class="message-avatar" style="background: ${senderAvatar};">${initial}</div>`;
  if (sender && sender.avatarFrame) {
    const customFrame = findCustomFrame(sender.avatarFrame);
    if (customFrame) {
      senderAvatarHtml = customFrameWrap(senderAvatarHtml, customFrame);
    } else {
      senderAvatarHtml = `<span class="avatar-frame-wrap avatar-frame-${escapeHtml(sender.avatarFrame)}">${senderAvatarHtml}</span>`;
    }
  }

  let bubbleClass = 'message-bubble';
  let prefix = '';
  if (msg.type === 'broadcast') {
    prefix = '<span class="broadcast-tag">广播</span>';
  }
  if (msg.visibleTo) {
    prefix += '<span class="whisper-tag">悄悄话</span>';
  }
  let bubbleStyle = '';
  if (msg.type === 'broadcast') {
    bubbleStyle = 'background:#fff8e6;border:1px solid #ffe0a0;color:#8a6d00;';
  } else if (msg.visibleTo) {
    // 悄悄话：淡紫底色，跟普通消息区分开
    bubbleStyle = 'background:#f3eeff;border:1px solid #d8c8ff;color:#5b3fa8;';
  }
  // 消息框：只有普通消息套自定义气泡皮肤，广播/悄悄话保持各自原样
  // 气泡与头像共用 frameStyleSpec()，所以消息框也能用彩虹/光效等全部样式
  if (!bubbleStyle && !isRedpacket && sender && sender.bubbleFrame) {
    const cb = findCustomFrame(sender.bubbleFrame);
    if (cb && cb.type === 'bubble') {
      const spec = frameStyleSpecSafe(cb);
      bubbleClass += ' custom-bubble ' + spec.cls;
      bubbleStyle = `--bubble-border:${cb.color};--bubble-bg:${hexToRgba(cb.color, 0.10)};` + spec.style;
    }
  }

  const deleteBtn = isAdmin ? `<span class="message-delete" data-msg-id="${msg.id}" title="删除消息">×</span>` : '';
  const recallBtn = isSelf ? `<span class="message-recall" data-msg-id="${msg.id}" title="撤回消息">撤回</span>` : '';

  let contentHtml;
  if (msg.type === 'redpacket') {
    contentHtml = redpacketHtml(msg);
  } else if (msg.type === 'code') {
    contentHtml = '<pre class="code-block">' + escapeHtml(msg.content) + '</pre>';
  } else if (msg.type === 'image') {
    // 图片点击在客户端内放大预览（不再新开浏览器标签，避免 Edge/360 报毒）
    contentHtml = '<img class="chat-image" src="' + escapeHtml(msg.content) + '" alt="图片" loading="lazy" onload="onChatImageLoad(this)" data-img-src="' + escapeHtml(msg.content) + '">';
  } else if (msg.type === 'video') {
    contentHtml = '<video class="chat-video" data-msg-id="' + escapeHtml(msg.id) + '" src="' + escapeHtml(msg.content) + '" controls preload="metadata" playsinline></video>';
  } else if (msg.type === 'audio') {
    // 语音/音频消息：外链或上传的音频 URL，浏览器原生播放器
    contentHtml = '<div class="chat-audio-wrap"><span class="audio-tag">🎵 语音</span>'
      + '<audio class="chat-audio" data-msg-id="' + escapeHtml(msg.id) + '" src="' + escapeHtml(msg.content) + '" controls preload="metadata"></audio></div>';
  } else if (msg.type === 'bilibili') {
    // B站视频：官方 iframe 播放器（16:9 自适应，可全屏）
    contentHtml = '<iframe class="chat-bilibili" src="' + escapeHtml(ensureNoDanmaku(msg.content)) + '" scrolling="no" frameborder="0" framespacing="0" allowfullscreen="true" referrerpolicy="no-referrer"></iframe>';
  } else if (msg.type === 'markdown') {
    // Markdown 消息：走安全解析（所有内容转义，兼容 @ / #悄悄话 / 自动链接）
    contentHtml = '<div class="md-body">' + ((typeof parseMarkdown === 'function')
      ? parseMarkdown(msg.content, usernamesSet)
      : parseRichContent(msg.content, usernamesSet)) + '</div>'; // 旧缓存兜底
  } else if (msg.type === 'file') {
    let meta = null;
    try {
      const parsed = JSON.parse(msg.content);
      // 文件 URL 必须来自本站，避免数据库里被塞入 javascript: / 钓鱼外链
      const u = new URL(parsed.url, window.location.href);
      if (u.origin === window.location.origin) meta = parsed;
    } catch (e) { meta = null; }
    if (!meta) {
      contentHtml = parseRichContent(msg.content, usernamesSet);
    } else {
      const ext = String(meta.ext || '').toLowerCase();
      const isHtml = ext === 'html' || ext === 'htm';
      const isMd = ext === 'md' || ext === 'markdown';
      const icon = isHtml ? 'H' : (isMd ? 'M' : (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext) ? '包' : '文'));
      const label = isHtml ? 'HTML 预览' : (isMd ? 'Markdown 预览' : '文件');
      const fileName = String(meta.name || ('文件.' + ext));
      const downloadUrl = meta.url + (meta.url.includes('?') ? '&' : '?') + 'download=' + encodeURIComponent(fileName);
      contentHtml = `
        <div class="chat-file-card">
          <div class="chat-file-head">
            <div class="chat-file-icon">${escapeHtml(icon)}</div>
            <div class="chat-file-info">
              <div class="chat-file-name" title="${escapeHtml(fileName)}">${escapeHtml(fileName)}</div>
              <div class="chat-file-meta">${escapeHtml(label)} · ${escapeHtml(formatFileSize(meta.size || 0))}</div>
            </div>
            <a class="chat-file-download" href="${escapeHtml(downloadUrl)}" download="${escapeHtml(fileName)}">下载</a>
          </div>
          ${(isHtml || isMd)
            ? `<div class="chat-file-preview" data-preview-state="pending" data-file-url="${escapeHtml(meta.url)}" data-file-ext="${escapeHtml(ext)}">预览加载中...</div>`
            : ''}
        </div>
      `;
    }
  } else {
    contentHtml = parseRichContent(msg.content, usernamesSet);
  }

  const saveLinkInfo = extractSaveLink(msg);
  const saveLinkBtn = saveLinkInfo
    ? `<button type="button" class="msg-save-link" data-save-link-msg="${escapeHtml(msg.id)}" title="存入我的链接夹">📌 存链接</button>`
    : '';

  return `
    <div class="message ${isSelf ? 'self' : ''} ${msg.type === 'broadcast' ? 'broadcast' : ''}">
      <span class="message-avatar-tip" data-tip-user="${msg.senderId}">${senderAvatarHtml}</span>
      <div class="message-body">
        <div class="message-meta">
          <span class="message-name" data-tip-user="${msg.senderId}" style="${senderNameColor ? 'color:' + senderNameColor + ';' : ''}">${escapeHtml(displayName)}</span>
          <span>${formatTime(msg.timestamp)}</span>
          ${saveLinkBtn}
        </div>
        <div class="${bubbleClass}${isRedpacket ? ' redpacket-wrap' : ''}" style="${isRedpacket ? '' : bubbleStyle}">
          ${prefix}${contentHtml}
          ${deleteBtn}
          ${recallBtn}
        </div>
      </div>
    </div>
  `;
}

/**
 * 服务端因违禁词自动禁言后的统一处理：
 * 立刻同步本地禁言状态、重绘输入框 / 工单锁，不等下一轮轮询。
 * @returns {boolean} err 是否属于违禁词拦截
 */
async function onAutoMuteError(err) {
  const msg = String((err && err.message) || '');
  if (!msg.includes('违禁词')) return false;
  try {
    const muteUntil = await CloudDB.getMuteUntil(currentUser.id);
    currentUser.muteUntil = muteUntil;
    setCurrentUser(currentUser);
    if (activeTab === 'all' && activeChatId) {
      await selectChat(activeChatId); // 重绘禁言提示并锁住输入框
    } else if (activeTab === 'tickets') {
      updateTicketMuteState();
    }
  } catch (e) { /* 同步失败由定时轮询兜底 */ }
  return true;
}

async function sendMessage() {
  const textarea = document.getElementById('msgInput');
  const sendBtn = document.getElementById('sendBtn');
  if (!textarea || !sendBtn) return;
  const content = textarea.value.trim();
  if (!content) return;
  if (!currentUser.isAdmin && isUserMuted(currentUser)) {
    showToast('你被禁言了，无法发送消息');
    return;
  }
  if (content.length > 200) {
    showToast('消息最多 200 个字，当前 ' + content.length + ' 字');
    return;
  }
  sendBtn.disabled = true;
  try {
    // 转账「用户名%金币数量」：命中则走转账，不再当作普通消息
    const gift = parseGiftTransfer(content);
    if (gift) {
      const res = await CloudDB.transferCoins(currentUser, gift.username, gift.amount);
      if (!res.ok) { showToast(res.msg || '转账失败'); return; }
      currentUser.coins = res.coins;
      setCurrentUser(currentUser);
      renderCoins();
      // 发一条系统消息展示转账结果
      await CloudDB.addMessage(
        activeChatId, currentUser,
        currentUser.username + ' 送给 ' + res.toName + ' ' + res.amount + ' 金币',
        'gift', ''
      );
      textarea.value = '';
      textarea.focus();
      forceScrollNext = true;
      showToast('已送 ' + res.amount + ' 金币给 ' + res.toName);
      await Promise.all([refreshActiveMessages(), refreshPreviews()]);
      return;
    }

    // 原文提交：违禁词由服务端权威判定并自动禁言 5 分钟，前端不再偷偷替换成诗句
    // 解析 #用户名 定向目标
    const target = extractWhisperTarget(content);
    await CloudDB.addMessage(activeChatId, currentUser, content, 'text', target ? target.targetId : '');
    textarea.value = '';
    textarea.focus();
    forceScrollNext = true;
    await Promise.all([refreshActiveMessages(), refreshPreviews()]);
  } catch (err) {
    if (await onAutoMuteError(err)) showToast(err.message);
    else showToast('发送失败：' + err.message);
  } finally {
    sendBtn.disabled = false;
  }
}

async function deleteMessage(msgId) {
  try {
    await CloudDB.deleteMessage(msgId);
    forceScrollNext = true;
    await refreshActiveMessages();
    await refreshPreviews();
    showToast('已删除');
  } catch (err) {
    showToast('删除失败：' + err.message);
  }
}

/** 发送图片消息 */
async function sendImage(file) {
  if (!file) return;
  if (!currentUser.isAdmin && isUserMuted(currentUser)) {
    showToast('你被禁言了，无法发送图片');
    return;
  }
  if (file.size > 1024 * 1024) {
    showToast('图片不能超过 1MB');
    return;
  }
  showToast('图片上传中...');
  try {
    const url = await CloudDB.uploadChatImage(file);
    await CloudDB.addMessage(activeChatId, currentUser, url, 'image', '');
    forceScrollNext = true;
    await Promise.all([refreshActiveMessages(), refreshPreviews()]);
  } catch (err) {
    showToast('发送图片失败：' + err.message);
  }
}

async function sendVideo(file) {
  if (!file) return;
  if (!currentUser.isAdmin && isUserMuted(currentUser)) {
    showToast('你被禁言了，无法发送视频');
    return;
  }
  if (file.size > 1024 * 1024) {
    showToast('视频不能超过 1MB');
    return;
  }
  showToast('视频上传中...');
  try {
    const url = await CloudDB.uploadChatVideo(file);
    await CloudDB.addMessage(activeChatId, currentUser, url, 'video', '');
    forceScrollNext = true;
    await Promise.all([refreshActiveMessages(), refreshPreviews()]);
  } catch (err) {
    showToast('发送视频失败：' + err.message);
  }
}

// ========== 语音/音频发送 ==========

let _recorder = null;
let _recordStream = null;
let _recordChunks = [];
let _recordTimer = null;
let _recordSeconds = 0;
let _recordBlob = null;

/** 发送音频消息（本地音频文件 / MediaRecorder 录出的 Blob） */
async function sendAudioBlob(blob) {
  if (!blob) return;
  if (!currentUser.isAdmin && isUserMuted(currentUser)) {
    showToast('你被禁言了，无法发送语音');
    return;
  }
  if (blob.size > 1024 * 1024) {
    showToast('语音/音频不能超过 1MB，可压缩后再发');
    return;
  }
  showToast('语音上传中...');
  try {
    const url = await CloudDB.uploadChatAudio(blob);
    await CloudDB.addMessage(activeChatId, currentUser, url, 'audio', '');
    forceScrollNext = true;
    await Promise.all([refreshActiveMessages(), refreshPreviews()]);
  } catch (err) {
    showToast('发送语音失败：' + err.message);
  }
}

// ========== 聊天文件（≤1MB，HTML / Markdown 直接渲染） ==========

/** 发送聊天文件：上传后以 type='file' 发一条带元信息 JSON 的消息 */
async function sendChatFile(file) {
  if (!file) return;
  if (!currentUser.isAdmin && isUserMuted(currentUser)) {
    showToast('你被禁言了，无法发送文件');
    return;
  }
  if (file.size > 1024 * 1024) {
    showToast('文件不能超过 1MB');
    return;
  }
  showToast('文件上传中...');
  try {
    const meta = await CloudDB.uploadChatFile(file);
    // 文件名原文提交，服务端检查文件名并权威禁言
    await CloudDB.addMessage(activeChatId, currentUser, JSON.stringify({
      name: meta.name, url: meta.url, size: meta.size, ext: meta.ext,
    }), 'file', '');
    forceScrollNext = true;
    await Promise.all([refreshActiveMessages(), refreshPreviews()]);
  } catch (err) {
    if (await onAutoMuteError(err)) showToast(err.message);
    else showToast('发送文件失败：' + err.message);
  }
}

/** 打开录音弹窗；纯 HTTP 页面浏览器不给麦克风权限时给出明确降级提示 */
function openRecordModal() {
  if (!currentUser.isAdmin && isUserMuted(currentUser)) {
    showToast('你被禁言了，无法发送语音');
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
    showToast('当前页面不是 HTTPS，浏览器不允许在线录音；可用「音频文件」上传或「音频外链」');
    return;
  }
  let modal = document.getElementById('recordModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.className = 'modal-overlay';
    modal.id = 'recordModal';
    modal.innerHTML = `
      <div class="modal">
        <h2 class="modal-title">🎤 录制语音</h2>
        <p class="modal-desc">最长 30 秒，不超过 1MB；录完可直接发送，也可以重录</p>
        <div class="record-status"><span class="record-dot" id="recordDot"></span><span id="recordTime">00:00</span></div>
        <div class="modal-actions">
          <button class="btn btn-outline" id="recordCancel">关闭</button>
          <button class="btn btn-outline" id="recordToggle">开始录音</button>
          <button class="btn btn-primary" id="recordSend" disabled>发送语音</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => { if (e.target === modal) closeRecordModal(); });
    document.getElementById('recordCancel').addEventListener('click', closeRecordModal);
    document.getElementById('recordToggle').addEventListener('click', toggleRecord);
    document.getElementById('recordSend').addEventListener('click', async () => {
      const blob = _recordBlob;
      closeRecordModal();
      if (blob) await sendAudioBlob(blob);
    });
  }
  stopRecording();
  _recordBlob = null;
  modal.classList.add('active');
  document.getElementById('recordTime').textContent = '00:00';
  document.getElementById('recordDot').classList.remove('recording');
  document.getElementById('recordToggle').textContent = '开始录音';
  document.getElementById('recordSend').disabled = true;
}

function closeRecordModal() {
  stopRecording();
  const modal = document.getElementById('recordModal');
  if (modal) modal.classList.remove('active');
}

/** 开始 / 停止录音 */
async function toggleRecord() {
  const toggleBtn = document.getElementById('recordToggle');
  const sendBtn = document.getElementById('recordSend');
  const dot = document.getElementById('recordDot');
  const timeEl = document.getElementById('recordTime');
  if (_recorder && _recorder.state === 'recording') {
    stopRecording();
    if (toggleBtn) toggleBtn.textContent = '重新录音';
    if (sendBtn) sendBtn.disabled = !_recordBlob;
    return;
  }
  try {
    _recordStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    // 优先 opus 编码（体积小、通用），不支持就用浏览器默认
    const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
    const mime = candidates.find(m => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) || '';
    const rec = mime ? new MediaRecorder(_recordStream, { mimeType: mime }) : new MediaRecorder(_recordStream);
    _recorder = rec;
    _recordChunks = [];
    _recordBlob = null;
    _recordSeconds = 0;
    if (timeEl) timeEl.textContent = '00:00';
    if (dot) dot.classList.add('recording');
    rec.ondataavailable = (e) => { if (e.data && e.data.size) _recordChunks.push(e.data); };
    rec.onstop = () => {
      _recordBlob = new Blob(_recordChunks, { type: rec.mimeType || 'audio/webm' });
      clearInterval(_recordTimer);
      releaseRecordStream();
      const btn = document.getElementById('recordSend');
      if (btn) btn.disabled = !_recordBlob;
    };
    rec.start();
    if (toggleBtn) toggleBtn.textContent = '停止录音';
    if (sendBtn) sendBtn.disabled = true;
    _recordTimer = setInterval(() => {
      _recordSeconds++;
      const mm = String(Math.floor(_recordSeconds / 60)).padStart(2, '0');
      const ss = String(_recordSeconds % 60).padStart(2, '0');
      if (timeEl) timeEl.textContent = mm + ':' + ss;
      if (_recordSeconds >= 30) toggleRecord(); // 单次最长 30 秒
    }, 1000);
  } catch (err) {
    showToast('无法使用麦克风：' + (err.message || '请检查权限') + '；可改用「音频文件」上传');
    stopRecording();
  }
}

function releaseRecordStream() {
  if (_recordStream) {
    _recordStream.getTracks().forEach(t => t.stop());
    _recordStream = null;
  }
}

function stopRecording() {
  clearInterval(_recordTimer);
  _recordTimer = null;
  if (_recorder && _recorder.state === 'recording') {
    try { _recorder.stop(); } catch (e) { /* 忽略 */ }
  }
  _recorder = null;
  releaseRecordStream();
  const dot = document.getElementById('recordDot');
  if (dot) dot.classList.remove('recording');
}

// ========== 网址插入图片/视频/音频 ==========

/** 判断一个 URL 结尾是不是图片/视频/音频扩展名，返回 'image' | 'video' | 'audio' | null */
function detectUrlMediaType(url) {
  try {
    const path = new URL(url).pathname.toLowerCase();
    const imgExt = /\.(png|jpe?g|gif|webp|bmp|svg|avif|ico)$/;
    const audExt = /\.(mp3|wav|m4a|aac|flac|opus|oga|ogg)$/;
    const vidExt = /\.(mp4|webm|ogv|mov|m4v)$/;
    if (audExt.test(path)) return 'audio';
    if (vidExt.test(path)) return 'video';
    if (imgExt.test(path)) return 'image';
  } catch (e) { /* 非法 URL，返回 null */ }
  return null;
}

/**
 * 识别 B站视频链接，返回官方 iframe 播放器地址；不是 B站链接返回 null。
 * B站视频不能直接当 <video> 源（是网页 + 防盗链），必须用官方 player 嵌入。
 * 支持：
 *   https://www.bilibili.com/video/BV1xx411c7mD/     → bvid
 *   https://m.bilibili.com/video/BV1xx411c7mD        → bvid
 *   https://www.bilibili.com/video/av170001          → aid
 *   ?p=2 分P → page=2
 * 不支持 b23.tv 短链（前端跨域拿不到真实地址），会返回 null 走提示。
 */
function detectBilibili(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    // 只认 bilibili.com 及其子域（www / m 等）
    if (host !== 'bilibili.com' && !host.endsWith('.bilibili.com')) return null;

    let bvid = '';
    let aid = '';
    // 标准视频页路径 /video/BVxxx 或 /video/av170001
    const mBv = u.pathname.match(/\/video\/(BV[0-9A-Za-z]{10})/i);
    if (mBv) bvid = mBv[1];
    const mAv = u.pathname.match(/\/video\/av(\d+)/i);
    if (mAv) aid = mAv[1];
    // 有些链接把 bvid 放在 query 里
    if (!bvid && !aid) {
      const mq = u.search.match(/(?:bvid=)(BV[0-9A-Za-z]{10})/i);
      if (mq) bvid = mq[1];
    }
    if (!bvid && !aid) return null;

    // 分P：?p=2 → page=2
    const p = u.searchParams.get('p');
    const page = (p && /^\d+$/.test(p)) ? parseInt(p, 10) : 1;

    const idParam = bvid ? ('bvid=' + bvid) : ('aid=' + aid);
    return 'https://player.bilibili.com/player.html?' + idParam + '&page=' + page + '&high_quality=1&danmaku=0';
  } catch (e) { return null; }
}

/** 确保 B站播放器地址默认关闭弹幕（覆盖历史消息；若已显式设置 danmaku 则尊重原值） */
function ensureNoDanmaku(src) {
  try {
    if (/[?&]danmaku=/.test(src)) return src;
    return src + (src.indexOf('?') >= 0 ? '&' : '?') + 'danmaku=0';
  } catch (e) { return src; }
}

/** 打开「输入网址」弹窗 */
function showUrlModal() {
  if (!currentUser.isAdmin && isUserMuted(currentUser)) {
    showToast('你被禁言了，无法发送');
    return;
  }
  // 复用已有的广播弹窗容器，还是单独建一个？这里动态建一个轻量弹窗
  let modal = document.getElementById('urlModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.className = 'modal-overlay';
    modal.id = 'urlModal';
    modal.innerHTML = `
      <div class="modal">
        <h2 class="modal-title">插入图片 / 视频 / 音频</h2>
        <p class="modal-desc">粘贴网址自动识别：图片、视频、音频直链，或 B站视频链接（会自动嵌入播放器）</p>
        <div class="form-item" style="margin:16px 0;">
          <label>网址</label>
          <input type="text" class="input" id="urlInput" placeholder="图片 .jpg / 视频 .mp4 / 音频 .mp3 / B站 bilibili.com/video/..." autocomplete="off">
        </div>
        <div class="form-item" style="margin:8px 0 16px;">
          <label>类型</label>
          <select class="input" id="urlTypeSel">
            <option value="auto">自动识别</option>
            <option value="image">图片</option>
            <option value="video">视频</option>
            <option value="audio">音频 / 语音</option>
          </select>
        </div>
        <div class="modal-actions">
          <button class="btn btn-outline" id="urlCancel">取消</button>
          <button class="btn btn-primary" id="urlConfirm">插入</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);

    // 点击遮罩或取消关闭
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeUrlModal();
    });
    document.getElementById('urlCancel').addEventListener('click', closeUrlModal);
    document.getElementById('urlConfirm').addEventListener('click', confirmUrlSend);
    document.getElementById('urlInput').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') confirmUrlSend();
    });
  }
  modal.classList.add('active');
  const input = document.getElementById('urlInput');
  input.value = '';
  document.getElementById('urlTypeSel').value = 'auto';
  setTimeout(() => input.focus(), 100);
}

function closeUrlModal() {
  const modal = document.getElementById('urlModal');
  if (modal) modal.classList.remove('active');
}

/** 确认发送网址 */
async function confirmUrlSend() {
  const input = document.getElementById('urlInput');
  const typeSel = document.getElementById('urlTypeSel');
  const raw = input.value.trim();
  if (!raw) { showToast('请输入网址'); return; }

  // 校验 URL 格式（只允许 http/https）
  let url;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error();
    url = u.href;
  } catch (e) {
    showToast('网址格式不对，请以 http:// 或 https:// 开头');
    return;
  }

  // B站视频链接：用官方 iframe 播放器嵌入（不能直接当 <video> 源）
  const biliPlayer = detectBilibili(url);
  if (biliPlayer) {
    if (!currentUser.isAdmin && isUserMuted(currentUser)) {
      showToast('你被禁言了，无法发送');
      return;
    }
    closeUrlModal();
    showToast('插入 B站视频...');
    try {
      // content 存播放器地址，type 标记为 bilibili
      await CloudDB.addMessage(activeChatId, currentUser, biliPlayer, 'bilibili', '');
      forceScrollNext = true;
      await Promise.all([refreshActiveMessages(), refreshPreviews()]);
    } catch (err) {
      showToast('发送失败：' + err.message);
    }
    return;
  }

  // 决定类型：手动指定优先，否则按扩展名自动识别
  let type = typeSel.value;
  if (type === 'auto') {
    type = detectUrlMediaType(url);
    if (!type) { showToast('无法识别类型。若是 B站视频，请粘贴完整的 bilibili.com 视频链接（不要用 b23.tv 短链）'); return; }
  }

  if (!currentUser.isAdmin && isUserMuted(currentUser)) {
    showToast('你被禁言了，无法发送');
    return;
  }

  closeUrlModal();
  showToast(type === 'image' ? '插入图片...' : (type === 'audio' ? '插入音频...' : '插入视频...'));
  try {
    await CloudDB.addMessage(activeChatId, currentUser, url, type, '');
    forceScrollNext = true;
    await Promise.all([refreshActiveMessages(), refreshPreviews()]);
  } catch (err) {
    showToast('发送失败：' + err.message);
  }
}

async function recallMessage(msgId) {
  if (!confirm('确定撤回这条消息？撤回后所有人都会看到"撤回了一条消息"的提示')) return;
  // 撤回前先拿到原内容，撤回成功后自动填回输入框，方便修改重发
  const original = activeMessages.find(m => m.id === msgId);
  try {
    await CloudDB.recallMessage(msgId, currentUser);
    await refreshActiveMessages();
    await refreshPreviews();
    showToast('已撤回');
    // 文字类消息撤回后，把原内容填回输入框；图片消息无文字，跳过
    if (original && !['image', 'video', 'audio', 'bilibili'].includes(original.type) && original.content) {
      const ta = document.getElementById('msgInput');
      if (ta) {
        ta.value = original.content;
        ta.focus();
        // 光标移到末尾
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }
    }
  } catch (err) {
    showToast('撤回失败：' + err.message);
  }
}

// ========== 用户 Tab ==========

async function refreshUsersGrid() {
  if (activeTab !== 'users') return;
  const wrap = document.getElementById('usersPage');
  if (!wrap) return;
  if (usersSubTab === 'memorial') {
    await refreshMemorialPage();
    return;
  }

  // 按金币降序，自己始终在最前
  const sorted = [...usersCache].sort((a, b) => {
    if (a.id === currentUser.id) return -1;
    if (b.id === currentUser.id) return 1;
    return (b.coins || 0) - (a.coins || 0);
  });

  // 签名：内容没变就跳过 DOM 重建（含在线状态，状态变了也要重绘）
  const sig = JSON.stringify(sorted.map(u => [u.id, u.username, u.coins, u.role, u.banned, u.avatarUrl, u.bio, isUserOnline(u)]));
  if (sig === lastUsersGridSig) return;
  lastUsersGridSig = sig;

  const onlineCount = usersCache.filter(u => isUserOnline(u)).length;

  wrap.innerHTML = `
    ${usersSubTabsHtml('list')}
    <div class="users-page-header">
      <div class="users-page-title">成员列表</div>
      <input type="text" class="users-page-search" id="usersSearchInput" placeholder="搜索用户名...">
    </div>
    <div class="users-stats-bar">
      <div class="stat-card">
        <div class="stat-num">${usersCache.length}</div>
        <div class="stat-label">总用户</div>
      </div>
      <div class="stat-card">
        <div class="stat-num" style="color:var(--primary);">${onlineCount}</div>
        <div class="stat-label">在线用户</div>
      </div>
    </div>
    <br>
    <div class="user-rows" id="usersGrid"></div>
  `;
  const grid = document.getElementById('usersGrid');
  const searchInput = document.getElementById('usersSearchInput');

  const kw = searchInput.value.trim().toLowerCase();
  const filtered = kw
    ? sorted.filter(u => u.username.toLowerCase().includes(kw))
    : sorted;

  // 横向列表行（UI）：头像 | 名称 | 简介(中间) | 金币 | 在线状态 | 私聊按钮
  grid.innerHTML = filtered.map(user => {
    const isSelf = user.id === currentUser.id;
    const banned = user.banned;
    const online = isUserOnline(user);
    const hasMention = !isSelf && mentionChats.has(getPrivateChatId(user.id));
    return `
      <div class="user-row ${isSelf ? 'self' : ''} ${banned ? 'banned' : ''}" data-user-id="${user.id}" data-profile="${isSelf ? '0' : '1'}" data-tip-user="${user.id}">
        <div class="user-row-avatar-wrap">
          ${avatarHtml(user, 'user-row-avatar')}
          <span class="online-dot ${online ? 'online' : ''}"></span>
        </div>
        <div class="user-row-name">
          <span class="user-row-name-text">${escapeHtml(user.username)}${isSelf ? '（我）' : ''}</span>
          <span class="user-row-role" style="background:${roleAvatarColor(user)};">${roleName(user)}</span>
          ${banned ? '<span class="user-row-banned">已封禁</span>' : ''}
        </div>
        <div class="user-row-bio" title="${escapeHtml(user.bio || '')}">${user.bio ? escapeHtml(user.bio) : ''}</div>
        <div class="user-row-coins">${formatCoins(user.coins || 0)} 金币</div>
        <div class="user-row-online ${online ? 'on' : 'off'}">${online ? '在线' : '离线'}</div>
        ${!isSelf ? `
          <button class="user-card-pm-btn" data-user-id="${user.id}">
            私聊
            ${hasMention ? '<span class="mention-dot" title="有人 @你"></span>' : ''}
          </button>
        ` : '<div class="user-row-pm-space"></div>'}
      </div>
    `;
  }).join('');

  // 搜索框事件（DOM 重建后需重绑）
  searchInput.addEventListener('input', () => {
    // 触发重渲染（不走签名短路）
    lastUsersGridSig = '';
    refreshUsersGrid();
  });
  bindUsersSubTabs(wrap);
}

// ========== 留念册（用户 Tab 子标签，谁都能发，管理员审核后全员可见） ==========

function usersSubTabsHtml(active) {
  return `
    <div class="users-subtabs" id="usersSubTabs">
      <button type="button" class="users-subtab ${active === 'list' ? 'active' : ''}" data-subtab="list">成员列表</button>
      <button type="button" class="users-subtab ${active === 'memorial' ? 'active' : ''}" data-subtab="memorial">📖 留念册</button>
    </div>
  `;
}

function bindUsersSubTabs(wrap) {
  const bar = wrap.querySelector('.users-subtabs');
  if (!bar) return;
  bar.addEventListener('click', e => {
    const btn = e.target.closest('[data-subtab]');
    if (!btn) return;
    usersSubTab = btn.dataset.subtab;
    lastUsersGridSig = '';
    lastMemorialsSig = '';
    writeRoute(false); // 留念册 / 成员列表区分到 URL
    refreshUsersGrid();
  });
}

function clearMemorialImage() {
  memorialImageUrl = '';
  const box = document.getElementById('memorialImagePreview');
  if (box) { box.hidden = true; box.innerHTML = ''; }
}

function bindMemorialCompose() {
  const input = document.getElementById('memorialInput');
  const count = document.getElementById('memorialCount');
  const imgBtn = document.getElementById('memorialImgBtn');
  const imgInput = document.getElementById('memorialImgInput');
  const submitBtn = document.getElementById('memorialSubmitBtn');
  if (!input || !submitBtn) return;

  memorialImageUrl = '';
  input.addEventListener('input', () => {
    if (count) count.textContent = input.value.length + ' / 200';
  });

  if (imgBtn && imgInput) {
    imgBtn.addEventListener('click', () => imgInput.click());
    imgInput.addEventListener('change', async () => {
      const file = imgInput.files && imgInput.files[0];
      imgInput.value = ''; // 允许重复选同一张
      if (!file) return;
      if (file.size > 1024 * 1024) { showToast('图片不能超过 1MB'); return; }
      if (!/^image\//.test(file.type)) { showToast('只能选择图片文件'); return; }
      imgBtn.disabled = true;
      try {
        const url = await CloudDB.uploadChatImage(file);
        memorialImageUrl = url;
        const box = document.getElementById('memorialImagePreview');
        if (box) {
          box.hidden = false;
          box.innerHTML = `<img src="${escapeHtml(url)}" alt="待提交图片"><button type="button" id="memorialImgRemove" title="移除图片">×</button>`;
          document.getElementById('memorialImgRemove').addEventListener('click', clearMemorialImage);
        }
        showToast('图片已添加，点「提交审核」发布');
      } catch (err) {
        showToast('图片上传失败：' + err.message);
      } finally {
        imgBtn.disabled = false;
      }
    });
  }

  submitBtn.addEventListener('click', async () => {
    const text = input.value.trim();
    if (!text && !memorialImageUrl) { showToast('请写下留言或附带一张图片'); return; }
    if (text.length > 200) { showToast('留言最多 200 字'); return; }
    submitBtn.disabled = true;
    try {
      await CloudDB.addMemorial(currentUser, text, memorialImageUrl);
      input.value = '';
      if (count) count.textContent = '0 / 200';
      clearMemorialImage();
      lastMemorialsSig = '';
      await refreshMemorialPage();
      showToast('已提交，等管理员审核');
    } catch (err) {
      showToast('提交失败：' + err.message);
    } finally {
      submitBtn.disabled = false;
    }
  });
}

async function refreshMemorialPage() {
  if (activeTab !== 'users' || usersSubTab !== 'memorial') return;
  const wrap = document.getElementById('usersPage');
  if (!wrap) return;

  let all = [];
  try { all = await CloudDB.getMemorials(); } catch (err) { /* 静默，轮询兜底 */ }
  memorialsCache = all;
  const approved = all.filter(m => m.status === 'approved')
    .sort((a, b) => b.createdAt - a.createdAt);
  const mine = all.filter(m => m.authorId === currentUser.id)
    .sort((a, b) => b.createdAt - a.createdAt);

  // 签名只含数据，不含输入框：轮询时不会重建 DOM、不会打断正在输入的内容
  const sig = JSON.stringify([approved, mine]);
  if (sig === lastMemorialsSig) return;
  lastMemorialsSig = sig;

  wrap.innerHTML = `
    ${usersSubTabsHtml('memorial')}
    <div class="memorial-wrap">
      <div class="memorial-compose">
        <div class="memorial-compose-head">
          <div class="memorial-title">📖 留念册</div>
          <div class="memorial-sub">写下想留下来的一刻，管理员审核通过后大家都能看到</div>
        </div>
        <textarea id="memorialInput" class="memorial-input" data-ime-target
                  placeholder="写一句留言，或附上一张照片…（最多 200 字）" maxlength="200"></textarea>
        <div class="memorial-image-preview" id="memorialImagePreview" hidden></div>
        <div class="memorial-compose-bar">
          <span class="memorial-count" id="memorialCount">0 / 200</span>
          <div class="memorial-compose-actions">
            <button type="button" class="btn btn-outline btn-sm" id="memorialImgBtn">🖼️ 附带图片（≤1MB）</button>
            <input type="file" id="memorialImgInput" accept="image/*" style="display:none;">
            <button type="button" class="btn btn-primary btn-sm" id="memorialSubmitBtn">提交审核</button>
          </div>
        </div>
      </div>
      ${mine.length ? `
        <div class="memorial-section">
          <div class="memorial-section-title">我的投稿</div>
          <div class="memorial-mine-list">
            ${mine.map(m => `
              <div class="memorial-mine-item">
                <span class="memorial-badge ${escapeHtml(m.status)}">${m.status === 'approved' ? '已通过' : m.status === 'rejected' ? '未通过' : '待审核'}</span>
                <span class="memorial-mine-text">${escapeHtml(m.content || (m.imageUrl ? '[图片]' : ''))}</span>
                <span class="memorial-mine-date">${formatTime(m.createdAt)}</span>
              </div>
            `).join('')}
          </div>
        </div>
      ` : ''}
      <div class="memorial-section">
        <div class="memorial-section-title">大家的留念（${approved.length}）</div>
        ${approved.length ? `
          <div class="memorial-grid">
            ${approved.map(m => `
              <div class="memorial-card">
                ${m.imageUrl ? `<img class="memorial-card-img" src="${escapeHtml(m.imageUrl)}" alt="留念图片" loading="lazy">` : ''}
                <div class="memorial-card-body">
                  ${m.content ? `<div class="memorial-card-text">${escapeHtml(m.content).replace(/\n/g, '<br>')}</div>` : ''}
                  <div class="memorial-card-meta">
                    <span class="memorial-card-author" data-tip-user="${escapeHtml(m.authorId)}">${escapeHtml(m.authorName || '某同学')}</span>
                    <span>${formatTime(m.createdAt)}</span>
                  </div>
                </div>
              </div>
            `).join('')}
          </div>
        ` : '<div class="chat-empty"><p>还没有留念，来写下第一条吧</p></div>'}
      </div>
    </div>
  `;
  bindUsersSubTabs(wrap);
  bindMemorialCompose();
}

// ========== 论坛 Tab（分类 / 发帖 HTML 或 Markdown / 评论与回复评论） ==========

/** 分类 key → 显示名 */
function forumCategoryLabel(key) {
  const c = FORUM_CATEGORIES.find(x => x.key === key);
  return c ? c.label : '综合讨论';
}

/** 帖子正文的纯文本摘要（去代码块、HTML 标签与常见 MD 标记） */
/** 列表预览摘要：纯文本提取。HTML 帖先去 head/style/script 整块，避免 CSS/JS 代码进预览 */
function forumSummary(post) {
  let s = String(post.content || '');
  if (post.format === 'html') {
    const body = s.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    if (body) s = body[1];
    s = s.replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<head[\s\S]*?<\/head>/gi, ' ');
  } else {
    s = s.replace(/```[\s\S]*?```/g, ' [代码] ');
  }
  return s
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[#>*_`~\[\]()!]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/**
 * 给 HTML 帖注入 CSP 头（写在 srcdoc 最前，优先于帖子里的任何脚本）：
 * - 允许内联脚本运行，页面可以写动画、小游戏等交互效果
 * - connect-src 'none'：禁止 fetch / XHR / WebSocket / sendBeacon，碰不到 /api/write 和数据库
 * - 不设 allow-same-origin（见下方 iframe sandbox）：脚本处于独立不透明源，拿不到 Cookie、localStorage 和父页面 DOM
 * - 禁止表单提交、顶层跳转、弹窗、再嵌 iframe、下载
 */
function forumSandboxDoc(content) {
  const csp = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; " +
    "img-src data: blob: https:; font-src data:; media-src data: blob:; " +
    "connect-src 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'; form-action 'none'; base-uri 'none';";
  // 沙箱 iframe 无同源权限，父页读不到 contentDocument；由内部脚本主动上报内容高度，让 iframe 跟随内容展开，避免盒子内滚动
  const heightSync = '<style>html,body{margin:0}</style>' +
    '<script>(function(){' +
    'function report(){var h=Math.max(document.body?document.body.scrollHeight:0,document.documentElement?document.documentElement.scrollHeight:0);' +
    'parent.postMessage({type:"forum-iframe-height",height:h},"*");}' +
    'window.addEventListener("load",report);' +
    'if(window.ResizeObserver){new ResizeObserver(report).observe(document.body);}else{setInterval(report,400);}' +
    'report();' +
    '})();<\/script>';
  const head = '<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' + csp + '">' + heightSync;
  const raw = String(content || '');
  // 用户可能直接贴完整 HTML（带 <head>），尽量把 CSP 插到 <head> 最前，保证先生效
  return /<head[^>]*>/i.test(raw) ? raw.replace(/<head([^>]*)>/i, m => m + head) : head + raw;
}

/** 只绑定一次：接收沙箱 iframe 上报的高度，让帖子正文随整页滚动而不是框内滚动 */
function initForumFrameHeightSync() {
  window.addEventListener('message', e => {
    const d = e.data;
    if (!d || d.type !== 'forum-iframe-height') return;
    const frame = document.querySelector('.forum-html-frame');
    if (!frame || e.source !== frame.contentWindow) return;
    const h = Number(d.height);
    if (Number.isFinite(h) && h > 0) {
      frame.style.height = Math.min(h, 100000) + 'px';
      // 正文撑高后重新判定论坛页「回到底部」按钮（长 HTML 帖尤其需要）
      refreshScrollBottom(document.getElementById('forumPage'));
    }
  });
}

/** 渲染帖子正文：HTML 允许脚本但在「有脚本、无同源」沙箱 + CSP 中隔离；Markdown 走已转义的 parseMarkdown */
function renderForumContent(content, format) {
  if (format === 'html') {
    return `<div class="forum-html-wrap">
      <div class="forum-html-notice">此帖含可执行脚本，已在隔离沙箱中运行（无法访问论坛账号、Cookie 或网络接口）</div>
      <iframe class="forum-html-frame" sandbox="allow-scripts" referrerpolicy="no-referrer"
              srcdoc="${escapeHtml(forumSandboxDoc(content))}" title="帖子正文"></iframe>
    </div>`;
  }
  return '<div class="md-body">' + ((typeof parseMarkdown === 'function')
    ? parseMarkdown(content || '', usernamesSet)
    : escapeHtml(content || '')) + '</div>';
}

/** 把评论组织成树：parent_id 指向谁就挂在谁下面，支持任意层级的「回复的回复」 */
function groupForumComments(comments) {
  const byId = new Map(comments.map(c => [c.id, c]));
  const tops = [];
  const children = new Map();
  comments.forEach(c => {
    const p = c.parent_id && byId.has(c.parent_id) ? c.parent_id : '';
    if (p) {
      if (!children.has(p)) children.set(p, []);
      children.get(p).push(c);
    } else {
      tops.push(c);
    }
  });
  return { tops, children };
}

/** 递归渲染评论树；seen 防止异常数据形成环导致死循环 */
function renderForumCommentTree(c, children, depth, seen) {
  if (seen.has(c.id)) return '';
  seen.add(c.id);
  const indent = depth > 0 ? ` style="margin-left:${Math.min(depth, 5) * 24}px"` : '';
  const subs = (children.get(c.id) || []).map(r => renderForumCommentTree(r, children, depth + 1, seen)).join('');
  return `
    <div class="forum-comment ${depth > 0 ? 'is-reply' : ''}"${indent}>
      <div class="forum-comment-head">
        <span class="forum-comment-author" data-tip-user="${escapeHtml(c.author_id)}">${escapeHtml(c.author_name || '某同学')}</span>
        <span class="forum-comment-time">${formatTime(c.created_at)}</span>
        <button type="button" class="forum-comment-reply" data-reply-id="${escapeHtml(c.id)}" data-reply-name="${escapeHtml(c.author_name || '某同学')}">回复</button>
      </div>
      <div class="forum-comment-text">${escapeHtml(c.content).replace(/\n/g, '<br>')}</div>
    </div>
    ${subs}
  `;
}

/** 只有大管理或发帖者本人可以删帖 */
function canDeleteForumPost(post) {
  return !!(currentUser && post && (
    currentUser.isSuperAdmin ||
    (currentUser.id && post.author_id && String(currentUser.id) === String(post.author_id))
  ));
}

/** 删除帖子及其评论（二次确认，不可撤销） */
async function deleteForumPostAction(post) {
  if (!canDeleteForumPost(post)) { showToast('只有大管理或发帖者可以删除帖子'); return; }
  if (!window.confirm('确定删除帖子「' + String(post.title || '').slice(0, 40) + '」及其全部评论吗？此操作不可撤销')) return;
  try {
    await CloudDB.deleteForumPost(post.id);
    if (forumOpenPostId === post.id) {
      forumOpenPostId = '';
      forumReplyTo = null;
    }
    lastForumSig = '';
    await renderForumPage();
    showToast('帖子已删除');
  } catch (err) {
    showToast('删除失败：' + err.message);
  }
}

async function renderForumPage() {
  if (activeTab !== 'forum') return;
  const wrap = document.getElementById('forumPage');
  if (!wrap) return;

  let posts = [], comments = [];
  try {
    [posts, comments] = await Promise.all([
      CloudDB.getForumPosts(),
      CloudDB.getForumComments(),
    ]);
  } catch (err) {
    wrap.innerHTML = '<div class="chat-empty"><p>论坛加载失败：' + escapeHtml(err.message) + '</p></div>';
    refreshScrollBottom(wrap);
    writeRoute(false);
    return;
  }

  const openPost = forumOpenPostId ? posts.find(p => p.id === forumOpenPostId) : null;
  if (!openPost) forumOpenPostId = '';

  // 签名只含数据与视图状态，不含草稿：轮询时不会重建 DOM，切分类/回复时用 forumDraft 回填输入框
  const sig = JSON.stringify([
    forumCategory, forumOpenPostId, forumReplyTo,
    currentUser && currentUser.id, !!(currentUser && currentUser.isSuperAdmin),
    posts,
    forumOpenPostId ? comments.filter(c => c.post_id === forumOpenPostId) : [],
  ]);
  if (sig === lastForumSig) return;
  lastForumSig = sig;

  if (openPost) {
    const postComments = comments.filter(c => c.post_id === openPost.id);
    const { tops, children } = groupForumComments(postComments);
    const seen = new Set();
    wrap.innerHTML = `
      <div class="forum-header">
        <button type="button" class="btn btn-outline btn-sm" id="forumBackBtn">← 返回列表</button>
        <span class="forum-total">${postComments.length} 条评论</span>
        ${canDeleteForumPost(openPost) ? `<button type="button" class="forum-delete-btn" data-delete-post="${escapeHtml(openPost.id)}">删除帖子</button>` : ''}
      </div>
      <div class="forum-detail">
        <div class="forum-detail-meta">
          <span class="forum-cat-badge">${escapeHtml(forumCategoryLabel(openPost.category))}</span>
          <span class="forum-detail-author" data-tip-user="${escapeHtml(openPost.author_id)}">${escapeHtml(openPost.author_name || '某同学')}</span>
          <span>${formatTime(openPost.created_at)}</span>
        </div>
        <h2 class="forum-detail-title">${escapeHtml(openPost.title)}</h2>
        <div class="forum-detail-format">${openPost.format === 'html' ? 'HTML' : 'Markdown'}</div>
        ${renderForumContent(openPost.content, openPost.format)}
      </div>
      <div class="forum-comments" id="forumComments">
        <div class="forum-section-title">评论（${postComments.length}）</div>
        ${tops.length ? tops.map(c => renderForumCommentTree(c, children, 0, seen)).join('')
          : '<div class="forum-no-comment">还没有评论，来抢沙发吧</div>'}
      </div>
      <div class="forum-comment-compose">
        ${forumReplyTo ? `
          <div class="forum-reply-hint">回复 @${escapeHtml(forumReplyTo.name)}
            <button type="button" class="btn btn-text btn-sm" id="forumCancelReply">取消</button>
          </div>
        ` : ''}
        <textarea id="forumCommentInput" class="forum-input" data-ime-target maxlength="1000" placeholder="写下你的评论（最多 1000 字）">${escapeHtml(forumDraft.comment)}</textarea>
        <div class="forum-compose-bar">
          <span class="forum-count" id="forumCommentCount">${forumDraft.comment.length} / 1000</span>
          <button type="button" class="btn btn-primary btn-sm" id="forumCommentSubmitBtn">发表评论</button>
        </div>
      </div>
    `;
    bindForumDetailEvents();
    const delBtn = wrap.querySelector('[data-delete-post]');
    if (delBtn) delBtn.addEventListener('click', () => deleteForumPostAction(openPost));
    // 帖子正文撑高（HTML iframe 自适应 / 长文）后更新「回到底部」按钮
    refreshScrollBottom(wrap);
    writeRoute(false);
    return;
  }

  const visible = forumCategory === 'all'
    ? posts
    : posts.filter(p => p.category === forumCategory);
  const commentCounts = new Map();
  comments.forEach(c => commentCounts.set(c.post_id, (commentCounts.get(c.post_id) || 0) + 1));

  wrap.innerHTML = `
    <div class="forum-header">
      <div class="users-page-title">论坛</div>
      <div class="forum-header-actions">
        <span class="forum-total">共 ${posts.length} 帖 · ${comments.length} 条评论</span>
        <button type="button" class="btn btn-primary btn-sm" id="forumNewPostBtn">＋ 发新帖</button>
      </div>
    </div>
    <div class="forum-cats" id="forumCats">
      <button type="button" class="forum-cat ${forumCategory === 'all' ? 'active' : ''}" data-cat="all">全部</button>
      ${FORUM_CATEGORIES.map(c => `
        <button type="button" class="forum-cat ${forumCategory === c.key ? 'active' : ''}" data-cat="${c.key}">${c.label}</button>
      `).join('')}
    </div>
    <div class="forum-compose" id="forumCompose" hidden>
      <div class="forum-compose-head">发新帖</div>
      <div class="forum-compose-row">
        <select id="forumCatSelect" class="input forum-select">
          ${FORUM_CATEGORIES.map(c => `<option value="${c.key}" ${forumDraft.category === c.key ? 'selected' : ''}>${c.label}</option>`).join('')}
        </select>
        <select id="forumFormatSelect" class="input forum-select">
          <option value="markdown" ${forumDraft.format === 'markdown' ? 'selected' : ''}>Markdown 格式</option>
          <option value="html" ${forumDraft.format === 'html' ? 'selected' : ''}>HTML 格式</option>
        </select>
      </div>
      <input type="text" id="forumTitleInput" class="input forum-title-input" data-ime-target maxlength="80"
             placeholder="帖子标题（最多 80 字）" value="${escapeHtml(forumDraft.title)}">
      <textarea id="forumContentInput" class="forum-input" data-ime-target maxlength="15000"
                placeholder="写点什么吧… 支持 Markdown（加粗、标题、代码块）或切换 HTML 格式">${escapeHtml(forumDraft.content)}</textarea>
      <div class="forum-compose-bar">
        <span class="forum-count" id="forumCount">${forumDraft.content.length} / 15000</span>
        <div class="forum-header-actions">
          <button type="button" class="btn btn-outline btn-sm" id="forumCancelComposeBtn">收起</button>
          <button type="button" class="btn btn-primary btn-sm" id="forumSubmitBtn">发布帖子</button>
        </div>
      </div>
    </div>
    <div class="forum-list" id="forumList">
      ${visible.length ? visible.map(p => {
        const sum = forumSummary(p);
        const cnt = commentCounts.get(p.id) || 0;
        return `
          <div class="forum-card" data-post-id="${escapeHtml(p.id)}">
            <div class="forum-card-top">
              <span class="forum-cat-badge">${escapeHtml(forumCategoryLabel(p.category))}</span>
              <span class="forum-card-format">${p.format === 'html' ? 'HTML' : 'MD'}</span>
            </div>
            <div class="forum-card-title">${escapeHtml(p.title)}</div>
            ${sum ? `<div class="forum-card-summary">${escapeHtml(sum)}</div>` : ''}
            <div class="forum-card-meta">
              <span class="forum-card-author" data-tip-user="${escapeHtml(p.author_id)}">${escapeHtml(p.author_name || '某同学')}</span>
              <span>${formatTime(p.created_at)}</span>
              <span>💬 ${cnt}</span>
              ${canDeleteForumPost(p) ? `<button type="button" class="forum-delete-btn" data-delete-post="${escapeHtml(p.id)}">删除</button>` : ''}
            </div>
          </div>
        `;
      }).join('') : '<div class="chat-empty"><p>这个分类还没有帖子，来发第一帖吧</p></div>'}
    </div>
  `;
  bindForumListEvents(posts);
  refreshScrollBottom(wrap);
  writeRoute(false);
}

function bindForumListEvents(posts) {
  const compose = document.getElementById('forumCompose');
  const newBtn = document.getElementById('forumNewPostBtn');
  if (newBtn && compose) newBtn.addEventListener('click', () => {
    compose.hidden = false;
    const title = document.getElementById('forumTitleInput');
    if (title) title.focus();
  });
  const cancelBtn = document.getElementById('forumCancelComposeBtn');
  if (cancelBtn && compose) cancelBtn.addEventListener('click', () => {
    compose.hidden = true; // 草稿保留在 forumDraft，下次打开还在
  });

  const cats = document.getElementById('forumCats');
  if (cats) cats.addEventListener('click', e => {
    const btn = e.target.closest('[data-cat]');
    if (!btn) return;
    forumCategory = btn.dataset.cat;
    lastForumSig = '';
    renderForumPage();
  });

  const list = document.getElementById('forumList');
  if (list) list.addEventListener('click', e => {
    const del = e.target.closest('[data-delete-post]');
    if (del) {
      const post = posts.find(p => p.id === del.dataset.deletePost);
      if (post) deleteForumPostAction(post);
      return;
    }
    const card = e.target.closest('[data-post-id]');
    if (!card) return;
    forumOpenPostId = card.dataset.postId;
    forumReplyTo = null;
    lastForumSig = '';
    writeRoute(false); // 帖子详情写进地址栏，可直接分享 / 刷新
    renderForumPage();
  });

  const catSel = document.getElementById('forumCatSelect');
  const fmtSel = document.getElementById('forumFormatSelect');
  const title = document.getElementById('forumTitleInput');
  const content = document.getElementById('forumContentInput');
  const count = document.getElementById('forumCount');
  if (catSel) catSel.addEventListener('change', () => { forumDraft.category = catSel.value; });
  if (fmtSel) fmtSel.addEventListener('change', () => { forumDraft.format = fmtSel.value; });
  if (title) title.addEventListener('input', () => { forumDraft.title = title.value; });
  if (content && count) content.addEventListener('input', () => {
    forumDraft.content = content.value;
    count.textContent = content.value.length + ' / 15000';
  });

  const submitBtn = document.getElementById('forumSubmitBtn');
  if (submitBtn) submitBtn.addEventListener('click', async () => {
    const category = catSel ? catSel.value : 'general';
    const format = fmtSel ? fmtSel.value : 'markdown';
    const t = title ? title.value.trim() : '';
    const body = content ? content.value : '';
    if (!t) { showToast('请填写帖子标题'); return; }
    if (!body.trim()) { showToast('请填写帖子内容'); return; }
    submitBtn.disabled = true;
    try {
      const post = await CloudDB.addForumPost(currentUser, category, t, body, format);
      forumDraft.title = '';
      forumDraft.content = '';
      forumOpenPostId = post ? post.id : '';
      forumReplyTo = null;
      lastForumSig = '';
      await renderForumPage();
      showToast('发布成功');
    } catch (err) {
      if (!(await onAutoMuteError(err))) showToast('发布失败：' + err.message);
    } finally {
      submitBtn.disabled = false;
    }
  });
}

function bindForumDetailEvents() {
  const back = document.getElementById('forumBackBtn');
  if (back) back.addEventListener('click', () => {
    forumOpenPostId = '';
    forumReplyTo = null;
    lastForumSig = '';
    renderForumPage();
  });

  const cancel = document.getElementById('forumCancelReply');
  if (cancel) cancel.addEventListener('click', () => {
    forumReplyTo = null;
    lastForumSig = '';
    renderForumPage();
  });

  // 只给本次重建的评论容器绑定委托，避免在 #forumPage 上重复累积监听器
  const commentsBox = document.getElementById('forumComments');
  if (commentsBox) commentsBox.addEventListener('click', e => {
    const btn = e.target.closest('[data-reply-id]');
    if (!btn) return;
    forumReplyTo = { id: btn.dataset.replyId, name: btn.dataset.replyName };
    lastForumSig = '';
    renderForumPage().then(() => {
      const input = document.getElementById('forumCommentInput');
      if (input) input.focus();
    });
  });

  const input = document.getElementById('forumCommentInput');
  const count = document.getElementById('forumCommentCount');
  if (input && count) input.addEventListener('input', () => {
    forumDraft.comment = input.value;
    count.textContent = input.value.length + ' / 1000';
  });

  const submitBtn = document.getElementById('forumCommentSubmitBtn');
  if (submitBtn) submitBtn.addEventListener('click', async () => {
    const text = input ? input.value.trim() : '';
    if (!text) { showToast('请填写评论内容'); return; }
    submitBtn.disabled = true;
    try {
      await CloudDB.addForumComment(currentUser, forumOpenPostId, text, forumReplyTo ? forumReplyTo.id : null);
      forumDraft.comment = '';
      forumReplyTo = null;
      lastForumSig = '';
      await renderForumPage();
      showToast('评论已发布');
    } catch (err) {
      if (!(await onAutoMuteError(err))) showToast('评论失败：' + err.message);
    } finally {
      submitBtn.disabled = false;
    }
  });
}

// ========== 工单 Tab ==========

/** 判断是否为本站聊天图片 URL（只有本站图片才渲染成 <img>，防任意外链注入） */
function isChatImageUrl(url) {
  try {
    const u = new URL(url, window.location.href);
    return u.origin === window.location.origin &&
      /\/storage\/v1\/object\/avatars\/chat-images\/[^/]+\.(jpe?g|png|gif|webp|bmp)$/i.test(u.pathname);
  } catch (e) { return false; }
}

/** 把工单 content 拆成「文字正文 + 末尾图片 URL」 */
function splitTicketContent(raw) {
  const lines = String(raw || '').split('\n');
  const last = lines.length ? lines[lines.length - 1].trim() : '';
  const imageUrl = isChatImageUrl(last) ? last : '';
  if (imageUrl) lines.pop();
  return { text: lines.join('\n').trim(), imageUrl };
}

/** 渲染工单正文：文字保留换行转义，图片 URL 显示为图片 */
function renderTicketContent(raw) {
  const { text, imageUrl } = splitTicketContent(raw);
  return (text ? escapeHtml(text).replace(/\n/g, '<br>') : '') +
    (imageUrl ? `<img class="ticket-img" src="${escapeHtml(imageUrl)}" alt="工单图片" loading="lazy">` : '');
}

/** 设置/清除工单待提交配图预览 */
function setTicketImage(url) {
  ticketImageUrl = url;
  const box = document.getElementById('ticketImagePreview');
  if (!box) return;
  box.hidden = false;
  box.innerHTML = `<img src="${escapeHtml(url)}" alt="待提交图片"><button type="button" id="ticketImgRemove" title="移除图片">×</button>`;
  document.getElementById('ticketImgRemove').addEventListener('click', clearTicketImage);
}

function clearTicketImage() {
  ticketImageUrl = '';
  const box = document.getElementById('ticketImagePreview');
  if (box) { box.hidden = true; box.innerHTML = ''; }
}

/**
 * 按当前用户的禁言状态切换工单输入框（禁言期间不能提交建议）
 * 轮询到禁言状态变化时也会调用，所以这里要能重复执行
 */
function updateTicketMuteState() {
  const input = document.getElementById('ticketInput');
  const submitBtn = document.getElementById('ticketSubmitBtn');
  const imeBtn = document.getElementById('ticketImeBtn');
  const imgBtn = document.getElementById('ticketImgBtn');
  if (!input || !submitBtn) return false;
  const muted = !currentUser.isAdmin && isUserMuted(currentUser);
  input.disabled = muted;
  submitBtn.disabled = muted;
  if (imeBtn) imeBtn.disabled = muted;
  if (imgBtn) imgBtn.disabled = muted;
  input.placeholder = muted
    ? '你被禁言了，暂时无法提交建议'
    : '写下你的更新建议（最多 400 字，可附图）';
  return muted;
}

function initTicketsPage() {
  const input = document.getElementById('ticketInput');
  const count = document.getElementById('ticketCount');
  const submitBtn = document.getElementById('ticketSubmitBtn');
  const imgBtn = document.getElementById('ticketImgBtn');
  const imgInput = document.getElementById('ticketImgInput');

  // 切换 Tab 会重建 DOM，清空上次的待提交配图状态
  ticketImageUrl = '';

  // 进入工单页时先按当前禁言状态锁住输入框（修复：禁言期间仍能发工单）
  updateTicketMuteState();

  // 工单配图：选中后先上传到聊天图片桶，提交时把 URL 附在正文末尾
  if (imgBtn && imgInput) {
    imgBtn.addEventListener('click', () => imgInput.click());
    imgInput.addEventListener('change', async () => {
      const file = imgInput.files && imgInput.files[0];
      imgInput.value = ''; // 清空，允许重复选同一张
      if (!file) return;
      if (file.size > 1024 * 1024) { showToast('工单图片不能超过 1MB'); return; }
      if (!/^image\//.test(file.type)) { showToast('只能选择图片文件'); return; }
      imgBtn.disabled = true;
      try {
        const url = await CloudDB.uploadChatImage(file);
        setTicketImage(url);
        showToast('图片已添加，点「提交」发布');
      } catch (err) {
        showToast('图片上传失败：' + err.message);
      } finally {
        updateTicketMuteState();
      }
    });
  }

  // 麻雀输入法：明确把上屏目标指向工单输入框，避免写回已销毁的聊天输入框
  const imeBtn = document.getElementById('ticketImeBtn');
  if (imeBtn) {
    imeBtn.addEventListener('click', () => {
      if (!window.PkIME) return;
      window.PkIME.setTarget(input);
      window.PkIME.toggle();
      input.focus();
    });
  }

  input.addEventListener('input', () => {
    count.textContent = input.value.length;
  });

  submitBtn.addEventListener('click', async () => {
    // 前端拦截（服务端 /api/write 还有一道权威校验，防止改本地时间绕过）
    if (!currentUser.isAdmin && isUserMuted(currentUser)) {
      showToast('你被禁言了，无法提交建议');
      return;
    }
    const content = input.value.trim();
    if (!content && !ticketImageUrl) { showToast('请写下建议或附带图片'); return; }
    if (content.length > 400) { showToast('工单最多 400 字'); return; }
    submitBtn.disabled = true;
    try {
      await CloudDB.addTicket(currentUser, content, ticketImageUrl);
      input.value = '';
      count.textContent = '0';
      clearTicketImage();
      await refreshTicketsList();
      showToast('建议已提交，等管理员审核');
    } catch (err) {
      if (await onAutoMuteError(err)) showToast(err.message);
      else showToast('提交失败：' + err.message);
    } finally {
      submitBtn.disabled = false;
    }
  });
}

async function refreshTicketsList() {
  if (activeTab !== 'tickets') return;
  const list = document.getElementById('ticketsList');
  if (!list) return;

  let tickets = [];
  try { tickets = await CloudDB.getTickets(); } catch (err) { /* 静默 */ }
  ticketsCache = tickets; // 撤回时用它取回原内容

  // 签名带上实时用户名（从 usersById 取），这样用户改名后签名会变、触发重绘（修复）
  const sig = JSON.stringify(tickets.map(t => {
    const u = usersById.get(t.authorId);
    return [t.id, t.status, t.authorId, t.content, t.createdAt, (u && u.username) || t.authorName || ''];
  }));
  if (sig === lastTicketsSig) return;
  lastTicketsSig = sig;

  if (tickets.length === 0) {
    list.innerHTML = `<div class="chat-empty"><p>还没有建议，来提第一条吧</p></div>`;
    return;
  }

  list.innerHTML = tickets.map(t => {
    const adopted = t.status === 'adopted';
    const isSelf = t.authorId === currentUser.id;
    const sender = usersById.get(t.authorId) || { role: 'user', username: t.authorName };
    const senderAvatarHtml = avatarHtml(sender, 'message-avatar');

    // 采纳（+10 金币）只有大管理（super_admin）可操作；删除工单同样只有大管理可操作
    // （修复：原来 canAdopt 用 isAdmin，把普通「管理员」也算进去了，越权）
    const canAdopt = currentUser.isSuperAdmin;
    const canDelete = currentUser.isSuperAdmin;
    // 撤回：只能撤回自己的、且未被采纳的工单
    const canWithdraw = isSelf && !adopted;
    const actions = (canAdopt || canDelete || canWithdraw) ? `
      <div class="ticket-msg-actions">
        ${(!adopted && canAdopt) ? `<button class="ticket-msg-action adopt" data-ticket-id="${t.id}">采纳 +10 金币</button>` : ''}
        ${canWithdraw ? `<button class="ticket-msg-action withdraw" data-ticket-id="${t.id}">撤回</button>` : ''}
        ${canDelete ? `<button class="ticket-msg-action delete" data-ticket-id="${t.id}">删除</button>` : ''}
      </div>
    ` : '';

    return `
      <div class="ticket-msg ${isSelf ? 'self' : ''} ${adopted ? 'adopted' : ''}">
        ${senderAvatarHtml}
        <div class="message-body">
          <div class="ticket-msg-meta">
            <span class="message-name" data-tip-user="${t.authorId}">${escapeHtml(sender.username || t.authorName)}${isSelf ? '（我）' : ''}</span>
            <span>${formatTime(t.createdAt)}</span>
            ${adopted ? '<span class="ticket-msg-badge adopted">已采纳</span>' : '<span class="ticket-msg-badge pending">待处理</span>'}
          </div>
          <div class="ticket-msg-bubble">${renderTicketContent(t.content)}</div>
          ${actions}
        </div>
      </div>
    `;
  }).join('');
}

async function adoptTicket(ticketId) {
  if (!confirm('采纳这条建议？会给作者 +10 金币')) return;
  try {
    await CloudDB.adoptTicket(ticketId, currentUser);
    showToast('已采纳');
    await refreshUsers();
    await refreshTicketsList();
  } catch (err) {
    showToast(err.message || '采纳失败');
  }
}

async function deleteTicket(ticketId) {
  try {
    await CloudDB.deleteTicket(ticketId, currentUser);
    showToast('已删除');
    await refreshTicketsList();
  } catch (err) {
    showToast('删除失败：' + err.message);
  }
}

async function withdrawTicket(ticketId) {
  if (!confirm('撤回这条工单？')) return;
  // 撤回前先记下原内容，成功后填回输入框，方便重新编辑再提交
  const original = ticketsCache.find(t => t.id === ticketId);
  try {
    await CloudDB.withdrawTicket(ticketId, currentUser.id);
    showToast('已撤回');
    await refreshTicketsList();
    if (original && original.content) {
      const parsed = splitTicketContent(original.content);
      const ta = document.getElementById('ticketInput');
      const count = document.getElementById('ticketCount');
      if (ta) {
        ta.value = parsed.text;
        if (count) count.textContent = ta.value.length;
        updateTicketMuteState(); // 禁言期间只填内容，不解锁输入框
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }
      // 同时把配图恢复回待提交预览，方便重新编辑
      if (parsed.imageUrl) setTicketImage(parsed.imageUrl);
      else clearTicketImage();
    }
  } catch (err) {
    showToast('撤回失败：' + err.message);
  }
}

// ========== 设置 Tab ==========

function initSettingsPage() {
  const grid = document.querySelector('.settings-grid');
  if (!grid) return;
  // 更新改名卡数量显示
  const desc = document.getElementById('renameCardDesc');
  if (desc) {
    const cards = currentUser.renameCards || 0;
    desc.textContent = cards > 0 ? ('改名卡 ×' + cards) : '需到商店买改名卡';
  }
  grid.addEventListener('click', e => {
    const card = e.target.closest('.settings-card');
    if (!card) return;
    const act = card.dataset.act;
    if (act === 'username') {
      // 改名需要改名卡；管理员/大管理免费改名，不需卡
      const cards = currentUser.renameCards || 0;
      const isAdminFree = currentUser.isAdmin || currentUser.isSuperAdmin;
      if (!isAdminFree && cards <= 0) {
        showToast('改名需要改名卡，请先到商店购买（' + RENAME_CARD_PRICE + ' 金币一张）');
        return;
      }
      const modal = document.getElementById('usernameModal');
      const input = document.getElementById('newUsername');
      input.value = currentUser.username;
      // 更新弹窗里的剩余卡数提示
      const hint = document.getElementById('renameCardHint');
      if (hint) {
        hint.textContent = isAdminFree ? '管理员免费改名' : ('改名将消耗 1 张改名卡（当前有 ' + cards + ' 张）');
        hint.style.color = isAdminFree ? 'var(--primary)' : '#f5a623';
      }
      modal.classList.add('active');
      setTimeout(() => { input.focus(); input.select(); }, 100);
    } else if (act === 'password') {
      const modal = document.getElementById('passwordModal');
      modal.classList.add('active');
    } else if (act === 'avatar') {
      // 触发顶部头像点击的逻辑
      document.getElementById('myAvatarWrap').click();
    } else if (act === 'background') {
      // 直接打开背景弹窗（顶部已经没按钮了）
      if (window.__openBgModal) window.__openBgModal();
      else document.getElementById('bgSettingModal').classList.add('active');
    } else if (act === 'notify') {
      toggleNotify();
    } else if (act === 'insite-notify') {
      toggleInSiteNotify();
    } else if (act === 'rp-takers') {
      toggleRpTakers();
    } else if (act === 'css') {
      openCssModal();
    }
  });
  renderNotifyState();       // 进入设置页时，把开关状态画出来
  renderInSiteNotifyState();
  renderRpTakersState();
}

// ========== 站内消息弹窗开关（独立于系统通知，只控制站内卡片） ==========

/** 从 localStorage 读站内消息开关，默认开启 */
function loadInSiteNotifySetting() {
  inSiteNotifyEnabled = localStorage.getItem('chat_insite_notify_enabled') !== '0';
}

/** 点击设置卡片：切换站内消息弹窗 */
function toggleInSiteNotify() {
  inSiteNotifyEnabled = !inSiteNotifyEnabled;
  localStorage.setItem('chat_insite_notify_enabled', inSiteNotifyEnabled ? '1' : '0');
  // 关闭时把当前还亮着的站内提醒卡片一起收掉
  if (!inSiteNotifyEnabled) {
    const box = document.getElementById('inSiteNotices');
    if (box) box.remove();
  }
  renderInSiteNotifyState();
}

/** 把站内消息开关状态画到设置卡片上 */
function renderInSiteNotifyState() {
  const desc = document.getElementById('inSiteNotifyDesc');
  const sw = document.getElementById('inSiteNotifySwitch');
  if (!desc || !sw) return; // 不在设置页
  desc.textContent = inSiteNotifyEnabled ? '已开启，来新消息会弹站内提醒' : '已关闭，不再弹站内提醒';
  sw.classList.toggle('on', inSiteNotifyEnabled);
}

// ========== 红包领取者显示开关（只影响展示，不改服务端数据） ==========

/** 从 localStorage 读红包领取者显示开关，默认开启 */
function loadRpTakersSetting() {
  showRpTakers = localStorage.getItem('chat_rp_takers_enabled') !== '0';
}

/** 点击设置卡片：切换红包领取者列表显示 */
function toggleRpTakers() {
  showRpTakers = !showRpTakers;
  localStorage.setItem('chat_rp_takers_enabled', showRpTakers ? '1' : '0');
  // 清掉消息渲染签名缓存，切回聊天 Tab 时按新开关重建红包卡片
  const area = document.getElementById('messageArea');
  if (area) {
    delete area.dataset.messageCount;
    delete area.dataset.lastMessageId;
    delete area.dataset.recalledCount;
    delete area.dataset.lastContentLen;
    delete area.dataset.rpClaimedCount;
    renderMessages(activeMessages);
  }
  renderRpTakersState();
}

/** 把红包领取者开关状态画到设置卡片上 */
function renderRpTakersState() {
  const desc = document.getElementById('rpTakersDesc');
  const sw = document.getElementById('rpTakersSwitch');
  if (!desc || !sw) return; // 不在设置页
  desc.textContent = showRpTakers ? '已开启，显示谁领了红包' : '已关闭，隐藏领取者名单';
  sw.classList.toggle('on', showRpTakers);
}

// ========== 系统通知 ==========

/** 从 localStorage 读通知开关状态（boot 时调用） */
function loadNotifySetting() {
  notifyEnabled = localStorage.getItem('chat_notify_enabled') === '1';
}

/** 点设置卡片：切换通知开关 */
async function toggleNotify() {
  // 浏览器不支持通知 API 时直接提示
  if (!('Notification' in window)) {
    showToast('当前浏览器不支持系统通知');
    return;
  }

  if (!notifyEnabled) {
    // 要开启：先请求权限
    let perm = Notification.permission;
    if (perm === 'default') {
      perm = await Notification.requestPermission();
    }
    if (perm !== 'granted') {
      showToast('通知权限被拒绝，请在浏览器设置里允许通知');
      renderNotifyState();
      return;
    }
    notifyEnabled = true;
    localStorage.setItem('chat_notify_enabled', '1');
    showToast('系统通知已开启');
  } else {
    notifyEnabled = false;
    localStorage.setItem('chat_notify_enabled', '0');
    showToast('系统通知已关闭');
  }
  renderNotifyState();
}

/** 把通知开关状态画到设置卡片上（图标是 SVG，这里只更新文字与开关） */
function renderNotifyState() {
  const desc = document.getElementById('notifyDesc');
  const sw = document.getElementById('notifySwitch');
  if (!desc || !sw) return; // 不在设置页

  if (!('Notification' in window)) {
    desc.textContent = '当前浏览器不支持';
    sw.classList.remove('on');
    return;
  }
  const granted = Notification.permission === 'granted';
  if (notifyEnabled && granted) {
    desc.textContent = '已开启，来新消息会弹系统通知';
    sw.classList.add('on');
  } else if (notifyEnabled && !granted) {
    desc.textContent = '权限被拒绝，请在浏览器设置里允许';
    sw.classList.remove('on');
  } else {
    desc.textContent = '关闭，点击开启';
    sw.classList.remove('on');
  }
}

// ========== 自定义 CSS 皮肤（仅网页版） ==========

const CSS_STORE_KEY = 'chat_custom_css';

/** 内置暗色主题 CSS（一键预设，与 css/dark-theme.css 内容一致） */
const DARK_THEME_CSS = `
:root {
  --primary: #07c160;
  --primary-dark: #05a34f;
  --primary-light: #143d2a;
  --bg: #111418;
  --bg-white: #1d2126;
  --bg-hover: #2a2f36;
  --border: #30363d;
  --text-main: #e6e8eb;
  --text-secondary: #9aa0a6;
  --text-light: #6a7076;
  --danger: #fa5151;
  --danger-light: #3a2024;
  --warning: #ff976a;
  --info: #10aeff;
  --shadow-sm: 0 1px 4px rgba(0, 0, 0, 0.5);
  --shadow-md: 0 2px 12px rgba(0, 0, 0, 0.6);
  --shadow-lg: 0 4px 20px rgba(0, 0, 0, 0.7);
}
html, body { color: var(--text-main); background: var(--bg); }
::-webkit-scrollbar { width: 8px; height: 8px; }
::-webkit-scrollbar-thumb { background: #3a4048; border-radius: 4px; }
::-webkit-scrollbar-thumb:hover { background: #4a515a; }
::-webkit-scrollbar-track { background: transparent; }
.input { background: var(--bg-white); color: var(--text-main); }
.online-dot { border: 1.5px solid #1d2126; }
.avatar-frame-wrap > * { border-color: #1d2126; }
.chat-main, .users-page, .tickets-page, .tickets-list, .transfer-page, .profile-page {
  background-image: none !important; background: var(--bg) !important;
}
.chat-main-header, .users-page-header, .tickets-page-header, .chat-input-area, .tickets-input-area, .transfer-page-header {
  background: var(--bg-white) !important;
}
.chat-list { background: var(--bg-white); }
.chat-item-avatar { background-color: rgba(16, 174, 255, 0.18); }
.message .message-bubble {
  background: var(--bg-white) !important; color: var(--text-main) !important; border-color: var(--border) !important;
}
.message.self .message-bubble { background: var(--primary) !important; color: #fff !important; }
.message-bubble.whisper { background: #2a2237 !important; }
.message .message-bubble.custom-bubble {
  background: var(--bubble-bg, var(--bg-white)) !important; border-color: var(--bubble-border, var(--border)) !important;
}
.users-page-search { background: var(--bg-white); color: var(--text-main); }
.shop-bubble-demo { color: var(--text-main); }
.chat-input-row textarea, .tickets-input-row textarea {
  background: var(--bg-white) !important; color: var(--text-main);
}
.stock-admin-input { background: var(--bg-white); color: var(--text-main); }
.game-entry-card {
  background: linear-gradient(135deg, #2a241a, #332a17); border-color: #4a3d1e;
}
.game-entry-title, .game-entry-desc { color: var(--text-main); }
.modal-overlay { background: rgba(0, 0, 0, 0.6); }
/* ---------- 麻雀输入法面板（白底硬编码） → 暗底 ---------- */
.pk-ime {
  background: var(--bg-white);
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5), 0 0 0 1px rgba(255, 255, 255, 0.08);
}
.pk-ime-pre { background: #262b31; color: var(--text-main); }
.pk-ime-c, .pk-ime-k, .pk-ime-sp {
  background: #262b31; border-color: #3a4148; color: var(--text-main);
}
.pk-ime-c:hover, .pk-ime-k:active, .pk-ime-k:hover, .pk-ime-sp:hover {
  background: var(--primary-light); color: #7ee2a8;
}
.pk-ime-c em { color: #6b7280; }
.pk-ime-none { color: #6b7280; }
.pk-ime-phrase {
  background: transparent; border-color: #3a4148; color: var(--text-secondary);
}
.pk-ime-phrase:hover { background: var(--primary-light); color: #7ee2a8; }
`;

/** 读取本地保存的自定义 CSS（boot 时调用，注入 <style>） */
function loadCustomCss() {
  const css = localStorage.getItem(CSS_STORE_KEY) || '';
  if (css) applyCustomCss(css);
}

/**
 * 把一段 CSS 注入 <style id="custom-css-style">，覆盖旧的。
 * 安全：先做一次浅校验，禁止 url(...) 外链和 @import（防止偷流量/远程加载/跟踪）。
 */
function applyCustomCss(css) {
  let el = document.getElementById('custom-css-style');
  if (!el) {
    el = document.createElement('style');
    el.id = 'custom-css-style';
    document.head.appendChild(el);
  }
  el.textContent = sanitizeCss(css);
}

/**
 * CSS 安全过滤：移除 url(...) 外链和 @import 语句。
 * 只做字符串级浅过滤，足以挡住「远程加载资源」这类主要风险；
 * CSS 本身作用域在浏览器沙箱内，无法访问文件系统或网络 API。
 */
function sanitizeCss(css) {
  return css
    .replace(/@import\b[^;]*;?/gi, '')             // 去掉 @import
    .replace(/url\s*\(\s*(['"]?)https?:\/\//gi, 'url($1') // 去掉 url(http...) 外链（保留 data: 等本地资源）
    .replace(/url\s*\(\s*(['"]?)javascript:/gi, 'url($1'); // 防 javascript: 伪协议
}

/** 打开自定义 CSS 弹窗 */
function openCssModal() {
  const modal = document.getElementById('cssModal');
  const nameEl = document.getElementById('cssFileName');
  if (!modal) return;
  // 显示当前是否已应用样式（有缓存则提示已应用）
  const has = !!(localStorage.getItem(CSS_STORE_KEY));
  if (nameEl) nameEl.textContent = has ? '已应用自定义样式' : '未选择文件';
  // 清空上次选择的文件（保证每次重新选文件都触发 change 事件）
  const fileInput = document.getElementById('cssFileInput');
  if (fileInput) fileInput.value = '';
  modal.classList.add('active');
}

/** 初始化自定义 CSS 弹窗的交互（boot 时调用一次） */
function initCssModal() {
  const modal = document.getElementById('cssModal');
  const fileInput = document.getElementById('cssFileInput');
  const chooseBtn = document.getElementById('cssChooseBtn');
  const nameEl = document.getElementById('cssFileName');
  if (!modal || !fileInput) return;

  // 当前选中的文件内容缓存
  let pendingCss = '';

  // 点「选择文件」按钮触发文件选择
  if (chooseBtn) {
    chooseBtn.addEventListener('click', () => fileInput.click());
  }

  // 选择文件后读取内容
  fileInput.addEventListener('change', () => {
    const file = fileInput.files[0];
    if (!file) return;
    if (!/\.css$/i.test(file.name)) {
      showToast('请选择 .css 文件');
      fileInput.value = '';
      return;
    }
    if (file.size > 100 * 1024) {
      showToast('文件太大了，请选 100KB 以内的 CSS');
      fileInput.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      pendingCss = String(reader.result || '');
      if (nameEl) nameEl.textContent = file.name + '（' + pendingCss.length + ' 字）';
    };
    reader.onerror = () => {
      showToast('读取文件失败');
      pendingCss = '';
    };
    reader.readAsText(file, 'utf-8');
  });

  // 预设「暗色主题」：一键套用内置暗色 CSS
  const darkBtn = document.getElementById('cssDarkPreset');
  if (darkBtn) {
    darkBtn.addEventListener('click', () => {
      const css = DARK_THEME_CSS;
      pendingCss = css;
      localStorage.setItem(CSS_STORE_KEY, css);
      applyCustomCss(css);
      if (nameEl) nameEl.textContent = '暗色主题（内置）';
      showToast('暗色主题已应用');
    });
  }

  // 下载暗色 CSS 模板（作为插件模板，可改后重新上传）
  const dlBtn = document.getElementById('cssDownloadBtn');
  if (dlBtn) {
    dlBtn.addEventListener('click', () => {
      const blob = new Blob([DARK_THEME_CSS], { type: 'text/css;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'dark-theme.css';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast('暗色 CSS 模板已下载');
    });
  }

  // 应用
  const confirmBtn = document.getElementById('cssConfirm');
  if (confirmBtn) {
    confirmBtn.addEventListener('click', () => {
      if (pendingCss) {
        localStorage.setItem(CSS_STORE_KEY, pendingCss);
        applyCustomCss(pendingCss);
        showToast('样式已应用');
      } else {
        // 没选文件：保持现状，不覆盖已有样式
        showToast('请先选择一个 .css 文件');
        return;
      }
      modal.classList.remove('active');
    });
  }

  // 清除样式
  const clearBtn = document.getElementById('cssClear');
  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      pendingCss = '';
      localStorage.removeItem(CSS_STORE_KEY);
      const el = document.getElementById('custom-css-style');
      if (el) el.remove();
      if (nameEl) nameEl.textContent = '未选择文件';
      if (fileInput) fileInput.value = '';
      showToast('样式已清除');
    });
  }

  // 取消
  const cancelBtn = document.getElementById('cssCancel');
  if (cancelBtn) {
    cancelBtn.addEventListener('click', () => {
      pendingCss = '';
      if (fileInput) fileInput.value = '';
      modal.classList.remove('active');
    });
  }

  // 点遮罩关闭
  modal.addEventListener('click', (e) => {
    if (e.target === modal) modal.classList.remove('active');
  });
}

/** 检测总群新消息，符合条件时弹系统通知（后台也会跑） */
async function checkNotify() {
  if (!notifyEnabled) return;
  if (!('Notification' in window) || Notification.permission !== 'granted') return;

  let msgs;
  try {
    msgs = await CloudDB.getMessages('all', 1);
  } catch (err) {
    return; // 拉取失败静默，下轮再试
  }
  if (!msgs.length) return;
  const latest = msgs[msgs.length - 1];

  // 悄悄话对当前用户不可见时，不通知（也不泄露内容）
  if (!canSeeWhisper(latest)) return;

  // 和上次已通知的是同一条就跳过
  if (latest.id === lastNotifiedMsgId) return;

  // 第一次只记录不通知（避免一进页面就弹历史消息）
  if (lastNotifiedMsgId === null) {
    lastNotifiedMsgId = latest.id;
    return;
  }

  // 自己发的消息不通知
  if (latest.senderId === currentUser.id) {
    lastNotifiedMsgId = latest.id;
    return;
  }

  // 正开着总群看就不弹（已经看到了）；切到后台或别的 Tab 才弹
  if (!document.hidden && activeTab === 'all') {
    lastNotifiedMsgId = latest.id;
    return;
  }

  lastNotifiedMsgId = latest.id;

  const body = latest.type === 'image' ? '[图片]'
    : latest.type === 'video' ? '[视频]'
      : latest.type === 'audio' ? '[语音]'
        : latest.type === 'bilibili' ? '[B站视频]'
          : latest.type === 'markdown' ? '[MD] ' + mdPreview(latest.content)
            : latest.type === 'file' ? '[文件] ' + fileDisplayName(latest.content)
              : latest.type === 'redpacket' ? '[红包]'
          : (latest.content.length > 60 ? latest.content.slice(0, 60) + '...' : latest.content);
  // 通知标题里的名字按 senderId 查当前用户名（改名后也显示新名字）
  const notifSender = usersById.get(latest.senderId);
  const notifName = (notifSender && notifSender.username) ? notifSender.username : latest.senderName;
  try {
    const n = new Notification('鹦鹉论坛 2.0 · ' + notifName, {
      body: body,
      tag: 'parakeet-' + latest.id, // 同一条消息不重复弹
    });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch (e) {
    /* 某些环境构造通知失败，忽略 */
  }
}

/** 聊天 ID 转成显示名：总群 / 群名 / 对方用户名 */
function getChatDisplayName(chatId) {
  if (chatId === 'all') return '总群';
  if (chatId && chatId.startsWith('pm_')) {
    const pair = chatId.slice(3).split('_');
    const otherId = pair[0] === currentUser.id ? pair[1] : pair[0];
    const other = usersById.get(otherId);
    return other ? other.username : '私聊';
  }
  if (chatId && chatId.startsWith('grp_')) {
    const group = myGroups.find(g => g.id === chatId.slice(4));
    return group ? group.name : '群聊';
  }
  return '新消息';
}

/** 弹出一张站内通知卡片；点卡片跳到对应聊天，6 秒后自动消失 */
function showInSiteNotice(m) {
  // 用户关掉「站内消息」开关后不弹卡片（系统通知不受影响）
  if (!inSiteNotifyEnabled) return;
  // 兜底：不是自己参与的聊天，绝不弹（防止别处调用时漏过滤）
  if (!isMyChat(m.chatId)) return;
  let box = document.getElementById('inSiteNotices');
  if (!box) {
    box = document.createElement('div');
    box.id = 'inSiteNotices';
    box.className = 'in-site-notices';
    document.body.appendChild(box);
  }
  // 屏幕上最多留 4 张，防止刷屏
  while (box.children.length >= 4) box.removeChild(box.firstChild);

  const sender = usersById.get(m.senderId);
  const name = (sender && sender.username) ? sender.username : (m.senderName || '有人');
  const body = m.type === 'image' ? '[图片]'
    : m.type === 'video' ? '[视频]'
      : m.type === 'audio' ? '[语音]'
      : m.type === 'bilibili' ? '[B站视频]'
        : m.type === 'markdown' ? '[MD] ' + mdPreview(m.content)
          : m.type === 'file' ? '[文件] ' + fileDisplayName(m.content)
            : m.type === 'redpacket' ? '[红包]'
          : (String(m.content || '').length > 40 ? String(m.content).slice(0, 40) + '…' : String(m.content || ''));

  const card = document.createElement('div');
  card.className = 'in-site-notice';

  const head = document.createElement('div');
  head.className = 'in-site-notice-head';
  const who = document.createElement('strong');
  who.textContent = name;
  const where = document.createElement('span');
  where.textContent = getChatDisplayName(m.chatId);
  const close = document.createElement('span');
  close.className = 'in-site-notice-close';
  close.textContent = '×';
  close.title = '关闭';
  close.addEventListener('click', e => { e.stopPropagation(); card.remove(); });
  head.appendChild(who);
  head.appendChild(where);
  head.appendChild(close);

  const text = document.createElement('div');
  text.className = 'in-site-notice-body';
  text.textContent = body; // 用 textContent，消息内容不会被当成 HTML

  card.appendChild(head);
  card.appendChild(text);
  card.addEventListener('click', () => {
    card.remove();
    window.focus();
    if (activeTab === 'all') selectChat(m.chatId);
    else switchTab('all').then(() => selectChat(m.chatId));
  });

  box.appendChild(card);
  setTimeout(() => card.remove(), 6000);
}

/** 站内新消息检测：不依赖浏览器通知权限，HTTP 下也能弹；后台标签页也跑
 *  即使开关关闭也照常维护去重集合，避免重新开启后一次性补弹一堆历史消息 */
async function checkInSiteNotify() {
  let recent;
  try {
    recent = await CloudDB.getRecentMessages(50);
  } catch (err) { return; } // 拉取失败静默，下轮再试

  const fresh = [];
  recent.forEach(m => {
    if (!m || !m.id || inSiteKnownMsgIds.has(m.id)) return;
    inSiteKnownMsgIds.add(m.id);
    if (!inSiteInit) return; // 首次只记录历史消息，避免一进页面就弹一堆
    // 只通知自己参与的聊天：别人私聊/没加入的群聊一律不弹（修复重大隐私 Bug）
    if (!isMyChat(m.chatId)) return;
    fresh.push(m);
  });
  if (!inSiteInit) inSiteInit = true;
  if (fresh.length === 0 || !inSiteNotifyEnabled) return;

  // 每个聊天只弹最新一条，最多 3 张卡片
  const byChat = new Map();
  fresh.forEach(m => { if (!byChat.has(m.chatId)) byChat.set(m.chatId, m); });
  Array.from(byChat.values()).slice(0, 3).forEach(m => {
    if (m.senderId === currentUser.id || m.type === 'system') return;
    if (!canSeeWhisper(m)) return; // 悄悄话不可见时不泄露内容
    if (!document.hidden && activeTab === 'all' && activeChatId === m.chatId) return; // 正在看就不弹
    showInSiteNotice(m);
  });

  // 去重集合别无限增长
  if (inSiteKnownMsgIds.size > 300) {
    inSiteKnownMsgIds = new Set(Array.from(inSiteKnownMsgIds).slice(-150));
  }
}

function initUsernameModal() {
  const modal = document.getElementById('usernameModal');
  if (!modal) return;
  const input = document.getElementById('newUsername');
  document.getElementById('usernameCancel').addEventListener('click', () =>
    modal.classList.remove('active'));
  modal.addEventListener('click', e => {
    if (e.target === modal) modal.classList.remove('active');
  });
  document.getElementById('usernameConfirm').addEventListener('click', async () => {
    const newName = input.value.trim();
    if (!newName || newName.length < 2 || newName.length > 12) {
      showToast('用户名 2~12 个字');
      return;
    }
    if (newName === currentUser.username) {
      showToast('新用户名跟原来一样');
      return;
    }
    try {
      await CloudDB.updateUsername(currentUser.id, newName);
      const isAdminFree = currentUser.isAdmin || currentUser.isSuperAdmin;
      let left = currentUser.renameCards || 0;
      if (!isAdminFree) {
        // 普通用户改名成功后消耗一张改名卡
        left = await CloudDB.consumeRenameCard(currentUser.id);
      }
      currentUser.username = newName;
      currentUser.renameCards = left;
      setCurrentUser(currentUser);
      renderHeaderIdentity();
      // 刷新用户缓存 + 重渲染消息/工单，让历史消息和工单里的名字跟着改成新名
      await refreshUsers();
      await refreshActiveMessages();
      await refreshTicketsList();
      showToast(isAdminFree ? '用户名已更新' : ('用户名已更新，剩余改名卡 ' + left + ' 张'));
      modal.classList.remove('active');
    } catch (err) {
      if (!(await onAutoMuteError(err))) showToast('修改失败：' + err.message);
    }
  });
}

function initPasswordModal() {
  const modal = document.getElementById('passwordModal');
  if (!modal) return;
  const oldPw = document.getElementById('oldPassword');
  const newPw = document.getElementById('newPassword');
  const newPw2 = document.getElementById('newPassword2');
  document.getElementById('passwordCancel').addEventListener('click', () =>
    modal.classList.remove('active'));
  modal.addEventListener('click', e => {
    if (e.target === modal) modal.classList.remove('active');
  });
  document.getElementById('passwordConfirm').addEventListener('click', async () => {
    const oldP = oldPw.value;
    const newP = newPw.value;
    const newP2 = newPw2.value;
    if (!oldP || !newP) { showToast('请填写完整'); return; }
    if (newP.length < 2) { showToast('新密码至少 2 位'); return; }
    if (newP !== newP2) { showToast('两次新密码不一致'); return; }
    try {
      await CloudDB.updatePassword(currentUser.id, oldP, newP);
      showToast('密码已修改，下次登录用新密码');
      modal.classList.remove('active');
      oldPw.value = newPw.value = newPw2.value = '';
    } catch (err) {
      showToast(err.message || '修改失败');
    }
  });
}

// ========== 个人简介弹窗 ==========

function initBioModal() {
  const modal = document.getElementById('bioModal');
  if (!modal) return;
  const input = document.getElementById('bioInput');
  const count = document.getElementById('bioCount');

  input.addEventListener('input', () => {
    count.textContent = input.value.length;
  });

  document.getElementById('bioCancel').addEventListener('click', () =>
    modal.classList.remove('active'));
  modal.addEventListener('click', e => {
    if (e.target === modal) modal.classList.remove('active');
  });

  document.getElementById('bioConfirm').addEventListener('click', async () => {
    const text = input.value.trim();
    if (text.length > 300) { showToast('简介最多 300 字'); return; }
    try {
      const bio = await CloudDB.updateBio(currentUser.id, text);
      currentUser.bio = bio;
      setCurrentUser(currentUser);
      modal.classList.remove('active');
      renderProfilePage();
      showToast('简介已保存');
    } catch (err) {
      if (!(await onAutoMuteError(err))) showToast('保存失败：' + err.message);
    }
  });
}

// ========== 任务中心（完成互动，赢取限定头像框） ==========

async function renderTasksPage() {
  const grid = document.getElementById('tasksGrid');
  if (!grid) return;
  let state = {}, customs = [];
  try {
    const [res, customList] = await Promise.all([
      CloudDB.getTaskState(currentUser.id),
      CloudDB.getCustomFrames()
    ]);
    state = res.tasks || {};
    customs = customList || [];
  } catch (err) {
    grid.innerHTML = '<div class="ticket-empty">加载失败：' + escapeHtml(err.message) + '</div>';
    return;
  }

  const initial = escapeHtml(currentUser.username.charAt(0).toUpperCase());
  grid.innerHTML = TASK_ITEMS.map(t => {
    const st = state[t.id] || {};
    const done = !!st.done;
    const claimed = !!st.claimed;
    // 奖励可能是内置框，也可能是管理员已上架的自定义头像框
    const builtin = FRAME_ITEMS.find(f => f.id === t.reward);
    const custom = builtin ? null : customs.find(f => f.id === t.reward && f.type === 'avatar');
    const frameName = builtin ? builtin.name : (custom ? custom.name : '限定头像框');
    const demoHtml = custom
      ? customFrameWrap(`<div class="shop-avatar-demo" style="background:${roleAvatarColor(currentUser)};">${initial}</div>`, custom)
      : `<div class="shop-avatar-demo avatar-frame-${escapeHtml(t.reward)}">${initial}</div>`;
    return `
      <div class="task-card ${claimed ? 'claimed' : (done ? 'ready' : '')}">
        <div class="task-card-top">
          <div class="task-icon">${escapeHtml(t.icon)}</div>
          <div class="task-info">
            <div class="task-title">${escapeHtml(t.title)}</div>
            <div class="task-desc">${escapeHtml(t.desc)}</div>
          </div>
          <span class="task-status-badge">${claimed ? '已领取' : (done ? '可领取' : '进行中')}</span>
        </div>
        <div class="task-reward">
          ${demoHtml}
          <div class="task-reward-text">
            <div class="task-reward-label">限定头像框</div>
            <div class="task-reward-name">${escapeHtml(frameName)}</div>
          </div>
          <button class="shop-buy-btn ${claimed ? 'owned' : ''}" data-claim-task="${t.id}"
                  ${claimed || !done ? 'disabled' : ''}>
            ${claimed ? '已领取' : (done ? '领取奖励' : '未完成')}
          </button>
        </div>
      </div>
    `;
  }).join('');

  grid.onclick = async (e) => {
    const btn = e.target.closest('[data-claim-task]');
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    try {
      const res = await CloudDB.claimTask(currentUser.id, btn.dataset.claimTask);
      if (!res.ok) { showToast(res.msg || '领取失败'); await renderTasksPage(); return; }
      const owned = Array.isArray(currentUser.ownedFrames) ? currentUser.ownedFrames.slice() : [];
      if (res.frame && !owned.includes(res.frame)) owned.push(res.frame);
      currentUser.ownedFrames = owned;
      setCurrentUser(currentUser);
      renderHeaderIdentity();
      showToast('已解锁限定头像框，去商店即可佩戴');
      await renderTasksPage();
    } catch (err) {
      showToast('领取失败：' + err.message);
      btn.disabled = false;
    }
  };

  const refreshBtn = document.getElementById('tasksRefreshBtn');
  if (refreshBtn) refreshBtn.onclick = () => renderTasksPage();
}

// ========== 金币商店 ==========

async function renderShopPage() {
  const grid = document.getElementById('shopGrid');
  const coinsEl = document.getElementById('shopCoins');
  if (!grid) return;

  // 先刷新自定义框缓存和头像框价格表，渲染商品时要用
  await Promise.all([refreshCustomFrames(), refreshFramePrices()]);

  const coins = currentUser.coins || 0;
  if (coinsEl) coinsEl.textContent = '我的金币：' + formatCoins(coins);

  // 小游戏入口
  renderGameEntry();

  // 股票面板
  renderStockPanel();

  // 金币榜前五
  renderCoinRanking();

  // 已拥有的头像框列表（买过的框可反复切换佩戴，不再需要重复购买）
  const ownedFrames = currentUser.ownedFrames || [];
  // 当前佩戴的框
  const wearingFrame = currentUser.avatarFrame || '';
  // 已拥有的消息框 / 当前佩戴的消息框
  const ownedBubbles = currentUser.ownedBubbles || [];
  const wearingBubble = currentUser.bubbleFrame || '';
  // 一日管理员是否还在生效
  const now = Date.now();
  const adminActive = currentUser.isDayAdmin;

  let html = '';

  // 头像框商品（价格由管理员单独设置，-1 为不可购买）
  const frameCardPriceText = (price, owned, limited) => owned ? '已拥有'
    : (limited ? '任务限定' : (price === -1 ? '不可购买' : (price === 0 ? '免费' : price + ' 金币')));
  const frameCardBtnText = (price, owned, wearing, limited) => wearing ? '佩戴中'
    : (owned ? '佩戴' : (limited ? '任务获得' : (price === -1 ? '不可购买' : (price === 0 ? '免费领取' : '购买'))));

  FRAME_ITEMS.forEach(item => {
    const owned = ownedFrames.includes(item.id);
    const wearing = wearingFrame === item.id;
    // 限定框恒不可购买，只能做任务解锁；已拥有时可正常佩戴
    const price = item.limited ? -1 : framePriceOf(item.id);
    const unavailable = price === -1 && !owned;
    html += `
      <div class="shop-card ${owned ? 'owned' : ''} ${unavailable ? 'unavailable' : ''}">
        <div class="shop-card-preview">
          <div class="shop-avatar-demo avatar-frame-${item.id}">${escapeHtml(currentUser.username.charAt(0).toUpperCase())}</div>
        </div>
        <div class="shop-card-name">${escapeHtml(item.name)}</div>
        <div class="shop-card-price">${frameCardPriceText(price, owned, item.limited)}</div>
        <button class="shop-buy-btn ${wearing ? 'owned' : ''}" data-item="${item.id}" ${wearing || unavailable ? 'disabled' : ''}>
          ${frameCardBtnText(price, owned, wearing, item.limited)}
        </button>
      </div>
    `;
  });

  // 自定义头像框商品（管理员上架）：预览用跟实际头像一致的渲染
  customFramesList.filter(f => f.type === 'avatar').forEach(item => {
    const owned = ownedFrames.includes(item.id);
    const wearing = wearingFrame === item.id;
    const price = framePriceOf(item.id);
    const unavailable = price === -1 && !owned;
    const demoInner = `<div class="shop-avatar-demo" style="background:${roleAvatarColor(currentUser)};">${escapeHtml(currentUser.username.charAt(0).toUpperCase())}</div>`;
    html += `
      <div class="shop-card ${owned ? 'owned' : ''} ${unavailable ? 'unavailable' : ''}">
        <div class="shop-card-preview">${customFrameWrap(demoInner, item)}</div>
        <div class="shop-card-name">${escapeHtml(item.name)}</div>
        <div class="shop-card-price">${frameCardPriceText(price, owned)}</div>
        <button class="shop-buy-btn ${wearing ? 'owned' : ''}" data-item="${item.id}" data-kind="avatar" ${wearing || unavailable ? 'disabled' : ''}>
          ${frameCardBtnText(price, owned, wearing)}
        </button>
      </div>
    `;
  });

  // 一日管理员商品
  html += `
    <div class="shop-card ${adminActive ? 'owned' : ''}">
      <div class="shop-card-preview">
        <div class="shop-avatar-demo admin-day-demo">管</div>
      </div>
      <div class="shop-card-name">一日管理员</div>
      <div class="shop-card-price">${ADMIN_DAY_PRICE} 金币</div>
      <div class="shop-card-desc">${adminActive ? '生效中' : '24 小时内可删除消息/工单'}</div>
      <button class="shop-buy-btn" data-item="admin-day">${adminActive ? '续期一天' : '购买'}</button>
    </div>
  `;

  // 改名卡商品
  html += `
    <div class="shop-card">
      <div class="shop-card-preview">
        <div class="shop-avatar-demo rename-card-demo">名</div>
      </div>
      <div class="shop-card-name">改名卡</div>
      <div class="shop-card-price">${RENAME_CARD_PRICE} 金币</div>
      <div class="shop-card-desc">当前持有 ${currentUser.renameCards || 0} 张</div>
      <button class="shop-buy-btn" data-item="rename-card">购买</button>
    </div>
  `;

  // 炫酷登录商品
  const coolOwned = !!currentUser.coolLogin;
  html += `
    <div class="shop-card ${coolOwned ? 'owned' : ''}">
      <div class="shop-card-preview">
        <div class="shop-avatar-demo cool-login-demo">酷</div>
      </div>
      <div class="shop-card-name">炫酷登录</div>
      <div class="shop-card-price">${coolOwned ? '已拥有' : (COOL_LOGIN_PRICE + ' 金币')}</div>
      <div class="shop-card-desc">登录时全体在线用户屏幕播放特效</div>
      <button class="shop-buy-btn ${coolOwned ? 'owned' : ''}" data-item="cool-login" ${coolOwned ? 'disabled' : ''}>
        ${coolOwned ? '已拥有' : '购买'}
      </button>
    </div>
  `;

  // 烟花登录商品
  const fireworkOwned = !!currentUser.fireworkLogin;
  html += `
    <div class="shop-card ${fireworkOwned ? 'owned' : ''}">
      <div class="shop-card-preview">
        <div class="shop-avatar-demo firework-login-demo">🎆</div>
      </div>
      <div class="shop-card-name">烟花登录</div>
      <div class="shop-card-price">${fireworkOwned ? '已拥有' : (FIREWORK_LOGIN_PRICE + ' 金币')}</div>
      <div class="shop-card-desc">登录时全体在线用户屏幕绽放烟花</div>
      <button class="shop-buy-btn ${fireworkOwned ? 'owned' : ''}" data-item="firework-login" ${fireworkOwned ? 'disabled' : ''}>
        ${fireworkOwned ? '已拥有' : '购买'}
      </button>
    </div>
  `;

  // 消息框商品（管理员上架）
  customFramesList.filter(f => f.type === 'bubble').forEach(item => {
    const owned = ownedBubbles.includes(item.id);
    const wearing = wearingBubble === item.id;
    const bSpec = frameStyleSpecSafe(item);
    html += `
      <div class="shop-card ${owned ? 'owned' : ''}">
        <div class="shop-card-preview">
          <div class="shop-bubble-demo custom-bubble ${bSpec.cls}" style="--bubble-border:${item.color};--bubble-bg:${hexToRgba(item.color, 0.12)};${bSpec.style}">聊</div>
        </div>
        <div class="shop-card-name">${escapeHtml(item.name)}</div>
        <div class="shop-card-price">${owned ? '已拥有' : (BUBBLE_PRICE + ' 金币')}</div>
        <button class="shop-buy-btn ${wearing ? 'owned' : ''}" data-item="${item.id}" data-kind="bubble" ${wearing ? 'disabled' : ''}>
          ${wearing ? '使用中' : (owned ? '使用' : '购买')}
        </button>
      </div>
    `;
  });

  grid.innerHTML = html;

  // 事件委托：购买
  grid.onclick = async (e) => {
    const btn = e.target.closest('.shop-buy-btn');
    if (!btn || btn.disabled) return;
    const item = btn.dataset.item;
    const kind = btn.dataset.kind || 'avatar'; // bubble = 消息框，avatar = 头像框

    // 查商品名（消息框/自定义头像框从自定义列表查，内置头像框从 FRAME_ITEMS 查）
    const nameOf = (id) => {
      const b = FRAME_ITEMS.find(f => f.id === id);
      if (b) return b.name;
      const c = customFramesList.find(f => f.id === id);
      return c ? c.name : id;
    };

    const label = item === 'admin-day' ? '一日管理员'
      : (item === 'rename-card' ? '改名卡'
        : (item === 'cool-login' ? '炫酷登录'
          : (item === 'firework-login' ? '烟花登录' : nameOf(item))));
    const price = item === 'admin-day' ? ADMIN_DAY_PRICE
      : (item === 'rename-card' ? RENAME_CARD_PRICE
        : (item === 'cool-login' ? COOL_LOGIN_PRICE
          : (item === 'firework-login' ? FIREWORK_LOGIN_PRICE
            : (kind === 'bubble' ? BUBBLE_PRICE
              : (FRAME_ITEMS.some(f => f.id === item && f.limited) ? -1 : framePriceOf(item))))));
    // 已拥有的不扣金币，无需确认；未拥有的（购买）才确认
    const isOwnedNoCost =
      (item === 'cool-login' && currentUser.coolLogin) ||
      (item === 'firework-login' && currentUser.fireworkLogin) ||
      (kind === 'bubble'
        ? (currentUser.ownedBubbles || []).includes(item)
        : ((currentUser.ownedFrames || []).includes(item) && item !== 'admin-day' && item !== 'rename-card'));
    // 价格 -1：前端双保险，直接拦截购买
    if (!isOwnedNoCost && price === -1) { showToast('该头像框暂不可购买'); return; }
    if (!isOwnedNoCost && !confirm(price === 0
      ? '确定免费领取「' + label + '」吗？'
      : '确定花 ' + price + ' 金币购买「' + label + '」吗？')) return;

    try {
      const res = kind === 'bubble'
        ? await CloudDB.buyBubble(currentUser.id, item)
        : await CloudDB.buyItem(currentUser.id, item);
      if (!res.ok) {
        showToast(res.msg || '购买失败');
        return;
      }
      // 更新本地金币和已购状态
      currentUser.coins = res.coins;
      setCurrentUser(currentUser);
      renderCoins();
      if (kind === 'bubble') {
        currentUser.bubbleFrame = res.bubble;
        if (res.ownedBubbles) {
          currentUser.ownedBubbles = res.ownedBubbles;
        } else if (!(currentUser.ownedBubbles || []).includes(res.bubble)) {
          currentUser.ownedBubbles = (currentUser.ownedBubbles || []).concat(res.bubble);
        }
        setCurrentUser(currentUser);
      } else if (item === 'rename-card') {
        currentUser.renameCards = res.renameCards;
        setCurrentUser(currentUser);
      } else if (item === 'cool-login') {
        currentUser.coolLogin = true;
        setCurrentUser(currentUser);
      } else if (item === 'firework-login') {
        currentUser.fireworkLogin = true;
        setCurrentUser(currentUser);
      } else if (item !== 'admin-day') {
        currentUser.avatarFrame = res.frame;
        // 更新已拥有列表（购买新框时后端返回新列表）
        if (res.ownedFrames) {
          currentUser.ownedFrames = res.ownedFrames;
        } else if (!(currentUser.ownedFrames || []).includes(res.frame)) {
          currentUser.ownedFrames = (currentUser.ownedFrames || []).concat(res.frame);
        }
        setCurrentUser(currentUser);
        // 头像框立即生效，刷新头像显示
        renderHeaderIdentity();
      } else {
        currentUser.adminExpireAt = res.adminExpireAt;
        currentUser.isDayAdmin = true;
        setCurrentUser(currentUser);
      }
      showToast(kind === 'bubble'
        ? (res.alreadyOwned ? '已使用该消息框' : '购买成功！')
        : (item === 'rename-card' ? '改名卡 +1，现在有 ' + (res.renameCards || 0) + ' 张'
          : (item === 'cool-login' ? '已开通炫酷登录！下次登录会放特效'
            : (item === 'firework-login' ? '已开通烟花登录！下次登录会绽放烟花'
              : (res.alreadyOwned ? '已佩戴' : '购买成功！')))));
      renderShopPage(); // 重新渲染商店（更新「佩戴中/已拥有」状态）
    } catch (err) {
      showToast('购买失败：' + err.message);
    }
  };
}

// ========== 金币榜 ==========

async function renderCoinRanking() {
  const panel = document.getElementById('coinRankPanel');
  if (!panel) return;

  let ranking;
  try {
    ranking = await CloudDB.getCoinRanking(5);
  } catch (err) {
    panel.innerHTML = `<div class="coin-rank-error">金币榜加载失败</div>`;
    return;
  }

  // 没数据（比如全班都 0 金币）时隐藏
  if (!ranking.length || ranking.every(r => r.coins <= 0)) {
    panel.innerHTML = '';
    return;
  }

  // 前三名用奖牌 emoji，其余用数字序号
  const medals = ['🥇', '🥈', '🥉'];
  let rows = '';
  ranking.forEach((r, i) => {
    const badge = i < 3
      ? `<span class="coin-rank-medal">${medals[i]}</span>`
      : `<span class="coin-rank-num">${i + 1}</span>`;
    const isMe = r.username === currentUser.username;
    rows += `
      <div class="coin-rank-row ${isMe ? 'me' : ''}">
        <div class="coin-rank-badge">${badge}</div>
        <div class="coin-rank-name">${escapeHtml(r.username)}${isMe ? '（我）' : ''}</div>
        <div class="coin-rank-coins">${formatCoins(r.coins)}</div>
      </div>
    `;
  });

  panel.innerHTML = `
    <div class="coin-rank-title">金币榜</div>
    ${rows}
  `;
}

// ========== 小游戏：接金币 ==========

/**
 * 渲染商店页顶部的小游戏入口卡片（显示今日剩余次数 + 开始按钮）。
 */
async function renderGameEntry() {
  const entry = document.getElementById('gameEntry');
  if (!entry) return;

  let remaining = GAME_DAILY_LIMIT;
  try {
    const state = await CloudDB.getGameState(currentUser.id);
    remaining = state.remaining;
  } catch (err) { /* 查询失败按满次数显示，点开始会再校验 */ }

  entry.innerHTML = `
    <div class="game-entry-card">
      <div class="game-entry-left">
        <div class="game-entry-icon">🎮</div>
        <div class="game-entry-info">
          <div class="game-entry-title">接金币小游戏</div>
          <div class="game-entry-desc">接住掉落的金币赚金币！今天还能玩 <b>${remaining}</b> 次</div>
        </div>
      </div>
      <button class="btn btn-primary game-start-btn" id="gameStartBtn" ${remaining <= 0 ? 'disabled' : ''}>
        ${remaining <= 0 ? '今日次数用完' : '开始游戏'}
      </button>
    </div>
  `;

  const btn = document.getElementById('gameStartBtn');
  if (btn) btn.addEventListener('click', startCoinGame);
}

/**
 * 开始接金币游戏：打开全屏游戏弹窗，30 秒内左右移动篮子接金币。
 * 结束后按得分调 claimGameReward 结算金币。
 */
function startCoinGame() {
  // 已有一个游戏在跑就先关掉
  const old = document.getElementById('gameModal');
  if (old) old.remove();

  // 游戏弹窗
  const modal = document.createElement('div');
  modal.id = 'gameModal';
  modal.className = 'game-modal';
  modal.innerHTML = `
    <div class="game-modal-box">
      <div class="game-hud">
        <span>得分 <b id="gameScore">0</b></span>
        <span>时间 <b id="gameTime">30</b>s</span>
        <button class="game-close-btn" id="gameCloseBtn">×</button>
      </div>
      <div class="game-canvas" id="gameCanvas"></div>
      <div class="game-hint">← → 方向键或移动鼠标控制篮子</div>
    </div>
  `;
  document.body.appendChild(modal);

  const canvas = document.getElementById('gameCanvas');
  const scoreEl = document.getElementById('gameScore');
  const timeEl = document.getElementById('gameTime');
  const basket = document.createElement('div');
  basket.className = 'game-basket';
  canvas.appendChild(basket);

  // 缓存画布尺寸：避免 mousemove 里反复 getBoundingClientRect 触发强制重排
  let canvasW = canvas.clientWidth || 480;
  let canvasH = canvas.clientHeight || 360;
  const basketW = 16;         // 篮子宽度（百分比）
  const ITEM_W = 4;           // 掉落物宽度（百分比）

  // 重新测量画布（窗口尺寸变化时更新）
  const measure = () => { canvasW = canvas.clientWidth || canvasW; canvasH = canvas.clientHeight || canvasH; };
  window.addEventListener('resize', measure);

  let score = 0;
  let timeLeft = 30;
  let basketX = 50;           // 篮子中心位置（百分比 0~100）
  let items = [];             // 掉落物数组
  let running = true;
  let rafId = null;
  let spawnTimer = 0;
  let lastFrame = performance.now();
  let timerInterval = null;

  // 用 transform 定位篮子（GPU 合成，比改 left 快，且避免 calc 百分比换算）
  const placeBasket = () => {
    const xPx = (basketX / 100) * canvasW - (basketW / 100) * canvasW / 2;
    basket.style.transform = 'translate3d(' + xPx + 'px, 0, 0)';
  };
  placeBasket();

  // 键盘控制
  const onKey = (e) => {
    if (e.key === 'ArrowLeft') { basketX = Math.max(0, basketX - 5); placeBasket(); }
    else if (e.key === 'ArrowRight') { basketX = Math.min(100, basketX + 5); placeBasket(); }
  };
  document.addEventListener('keydown', onKey);

  // 鼠标控制（用缓存的画布尺寸换算，不重复读取布局）
  const onMove = (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * 100;
    basketX = Math.max(0, Math.min(100, x));
    placeBasket();
  };
  canvas.addEventListener('mousemove', onMove);
  const onTouch = (e) => {
    const rect = canvas.getBoundingClientRect();
    const t = e.touches[0];
    const x = ((t.clientX - rect.left) / rect.width) * 100;
    basketX = Math.max(0, Math.min(100, x));
    placeBasket();
  };
  canvas.addEventListener('touchmove', onTouch, { passive: true });

  // 生成一个掉落物（金币 / 炸弹）
  const spawn = () => {
    const isBomb = Math.random() < 0.2; // 20% 概率是炸弹
    const el = document.createElement('div');
    el.className = 'game-item' + (isBomb ? ' bomb' : ' coin');
    // 金币用纯 CSS 画（不依赖 emoji：🪙 是 Unicode 13.0 新字符，鸿蒙等旧字体显示不出来）
    const inner = document.createElement('span');
    inner.className = 'game-item-inner';
    if (isBomb) inner.textContent = '💣';
    else inner.innerHTML = '<span class="coin-face">¥</span>';
    el.appendChild(inner);

    // 水平位置固定为 px（spawn 时算一次），之后每帧只改 transform 的 Y
    const xPct = Math.random() * 92 + 4;
    const xPx = (xPct / 100) * canvasW;
    const yPx = (-8 / 100) * canvasH;
    el.style.transform = 'translate3d(' + xPx + 'px, ' + yPx + 'px, 0)';
    canvas.appendChild(el);
    items.push({ el, isBomb, x: xPct, y: -8, speed: 1.5 + Math.random() * 1.5 });
  };

  // 主循环
  const loop = (now) => {
    if (!running) return;
    const dt = Math.min((now - lastFrame) / 1000, 0.05); // 限制单帧步长，切后台回来不会一次性掉一大截
    lastFrame = now;

    // 生成频率
    spawnTimer += dt;
    if (spawnTimer > 0.7) { spawnTimer = 0; spawn(); }

    // 移动 + 碰撞检测（每帧只写 transform，走 GPU 合成，不触发重排）
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i];
      it.y += it.speed * dt * 8;
      // 用 px 位移代替百分比 top：避免每帧重新按容器高度计算百分比
      const yPx = (it.y / 100) * canvasH;
      const xPx = (it.x / 100) * canvasW;
      it.el.style.transform = 'translate3d(' + xPx + 'px, ' + yPx + 'px, 0)';

      // 掉到底部：判断是否被篮子接住（用缓存的百分比坐标，不读 DOM 样式）
      if (it.y >= 88) {
        const itemCenter = it.x + ITEM_W / 2;
        const basketLeft = basketX - basketW / 2;
        const basketRight = basketX + basketW / 2;
        if (itemCenter >= basketLeft && itemCenter <= basketRight) {
          // 接住了
          if (it.isBomb) {
            score = Math.max(0, score - 2); // 炸弹扣 2 分
            it.el.classList.add('hit-bomb');
          } else {
            score += 1; // 金币 +1 分
            it.el.classList.add('hit-coin');
          }
          scoreEl.textContent = score;
          // 接住的物体播完命中动画再移除；先移出数组，不再参与位移计算
          items.splice(i, 1);
          setTimeout(() => it.el.remove(), 300);
          continue;
        }
        // 没接住：落地即移除
        it.el.remove();
        items.splice(i, 1);
      }
    }

    rafId = requestAnimationFrame(loop);
  };
  rafId = requestAnimationFrame(loop);

  // 倒计时
  timerInterval = setInterval(() => {
    timeLeft--;
    timeEl.textContent = timeLeft;
    if (timeLeft <= 0) {
      endGame();
    }
  }, 1000);

  // 结束游戏
  const endGame = () => {
    if (!running) return;
    running = false;
    cancelAnimationFrame(rafId);
    clearInterval(timerInterval);
    document.removeEventListener('keydown', onKey);
    canvas.removeEventListener('mousemove', onMove);
    canvas.removeEventListener('touchmove', onTouch);
    window.removeEventListener('resize', measure);

    // 结算：得分换算金币
    const reward = Math.min(Math.floor(score / 5), GAME_MAX_REWARD);
    modal.querySelector('.game-canvas').innerHTML = `
      <div class="game-result">
        <div class="game-result-title">时间到！</div>
        <div class="game-result-score">得分 ${score}</div>
        <div class="game-result-reward">获得 ${reward} 金币</div>
        <button class="btn btn-primary" id="gameClaimBtn">领取金币</button>
        <button class="btn btn-outline" id="gameAgainBtn">再玩一次</button>
      </div>
    `;

    document.getElementById('gameClaimBtn').addEventListener('click', async () => {
      try {
        const res = await CloudDB.claimGameReward(currentUser.id, score);
        if (!res.ok) { showToast(res.msg || '领取失败'); return; }
        currentUser.coins = res.coins;
        setCurrentUser(currentUser);
        renderCoins();
        showToast('领取成功！+' + res.reward + ' 金币，剩余 ' + res.remaining + ' 次');
        modal.remove();
        renderShopPage(); // 刷新入口剩余次数
      } catch (err) {
        showToast('领取失败：' + err.message);
      }
    });
    document.getElementById('gameAgainBtn').addEventListener('click', () => {
      modal.remove();
      startCoinGame();
    });
  };

  // 关闭按钮：中途退出不给金币
  document.getElementById('gameCloseBtn').addEventListener('click', () => {
    running = false;
    cancelAnimationFrame(rafId);
    clearInterval(timerInterval);
    document.removeEventListener('keydown', onKey);
    canvas.removeEventListener('mousemove', onMove);
    canvas.removeEventListener('touchmove', onTouch);
    window.removeEventListener('resize', measure);
    modal.remove();
  });
}

// ========== 股票（自选股数） ==========

async function renderStockPanel() {
  const panel = document.getElementById('stockPanel');
  if (!panel) return;

  let price;
  try {
    price = await CloudDB.getStockPrice();
  } catch (err) {
    panel.innerHTML = `<div class="stock-panel-error">股价加载失败：${escapeHtml(err.message)}</div>`;
    return;
  }
  lastStockPrice = price; // 供悬停信息卡读取

  const stockCount = currentUser.stockCount || 0;
  const coins = currentUser.coins || 0;
  // 股价相对初始价的涨跌（用于红绿显示，涨红跌绿，符合 A 股习惯）
  const diff = Math.round((price - STOCK_INIT_PRICE) * 10) / 10;
  const diffText = (diff >= 0 ? '+' : '') + diff.toFixed(1);
  const diffColor = diff >= 0 ? '#f5222d' : '#07c160'; // 涨红跌绿
  const oneSharePrice = Math.round(price * 10) / 10;
  const holdingValue = Math.round(stockCount * price * 10) / 10;

  panel.innerHTML = `
    <div class="stock-panel" data-stock-tip>
      <div class="stock-info">
        <div class="stock-name">鹦鹉股票</div>
        <div class="stock-price" style="color:${diffColor};">¥${price.toFixed(1)}</div>
        <div class="stock-change" style="color:${diffColor};">${diffText}</div>
      </div>
      <div class="stock-holding">
        <div class="stock-holding-label">我的持仓</div>
        <div class="stock-holding-count">${stockCount} 股</div>
        <div class="stock-holding-value">约值 ${formatCoins(holdingValue)} 金币</div>
      </div>

      <!-- 自选股数：想买几股填几股，实时算价 -->
      <div class="stock-buyer">
        <div class="stock-buyer-head">
          <span>交易股数</span>
          <span class="stock-buyer-max">最多可买 <b id="stockMaxShares">${maxBuyableShares()}</b> 股</span>
        </div>
        <div class="stock-stepper">
          <button class="stock-step" data-step="-10">−10</button>
          <button class="stock-step" data-step="-1">−</button>
          <input class="stock-shares-input" id="stockShares" type="number" min="0" step="1" value="1">
          <button class="stock-step" data-step="1">+</button>
          <button class="stock-step" data-step="10">+10</button>
        </div>
        <div class="stock-quick">
          <button class="stock-chip" data-shares="1">1 股</button>
          <button class="stock-chip" data-shares="10">10 股</button>
          <button class="stock-chip" data-shares="max">全仓</button>
        </div>
        <div class="stock-sum">
          <span>合计 <b id="stockCost" class="stock-cost">--</b></span>
          <span id="stockLeft" class="stock-left">--</span>
        </div>
        <div class="stock-actions">
          <button class="stock-btn buy" id="stockBuyBtn">买入</button>
          <button class="stock-btn sell" id="stockSellBtn" ${stockCount <= 0 ? 'disabled' : ''}>卖出</button>
        </div>
      </div>

      <div class="stock-tip">股价每天波动一次（5~30 之间）</div>
      ${currentUser.isSuperAdmin ? `
      <div class="stock-admin">
        <div class="stock-admin-label">大管理调价</div>
        <div class="stock-admin-row">
          <input type="number" class="stock-admin-input" id="stockAdminInput" min="10" max="20" step="0.1" placeholder="5~30">
          <button class="stock-btn admin" id="stockAdminBtn">设定股价</button>
        </div>
      </div>` : ''}
    </div>
  `;

  // ---- 自选股数实时算价 ----
  const sharesInput = document.getElementById('stockShares');
  const buyBtn = document.getElementById('stockBuyBtn');
  const sellBtn = document.getElementById('stockSellBtn');
  const costEl = document.getElementById('stockCost');
  const leftEl = document.getElementById('stockLeft');
  const maxEl = document.getElementById('stockMaxShares');

  function refreshStockCalc() {
    let n = parseInt(sharesInput.value, 10);
    if (isNaN(n) || n < 0) n = 0;

    const cost = Math.round(n * price * 10) / 10;
    const enough = cost <= coins;

    if (costEl) {
      costEl.textContent = formatCoins(cost) + ' 金币';
      costEl.classList.toggle('bad', n > 0 && !enough);
    }
    if (leftEl) {
      leftEl.textContent = n === 0
        ? '填入股数后显示'
        : (enough ? '买后剩 ' + formatCoins(Math.round((coins - cost) * 10) / 10)
                  : '还差 ' + formatCoins(Math.round((cost - coins) * 10) / 10));
      leftEl.classList.toggle('bad', n > 0 && !enough);
    }
    if (buyBtn) {
      buyBtn.disabled = !(n > 0 && enough);
      buyBtn.textContent = n > 0 ? ('买入 ' + n + ' 股') : '买入';
    }
    if (sellBtn) {
      sellBtn.disabled = stockCount <= 0;
      sellBtn.textContent = '卖出';
    }
    if (maxEl) maxEl.textContent = maxBuyableShares();
  }

  // 步进器
  panel.querySelectorAll('.stock-step').forEach(btn => {
    btn.addEventListener('click', () => {
      const d = Number(btn.dataset.step);
      let n = parseInt(sharesInput.value, 10);
      if (isNaN(n)) n = 0;
      n = Math.max(0, n + d);
      sharesInput.value = n;
      refreshStockCalc();
    });
  });
  // 快捷股数
  panel.querySelectorAll('.stock-chip').forEach(chip => {
    chip.addEventListener('click', () => {
      const v = chip.dataset.shares;
      sharesInput.value = v === 'max' ? maxBuyableShares() : v;
      refreshStockCalc();
    });
  });
  sharesInput.addEventListener('input', refreshStockCalc);

  // 买入 N 股
  buyBtn.addEventListener('click', async () => {
    const n = parseInt(sharesInput.value, 10);
    if (!n || n <= 0) { showToast('股数要大于 0'); return; }
    const cost = Math.round(n * price * 10) / 10;
    if (cost > coins) { showToast('金币不足，最多买 ' + maxBuyableShares() + ' 股'); return; }
    if (!confirm('花 ' + formatCoins(cost) + ' 金币买入 ' + n + ' 股（当前价 ¥' + price.toFixed(1) + '）？')) return;
    try {
      const res = await CloudDB.buyStock(currentUser.id, n, price);
      if (!res.ok) { showToast(res.msg || '买入失败'); return; }
      currentUser.coins = res.coins;
      currentUser.stockCount = res.stockCount;
      setCurrentUser(currentUser);
      renderCoins();
      showToast('买入成功！现在持有 ' + res.stockCount + ' 股');
      renderShopPage();
    } catch (err) {
      showToast('买入失败：' + err.message);
    }
  });

  // 卖出 N 股
  sellBtn.addEventListener('click', async () => {
    const n = parseInt(sharesInput.value, 10);
    if (!n || n <= 0) { showToast('股数要大于 0'); return; }
    if (n > stockCount) { showToast('你只持有 ' + stockCount + ' 股'); return; }
    const gain = Math.round(n * price * 10) / 10;
    if (!confirm('卖出 ' + n + ' 股，得 ' + formatCoins(gain) + ' 金币（当前价 ¥' + price.toFixed(1) + '）？')) return;
    try {
      const res = await CloudDB.sellStock(currentUser.id, n, price);
      if (!res.ok) { showToast(res.msg || '卖出失败'); return; }
      currentUser.coins = res.coins;
      currentUser.stockCount = res.stockCount;
      setCurrentUser(currentUser);
      renderCoins();
      showToast('卖出成功，得 ' + formatCoins(res.gain) + ' 金币');
      renderShopPage();
    } catch (err) {
      showToast('卖出失败：' + err.message);
    }
  });

  refreshStockCalc();

  // 大管理调价
  const adminBtn = document.getElementById('stockAdminBtn');
  if (adminBtn) {
    adminBtn.addEventListener('click', async () => {
      const input = document.getElementById('stockAdminInput');
      const val = input.value.trim();
      if (!val) { showToast('请输入目标股价（10~20）'); return; }
      const num = parseFloat(val);
      if (isNaN(num) || num < 10 || num > 20) { showToast('股价需在 10~20 之间'); return; }
      if (!confirm('确定把股价设定为 ¥' + num.toFixed(1) + ' 吗？')) return;
      try {
        const res = await CloudDB.setStockPrice(num);
        if (!res.ok) { showToast(res.msg || '设定失败'); return; }
        showToast('股价已设定为 ¥' + res.price.toFixed(1));
        renderShopPage(); // 刷新股价显示
      } catch (err) {
        showToast('设定失败：' + err.message);
      }
    });
  }
}

// ========== 我的 Tab ==========

function renderProfilePage() {
  const wrap = document.getElementById('profilePage');
  if (!wrap) return;

  const coins = currentUser.coins || 0;
  const online = isUserOnline(currentUser);

  wrap.innerHTML = `
    <div class="profile-layout">
      <div class="profile-card">
        ${avatarHtml(currentUser, 'profile-avatar')}
        <div class="profile-name" style="color:${roleNameColor(currentUser)};">${escapeHtml(currentUser.username)}</div>
        <div class="profile-role" style="background:${roleAvatarColor(currentUser)};color:#fff;">${roleName(currentUser)}</div>
        <div class="profile-divider"></div>
        <div class="profile-row">
          <span>金币</span>
          <span class="profile-row-value" style="color:#d48806;">${formatCoins(coins)}</span>
        </div>
        <div class="profile-row">
          <span>注册时间</span>
          <span class="profile-row-value">${formatDate(currentUser.createdAt)}</span>
        </div>
        <div class="profile-row">
          <span>在线状态</span>
          <span class="profile-row-value" style="color:${online ? 'var(--primary)' : '#999'};">${online ? '在线' : '离线'}</span>
        </div>
        <div class="profile-bio" id="profileBio">
          ${currentUser.bio ? escapeHtml(currentUser.bio) : '<span class="profile-bio-empty">还没有简介，点下面写一句吧</span>'}
        </div>
        <div class="profile-actions">
          <button class="btn btn-outline" id="profileBioBtn" style="width:100%;">${currentUser.bio ? '编辑简介' : '添加简介'}</button>
          <button class="btn btn-primary" id="profileSignInBtn" style="width:100%;" ${isSignedToday() ? 'disabled' : ''}>${isSignedToday() ? '今日已签到' : '每日签到（+2 金币）'}</button>
          <button class="btn btn-outline" id="profileLogoutBtn" style="width:100%;">退出登录</button>
        </div>
      </div>
      <div class="links-panel" id="linksPanel">
        <div class="links-header">
          <div>
            <div class="links-title">链接夹 <span class="links-count" id="linksCount">0</span></div>
            <div class="links-sub">收藏常用网址，跟着账号同步</div>
          </div>
          <button class="btn btn-primary btn-sm" id="linksAddBtn">＋ 添加链接</button>
        </div>
        <input type="text" class="input links-search" id="linksSearch" placeholder="搜索标题或网址..." autocomplete="off">
        <div class="links-list" id="linksList"></div>
      </div>
    </div>
  `;

  document.getElementById('profileBioBtn').addEventListener('click', () => {
    // 打开时带入当前简介，不然「编辑」会像从零开始写，容易把原内容覆盖掉
    const input = document.getElementById('bioInput');
    const count = document.getElementById('bioCount');
    if (input) {
      input.value = currentUser.bio || '';
      if (count) count.textContent = input.value.length;
    }
    document.getElementById('bioModal').classList.add('active');
    if (input) input.focus();
  });
  document.getElementById('profileSignInBtn').addEventListener('click', doSignIn);
  document.getElementById('profileLogoutBtn').addEventListener('click', () => {
    if (confirm('确定退出登录？')) {
      logout();
      window.location.href = 'index.html';
    }
  });

  // 链接夹
  document.getElementById('linksAddBtn').addEventListener('click', () => showLinkModal());
  document.getElementById('linksSearch').addEventListener('input', () => paintUserLinks(getCachedUserLinks()));
  renderLinksPanel();
}

// ========== 我的：链接夹 ==========

let userLinksCache = { userId: '', list: [] };

function getCachedUserLinks() {
  return currentUser && userLinksCache.userId === currentUser.id ? userLinksCache.list : [];
}

function setCachedUserLinks(list) {
  userLinksCache = { userId: currentUser ? currentUser.id : '', list: list || [] };
}

/** 把链接列表画到面板里（支持搜索过滤） */
function paintUserLinks(items) {
  const listEl = document.getElementById('linksList');
  const countEl = document.getElementById('linksCount');
  if (!listEl) return;
  if (countEl) countEl.textContent = items.length;
  const kw = (document.getElementById('linksSearch')?.value || '').trim().toLowerCase();
  const shown = kw ? items.filter(it => (it.title + ' ' + it.url).toLowerCase().includes(kw)) : items;
  if (!shown.length) {
    listEl.innerHTML = '<div class="link-empty">' +
      (items.length ? '没有找到匹配的链接' : '还没有收藏链接，点「＋ 添加链接」放一个吧') + '</div>';
    return;
  }
  listEl.innerHTML = shown.map(it => {
    let host = '';
    try { host = new URL(it.url).hostname.replace(/^www\./, ''); } catch (e) { host = it.url; }
    const initial = escapeHtml((it.title || host || '链').charAt(0).toUpperCase());
    return `
      <div class="link-item" data-link-id="${escapeHtml(it.id)}">
        <div class="link-icon">${initial}</div>
        <div class="link-info">
          <div class="link-title" title="${escapeHtml(it.title)}">${escapeHtml(it.title)}</div>
          <div class="link-url" title="${escapeHtml(it.url)}">${escapeHtml(host)}</div>
        </div>
        <div class="link-actions">
          <button type="button" class="link-btn" data-link-act="open" title="打开链接">打开</button>
          <button type="button" class="link-btn" data-link-act="edit" title="编辑">改</button>
          <button type="button" class="link-btn danger" data-link-act="delete" title="删除">删</button>
        </div>
      </div>
    `;
  }).join('');
}

/** 拉取云端链接夹并渲染 */
async function renderLinksPanel() {
  const listEl = document.getElementById('linksList');
  if (!listEl || !currentUser) return;
  const uid = currentUser.id;
  const cached = getCachedUserLinks();
  if (cached.length || userLinksCache.userId === uid) paintUserLinks(cached);
  else listEl.innerHTML = '<div class="link-empty">加载中...</div>';

  // 事件委托：DOM 重建后只需绑定一次
  listEl.onclick = async (e) => {
    const btn = e.target.closest('[data-link-act]');
    if (!btn) return;
    const card = btn.closest('[data-link-id]');
    const id = card && card.dataset.linkId;
    const act = btn.dataset.linkAct;
    const item = getCachedUserLinks().find(x => x.id === id);
    if (!item || !currentUser) { showToast('找不到这个链接'); return; }
    const uid = currentUser.id;

    if (act === 'open') {
      // 站内同源链接在当前标签打开：登录态在 sessionStorage，noopener 新标签会丢登录态被踢回登录页；
      // 群聊邀请链接 ?invite=... 由 handleInviteFromUrl() 自动加群并切到该群。
      // 外站链接仍新开标签并带 noopener,noreferrer 防 opener 泄漏。
      try {
        const u = new URL(item.url, window.location.href);
        if (u.origin === window.location.origin) {
          window.location.href = u.href;
          return;
        }
      } catch (e) { showToast('网址无效'); return; }
      window.open(item.url, '_blank', 'noopener,noreferrer');
    } else if (act === 'edit') {
      showLinkModal(item);
    } else if (act === 'delete') {
      if (!confirm('确定从链接夹删除「' + item.title + '」？')) return;
      btn.disabled = true;
      try {
        const res = await CloudDB.removeUserLink(uid, id);
        if (!res.ok) { showToast(res.msg || '删除失败'); btn.disabled = false; return; }
        setCachedUserLinks(res.list);
        paintUserLinks(res.list);
        showToast('已删除');
      } catch (err) {
        showToast('删除失败：' + err.message);
        btn.disabled = false;
      }
    }
  };

  try {
    const list = await CloudDB.getUserLinks(uid);
    if (!currentUser || currentUser.id !== uid) return; // 期间切了用户，丢弃旧结果
    setCachedUserLinks(list);
    paintUserLinks(list);
  } catch (err) {
    if (!getCachedUserLinks().length) {
      listEl.innerHTML = '<div class="link-empty">加载失败：' + escapeHtml(err.message) + '</div>';
    }
  }
}

/** 添加 / 编辑链接弹窗 */
function showLinkModal(item) {
  let modal = document.getElementById('linkModal');
  if (!modal) {
    modal = document.createElement('div');
    modal.className = 'modal-overlay';
    modal.id = 'linkModal';
    modal.innerHTML = `
      <div class="modal" style="width:420px;">
        <h2 class="modal-title" id="linkModalTitle">添加链接</h2>
        <p class="modal-desc">网址仅支持 http / https，最多放 100 条</p>
        <div class="form-item" style="margin:16px 0;">
          <label>名称（可留空，默认用域名）</label>
          <input type="text" class="input" id="linkTitleInput" maxlength="40" placeholder="例如：鹦鹉论坛 / 学习资料" autocomplete="off">
        </div>
        <div class="form-item" style="margin:8px 0 16px;">
          <label>网址</label>
          <input type="text" class="input" id="linkUrlInput" maxlength="500" placeholder="https://example.com" autocomplete="off">
        </div>
        <div class="modal-actions">
          <button class="btn btn-outline" id="linkCancel">取消</button>
          <button class="btn btn-primary" id="linkConfirm">保存</button>
        </div>
      </div>
    `;
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => { if (e.target === modal) closeLinkModal(); });
    document.getElementById('linkCancel').addEventListener('click', closeLinkModal);
    document.getElementById('linkConfirm').addEventListener('click', confirmLinkSave);
    modal.addEventListener('keydown', (e) => { if (e.key === 'Enter') confirmLinkSave(); });
  }
  modal.dataset.editId = item ? item.id : '';
  document.getElementById('linkModalTitle').textContent = item ? '编辑链接' : '添加链接';
  document.getElementById('linkTitleInput').value = item ? item.title : '';
  document.getElementById('linkUrlInput').value = item ? item.url : '';
  modal.classList.add('active');
  setTimeout(() => document.getElementById('linkTitleInput').focus(), 100);
}

function closeLinkModal() {
  const modal = document.getElementById('linkModal');
  if (modal) modal.classList.remove('active');
}

async function confirmLinkSave() {
  if (!currentUser) return;
  const modal = document.getElementById('linkModal');
  const title = document.getElementById('linkTitleInput').value.trim();
  const url = document.getElementById('linkUrlInput').value.trim();
  const editId = modal.dataset.editId || '';
  const btn = document.getElementById('linkConfirm');
  btn.disabled = true;
  try {
    const res = editId
      ? await CloudDB.updateUserLink(currentUser.id, editId, title, url)
      : await CloudDB.addUserLink(currentUser.id, title, url);
    if (!res.ok) { showToast(res.msg || '保存失败'); return; }
    setCachedUserLinks(res.list);
    paintUserLinks(res.list);
    closeLinkModal();
    showToast(editId ? '已更新链接' : '已加入链接夹');
  } catch (err) {
    if (!(await onAutoMuteError(err))) showToast('保存失败：' + err.message);
  } finally {
    btn.disabled = false;
  }
}

// ========== 个人主页弹窗（用户列表点击查看他人资料） ==========

/**
 * 弹出某用户的个人主页
 * @param {string} userId
 */
function showProfileModal(userId) {
  const user = usersById.get(userId);
  if (!user) { showToast('找不到该用户'); return; }

  const online = isUserOnline(user);
  const coins = user.coins || 0;

  const body = document.getElementById('profileModalBody');
  const modal = document.getElementById('profileModal');
  if (!body || !modal) return;

  body.innerHTML = `
    <div class="profile-modal-card">
      <div class="profile-modal-head">
        ${avatarHtml(user, 'profile-avatar')}
        <div class="profile-modal-name" style="color:${roleNameColor(user)};">${escapeHtml(user.username)}</div>
        <div class="profile-role" style="background:${roleAvatarColor(user)};color:#fff;">${roleName(user)}</div>
        ${user.banned ? '<div class="profile-modal-banned">已封禁</div>' : ''}
      </div>
      <div class="profile-divider"></div>
      <div class="profile-row">
        <span>金币</span>
        <span class="profile-row-value" style="color:#d48806;">${formatCoins(coins)}</span>
      </div>
      <div class="profile-row">
        <span>注册时间</span>
        <span class="profile-row-value">${formatDate(user.createdAt)}</span>
      </div>
      <div class="profile-row">
        <span>在线状态</span>
        <span class="profile-row-value" style="color:${online ? 'var(--primary)' : '#999'};">${online ? '在线' : '离线'}</span>
      </div>
      ${user.bio ? `
      <div class="profile-divider"></div>
      <div class="profile-bio">${escapeHtml(user.bio)}</div>
      ` : ''}
      <div class="profile-modal-actions">
        <button class="btn btn-primary" id="profileModalPmBtn" style="flex:1;">发私聊</button>
        <button class="btn btn-outline" id="profileModalCloseBtn" style="flex:1;">关闭</button>
      </div>
    </div>
  `;

  modal.classList.add('active');

  // 发私聊：关闭弹窗，切到总群并选中该用户
  document.getElementById('profileModalPmBtn').addEventListener('click', () => {
    modal.classList.remove('active');
    addPmShortcut(user.id);
    switchTab('all').then(() => selectChat(getPrivateChatId(user.id)));
  });
  document.getElementById('profileModalCloseBtn').addEventListener('click', () => {
    modal.classList.remove('active');
  });
  // 点遮罩关闭
  modal.addEventListener('click', e => {
    if (e.target === modal) modal.classList.remove('active');
  });
}

// ========== 文件 Tab ==========

function initTransferPage() {
  const btn = document.getElementById('transferRefreshBtn');
  if (btn) btn.addEventListener('click', () => refreshTransferChannels());
  // 进入文件 Tab 时清理上传超过 3 天未领取的通道（原独立文件页的逻辑已并入此处）
  CloudDB.cleanExpiredChannels().catch(() => {});
}

/**
 * 拉取所有通道并渲染
 */
async function refreshTransferChannels() {
  if (activeTab !== 'transfer') return;
  const grid = document.getElementById('transferChannels');
  if (!grid) return;

  let channels = [];
  try {
    channels = await CloudDB.getFileChannels();
  } catch (err) {
    grid.innerHTML = `<div class="chat-empty"><p>加载失败：${escapeHtml(err.message)}</p></div>`;
    return;
  }

  grid.innerHTML = channels.map((ch, idx) => {
    const num = idx + 1;
    const hasFile = !!ch.file;
    const expired = ch.file && (Date.now() - ch.file.createdAt > 2 * 24 * 60 * 60 * 1000);
    const meta = !hasFile
      ? '空通道 · 点击上传'
      : `${escapeHtml(formatFileSize(ch.file.size))} · ${escapeHtml(ch.file.uploaderName)} · ${formatTime(ch.file.createdAt)}${expired ? '（即将过期）' : ''}`;
    const actions = hasFile
      ? `<div class="channel-actions">
           <button class="channel-btn" data-act="download" data-channel-id="${ch.id}">下载</button>
           ${ch.file.uploaderId === currentUser.id || currentUser.isAdmin
             ? `<button class="channel-btn danger" data-act="clear" data-channel-id="${ch.id}">${currentUser.isAdmin && ch.file.uploaderId !== currentUser.id ? '管理员清空' : '清除'}</button>`
             : ''}
         </div>`
      : '';
    return `
      <div class="channel-card ${hasFile ? 'has-file' : ''}" data-channel-id="${ch.id}" data-act="upload">
        <div class="channel-num">通道 ${num}</div>
        <div class="channel-icon">${hasFile ? '文' : '+'}</div>
        <div class="channel-name">${hasFile ? escapeHtml(ch.file.name) : '点击上传文件'}</div>
        <div class="channel-meta">${meta}</div>
        ${actions}
      </div>
    `;
  }).join('');

  // 通道点击事件
  grid.onclick = async e => {
    const card = e.target.closest('.channel-card');
    if (!card) return;
    const channelId = card.dataset.channelId;
    const action = e.target.dataset.act;

    if (action === 'download') {
      promptDownload(channelId);
    } else if (action === 'clear') {
      if (confirm('确定清空这个通道？文件将被永久删除')) {
        try {
          await CloudDB.clearChannel(channelId);
          showToast('已清空');
          await refreshTransferChannels();
        } catch (err) {
          showToast('清空失败：' + err.message);
        }
      }
    } else {
      // 点击卡片本身 → 仅空通道允许上传；已有文件禁止覆盖
      const ch = channels.find(c => String(c.id) === String(channelId));
      if (ch && ch.file) {
        showToast('该通道已有文件，请先下载或清除后再上传');
        return;
      }
      promptUpload(channelId);
    }
  };
}

function promptUpload(channelId) {
  const input = document.createElement('input');
  input.type = 'file';
  input.onchange = async () => {
    const file = input.files && input.files[0];
    if (!file) return;
    if (file.size > MAX_FILE_SIZE) {
      showToast('文件不能超过 20MB');
      return;
    }
    const password = prompt('设置下载密码（至少 2 位）');
    if (password === null) return;
    if (password.length < 2) {
      showToast('密码至少 2 位');
      return;
    }
    try {
      await CloudDB.uploadFile(channelId, file, password, currentUser);
      showToast('上传成功');
      await refreshTransferChannels();
    } catch (err) {
      if (!(await onAutoMuteError(err))) showToast('上传失败：' + err.message);
    }
  };
  input.click();
}

function promptDownload(channelId) {
  const password = prompt('输入下载密码');
  if (password === null) return;
  (async () => {
    try {
      // 拉取文件内容（blob），验证密码，文件完整拿到后再触发保存，随后立即彻底删除
      const result = await CloudDB.downloadFile(channelId, password);
      const objUrl = URL.createObjectURL(result.blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = result.fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(objUrl), 10000);
      showToast('已开始下载，文件将自动清除');
      // 文件已完整落到本地，立刻清空通道（删文件 + 清数据库），彻底无残留
      await CloudDB.clearChannel(channelId);
      await refreshTransferChannels();
    } catch (err) {
      showToast('下载失败：' + err.message);
    }
  })();
}

// ========== 管理员发布广播 ==========

function initBroadcast() {
  const modal = document.getElementById('broadcastModal');
  const cancelBtn = document.getElementById('broadcastCancel');
  const sendBtn = document.getElementById('broadcastSend');
  const textarea = document.getElementById('broadcastText');
  if (!modal || !sendBtn) return;

  cancelBtn.addEventListener('click', () => modal.classList.remove('active'));
  modal.addEventListener('click', e => {
    if (e.target === modal) modal.classList.remove('active');
  });

  sendBtn.addEventListener('click', async () => {
    const text = textarea.value.trim();
    if (!text) { showToast('请输入广播内容'); return; }
    if (text.length > 200) { showToast('广播最多 200 个字，当前 ' + text.length + ' 字'); return; }
    sendBtn.disabled = true;
    try {
      await CloudDB.addMessage('all', currentUser, text, 'broadcast');
      modal.classList.remove('active');
      textarea.value = '';
      showToast('广播已发送');
      if (activeTab === 'all') {
        await Promise.all([refreshActiveMessages(), refreshPreviews()]);
      }
    } catch (err) {
      if (await onAutoMuteError(err)) showToast(err.message);
      else showToast('广播发送失败：' + err.message);
    } finally {
      sendBtn.disabled = false;
    }
  });
}

// ========== 退出登录 ==========

function initLogout() {
  // 顶部不再有 logout 按钮；退出在「我的」Tab 里
}

// ========== 聊天背景设置 ==========

const BG_STORAGE_KEY = 'chat_bg_setting';

const BG_PRESETS = [
  { name: '默认灰',  css: '#f5f5f5' },
  { name: '青草绿',  css: 'linear-gradient(135deg, #d9f7e8, #c7efe0)' },
  { name: '天空蓝',  css: 'linear-gradient(135deg, #d6ecff, #c2e0ff)' },
  { name: '晚霞粉',  css: 'linear-gradient(135deg, #ffe3ee, #ffd6e7)' },
  { name: '奶油黄',  css: 'linear-gradient(135deg, #fff6d9, #ffedc2)' },
  { name: '夜间黑',  css: 'linear-gradient(135deg, #2b2f36, #1f2228)' },
];

function loadBgSetting() {
  try {
    const s = JSON.parse(localStorage.getItem(BG_STORAGE_KEY));
    return (s && typeof s === 'object') ? s : {};
  } catch (err) { return {}; }
}

function saveBgSetting(s) {
  localStorage.setItem(BG_STORAGE_KEY, JSON.stringify(s));
}

/**
 * 应用背景到当前 Tab 的主区域：
 * - 总群 Tab：应用在 #chatMain 上
 * - 其他 Tab：应用在对应容器上（用户/工单/文件/商店/设置等）
 *   两个以上元素同时存在时也全部应用，避免切 Tab 后漏掉
 */
function applyChatBackground(s) {
  const alpha = (typeof s.alpha === 'number' ? s.alpha : 100) / 100;
  const styleVal = s.type === 'image' && s.value
    ? 'url("' + String(s.value).replace(/"/g, '%22') + '") center / cover no-repeat'
    : (s.type === 'preset' && BG_PRESETS[s.value] ? BG_PRESETS[s.value].css : '');

  // 找当前 Tab 主区域对应的可设背景元素（商店/设置此前漏掉，导致换背景后无效果）
  const targets = ['#chatMain', '#usersPage', '#ticketsList', '#profilePage', '.transfer-page', '.shop-page', '.tasks-page', '.settings-page'];
  targets.forEach(sel => {
    const el = document.querySelector(sel);
    if (el) el.style.background = styleVal;
  });

  // 气泡透明度 CSS 变量（只对总群有用）
  const chatMain = document.getElementById('chatMain');
  if (chatMain) {
    chatMain.style.setProperty('--bubble-bg', 'rgba(255, 255, 255, ' + alpha + ')');
    // 自己气泡的颜色（微信绿）
    chatMain.style.setProperty('--bubble-bg-self', hexToRgba('#07c160', alpha));
  }
}

/** 把 #rrggbb 转成 rgba(r, g, b, a) */
function hexToRgba(hex, alpha) {
  const m = String(hex).replace('#', '');
  const r = parseInt(m.slice(0, 2), 16);
  const g = parseInt(m.slice(2, 4), 16);
  const b = parseInt(m.slice(4, 6), 16);
  return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')';
}

function initBackgroundSettings() {
  const modal = document.getElementById('bgSettingModal');
  if (!modal) return;

  let setting = loadBgSetting();
  const grid = document.getElementById('bgPresetGrid');
  const range = document.getElementById('bubbleAlphaRange');
  const rangeVal = document.getElementById('bubbleAlphaVal');
  const urlInput = document.getElementById('bgImageUrl');

  grid.innerHTML = BG_PRESETS.map((p, i) => `
    <div class="bg-preset-item" data-idx="${i}">
      <div class="bg-preset-swatch" style="background: ${p.css};"></div>
      <div class="bg-preset-name">${escapeHtml(p.name)}</div>
    </div>
  `).join('');

  const markSelected = () => {
    grid.querySelectorAll('.bg-preset-item').forEach(el => {
      const hit = setting.type === 'preset' && Number(el.dataset.idx) === Number(setting.value);
      el.classList.toggle('selected', hit);
    });
  };

  const openModal = () => {
    modal.classList.add('active');
    const a = typeof setting.alpha === 'number' ? setting.alpha : 100;
    range.value = a;
    rangeVal.textContent = a + '%';
    urlInput.value = setting.type === 'image' ? setting.value : '';
    markSelected();
  };

  // 入口 1：顶部设置卡片的「聊天背景」
  document.getElementById('bgDoneBtn').addEventListener('click', () =>
    modal.classList.remove('active'));
  modal.addEventListener('click', e => {
    if (e.target === modal) modal.classList.remove('active');
  });

  grid.addEventListener('click', e => {
    const item = e.target.closest('.bg-preset-item');
    if (!item) return;
    setting = { type: 'preset', value: Number(item.dataset.idx), alpha: setting.alpha };
    saveBgSetting(setting);
    applyChatBackground(setting);
    markSelected();
  });

  document.getElementById('bgApplyUrlBtn').addEventListener('click', () => {
    const url = urlInput.value.trim();
    if (!/^https?:\/\//i.test(url)) {
      showToast('链接要以 http:// 或 https:// 开头');
      return;
    }
    setting = { type: 'image', value: url, alpha: setting.alpha };
    saveBgSetting(setting);
    applyChatBackground(setting);
    markSelected();
    showToast('背景已应用');
  });

  const fileInput = document.getElementById('bgImageFile');
  document.getElementById('bgChooseFileBtn').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    if (!/^image\//.test(file.type)) { showToast('只能选图片文件'); fileInput.value = ''; return; }
    if (file.size > 1024 * 1024) { showToast('图片太大了，请选 1MB 以内的'); fileInput.value = ''; return; }
    const reader = new FileReader();
    reader.onload = () => {
      setting = { type: 'image', value: reader.result, alpha: setting.alpha };
      saveBgSetting(setting);
      applyChatBackground(setting);
      markSelected();
      showToast('背景已应用');
    };
    reader.readAsDataURL(file);
    fileInput.value = '';
  });

  range.addEventListener('input', () => {
    rangeVal.textContent = range.value + '%';
    setting.alpha = Number(range.value);
    applyChatBackground(setting);
  });
  range.addEventListener('change', () => saveBgSetting(setting));

  document.getElementById('bgResetBtn').addEventListener('click', () => {
    setting = {};
    localStorage.removeItem(BG_STORAGE_KEY);
    applyChatBackground(setting);
    range.value = 100;
    rangeVal.textContent = '100%';
    urlInput.value = '';
    markSelected();
    showToast('已恢复默认背景');
  });

  // 暴露 openModal 给设置卡片用
  window.__openBgModal = openModal;
}

// ========== 换头像 ==========

function initAvatarSettings() {
  const modal = document.getElementById('avatarModal');
  if (!modal) return;

  const preview = document.getElementById('avatarPreview');
  const fileInput = document.getElementById('avatarFileInput');
  const chooseBtn = document.getElementById('avatarChooseBtn');
  const uploadBtn = document.getElementById('avatarUploadBtn');
  const resetBtn = document.getElementById('avatarResetBtn');

  // 入口 1：侧栏顶部头像
  document.getElementById('myAvatarWrap').addEventListener('click', () => {
    preview.innerHTML = avatarHtml(currentUser, 'user-avatar');
    modal.classList.add('active');
  });

  modal.addEventListener('click', e => {
    if (e.target === modal) modal.classList.remove('active');
  });
  document.getElementById('avatarCancelBtn').addEventListener('click', () =>
    modal.classList.remove('active'));

  chooseBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    if (!/^image\//.test(file.type)) { showToast('只能选图片文件'); fileInput.value = ''; return; }
    if (file.size > 2 * 1024 * 1024) { showToast('头像不能超过 2MB'); fileInput.value = ''; return; }
    const reader = new FileReader();
    reader.onload = () => {
      preview.innerHTML = `<img class="user-avatar avatar-img" src="${reader.result}" alt="预览">`;
      uploadBtn.dataset.pending = reader.result;
    };
    reader.readAsDataURL(file);
    fileInput.value = '';
  });

  uploadBtn.addEventListener('click', async () => {
    const dataUrl = uploadBtn.dataset.pending;
    if (!dataUrl) { showToast('请先选择一张图片'); return; }
    const blob = await (await fetch(dataUrl)).blob();
    const file = new File([blob], 'avatar.' + (blob.type === 'image/png' ? 'png' : 'jpg'), { type: blob.type });
    uploadBtn.disabled = true;
    uploadBtn.textContent = '上传中...';
    try {
      const url = await CloudDB.uploadAvatar(currentUser.id, file);
      currentUser.avatarUrl = url;
      setCurrentUser(currentUser);
      renderHeaderIdentity();
      if (activeTab === 'profile') renderProfilePage();
      modal.classList.remove('active');
      showToast('头像已更新，同学们过一会儿就能看到');
    } catch (err) {
      showToast('头像上传失败：' + err.message);
    } finally {
      uploadBtn.disabled = false;
      uploadBtn.textContent = '确定';
      uploadBtn.dataset.pending = '';
    }
  });

  resetBtn.addEventListener('click', async () => {
    resetBtn.disabled = true;
    try {
      await CloudDB.updateUserAvatarUrl(currentUser.id, '');
      currentUser.avatarUrl = '';
      setCurrentUser(currentUser);
      renderHeaderIdentity();
      if (activeTab === 'profile') renderProfilePage();
      modal.classList.remove('active');
      showToast('已恢复默认头像');
    } catch (err) {
      showToast('恢复失败：' + err.message);
    } finally {
      resetBtn.disabled = false;
    }
  });
}

// ========== 金币 + 签到 ==========

function renderCoins() {
  const badge = document.getElementById('coinBadge');
  if (!badge) return;
  const coins = (typeof currentUser.coins === 'number') ? currentUser.coins : 0;
  badge.textContent = '金币 ' + formatCoins(coins);
  renderSignInButtons();
}

/** 判断今天是否已签到（签到后按钮变灰） */
function isSignedToday() {
  return !!currentUser && currentUser.lastSignDate === todayStr();
}

/**
 * 根据「今天是否已签到」更新签到按钮状态（变灰禁用 / 恢复可用）。
 * 覆盖两个入口：左侧导航栏按钮 + 「我的」Tab 按钮（若当前正在该 Tab）。
 */
function renderSignInButtons() {
  const signed = isSignedToday();
  // 导航栏签到按钮
  const navBtn = document.getElementById('navSignInBtn');
  if (navBtn) {
    navBtn.classList.toggle('signed', signed);
    navBtn.textContent = signed ? '已签到' : '签到';
  }
  // 「我的」Tab 签到按钮（renderProfilePage 动态生成）
  const profileBtn = document.getElementById('profileSignInBtn');
  if (profileBtn) {
    profileBtn.disabled = signed;
    profileBtn.textContent = signed ? '今日已签到' : '每日签到（+2 金币）';
  }
}

function initSignIn() {
  // 左侧导航栏金币下方的签到按钮
  const navBtn = document.getElementById('navSignInBtn');
  if (navBtn) navBtn.addEventListener('click', doSignIn);
  // 「我的」Tab 里的签到按钮在 renderProfilePage 里绑定
}

async function doSignIn() {
  if (signingIn) return; // 已在签到中，忽略重复点击
  if (isSignedToday()) { showToast('今天已经签到过了'); return; } // 已签到，直接拦下
  signingIn = true;
  try {
    const res = await CloudDB.signIn(currentUser.id);
    if (res.ok) {
      // 用后端返回的权威值更新本地，并强制同步一次用户列表，
      // 避免刚 +2 的金币被「在途的旧轮询快照」覆盖回退（吞金币 bug）。
      currentUser.coins = res.coins;
      currentUser.lastSignDate = todayStr(); // 立即标记今天已签到，让按钮变灰
      setCurrentUser(currentUser);
      renderCoins();
      if (activeTab === 'profile') renderProfilePage();
      showToast('签到成功，+2 金币！当前共 ' + formatCoins(res.coins) + ' 金币');
      // 强制拉一次云端，让 currentUser 与数据库彻底对齐
      await refreshUsers();
    } else {
      showToast(res.msg || '签到失败');
    }
  } catch (err) {
    showToast('签到失败：' + err.message);
  } finally {
    signingIn = false;
  }
}

// ========== 工具函数 ==========

/** 日期格式化为 YYYY-MM-DD */
function formatDate(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
