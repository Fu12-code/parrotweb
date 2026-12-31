/**
 * ============================================
 * admin-terminal.js - 管理终端命令系统
 * ============================================
 *
 * 管理页「命令」标签的 CMD 风格命令行界面：
 * 输入命令回车执行，↑↓ 翻历史，Tab 补全命令名。
 *
 * 命令分类：
 *   用户：ls / find / user / adduser / setuser / ban / unban / mute / role / deluser
 *   消息：say / send / msgs / delmsg / recall / clearmsgs
 *   审批：reqs / approve / reject
 *   资源：frames / frameprice（与「资源」标签的头像框价格面板读写同一份 config.frame_prices）
 * 另有 help / clear / stats / whoami / key 等辅助命令。
 *
 * 所有写操作走 CloudDB（服务端 /api/write），危险操作需加 --force 确认。
 * 跨文件依赖：CloudDB / currentUser / USER_ROLES / sha256 / refreshAll / showToast
 *             / escapeHtml / isUserMuted / formatTime / roleName 均为全局，
 *             由 common.js / cloud.js / admin.js 提供。
 */

// ========== 终端状态 ==========
let termHistory = [];        // 历史命令
let termHistoryIdx = 0;      // 历史游标
let termUsers = [];          // 最近一次查到的用户列表（find/user 用）
let termBusy = false;        // 正在执行命令时锁住输入

const TERM_HISTORY_KEY = 'parakeet_admin_cmd_history';

// ========== 初始化 ==========

function initAdminTerminal() {
  const input = document.getElementById('termInput');
  const form = document.getElementById('termForm');
  if (!input || !form) return;

  // 读历史
  try {
    termHistory = JSON.parse(localStorage.getItem(TERM_HISTORY_KEY) || '[]');
    if (!Array.isArray(termHistory)) termHistory = [];
  } catch (e) {
    termHistory = [];
  }
  termHistoryIdx = termHistory.length;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (termBusy) return;
    const line = input.value;
    input.value = '';
    if (!line.trim()) return;
    await runTermCommand(line);
  });

  // ↑↓ 翻历史，Tab 补全
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (termHistoryIdx > 0) termHistoryIdx--;
      fillInputFromHistory();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (termHistoryIdx < termHistory.length) termHistoryIdx++;
      fillInputFromHistory();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      const val = input.value.trim();
      if (!val || val.includes(' ')) return;
      const names = Object.keys(COMMANDS).filter(n => n.startsWith(val.toLowerCase()));
      if (names.length === 1) {
        input.value = names[0] + ' ';
      } else if (names.length > 1) {
        termPrint('候选：' + names.join('  '), 'dim');
      }
    }
  });

  // 点终端任意处聚焦输入框
  const screen = document.getElementById('termScreen');
  if (screen) {
    screen.addEventListener('click', (e) => {
      if (window.getSelection().toString()) return; // 选中文字时不抢焦点
      if (e.target.closest('a')) return;
      input.focus();
    });
  }

  termPrint('鹦鹉论坛 管理终端  v1.0', 'title');
  termPrint('输入 help 查看全部命令，输入 help <命令> 看用法。↑↓ 翻历史，Tab 补全。', 'dim');
  termPrint('', 'dim');
  input.focus();
}

function fillInputFromHistory() {
  const input = document.getElementById('termInput');
  if (!input) return;
  input.value = termHistory[termHistoryIdx] || '';
  setTimeout(() => input.setSelectionRange(input.value.length, input.value.length), 0);
}

// ========== 输出 ==========

/** 往终端输出一行。cls: title/dim/out/ok/err/warn/info/cmd */
function termPrint(text, cls = 'out') {
  const screen = document.getElementById('termScreen');
  if (!screen) return;
  const line = document.createElement('div');
  line.className = 'term-line term-' + cls;
  line.textContent = text;
  screen.insertBefore(line, document.getElementById('termInputLine'));
  scrollTermBottom();
}

function termPrintHTML(html, cls = 'out') {
  const screen = document.getElementById('termScreen');
  if (!screen) return;
  const line = document.createElement('div');
  line.className = 'term-line term-' + cls;
  line.innerHTML = html;
  screen.insertBefore(line, document.getElementById('termInputLine'));
  scrollTermBottom();
}

function scrollTermBottom() {
  const body = document.getElementById('termBody');
  if (body) body.scrollTop = body.scrollHeight;
}

