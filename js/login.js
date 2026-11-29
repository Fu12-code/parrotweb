/**
 * ============================================
 * login.js - 登录页面逻辑
 * ============================================
 *
 * 功能：
 * 1. 登录 / 注册 Tab 切换
 * 2. 登录表单提交 → 云端验证 → 跳转聊天页
 * 3. 注册表单提交 → 云端注册 → 自动登录
 * 4. 管理员密钥登录 → 云端验证密钥
 *
 * 所有数据操作走 cloud.js（Supabase 云端），
 * 是异步网络请求，需要 await + try/catch。
 */

document.addEventListener('DOMContentLoaded', () => {
  // 云配置未填写时，提示并停止初始化
  if (!cloudConfigured()) {
    showCloudConfigError();
    return;
  }

  // 如果已经登录（本浏览器缓存），直接跳转
  const cached = getCachedUser();
  if (cached) {
    window.location.href = 'chat.html';
    return;
  }

  initTabs();
  initLogin();
  initRegister();
  initAdminLogin();
  initGuide();
  initChangelog();
  initFaq();
  initDownloadClient();
  initAgreements();
});

// ========== 使用指南 ==========

function initGuide() {
  const guideBtn = document.getElementById('guideBtn');
  const modal = document.getElementById('guideModal');
  const closeBtn = document.getElementById('guideClose');

  // 打开
  guideBtn.addEventListener('click', () => {
    modal.classList.add('active');
  });

  // 关闭
  closeBtn.addEventListener('click', () => {
    modal.classList.remove('active');
  });

  // 点击遮罩关闭
  modal.addEventListener('click', e => {
    if (e.target === modal) modal.classList.remove('active');
  });

  // ESC 关闭
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && modal.classList.contains('active')) {
      modal.classList.remove('active');
    }
  });
}

// ========== 更新日志 ==========

function initChangelog() {
  const btn = document.getElementById('changelogBtn');
  const modal = document.getElementById('changelogModal');
  const closeBtn = document.getElementById('changelogClose');

  // 打开
  btn.addEventListener('click', () => {
    modal.classList.add('active');
  });

  // 关闭
  closeBtn.addEventListener('click', () => {
    modal.classList.remove('active');
  });

  // 点击遮罩关闭
  modal.addEventListener('click', e => {
    if (e.target === modal) modal.classList.remove('active');
  });

  // ESC 关闭
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && modal.classList.contains('active')) {
      modal.classList.remove('active');
    }
  });
}

// ========== 疑难解答 ==========

function initFaq() {
  const btn = document.getElementById('faqBtn');
  const modal = document.getElementById('faqModal');
  const closeBtn = document.getElementById('faqClose');

  // 打开
  btn.addEventListener('click', () => {
    modal.classList.add('active');
  });

  // 关闭
  closeBtn.addEventListener('click', () => {
    modal.classList.remove('active');
  });

  // 点击遮罩关闭
  modal.addEventListener('click', e => {
    if (e.target === modal) modal.classList.remove('active');
  });

  // ESC 关闭
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && modal.classList.contains('active')) {
      modal.classList.remove('active');
    }
  });
}

// ========== 下载客户端 ==========

function initDownloadClient() {
  const btn = document.getElementById('downloadClientBtn');
  const modal = document.getElementById('downloadClientModal');
  const closeBtn = document.getElementById('downloadClientClose');
  if (!btn || !modal || !closeBtn) return;

  // 打开
  btn.addEventListener('click', () => {
    modal.classList.add('active');
  });

  // 关闭
  closeBtn.addEventListener('click', () => {
    modal.classList.remove('active');
  });

  // 点击遮罩关闭
  modal.addEventListener('click', e => {
    if (e.target === modal) modal.classList.remove('active');
  });

  // ESC 关闭
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && modal.classList.contains('active')) {
      modal.classList.remove('active');
    }
  });
}

// ========== Tab 切换 ==========

function initTabs() {
  const tabs = document.querySelectorAll('.tab');
  const panels = document.querySelectorAll('.form-panel');

  tabs.forEach(tab => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.tab;
      tabs.forEach(t => t.classList.remove('active'));
      panels.forEach(p => p.classList.remove('active'));
      tab.classList.add('active');
      document.getElementById(target + 'Form').classList.add('active');
    });
  });
}

// ========== 网络请求期间的按钮状态 ==========

/** 让按钮进入"加载中"状态，防止重复提交 */
function setLoading(btn, loading, text) {
  if (loading) {
    btn.dataset.originText = btn.textContent;
    btn.disabled = true;
    btn.textContent = text || '处理中...';
  } else {
    btn.disabled = false;
    if (btn.dataset.originText) btn.textContent = btn.dataset.originText;
  }
}

