/**
 * ============================================
 * chat.js - 聊天页面逻辑（云端版，IM 布局）
 * ============================================
 *
 * 布局：
 *   左侧窄导航栏（.nav-rail）= 头像/金币 + 6 个 Tab
 *   右侧主区域（#pageMain）= 按 activeTab 切换 6 种视图
 *
 * Tab：
 *   - all（总群）：原聊天界面（聊天列表 + 消息区）
 *   - users（用户）：所有成员的卡片网格
 *   - tickets（工单）：聊天风格的工单视图（自己可提交，其他人可看）
 *   - settings（设置）：4 个功能入口卡片
 *   - profile（我的）：个人信息卡片
 *   - transfer（文件）：文件互传视图
 *
 * 轮询策略（Supabase 免费版不限制 API 请求次数，可以放心轮询）：
 * - 当前 Tab 的内容 + 总群预览：每 10 秒拉一次
 * - 用户列表：每 30 秒拉一次
 * - 标签页切到后台时自动暂停，切回来立即刷新
 */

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
let lastNotifiedMsgId = null;  // 上次已通知的总群最新消息 id（用于去重）
let inSiteKnownMsgIds = new Set(); // 站内弹窗已见过的消息 id（去重）
let inSiteInit = false;        // 首次轮询只记录历史消息，不弹窗
let myGroups = [];             // 我加入的群聊列表
let groupMembersCache = {};    // 群成员数缓存 groupId -> count
let signingIn = false;         // 签到进行中标志，防连点 + 防金币被轮询覆盖
let customFramesList = [];     // 管理员自定义上架的框列表缓存
let lastStockPrice = 0;        // 最新股价缓存（悬停信息卡用，renderStockPanel 里更新）

// 性能缓存
let usersById = new Map();
let usernamesSet = new Set();
let lastUsersGridSig = '';     // 用户列表网格签名
let lastTicketsSig = '';       // 工单列表签名
let ticketsCache = [];         // 工单列表缓存（撤回时取回原内容用）
let lastChatListSig = '';      // 会话列表签名（总群+群聊+私聊）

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

  // 读系统通知开关
  loadNotifySetting();

  // 读自定义 CSS 皮肤（仅网页版）
  loadCustomCss();

  // ===== 首屏优化：先用缓存的 currentUser 立即渲染骨架，不阻塞等网络 =====
  // 头像/用户名/金币/导航栏/Tab 都只读 sessionStorage 缓存，同步就能画出来，
  // 用户一打开页面立刻看到完整界面，不用干等 Supabase 请求返回。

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
  initImageViewer();
  initPkTips();

  // 默认进入总群 Tab（renderChatMain 是同步的，先出骨架；消息在后台异步加载）
  await switchTab('all');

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

// ========== Tab 路由 ==========

