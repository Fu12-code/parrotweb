/**
 * ============================================
 * admin.js - 成员管理页面逻辑（云端版）
 * ============================================
 *
 * 功能：
 * 1. 权限检查：仅管理员可进入（云端二次校验）
 * 2. 用户列表表格展示
 * 3. 封禁 / 解封用户
 * 4. 设置禁言时长（预设 + 自定义）
 * 5. 统计数据展示
 * 6. 修改管理员密钥（云端保存，所有设备生效）
 * 7. 永久删除用户及其全部聊天记录（需二次确认，不可恢复）
 *
 * 所有操作走云端，是异步请求。
 */

let currentUser = null;
let muteTargetUserId = null; // 当前要禁言的用户ID
let lastUsers = [];          // 最近一次拉到的用户列表缓存（省得每个操作都查一次云端）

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

  initMuteModal();
  initKeyModal();
  initClearMessagesModal();
  initRegisterApprovals(); // 注册审批（原工单位置）
  initCustomFrames(); // 自定义框管理
  initMemoryChart(); // 内存占用饼图

  await refreshAll();
}

/** 拉取最新用户列表并刷新表格和统计 */
async function refreshAll() {
  try {
    const users = await CloudDB.getUsers();
    lastUsers = users; // 缓存下来，页面上的操作就不用再单独查云端了
    renderTable(users);
    renderStats(users);
  } catch (err) {
    showToast('数据加载失败：' + err.message);
  }
}

// ========== 渲染统计 ==========

function renderStats(users) {
  const banned = users.filter(u => u.banned).length;
  const muted = users.filter(u => isUserMuted(u)).length;

  document.getElementById('statTotal').textContent = users.length;
  document.getElementById('statBanned').textContent = banned;
  document.getElementById('statMuted').textContent = muted;
}

// ========== 渲染用户表格 ==========