// ========== 登录 ==========

function initLogin() {
  const form = document.getElementById('loginForm');
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = form.querySelector('button[type="submit"]');
    const username = document.getElementById('loginUsername').value;
    const password = document.getElementById('loginPassword').value;

    if (!username || !password) {
      showToast('请填写用户名和密码');
      return;
    }

    setLoading(btn, true, '登录中...');
    try {
      const result = await CloudDB.loginUser(username, password);
      if (!result.ok) {
        showToast(result.msg);
        return;
      }
      setCurrentUser(result.user);
      showToast('登录成功');
      setTimeout(() => window.location.href = 'chat.html', 600);
    } catch (err) {
      showToast(err.message);
    } finally {
      setLoading(btn, false);
    }
  });
}

// ========== 用户协议 / 隐私条款 ==========

function initAgreements() {
  // 打开协议弹窗
  document.querySelectorAll('.agree-link').forEach(link => {
    link.addEventListener('click', () => {
      const type = link.dataset.agree; // terms | privacy
      const modal = document.getElementById(type === 'terms' ? 'termsModal' : 'privacyModal');
      if (modal) modal.classList.add('active');
    });
  });

  // 关闭弹窗（两个协议弹窗共用一套关闭逻辑）
  [['termsModal', 'termsClose'], ['privacyModal', 'privacyClose']].forEach(([modalId, closeId]) => {
    const modal = document.getElementById(modalId);
    const closeBtn = document.getElementById(closeId);
    if (!modal) return;

    closeBtn.addEventListener('click', () => modal.classList.remove('active'));
    // 点击遮罩关闭
    modal.addEventListener('click', e => {
      if (e.target === modal) modal.classList.remove('active');
    });
  });

  // ESC 关闭
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    ['termsModal', 'privacyModal'].forEach(id => {
      const modal = document.getElementById(id);
      if (modal && modal.classList.contains('active')) modal.classList.remove('active');
    });
  });
}

// ========== 注册 ==========

function initRegister() {
  const form = document.getElementById('registerForm');
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const btn = form.querySelector('button[type="submit"]');
    const username = document.getElementById('regUsername').value;
    const password = document.getElementById('regPassword').value;
    const password2 = document.getElementById('regPassword2').value;

    if (password !== password2) {
      showToast('两次密码不一致');
      return;
    }

    // 必须勾选协议才能注册
    const agreeCheck = document.getElementById('agreeCheck');
    if (!agreeCheck || !agreeCheck.checked) {
      showToast('请先阅读并同意《用户协议》和《隐私条款》');
      return;
    }

    setLoading(btn, true, '提交中...');
    try {
      const result = await CloudDB.registerUser(username, password);
      if (!result.ok) {
        showToast(result.msg);
        return;
      }
      // 注册申请已提交，等待大管理批准后才能登录
      showToast('注册申请已提交，请等待管理员批准');
      // 清空表单，方便下一个人注册
      form.reset();
      const agreeCheck = document.getElementById('agreeCheck');
      if (agreeCheck) agreeCheck.checked = false;
    } catch (err) {
      showToast(err.message);
    } finally {
      setLoading(btn, false);
    }
  });
}

// ========== 管理员登录 ==========

function initAdminLogin() {
  const entryBtn = document.getElementById('adminEntryBtn');
  const modal = document.getElementById('adminModal');
  const cancelBtn = document.getElementById('adminCancel');
  const confirmBtn = document.getElementById('adminConfirm');
  const keyInput = document.getElementById('adminKey');

  // 打开弹窗
  entryBtn.addEventListener('click', () => {
    modal.classList.add('active');
    keyInput.value = '';
    setTimeout(() => keyInput.focus(), 200);
  });

  // 关闭弹窗
  cancelBtn.addEventListener('click', () => {
    modal.classList.remove('active');
  });

  // 点击遮罩关闭
  modal.addEventListener('click', e => {
    if (e.target === modal) modal.classList.remove('active');
  });

  // 确认登录（云端验证密钥）
  async function doAdminLogin() {
    const key = keyInput.value.trim();
    if (!key) {
      showToast('请输入密钥');
      return;
    }
    setLoading(confirmBtn, true, '验证中...');
    try {
      const result = await CloudDB.loginAdmin(key);
      if (!result.ok) {
        showToast(result.msg);
        keyInput.value = '';
        return;
      }
      showToast('管理员登录成功');
      setTimeout(() => window.location.href = 'chat.html', 600);
    } catch (err) {
      showToast(err.message);
    } finally {
      setLoading(confirmBtn, false);
    }
  }

  confirmBtn.addEventListener('click', doAdminLogin);

  // 回车确认
  keyInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') doAdminLogin();
  });
}
