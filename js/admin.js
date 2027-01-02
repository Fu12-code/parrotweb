/**
 * ============================================
 * admin.js - 成员管理页面逻辑（云端版）
 * ============================================
 *
 * 功能（管理页三标签的「用户/审批/资源」面板，CMD 终端在 admin-terminal.js）：
 * 1. 权限检查：仅管理员可进入（Nginx Basic Auth + 云端身份校验）
 * 2. 用户统计与封禁 / 解封 / 禁言时长设置（逐用户操作主要在 CMD 终端完成）
 * 3. 注册申请审批（批准建号 +20 金币 / 拒绝）
 * 4. 修改管理员密钥（云端保存，所有设备生效）
 * 5. 清空全部聊天记录、永久删除用户（需二次确认，不可恢复）
 * 6. 资源区：自定义头像框 / 消息框上架下架、多色光效制作器、每个框单独定价（-1 = 不可购买）
 *
 * 所有操作走云端，是异步请求。
 */

/**
 * 兼容兜底：旧缓存 common.js 可能没有 frameStyleSpec / frameStyleNeedsColors，
 * 缺失时给降级实现，避免制作器整页崩溃（根治靠部署脚本的资源版本号）。
 */
if (typeof frameStyleSpec !== 'function') {
  window.frameStyleSpec = function (custom) {
    const c = custom || {};
    const color = c.color || '#e6a23c';
    let glow = 'rgba(230,162,60,.55)';
    try { if (typeof hexToRgba === 'function') glow = hexToRgba(color, 0.6); } catch (e) { /* 忽略 */ }
    return { cls: 'cfx-solid', style: '--cfx-color:' + color + ';--cfx-glow:' + glow + ';' };
  };
}
if (typeof frameStyleNeedsColors !== 'function') {
  window.frameStyleNeedsColors = function (style) {
    return style === 'rainbow' || style === 'xiuxian' || style === 'aurora';
  };
}

let currentUser = null;
let muteTargetUserId = null; // 当前要禁言的用户ID
let lastUsers = [];          // 最近一次拉到的用户列表缓存（省得每个操作都查一次云端）
let refreshFramePriceList = () => {}; // 刷新下方「头像框价格」面板（上架/下架后调用）

document.addEventListener('DOMContentLoaded', boot);

async function boot() {
  // 云配置未填写时，提示并停止
  if (!cloudConfigured()) {
    showCloudConfigError();
    return;
  }

  // 免登录：不校验身份，直接以「大管理」身份进入（部署地址不公开，信任环境）
  // 用一个兜底对象代替登录用户，保证页面里所有 currentUser.isAdmin / isSuperAdmin
  // / roleRank / id 等判断都能正常工作。
  currentUser = {
    id: 'admin-local',
    username: '管理员',
    password: '',
    avatar: '#fa5151',
    avatarUrl: '',
    role: 'super_admin',
    isAdmin: true,
    isSuperAdmin: true,
    banned: false,
    muteUntil: null,
    createdAt: Date.now(),
    coins: 0,
  };

  initAdminTabs();
  initMuteModal();
  initKeyModal();
  initClearMessagesModal();
  initRegisterApprovals(); // 注册审批（原工单位置）
  initMemorialApprovals(); // 留念册审核
  initCustomFrames(); // 自定义框管理
  refreshFramePriceList = initFramePrices();  // 每个头像框单独定价
  initAdminTerminal(); // 管理终端（替代原用户表格）

  await refreshAll();
}

/** 拉取最新用户列表并刷新统计（用户管理改由终端命令完成，不再渲染表格） */
async function refreshAll() {
  try {
    const users = await CloudDB.getUsers();
    lastUsers = users; // 缓存下来，供其他操作复用
    renderStats(users);
  } catch (err) {
    showToast('数据加载失败：' + err.message);
  }
}

// ========== 三个标签：命令 / 审批 / 资源 ==========

/**
 * 管理页顶部的三个标签切换。
 * 切到「命令」时刷新一次终端滚动到底，保证隐藏期间的命令输出可见。
 */
