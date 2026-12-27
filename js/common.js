/**
 * ============================================
 * common.js - 公共工具模块
 * ============================================
 *
 * 注意：数据层的职责已经移交给 cloud.js（自建后端，兼容 Supabase REST 风格）。
 * 这个文件只保留各页面共用的工具函数和常量（身份配色、富文本/Markdown 安全解析、
 * 站内/外站链接属性、Toast 提示等）。
 *
 * 登录状态（当前用户）存在 sessionStorage，属于本浏览器私有；
 * 用户、消息、管理员密钥等共享数据全部存云端，所有设备互通。
 */

// ====== 头像颜色池 ======
// 注意：起头像方块颜色改由「身份」决定（见下方 USER_ROLES），
// 这个颜色池只保留给历史数据兜底用。
const AVATAR_COLORS = [
  '#07c160', '#10aeff', '#fa5151', '#ff976a',
  '#6236ff', '#fe9d2c', '#1aad19', '#c9a063',
  '#576b95', '#e6a23c', '#9b59b6', '#3498db',
];

// ====== 用户等级（身份）制度 ======
// role 取值：user（普通用户）/ developer（开发者）/ admin（管理员）/ super_admin（大管理）
// block：头像方块颜色；nameColor：名字文字颜色（空字符串 = 默认黑色）
const USER_ROLES = {
  user:        { name: '普通用户', block: '#009dff', nameColor: '' },
  developer:   { name: '开发者',   block: '#fa5151', nameColor: '#fa5151' },
  admin:       { name: '管理员',   block: '#ff976a', nameColor: '#ff7a1a' },
  super_admin: { name: '大管理',   block: 'linear-gradient(135deg, #f6d365, #e6a23c)', nameColor: '#d48806' },
};

// 管理页表格排序用：身份越高越靠前
const ROLE_RANK = { super_admin: 0, admin: 1, developer: 2, user: 3 };

/** 取用户的身份信息（role 不合法时按普通用户处理） */
function getRoleInfo(user) {
  return USER_ROLES[user && user.role] || USER_ROLES.user;
}

/** 用户头像方块颜色（按身份） */
function roleAvatarColor(user) {
  return getRoleInfo(user).block;
}

/** 用户名字颜色（按身份，普通用户返回空字符串 = 默认色） */
function roleNameColor(user) {
  return getRoleInfo(user).nameColor;
}

/** 身份中文名 */
function roleName(user) {
  return getRoleInfo(user).name;
}

/** 身份排序值（数字越小身份越高，未知身份按普通用户） */
function roleRank(user) {
  const r = ROLE_RANK[user && user.role];
  return r !== undefined ? r : ROLE_RANK.user;
}

/**
 * 把 #RRGGBB 转成带透明度的 rgba() 字符串（自定义框用）。
 * @param {string} hex - 如 '#ff6699'
 * @param {number} alpha - 透明度 0~1
 * @returns {string} 如 'rgba(255,102,153,0.6)'；格式非法时返回 'rgba(0,0,0,alpha)'
 */
function hexToRgba(hex, alpha) {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(String(hex || '').trim());
  if (!m) return 'rgba(0,0,0,' + alpha + ')';
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
}

// ====== 自定义框多色/光效 ======
// 管理员上架自定义框时，头像框可指定「彩虹多色」或「修仙光效」，
// 颜色以 colors 数组存。这里提供动态生成描边和光效循环动画的工具。

/** 已注入的光效动画 key（按颜色组合去重，避免同一配色反复注入 keyframes） */
const _glowAnimationsInjected = new Set();

/** 简单字符串 hash，用于生成稳定的动画名 */
function _hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) & 0x7fffffff;
  return h.toString(36);
}

/**
 * 把颜色数组转成多层同心描边的 box-shadow 值。
 * 例：['#f00','#0f0'] → "0 0 0 3px #f00, 0 0 0 6px #0f0"
 * @param {string[]} colors - 颜色数组（至少 1 个）
 * @param {number} gap - 每层描边间距（像素，默认 3）
 */
function frameRingShadow(colors, gap = 3) {
  return colors.map((c, i) => `0 0 0 ${gap + i * gap}px ${c}`).join(', ');
}

/**
 * 确保修仙框「光效循环」动画已注入，返回动画名。
 * 光晕（drop-shadow）颜色在 colors 之间循环，形成仙气流转的效果。
 * @param {string[]} colors - 循环的颜色数组
 * @returns {string} keyframes 动画名
 */