// 两个空格以上的列对齐（终端等宽字体下够用）
function termColumns(rows) {
  if (!rows.length) return;
  const widths = [];
  rows.forEach(row => row.forEach((cell, i) => {
    widths[i] = Math.max(widths[i] || 0, String(cell).length);
  }));
  rows.forEach(row => {
    termPrint(row.map((cell, i) =>
      i === row.length - 1 ? String(cell) : String(cell).padEnd(widths[i] + 2)
    ).join(''), 'out');
  });
}

// ========== 命令解析与分发 ==========

/** 支持引号的分词："hello world" 算一个参数 */
function termTokenize(line) {
  const tokens = [];
  let cur = '', quote = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && line[i + 1] === quote) { cur += quote; i++; }
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) { tokens.push(cur); cur = ''; }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  return tokens;
}

async function runTermCommand(line) {
  const tokens = termTokenize(line);
  if (!tokens.length) return;

  const cmd = tokens[0].toLowerCase();
  const args = tokens.slice(1);

  // 回显命令
  termPrintHTML('<span class="term-prompt-inline">admin@parakeet:~$</span> ' + escapeHtml(line), 'cmd');

  // 历史记录（去重相邻重复）
  if (termHistory[termHistory.length - 1] !== line) {
    termHistory.push(line);
    if (termHistory.length > 200) termHistory.shift();
    try { localStorage.setItem(TERM_HISTORY_KEY, JSON.stringify(termHistory)); } catch (e) { /* 忽略 */ }
  }
  termHistoryIdx = termHistory.length;

  const def = COMMANDS[cmd];
  if (!def) {
    termPrint('未知命令：' + cmd + '。输入 help 查看可用命令。', 'err');
    return;
  }

  termBusy = true;
  const input = document.getElementById('termInput');
  if (input) input.disabled = true;
  try {
    await def.run(args);
  } catch (err) {
    termPrint('错误：' + (err && err.message ? err.message : String(err)), 'err');
  } finally {
    termBusy = false;
    if (input) { input.disabled = false; input.focus(); }
    scrollTermBottom();
  }
}

/** 危险操作的 --force 确认；返回 true 表示允许继续 */
function termConfirm(args, what) {
  if (args.includes('--force')) return true;
  termPrint('危险操作：' + what, 'warn');
  termPrint('确认请在命令末尾加 --force，例如：' + what.split(' ')[0] + ' ... --force', 'warn');
  return false;
}

// ========== 用户/申请查找 ==========

async function termResolveUser(ref) {
  const users = await CloudDB.getUsers();
  termUsers = users;
  if (!ref) return null;
  let u = users.find(x => x.id === ref) || users.find(x => x.username === ref);
  if (u) return u;
  const matches = users.filter(x => x.username && x.username.includes(ref));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) throw new Error('匹配到多个用户：' + matches.map(x => x.username).join('、'));
  throw new Error('找不到用户：' + ref);
}

async function termResolveRequest(ref) {
  const list = await CloudDB.getRegisterRequests();
  if (!ref) return list;
  const r = list.find(x => x.id === ref) || list.find(x => x.username === ref);
  if (r) return [r];
  const matches = list.filter(x => x.username && x.username.includes(ref));
  if (matches.length) return matches;
  throw new Error('找不到注册申请：' + ref);
}

function termUserLine(u) {
  const state = u.banned ? '封禁' : (isUserMuted(u) ? '禁言' : '正常');
  return [u.id, u.username, roleName(u), String(u.coins), state,
    u.lastSeenAt ? formatTime(u.lastSeenAt) : '—'];
}

// ========== 命令表 ==========

