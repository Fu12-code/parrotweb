/**
 * ============================================
 * transfer.js - 文件互传页面逻辑
 * ============================================
 *
 * 5 个通道，每个放一个文件（不超过 20MB），设密码保护。
 * 下载后通道自动清空；3 天未领取自动清除；管理员可手动清空。
 *
 * 文件本身存在 Supabase Storage（二进制），数据库只存元信息。
 */

var currentUser = null;
var channels = [];
var activeChannelId = null;
var selectedFile = null;

// ====== 初始化 ======
document.addEventListener('DOMContentLoaded', async function () {
  currentUser = getCachedUser();
  if (!currentUser) {
    window.location.href = 'index.html';
    return;
  }

  if (!cloudConfigured()) {
    showCloudConfigError();
    return;
  }

  initRefresh();
  initUploadModal();
  initDownloadModal();
  initClearModal();

  // 进入页面时先清理过期通道
  try {
    await CloudDB.cleanExpiredChannels();
  } catch (e) {
    // 清理失败不阻塞页面加载
  }

  await refreshChannels();
});

// ====== 刷新通道列表 ======
async function refreshChannels() {
  try {
    channels = await CloudDB.getFileChannels();
    renderChannels();
  } catch (e) {
    showToast('加载失败：' + e.message);
  }
}

// ====== 渲染通道卡片 ======
function renderChannels() {
  var grid = document.getElementById('channelsGrid');
  grid.innerHTML = channels.map(function (ch) {
    return ch.isOccupied ? renderOccupiedChannel(ch) : renderEmptyChannel(ch);
  }).join('');
}

function renderEmptyChannel(ch) {
  return '' +
    '<div class="channel-card channel-empty">' +
    '  <div class="channel-num">通道 ' + ch.id + '</div>' +
    '  <div class="channel-status">空闲</div>' +
    '  <div class="channel-body">' +
    '    <div class="channel-placeholder">空通道，可以上传文件</div>' +
    '  </div>' +
    '  <button class="btn btn-primary" onclick="openUploadModal(' + ch.id + ')">上传文件</button>' +
    '</div>';
}

function renderOccupiedChannel(ch) {
  var sizeStr = formatFileSize(ch.fileSize);
  var timeStr = formatTime(ch.uploadedAt);
  var isAdmin = currentUser.isAdmin;

  var adminBtn = '';
  if (isAdmin) {
    adminBtn = '<button class="btn btn-danger channel-clear-btn" onclick="openClearModal(' + ch.id + ')">清空通道</button>';
  }

  // 撤回按钮：上传者本人可以撤回自己传的文件
  var recallBtn = '';
  if (ch.uploaderName === currentUser.username) {
    recallBtn = '<button class="btn btn-outline" onclick="recallFile(' + ch.id + ')">撤回</button>';
  }

  return '' +
    '<div class="channel-card channel-occupied">' +
    '  <div class="channel-num">通道 ' + ch.id + '</div>' +
    '  <div class="channel-status occupied">占用中</div>' +
    '  <div class="channel-body">' +
    '    <div class="channel-file-name" title="' + escapeHtml(ch.fileName) + '">' + escapeHtml(ch.fileName) + '</div>' +
    '    <div class="channel-file-meta">' +
    '      <span>' + sizeStr + '</span>' +
    '      <span>' + escapeHtml(ch.uploaderName || '未知') + '</span>' +
    '      <span>' + timeStr + '</span>' +
    '    </div>' +
    '  </div>' +
    '  <div class="channel-actions">' +
    '    <button class="btn btn-primary" onclick="openDownloadModal(' + ch.id + ')">下载</button>' +
    '    ' + recallBtn +
    '    ' + adminBtn +
    '  </div>' +
    '</div>';
}

// ====== 工具函数 ======

function formatFileSize(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(2) + ' MB';
}

// escapeHtml 已统一放在 common.js（各页面共用一份）

// ====== 刷新按钮 ======
function initRefresh() {
  document.getElementById('refreshBtn').addEventListener('click', async function () {
    try {
      await CloudDB.cleanExpiredChannels();
    } catch (e) { /* 忽略 */ }
    await refreshChannels();
  });
}

// ====== 上传弹窗 ======
function initUploadModal() {
  var modal = document.getElementById('uploadModal');
  var fileDrop = document.getElementById('fileDrop');
  var fileInput = document.getElementById('fileInput');

  // 点击文件区域选择文件
  fileDrop.addEventListener('click', function () {
    fileInput.click();
  });

  // 文件选择回调
  fileInput.addEventListener('change', function () {
    var file = fileInput.files[0];
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) {
      showToast('文件超过 20MB 限制');
      fileInput.value = '';
      return;
    }
    selectedFile = file;
    document.getElementById('fileDropText').innerHTML =
      '<b>' + escapeHtml(file.name) + '</b><br>' +
      '<span style="color:var(--text-secondary)">' + formatFileSize(file.size) + '</span>';
  });

  // 取消
  document.getElementById('uploadCancel').addEventListener('click', closeUploadModal);
  modal.addEventListener('click', function (e) {
    if (e.target === modal) closeUploadModal();
  });

  // 确认上传
  document.getElementById('uploadConfirm').addEventListener('click', doUpload);
}

function openUploadModal(channelId) {
  activeChannelId = channelId;
  selectedFile = null;
  document.getElementById('uploadChannelNum').textContent = channelId;
  document.getElementById('fileInput').value = '';
  document.getElementById('fileDropText').textContent = '点击选择文件（不超过20MB）';
  document.getElementById('uploadPassword').value = '';
  document.getElementById('uploadPassword2').value = '';
  document.getElementById('uploadModal').classList.add('active');
}