function ensureGlowAnimation(colors) {
  const key = colors.join('|');
  const name = 'glow-' + _hashStr(key);
  if (_glowAnimationsInjected.has(key)) return name;
  const n = colors.length;
  const frames = [];
  for (let i = 0; i < n; i++) {
    const pct = (i / n * 100).toFixed(2);
    const c = colors[i];
    frames.push(
      pct + '%{filter:drop-shadow(0 0 2px ' + hexToRgba(c, 0.6) + ') drop-shadow(0 0 12px ' + hexToRgba(c, 0.4) + ');}'
    );
  }
  // 闭环：100% 回到第一个颜色，动画才能平滑循环
  frames.push('100%{filter:drop-shadow(0 0 2px ' + hexToRgba(colors[0], 0.6) + ') drop-shadow(0 0 12px ' + hexToRgba(colors[0], 0.4) + ');}');
  const style = document.createElement('style');
  style.textContent = '@keyframes ' + name + '{' + frames.join('') + '}';
  document.head.appendChild(style);
  _glowAnimationsInjected.add(key);
  return name;
}

/**
 * 自定义框的 7 种样式定义。头像框和消息气泡共用同一套：
 *   solid   单色      —— 静态单色描边 + 光晕
 *   rainbow 彩虹多色  —— 多色同心描边（静态）
 *   xiuxian 修仙光效  —— 双色描边 + 光晕颜色循环（慢）
 *   aurora  极光流动  —— 多色同心描边 + 光晕颜色循环（快）
 *   neon    霓虹闪烁  —— 单色描边 + 明暗闪烁
 *   fire    烈焰燃烧  —— 暖色描边 + 呼吸光晕
 *   pulse   心跳脉冲  —— 单色描边 + 周期性放大缩小光晕
 * 每种样式产出 { cls, style }：cls 挂到元素上，style 是注入的 CSS 变量。
 * 头像用 .avatar-frame-wrap 包裹，气泡直接用 .custom-bubble，二者读同一批变量。
 */
const FRAME_STYLES = {
  solid:   { name: '单色' },
  rainbow: { name: '彩虹多色' },
  xiuxian: { name: '修仙光效' },
  aurora:  { name: '极光流动' },
  neon:    { name: '霓虹闪烁' },
  fire:    { name: '烈焰燃烧' },
  pulse:   { name: '心跳脉冲' },
};

/** 判断某样式是否需要管理员配置多色数组（solid/neon/fire/pulse 用单色即可） */
function frameStyleNeedsColors(style) {
  return style === 'rainbow' || style === 'xiuxian' || style === 'aurora';
}

/**
 * 解析自定义框配置 → { cls, style }，头像和气泡共用。
 * @param {{style?:string, color:string, colors?:string[]}} custom
 * @returns {{cls:string, style:string}}
 */
function frameStyleSpec(custom) {
  const c = custom || {};
  const color = c.color || '#e6a23c';
  const style = FRAME_STYLES[c.style] ? c.style : 'solid';
  const colors = (Array.isArray(c.colors) && c.colors.length >= 2)
    ? c.colors : [color, color];
  const glow = hexToRgba(color, 0.6);

  if (style === 'rainbow') {
    return {
      cls: 'cfx-rainbow',
      style: '--cfx-ring:' + frameRingShadow(colors) + ';--cfx-pad:' + (3 * colors.length + 4) + 'px;',
    };
  }
  if (style === 'xiuxian' || style === 'aurora') {
    // 修仙双色描边；极光用全部颜色的同心描边
    const ringColors = style === 'aurora' ? colors : colors.slice(0, 2);
    const dur = style === 'aurora'
      ? Math.max(1.4, colors.length * 0.45) + 's'
      : Math.max(2, colors.length * 0.8) + 's';
    return {
      cls: 'cfx-glow',
      style: '--cfx-ring:' + frameRingShadow(ringColors) +
        ';--cfx-anim:' + ensureGlowAnimation(colors) + ';--cfx-dur:' + dur +
        ';--cfx-pad:' + (3 * ringColors.length + 4) + 'px;',
    };
  }
  if (style === 'neon') {
    return {
      cls: 'cfx-neon',
      style: '--cfx-color:' + color + ';--cfx-glow:' + hexToRgba(color, 0.75) + ';',
    };
  }
  if (style === 'fire') {
    return {
      cls: 'cfx-fire',
      style: '--cfx-color:' + color + ';--cfx-glow:' + hexToRgba(color, 0.7) + ';',
    };
  }
  if (style === 'pulse') {
    return {
      cls: 'cfx-pulse',
      style: '--cfx-color:' + color + ';--cfx-glow:' + glow + ';',
    };
  }
  // solid 单色（默认）
  return {
    cls: 'cfx-solid',
    style: '--cfx-color:' + color + ';--cfx-glow:' + glow + ';',
  };
}