function initAdminTabs() {
  const tabs = document.querySelectorAll('.admin-tab');
  const panels = {
    cmd: document.getElementById('adminPanelCmd'),
    approve: document.getElementById('adminPanelApprove'),
    resource: document.getElementById('adminPanelResource'),
  };
  const valid = ['cmd', 'approve', 'resource'];

  /** 激活管理页标签并同步 hash（#/cmd、#/approve、#/resource） */
  const activate = (name, replace) => {
    if (!valid.includes(name)) name = 'cmd';
    tabs.forEach(t => t.classList.toggle('active', t.dataset.adminTab === name));
    Object.keys(panels).forEach(k => {
      if (panels[k]) panels[k].classList.toggle('active', k === name);
    });
    const hash = '#/' + name;
    if (window.location.hash !== hash) {
      if (replace) window.history.replaceState(null, '', hash);
      else window.history.pushState(null, '', hash);
    }
    // 切回终端时滚到最新输出并聚焦输入框，直接就能敲命令
    if (name === 'cmd') {
      if (typeof scrollTermBottom === 'function') scrollTermBottom();
      const input = document.getElementById('termInput');
      if (input) setTimeout(() => input.focus(), 0);
    }
  };

  tabs.forEach(tab => {
    tab.addEventListener('click', () => activate(tab.dataset.adminTab, false));
  });

  // 首屏按 hash 还原（无 hash 默认命令标签）
  const readHash = () => {
    const seg = String(window.location.hash || '').replace(/^#\/?/, '').split('/')[0];
    return valid.includes(seg) ? seg : 'cmd';
  };
  activate(readHash(), true);
  window.addEventListener('popstate', () => activate(readHash(), true));
  window.addEventListener('hashchange', () => activate(readHash(), true));
}

// ========== 渲染统计 ==========

function renderStats(users) {
  const banned = users.filter(u => u.banned).length;
  const muted = users.filter(u => isUserMuted(u)).length;

  document.getElementById('statTotal').textContent = users.length;
  document.getElementById('statBanned').textContent = banned;
  document.getElementById('statMuted').textContent = muted;
}

// ========== 封禁 / 解封 ==========

async function banUser(userId) {
  const user = await usersCacheFind(userId);
  if (!user) return;
  if (!confirm(`确定封禁用户「${user.username}」？\n封禁后该用户将无法登录。`)) return;
  try {
    await CloudDB.banUser(userId);
    await refreshAll();
    showToast(`已封禁 ${user.username}`);
  } catch (err) {
    showToast('操作失败：' + err.message);
  }
}

async function unbanUser(userId) {
  const user = await usersCacheFind(userId);
  if (!user) return;
  try {
    await CloudDB.unbanUser(userId);
    await refreshAll();
    showToast(`已解封 ${user.username}`);
  } catch (err) {
    showToast('操作失败：' + err.message);
  }
}

// ========== 永久删除用户 ==========

/**
 * 永久删除用户和他的全部聊天记录（云端同步删除，不可恢复）
 * 做了双重确认：第二次必须手动输入用户名，防止手滑。
 */
async function deleteUser(userId) {
  const user = await usersCacheFind(userId);
  if (!user) return;

  // 第一次确认：说明后果
  const first = confirm(
    `确定要永久删除用户「${user.username}」？\n\n` +
    `这会同时删除他发过的所有消息（包括总群和私聊）。\n` +
    `如果他是群主，他创建的群聊也会一起解散。\n` +
    `账号和消息都无法恢复！`
  );
  if (!first) return;

  // 第二次确认：输入用户名才算数
  const typed = prompt(`此操作不可恢复！\n请输入用户名「${user.username}」确认删除：`);
  if (typed === null) return;
  if (typed.trim() !== user.username) {
    showToast('用户名不一致，已取消删除');
    return;
  }

  try {
    await CloudDB.deleteUserPermanently(userId);
    await refreshAll();
    showToast(`已永久删除 ${user.username} 及其全部消息`);
  } catch (err) {
    showToast('删除失败：' + err.message);
  }
}

/** 优先用页面缓存的用户列表查（点表格按钮时省一次网络请求），缓存没有再查云端 */
async function usersCacheFind(userId) {
  const cached = lastUsers.find(u => u.id === userId);
  if (cached) return cached;
  return await CloudDB.findUserById(userId);
}

// ========== 调整身份（仅大管理） ==========

/**
 * 调整指定用户的身份（下拉框触发）
 * 二次确认，防止手滑；改完刷新表格。
 */
async function changeRole(userId, newRole) {
  const user = await usersCacheFind(userId);
  if (!user) return;
  const roleLabel = USER_ROLES[newRole] ? USER_ROLES[newRole].name : newRole;
  if (!confirm(`确定把「${user.username}」的身份设为「${roleLabel}」？`)) {
    await refreshAll(); // 取消则还原下拉框显示
    return;
  }
  try {
    await CloudDB.setUserRole(userId, newRole);
    await refreshAll();
    showToast(`已将 ${user.username} 设为「${roleLabel}」`);
  } catch (err) {
    showToast('操作失败：' + err.message);
    await refreshAll();
  }
}

// ========== 禁言弹窗 ==========

function initMuteModal() {
  const modal = document.getElementById('muteModal');
  const cancelBtn = document.getElementById('muteCancel');
  const confirmBtn = document.getElementById('muteConfirm');
  const input = document.getElementById('muteMinutes');

  // 预设按钮
  document.querySelectorAll('.mute-preset').forEach(btn => {
    btn.addEventListener('click', () => {
      input.value = btn.dataset.minutes;
    });
  });

  cancelBtn.addEventListener('click', () => modal.classList.remove('active'));
  modal.addEventListener('click', e => {
    if (e.target === modal) modal.classList.remove('active');
  });

  confirmBtn.addEventListener('click', async () => {
    const minutes = parseInt(input.value);
    if (!minutes || minutes <= 0) {
      showToast('请输入有效的分钟数');
      return;
    }
    const user = await usersCacheFind(muteTargetUserId);
    if (!user) return;
    try {
      await CloudDB.muteUser(muteTargetUserId, minutes);
      modal.classList.remove('active');
      await refreshAll();
      showToast(`已禁言 ${user.username} ${minutes} 分钟`);
    } catch (err) {
      showToast('操作失败：' + err.message);
    }
  });
}

async function openMuteModal(userId) {
  muteTargetUserId = userId;
  const user = await usersCacheFind(userId);
  document.getElementById('muteUserDesc').textContent = `设置「${user.username}」的禁言时长`;
  document.getElementById('muteMinutes').value = '';
  document.getElementById('muteModal').classList.add('active');
}

// ========== 修改管理员密钥 ==========

function initKeyModal() {
  const modal = document.getElementById('keyModal');
  const openBtn = document.getElementById('changeKeyBtn');
  const cancelBtn = document.getElementById('keyCancel');
  const confirmBtn = document.getElementById('keyConfirm');
  const oldInput = document.getElementById('oldKey');
  const newInput = document.getElementById('newKey');
  const newInput2 = document.getElementById('newKey2');

  // 打开弹窗
  openBtn.addEventListener('click', () => {
    oldInput.value = '';
    newInput.value = '';
    newInput2.value = '';
    modal.classList.add('active');
    oldInput.focus();
  });

  // 关闭弹窗
  cancelBtn.addEventListener('click', () => modal.classList.remove('active'));
  modal.addEventListener('click', e => {
    if (e.target === modal) modal.classList.remove('active');
  });

  // 确认修改（云端校验旧密钥 + 云端保存新密钥）
  confirmBtn.addEventListener('click', async () => {
    const old = oldInput.value;
    const n1 = newInput.value;
    const n2 = newInput2.value;

    try {
      // 从云端取当前密钥做校验
      const currentKey = await CloudDB.getAdminKey();

      if (old !== currentKey) {
        showToast('当前密钥不正确');
        return;
      }
      if (n1.length < 6) {
        showToast('新密钥至少 6 个字符');
        return;
      }
      if (n1 === old) {
        showToast('新密钥不能和当前密钥相同');
        return;
      }
      if (n1 !== n2) {
        showToast('两次输入的新密钥不一致');
        return;
      }

      confirmBtn.disabled = true;
      await CloudDB.updateAdminKey(n1);
      modal.classList.remove('active');
      showToast('密钥修改成功，已同步到云端，下次用新密钥登录');
    } catch (err) {
      showToast('修改失败：' + err.message);
    } finally {
      confirmBtn.disabled = false;
    }
  });
}

// ========== 清空全部消息（紧急操作） ==========

function initClearMessagesModal() {
  const modal = document.getElementById('clearMsgsModal');
  const openBtn = document.getElementById('clearMsgsBtn');
  const cancelBtn = document.getElementById('clearMsgsCancel');
  const goBtn = document.getElementById('clearMsgsGo');
  const input = document.getElementById('clearMsgsConfirm');

  openBtn.addEventListener('click', () => {
    input.value = '';
    goBtn.disabled = true;
    modal.classList.add('active');
    input.focus();
  });

  cancelBtn.addEventListener('click', () => modal.classList.remove('active'));
  modal.addEventListener('click', e => {
    if (e.target === modal) modal.classList.remove('active');
  });

  // 输入「确认清空」才能点按钮
  input.addEventListener('input', () => {
    goBtn.disabled = input.value.trim() !== '确认清空';
  });

  goBtn.addEventListener('click', async () => {
    goBtn.disabled = true;
    goBtn.textContent = '清空中...';
    try {
      await CloudDB.deleteAllMessages();
      modal.classList.remove('active');
      showToast('全部聊天记录已清空');
    } catch (err) {
      showToast('清空失败：' + err.message);
    } finally {
      goBtn.disabled = false;
      goBtn.textContent = '确认清空';
    }
  });
}

// ========== 注册审批（原工单位置） ==========

function initRegisterApprovals() {
  refreshRegisterApprovals();
}

let regPendingCount = 0;
let memorialPendingCount = 0;

/** 拉取注册申请并渲染到管理页 */
async function refreshRegisterApprovals() {
  const listEl = document.getElementById('ticketAdminList');
  if (!listEl) return;
  try {
    const requests = await CloudDB.getRegisterRequests();
    regPendingCount = requests.length;
    updateApproveBadge(regPendingCount + memorialPendingCount);
    if (requests.length === 0) {
      listEl.innerHTML = '<div class="ticket-empty">暂无注册申请</div>';
      return;
    }
    listEl.innerHTML = requests.map(r => {
      const timeStr = r.createdAt ? formatTime(r.createdAt) : '';
      return `
        <div class="ticket-admin-item">
          <div class="ticket-admin-main">
            <div class="ticket-admin-meta">
              <span class="ticket-author">${escapeHtml(r.username)}</span>
              <span class="ticket-time">${escapeHtml(timeStr)}</span>
              <span class="ticket-badge pending">待审批</span>
            </div>
            <div class="ticket-content">申请注册账号「${escapeHtml(r.username)}」，批准后可登录</div>
          </div>
          <div class="ticket-admin-actions">
            <button class="btn btn-primary btn-sm" onclick="approveRegister('${r.id}')">批准</button>
            <button class="btn btn-text btn-del-text" onclick="rejectRegister('${r.id}')">拒绝</button>
          </div>
        </div>
      `;
    }).join('');
  } catch (err) {
    listEl.innerHTML = '<div class="ticket-empty">注册申请加载失败：' + escapeHtml(err.message) + '</div>';
  }
}

/** 更新「审批」标签上的待办角标，0 条时隐藏 */
function updateApproveBadge(n) {
  const badge = document.getElementById('approveBadge');
  if (!badge) return;
  badge.textContent = String(n);
  badge.hidden = !n || n <= 0;
}

/** 批准注册申请：真正创建账号 + 给初始金币 */
async function approveRegister(requestId) {
  if (!confirm('确定批准这个注册申请？\n批准后会创建账号并赠送 20 金币。')) return;
  try {
    const res = await CloudDB.approveRegister(requestId);
    if (!res.ok) {
      showToast(res.msg || '批准失败');
    } else {
      showToast('已批准，账号已创建');
    }
    await refreshRegisterApprovals();
    await refreshAll();
  } catch (err) {
    showToast('批准失败：' + err.message);
  }
}

/** 拒绝注册申请：直接删除申请，不创建账号 */
async function rejectRegister(requestId) {
  if (!confirm('确定拒绝这个注册申请？\n拒绝后该申请会被删除，对方需要重新注册。')) return;
  try {
    await CloudDB.rejectRegister(requestId);
    await refreshRegisterApprovals();
    showToast('已拒绝');
  } catch (err) {
    showToast('拒绝失败：' + err.message);
  }
}

// ========== 留念册审核 ==========

function initMemorialApprovals() {
  refreshMemorialApprovals();
}

async function refreshMemorialApprovals() {
  const listEl = document.getElementById('memorialAdminList');
  if (!listEl) return;
  try {
    const items = await CloudDB.getMemorials();
    // 待审核排最前，其次按时间倒序
    items.sort((a, b) => {
      if (a.status === 'pending' && b.status !== 'pending') return -1;
      if (b.status === 'pending' && a.status !== 'pending') return 1;
      return b.createdAt - a.createdAt;
    });
    memorialPendingCount = items.filter(m => m.status === 'pending').length;
    updateApproveBadge(regPendingCount + memorialPendingCount);

    if (items.length === 0) {
      listEl.innerHTML = '<div class="ticket-empty">暂无留念投稿</div>';
      return;
    }
    listEl.innerHTML = items.map(m => {
      const statusText = m.status === 'approved' ? '已通过' : m.status === 'rejected' ? '未通过' : '待审核';
      const actions = m.status === 'pending'
        ? `<button class="btn btn-primary btn-sm" onclick="reviewMemorial('${escapeHtml(m.id)}','approved')">通过</button>
           <button class="btn btn-text btn-del-text" onclick="reviewMemorial('${escapeHtml(m.id)}','rejected')">驳回</button>`
        : `<button class="btn btn-primary btn-sm" onclick="reviewMemorial('${escapeHtml(m.id)}','approved')">${m.status === 'approved' ? '撤回通过' : '改为通过'}</button>`;
      return `
        <div class="ticket-admin-item">
          ${m.imageUrl ? `<img class="memorial-admin-img" src="${escapeHtml(m.imageUrl)}" alt="留念图片">` : ''}
          <div class="ticket-admin-main">
            <div class="ticket-admin-meta">
              <span class="ticket-author">${escapeHtml(m.authorName || '某同学')}</span>
              <span class="ticket-time">${formatTime(m.createdAt)}</span>
              <span class="ticket-badge ${escapeHtml(m.status)}">${statusText}</span>
            </div>
            <div class="ticket-content">${m.content ? escapeHtml(m.content).replace(/\n/g, '<br>') : (m.imageUrl ? '[仅图片]' : '')}</div>
          </div>
          <div class="ticket-admin-actions">
            ${actions}
            <button class="btn btn-text btn-del-text" onclick="deleteMemorial('${escapeHtml(m.id)}')">删除</button>
          </div>
        </div>
      `;
    }).join('');
  } catch (err) {
    listEl.innerHTML = '<div class="ticket-empty">留念册加载失败：' + escapeHtml(err.message) + '</div>';
  }
}

async function reviewMemorial(id, status) {
  try {
    await CloudDB.reviewMemorial(id, status, currentUser);
    showToast(status === 'approved' ? '已通过，大家都能看到了' : '已驳回');
    await refreshMemorialApprovals();
  } catch (err) {
    showToast('操作失败：' + err.message);
  }
}

async function deleteMemorial(id) {
  if (!confirm('确定删除这条留念？删除后无法恢复。')) return;
  try {
    await CloudDB.deleteMemorial(id);
    showToast('已删除');
    await refreshMemorialApprovals();
  } catch (err) {
    showToast('删除失败：' + err.message);
  }
}

// ========== 自定义框管理 ==========

// 自定义框制作器状态
const CF_RAINBOW_DEFAULT = ['#ff6b6b', '#ffd93d', '#6bcb77', '#4d96ff'];
const CF_XIUXIAN_DEFAULT = ['#3aa8c1', '#f6d365'];
const CF_AURORA_DEFAULT = ['#7b2ff7', '#f107a3', '#00d4ff', '#7bffb2'];
let cfColors = []; // 当前多色列表（rainbow/xiuxian/aurora 用）

function initCustomFrames() {
  refreshCustomFrames();

  const typeSel = document.getElementById('cfType');
  const styleSel = document.getElementById('cfStyle');
  const colorRow = document.getElementById('cfColorRow');
  const colorsRow = document.getElementById('cfColorsRow');
  const colorInput = document.getElementById('cfColor');

  function isBubble() { return typeSel && typeSel.value === 'bubble'; }

  // 同步表单可见性：头像框和消息框样式全放开，按样式本身决定显示单色还是多色
  function syncForm() {
    const style = styleSel ? styleSel.value : 'solid';
    const needColors = frameStyleNeedsColors(style);
    if (styleSel) { styleSel.disabled = false; styleSel.style.opacity = '1'; }
    if (colorRow) colorRow.style.display = 'flex';
    if (colorsRow) colorsRow.style.display = needColors ? 'flex' : 'none';
    // 价格只针对头像框（消息框目前统一按 BUBBLE_PRICE 售卖）
    const priceRow = document.getElementById('cfPriceRow');
    if (priceRow) priceRow.style.display = isBubble() ? 'none' : 'flex';
    renderCfPreview();
  }

  // 切换样式时初始化/补充默认颜色
  function onStyleChange() {
    const style = styleSel ? styleSel.value : 'solid';
    if (frameStyleNeedsColors(style) && cfColors.length < 2) {
      const preset = style === 'aurora' ? CF_AURORA_DEFAULT
        : style === 'xiuxian' ? CF_XIUXIAN_DEFAULT : CF_RAINBOW_DEFAULT;
      cfColors = preset.slice();
      renderCfColors();
    }
    syncForm();
  }

  if (typeSel) typeSel.addEventListener('change', syncForm);
  if (styleSel) styleSel.addEventListener('change', onStyleChange);

  // 颜色编辑器：动态渲染多色列表
  function renderCfColors() {
    const box = document.getElementById('cfColorsBox');
    if (!box) return;
    box.innerHTML = cfColors.map((c, i) => `
      <span class="cf-color-item">
        <input type="color" value="${c}" data-i="${i}" title="第 ${i + 1} 个颜色">
        <button type="button" class="cf-color-del" data-i="${i}" title="删除这个颜色" ${cfColors.length <= 2 ? 'disabled' : ''}>×</button>
      </span>
    `).join('');
    const hint = document.getElementById('cfColorsHint');
    if (hint) hint.textContent = cfColors.length + '/6 个';
    renderCfPreview();
  }

  // 颜色列表事件委托：改色 / 删除
  const colorsBox = document.getElementById('cfColorsBox');
  if (colorsBox) {
    colorsBox.addEventListener('input', (e) => {
      const inp = e.target.closest('input[type="color"]');
      if (!inp) return;
      const i = parseInt(inp.dataset.i, 10);
      if (!isNaN(i) && cfColors[i]) cfColors[i] = inp.value;
      renderCfPreview();
    });
    colorsBox.addEventListener('click', (e) => {
      const del = e.target.closest('.cf-color-del');
      if (!del) return;
      if (cfColors.length <= 2) return;
      const i = parseInt(del.dataset.i, 10);
      if (!isNaN(i)) cfColors.splice(i, 1);
      renderCfColors();
    });
  }

  // 添加颜色（上限 6 个）
  const addColorBtn = document.getElementById('cfAddColor');
  if (addColorBtn) {
    addColorBtn.addEventListener('click', () => {
      if (cfColors.length >= 6) { showToast('最多 6 个颜色'); return; }
      // 新颜色取一个色相均匀分布的值，避免跟已有颜色重复
      cfColors.push(nextDistinctColor(cfColors));
      renderCfColors();
    });
  }

  // 实时预览：头像框和消息框都用 frameStyleSpec，所见即所得
  function renderCfPreview() {
    const el = document.getElementById('cfPreview');
    if (!el) return;
    const bubble = isBubble();
    const style = styleSel ? styleSel.value : 'solid';
    const color = colorInput ? colorInput.value : '#ff6699';
    const cfg = { style, color, colors: cfColors.length >= 2 ? cfColors : [color, color] };
    const spec = frameStyleSpec(cfg);
    const initial = (currentUser && currentUser.username ? currentUser.username.charAt(0).toUpperCase() : 'A');
    if (bubble) {
      // 消息框预览：气泡 demo，套用与聊天页相同的样式 class + 变量
      el.innerHTML = `<div class="cf-preview-bubble custom-bubble ${spec.cls}" style="--bubble-border:${color};--bubble-bg:${hexToRgba(color, 0.12)};${spec.style}">聊</div>`;
      return;
    }
    const inner = `<div class="cf-preview-avatar">${initial}</div>`;
    el.innerHTML = customFrameWrap(inner, cfg);
  }

  // 上架按钮
  const addBtn = document.getElementById('cfAddBtn');
  if (addBtn) {
    addBtn.addEventListener('click', async () => {
      const type = typeSel.value;
      const name = document.getElementById('cfName').value;
      const color = colorInput.value;
      const style = styleSel.value;
      const priceInput = document.getElementById('cfPrice');
      // 头像框可单独定价：-1 不可购买、0 免费；消息框暂不支持单独定价
      const price = type === 'avatar' ? Number(priceInput && priceInput.value) : FRAME_PRICE;
      if (!name.trim()) { showToast('请填写框的名字'); return; }
      if (type === 'avatar' && (!Number.isInteger(price) || price < -1 || price > 99999)) {
        showToast('价格须为 -1 或 0~99999 的整数'); return;
      }
      const spec = { name, type, color, style };
      // 头像框和消息框一样支持多色/光效，需要多色的样式都带上 colors
      if (frameStyleNeedsColors(style)) {
        spec.colors = cfColors;
      }
      try {
        const res = await CloudDB.addCustomFrame(spec);
        if (!res.ok) { showToast(res.msg || '上架失败'); return; }
        if (type === 'avatar') {
          const pr = await CloudDB.setFramePrice(res.item.id, price);
          if (!pr.ok) showToast('价格保存失败：' + (pr.msg || '未知错误'));
        }
        showToast('已上架「' + res.item.name + '」');
        document.getElementById('cfName').value = '';
        await refreshCustomFrames();
        await refreshFramePriceList();
      } catch (err) {
        showToast('上架失败：' + err.message);
      }
    });
  }

  // 列表点击「下架」（事件委托）
  const list = document.getElementById('customFrameList');
  if (list) {
    list.addEventListener('click', async (e) => {
      const btn = e.target.closest('.cf-remove-btn');
      if (!btn) return;
      const id = btn.dataset.id;
      if (!confirm('确定下架这个框？\n下架后新同学无法购买，但已购买的同学不受影响。')) return;
      try {
        const res = await CloudDB.removeCustomFrame(id);
        if (!res.ok) { showToast(res.msg || '下架失败'); return; }
        showToast('已下架');
        await refreshCustomFrames();
        await refreshFramePriceList();
      } catch (err) {
        showToast('下架失败：' + err.message);
      }
    });
  }

  // 初始状态
  syncForm();
}

/** 取一个与已有颜色区分度较大的新颜色（按黄金角在色环上取色） */
function nextDistinctColor(existing) {
  const used = new Set((existing || []).map(c => c.toLowerCase()));
  const hue = (existing.length * 137.5) % 360; // 黄金角，保证色相尽量分散
  const hslToHex = (h, s, l) => {
    s /= 100; l /= 100;
    const k = n => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    const toHex = x => Math.round(255 * x).toString(16).padStart(2, '0');
    return '#' + toHex(f(0)) + toHex(f(8)) + toHex(f(4));
  };
  let hex = hslToHex(hue, 75, 60);
  // 万一撞色（几乎不可能），微调色相再取
  let guard = 0;
  while (used.has(hex) && guard < 24) { hex = hslToHex((hue + 30 * (++guard)) % 360, 75, 60); }
  return hex;
}

/** 拉取自定义框列表并渲染到管理页 */
async function refreshCustomFrames() {
  const listEl = document.getElementById('customFrameList');
  if (!listEl) return;
  try {
    const list = await CloudDB.getCustomFrames();
    if (list.length === 0) {
      listEl.innerHTML = '<div class="ticket-empty">还没有上架的自定义框</div>';
      return;
    }
    listEl.innerHTML = list.map(f => {
      const typeLabel = f.type === 'bubble' ? '消息框' : '头像框';
      const styleLabel = (f.type === 'avatar' && f.style === 'rainbow') ? '彩虹'
        : (f.type === 'avatar' && f.style === 'xiuxian') ? '光效' : '';
      // 多色框显示颜色串，单色框显示一个圆点
      const colors = (Array.isArray(f.colors) && f.colors.length) ? f.colors : [f.color];
      const dots = colors.map(c =>
        `<span style="display:inline-block;width:14px;height:14px;border-radius:50%;background:${c};border:1px solid #ddd;vertical-align:-2px;margin-right:4px;"></span>`
      ).join('');
      return `
        <div class="ticket-admin-item">
          <div class="ticket-admin-main">
            <div class="ticket-admin-meta">
              <span class="ticket-author">${escapeHtml(f.name)}</span>
              <span class="ticket-badge ${f.type === 'bubble' ? 'adopted' : 'pending'}">${typeLabel}</span>
              ${styleLabel ? `<span class="ticket-badge" style="background:#6236ff;color:#fff;">${styleLabel}</span>` : ''}
            </div>
            <div class="ticket-content">${dots}</div>
          </div>
          <div class="ticket-admin-actions">
            <button class="btn btn-text btn-del-text cf-remove-btn" data-id="${f.id}">下架</button>
          </div>
        </div>
      `;
    }).join('');
  } catch (err) {
    listEl.innerHTML = '<div class="ticket-empty">加载失败：' + escapeHtml(err.message) + '</div>';
  }
}

/** 头像框单独定价（内置框 + 自定义头像框，-1 = 不可购买） */
function initFramePrices() {
  const listEl = document.getElementById('framePriceList');
  const saveBtn = document.getElementById('framePriceSaveBtn');
  if (!listEl) return;

  async function load() {
    try {
      const [prices, customs] = await Promise.all([
        CloudDB.getFramePrices(),
        CloudDB.getCustomFrames()
      ]);
      // 内置框排前面，自定义头像框排后面
      // 限定框不能靠花钱买，不列入定价面板
      const items = FRAME_ITEMS.filter(f => !f.limited).map(f => ({ id: f.id, name: f.name }))
        .concat(customs.filter(f => f.type === 'avatar').map(f => ({ id: f.id, name: f.name })));
      listEl.innerHTML = items.map(it => {
        const cur = Object.prototype.hasOwnProperty.call(prices, it.id) ? prices[it.id] : FRAME_PRICE;
        return `
          <div class="ticket-admin-item">
            <div class="ticket-admin-main">
              <div class="ticket-admin-meta">
                <span class="ticket-author">${escapeHtml(it.name)}</span>
                <span class="ticket-badge pending">${escapeHtml(it.id)}</span>
              </div>
            </div>
            <div class="ticket-admin-actions" style="align-items:center;">
              <input type="number" class="input fp-input" data-id="${escapeHtml(it.id)}"
                     value="${cur}" min="-1" max="99999" step="1"
                     style="width:96px;padding:5px 8px;">
              <span class="cf-hint">金币</span>
            </div>
          </div>
        `;
      }).join('') || '<div class="ticket-empty">暂无头像框</div>';
    } catch (err) {
      listEl.innerHTML = '<div class="ticket-empty">加载失败：' + escapeHtml(err.message) + '</div>';
    }
  }

  load();
  if (saveBtn) {
    saveBtn.addEventListener('click', async () => {
      const inputs = Array.from(listEl.querySelectorAll('.fp-input'));
      try {
        for (const inp of inputs) {
          const raw = inp.value.trim();
          const p = raw === '' ? FRAME_PRICE : Number(raw);
          if (!Number.isInteger(p) || p < -1 || p > 99999) {
            showToast('价格须为 -1 或 0~99999 的整数');
            inp.focus();
            return;
          }
          await CloudDB.setFramePrice(inp.dataset.id, p);
        }
        showToast('头像框价格已保存');
        await load();
      } catch (err) {
        showToast('保存失败：' + err.message);
      }
    });
  }
  return load;
}

// ========== 工具函数 ==========

// escapeHtml 已统一放在 common.js（各页面共用一份）