function closeUploadModal() {
  document.getElementById('uploadModal').classList.remove('active');
  selectedFile = null;
  activeChannelId = null;
}

async function doUpload() {
  if (!selectedFile) {
    showToast('请先选择文件');
    return;
  }
  var pwd = document.getElementById('uploadPassword').value.trim();
  var pwd2 = document.getElementById('uploadPassword2').value.trim();
  if (pwd.length < 2) {
    showToast('密码至少 2 位');
    return;
  }
  if (pwd !== pwd2) {
    showToast('两次密码不一致');
    return;
  }

  var btn = document.getElementById('uploadConfirm');
  btn.disabled = true;
  btn.textContent = '上传中...';

  try {
    await CloudDB.uploadFile(activeChannelId, selectedFile, pwd, currentUser.username);
    closeUploadModal();
    showToast('上传成功');
    await refreshChannels();
  } catch (e) {
    showToast('上传失败：' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '上传';
  }
}

// ====== 下载弹窗 ======
function initDownloadModal() {
  var modal = document.getElementById('downloadModal');

  document.getElementById('downloadCancel').addEventListener('click', closeDownloadModal);
  modal.addEventListener('click', function (e) {
    if (e.target === modal) closeDownloadModal();
  });

  document.getElementById('downloadConfirm').addEventListener('click', doDownload);

  // 回车提交密码
  document.getElementById('downloadPassword').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') doDownload();
  });
}

function openDownloadModal(channelId) {
  var ch = channels.find(function (c) { return c.id === channelId; });
  if (!ch) return;
  activeChannelId = channelId;
  document.getElementById('downloadPassword').value = '';
  document.getElementById('downloadFileInfo').innerHTML =
    '<div class="file-info-name">' + escapeHtml(ch.fileName) + '</div>' +
    '<div class="file-info-meta">' +
    '  <span>' + formatFileSize(ch.fileSize) + '</span>' +
    '  <span>上传者：' + escapeHtml(ch.uploaderName || '未知') + '</span>' +
    '</div>';
  document.getElementById('downloadModal').classList.add('active');
  setTimeout(function () {
    document.getElementById('downloadPassword').focus();
  }, 300);
}

function closeDownloadModal() {
  document.getElementById('downloadModal').classList.remove('active');
  activeChannelId = null;
}

async function doDownload() {
  var pwd = document.getElementById('downloadPassword').value.trim();
  if (!pwd) {
    showToast('请输入密码');
    return;
  }

  var btn = document.getElementById('downloadConfirm');
  btn.disabled = true;
  btn.textContent = '下载中...';

  try {
    var result = await CloudDB.downloadFile(activeChannelId, pwd);
    // 文件已完整拿到（blob），触发浏览器保存，随后立即彻底删除，无残留
    var objUrl = URL.createObjectURL(result.blob);
    var a = document.createElement('a');
    a.href = objUrl;
    a.download = result.fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    // 稍后释放临时对象 URL（等浏览器开始读取后）
    setTimeout(function () { URL.revokeObjectURL(objUrl); }, 10000);

    closeDownloadModal();
    showToast('已开始下载，文件将自动清除');
    // 文件已完整落到本地，立刻清空通道（删文件 + 清数据库），彻底无残留
    await CloudDB.clearChannel(activeChannelId);
    await refreshChannels();
  } catch (e) {
    showToast('下载失败：' + e.message);
  } finally {
    btn.disabled = false;
    btn.textContent = '下载';
  }
}

// ====== 上传者撤回自己的文件 ======

async function recallFile(channelId) {
  var ch = channels.find(function (c) { return c.id === channelId; });
  if (!ch || !ch.isOccupied) return;
  // 只能撤回自己上传的文件（页面按钮只对本人显示，这里再校验一次）
  if (ch.uploaderName !== currentUser.username) {
    showToast('只能撤回自己上传的文件');
    return;
  }
  if (!confirm('确定撤回通道 ' + channelId + ' 的文件「' + ch.fileName + '」？\n文件会被删除，通道变回空闲，不可恢复')) return;

  try {
    await CloudDB.clearChannel(channelId);
    showToast('文件已撤回，通道已清空');
    await refreshChannels();
  } catch (e) {
    showToast('撤回失败：' + e.message);
  }
}

// ====== 管理员清空弹窗 ======
function initClearModal() {
  var modal = document.getElementById('clearModal');

  document.getElementById('clearCancel').addEventListener('click', function () {
    modal.classList.remove('active');
    activeChannelId = null;
  });
  modal.addEventListener('click', function (e) {
    if (e.target === modal) {
      modal.classList.remove('active');
      activeChannelId = null;
    }
  });

  document.getElementById('clearConfirmBtn').addEventListener('click', async function () {
    var text = document.getElementById('clearConfirmInput').value.trim();
    if (text !== '确认清空') {
      showToast('请输入"确认清空"');
      return;
    }
    var btn = document.getElementById('clearConfirmBtn');
    btn.disabled = true;
    try {
      await CloudDB.clearChannel(activeChannelId);
      modal.classList.remove('active');
      showToast('通道已清空');
      await refreshChannels();
    } catch (e) {
      showToast('清空失败：' + e.message);
    } finally {
      btn.disabled = false;
    }
  });
}

function openClearModal(channelId) {
  if (!currentUser.isAdmin) {
    showToast('仅管理员可操作');
    return;
  }
  activeChannelId = channelId;
  var ch = channels.find(function (c) { return c.id === channelId; });
  document.getElementById('clearDesc').textContent =
    '将清空通道 ' + channelId + '（文件：' + (ch ? ch.fileName : '未知') + '），不可恢复';
  document.getElementById('clearConfirmInput').value = '';
  document.getElementById('clearModal').classList.add('active');
}