/**
 * 生成自定义头像框的包裹 HTML。
 * @param {string} inner  - 头像内容 HTML（img 或色块 div）
 * @param {{style:string, color:string, colors?:string[]}} custom - 自定义框对象
 * @returns {string} 包裹后的头像 HTML
 */
function customFrameWrap(inner, custom) {
  if (!custom) return inner;
  const spec = frameStyleSpec(custom);
  return `<span class="avatar-frame-wrap ${spec.cls}" style="${spec.style}">${inner}</span>`;
}

// ====== 在线状态 ======
// 心跳每 10 秒发一次（跟轮询一起），阈值设 35 秒（约 3.5 个周期）：
// 页面切到后台会停心跳，约 35 秒后别人看到自己变离线。
const ONLINE_THRESHOLD_MS = 35 * 1000;

/** 判断用户是否在线：有近期心跳就算在线 */
function isUserOnline(user) {
  return !!(user && user.lastSeenAt && Date.now() - user.lastSeenAt < ONLINE_THRESHOLD_MS);
}

// ====== HTML 转义 ======

/**
 * HTML 转义，防止 XSS（原先在 chat.js / admin.js 各有一份，统一放这里）
 */
function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ====== @ 语法富文本（简化版） ======
// 规则：
//   @用户名       关联用户（用户名必须与现有用户完全一致，对方会看到红点）
//   @文字         加粗文字（从 @ 开始到空格/换行为止，@ 本身也会显示并加粗）
//   @@           表示字面的 @ 字符（转义用，比如想打一个纯 @ 不触发功能）
//   单独的 @（@ 后面直接是空格/换行/结尾）按原文显示。
//
// 历史变化：早期版本用的是 @+用户名 / @+文字 / @=（字面@），
// 后来把前缀的 + 去掉，直接 @ 就行，转义符也顺手从 @= 改成 @@。

// ====== 链接识别 ======
// http:// 或 https:// 开头的一段识别为链接，渲染成可点击的 <a>。
// 只认 http(s)，不认 javascript: 之类的危险协议，防止 XSS。
// URL 的边界：空格、换行、以及所有非 ASCII 字符（中文、中文标点都算 URL 结束，
// 这样 "https://baidu.com，快看" 里逗号后面的字不会被吞进链接）。
/** 判断字符能不能出现在 URL 里（可见 ASCII 才算） */
function _isUrlChar(ch) {
  const c = ch.codePointAt(0);
  return c > 32 && c < 127;
}

/** 判断 text 从位置 i 开始是不是 http:// 或 https:// */
function _isUrlStart(text, i) {
  const head = text.slice(i, i + 8).toLowerCase();
  return head.startsWith('http://') || head.startsWith('https://');
}

/** 单个字符的 HTML 转义（富文本解析内部用） */
function _escapeRichChar(ch) {
  switch (ch) {
    case '&': return '&amp;';
    case '<': return '&lt;';
    case '>': return '&gt;';
    case '"': return '&quot;';
    case "'": return '&#39;';
    default: return ch;
  }
}

/** 字符串整体转义（逐字符，富文本解析内部用；用数组暂存再 join，比字符串拼接快） */
/**
 * 生成链接的 target/rel 属性：
 * - 站内同源链接：当前标签打开。登录态存在 sessionStorage，用 noopener 新标签打开会丢登录态，
 *   导致群聊邀请链接 ?invite=... 被踢回登录页。
 * - 外站链接：新标签 + noopener noreferrer，防止 opener 被篡改。
 */
function _linkTargetAttrs(url) {
  try {
    const u = new URL(url, window.location.href);
    if (u.origin === window.location.origin) return '';
  } catch (e) { /* 非法 URL 按外站处理 */ }
  return ' target="_blank" rel="noopener noreferrer"';
}

function _escapeRichText(str) {
  const out = [];
  for (const c of String(str)) out.push(_escapeRichChar(c));
  return out.join('');
}