function initNavTabs() {
  document.getElementById('navTabs').addEventListener('click', e => {
    const btn = e.target.closest('.nav-tab');
    if (btn) switchTab(btn.dataset.tab);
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
          <div class="tickets-input-row">
            <textarea id="ticketInput" placeholder="写下你的更新建议（最多 400 字）" maxlength="400"></textarea>
            <button class="btn btn-text ime-btn" id="ticketImeBtn" title="麻雀输入法（NoiLinux 无中文输入法时用）">🕊️ 麻雀</button>
            <button class="btn btn-primary send-btn" id="ticketSubmitBtn">提交</button>
          </div>
          <div class="ticket-count" style="text-align:right;font-size:12px;color:var(--text-light);margin-top:4px;">
            <span id="ticketCount">0</span>/100
          </div>
        </div>
      </div>
    `;
    initTicketsPage();
    lastTicketsSig = ''; // Tab 切换后强制重建
    await refreshTicketsList();
  } else if (tab === 'settings') {
    main.innerHTML = `
      <div class="settings-page">
        <h2 class="settings-page-title">设置</h2>
        <div class="settings-grid">
          <div class="settings-card" data-act="username">
            <div class="settings-card-icon">名</div>
            <div class="settings-card-title">修改用户名</div>
            <div class="settings-card-desc" id="renameCardDesc">改一个大家都能认得的名字</div>
          </div>
          <div class="settings-card" data-act="password">
            <div class="settings-card-icon">密</div>
            <div class="settings-card-title">修改密码</div>
            <div class="settings-card-desc">定期换密码更安全</div>
          </div>
          <div class="settings-card" data-act="avatar">
            <div class="settings-card-icon">像</div>
            <div class="settings-card-title">修改头像</div>
            <div class="settings-card-desc">上传一张图片，全班都能看到</div>
          </div>
          <div class="settings-card" data-act="background">
            <div class="settings-card-icon">底</div>
            <div class="settings-card-title">聊天背景</div>
            <div class="settings-card-desc">换个主题色或图片当聊天背景</div>
          </div>
          <div class="settings-card notify-card" data-act="notify">
            <div class="settings-card-icon" id="notifyIcon">铃</div>
            <div class="settings-card-title">系统通知</div>
            <div class="settings-card-desc" id="notifyDesc">关闭</div>
            <div class="notify-switch" id="notifySwitch"><span class="notify-switch-dot"></span></div>
          </div>
          ${isElectronEnv() ? '' : `
          <div class="settings-card" data-act="css">
            <div class="settings-card-icon">饰</div>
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

  // 炫酷登录特效：检测到「自己没见过」的新登录事件才播放。
  // 已看过的事件时间戳持久化在 localStorage，跨刷新/重新登录都生效，
  // 这样特效用户登录后，其他用户不会因为读旧事件而误播。
  try {
    const evt = await CloudDB.getCoolLoginEvent();
    if (evt && evt.username !== currentUser.username) {
      const seenTs = parseInt(localStorage.getItem('cool_login_seen_ts') || '0', 10);
      if (evt.ts > seenTs) {
        localStorage.setItem('cool_login_seen_ts', String(evt.ts));
        playCoolLoginEffect(evt.username);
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
  // 若已有特效在播，先清掉旧的
  const old = document.getElementById('coolLoginFx');
  if (old) old.remove();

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
      } else if (activeTab === 'transfer') {
        await refreshTransferChannels();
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

    // 消息图片：点击在客户端内放大预览（v3.x，替代新开浏览器标签）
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

/**
 * 会话列表预览文本：图片消息显示 [图片]，其余显示内容
 */
function previewText(m) {
  if (!m) return '';
  if (m.type === 'image') return '[图片]';
  if (m.type === 'video') return '[视频]';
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
        // 只保留包含自己的私聊
        if (m.chatId.includes(currentUser.id)) privateChatIds.add(m.chatId);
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
    showToast('创建失败：' + err.message);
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

  // 底部操作按钮：群主/管理员 = 解散（管理员同群主权力）；普通成员 = 退出
  let actionButtons = '<button class="btn btn-outline" id="groupMembersClose">关闭</button>';
  if (canManage) {
    actionButtons += '<button class="btn btn-text" id="groupDisbandBtn" style="color:var(--danger);">解散群聊</button>';
  } else {
    actionButtons += '<button class="btn btn-text" id="groupLeaveBtn" style="color:var(--danger);">退出群聊</button>';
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

/** 退出群聊 */
async function leaveGroupAction(group) {
  if (!confirm('确定退出群聊「' + group.name + '」吗？')) return;
  try {
    const res = await CloudDB.leaveGroup(group.id, currentUser);
    if (!res.ok) { showToast(res.msg || '退出失败'); return; }
    showToast('已退出群聊「' + group.name + '」');
    document.getElementById('groupMembersModal').classList.remove('active');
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
  // 去掉 URL 参数，避免刷新重复触发
  window.history.replaceState({}, '', window.location.pathname);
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
        ${currentUser.isAdmin ? '<button class="btn btn-text" id="broadcastBtn" style="color:var(--danger);">发布广播</button>' : ''}
      </div>
    </div>
    <div class="chat-messages" id="messageArea"></div>
    <div class="chat-input-area">
      <div class="chat-input-toolbar">
        ${muted ? `<span class="mute-notice">你被禁言了，剩余 ${muteRemaining} 分钟</span>` : '<span></span>'}
        <button class="btn btn-text ime-btn" id="imeBtn" title="麻雀输入法（NoiLinux 无中文输入法时用）" ${muted ? 'disabled' : ''}>🕊️ 麻雀</button>
      </div>
      <div class="chat-input-row">
        <textarea id="msgInput" data-ime-target placeholder="${muted ? '禁言中...' : '输入消息，回车发送（最多 200 字）'}"
                  ${muted ? 'disabled' : ''}></textarea>
        <button class="btn btn-outline img-btn" id="imgBtn" title="发送图片（1MB 以内）" ${muted ? 'disabled' : ''}>图</button>
        <input type="file" id="imgFileInput" accept="image/*" style="display:none;">
        <button class="btn btn-outline img-btn" id="videoBtn" title="发送视频（1MB 以内）" ${muted ? 'disabled' : ''}>视频</button>
        <input type="file" id="videoFileInput" accept="video/*" style="display:none;">
        <button class="btn btn-outline img-btn" id="urlBtn" title="输入图片/视频网址插入" ${muted ? 'disabled' : ''}>链接</button>
        <button class="btn btn-primary send-btn" id="sendBtn" ${muted ? 'disabled' : ''}>发送</button>
      </div>
    </div>
  `;

  renderMessages(activeMessages);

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

  // 发图按钮 + 图片文件选择（DOM 重建后重绑）
  const imgBtn = document.getElementById('imgBtn');
  const imgFileInput = document.getElementById('imgFileInput');
  if (imgBtn && imgFileInput) {
    imgBtn.addEventListener('click', () => imgFileInput.click());
    imgFileInput.addEventListener('change', () => {
      const file = imgFileInput.files && imgFileInput.files[0];
      if (file) sendImage(file);
      imgFileInput.value = ''; // 清空，允许重复选同一张
    });
  }

  // 发视频按钮 + 视频文件选择（DOM 重建后重绑）
  const videoBtn = document.getElementById('videoBtn');
  const videoFileInput = document.getElementById('videoFileInput');
  if (videoBtn && videoFileInput) {
    videoBtn.addEventListener('click', () => videoFileInput.click());
    videoFileInput.addEventListener('change', () => {
      const file = videoFileInput.files && videoFileInput.files[0];
      if (file) sendVideo(file);
      videoFileInput.value = ''; // 清空，允许重复选同一个
    });
  }

  // 链接按钮 + 网址插入弹窗（输入图片/视频网址直接插入）
  const urlBtn = document.getElementById('urlBtn');
  if (urlBtn) {
    urlBtn.addEventListener('click', () => showUrlModal());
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
  const currentRecalled = messages.filter(m => m.type === 'recall').length;
  // 签名带上最后一条的内容长度：撤回/编辑只改 content、不改条数和 id 时也能触发重绘
  const currentLastLen = currentCount > 0 ? String(messages[currentCount - 1].content || '').length : 0;

  const renderedCount = parseInt(area.dataset.messageCount || '0', 10);
  const renderedLastId = area.dataset.lastMessageId || '';
  const renderedRecalled = parseInt(area.dataset.recalledCount || '0', 10);
  const renderedLastLen = parseInt(area.dataset.lastContentLen || '0', 10);

  if (currentCount === renderedCount && currentLastId === renderedLastId &&
      currentRecalled === renderedRecalled && currentLastLen === renderedLastLen) {
    return;
  }

  area.dataset.messageCount = String(currentCount);
  area.dataset.lastMessageId = currentLastId;
  area.dataset.recalledCount = String(currentRecalled);
  area.dataset.lastContentLen = String(currentLastLen);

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
    area.innerHTML = messages.map(msg => renderMessageHtml(msg)).join('');
  }

  // 平滑滚动，配合 CSS content-visibility 掉帧更少
  if (shouldScroll) area.scrollTo({ top: area.scrollHeight, behavior: 'smooth' });
}

// ========== 运动拖影：消息主体清楚、身后沿滚动方向拖出淡影 ==========
// 只滚动瞬间启用、停手 90ms 内清零；document 捕获监听，DOM 重建无需重绑。
(function bindMotionTrail() {
  let lastTop = 0, lastT = 0, stopTimer = 0;
  let length = 0, dir = 1, boundEl = null;

  function apply(el) {
    boundEl = el;
    if (!el || !el.isConnected) return;
    if (length < 0.5) {
      el.classList.remove('motion-trail', 'trail-up', 'trail-down');
      el.style.removeProperty('--trail-len');
      return;
    }
    el.style.setProperty('--trail-len', length.toFixed(1) + 'px');
    el.classList.add('motion-trail');
    el.classList.toggle('trail-down', dir > 0);
    el.classList.toggle('trail-up', dir < 0);
  }

  document.addEventListener('scroll', (e) => {
    const el = e.target;
    if (!el || el.id !== 'messageArea') return;
    const now = performance.now();
    const dt = Math.max(1, now - lastT);
    const delta = el.scrollTop - lastTop;
    lastTop = el.scrollTop;
    lastT = now;
    const v = Math.abs(delta) / dt; // px/ms
    if (Math.abs(delta) > 0.5) dir = delta > 0 ? 1 : -1; // 内容往哪走，影子往反方向拖
    length = Math.min(16, Math.max(0, (v - 0.05) * 14));
    apply(el);
    clearTimeout(stopTimer);
    stopTimer = setTimeout(() => { length = 0; apply(el); }, 90);
  }, true);
})();

function renderMessageHtml(msg) {
  if (msg.type === 'recall') {
    return `<div class="message-recalled">${escapeHtml(msg.content)}</div>`;
  }
  // 转账系统提示：金色高亮显示，不带头像气泡
  if (msg.type === 'gift') {
    return `<div class="message-gift">🎁 ${escapeHtml(msg.content)}</div>`;
  }

  const isSelf = msg.senderId === currentUser.id;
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
  if (!bubbleStyle && sender && sender.bubbleFrame) {
    const cb = findCustomFrame(sender.bubbleFrame);
    if (cb && cb.type === 'bubble') {
      bubbleClass += ' custom-bubble';
      bubbleStyle = `--bubble-border:${cb.color};--bubble-bg:${hexToRgba(cb.color, 0.10)};`;
    }
  }

  const deleteBtn = isAdmin ? `<span class="message-delete" data-msg-id="${msg.id}" title="删除消息">×</span>` : '';
  const recallBtn = isSelf ? `<span class="message-recall" data-msg-id="${msg.id}" title="撤回消息">撤回</span>` : '';

  let contentHtml;
  if (msg.type === 'code') {
    contentHtml = '<pre class="code-block">' + escapeHtml(msg.content) + '</pre>';
  } else if (msg.type === 'image') {
    // 图片点击在客户端内放大预览（不再新开浏览器标签，避免 Edge/360 报毒）
    contentHtml = '<img class="chat-image" src="' + escapeHtml(msg.content) + '" alt="图片" loading="lazy" onload="onChatImageLoad(this)" data-img-src="' + escapeHtml(msg.content) + '">';
  } else if (msg.type === 'video') {
    contentHtml = '<video class="chat-video" src="' + escapeHtml(msg.content) + '" controls preload="metadata" playsinline></video>';
  } else if (msg.type === 'bilibili') {
    // B站视频：官方 iframe 播放器（16:9 自适应，可全屏）
    contentHtml = '<iframe class="chat-bilibili" src="' + escapeHtml(ensureNoDanmaku(msg.content)) + '" scrolling="no" frameborder="0" framespacing="0" allowfullscreen="true" referrerpolicy="no-referrer"></iframe>';
  } else {
    contentHtml = parseRichContent(msg.content, usernamesSet);
  }

  return `
    <div class="message ${isSelf ? 'self' : ''} ${msg.type === 'broadcast' ? 'broadcast' : ''}">
      <span class="message-avatar-tip" data-tip-user="${msg.senderId}">${senderAvatarHtml}</span>
      <div class="message-body">
        <div class="message-meta">
          <span class="message-name" data-tip-user="${msg.senderId}" style="${senderNameColor ? 'color:' + senderNameColor + ';' : ''}">${escapeHtml(displayName)}</span>
          <span>${formatTime(msg.timestamp)}</span>
        </div>
        <div class="${bubbleClass}" style="${bubbleStyle}">
          ${prefix}${contentHtml}
          ${deleteBtn}
          ${recallBtn}
        </div>
      </div>
    </div>
  `;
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

    let finalContent = content;
    if (hasBannedWord(content)) {
      finalContent = randomBattlePoem();
      showToast('消息包含违禁词，已替换成一句战场诗');
    }
    // 解析 #用户名 定向目标
    const target = extractWhisperTarget(finalContent);
    await CloudDB.addMessage(activeChatId, currentUser, finalContent, 'text', target ? target.targetId : '');
    textarea.value = '';
    textarea.focus();
    forceScrollNext = true;
    await Promise.all([refreshActiveMessages(), refreshPreviews()]);
  } catch (err) {
    showToast('发送失败：' + err.message);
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

// ========== 网址插入图片/视频 ==========

/** 判断一个 URL 结尾是不是视频/图片扩展名，返回 'image' | 'video' | null */
function detectUrlMediaType(url) {
  try {
    const path = new URL(url).pathname.toLowerCase();
    const imgExt = /\.(png|jpe?g|gif|webp|bmp|svg|avif|ico)$/;
    const vidExt = /\.(mp4|webm|ogg|ogv|mov|m4v)$/;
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
        <h2 class="modal-title">插入图片 / 视频</h2>
        <p class="modal-desc">粘贴网址自动识别：图片、视频直链，或 B站视频链接（会自动嵌入播放器）</p>
        <div class="form-item" style="margin:16px 0;">
          <label>网址</label>
          <input type="text" class="input" id="urlInput" placeholder="图片 .jpg / 视频 .mp4 / B站 bilibili.com/video/..." autocomplete="off">
        </div>
        <div class="form-item" style="margin:8px 0 16px;">
          <label>类型</label>
          <select class="input" id="urlTypeSel">
            <option value="auto">自动识别</option>
            <option value="image">图片</option>
            <option value="video">视频</option>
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
  showToast(type === 'image' ? '插入图片...' : '插入视频...');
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
    if (original && original.type !== 'image' && original.content) {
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
}

// ========== 工单 Tab ==========

/**
 * 按当前用户的禁言状态切换工单输入框（禁言期间不能提交建议）
 * 轮询到禁言状态变化时也会调用，所以这里要能重复执行
 */
function updateTicketMuteState() {
  const input = document.getElementById('ticketInput');
  const submitBtn = document.getElementById('ticketSubmitBtn');
  const imeBtn = document.getElementById('ticketImeBtn');
  if (!input || !submitBtn) return false;
  const muted = !currentUser.isAdmin && isUserMuted(currentUser);
  input.disabled = muted;
  submitBtn.disabled = muted;
  if (imeBtn) imeBtn.disabled = muted;
  input.placeholder = muted
    ? '你被禁言了，暂时无法提交建议'
    : '写下你的更新建议（最多 400 字）';
  return muted;
}

function initTicketsPage() {
  const input = document.getElementById('ticketInput');
  const count = document.getElementById('ticketCount');
  const submitBtn = document.getElementById('ticketSubmitBtn');

  // 进入工单页时先按当前禁言状态锁住输入框（修复：禁言期间仍能发工单）
  updateTicketMuteState();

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
    if (!content) { showToast('请先写下建议'); return; }
    if (content.length > 400) { showToast('工单最多 400 字'); return; }
    submitBtn.disabled = true;
    try {
      await CloudDB.addTicket(currentUser, content);
      input.value = '';
      count.textContent = '0';
      await refreshTicketsList();
      showToast('建议已提交，等管理员审核');
    } catch (err) {
      showToast('提交失败：' + err.message);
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
          <div class="ticket-msg-bubble">${escapeHtml(t.content)}</div>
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
      const ta = document.getElementById('ticketInput');
      const count = document.getElementById('ticketCount');
      if (ta) {
        ta.value = original.content;
        if (count) count.textContent = ta.value.length;
        updateTicketMuteState(); // 禁言期间只填内容，不解锁输入框
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }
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
    } else if (act === 'css') {
      openCssModal();
    }
  });
  renderNotifyState(); // 进入设置页时，把开关状态画出来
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

/** 把通知开关状态画到设置卡片上 */
function renderNotifyState() {
  const desc = document.getElementById('notifyDesc');
  const icon = document.getElementById('notifyIcon');
  const sw = document.getElementById('notifySwitch');
  if (!desc || !sw) return; // 不在设置页

  if (!('Notification' in window)) {
    desc.textContent = '当前浏览器不支持';
    sw.classList.remove('on');
    if (icon) icon.textContent = '铃';
    return;
  }
  const granted = Notification.permission === 'granted';
  if (notifyEnabled && granted) {
    desc.textContent = '已开启，来新消息会弹系统通知';
    sw.classList.add('on');
    if (icon) icon.textContent = '铃';
  } else if (notifyEnabled && !granted) {
    desc.textContent = '权限被拒绝，请在浏览器设置里允许';
    sw.classList.remove('on');
    if (icon) icon.textContent = '铃';
  } else {
    desc.textContent = '关闭，点击开启';
    sw.classList.remove('on');
    if (icon) icon.textContent = '铃';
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

  const body = latest.type === 'image' ? '[图片]' : (latest.type === 'video' ? '[视频]' : (latest.content.length > 60 ? latest.content.slice(0, 60) + '...' : latest.content));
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
      : m.type === 'bilibili' ? '[B站视频]'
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

/** 站内新消息检测：不依赖浏览器通知权限，HTTP 下也能弹；后台标签页也跑 */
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
    fresh.push(m);
  });
  if (!inSiteInit) inSiteInit = true;
  if (fresh.length === 0) return;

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
      showToast('修改失败：' + err.message);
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
      showToast('保存失败：' + err.message);
    }
  });
}

// ========== 金币商店 ==========

async function renderShopPage() {
  const grid = document.getElementById('shopGrid');
  const coinsEl = document.getElementById('shopCoins');
  if (!grid) return;

  // 先刷新自定义框缓存，渲染头像框/消息框商品时要用
  await refreshCustomFrames();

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

  // 头像框商品
  FRAME_ITEMS.forEach(item => {
    const owned = ownedFrames.includes(item.id);
    const wearing = wearingFrame === item.id;
    html += `
      <div class="shop-card ${owned ? 'owned' : ''}">
        <div class="shop-card-preview">
          <div class="shop-avatar-demo avatar-frame-${item.id}">${escapeHtml(currentUser.username.charAt(0).toUpperCase())}</div>
        </div>
        <div class="shop-card-name">${escapeHtml(item.name)}</div>
        <div class="shop-card-price">${owned ? '已拥有' : (FRAME_PRICE + ' 金币')}</div>
        <button class="shop-buy-btn ${wearing ? 'owned' : ''}" data-item="${item.id}" ${wearing ? 'disabled' : ''}>
          ${wearing ? '佩戴中' : (owned ? '佩戴' : '购买')}
        </button>
      </div>
    `;
  });

  // 自定义头像框商品（管理员上架）：预览用跟实际头像一致的渲染
  customFramesList.filter(f => f.type === 'avatar').forEach(item => {
    const owned = ownedFrames.includes(item.id);
    const wearing = wearingFrame === item.id;
    const demoInner = `<div class="shop-avatar-demo" style="background:${roleAvatarColor(currentUser)};">${escapeHtml(currentUser.username.charAt(0).toUpperCase())}</div>`;
    html += `
      <div class="shop-card ${owned ? 'owned' : ''}">
        <div class="shop-card-preview">${customFrameWrap(demoInner, item)}</div>
        <div class="shop-card-name">${escapeHtml(item.name)}</div>
        <div class="shop-card-price">${owned ? '已拥有' : (FRAME_PRICE + ' 金币')}</div>
        <button class="shop-buy-btn ${wearing ? 'owned' : ''}" data-item="${item.id}" data-kind="avatar" ${wearing ? 'disabled' : ''}>
          ${wearing ? '佩戴中' : (owned ? '佩戴' : '购买')}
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

  // 消息框商品（管理员上架）
  customFramesList.filter(f => f.type === 'bubble').forEach(item => {
    const owned = ownedBubbles.includes(item.id);
    const wearing = wearingBubble === item.id;
    html += `
      <div class="shop-card ${owned ? 'owned' : ''}">
        <div class="shop-card-preview">
          <div class="shop-bubble-demo" style="--bubble-border:${item.color};--bubble-bg:${hexToRgba(item.color, 0.12)};">聊</div>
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
        : (item === 'cool-login' ? '炫酷登录' : nameOf(item)));
    const price = item === 'admin-day' ? ADMIN_DAY_PRICE
      : (item === 'rename-card' ? RENAME_CARD_PRICE
        : (item === 'cool-login' ? COOL_LOGIN_PRICE
          : (kind === 'bubble' ? BUBBLE_PRICE : FRAME_PRICE)));
    // 已拥有的不扣金币，无需确认；未拥有的（购买）才确认
    const isOwnedNoCost =
      (item === 'cool-login' && currentUser.coolLogin) ||
      (kind === 'bubble'
        ? (currentUser.ownedBubbles || []).includes(item)
        : ((currentUser.ownedFrames || []).includes(item) && item !== 'admin-day' && item !== 'rename-card'));
    if (!isOwnedNoCost && !confirm('确定花 ' + price + ' 金币购买「' + label + '」吗？')) return;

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
          : (item === 'cool-login' ? '已开通炫酷登录！下次登录会放特效' : (res.alreadyOwned ? '已佩戴' : '购买成功！'))));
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

      <div class="stock-tip">股价每天波动一次（10~20 之间）</div>
      ${currentUser.isSuperAdmin ? `
      <div class="stock-admin">
        <div class="stock-admin-label">大管理调价</div>
        <div class="stock-admin-row">
          <input type="number" class="stock-admin-input" id="stockAdminInput" min="10" max="20" step="0.1" placeholder="10~20">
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
      showToast('上传失败：' + err.message);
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
      let finalText = text;
      if (hasBannedWord(text)) {
        finalText = randomBattlePoem();
        showToast('广播包含违禁词，已替换成一句战场诗');
      }
      await CloudDB.addMessage('all', currentUser, finalText, 'broadcast');
      modal.classList.remove('active');
      textarea.value = '';
      showToast('广播已发送');
      if (activeTab === 'all') {
        await Promise.all([refreshActiveMessages(), refreshPreviews()]);
      }
    } catch (err) {
      showToast('广播发送失败：' + err.message);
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
  const targets = ['#chatMain', '#usersPage', '#ticketsList', '#profilePage', '.transfer-page', '.shop-page', '.settings-page'];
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