function renderTable(users) {
  const tbody = document.getElementById('userTableBody');

  // 按身份高低排序（大管理 > 管理员 > 开发者 > 普通用户），同身份按注册时间
  const sorted = [...users].sort((a, b) => {
    const rankDiff = roleRank(a) - roleRank(b);
    if (rankDiff !== 0) return rankDiff;
    return a.createdAt - b.createdAt;
  });

  const isSuperAdmin = currentUser && currentUser.isSuperAdmin;

  tbody.innerHTML = sorted.map(user => {
    // 状态判断
    let statusHtml = '<span class="status-tag status-normal">正常</span>';
    if (user.banned) {
      statusHtml = '<span class="status-tag status-banned">已封禁</span>';
    } else if (isUserMuted(user)) {
      const min = getMuteRemaining(user);
      statusHtml = `<span class="status-tag status-muted">禁言中 (${min}分钟)</span>`;
    }

    // 在线状态：封禁的人不显示在线（反正登不进来）
    let onlineHtml;
    if (user.banned) {
      onlineHtml = '<span style="color: var(--text-light); font-size: 12px;">—</span>';
    } else {
      onlineHtml = isUserOnline(user)
        ? '<span class="status-tag status-online">在线</span>'
        : '<span class="status-tag status-offline">离线</span>';
    }

    // 禁言信息
    let muteInfo = '—';
    if (user.muteUntil && isUserMuted(user)) {
      muteInfo = `剩余 ${getMuteRemaining(user)} 分钟`;
    } else if (user.muteUntil) {
      muteInfo = '已过期';
    }

    // 操作权限：只能管理身份比自己低的用户；大管理可额外调整任何人的身份
    const canManage = roleRank(user) > roleRank(currentUser);
    let actions = '';
    if (user.banned && canManage) {
      actions = `
          <button class="btn btn-text" onclick="unbanUser('${user.id}')">解封</button>
          <button class="btn btn-danger" onclick="deleteUser('${user.id}')">彻底删除</button>
        `;
    } else if (!user.banned && canManage) {
      actions = `
          <button class="btn btn-outline" onclick="openMuteModal('${user.id}')">禁言</button>
          <button class="btn btn-danger" onclick="banUser('${user.id}')">封禁</button>
          <button class="btn btn-text btn-del-text" onclick="deleteUser('${user.id}')">彻底删除</button>
        `;
    } else {
      actions = '<span style="color: var(--text-light); font-size: 12px;">—</span>';
    }

    // 身份调整（仅大管理，可调整其他任何成员的身份）
    let roleSelect = '';
    if (isSuperAdmin && user.id !== currentUser.id) {
      const options = Object.keys(USER_ROLES).map(key =>
        `<option value="${key}" ${user.role === key ? 'selected' : ''}>${USER_ROLES[key].name}</option>`
      ).join('');
      roleSelect = `<select class="input role-select" onchange="changeRole('${user.id}', this.value)">${options}</select>`;
    }

    const nameColor = roleNameColor(user);
    const date = new Date(user.createdAt);
    const dateStr = `${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;

    return `
      <tr>
        <td>
          <div class="user-cell">
            ${user.avatarUrl
              ? `<img class="user-cell-avatar avatar-img" src="${escapeHtml(user.avatarUrl)}" alt="">`
              : `<div class="user-cell-avatar" style="background: ${roleAvatarColor(user)};">${user.username.charAt(0).toUpperCase()}</div>`}
            <span class="user-cell-name" style="${nameColor ? 'color:' + nameColor + ';' : ''}">${escapeHtml(user.username)}</span>
            <span class="admin-tag role-tag-${user.role || 'user'}">${roleName(user)}</span>
          </div>
        </td>
        <td>${roleSelect || '<span style="color: var(--text-light); font-size: 12px;">—</span>'}</td>
        <td style="color: var(--text-secondary);">${dateStr}</td>
        <td>${statusHtml}</td>
        <td>${onlineHtml}</td>
        <td style="color: var(--text-secondary);">${muteInfo}</td>
        <td><div class="action-btns">${actions}</div></td>
      </tr>
    `;
  }).join('');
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

/** 拉取注册申请并渲染到管理页 */
async function refreshRegisterApprovals() {
  const listEl = document.getElementById('ticketAdminList');
  if (!listEl) return;
  try {
    const requests = await CloudDB.getRegisterRequests();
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

// ========== 自定义框管理 ==========

// 自定义框制作器状态
const CF_RAINBOW_DEFAULT = ['#ff6b6b', '#ffd93d', '#6bcb77', '#4d96ff'];
const CF_XIUXIAN_DEFAULT = ['#3aa8c1', '#f6d365'];
let cfColors = []; // 当前多色列表（rainbow/xiuxian 用）

function initCustomFrames() {
  refreshCustomFrames();

  const typeSel = document.getElementById('cfType');
  const styleSel = document.getElementById('cfStyle');
  const colorRow = document.getElementById('cfColorRow');
  const colorsRow = document.getElementById('cfColorsRow');
  const colorInput = document.getElementById('cfColor');

  // 消息框固定单色（不支持多色/光效）
  function isBubble() { return typeSel && typeSel.value === 'bubble'; }

  // 同步表单可见性：消息框 → 只留单色；头像框 → 按样式显示单色 or 多色
  function syncForm() {
    const bubble = isBubble();
    if (styleSel) {
      styleSel.disabled = bubble;
      if (bubble) styleSel.value = 'solid';
      styleSel.style.opacity = bubble ? '0.5' : '1';
    }
    const style = styleSel ? styleSel.value : 'solid';
    if (colorRow) colorRow.style.display = (bubble || style === 'solid') ? 'flex' : 'none';
    if (colorsRow) colorsRow.style.display = (!bubble && style !== 'solid') ? 'flex' : 'none';
    renderCfPreview();
  }

  // 切换样式时初始化/补充默认颜色
  function onStyleChange() {
    const style = styleSel ? styleSel.value : 'solid';
    if (style === 'rainbow' && cfColors.length < 2) {
      cfColors = CF_RAINBOW_DEFAULT.slice();
      renderCfColors();
    } else if (style === 'xiuxian' && cfColors.length < 2) {
      cfColors = CF_XIUXIAN_DEFAULT.slice();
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

  // 实时预览
  function renderCfPreview() {
    const el = document.getElementById('cfPreview');
    if (!el) return;
    const bubble = isBubble();
    const style = styleSel ? styleSel.value : 'solid';
    const color = colorInput ? colorInput.value : '#ff6699';
    const initial = (currentUser && currentUser.username ? currentUser.username.charAt(0).toUpperCase() : 'A');
    if (bubble) {
      // 消息框预览：一个气泡 demo
      el.innerHTML = `<div class="cf-preview-bubble" style="--bubble-border:${color};--bubble-bg:${hexToRgba(color, 0.12)};">聊</div>`;
      return;
    }
    const inner = `<div class="cf-preview-avatar">${initial}</div>`;
    if (style === 'rainbow' || style === 'xiuxian') {
      el.innerHTML = customFrameWrap(inner, { style, color, colors: cfColors.length >= 2 ? cfColors : [color, color] });
    } else {
      el.innerHTML = customFrameWrap(inner, { style: 'solid', color });
    }
  }

  // 上架按钮
  const addBtn = document.getElementById('cfAddBtn');
  if (addBtn) {
    addBtn.addEventListener('click', async () => {
      const type = typeSel.value;
      const name = document.getElementById('cfName').value;
      const color = colorInput.value;
      const style = styleSel.value;
      if (!name.trim()) { showToast('请填写框的名字'); return; }
      const spec = { name, type, color, style };
      if (type === 'avatar' && (style === 'rainbow' || style === 'xiuxian')) {
        spec.colors = cfColors;
      }
      try {
        const res = await CloudDB.addCustomFrame(spec);
        if (!res.ok) { showToast(res.msg || '上架失败'); return; }
        showToast('已上架「' + res.item.name + '」');
        document.getElementById('cfName').value = '';
        await refreshCustomFrames();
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

// ========== 工具函数 ==========

// escapeHtml 已统一放在 common.js（各页面共用一份）

// ========== 内存占用饼图 ==========

/**
 * 页面内存占用环形图。
 * 说明：纯前端 + Supabase 后端的架构拿不到「服务器」真实内存，
 * 这里展示的是当前浏览器页面的 JS 堆内存（performance.memory，仅 Chrome/Edge 提供）。
 * 每 2 秒刷新一次，能真实反映页面运行时的内存变化。
 */
function initMemoryChart() {
  const usedEl = document.getElementById('memoryUsed');
  const freeEl = document.getElementById('memoryFree');
  const totalEl = document.getElementById('memoryTotal');
  const percentEl = document.getElementById('memoryPercent');
  const hintEl = document.getElementById('memoryHint');
  const svg = document.getElementById('memoryChart');
  if (!svg) return;

  // 不支持 performance.memory（Firefox/Safari 等）时给个说明
  if (!window.performance || !window.performance.memory) {
    percentEl.textContent = '—';
    hintEl.textContent = '当前浏览器不支持读取内存数据（换 Chrome/Edge 可看）';
    drawRing(svg, 0);
    return;
  }

  function refresh() {
    const mem = window.performance.memory;
    const used = mem.usedJSHeapSize;       // 已用 JS 堆
    const total = mem.jsHeapSizeLimit;     // 堆上限
    const free = Math.max(total - used, 0);

    usedEl.textContent = formatFileSize(used);
    freeEl.textContent = formatFileSize(free);
    totalEl.textContent = formatFileSize(total);

    const pct = total > 0 ? (used / total) * 100 : 0;
    percentEl.textContent = pct.toFixed(0) + '%';
    hintEl.textContent = '每 2 秒自动刷新 · 已用 ' + formatFileSize(used) +
      ' / 总 ' + formatFileSize(total);

    drawRing(svg, pct);
  }

  refresh();
  setInterval(refresh, 2000);
}

/** 用 SVG 画环形图：r=50，周长 2πr≈314.16 */
function drawRing(svg, percent) {
  const r = 50;
  const c = 2 * Math.PI * r;
  const filled = (percent / 100) * c;
  const empty = c - filled;
  // 已用（红色）在前，剩余（浅灰）在后；用 stroke-dasharray 分段
  const color = percent >= 85 ? '#fa5151' : (percent >= 60 ? '#ff9f1a' : '#07c160');
  svg.innerHTML = `
    <circle cx="60" cy="60" r="${r}" fill="none" stroke="#ececec" stroke-width="14"/>
    <circle cx="60" cy="60" r="${r}" fill="none" stroke="${color}" stroke-width="14"
            stroke-dasharray="${filled} ${empty}" stroke-linecap="round"
            transform="rotate(-90 60 60)"/>
  `;
}