/**
 * 把消息原文解析成 HTML（处理 @用户名 / @文字 / @@ / 链接）
 * 性能：users 传 Set（用户名集合）时直接用，传数组时现场转 Set；
 * 渲染整页消息时复用同一个 Set，避免每条消息都重建一遍。
 * @param {string} text  - 消息原文
 * @param {Array|Set} users - 用户列表数组或用户名 Set
 * @returns {string} 可直接插入 DOM 的 HTML
 */
function parseRichContent(text, users) {
  const names = users instanceof Set ? users : new Set((users || []).map(u => u.username));
  text = String(text || '');
  let html = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    // 换行：普通消息 Shift+Enter 换行要保留（HTML 默认把 \n 折叠成空格，必须显式转 <br>）
    if (ch === '\r' || ch === '\n') {
      html += '<br>';
      i += (ch === '\r' && text[i + 1] === '\n') ? 2 : 1;
      continue;
    }
    // 链接：http:// 或 https:// 开头，到空格/换行/中文等非 ASCII 字符为止
    if ((ch === 'h' || ch === 'H') && _isUrlStart(text, i)) {
      let j = i;
      while (j < text.length && _isUrlChar(text[j])) j++;
      const url = text.slice(i, j);
      if (url) {
        // 只允许 http(s) 协议（_isUrlStart 已保证）；站内链接当前标签打开以保住 sessionStorage
        html += '<a href="' + _escapeRichText(url) + '"' + _linkTargetAttrs(url) +
                ' class="msg-link">' + _escapeRichText(url) + '</a>';
        i = j;
        continue;
      }
    }
    if (ch === '@') {
      // @@ → 字面 @（转义）
      if (text[i + 1] === '@') { html += '@'; i += 2; continue; }
      // @用户名 / @文字：@ 后到空格或换行的一整段
      const next = text[i + 1];
      if (next && next !== ' ' && next !== '\n') {
        let j = i + 1;
        while (j < text.length && text[j] !== ' ' && text[j] !== '\n') j++;
        const word = text.slice(i + 1, j);
        if (word) {
          if (word === '所有人' || word === '全体成员' || word === '全体') {
            // @所有人：广播高亮（金色，区别于普通 @）
            html += '<span class="mention-all">@' + _escapeRichText(word) + '</span>';
          } else if (names.has(word)) {
            // 命中用户名：关联高亮（@ 保留，让人看到在 @ 谁）
            html += '<span class="mention">@' + _escapeRichText(word) + '</span>';
          } else {
            // 不是用户名：加粗文字本身（@ 不显示，跟原 @+文字 行为一致）
            html += '<b>' + _escapeRichText(word) + '</b>';
          }
          i = j;
          continue;
        }
      }
      // 单独的 @（后面是空格/换行/结尾）按原文输出
      html += _escapeRichChar(ch);
      i += 1;
      continue;
    }
    // # 语法：#用户名 = 定向悄悄话（只有发送者、目标用户、管理员可见）
    if (ch === '#') {
      // ## → 字面 #（转义）
      if (text[i + 1] === '#') { html += '#'; i += 2; continue; }
      const nextHash = text[i + 1];
      if (nextHash && nextHash !== ' ' && nextHash !== '\n') {
        let j = i + 1;
        while (j < text.length && text[j] !== ' ' && text[j] !== '\n' && text[j] !== '#') j++;
        const word = text.slice(i + 1, j);
        if (word && names.has(word)) {
          // 命中用户名：高亮成「悄悄话」样式（# 保留）
          html += '<span class="whisper">#' + _escapeRichText(word) + '</span>';
          i = j;
          continue;
        }
      }
      // 非用户名 / 单独 #：按原文输出
      html += _escapeRichChar(ch);
      i += 1;
      continue;
    }
    html += _escapeRichChar(ch);
    i += 1;
  }
  return html;
}

/**
 * Markdown 行内解析：把 markdown 标记先转成「占位符」保护起来，
 * 剩下的纯文本交给 parseRichContent 处理 @用户名 / #悄悄话 / 自动链接，
 * 最后把占位符还原成 HTML。这样既支持 markdown 又不破坏聊天原有语法。
 * 所有用户输入都经过 _escapeRichText 转义，杜绝 XSS。
 */