const COMMANDS = {

  help: {
    usage: 'help [命令]',
    desc: '显示帮助；带命令名看详细用法',
    run: async (args) => {
      if (args.length) {
        const def = COMMANDS[args[0].toLowerCase()];
        if (!def) { termPrint('没有这个命令：' + args[0], 'err'); return; }
        termPrint('用法：' + def.usage, 'info');
        termPrint('说明：' + def.desc, 'out');
        if (def.example) termPrint('示例：' + def.example, 'dim');
        return;
      }
      termPrint('可用命令（help <命令> 看详细）：', 'title');
      const groups = {
        '用户管理': ['ls', 'find', 'user', 'adduser', 'setuser', 'ban', 'unban', 'mute', 'role', 'deluser'],
        '消息管理': ['say', 'send', 'msgs', 'delmsg', 'recall', 'clearmsgs'],
        '注册审批': ['reqs', 'approve', 'reject'],
        '其他': ['stats', 'frames', 'frameprice', 'memorials', 'memorial', 'key', 'clear', 'whoami', 'help'],
      };
      Object.keys(groups).forEach(g => {
        termPrint('【' + g + '】', 'info');
        const rows = groups[g].map(n => [n, COMMANDS[n].desc]);
        termColumns(rows);
      });
    },
  },

  clear: {
    usage: 'clear',
    desc: '清空屏幕输出',
    run: async () => {
      const screen = document.getElementById('termScreen');
      if (!screen) return;
      // 保留输入行，只删历史输出（输入行里嵌着 form，删了就没法继续输入）
      [...screen.querySelectorAll('.term-line')].forEach(el => {
        if (el.id !== 'termInputLine') el.remove();
      });
    },
  },

  whoami: {
    usage: 'whoami',
    desc: '显示当前登录身份',
    run: async () => {
      termPrint(currentUser.username + '  (' + roleName(currentUser) + ')', 'ok');
      termPrint('身份 ID：' + currentUser.id, 'dim');
    },
  },

  ls: {
    usage: 'ls',
    desc: '列出全部用户（ID / 用户名 / 身份 / 金币 / 状态 / 最后在线）',
    example: 'ls',
    run: async () => {
      const users = await CloudDB.getUsers();
      termUsers = users;
      if (!users.length) { termPrint('（暂无用户）', 'dim'); return; }
      termPrint('共 ' + users.length + ' 个用户：', 'info');
      termColumns(users.map(termUserLine));
    },
  },

  find: {
    usage: 'find <用户名>',
    desc: '按用户名查 ID（支持部分匹配）',
    example: 'find 小付',
    run: async (args) => {
      if (!args.length) throw new Error('用法：find <用户名>');
      const users = await CloudDB.getUsers();
      termUsers = users;
      const kw = args.join(' ');
      const matched = users.filter(u => u.username && u.username.includes(kw));
      if (!matched.length) { termPrint('没有匹配的用户：' + kw, 'err'); return; }
      if (matched.length > 10) termPrint('匹配 ' + matched.length + ' 个，只显示前 10 个：', 'warn');
      termColumns(matched.slice(0, 10).map(u => [u.id, u.username, roleName(u)]));
      termPrint('提示：完整 ID 可直接用于 setuser / send 等命令。', 'dim');
    },
  },

  user: {
    usage: 'user <ID|用户名>',
    desc: '查看某个用户的完整资料',
    example: 'user 小付',
    run: async (args) => {
      if (!args.length) throw new Error('用法：user <ID|用户名>');
      const u = await termResolveUser(args.join(' '));
      if (!u) { termPrint('找不到用户', 'err'); return; }
      termPrint('── 用户资料 ──', 'title');
      const rows = [
        ['ID', u.id],
        ['用户名', u.username],
        ['身份', roleName(u) + ' (' + u.role + ')'],
        ['金币', String(u.coins)],
        ['状态', u.banned ? '已封禁' : (isUserMuted(u) ? '禁言中' : '正常')],
        ['禁言到', u.muteUntil ? new Date(u.muteUntil).toLocaleString() : '—'],
        ['改名卡', String(u.renameCards)],
        ['持股数', String(u.stockCount)],
        ['简介', u.bio || '（空）'],
        ['注册时间', u.createdAt ? new Date(u.createdAt).toLocaleString() : '—'],
        ['最后在线', u.lastSeenAt ? new Date(u.lastSeenAt).toLocaleString() : '—'],
      ];
      termColumns(rows);
    },
  },

  adduser: {
    usage: 'adduser <用户名> <密码> [身份]',
    desc: '直接新建用户（绕过注册审批），身份默认 user',
    example: 'adduser 小明 123456 developer',
    run: async (args) => {
      if (args.length < 2) throw new Error('用法：adduser <用户名> <密码> [身份]');
      const username = args[0], password = args[1], role = (args[2] || 'user').toLowerCase();
      termPrint('正在创建用户 ' + username + ' ...', 'dim');
      const res = await CloudDB.adminCreateUser(username, password, role);
      if (!res.ok) { termPrint('创建失败：' + res.msg, 'err'); return; }
      termPrint('✓ 已创建用户「' + username + '」，ID：' + (res.user ? res.user.id : '?'), 'ok');
      termPrint('初始金币 20，身份：' + roleName(res.user || { role }), 'dim');
    },
  },

  setuser: {
    usage: 'setuser <ID|用户名> <字段> <值>',
    desc: '修改用户数据。字段：coins/role/bio/username/password/ban/mute/renameCards/stockCount',
    example: 'setuser 小付 coins 100',
    run: async (args) => {
      if (args.length < 3) {
        termPrint('用法：setuser <ID|用户名> <字段> <值>', 'err');
        termPrint('可用字段：coins role bio username password ban(1/0) mute(分钟,0解除) renameCards stockCount', 'dim');
        return;
      }
      const [ref, fieldRaw, ...rest] = args;
      const field = fieldRaw.toLowerCase();
      const value = rest.join(' ');
      const u = await termResolveUser(ref);
      if (!u) { termPrint('找不到用户', 'err'); return; }

      switch (field) {
        case 'coins': {
          const n = Number(value);
          if (!Number.isFinite(n) || n < 0) throw new Error('金币必须是非负数');
          await CloudDB._addCoins(u.id, n);
          break;
        }
        case 'role': {
          const r = value.toLowerCase();
          if (!USER_ROLES[r]) throw new Error('未知身份：' + value);
          await CloudDB.setUserRole(u.id, r);
          break;
        }
        case 'bio':
          await CloudDB.updateBio(u.id, value.slice(0, 300));
          break;
        case 'username':
          await CloudDB.updateUsername(u.id, value);
          break;
        case 'password':
          if (value.length < 4) throw new Error('密码至少 4 位');
          await CloudDB._updateUser(u.id, { password: await sha256(value) });
          break;
        case 'ban':
          if (value === '1' || value.toLowerCase() === 'true') await CloudDB.banUser(u.id);
          else if (value === '0' || value.toLowerCase() === 'false') await CloudDB.unbanUser(u.id);
          else throw new Error('ban 的值只能是 1 或 0');
          break;
        case 'mute': {
          const m = Number(value);
          if (!Number.isFinite(m) || m < 0) throw new Error('禁言分钟数必须 >= 0');
          if (m === 0) await CloudDB._updateUser(u.id, { mute_until: null });
          else await CloudDB.muteUser(u.id, m);
          break;
        }
        case 'renamecards': {
          const n = Number(value);
          if (!Number.isFinite(n) || n < 0) throw new Error('改名卡数量必须 >= 0');
          await CloudDB._updateUser(u.id, { rename_cards: n });
          break;
        }
        case 'stockcount': {
          const n = Number(value);
          if (!Number.isFinite(n) || n < 0) throw new Error('持股数必须 >= 0');
          await CloudDB._updateUser(u.id, { stock_count: n });
          break;
        }
        default:
          throw new Error('未知字段：' + field + '。输入 help setuser 查看可用字段');
      }
      termPrint('✓ 已修改「' + u.username + '」的 ' + field + ' = ' + value, 'ok');
      if (typeof refreshAll === 'function') await refreshAll();
    },
  },

  ban: {
    usage: 'ban <ID|用户名>',
    desc: '封禁用户（无法登录）',
    example: 'ban 小付',
    run: async (args) => {
      if (!args.length) throw new Error('用法：ban <ID|用户名>');
      const u = await termResolveUser(args.join(' '));
      if (!u) return;
      await CloudDB.banUser(u.id);
      termPrint('✓ 已封禁「' + u.username + '」', 'ok');
      if (typeof refreshAll === 'function') await refreshAll();
    },
  },

  unban: {
    usage: 'unban <ID|用户名>',
    desc: '解封用户（同时解除禁言）',
    example: 'unban 小付',
    run: async (args) => {
      if (!args.length) throw new Error('用法：unban <ID|用户名>');
      const u = await termResolveUser(args.join(' '));
      if (!u) return;
      await CloudDB.unbanUser(u.id);
      termPrint('✓ 已解封「' + u.username + '」', 'ok');
      if (typeof refreshAll === 'function') await refreshAll();
    },
  },

  mute: {
    usage: 'mute <ID|用户名> <分钟>',
    desc: '禁言指定分钟数（0 解除）',
    example: 'mute 小付 30',
    run: async (args) => {
      if (args.length < 2) throw new Error('用法：mute <ID|用户名> <分钟>');
      const ref = args.slice(0, -1).join(' ');
      const m = Number(args[args.length - 1]);
      if (!Number.isFinite(m) || m < 0) throw new Error('分钟数必须 >= 0');
      const u = await termResolveUser(ref);
      if (!u) return;
      if (m === 0) await CloudDB._updateUser(u.id, { mute_until: null });
      else await CloudDB.muteUser(u.id, m);
      termPrint('✓ ' + (m === 0 ? '已解除「' + u.username + '」的禁言' : '已禁言「' + u.username + '」' + m + ' 分钟'), 'ok');
      if (typeof refreshAll === 'function') await refreshAll();
    },
  },

  role: {
    usage: 'role <ID|用户名> <身份>',
    desc: '修改身份：user/developer/admin/super_admin',
    example: 'role 小付 admin',
    run: async (args) => {
      if (args.length < 2) throw new Error('用法：role <ID|用户名> <身份>');
      const ref = args.slice(0, -1).join(' ');
      const r = args[args.length - 1].toLowerCase();
      if (!USER_ROLES[r]) throw new Error('未知身份：' + r);
      const u = await termResolveUser(ref);
      if (!u) return;
      await CloudDB.setUserRole(u.id, r);
      termPrint('✓ 已把「' + u.username + '」设为 ' + USER_ROLES[r].name, 'ok');
      if (typeof refreshAll === 'function') await refreshAll();
    },
  },

  deluser: {
    usage: 'deluser <ID|用户名> --force',
    desc: '永久删除用户及其全部消息（不可恢复，需 --force）',
    example: 'deluser 测试号 --force',
    run: async (args) => {
      if (!args.length) throw new Error('用法：deluser <ID|用户名> --force');
      const ref = args.find(a => a !== '--force');
      if (!termConfirm(args, 'deluser ' + ref + ' --force 将永久删除用户及全部消息')) return;
      const u = await termResolveUser(ref);
      if (!u) return;
      await CloudDB.deleteUserPermanently(u.id);
      termPrint('✓ 已永久删除「' + u.username + '」及其全部消息', 'ok');
      if (typeof refreshAll === 'function') await refreshAll();
    },
  },

  say: {
    usage: 'say <内容>',
    desc: '以管理员身份发消息到总群（最常用）',
    example: 'say 大家好，维护一下',
    run: async (args) => {
      if (!args.length) throw new Error('用法：say <内容>');
      await CloudDB.addMessage('all', currentUser, args.join(' '));
      termPrint('✓ 已发送到总群：' + args.join(' '), 'ok');
    },
  },

  send: {
    usage: 'send <聊天ID> <内容>',
    desc: '发消息到指定聊天。ID 格式：all / pm_xxx_yyy / grp_xxx',
    example: 'send all 公告：今晚维护',
    run: async (args) => {
      if (args.length < 2) throw new Error('用法：send <聊天ID> <内容>');
      const chatId = args[0];
      const content = args.slice(1).join(' ');
      await CloudDB.addMessage(chatId, currentUser, content);
      termPrint('✓ 已发送到 ' + chatId + '：' + content, 'ok');
    },
  },

  msgs: {
    usage: 'msgs [聊天ID] [条数]',
    desc: '查看指定聊天的消息，默认总群最近 10 条',
    example: 'msgs all 20',
    run: async (args) => {
      let chatId = 'all', limit = 10;
      if (args.length >= 1 && !/^\d+$/.test(args[0])) chatId = args[0];
      if (args.length >= 2 && /^\d+$/.test(args[args.length - 1])) limit = Math.min(100, Number(args[args.length - 1]));
      else if (args.length === 1 && /^\d+$/.test(args[0])) limit = Math.min(100, Number(args[0]));
      const msgs = await CloudDB.getMessages(chatId, limit);
      if (!msgs.length) { termPrint('（' + chatId + ' 暂无消息）', 'dim'); return; }
      termPrint(chatId + ' 最近 ' + msgs.length + ' 条：', 'info');
      msgs.forEach(m => {
        const t = m.timestamp ? formatTime(m.timestamp) : '—';
        const text = m.type === 'image' ? '[图片]' : m.type === 'video' ? '[视频]'
          : m.type === 'bilibili' ? '[B站视频]' : m.content;
        termPrintHTML('<span class="term-dim">' + escapeHtml(t) + '</span> <span class="term-name">' +
          escapeHtml(m.senderName || '?') + '</span>: ' + escapeHtml(String(text).slice(0, 120)) +
          ' <span class="term-dim">[' + escapeHtml(m.id) + ']</span>');
      });
    },
  },

  delmsg: {
    usage: 'delmsg <消息ID>',
    desc: '按消息 ID 删除一条消息',
    example: 'delmsg 9f3c...',
    run: async (args) => {
      if (!args.length) throw new Error('用法：delmsg <消息ID>');
      const id = args[0];
      await CloudDB.deleteMessage(id);
      termPrint('✓ 已删除消息 ' + id, 'ok');
    },
  },

  recall: {
    usage: 'recall <消息ID>',
    desc: '撤回一条消息（改为系统提示）',
    example: 'recall 9f3c...',
    run: async (args) => {
      if (!args.length) throw new Error('用法：recall <消息ID>');
      await CloudDB.recallMessage(args[0], currentUser);
      termPrint('✓ 已撤回消息 ' + args[0], 'ok');
    },
  },

  clearmsgs: {
    usage: 'clearmsgs --force',
    desc: '清空全站全部聊天记录（不可恢复，需 --force）',
    run: async (args) => {
      if (!termConfirm(args, 'clearmsgs --force 将清空全站所有聊天记录')) return;
      await CloudDB.deleteAllMessages();
      termPrint('✓ 已清空全部聊天记录', 'ok');
      if (typeof refreshAll === 'function') await refreshAll();
    },
  },

  reqs: {
    usage: 'reqs',
    desc: '列出待审批的注册申请',
    run: async () => {
      const list = await CloudDB.getRegisterRequests();
      const pending = list.filter(r => r.status === 'pending');
      if (!pending.length) { termPrint('（暂无待审批申请）', 'dim'); return; }
      termPrint('待审批 ' + pending.length + ' 条：', 'info');
      termColumns(pending.map(r => [r.id, r.username, r.createdAt ? formatTime(r.createdAt) : '—']));
    },
  },

  approve: {
    usage: 'approve <申请ID|用户名>',
    desc: '批准注册申请（创建账号 + 20 金币）',
    example: 'approve 小明',
    run: async (args) => {
      if (!args.length) throw new Error('用法：approve <申请ID|用户名>');
      const found = await termResolveRequest(args.join(' '));
      for (const r of found) {
        const res = await CloudDB.approveRegister(r.id);
        termPrint(res.ok ? ('✓ 已批准「' + r.username + '」') : ('✗ 「' + r.username + '」：' + res.msg), res.ok ? 'ok' : 'err');
      }
      if (typeof refreshRegisterApprovals === 'function') await refreshRegisterApprovals();
      if (typeof refreshAll === 'function') await refreshAll();
    },
  },

  reject: {
    usage: 'reject <申请ID|用户名>',
    desc: '拒绝注册申请（不创建账号）',
    example: 'reject 小明',
    run: async (args) => {
      if (!args.length) throw new Error('用法：reject <申请ID|用户名>');
      const found = await termResolveRequest(args.join(' '));
      for (const r of found) {
        await CloudDB.rejectRegister(r.id);
        termPrint('✓ 已拒绝「' + r.username + '」', 'ok');
      }
      if (typeof refreshRegisterApprovals === 'function') await refreshRegisterApprovals();
    },
  },

  memorials: {
    usage: 'memorials',
    desc: '列出留念册投稿（含待审核）',
    run: async () => {
      const list = await CloudDB.getMemorials();
      if (!list.length) { termPrint('（暂无留念投稿）', 'dim'); return; }
      const statusText = s => s === 'approved' ? '已通过' : s === 'rejected' ? '未通过' : '待审核';
      termColumns(list.sort((a, b) => b.createdAt - a.createdAt).map(m => [
        m.id, m.authorName || '某同学', statusText(m.status),
        (m.content || (m.imageUrl ? '[图片]' : '')).slice(0, 30),
      ]));
    },
  },

  memorial: {
    usage: 'memorial <ID> approve|reject|del',
    desc: '审核或删除留念册投稿',
    example: 'memorial mm_xxx approve',
    run: async (args) => {
      if (args.length < 2) throw new Error('用法：memorial <ID> approve|reject|del');
      const [id, act] = args;
      if (act === 'approve' || act === 'reject') {
        await CloudDB.reviewMemorial(id, act === 'approve' ? 'approved' : 'rejected', currentUser);
        termPrint('✓ 已' + (act === 'approve' ? '通过' : '驳回') + '「' + id + '」', 'ok');
      } else if (act === 'del' || act === 'delete') {
        await CloudDB.deleteMemorial(id);
        termPrint('✓ 已删除「' + id + '」', 'ok');
      } else {
        throw new Error('未知操作：' + act + '（可用 approve / reject / del）');
      }
      if (typeof refreshMemorialApprovals === 'function') await refreshMemorialApprovals();
    },
  },

  stats: {
    usage: 'stats',
    desc: '显示用户统计（总数 / 封禁 / 禁言 / 在线）',
    run: async () => {
      const users = await CloudDB.getUsers();
      termUsers = users;
      const banned = users.filter(u => u.banned).length;
      const muted = users.filter(u => isUserMuted(u)).length;
      const online = users.filter(u => !u.banned && isUserOnline(u)).length;
      termColumns([
        ['总用户', String(users.length)],
        ['已封禁', String(banned)],
        ['禁言中', String(muted)],
        ['在线', String(online)],
      ]);
    },
  },

  frames: {
    usage: 'frames',
    desc: '列出所有头像框（含内置）及自定义消息框，显示当前价格',
    run: async () => {
      const [list, prices] = await Promise.all([CloudDB.getCustomFrames(), CloudDB.getFramePrices()]);
      const builtin = FRAME_ITEMS.map(f => ({ id: f.id, name: f.name, type: 'avatar', style: 'solid', limited: !!f.limited }));
      const all = builtin.concat(list);
      if (!all.length) { termPrint('（暂无上架的框）', 'dim'); return; }
      const priceOf = (f) => f.limited ? '任务限定'
        : (f.type === 'bubble' ? '—'
          : (Object.prototype.hasOwnProperty.call(prices, f.id) ? prices[f.id] : FRAME_PRICE));
      termColumns([['ID', '名称', '类型', '样式', '价格']]);
      termColumns(all.map(f => [f.id, f.name, f.type === 'bubble' ? '消息框' : '头像框', f.style || 'solid', String(priceOf(f))]));
    },
  },

  frameprice: {
    usage: 'frameprice [id 价格]',
    desc: '设置头像框价格（-1 不可购买，0 免费）；不带参数列出当前价格',
    example: 'frameprice gold 50  /  frameprice gold -1  /  frameprice',
    run: async (args) => {
      const [prices, customs] = await Promise.all([CloudDB.getFramePrices(), CloudDB.getCustomFrames()]);
      const builtin = FRAME_ITEMS.filter(f => !f.limited).map(f => ({ id: f.id, name: f.name, type: 'avatar' }));
      const all = builtin.concat(customs);
      const priceOf = (id) => Object.prototype.hasOwnProperty.call(prices, id) ? prices[id] : FRAME_PRICE;
      if (!args.length) {
        termColumns([['ID', '名称', '价格']]);
        termColumns(all.filter(f => f.type !== 'bubble').map(f => [f.id, f.name, String(priceOf(f))]));
        return;
      }
      if (args.length < 2) {
        termPrint('用法：frameprice <id> <价格>（-1=不可购买，0=免费）', 'err');
        return;
      }
      const id = args[0];
      const item = all.find(f => f.id === id && f.type !== 'bubble');
      if (!item) { termPrint('找不到头像框：' + id, 'err'); return; }
      const p = Number(args[1]);
      const res = await CloudDB.setFramePrice(id, p);
      if (!res.ok) { termPrint(res.msg, 'err'); return; }
      termPrint('已将「' + item.name + '」价格设为 ' + (p === -1 ? '-1（不可购买）' : p + ' 金币'), 'ok');
    },
  },

  key: {
    usage: 'key',
    desc: '显示当前管理员密钥（注意不要外泄）',
    run: async () => {
      const k = await CloudDB.getAdminKey();
      termPrint('当前管理员密钥：' + k, 'warn');
    },
  },
};