function _mdInline(text, names) {
  const tokens = [];
  const stash = (html) => { tokens.push(html); return '\x01' + (tokens.length - 1) + '\x02'; };

  // 行内代码（最高优先级，内部不再解析 markdown）
  text = text.replace(/`([^`\n]+)`/g, (_, c) =>
    stash('<code class="md-code-inline">' + _escapeRichText(c) + '</code>'));
  // 图片 ![说明](http(s)://...)
  text = text.replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, (_, alt, url) =>
    stash('<img class="chat-image md-img" src="' + _escapeRichText(url) +
          '" alt="' + _escapeRichText(alt) + '" loading="lazy" data-img-src="' + _escapeRichText(url) + '">'));
  // 链接 [文字](http(s)://...)
  text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) =>
    stash('<a href="' + _escapeRichText(url) + '"' + _linkTargetAttrs(url) + ' class="msg-link">' +
          _escapeRichText(label) + '</a>'));
  // 粗体 **x** / __x__
  text = text.replace(/(\*\*|__)([^*\n_]+)\1/g, (_, _mark, c) =>
    stash('<strong>' + _escapeRichText(c) + '</strong>'));
  // 删除线 ~~x~~
  text = text.replace(/~~([^~\n]+)~~/g, (_, c) =>
    stash('<del>' + _escapeRichText(c) + '</del>'));
  // 斜体 *x* / _x_（用边界断言避开粗体残留和下划线用户名）
  text = text.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, (_, pre, c) =>
    pre + stash('<em>' + _escapeRichText(c) + '</em>'));
  text = text.replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, (_, pre, c) =>
    pre + stash('<em>' + _escapeRichText(c) + '</em>'));

  // 纯文本部分复用原有富文本解析（@ / # / 自动链接）
  let html = parseRichContent(text, names);
  // 还原受保护的 HTML 片段
  return html.replace(/\x01(\d+)\x02/g, (_, i) => tokens[Number(i)] || '');
}

/**
 * 轻量 Markdown 渲染（聊天专用子集，安全版）
 * 支持：# 标题、**粗体**、*斜体*、~~删除线~~、`行内代码`、```代码块```、
 *       > 引用、- / * / + 无序列表、1. 有序列表、--- 分割线、
 *       [文字](url)、![图片](url)、自动 @ / #悄悄话 / 网址。
 * @param {string} text  - Markdown 原文
 * @param {Array|Set} users - 用户列表或用户名 Set
 * @returns {string} 可直接插入 DOM 的 HTML
 */
function parseMarkdown(text, users) {
  const names = users instanceof Set ? users : new Set((users || []).map(u => u.username));
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let inCode = false, codeLang = '', codeBuf = [];
  let listType = null;
  let paraLines = []; // 连续的普通行攒成一段，用 <br> 换行（比每行一个 p 更紧凑）
  const flushPara = () => {
    if (paraLines.length) {
      out.push('<p class="md-p">' + paraLines.map(l => _mdInline(l, names)).join('<br>') + '</p>');
      paraLines = [];
    }
  };
  const closeList = () => {
    flushPara();
    if (listType) { out.push('</' + listType + '>'); listType = null; }
  };

  for (const line of lines) {
    // 代码块围栏 ```
    if (/^\s*```/.test(line)) {
      if (!inCode) {
        closeList();
        inCode = true;
        codeLang = line.trim().slice(3).trim();
        codeBuf = [];
      } else {
        out.push('<pre class="md-code">' +
          (codeLang ? '<span class="md-code-lang">' + _escapeRichText(codeLang) + '</span>' : '') +
          '<code>' + _escapeRichText(codeBuf.join('\n')) + '</code></pre>');
        inCode = false; codeBuf = []; codeLang = '';
      }
      continue;
    }
    if (inCode) { codeBuf.push(line); continue; }

    // 空行
    if (!line.trim()) { closeList(); continue; }

    // 分割线 --- / *** / ___
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      closeList(); out.push('<hr class="md-hr">'); continue;
    }

    // 标题 # ~ ######
    const h = line.match(/^\s*(#{1,6})\s+(.+)$/);
    if (h) {
      closeList();
      const lv = Math.min(h[1].length, 6);
      out.push('<h' + lv + ' class="md-h">' + _mdInline(h[2], names) + '</h' + lv + '>');
      continue;
    }

    // 引用 > xxx
    const q = line.match(/^\s*>\s?(.*)$/);
    if (q) {
      closeList();
      out.push('<blockquote class="md-quote">' + _mdInline(q[1], names) + '</blockquote>');
      continue;
    }

    // 无序列表 - / * / +
    const ul = line.match(/^\s*[-*+]\s+(.+)$/);
    if (ul) {
      if (listType !== 'ul') { closeList(); out.push('<ul class="md-list">'); listType = 'ul'; }
      out.push('<li>' + _mdInline(ul[1], names) + '</li>');
      continue;
    }

    // 有序列表 1. / 2)
    const ol = line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (ol) {
      if (listType !== 'ol') { closeList(); out.push('<ol class="md-list">'); listType = 'ol'; }
      out.push('<li>' + _mdInline(ol[1], names) + '</li>');
      continue;
    }

    // 普通行：攒到同段，连续行之间用 <br> 换行（更贴合聊天习惯）
    // 若前面是列表，先闭合列表，否则这段会被塞进 <ul> 里
    if (listType) closeList();
    paraLines.push(line);
  }

  // 收尾：把最后一段、未闭合的代码块和列表都 flush 掉
  flushPara();
  if (inCode) {
    out.push('<pre class="md-code"><code>' + _escapeRichText(codeBuf.join('\n')) + '</code></pre>');
  }
  closeList();
  return out.join('');
}

/**
 * 提取内容里被关联（@用户名）的用户名列表
 * @param {string} text      - 消息原文
 * @param {Array}  usernames - 有效用户名数组
 * @returns {Array} 被关联到的用户名（去重）
 */
function extractMentions(text, usernames) {
  const found = [];
  if (!text) return found;
  // @ 后面到空格/换行的一整段，再由 usernames 过滤
  const re = /@([^ \n]+)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (usernames.includes(m[1]) && !found.includes(m[1])) {
      found.push(m[1]);
    }
  }
  return found;
}

/**
 * 判断消息里是否包含「@所有人」广播（@所有人 / @全体成员 / @全体）
 * @param {string} text - 消息原文
 * @returns {boolean}
 */
function hasMentionAll(text) {
  if (!text) return false;
  return /@(所有人|全体成员|全体)(?=[ \n]|$)/.test(text);
}

/**
 * 解析「用户名%金币数量」转账格式
 * 例如：小明%10 → { username: '小明', amount: 10 }
 * @param {string} text - 消息原文（已 trim）
 * @returns {{username:string, amount:number}|null} 匹配到返回对象，否则 null
 */
function parseGiftTransfer(text) {
  if (!text) return null;
  const m = text.match(/^([^%\s]+)%(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const username = m[1];
  const amount = parseFloat(m[2]);
  if (!username || isNaN(amount) || amount <= 0) return null;
  return { username, amount };
}

// ====== 工具函数 ======

/**
 * 格式化时间戳
 * @param {number} ts — 时间戳
 * @returns {string} — "HH:MM" 或 "昨天 HH:MM" 或 "MM-DD HH:MM"
 */
function formatTime(ts) {
  const date = new Date(ts);
  const now = new Date();
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const timeStr = `${hh}:${mm}`;

  // 今天
  if (date.toDateString() === now.toDateString()) return timeStr;

  // 昨天
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${timeStr}`;

  // 更早
  const M = String(date.getMonth() + 1).padStart(2, '0');
  const D = String(date.getDate()).padStart(2, '0');
  return `${M}-${D} ${timeStr}`;
}

/**
 * Toast 提示
 * @param {string} text — 提示文字
 * @param {number} duration — 显示毫秒数
 */
function showToast(text, duration = 2200) {
  // 移除已有的 toast
  let toast = document.querySelector('.toast');
  if (toast) toast.remove();

  toast = document.createElement('div');
  toast.className = 'toast';
  toast.textContent = text;
  document.body.appendChild(toast);

  // 触发动画
  requestAnimationFrame(() => toast.classList.add('show'));

  setTimeout(() => {
    toast.classList.remove('show');
    setTimeout(() => toast.remove(), 300);
  }, duration);
}

/**
 * 获取 URL 查询参数
 * @param {string} key
 * @returns {string|null}
 */
function getQueryParam(key) {
  const params = new URLSearchParams(window.location.search);
  return params.get(key);
}

/**
 * 字节数转可读文件大小（chat.js 文件 Tab 也用到，统一放这）
 */
function formatFileSize(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1024 / 1024).toFixed(2) + ' MB';
}

/**
 * 金币格式化：整数显示整数，有小数显示一位小数（如 12、13.4）
 */
function formatCoins(n) {
  const v = (typeof n === 'number') ? n : 0;
  return (Math.round(v * 10) / 10).toString();
}
