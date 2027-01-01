/**
 * ============================================
 * cloud.js - 自建后端数据层（兼容 Supabase REST 风格）
 * ============================================
 *
 * 后端 = 阿里云 Ubuntu + PostgreSQL 16 + PostgREST 16 + storage-server.js + api-server.js。
 * 只用浏览器自带的 fetch，不依赖任何 SDK；所有设备访问同一份云端数据。
 * 接口与 Supabase 兼容（详见《自建服务器部署说明.md》）：
 *   - 读：GET /rest/v1/{table}?...（anon 角色只有 SELECT 权限）
 *   - 写：POST /api/write（带 X-Write-Key，服务端校验密钥、白名单与参数化 SQL）
 *   - 文件：/storage/v1/object/{bucket}/{path}（自建文件服务）
 *   - 业务端点：/api/login、/api/sign_in、/api/game_state、/api/claim_game、
 *     /api/redpacket_send、/api/redpacket_claim、/api/task_state、/api/claim_task、
 *     /api/update_password；签到、禁言、违禁词处罚等也在写代理内由服务端权威判定
 *
 * 认证方式：
 *   读请求带 apikey 占位（parakeet-self-hosted）；
 *   写请求额外带 X-Write-Key（见 js/config.js，前端可见，仅挡随手 curl 的陌生人）。
 *   当前站点为纯 HTTP + IP，无用户级鉴权，真正的登录态只存 sessionStorage。
 *
 * 云端主要数据表：
 *   users            id / username / password(SHA-256) / avatar / role / is_admin /
 *                    banned / mute_until / coins / bio / avatar_frame / owned_frames /
 *                    bubble_frame / owned_bubbles / stock_count / last_seen_at / created_at
 *   messages         id / chat_id / sender_id / sender_name / sender_avatar /
 *                    content / type / visible_to / created_at
 *   groups / group_members   群聊与成员关系
 *   tickets          更新建议（采纳 +10 金币）
 *   register_requests        注册审批
 *   config           键值配置（管理员密钥、头像框价格 frame_prices、股票、任务等）
 *   file_channels    文件互传 5 通道的元信息
 *
 * REST API 用法（PostgREST 风格）：
 *   查询   GET    /rest/v1/users?username=eq.张三
 *   增改删 统一经 MF.request → /api/write，不直接打 PostgREST
 */

// 默认管理员密钥（云端没有记录时使用，首次修改密钥后存入云端）
const DEFAULT_ADMIN_KEY = 'xiaobu';

// 每个聊天最多保留的消息条数：总群 500 条，私聊 100 条，更早的自动清理
function getMaxMessages(chatId) {
  return chatId === 'all' ? 500 : 100;
}

// ====== 聊天媒体配置 ======
// 图片 / 视频 / 语音音频 / 文件均限 1MB 以内；统一存 avatars 桶的子目录
const VIDEO_MAX_SIZE = 1 * 1024 * 1024;      // 单个视频 1MB 以内
const IMAGE_MAX_SIZE = 1 * 1024 * 1024;      // 单张图片 1MB 以内
const AUDIO_MAX_SIZE = 1 * 1024 * 1024;      // 单段语音/音频 1MB 以内
const FILE_MAX_SIZE = 1 * 1024 * 1024;       // 聊天文件 1MB 以内（HTML/MD 在聊天内预览）
const IMAGE_BUCKET = 'avatars';              // 图片/视频/音频/文件所在桶

// ====== 文件互传配置 ======
// 5 个通道，每个放一个文件（≤20MB），设密码保护。
// 下载后通道自动清空；3 天未领取自动清除；管理员可手动清空。
// 文件二进制存自建文件服务的 file-transfer 桶，数据库只存元信息。
const MAX_FILE_SIZE = 20 * 1024 * 1024;     // 20MB
const FILE_EXPIRE_MS = 3 * 24 * 60 * 60 * 1000; // 3 天
const FILE_BUCKET = 'file-transfer';

// ====== 头像配置 ======
const AVATAR_MAX_SIZE = 2 * 1024 * 1024;    // 头像 2MB 以内
const AVATAR_BUCKET = 'avatars';           // 头像图片存的 Storage 桶
const GROUP_ICON_MAX_SIZE = 1 * 1024 * 1024; // 群聊标志图片 1MB 以内

// ====== 金币与工单 ======
const SIGN_REWARD = 2;          // 每日签到奖励金币
const TICKET_REWARD = 10;       // 工单被采纳奖励金币
const TICKET_MAX_LEN = 400;     // 每条工单最多 400 字
const TICKET_MAX_COUNT = 100;   // 工单最多保留 100 条（超出的旧工单自动清理）

// ====== 注册审批 ======
const REGISTER_INIT_COINS = 20; // 注册审批通过后给新账号的初始金币

// ====== 金币商店 ======
const FRAME_PRICE = 20;         // 一个鹦鹉头像框的价格（金币）
const BUBBLE_PRICE = 20;        // 一个消息框（聊天气泡皮肤）的价格（金币）
const ADMIN_DAY_PRICE = 50;     // 一日管理员的价格（金币）
const RENAME_CARD_PRICE = 7;    // 一张改名卡的价格（金币）
const COOL_LOGIN_PRICE = 30;    // 炫酷登录特效的价格（金币）
const FIREWORK_LOGIN_PRICE = 50; // 烟花登录特效的价格（金币）
const COOL_LOGIN_VISIBLE_MS = 10 * 1000; // 登录事件只保留 10 秒有效，超时视为过期不再播特效

// ====== 小游戏 ======
const GAME_DAILY_LIMIT = 2;     // 每天最多玩几次（用户要求改为 2 次）
const GAME_MAX_REWARD = 10;     // 单次最多奖励金币

// ====== 股票 ======
const STOCK_INIT_PRICE = 15;    // 初始股价（首次访问时）
const STOCK_MIN = 5;           // 股价下限
const STOCK_MAX = 30;           // 股价上限
const STOCK_WAVE_STEP = 1.5;    // 每日最大波动幅度

// ====== 群聊 ======
const GROUP_MAX_PER_USER = 3;   // 每人最多创建 3 个群聊
const GROUP_MAX_MEMBERS = 20;   // 每个群最多 20 人（班级规模）
// 可购买的头像框列表（id 决定渲染样式，颜色写在 CSS 的 .avatar-frame-* 里）
const FRAME_ITEMS = [
  { id: 'gold',   name: '金框' },
  { id: 'rainbow', name: '彩虹框' },
  { id: 'flame',  name: '火焰框' },
  { id: 'ocean',  name: '海洋框' },
  { id: 'forest', name: '森林框' },
  { id: 'star',   name: '星空框' },
  { id: 'xiuxian', name: '修仙框' },
];

// 任务列表（展示文案；完成条件与奖励由服务端 api-server.js 权威判定）
// 奖励是管理员已上架的自定义头像框「新年到」（c_mxyruvinptoy，价格 -1，只能任务解锁）
const TASK_ITEMS = [
  { id: 'newyear', icon: '新', title: '新年红包', desc: '发出一个大于 20 金币的红包，并被 5 个人抢到', reward: 'c_mxyruvinptoy' },
];

// ====== 违禁词过滤 ======
// 注意：实际过滤与「自动禁言 5 分钟」由服务端 .workbuddy/deploy/api-server.js 权威执行，
// 下面的词表保留作参考/兼容；增删违禁词时请同步修改服务端 BANNED_WORDS。

// 违禁词列表（仅作参考/兼容；实际拦截与自动禁言由服务端 api-server.js 的 BANNED_WORDS 执行）
// 增删违禁词时请同时修改服务端词表，两边保持一致。
// 注意：字母词选的是正常英文里几乎不会出现的组合，避免误伤普通单词
const BANNED_WORDS = [
  // 骂人常用词
  '傻逼', '煞笔', '沙比', '傻b', '滚蛋', '去死', '你妈', '他妈', '妈的',
  '卧槽', '我操', '操你', '狗东西', '贱人', '白痴', '智障', '脑残','老冯',
  // 字母缩写
  'cnm', 'nmsl', 'wcnm', 'mdzz', 'ntm', 'tm的',
  // 数字梗（注意：纯数字容易误伤，比如"考了78分"也会被替换）
   '浮木', 'fuck','sb','gay'
  // 注意：不加 'sb'（误伤 USB）、不加 'cb'（误伤正常词）、不加 '操'（误伤"操作/操场/体操"等）
];

// 战场诗句库：早期命中违禁词时会把消息整条替换成随机一句古诗；
// 现在改为服务端直接拦截并自动禁言 5 分钟，前端不再替换，这里仅作兼容保留。
const BATTLE_POEMS = [
  '醉卧沙场君莫笑，古来征战几人回',
  '黄沙百战穿金甲，不破楼兰终不还',
  '秦时明月汉时关，万里长征人未还',
  '但使龙城飞将在，不教胡马度阴山',
  '黑云压城城欲摧，甲光向日金鳞开',
  '角声满天秋色里，塞上燕脂凝夜紫',
  '报君黄金台上意，提携玉龙为君死',
  '将军百战死，壮士十年归',
  '朔气传金柝，寒光照铁衣',
  '马作的卢飞快，弓如霹雳弦惊',
  '了却君王天下事，赢得生前身后名',
  '八百里分麾下炙，五十弦翻塞外声',
  '葡萄美酒夜光杯，欲饮琵琶马上催',
  '羌笛何须怨杨柳，春风不度玉门关',
  '由来征战地，不见有人还',
  '愿将腰下剑，直为斩楼兰',
  '一去紫台连朔漠，独留青冢向黄昏',
  '凭君莫话封侯事，一将功成万骨枯',
  '夜阑卧听风吹雨，铁马冰河入梦来',
];

/** 检查文本里是否含有违禁词（大小写不敏感）
 *  性能：小写化后的违禁词列表只算一次（模块加载时），这里不再逐词 toLowerCase */
const BANNED_WORDS_LOWER = BANNED_WORDS.map(w => w.toLowerCase());

function hasBannedWord(text) {
  const lower = String(text).toLowerCase();
  return BANNED_WORDS_LOWER.some(w => lower.includes(w));
}

/** 从诗句库里随机取一句战场诗（兼容保留，当前发送流程不调用） */
function randomBattlePoem() {
  return BATTLE_POEMS[Math.floor(Math.random() * BATTLE_POEMS.length)];
}

// ====== 配置检查 ======

/** 检查云配置是否已填写 */
function cloudConfigured() {
  return !!(CLOUD_CONFIG.SUPABASE_URL && CLOUD_CONFIG.SUPABASE_ANON_KEY);
}

/** 配置缺失时，在页面顶部显示醒目的提示条 */
function showCloudConfigError() {
  const div = document.createElement('div');
  div.style.cssText = [
    'position:fixed', 'top:0', 'left:0', 'right:0', 'z-index:9999',
    'background:#fa5151', 'color:#fff', 'padding:12px 16px',
    'font-size:14px', 'line-height:1.7', 'text-align:center',
  ].join(';');
  div.innerHTML = '云端服务尚未配置：请打开 <b>js/config.js</b>，填入 Supabase 项目地址和 anon 密钥，然后刷新页面（详见《Supabase接入指南.md》）';
  document.body.appendChild(div);
}

// ====== REST 请求封装 ======

// 项目根地址只算一次（每次请求都 replace 一遍正则太浪费）
const SUPABASE_BASE = (typeof CLOUD_CONFIG !== 'undefined' && CLOUD_CONFIG.SUPABASE_URL)
  ? CLOUD_CONFIG.SUPABASE_URL.replace(/\/+$/, '')
  : '';

// 请求头也是固定内容，只构建一次（fetch 不会修改传入的对象）
const REST_HEADERS = (typeof CLOUD_CONFIG !== 'undefined' && CLOUD_CONFIG.SUPABASE_ANON_KEY)
  ? {
      'apikey': CLOUD_CONFIG.SUPABASE_ANON_KEY,
      'Authorization': 'Bearer ' + CLOUD_CONFIG.SUPABASE_ANON_KEY,
      'Content-Type': 'application/json',
    }
  : {};

const MF = {
  /**
   * 发起自建后端 PostgREST 风格请求
   * @param {string} method - GET / POST / PATCH / DELETE
   * @param {string} table  - 表名，如 users / messages / config
   * @param {string} [query] - 过滤/排序参数，如 "username=eq.张三&limit=1"
   * @param {object} [data]  - 请求体（仅 POST/PATCH）
   * @returns {Promise<Array>} 受影响/查询到的行
   */
  async request(method, table, query, data) {
    // 写操作（POST/PATCH/DELETE）统一走服务端 /api/write：
    // 数据库 anon 角色已无写权限，必须经 api-server 校验密钥 + 参数化 SQL 才能写。
    if (method === 'POST' || method === 'PATCH' || method === 'DELETE') {
      return await this._write(method, table, query, data);
    }

    let url = SUPABASE_BASE + '/rest/v1/' + table;
    if (query) url += '?' + query;

    const headers = Object.assign({}, REST_HEADERS);

    let res;
    try {
      res = await fetch(url, {
        method,
        headers,
        body: data !== undefined ? JSON.stringify(data) : undefined,
      });
    } catch (e) {
      throw new Error('网络连接失败：请检查网络能否访问 Supabase（它在国外，个别网络环境可能较慢）');
    }

    if (!res.ok) {
      let msg = '网络请求失败 (' + res.status + ')';
      try {
        if (res.status === 401 || res.status === 403) {
          msg = '认证失败(' + res.status + ')：请检查 js/config.js 里的 anon 密钥是否正确，以及是否执行过《Supabase接入指南.md》里的建表 SQL';
        } else if (res.status === 404) {
          msg = '找不到数据表(404)：请在 Supabase 控制台的 SQL Editor 里执行《Supabase接入指南.md》中的建表 SQL';
        } else {
          const err = await res.json();
          if (err && err.message) msg = err.message;
        }
      } catch (e) { /* 忽略解析失败 */ }
      throw new Error(msg);
    }

    if (method === 'DELETE') return [];
    // GET 请求返回数组；POST/PATCH with return=representation 也返回数组
    const text = await res.text();
    if (!text) return [];
    return JSON.parse(text);
  },

  /**
   * 调用服务端专用 API 端点（带写密钥）。
   * 用于签到/小游戏这类需要「服务端时间 + 原子去重」的操作，
   * 防止改本地系统时间刷金币。
   * @param {string} path - 端点路径，如 '/api/sign_in'
   * @param {object} payload - 请求体
   * @returns {Promise<object>} 服务端返回的 JSON
   */
  async _api(path, payload) {
    const url = SUPABASE_BASE + path;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Write-Key': CLOUD_CONFIG.WRITE_KEY || '',
      },
      body: JSON.stringify(payload || {}),
    });
    const text = await res.text();
    let json;
    try { json = text ? JSON.parse(text) : {}; } catch (e) { json = {}; }
    if (!res.ok) {
      throw new Error(json.msg || ('请求失败 (' + res.status + ')'));
    }
    return json;
  },

  /**
   * 写操作代理：POST/PATCH/DELETE 统一走服务端 /api/write。
   * 服务端 api-server.js 校验密钥、白名单表、参数化 SQL 后执行。
   */
  async _write(method, table, query, data) {
    const url = SUPABASE_BASE + '/api/write';
    const body = { method, table, query: query || '', data: data === undefined ? null : data };

    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Write-Key': CLOUD_CONFIG.WRITE_KEY || '',
        },
        body: JSON.stringify(body),
      });
    } catch (e) {
      throw new Error('网络连接失败：无法访问服务器写接口');
    }

    if (!res.ok) {
      let msg = '写入失败 (' + res.status + ')';
      try {
        const err = await res.json();
        if (err && err.msg) msg = err.msg;
      } catch (e) { /* 忽略 */ }
      throw new Error(msg);
    }

    const text = await res.text();
    if (!text) return [];
    return JSON.parse(text);
  },
};

// ====== 工具：会话管理（存本浏览器） ======
// 登录状态默认存 sessionStorage（关浏览器即登出）。
// 客户端版（Electron）希望关窗重开仍保持登录，改用 localStorage 持久化。
// 通过 userAgent 判断是否在 Electron 环境，网页版和客户端共用一份代码，无需分叉。

function isElectronEnv() {
  return typeof navigator !== 'undefined' &&
    /Electron/i.test(navigator.userAgent || '');
}

/** 登录态的存储对象：客户端用 localStorage（持久），网页用 sessionStorage（会话） */
function sessionStore() {
  return isElectronEnv() ? localStorage : sessionStorage;
}

function setCurrentUser(user) {
  sessionStore().setItem('chat_current_user', JSON.stringify(user));
}

/** 同步读取缓存的当前用户（不走网络） */
function getCachedUser() {
  try {
    const raw = sessionStore().getItem('chat_current_user');
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function logout() {
  sessionStore().removeItem('chat_current_user');
}

// ====== 工具：日期 ======

/** 今天的日期字符串 YYYY-MM-DD（本地时区，用于签到去重） */
function todayStr() {
  const d = new Date();
  const M = String(d.getMonth() + 1).padStart(2, '0');
  const D = String(d.getDate()).padStart(2, '0');
  return d.getFullYear() + '-' + M + '-' + D;
}

/**
 * 纯 JS SHA-256（fallback）：当 crypto.subtle 不可用时使用。
 * 站点是 http://47.96.251.18（纯 HTTP + IP），属于非安全上下文，
 * 浏览器不提供 crypto.subtle，直接用会报 "Cannot read properties of undefined (reading 'digest')"。
 * 本实现是标准 SHA-256，输出与 Web Crypto / Node crypto 完全一致。
 * 输入 Uint8Array，输出 32 字节 Uint8Array。
 */
function _sha256Js(msgBytes) {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ]);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));

  // 填充：0x80 + 若干个 0 + 64 位大端 bit 长度
  const len = msgBytes.length;
  const bitLen = len * 8;
  const zeroPad = (56 - ((len + 1) % 64) + 64) % 64;
  const total = len + 1 + zeroPad + 8;
  const padded = new Uint8Array(total);
  padded.set(msgBytes, 0);
  padded[len] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(total - 8, Math.floor(bitLen / 0x100000000), false); // 高 32 位
  dv.setUint32(total - 4, bitLen >>> 0, false);                     // 低 32 位

  const w = new Uint32Array(64);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) odv.setUint32(i * 4, H[i], false);
  return out;
}

/** 密码哈希：SHA-256 十六进制，替代原来的 base64 明文 */
async function sha256(s) {
  const data = new TextEncoder().encode(String(s));
  let buf;
  // 安全上下文（HTTPS/localhost）用原生 Web Crypto；纯 HTTP IP 下 subtle 不存在，回退纯 JS 实现
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    buf = await crypto.subtle.digest('SHA-256', data);
  } else {
    buf = _sha256Js(data);
  }
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ====== 工具：禁言判断（纯函数，不走网络） ======

function isUserMuted(user) {
  return !!(user && user.muteUntil && Date.now() < user.muteUntil);
}

function getMuteRemaining(user) {
  if (!user || !user.muteUntil) return 0;
  const remaining = user.muteUntil - Date.now();
  return remaining > 0 ? Math.ceil(remaining / 60000) : 0;
}

// ====== 云端数据库操作 ======

const CloudDB = {

  // ---------- 用户 ----------

  /** 把云端行(snake_case)转成页面用的用户对象(camelCase) */
  _mapUser(u) {
    // 老数据库可能还没 role 列：is_admin=true 的按大管理处理，其余按普通用户
    const role = u.role || (u.is_admin ? 'super_admin' : 'user');
    return {
      id: u.id,
      username: u.username,
      avatar: u.avatar,
      avatarUrl: u.avatar_url || '', // 头像图片 URL；空 = 用颜色方块+首字母
      avatarFrame: u.avatar_frame || '', // 当前佩戴的头像框 id；空 = 无框
      ownedFrames: (u.owned_frames ? String(u.owned_frames) : '').split(',').filter(Boolean), // 已拥有的头像框 id 列表
      bubbleFrame: u.bubble_frame || '', // 当前佩戴的消息框 id；空 = 默认气泡
      ownedBubbles: (u.owned_bubbles ? String(u.owned_bubbles) : '').split(',').filter(Boolean), // 已拥有的消息框 id 列表
      adminExpireAt: u.admin_expire_at || 0, // 一日管理员到期时间戳；0 = 无
      stockCount: (typeof u.stock_count === 'number') ? u.stock_count : 0, // 持股数
      renameCards: (typeof u.rename_cards === 'number') ? u.rename_cards : 0, // 改名卡数量；老库没这列按 0
      bio: u.bio || '', // 个人简介；老库没这列按空
      coolLogin: !!u.cool_login, // 是否已购买炫酷登录特效
      fireworkLogin: !!u.firework_login, // 是否已购买烟花登录特效
      gameDate: u.game_date || '', // 今天玩过小游戏的日期 YYYY-MM-DD
      gamePlays: (typeof u.game_plays === 'number') ? u.game_plays : 0, // 今天已玩次数
      // 一日管理员：到期时间未过 = 拥有聊天内管理权限（删消息/删工单），但不进 admin 面板
      isDayAdmin: !!(u.admin_expire_at && (typeof u.admin_expire_at === 'number' ? u.admin_expire_at : 0) > Date.now()),
      coins: (typeof u.coins === 'number') ? u.coins : 0, // 金币余额；老库没这列按 0
      lastSignDate: u.last_sign_date || '', // 上次签到日期 YYYY-MM-DD
      role,
      isAdmin: role === 'admin' || role === 'super_admin',
      isSuperAdmin: role === 'super_admin',
      banned: !!u.banned,
      muteUntil: u.mute_until || null,
      createdAt: u.created_at || 0,
      lastSeenAt: u.last_seen_at || 0, // 在线心跳时间戳；老库没这列时为 0，按离线处理
    };
  },

  /** 获取所有用户（按注册时间升序） */
  async getUsers() {
    const rows = await MF.request('GET', 'users', 'select=*&order=created_at.asc&limit=1000');
    return rows.map(u => this._mapUser(u));
  },

  /** 按 ID 获取单个用户 */
  async findUserById(id) {
    const rows = await MF.request('GET', 'users', 'id=eq.' + encodeURIComponent(id) + '&limit=1');
    return rows.length > 0 ? this._mapUser(rows[0]) : null;
  },

  /** 获取金币榜前 N 名（按金币降序），用于商店展示排行榜 */
  async getCoinRanking(n = 5) {
    const rows = await MF.request('GET', 'users', 'select=username,coins&order=coins.desc&limit=' + n);
    return rows.map(u => ({
      username: u.username,
      coins: (typeof u.coins === 'number') ? u.coins : 0,
    }));
  },

  /**
   * 注册新用户（起改为「注册审批」：不直接建号，而是写入申请，等大管理批准）
   * @returns {{ok: boolean, msg?: string, user?: object}}
   */
  async registerUser(username, password) {
    username = username.trim();
    if (!username) return { ok: false, msg: '用户名不能为空' };
    if (username.length < 2) return { ok: false, msg: '用户名至少 2 个字符' };
    if (username.length > 12) return { ok: false, msg: '用户名最多 12 个字符' };
    if (!password) return { ok: false, msg: '密码不能为空' };
    if (password.length < 4) return { ok: false, msg: '密码至少 4 个字符' };

    // 一次请求拿到所有用户 ID：既用来查重，也用来数人头配色
    const allIds = await MF.request('GET', 'users', 'select=id,username&limit=1000');
    if (allIds.some(u => u.username === username)) {
      return { ok: false, msg: '用户名已存在' };
    }

    // 查重：同一用户名若已有「待批准」的申请，避免重复提交
    const existing = await MF.request(
      'GET', 'register_requests',
      'username=eq.' + encodeURIComponent(username) + '&status=eq.pending&limit=1'
    );
    if (existing.length > 0) {
      return { ok: false, msg: '该用户名已有待审批的注册申请' };
    }

    // 写入注册申请（pending 状态，等大管理在管理界面批准）
    await MF.request('POST', 'register_requests', undefined, {
      username,
      password: await sha256(password), // SHA-256 哈希（起不再存 base64 明文）
      status: 'pending',
      created_at: Date.now(),
    });

    return { ok: true, pending: true };
  },

  /**
   * 获取全部注册申请（按创建时间倒序，最新的在前）
   */
  async getRegisterRequests() {
    const rows = await MF.request('GET', 'register_requests', 'order=created_at.desc&limit=500');
    return rows.map(r => this._mapRegisterRequest(r));
  },

  /** 把云端行转成注册申请对象 */
  _mapRegisterRequest(r) {
    return {
      id: r.id,
      username: r.username,
      password: r.password,
      status: r.status || 'pending', // pending（待审批）/ approved（已批准）/ rejected（已拒绝）
      createdAt: r.created_at ? new Date(r.created_at).getTime() : 0,
    };
  },

  /**
   * 批准注册申请：真正创建用户账号（普通用户 + 初始金币），并删除该申请
   * @param {string} requestId
   * @returns {Promise<{ok: boolean, msg?: string}>}
   */
  async approveRegister(requestId) {
    const rows = await MF.request('GET', 'register_requests',
      'id=eq.' + encodeURIComponent(requestId) + '&limit=1');
    const req = rows[0];
    if (!req) return { ok: false, msg: '申请不存在' };
    if (req.status !== 'pending') return { ok: false, msg: '该申请已处理过' };

    // 再次校验用户名没有被抢注（审批期间别人可能注册了同名）
    const dup = await MF.request('GET', 'users',
      'username=eq.' + encodeURIComponent(req.username) + '&limit=1');
    if (dup.length > 0) {
      // 用户名已被占用，直接拒绝掉这条申请
      await MF.request('DELETE', 'register_requests', 'id=eq.' + encodeURIComponent(requestId));
      return { ok: false, msg: '用户名已被占用，已自动拒绝' };
    }

    const user = {
      username: req.username,
      password: req.password, // 已是 SHA-256 哈希
      avatar: AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)],
      role: 'user',
      is_admin: false,
      banned: false,
      mute_until: null,
      last_seen_at: 0,
      created_at: Date.now(),
      coins: REGISTER_INIT_COINS, // 初始金币
    };
    await this._insertUser(user);
    // 删掉已处理的申请
    await MF.request('DELETE', 'register_requests', 'id=eq.' + encodeURIComponent(requestId));
    return { ok: true };
  },

  /**
   * 管理员直接新建用户（绕过注册审批，供管理终端 adduser 命令使用）
   * 密码走 SHA-256，字段与 approveRegister 建出来的账号保持一致。
   * @param {string} username 用户名 2~12 字
   * @param {string} password 明文密码（内部哈希，至少 4 位）
   * @param {string} role 身份，默认 user
   * @returns {{ok:boolean, msg?:string, user?:object}}
   */
  async adminCreateUser(username, password, role = 'user') {
    username = String(username || '').trim();
    if (username.length < 2 || username.length > 12) return { ok: false, msg: '用户名需 2~12 个字' };
    if (!password || String(password).length < 4) return { ok: false, msg: '密码至少 4 位' };
    if (!USER_ROLES[role]) return { ok: false, msg: '未知身份：' + role + '（可用 user/developer/admin/super_admin）' };

    // 查重
    const dup = await MF.request(
      'GET', 'users', 'username=eq.' + encodeURIComponent(username) + '&select=id&limit=1'
    );
    if (dup.length > 0) return { ok: false, msg: '用户名已存在' };

    const user = {
      username,
      password: await sha256(String(password)),
      avatar: AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)],
      role,
      is_admin: role === 'admin' || role === 'super_admin',
      banned: false,
      mute_until: null,
      last_seen_at: 0,
      created_at: Date.now(),
      coins: REGISTER_INIT_COINS,
      bio: '',
    };
    const rows = await this._insertUser(user);
    const created = (rows && rows[0]) ? this._mapUser(rows[0]) : null;
    return { ok: true, user: created };
  },

  /**
   * 拒绝注册申请：直接删除该申请，不创建账号
   * @param {string} requestId
   */
  async rejectRegister(requestId) {
    await MF.request('DELETE', 'register_requests', 'id=eq.' + encodeURIComponent(requestId));
    return true;
  },

  /**
   * 登录验证
   * @returns {{ok: boolean, msg?: string, user?: object}}
   */
  async loginUser(username, password) {
    // 登录改走服务端 /api/login，避免前端直接读 users 表（含密码列）
    let res;
    try {
      res = await fetch(SUPABASE_BASE + '/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: username.trim(), password }),
      });
    } catch (e) {
      return { ok: false, msg: '网络连接失败，无法登录' };
    }
    let result;
    try {
      result = await res.json();
    } catch (e) {
      return { ok: false, msg: '登录失败 (' + res.status + ')' };
    }
    if (!result.ok) {
      return { ok: false, msg: result.msg || '登录失败' };
    }
    const user = this._mapUser(result.user);
    // 登录特效：买了特效的用户登录时广播一条「登录事件」，
    // 让所有在线用户的屏幕播放特效。两种都买时烟花优先，避免同屏叠放。
    if (user.fireworkLogin) {
      this._broadcastLoginEvent('firework_login_event', user.username).catch(() => {});
    } else if (user.coolLogin) {
      this._broadcastLoginEvent('cool_login_event', user.username).catch(() => {});
    }
    return { ok: true, user };
  },

  /**
   * 广播登录特效事件：把「谁在登录」写进 config 表指定 key。
   * value = 用户名 + 时间戳，其他在线用户轮询时检测到新时间戳就播放特效。
   * @param {string} key - config 里的事件键（cool_login_event / firework_login_event）
   * @param {string} username - 登录者用户名
   */
  async _broadcastLoginEvent(key, username) {
    const val = username + '|' + Date.now();
    const rows = await MF.request('GET', 'config', 'key=eq.' + encodeURIComponent(key) + '&limit=1');
    if (rows.length > 0) {
      await MF.request('PATCH', 'config', 'key=eq.' + encodeURIComponent(key), { value: val });
    } else {
      await MF.request('POST', 'config', undefined, { key, value: val });
    }
  },

  /**
   * 兼容旧调用名：读取最新的「炫酷登录」事件。
   * @returns {Promise<{username: string, ts: number} | null>}
   */
  async getCoolLoginEvent() {
    return this._readLoginEvent('cool_login_event');
  },

  /** 读取最新的「烟花登录」事件 */
  async getFireworkLoginEvent() {
    return this._readLoginEvent('firework_login_event');
  },

  /**
   * 读取指定登录特效事件；超过 COOL_LOGIN_VISIBLE_MS 的旧事件视为过期返回 null，
   * 这样离线很久才上线的人不会被历史事件轰炸。
   * @returns {Promise<{username: string, ts: number} | null>}
   */
  async _readLoginEvent(key) {
    const rows = await MF.request('GET', 'config', 'key=eq.' + encodeURIComponent(key) + '&limit=1');
    if (!rows.length || !rows[0].value) return null;
    const idx = rows[0].value.lastIndexOf('|');
    if (idx < 0) return null;
    const username = rows[0].value.slice(0, idx);
    const ts = parseInt(rows[0].value.slice(idx + 1), 10);
    if (!username || !ts) return null;
    if (Date.now() - ts > COOL_LOGIN_VISIBLE_MS) return null; // 已过期
    return { username, ts };
  },

  // ---------- 管理员 ----------

  /**
   * 插入用户（兼容没有 role 列的旧数据库）：
   * 带 role 插入失败时，自动去掉 role 重试一次。
   * 老库里 is_admin 仍有效，读取时会由 _mapUser 转成身份。
   */
  async _insertUser(record) {
    try {
      return await MF.request('POST', 'users', undefined, record);
    } catch (e) {
      if (record.role !== undefined) {
        const fallback = { ...record };
        delete fallback.role;
        return await MF.request('POST', 'users', undefined, fallback);
      }
      throw e;
    }
  },

  /** 读取云端的密钥记录（config 表里 key='admin_key' 的那行） */
  async _getAdminKeyRow() {
    const rows = await MF.request('GET', 'config', "key=eq.admin_key&limit=1");
    return rows[0] || null;
  },

  /** 获取当前管理员密钥 */
  async getAdminKey() {
    const row = await this._getAdminKeyRow();
    return row ? row.value : DEFAULT_ADMIN_KEY;
  },

  /**
   * 用密钥登录管理员（云端验证，首次自动创建管理员账号）
   * 支持两种密钥：当前密钥 / 永久密钥（救援用，忘记当前密钥时靠它）
   * @returns {{ok: boolean, msg?: string}}
   */
  /**
   * 挑选「管理员登录」使用的专用账号：
   * 固定优先 username='管理员' 的大管理号，避免线上有多个大管理时
   * 误登进某个同学自己的账号，或改密钥时把别人的密码覆盖掉。
   * 兼容旧数据：没有专用号时退回第一个大管理。
   */
  _pickLoginAdmin(rows) {
    const isSuper = (u) => (u.role || (u.is_admin ? 'super_admin' : 'user')) === 'super_admin';
    return rows.find(u => u.username === '管理员' && isSuper(u))
      || rows.find(isSuper)
      || rows[0]
      || null;
  },

  async loginAdmin(key) {
    const adminKey = await this.getAdminKey();
    if (key !== adminKey) {
      return { ok: false, msg: '密钥错误' };
    }

    // 查找专用的「管理员」大管理账号（不再随手取第一个大管理）
    let rows = await MF.request('GET', 'users', 'is_admin=eq.true&limit=100');
    let admin = this._pickLoginAdmin(rows);
    if (!admin) {
      // 首次创建：密钥登录的管理员身份为「大管理」
      rows = await this._insertUser({
        username: '管理员',
        password: await sha256(adminKey),
        avatar: '#fa5151',
        role: 'super_admin',
        is_admin: true,
        banned: false,
        mute_until: null,
        last_seen_at: Date.now(),
        created_at: Date.now(),
      });
      admin = rows[0];
    }
    setCurrentUser(this._mapUser(admin));
    return { ok: true };
  },

  /**
   * 修改管理员密钥（保存到云端，所有设备生效）
   * @param {string} newKey
   */
  async updateAdminKey(newKey) {
    const row = await this._getAdminKeyRow();
    if (row) {
      // 已有密钥记录 → 更新
      await MF.request(
        'PATCH', 'config',
        'key=eq.admin_key',
        { value: newKey }
      );
    } else {
      // 还没有 → 插入
      await MF.request('POST', 'config', undefined, {
        key: 'admin_key', value: newKey,
      });
    }
    // 同步专用「管理员」账号的密码，保持一致（不碰其他大管理的私人账号）
    const rows = await MF.request('GET', 'users', 'is_admin=eq.true&limit=100');
    const target = this._pickLoginAdmin(rows);
    if (target) {
      await MF.request(
        'PATCH', 'users',
        'id=eq.' + encodeURIComponent(target.id),
        { password: await sha256(newKey) }
      );
    }
  },

  // ---------- 消息 ----------

  /** 把云端记录转成页面使用的消息对象 */
  _mapMessage(m) {
    return {
      id: m.id,
      chatId: m.chat_id,
      senderId: m.sender_id,
      senderName: m.sender_name,
      senderAvatar: m.sender_avatar,
      content: m.content,
      type: m.type || 'text',
      visibleTo: m.visible_to || '', // 定向悄悄话的目标用户 id；空 = 所有人可见
      // created_at 是服务器时间字符串（如 2026-08-15T02:00:00+00:00），转成毫秒
      timestamp: m.created_at ? new Date(m.created_at).getTime() : 0,
    };
  },

  /**
   * 获取某个聊天的最近消息（升序返回）
   * @param {string} chatId - "all" 或 "pm_<idA>_<idB>"
   * @param {number} limit  - 最多取多少条
   */
  async getMessages(chatId, limit) {
    if (!limit) limit = getMaxMessages(chatId);
    const rows = await MF.request(
      'GET', 'messages',
      'chat_id=eq.' + encodeURIComponent(chatId) +
      '&order=created_at.desc&limit=' + limit
    );
    return rows.map(m => this._mapMessage(m)).reverse(); // 倒序取回，再反转成时间正序
  },

  /**
   * 获取全站最近消息（不分聊天，用于会话列表预览）
   * @param {number} limit
   */
  async getRecentMessages(limit = 100) {
    const rows = await MF.request(
      'GET', 'messages', 'order=created_at.desc&limit=' + limit
    );
    return rows.map(m => this._mapMessage(m)); // 保持倒序（最新的在前）
  },

  /**
   * 获取最近「@用户名」提到某用户的消息（用于关联红点提醒）
   * 用 PostgREST 的 like 通配查询，只查最近一段时间，最多 100 条。
   * 起 @ 语法去掉了 + 前缀，匹配模式从 %@+用户名% 改成 %@用户名%。
   * （查询偏宽：会匹配到 @用户名 出现在任何位置的消息；前端再用
   *   extractMentions 精确过滤，所以查宽一点不影响结果。）
   * @param {string} username - 被关联的用户名
   * @param {number} sinceTs  - 只查这个时间戳之后的消息（毫秒）
   */
  async getMessagesMentioning(username, sinceTs) {
    const sinceIso = new Date(sinceTs).toISOString();
    // PostgREST 的 like 用 % 作通配符（不是 *），% 需编码为 %25
    const pattern = encodeURIComponent('%@' + username + '%');
    const rows = await MF.request(
      'GET', 'messages',
      'content=like.' + pattern +
      '&created_at=gte.' + encodeURIComponent(sinceIso) +
      '&order=created_at.desc&limit=100'
    );
    return rows.map(m => this._mapMessage(m));
  },

  /**
   * 获取最近「@所有人」广播消息（用于给所有人亮红点提醒）
   * @param {number} sinceTs - 只查这个时间戳之后的消息（毫秒）
   */
  async getMessagesMentioningAll(sinceTs) {
    const sinceIso = new Date(sinceTs).toISOString();
    // 匹配 @所有人 / @全体成员 / @全体 三种写法
    const pattern = encodeURIComponent('%@所有人%');
    const pattern2 = encodeURIComponent('%@全体%');
    const rows = await MF.request(
      'GET', 'messages',
      'or=(content.like.' + pattern + ',content.like.' + pattern2 + ')' +
      '&created_at=gte.' + encodeURIComponent(sinceIso) +
      '&order=created_at.desc&limit=100'
    );
    return rows.map(m => this._mapMessage(m));
  },

  /**
   * 发送消息
   * @param {string} chatId
   * @param {object} sender - 发送者（当前用户对象，含 id/username/avatar）
   * @param {string} content
   * @param {string} type - "text" | "broadcast" | "image" | "video" | "audio" | "bilibili" | "file"
   * @param {string} [visibleTo] - 定向悄悄话的目标用户 id；不传 = 所有人可见
   */
  async addMessage(chatId, sender, content, type = 'text', visibleTo = '') {
    // 图片/视频/音频/B站/文件消息 content 是 URL 或文件元信息 JSON，不截断；文字消息限 200 字
    // 违禁词不在前端偷偷替换成诗句：原文提交给服务端权威判定，命中则拒绝发送并自动禁言 5 分钟
    if (type !== 'image' && type !== 'video' && type !== 'audio' && type !== 'bilibili' && type !== 'file') {
      content = String(content).slice(0, 200);
    } else {
      content = String(content || '');
    }
    const record = {
      chat_id: chatId,
      sender_id: sender.id,
      sender_name: sender.username,
      sender_avatar: sender.avatar,
      content,
      type,
      // created_at 不填，数据库会自动用服务器当前时间
    };
    // 悄悄话：写入目标用户 id（空字符串 = 公开消息）
    if (visibleTo) record.visible_to = visibleTo;
    const rows = await MF.request('POST', 'messages', undefined, record);
    // 发送成功后清理该聊天超额的旧消息。
    // 注意：用 .catch 兜底且不 await——清理失败也不影响消息发送。
    this._trimMessages(chatId).catch(() => {});
    return this._mapMessage(rows[0]);
  },

  /**
   * 清理某个聊天超出上限的旧消息（只保留最近 MAX_MESSAGES_PER_CHAT 条）
   * 每次发送消息后调用。正常情况下最多只有 1 条超额（发 1 条才超 1 条）。
   * 性能：用 id=in.(...) 一个请求批量删，不再一条一个 DELETE。
   * @param {string} chatId
   */
  async _trimMessages(chatId) {
    const max = getMaxMessages(chatId);
    // 按时间倒序，跳过前 max 条，剩下的就是该删的旧消息
    const overflow = await MF.request(
      'GET', 'messages',
      'chat_id=eq.' + encodeURIComponent(chatId) +
      '&order=created_at.desc' +
      '&offset=' + max +
      '&select=id&limit=500'
    );
    if (overflow.length === 0) return;
    // PostgREST 的 in 过滤器：id=in.("a","b","c")，逗号分隔（值带引号，防意外字符）
    const idList = overflow.map(row => '"' + row.id + '"').join(',');
    await MF.request(
      'DELETE', 'messages',
      'id=in.(' + encodeURIComponent(idList) + ')'
    );
  },

  /** 删除消息 */
  async deleteMessage(messageId) {
    await MF.request('DELETE', 'messages', 'id=eq.' + encodeURIComponent(messageId));
    return true;
  },

  /**
   * 撤回消息：把消息内容替换成"xx 撤回了一条消息"，所有人可见
   * 只能撤回自己发的消息（管理员处理别人的消息请用删除）
   * @param {string} messageId
   * @param {object} operator - 当前用户（校验是否本人）
   */
  async recallMessage(messageId, operator) {
    const rows = await MF.request(
      'GET', 'messages',
      'id=eq.' + encodeURIComponent(messageId) + '&limit=1'
    );
    const m = rows[0];
    if (!m) throw new Error('消息不存在');
    if (!operator || m.sender_id !== operator.id) {
      throw new Error('只能撤回自己发的消息');
    }
    if (m.type === 'recall') throw new Error('这条消息已经撤回过了');
    await MF.request(
      'PATCH', 'messages',
      'id=eq.' + encodeURIComponent(messageId),
      {
        // 撤回提示用操作者当前用户名（operator.username），而非发送时的快照，
        // 保证改名后撤回提示也跟着显示新名字
        content: (operator && operator.username ? operator.username : m.sender_name) + ' 撤回了一条消息',
        type: 'recall',
      }
    );
    return true;
  },

  /** 清空全部聊天记录（管理员紧急操作，不可恢复） */
  async deleteAllMessages() {
    // PostgREST 要求 DELETE 带过滤条件，用 id=not.is.null 匹配全部行
    await MF.request('DELETE', 'messages', 'id=not.is.null');
    return true;
  },

  // ---------- 金币与工单 ----------

  /**
   * 给用户加金币（内部用，工单采纳 / 签到都走这里）
   * @param {string} userId
   * @param {number} amount - 正数加，负数扣
   */
  async _addCoins(userId, amount) {
    await MF.request(
      'PATCH', 'users',
      'id=eq.' + encodeURIComponent(userId),
      { coins: amount }
    );
  },

  /**
   * 转账金币：发送者转给指定用户 N 金币。
   * 流程：查发送者余额 → 查接收者 → 校验 → 扣发送者 + 加接收者。
   * @param {object} fromUser - 发送者（当前用户对象，含 id/username）
   * @param {string} toUsername - 接收者用户名
   * @param {number} amount - 转账金额（正数）
   * @returns {Promise<{ok:boolean, msg?:string, coins?:number, toName?:string, amount?:number}>}
   */
  async transferCoins(fromUser, toUsername, amount) {
    // 金额规范化：保留一位小数，正数校验
    let amt = Math.round(parseFloat(amount) * 10) / 10;
    if (isNaN(amt) || amt <= 0) return { ok: false, msg: '金额必须大于 0' };

    // 查发送者当前金币
    const fromRows = await MF.request('GET', 'users',
      'id=eq.' + encodeURIComponent(fromUser.id) + '&select=coins,username&limit=1');
    const from = fromRows[0];
    if (!from) return { ok: false, msg: '发送者不存在' };
    const fromCoins = (typeof from.coins === 'number') ? from.coins : 0;

    // 查接收者
    const toRows = await MF.request('GET', 'users',
      'username=eq.' + encodeURIComponent(toUsername) + '&select=id,coins,username&limit=1');
    const to = toRows[0];
    if (!to) return { ok: false, msg: '找不到用户「' + toUsername + '」' };
    if (to.id === fromUser.id) return { ok: false, msg: '不能转给自己' };

    // 余额校验
    if (fromCoins < amt) return { ok: false, msg: '金币不足，你只有 ' + fromCoins + ' 金币' };

    const toCoins = (typeof to.coins === 'number') ? to.coins : 0;
    const newFrom = Math.round((fromCoins - amt) * 10) / 10;
    const newTo = Math.round((toCoins + amt) * 10) / 10;

    // 扣发送者
    await MF.request('PATCH', 'users',
      'id=eq.' + encodeURIComponent(fromUser.id),
      { coins: newFrom });
    // 加接收者
    await MF.request('PATCH', 'users',
      'id=eq.' + encodeURIComponent(to.id),
      { coins: newTo });

    return { ok: true, coins: newFrom, toName: to.username, amount: amt };
  },

  /**
   * 发红包：服务端事务原子扣款 + 插入红包消息（防并发超扣 / 伪造发送者）。
   * @param {string} chatId
   * @param {object} sender - 当前用户（只用 id，用户名/头像由服务端查库）
   * @param {{total:number, count:number, mode:'lucky'|'equal', wish:string}} payload
   * @returns {Promise<{ok:boolean, msg?:string, coins?:number, message?:object}>}
   */
  async addRedpacket(chatId, sender, payload) {
    try {
      const res = await MF._api('/api/redpacket_send', {
        chatId,
        senderId: sender.id,
        total: Number(payload.total),
        count: Number(payload.count),
        mode: payload.mode,
        wish: payload.wish,
      });
      if (!res.ok) return { ok: false, msg: res.msg };
      // 服务端返回的消息已是 camelCase，无需再 _mapMessage
      this._trimMessages(chatId).catch(() => {});
      return { ok: true, coins: res.coins, message: res.msg };
    } catch (e) {
      return { ok: false, msg: e.message || '发红包失败' };
    }
  },

  /**
   * 领红包：服务端行锁 + 事务完成判重 / 算份额 / 加金币，前端只读结果。
   * @param {string} messageId - 红包消息 id
   * @param {object} user - 当前用户（只用 id）
   * @returns {Promise<{ok:boolean, msg?:string, amount?:number, coins?:number, data?:object}>}
   */
  async claimRedpacket(messageId, user) {
    try {
      const res = await MF._api('/api/redpacket_claim', { messageId, userId: user.id });
      return {
        ok: !!res.ok,
        msg: res.msg,
        amount: res.amount,
        coins: res.coins,
        data: res.data,
      };
    } catch (e) {
      return { ok: false, msg: e.message || '领取失败' };
    }
  },

  /**
   * 每日签到：同一天只能签一次，签成功 +2 金币。
   * （修复：日期去重改到服务端，用服务器时间判断，
   *   防止改本地系统时间刷签到金币。）
   * @param {string} userId
   * @returns {Promise<{ok: boolean, msg?: string, coins?: number}>}
   */
  async signIn(userId) {
    const res = await MF._api('/api/sign_in', { userId });
    return { ok: !!res.ok, msg: res.msg, coins: res.coins };
  },

  /**
   * 小游戏：查询今天还能玩几次。
   * （修复：剩余次数由服务端用服务器时间计算，防改本地时间刷次数。）
   * @param {string} userId
   * @returns {Promise<{remaining: number, max: number}>}
   */
  async getGameState(userId) {
    const res = await MF._api('/api/game_state', { userId });
    return { remaining: res.remaining, max: res.max };
  },

  /**
   * 小游戏：结算发金币。
   * （修复：每日次数校验改到服务端，用服务器时间 + 原子更新，防改本地时间刷次数。）
   * @param {string} userId
   * @param {number} score - 游戏得分（>= 0 的整数）
   * @returns {Promise<{ok:boolean, msg?:string, coins?:number, reward?:number, remaining?:number}>}
   */
  async claimGameReward(userId, score) {
    const s = Math.floor(Number(score));
    const res = await MF._api('/api/claim_game', { userId, score: (isNaN(s) || s < 0) ? 0 : s });
    return { ok: !!res.ok, msg: res.msg, coins: res.coins, reward: res.reward, remaining: res.remaining };
  },

  /**
   * 金币商店：购买商品
   * @param {string} userId - 购买者 id
   * @param {string} itemId  - 商品 id：FRAME_ITEMS 里的头像框 id，或 'admin-day'
   * @returns {Promise<{ok: boolean, msg?: string, coins?: number, frame?: string, adminExpireAt?: number}>}
   */
  async buyItem(userId, itemId) {
    // 读当前用户金币 + 已拥有头像框列表 + 当前佩戴框
    const rows = await MF.request('GET', 'users',
      'id=eq.' + encodeURIComponent(userId) + '&select=coins,avatar_frame,owned_frames,admin_expire_at,rename_cards,cool_login,firework_login&limit=1');
    const u = rows[0];
    if (!u) return { ok: false, msg: '用户不存在' };
    const cur = (typeof u.coins === 'number') ? u.coins : 0;

    // 炫酷登录 / 烟花登录购买：一次性买断，买过就永久生效
    if (itemId === 'cool-login' || itemId === 'firework-login') {
      const isFirework = itemId === 'firework-login';
      const price = isFirework ? FIREWORK_LOGIN_PRICE : COOL_LOGIN_PRICE;
      const col = isFirework ? 'firework_login' : 'cool_login';
      if (u[col]) return { ok: true, coins: cur, alreadyOwned: true };
      if (cur < price) return { ok: false, msg: '金币不足，需要 ' + price + ' 金币' };
      const newCoins = cur - price;
      await MF.request('PATCH', 'users',
        'id=eq.' + encodeURIComponent(userId),
        { coins: newCoins, [col]: true }
      );
      return { ok: true, coins: newCoins, [isFirework ? 'fireworkLogin' : 'coolLogin']: true };
    }

    // 改名卡购买：7 金币买 1 张，可叠加
    if (itemId === 'rename-card') {
      if (cur < RENAME_CARD_PRICE) return { ok: false, msg: '金币不足，需要 ' + RENAME_CARD_PRICE + ' 金币' };
      const newCoins = cur - RENAME_CARD_PRICE;
      const cards = (typeof u.rename_cards === 'number') ? u.rename_cards : 0;
      await MF.request('PATCH', 'users',
        'id=eq.' + encodeURIComponent(userId),
        { coins: newCoins, rename_cards: cards + 1 }
      );
      return { ok: true, coins: newCoins, renameCards: cards + 1 };
    }

    // 头像框购买（内置框 FRAME_ITEMS + 管理员自定义框）
    if (itemId !== 'admin-day') {
      const builtin = FRAME_ITEMS.find(f => f.id === itemId);
      let custom = null;
      if (!builtin) {
        // 自定义头像框（id 以 c_ 开头，存 config 表）
        const customs = await this.getCustomFrames();
        custom = customs.find(f => f.id === itemId && f.type === 'avatar');
      }
      if (!builtin && !custom) return { ok: false, msg: '商品不存在' };
      // 解析已拥有列表（逗号分隔字符串）
      const owned = (u.owned_frames ? String(u.owned_frames) : '').split(',').filter(Boolean);
      // 已经拥有 → 不重复扣金币，直接佩戴
      if (owned.includes(itemId)) {
        await MF.request('PATCH', 'users',
          'id=eq.' + encodeURIComponent(userId),
          { avatar_frame: itemId }
        );
        return { ok: true, coins: cur, frame: itemId, alreadyOwned: true };
      }
      // 按管理员设置的单独价格扣款（-1 不可购买，0 免费，未设置按默认价）
      const priceMap = await this.getFramePrices();
      const price = Object.prototype.hasOwnProperty.call(priceMap, itemId) ? priceMap[itemId] : FRAME_PRICE;
      if (price === -1) return { ok: false, msg: '该头像框暂不可购买' };
      if (cur < price) return { ok: false, msg: '金币不足，需要 ' + price + ' 金币' };
      const newCoins = cur - price;
      owned.push(itemId);
      await MF.request('PATCH', 'users',
        'id=eq.' + encodeURIComponent(userId),
        { coins: newCoins, avatar_frame: itemId, owned_frames: owned.join(',') }
      );
      return { ok: true, coins: newCoins, frame: itemId, ownedFrames: owned };
    }

    // 一日管理员购买
    if (cur < ADMIN_DAY_PRICE) return { ok: false, msg: '金币不足，需要 ' + ADMIN_DAY_PRICE + ' 金币' };
    const newCoins = cur - ADMIN_DAY_PRICE;
    // 在现有到期时间上顺延一天（未过期则叠加，已过期则从现在起算）
    const now = Date.now();
    const base = (typeof u.admin_expire_at === 'number' && u.admin_expire_at > now)
      ? u.admin_expire_at : now;
    const expireAt = base + 24 * 60 * 60 * 1000;
    await MF.request('PATCH', 'users',
      'id=eq.' + encodeURIComponent(userId),
      { coins: newCoins, admin_expire_at: expireAt }
    );
    return { ok: true, coins: newCoins, adminExpireAt: expireAt };
  },

  /**
   * 消息框购买/佩戴：跟头像框同一套「已拥有列表 + 当前佩戴」逻辑，
   * 只是字段用 bubble_frame / owned_bubbles。
   * @param {string} userId - 购买者 id
   * @param {string} itemId - 消息框 id（管理员自定义框 id，c_ 开头）
   */
  async buyBubble(userId, itemId) {
    const rows = await MF.request('GET', 'users',
      'id=eq.' + encodeURIComponent(userId) + '&select=coins,owned_bubbles,bubble_frame&limit=1');
    const u = rows[0];
    if (!u) return { ok: false, msg: '用户不存在' };
    const cur = (typeof u.coins === 'number') ? u.coins : 0;

    // 校验商品存在（只允许管理员自定义的消息框）
    const customs = await this.getCustomFrames();
    const item = customs.find(f => f.id === itemId && f.type === 'bubble');
    if (!item) return { ok: false, msg: '商品不存在' };

    const owned = (u.owned_bubbles ? String(u.owned_bubbles) : '').split(',').filter(Boolean);
    // 已拥有 → 不扣金币，直接佩戴
    if (owned.includes(itemId)) {
      await MF.request('PATCH', 'users',
        'id=eq.' + encodeURIComponent(userId),
        { bubble_frame: itemId }
      );
      return { ok: true, coins: cur, bubble: itemId, alreadyOwned: true };
    }
    if (cur < BUBBLE_PRICE) return { ok: false, msg: '金币不足，需要 ' + BUBBLE_PRICE + ' 金币' };
    const newCoins = cur - BUBBLE_PRICE;
    owned.push(itemId);
    await MF.request('PATCH', 'users',
      'id=eq.' + encodeURIComponent(userId),
      { coins: newCoins, bubble_frame: itemId, owned_bubbles: owned.join(',') }
    );
    return { ok: true, coins: newCoins, bubble: itemId, ownedBubbles: owned };
  },

  /**
   * 切换佩戴的消息框：只改 bubble_frame，不扣金币。
   * @param {string} userId - 用户 id
   * @param {string} itemId - 消息框 id；传空字符串 = 卸下（恢复默认气泡）
   */
  async wearBubble(userId, itemId) {
    await MF.request('PATCH', 'users',
      'id=eq.' + encodeURIComponent(userId),
      { bubble_frame: itemId || '' }
    );
    return { ok: true, bubble: itemId || '' };
  },

  // ---------- 自定义框（管理员上架） ----------

  /**
   * 读取管理员自定义上架的框列表（存 config 表 key=custom_frames）。
   * value 是 JSON 字符串：[{ id, name, type, color }]
   *   - type = 'avatar'：头像框，color 做描边 + 光晕
   *   - type = 'bubble'：消息框，color 做边框，背景自动取淡色
   * @returns {Promise<Array<{id:string,name:string,type:string,color:string}>>}
   */
  async getCustomFrames() {
    try {
      const rows = await MF.request('GET', 'config', 'key=eq.custom_frames&limit=1');
      if (!rows.length || !rows[0].value) return [];
      const arr = JSON.parse(rows[0].value);
      if (!Array.isArray(arr)) return [];
      return arr.filter(f => f && typeof f.id === 'string' && (f.type === 'avatar' || f.type === 'bubble'))
        .map(f => ({ style: 'solid', ...f })); // 老数据补默认 style
    } catch (e) {
      return [];
    }
  },

  /** 写入自定义框列表（覆盖式），供 addCustomFrame / removeCustomFrame 复用 */
  async _saveCustomFrames(list) {
    const val = JSON.stringify(list);
    const rows = await MF.request('GET', 'config', 'key=eq.custom_frames&limit=1');
    if (rows.length > 0) {
      await MF.request('PATCH', 'config', 'key=eq.custom_frames', { value: val });
    } else {
      await MF.request('POST', 'config', undefined, { key: 'custom_frames', value: val });
    }
  },

  // ---------- 个人链接夹（每个用户一份，存 config 表 key=links_<userId>） ----------

  /** 链接夹的最大条数 */
  USER_LINKS_MAX: 100,

  /** 校验并规范化网址：只允许 http / https，拒绝 javascript: / data: 等危险协议 */
  _normalizeLinkUrl(raw) {
    let url = String(raw || '').trim();
    if (!url || url.length > 500) return '';
    if (!/^https?:\/\//i.test(url)) {
      // 写了别的协议头（javascript: / data: 等）直接拒绝；没写协议就补 https://
      if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return '';
      url = 'https://' + url;
    }
    try {
      const u = new URL(url);
      if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname) return '';
      return u.href;
    } catch (e) {
      return '';
    }
  },

  /** config 表里某个用户的链接夹 key */
  _linkConfigKey(userId) {
    return 'links_' + String(userId || '').trim();
  },

  /**
   * 读取某个用户的链接夹
   * @returns {Promise<Array<{id:string,title:string,url:string,createdAt:number}>>}
   */
  async getUserLinks(userId) {
    const key = this._linkConfigKey(userId);
    if (key === 'links_') return [];
    try {
      const rows = await MF.request('GET', 'config', 'key=eq.' + encodeURIComponent(key) + '&limit=1');
      const raw = rows[0] && rows[0].value;
      if (!raw) return [];
      const arr = JSON.parse(raw);
      if (!Array.isArray(arr)) return [];
      return arr.filter(x => x && typeof x === 'object' && this._normalizeLinkUrl(x.url))
        .slice(0, this.USER_LINKS_MAX)
        .map(x => ({
          id: String(x.id || '').slice(0, 40),
          title: String(x.title || '').trim().slice(0, 40) || this._linkHost(x.url),
          url: this._normalizeLinkUrl(x.url),
          createdAt: Number(x.createdAt) || Date.now(),
        }));
    } catch (e) {
      return [];
    }
  },

  /** 从网址里取出域名，用于默认标题 / 显示来源 */
  _linkHost(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); }
    catch (e) { return '链接'; }
  },

  /** 整体覆盖写入某个用户的链接夹 */
  async saveUserLinks(userId, list) {
    const key = this._linkConfigKey(userId);
    if (key === 'links_') return { ok: false, msg: '缺少用户 id' };
    if (!Array.isArray(list)) return { ok: false, msg: '链接列表格式错误' };
    const clean = list.slice(0, this.USER_LINKS_MAX).map(x => ({
      id: String(x.id || '').slice(0, 40),
      title: String(x.title || '').trim().slice(0, 40) || this._linkHost(x.url),
      url: this._normalizeLinkUrl(x.url),
      createdAt: Number(x.createdAt) || Date.now(),
    })).filter(x => x.id && x.url);
    const val = JSON.stringify(clean);
    const rows = await MF.request('GET', 'config', 'key=eq.' + encodeURIComponent(key) + '&limit=1');
    if (rows.length > 0) {
      await MF.request('PATCH', 'config', 'key=eq.' + encodeURIComponent(key), { value: val });
    } else {
      await MF.request('POST', 'config', undefined, { key, value: val });
    }
    return { ok: true, list: clean };
  },

  /** 添加一个链接（返回最新的完整列表） */
  async addUserLink(userId, title, url) {
    const normUrl = this._normalizeLinkUrl(url);
    if (!normUrl) return { ok: false, msg: '请填写有效的 http / https 网址' };
    const name = String(title || '').trim().slice(0, 40) || this._linkHost(normUrl);
    const list = await this.getUserLinks(userId);
    if (list.length >= this.USER_LINKS_MAX) {
      return { ok: false, msg: '链接夹最多放 ' + this.USER_LINKS_MAX + ' 条' };
    }
    list.unshift({
      id: 'lk_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8),
      title: name,
      url: normUrl,
      createdAt: Date.now(),
    });
    return await this.saveUserLinks(userId, list);
  },

  /** 修改一个链接 */
  async updateUserLink(userId, id, title, url) {
    const normUrl = this._normalizeLinkUrl(url);
    if (!normUrl) return { ok: false, msg: '请填写有效的 http / https 网址' };
    const name = String(title || '').trim().slice(0, 40) || this._linkHost(normUrl);
    const list = await this.getUserLinks(userId);
    const item = list.find(x => x.id === id);
    if (!item) return { ok: false, msg: '找不到这个链接' };
    item.title = name;
    item.url = normUrl;
    return await this.saveUserLinks(userId, list);
  },

  /** 删除一个链接 */
  async removeUserLink(userId, id) {
    const list = await this.getUserLinks(userId);
    const next = list.filter(x => x.id !== id);
    if (next.length === list.length) return { ok: false, msg: '找不到这个链接' };
    return await this.saveUserLinks(userId, next);
  },

  /**
   * 读取每个头像框的单独价格（config 表 key=frame_prices，JSON 对象 { frameId: price }）。
   * 未配置的框按默认 FRAME_PRICE；-1 表示不可购买；0 表示免费。
   * @returns {Promise<Object<string, number>>}
   */
  async getFramePrices() {
    try {
      const rows = await MF.request('GET', 'config', 'key=eq.frame_prices&limit=1');
      const raw = rows[0] && rows[0].value;
      if (!raw) return {};
      const obj = JSON.parse(raw);
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
      const out = {};
      for (const k of Object.keys(obj)) {
        const p = Number(obj[k]);
        if (k && Number.isInteger(p) && p >= -1 && p <= 99999) out[k] = p;
      }
      return out;
    } catch (e) {
      return {};
    }
  },

  /**
   * 设置单个头像框价格（仅管理员调用；-1 不可购买，0 免费）
   * @param {string} id    - 头像框 id（FRAME_ITEMS 内置 id 或 c_ 开头的自定义 id）
   * @param {number} price - 价格：-1 或 0~99999 的整数
   */
  async setFramePrice(id, price) {
    const fid = String(id || '').trim();
    const p = Number(price);
    if (!fid) return { ok: false, msg: '缺少头像框 id' };
    if (!Number.isInteger(p) || p < -1 || p > 99999) {
      return { ok: false, msg: '价格须为 -1 或 0~99999 的整数' };
    }
    const prices = await this.getFramePrices();
    prices[fid] = p;
    const val = JSON.stringify(prices);
    const rows = await MF.request('GET', 'config', 'key=eq.frame_prices&limit=1');
    if (rows.length > 0) {
      await MF.request('PATCH', 'config', 'key=eq.frame_prices', { value: val });
    } else {
      await MF.request('POST', 'config', undefined, { key: 'frame_prices', value: val });
    }
    return { ok: true, id: fid, price: p };
  },

  /**
   * 上架一个自定义框（仅管理员调用，前端会校验身份）。
   * @param {{name:string, type:'avatar'|'bubble', color:string, style?:string, colors?:string[]}} spec
   *   - style：solid/rainbow/xiuxian/aurora/neon/fire/pulse（头像框和消息框都支持全部样式）
   *   - colors：rainbow/xiuxian/aurora 用的颜色数组（2~6 个 #RRGGBB）
   * @returns {Promise<{ok:boolean, msg?:string, item?:object}>}
   */
  async addCustomFrame(spec) {
    const name = String(spec.name || '').trim().slice(0, 12);
    const type = spec.type === 'bubble' ? 'bubble' : 'avatar';
    const color = String(spec.color || '').trim();
    // 样式白名单与 common.js 的 FRAME_STYLES 保持一致；头像框和消息框都可用全部样式
    const ALLOWED_STYLES = ['solid', 'rainbow', 'xiuxian', 'aurora', 'neon', 'fire', 'pulse'];
    const style = ALLOWED_STYLES.indexOf(spec.style) >= 0 ? spec.style : 'solid';
    if (!name) return { ok: false, msg: '请填写框的名字' };
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) return { ok: false, msg: '颜色格式不正确' };

    // 校验多色数组（rainbow/xiuxian/aurora 需要 2~6 个合法颜色）
    let colors = [];
    if (style === 'rainbow' || style === 'xiuxian' || style === 'aurora') {
      colors = (Array.isArray(spec.colors) ? spec.colors : [])
        .map(c => String(c || '').trim())
        .filter(c => /^#[0-9a-fA-F]{6}$/.test(c));
      if (colors.length < 2) return { ok: false, msg: '多色/光效至少需要 2 个颜色' };
      if (colors.length > 6) colors = colors.slice(0, 6);
    }

    const list = await this.getCustomFrames();
    if (list.length >= 30) return { ok: false, msg: '自定义框最多 30 个，请先下架一些' };
    // 生成唯一 id：c_ + 时间戳 + 随机后缀
    const id = 'c_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const item = { id, name, type, color, style };
    if (colors.length) item.colors = colors;
    list.push(item);
    await this._saveCustomFrames(list);
    return { ok: true, item };
  },

  /**
   * 下架一个自定义框（仅管理员调用）。
   * @param {string} id - 框 id
   */
  async removeCustomFrame(id) {
    const list = await this.getCustomFrames();
    const next = list.filter(f => f.id !== id);
    if (next.length === list.length) return { ok: false, msg: '框不存在' };
    await this._saveCustomFrames(next);
    return { ok: true };
  },

  /**
   * 查询任务状态（服务端按真实数据判定，防伪造进度）
   * @returns {Promise<{tasks: Object<string, {done:boolean, claimed:boolean}>}>}
   */
  async getTaskState(userId) {
    return MF._api('/api/task_state', { userId });
  },

  /** 领取任务奖励的限定头像框（服务端原子判重 + 条件校验） */
  async claimTask(userId, taskId) {
    return MF._api('/api/claim_task', { userId, taskId });
  },

  // ---------- 股票 ----------

  /**
   * 读取当前股价（存 config 表）。第一次访问时自动初始化股价=5.0。
   * 每天第一次访问会随机小幅波动一次（幅度不超过 STOCK_WAVE_STEP，仍限 3~7）。
   * @returns {Promise<number>} 当前股价（一位小数）
   */
  async getStockPrice() {
    const rows = await MF.request('GET', 'config', "key=eq.stock_price&limit=1");
    const priceRow = rows[0];
    const dateRows = await MF.request('GET', 'config', "key=eq.stock_date&limit=1");
    const dateRow = dateRows[0];

    const today = todayStr();
    let price = priceRow ? parseFloat(priceRow.value) : STOCK_INIT_PRICE;

    // 今天还没波动过 → 随机小幅波动一次
    if (!dateRow || dateRow.value !== today) {
      // 小幅随机：-STOCK_WAVE_STEP ~ +STOCK_WAVE_STEP
      const delta = (Math.random() * 2 - 1) * STOCK_WAVE_STEP;
      price = Math.round((price + delta) * 10) / 10;
      // 夹在 3~7 之间
      price = Math.max(STOCK_MIN, Math.min(STOCK_MAX, price));
      price = Math.round(price * 10) / 10;

      // 写回价格 + 日期
      if (priceRow) {
        await MF.request('PATCH', 'config', 'key=eq.stock_price', { value: String(price) });
      } else {
        await MF.request('POST', 'config', undefined, { key: 'stock_price', value: String(price) });
      }
      if (dateRow) {
        await MF.request('PATCH', 'config', 'key=eq.stock_date', { value: today });
      } else {
        await MF.request('POST', 'config', undefined, { key: 'stock_date', value: today });
      }
    }
    return price;
  },

  /**
   * 大管理手动设置股价。
   * 写回 config 表 stock_price，并同步更新 stock_date 为今天，
   * 避免当天又被随机波动覆盖掉。
   * @param {number} newPrice 目标股价（会夹在 STOCK_MIN~STOCK_MAX 之间）
   * @returns {Promise<{ok, msg?, price?}>}
   */
  async setStockPrice(newPrice) {
    let p = parseFloat(newPrice);
    if (isNaN(p)) return { ok: false, msg: '股价必须是数字' };
    p = Math.round(p * 10) / 10;                     // 保留一位小数
    p = Math.max(STOCK_MIN, Math.min(STOCK_MAX, p));  // 夹在 10~20
    const today = todayStr();

    const rows = await MF.request('GET', 'config', 'key=eq.stock_price&limit=1');
    if (rows.length > 0) {
      await MF.request('PATCH', 'config', 'key=eq.stock_price', { value: String(p) });
    } else {
      await MF.request('POST', 'config', undefined, { key: 'stock_price', value: String(p) });
    }
    // 同步日期，避免当天又随机波动
    const dateRows = await MF.request('GET', 'config', 'key=eq.stock_date&limit=1');
    if (dateRows.length > 0) {
      await MF.request('PATCH', 'config', 'key=eq.stock_date', { value: today });
    } else {
      await MF.request('POST', 'config', undefined, { key: 'stock_date', value: today });
    }
    return { ok: true, price: p };
  },

  /**
   * 买入股票：按当前股价成交，扣金币 + 持股数 +count
   * @param {string} userId
   * @param {number} count   - 买入股数
   * @param {number} price   - 当前股价（由前端先 getStockPrice 拿到，保证买卖同价）
   * @returns {Promise<{ok, msg?, coins?, stockCount?}>}
   */
  async buyStock(userId, count, price) {
    count = count || 1;
    const rows = await MF.request('GET', 'users',
      'id=eq.' + encodeURIComponent(userId) + '&select=coins,stock_count&limit=1');
    const u = rows[0];
    if (!u) return { ok: false, msg: '用户不存在' };
    const cur = (typeof u.coins === 'number') ? u.coins : 0;
    const stockCount = (typeof u.stock_count === 'number') ? u.stock_count : 0;
    // 成交额保留一位小数（股价本身是一位小数）
    const cost = Math.round(price * count * 10) / 10;
    if (cur < cost) return { ok: false, msg: '金币不足，买 ' + count + ' 股需要 ' + cost + ' 金币' };
    const newCoins = Math.round((cur - cost) * 10) / 10;
    const newStock = stockCount + count;
    await MF.request('PATCH', 'users',
      'id=eq.' + encodeURIComponent(userId),
      { coins: newCoins, stock_count: newStock }
    );
    return { ok: true, coins: newCoins, stockCount: newStock };
  },

  /**
   * 卖出股票：按当前股价成交，加金币 + 持股数 -count
   * @returns {Promise<{ok, msg?, coins?, stockCount?, gain?}>}
   */
  async sellStock(userId, count, price) {
    count = count || 1;
    const rows = await MF.request('GET', 'users',
      'id=eq.' + encodeURIComponent(userId) + '&select=coins,stock_count&limit=1');
    const u = rows[0];
    if (!u) return { ok: false, msg: '用户不存在' };
    const cur = (typeof u.coins === 'number') ? u.coins : 0;
    const stockCount = (typeof u.stock_count === 'number') ? u.stock_count : 0;
    if (stockCount < count) return { ok: false, msg: '持股不足，你只有 ' + stockCount + ' 股' };
    const gain = Math.round(price * count * 10) / 10;
    const newCoins = Math.round((cur + gain) * 10) / 10;
    const newStock = stockCount - count;
    await MF.request('PATCH', 'users',
      'id=eq.' + encodeURIComponent(userId),
      { coins: newCoins, stock_count: newStock }
    );
    return { ok: true, coins: newCoins, stockCount: newStock, gain };
  },

  /** 获取全部工单（按创建时间倒序，最新的在前） */
  async getTickets() {
    const rows = await MF.request('GET', 'tickets', 'order=created_at.desc&limit=100');
    return rows.map(t => this._mapTicket(t));
  },

  /** 把云端行转成工单对象 */
  _mapTicket(t) {
    return {
      id: t.id,
      content: t.content,
      authorName: t.author_name,
      authorId: t.author_id,
      status: t.status || 'pending', // pending（待处理）/ adopted（已采纳）
      createdAt: t.created_at ? new Date(t.created_at).getTime() : 0,
    };
  },

  /**
   * 提交一条工单（更新建议，可附带一张已上传的图片）
   * 图片 URL 以独立一行追加在 content 末尾，渲染时识别成本站图片显示，无需改表。
   * @param {object} author - 当前用户对象（含 id/username）
   * @param {string} content - 文字正文（≤400 字）
   * @param {string} imageUrl - 可选的本站图片 URL
   */
  async addTicket(author, content, imageUrl) {
    content = String(content || '').trim();
    if (content.length > TICKET_MAX_LEN) throw new Error('工单最多 400 字');
    const img = String(imageUrl || '').trim();
    const finalContent = img ? (content ? content + '\n' + img : img) : content;
    if (!finalContent) throw new Error('请写下建议或附带图片');
    const rows = await MF.request('POST', 'tickets', undefined, {
      content: finalContent,
      author_id: author.id,
      author_name: author.username,
      status: 'pending',
      // created_at 不填，数据库自动用服务器时间
    });
    // 超出 100 条上限时，清掉最旧的工单
    this._trimTickets().catch(() => {});
    return this._mapTicket(rows[0]);
  },

  /** 工单超过 100 条时，删掉最旧的多余工单（保持最多 100 条） */
  async _trimTickets() {
    const overflow = await MF.request(
      'GET', 'tickets',
      'order=created_at.desc&offset=' + TICKET_MAX_COUNT + '&select=id&limit=500'
    );
    if (overflow.length === 0) return;
    const idList = overflow.map(row => '"' + row.id + '"').join(',');
    await MF.request('DELETE', 'tickets', 'id=in.(' + encodeURIComponent(idList) + ')');
  },

  /**
   * 采纳工单：把工单标记为已采纳，并给提出者 +10 金币。
   * （修复：仅大管理 super_admin 可操作，加身份校验双保险）
   * @param {string} ticketId
   * @param {object} operator - 当前操作者用户对象（校验是否大管理）
   * @returns {Promise<{coins: number}>} 提出者的新金币数
   */
  async adoptTicket(ticketId, operator) {
    if (!operator || !operator.isSuperAdmin) throw new Error('只有大管理才能采纳工单');
    const rows = await MF.request('GET', 'tickets',
      'id=eq.' + encodeURIComponent(ticketId) + '&limit=1');
    const t = rows[0];
    if (!t) throw new Error('工单不存在');
    if (t.status === 'adopted') throw new Error('这条工单已经采纳过了');

    // 1. 标记采纳
    await MF.request('PATCH', 'tickets',
      'id=eq.' + encodeURIComponent(ticketId),
      { status: 'adopted' }
    );
    // 2. 给提出者加金币（先读当前值再写，避免覆盖）
    const ur = await MF.request('GET', 'users',
      'id=eq.' + encodeURIComponent(t.author_id) + '&select=coins&limit=1');
    const cur = (ur[0] && typeof ur[0].coins === 'number') ? ur[0].coins : 0;
    const newCoins = cur + TICKET_REWARD;
    await MF.request('PATCH', 'users',
      'id=eq.' + encodeURIComponent(t.author_id),
      { coins: newCoins }
    );
    return { coins: newCoins };
  },

  /** 删除一条工单（仅大管理 super_admin 可操作） */
  async deleteTicket(ticketId, operator) {
    if (!operator || !operator.isSuperAdmin) throw new Error('只有大管理才能删除工单');
    await MF.request('DELETE', 'tickets', 'id=eq.' + encodeURIComponent(ticketId));
    return true;
  },

  /**
   * 撤回工单：只能撤回自己的、且未被采纳的工单
   * @param {string} ticketId
   * @param {string} authorId - 当前用户 id，校验是否本人提交
   */
  async withdrawTicket(ticketId, authorId) {
    const rows = await MF.request('GET', 'tickets',
      'id=eq.' + encodeURIComponent(ticketId) + '&limit=1');
    const t = rows[0];
    if (!t) throw new Error('工单不存在');
    if (t.author_id !== authorId) throw new Error('只能撤回自己的工单');
    if (t.status === 'adopted') throw new Error('已采纳的工单不能撤回');
    await MF.request('DELETE', 'tickets', 'id=eq.' + encodeURIComponent(ticketId));
    return true;
  },

  // ---------- 用户管理（管理员） ----------

  /** 更新用户字段（封禁/解封/禁言都用它） */
  async _updateUser(userId, patch) {
    await MF.request(
      'PATCH', 'users',
      'id=eq.' + encodeURIComponent(userId),
      patch
    );
  },

  /**
   * 修改用户名：检查重名后再 PATCH
   * @param {string} userId
   * @param {string} newName
   * @throws {Error} 用户名已存在 / 长度不合法
   */
  async updateUsername(userId, newName) {
    const name = String(newName || '').trim();
    if (name.length < 2 || name.length > 12) throw new Error('用户名需 2~12 个字');
    // 检查是否被占用
    const exist = await MF.request(
      'GET', 'users',
      'username=eq.' + encodeURIComponent(name) + '&select=id&limit=1'
    );
    if (exist.length > 0) throw new Error('用户名已存在');
    await this._updateUser(userId, { username: name });
    return name;
  },

  /**
   * 消耗一张改名卡：改名成功后扣 1 张卡
   * @param {string} userId
   * @returns {Promise<number>} 剩余改名卡数量
   */
  async consumeRenameCard(userId) {
    const rows = await MF.request('GET', 'users',
      'id=eq.' + encodeURIComponent(userId) + '&select=rename_cards&limit=1');
    const u = rows[0];
    const cards = (u && typeof u.rename_cards === 'number') ? u.rename_cards : 0;
    if (cards <= 0) throw new Error('改名卡不足，请先到商店购买');
    const left = cards - 1;
    await MF.request('PATCH', 'users',
      'id=eq.' + encodeURIComponent(userId),
      { rename_cards: left }
    );
    return left;
  },

  /**
   * 更新个人简介：最多 300 字
   * @param {string} userId
   * @param {string} bio
   * @returns {Promise<string>} 规范化后的简介
   */
  async updateBio(userId, bio) {
    const text = String(bio || '').trim();
    if (text.length > 300) throw new Error('简介最多 300 字');
    await this._updateUser(userId, { bio: text });
    return text;
  },

  /**
   * 修改密码：验证当前密码后更新（密码用 SHA-256 哈希，走服务端校验）
   * @param {string} userId
   * @param {string} oldPassword
   * @param {string} newPassword
   */
  async updatePassword(userId, oldPassword, newPassword) {
    if (!oldPassword || !newPassword) throw new Error('请填写完整');
    if (newPassword.length < 2) throw new Error('新密码至少 2 位');
    // 改密码走服务端 /api/update_password（服务端校验旧密码，不暴露密码列给前端）
    let res;
    try {
      res = await fetch(SUPABASE_BASE + '/api/update_password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Write-Key': CLOUD_CONFIG.WRITE_KEY || '',
        },
        body: JSON.stringify({ userId, oldPassword, newPassword }),
      });
    } catch (e) {
      throw new Error('网络连接失败，无法修改密码');
    }
    let result;
    try {
      result = await res.json();
    } catch (e) {
      throw new Error('修改密码失败 (' + res.status + ')');
    }
    if (!result.ok) throw new Error(result.msg || '修改密码失败');
    return true;
  },

  /**
   * 在线心跳：把自己的 last_seen_at 更新为当前时间。
   * 别人渲染列表时拿当前时间和这个值比较，差距小就算在线。
   * 老数据库没 last_seen_at 列时会报错，这里静默吞掉——
   * 心跳失败不影响主流程，下次拉用户列表时这列还是旧值/0，按离线显示而已。
   */
  async updateHeartbeat(userId) {
    try {
      await MF.request(
        'PATCH', 'users',
        'id=eq.' + encodeURIComponent(userId),
        { last_seen_at: Date.now() }
      );
    } catch (e) { /* 老库没这列或网络抖动，忽略 */ }
  },

  /**
   * 上传头像：
   * 图片存自建文件服务的 avatars 桶，路径 = avatars/{userId}.{ext}（同用户覆盖），
   * 再把公开 URL 写进 users.avatar_url。全班级拉用户列表时就能看到这张图。
   * @param {string} userId - 用户 ID
   * @param {File}   file   - 图片文件
   * @returns {Promise<string>} 头像的公开 URL
   */
  async uploadAvatar(userId, file) {
    if (file.size > AVATAR_MAX_SIZE) {
      throw new Error('头像不能超过 2MB');
    }
    if (!/^image\//.test(file.type)) {
      throw new Error('只能上传图片文件');
    }
    // 根据 MIME 推断扩展名（没认出来的用 jpg），让浏览器能正确识别
    const extMap = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp' };
    const ext = extMap[file.type] || 'jpg';
    const path = 'avatars/' + userId + '.' + ext;

    // 头像桶和文件互传桶是分开的，_storageUrl 里写死了 FILE_BUCKET，这里单独拼 URL
    const url = SUPABASE_BASE + '/storage/v1/object/' + AVATAR_BUCKET + '/' + path;
    const headers = {
      'Authorization': 'Bearer ' + CLOUD_CONFIG.SUPABASE_ANON_KEY,
      'apikey': CLOUD_CONFIG.SUPABASE_ANON_KEY,
      'Content-Type': file.type || 'application/octet-stream',
      'x-upsert': 'true', // 同路径覆盖旧头像
    };

    // 第一步：上传图片到 Storage
    const res = await fetch(url, { method: 'POST', headers, body: file });
    if (!res.ok) {
      throw new Error('头像上传失败 (' + res.status + ')');
    }

    // 第二步：把公开 URL 写进数据库（加时间戳参数防止旧图缓存）
    const publicUrl = url + '?t=' + Date.now();
    try {
      await MF.request('PATCH', 'users',
        'id=eq.' + encodeURIComponent(userId),
        { avatar_url: publicUrl }
      );
    } catch (e) {
      // 数据库写失败 → 删掉刚上传的图，避免残留
      fetch(url, { method: 'DELETE', headers }).catch(() => {});
      throw new Error('保存头像信息失败：' + e.message);
    }

    return publicUrl;
  },

  /**
   * 清除头像：把 avatar_url 置空，回到颜色方块+首字母。
   * 图片文件本身不删（Storage 里的旧图留着无害，同用户下次上传会覆盖）。
   * @param {string} userId
   * @param {string} url - 要写入的 avatar_url（空字符串 = 清除）
   */
  async updateUserAvatarUrl(userId, url) {
    await MF.request('PATCH', 'users',
      'id=eq.' + encodeURIComponent(userId),
      { avatar_url: url }
    );
  },

  /**
   * 上传群聊标志图片：
   * 图片存 avatars 桶的 group-icons/ 子目录，路径 = group-icons/{groupId}.{ext}，
   * 再把公开 URL 写进 groups.icon。
   * @param {string} groupId - 群聊 ID
   * @param {File}   file    - 图片文件
   * @returns {Promise<string>} 标志图片的公开 URL
   */
  async uploadGroupIcon(groupId, file) {
    if (file.size > GROUP_ICON_MAX_SIZE) {
      throw new Error('群聊标志不能超过 1MB');
    }
    if (!/^image\//.test(file.type)) {
      throw new Error('只能上传图片文件');
    }
    const extMap = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp' };
    const ext = extMap[file.type] || 'jpg';
    const path = 'group-icons/' + groupId + '.' + ext;

    const url = SUPABASE_BASE + '/storage/v1/object/' + AVATAR_BUCKET + '/' + path;
    const headers = {
      'Authorization': 'Bearer ' + CLOUD_CONFIG.SUPABASE_ANON_KEY,
      'apikey': CLOUD_CONFIG.SUPABASE_ANON_KEY,
      'Content-Type': file.type || 'application/octet-stream',
      'x-upsert': 'true',
    };

    const res = await fetch(url, { method: 'POST', headers, body: file });
    if (!res.ok) {
      throw new Error('标志上传失败 (' + res.status + ')');
    }

    const publicUrl = url + '?t=' + Date.now();
    try {
      await MF.request('PATCH', 'groups',
        'id=eq.' + encodeURIComponent(groupId),
        { icon: publicUrl }
      );
    } catch (e) {
      fetch(url, { method: 'DELETE', headers }).catch(() => {});
      throw new Error('保存标志失败：' + e.message);
    }

    return publicUrl;
  },

  /** 清除群聊标志：icon 置空 */
  async clearGroupIcon(groupId) {
    await MF.request('PATCH', 'groups',
      'id=eq.' + encodeURIComponent(groupId),
      { icon: null }
    );
  },

  /**
   * 上传聊天图片：
   * 图片存 avatars 桶的 chat-images/ 子目录，路径 = chat-images/{随机token}.{ext}，
   * 返回公开 URL（后续作为 image 消息的 content 存进 messages 表）。
   * @param {File} file - 图片文件
   * @returns {Promise<string>} 图片公开 URL
   */
  async uploadChatImage(file) {
    if (file.size > IMAGE_MAX_SIZE) {
      throw new Error('图片不能超过 1MB');
    }
    if (!/^image\//.test(file.type)) {
      throw new Error('只能上传图片文件');
    }
    const extMap = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp' };
    const ext = extMap[file.type] || 'jpg';
    const token = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    const path = 'chat-images/' + token + '.' + ext;

    const url = SUPABASE_BASE + '/storage/v1/object/' + IMAGE_BUCKET + '/' + path;
    const headers = {
      'Authorization': 'Bearer ' + CLOUD_CONFIG.SUPABASE_ANON_KEY,
      'apikey': CLOUD_CONFIG.SUPABASE_ANON_KEY,
      'Content-Type': file.type || 'application/octet-stream',
    };

    const res = await fetch(url, { method: 'POST', headers, body: file });
    if (!res.ok) {
      throw new Error('图片上传失败 (' + res.status + ')');
    }
    return url;
  },

  /**
   * 上传聊天视频：
   * 视频存 avatars 桶的 chat-videos/ 子目录，路径 = chat-videos/{随机token}.{ext}，
   * 返回公开 URL（作为 video 消息的 content 存进 messages 表）。
   * @param {File} file - 视频文件（<1MB）
   * @returns {Promise<string>} 视频公开 URL
   */
  async uploadChatVideo(file) {
    if (file.size > VIDEO_MAX_SIZE) {
      throw new Error('视频不能超过 1MB');
    }
    if (!/^video\//.test(file.type)) {
      throw new Error('只能上传视频文件');
    }
    const extMap = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/ogg': 'ogv', 'video/quicktime': 'mov' };
    const ext = extMap[file.type] || 'mp4';
    const token = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    const path = 'chat-videos/' + token + '.' + ext;

    const url = SUPABASE_BASE + '/storage/v1/object/' + IMAGE_BUCKET + '/' + path;
    const headers = {
      'Authorization': 'Bearer ' + CLOUD_CONFIG.SUPABASE_ANON_KEY,
      'apikey': CLOUD_CONFIG.SUPABASE_ANON_KEY,
      'Content-Type': file.type || 'application/octet-stream',
    };

    const res = await fetch(url, { method: 'POST', headers, body: file });
    if (!res.ok) {
      throw new Error('视频上传失败 (' + res.status + ')');
    }
    return url;
  },

  /**
   * 上传聊天语音/音频：
   * 存 avatars 桶的 chat-audio/ 子目录，返回公开 URL（作为 audio 消息的 content）。
   * 支持本地音频文件与 MediaRecorder 录出的 Blob（mime 形如 audio/webm;codecs=opus）。
   * @param {Blob|File} file - 音频文件 or 录音 Blob（≤1MB）
   * @returns {Promise<string>} 音频公开 URL
   */
  async uploadChatAudio(file) {
    if (!file) throw new Error('没有音频文件');
    if (file.size > AUDIO_MAX_SIZE) {
      throw new Error('语音/音频不能超过 1MB');
    }
    const mime = String(file.type || '').toLowerCase();
    const nameExt = (file.name ? String(file.name).split('.').pop() : '').toLowerCase();
    const mimeExtMap = {
      'audio/mpeg': 'mp3', 'audio/mp3': 'mp3',
      'audio/wav': 'wav', 'audio/wave': 'wav', 'audio/x-wav': 'wav',
      'audio/ogg': 'ogg', 'application/ogg': 'ogg',
      'audio/webm': 'webm',
      'audio/mp4': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'm4a',
      'audio/flac': 'flac', 'audio/x-flac': 'flac',
    };
    // 主用 MIME 判断，Blob 无 type 时回退文件名扩展名
    let ext = mime.split(';')[0].trim() in mimeExtMap ? mimeExtMap[mime.split(';')[0].trim()] : '';
    if (!ext) {
      const allowedExt = ['mp3', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'flac', 'webm'];
      if (allowedExt.includes(nameExt)) ext = nameExt === 'oga' || nameExt === 'opus' ? 'ogg' : nameExt;
    }
    if (!ext) throw new Error('只能上传音频文件（mp3 / wav / m4a / ogg / webm / flac）');

    const token = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    const path = 'chat-audio/' + token + '.' + ext;
    const url = SUPABASE_BASE + '/storage/v1/object/' + IMAGE_BUCKET + '/' + path;
    const contentType = file.type || (ext === 'mp3' ? 'audio/mpeg' : 'audio/' + ext);
    const headers = {
      'Authorization': 'Bearer ' + CLOUD_CONFIG.SUPABASE_ANON_KEY,
      'apikey': CLOUD_CONFIG.SUPABASE_ANON_KEY,
      'Content-Type': contentType,
    };

    const res = await fetch(url, { method: 'POST', headers, body: file });
    if (!res.ok) {
      throw new Error('音频上传失败 (' + res.status + ')');
    }
    return url;
  },

  /**
   * 上传聊天文件（≤1MB，存 avatars/chat-files/；html/md 在聊天内直接渲染）
   * @param {File} file
   * @returns {Promise<{url:string, name:string, size:number, ext:string}>}
   */
  async uploadChatFile(file) {
    if (!file) throw new Error('没有选择文件');
    if (file.size > FILE_MAX_SIZE) throw new Error('文件不能超过 1MB');
    const name = String(file.name || '未命名文件').slice(0, 80);
    const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : '';
    // 允许的扩展名白名单：文本 / 代码 / 文档 / 压缩包 / 图片（html、md 会自动预览）
    const allowed = new Set([
      'html', 'htm', 'md', 'markdown', 'txt', 'json', 'csv', 'xml', 'css', 'js', 'ts', 'jsx', 'tsx',
      'py', 'cpp', 'c', 'h', 'hpp', 'java', 'go', 'rs', 'sql', 'sh', 'ini', 'yaml', 'yml',
      'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'zip', 'rar', '7z', 'tar', 'gz',
      'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico',
    ]);
    if (!allowed.has(ext)) throw new Error('不支持的文件类型：.' + (ext || '未知'));

    const token = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    const path = 'chat-files/' + token + '.' + ext;
    const url = SUPABASE_BASE + '/storage/v1/object/' + IMAGE_BUCKET + '/' + path;
    const mimeMap = {
      html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
      md: 'text/markdown; charset=utf-8', markdown: 'text/markdown; charset=utf-8',
      txt: 'text/plain; charset=utf-8', json: 'application/json; charset=utf-8',
      csv: 'text/csv; charset=utf-8', xml: 'application/xml; charset=utf-8',
      css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8',
      svg: 'image/svg+xml', pdf: 'application/pdf',
      zip: 'application/zip', '7z': 'application/x-7z-compressed', rar: 'application/x-rar-compressed',
    };
    const contentType = mimeMap[ext] || file.type || 'application/octet-stream';
    const headers = {
      'Authorization': 'Bearer ' + CLOUD_CONFIG.SUPABASE_ANON_KEY,
      'apikey': CLOUD_CONFIG.SUPABASE_ANON_KEY,
      'Content-Type': contentType,
    };
    const res = await fetch(url, { method: 'POST', headers, body: file });
    if (!res.ok) throw new Error('文件上传失败 (' + res.status + ')');
    return { url, name, size: file.size, ext };
  },

  async banUser(userId) {
    await this._updateUser(userId, { banned: true });
  },  async unbanUser(userId) {
    await this._updateUser(userId, { banned: false, mute_until: null });
  },

  /** 设置禁言（minutes 分钟后自动失效，由前端判断过期） */
  async muteUser(userId, minutes) {
    await this._updateUser(userId, { mute_until: Date.now() + minutes * 60 * 1000 });
  },

  /** 读取服务端最新的禁言到期时间（被自动禁言后即时同步本地状态） */
  async getMuteUntil(userId) {
    const rows = await MF.request('GET', 'users', 'id=eq.' + encodeURIComponent(userId) + '&limit=1');
    return rows[0] ? (rows[0].mute_until || null) : null;
  },

  /**
   * 设置用户身份（仅大管理可调用，权限由页面侧校验）
   * role: 'user' / 'developer' / 'admin' / 'super_admin'
   * is_admin 同步写入，保证旧逻辑（管理页进入校验等）继续有效。
   */
  async setUserRole(userId, role) {
    if (!USER_ROLES[role]) throw new Error('未知的身份类型：' + role);
    const isAdmin = role === 'admin' || role === 'super_admin';
    try {
      await MF.request(
        'PATCH', 'users',
        'id=eq.' + encodeURIComponent(userId),
        { role, is_admin: isAdmin }
      );
    } catch (e) {
      // 老数据库还没加 role 列：只更新 is_admin，并提示去执行升级 SQL
      if (String(e.message).includes('role')) {
        await this._updateUser(userId, { is_admin: isAdmin });
        throw new Error('数据库还没有 role 字段，请先在 Supabase 执行《Supabase接入指南.md》v1.5 升级 SQL（当前仅同步了管理员权限）');
      }
      throw e;
    }
  },

  /**
   * 永久删除用户及其全部聊天记录（不可恢复！）
   * 做法：先删掉该用户发过的所有消息（包括总群和私聊），
   * 再解散他创建的所有群聊、移除他的群成员身份，最后删用户本身。
   * @param {string} userId
   */
  async deleteUserPermanently(userId) {
    // 第一步：删除该用户发送的所有消息（按 sender_id 匹配，总群/私聊都覆盖）
    await MF.request(
      'DELETE', 'messages',
      'sender_id=eq.' + encodeURIComponent(userId)
    );
    // 第二步：删除该用户提交的所有工单
    await MF.request(
      'DELETE', 'tickets',
      'author_id=eq.' + encodeURIComponent(userId)
    ).catch(() => {});
    // 第三步：解散该用户作为群主创建的所有群聊（含成员关系和群消息）
    const ownedGroups = await MF.request('GET', 'groups',
      'owner_id=eq.' + encodeURIComponent(userId) + '&select=id'
    ).catch(() => []);
    for (const g of ownedGroups) {
      const grpChatId = 'grp_' + g.id;
      await MF.request('DELETE', 'group_members',
        'group_id=eq.' + encodeURIComponent(g.id)).catch(() => {});
      await MF.request('DELETE', 'messages',
        'chat_id=eq.' + encodeURIComponent(grpChatId)).catch(() => {});
      await MF.request('DELETE', 'groups',
        'id=eq.' + encodeURIComponent(g.id)).catch(() => {});
    }
    // 第四步：移除该用户在所有群聊里的成员身份（他加入但没建的群）
    await MF.request(
      'DELETE', 'group_members',
      'user_id=eq.' + encodeURIComponent(userId)
    ).catch(() => {});
    // 第五步：删除用户本身
    await MF.request(
      'DELETE', 'users',
      'id=eq.' + encodeURIComponent(userId)
    );
    return true;
  },

  // ---------- 文件互传通道 ----------
  // 文件存自建文件服务的 file-transfer 桶（二进制上传，不走 JSON），数据库只存元信息。
  // Storage 路径格式：channel-{通道号}/{随机token}，token 不可猜测。

  /** 生成随机 token（构成 Storage 路径，防止猜测 URL 下载） */
  _genFileToken() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  },

  /** 构造 Storage API 完整 URL（复用模块顶部算好的 SUPABASE_BASE） */
  _storageUrl(path) {
    return SUPABASE_BASE + '/storage/v1/object/' + FILE_BUCKET + '/' + path;
  },

  /** Storage 请求头（自建文件服务，apikey 占位认证） */
  _storageHeaders(extra) {
    return Object.assign({
      'Authorization': 'Bearer ' + CLOUD_CONFIG.SUPABASE_ANON_KEY,
      'apikey': CLOUD_CONFIG.SUPABASE_ANON_KEY,
    }, extra || {});
  },

  /** 获取全部 5 个通道的状态（不含文件内容，只有元信息） */
  async getFileChannels() {
    const rows = await MF.request('GET', 'file_channels', 'order=id.asc');
    return rows.map(r => {
      const isOccupied = !!r.file_name;
      return {
        id: r.id,
        // 标准化字段（给上层用更直观的字段名）
        file: isOccupied ? {
          name: r.file_name,
          token: r.file_token,
          type: r.file_type,
          size: r.file_size,
          uploaderId: r.uploader_id,
          uploaderName: r.uploader_name,
          createdAt: r.uploaded_at ? new Date(r.uploaded_at).getTime() : null,
        } : null,
        // 保留原字段供内部用
        fileName: r.file_name,
        fileToken: r.file_token,
        fileType: r.file_type,
        fileSize: r.file_size,
        password: r.password,
        uploaderName: r.uploader_name,
        uploadedAt: r.uploaded_at ? new Date(r.uploaded_at).getTime() : null,
        isOccupied,
      };
    });
  },

  /**
   * 上传文件到指定通道
   * @param {number} channelId - 通道号（1~5）
   * @param {File}   file       - 文件对象
   * @param {string} password   - 下载密码
   * @param {object} uploader   - 上传者用户对象 { id, username }
   */
  async uploadFile(channelId, file, password, uploader) {
    if (file.size > MAX_FILE_SIZE) {
      throw new Error('文件超过 20MB 限制');
    }
    // 前置校验：通道已被占用则直接拒绝，避免白传文件到 Storage 产生孤儿。
    // （真正的并发防线在服务端 /api/write 的条件 UPDATE，这里只是快速拦截 + 友好提示。）
    const existing = await MF.request('GET', 'file_channels',
      'id=eq.' + encodeURIComponent(channelId) + '&select=file_name&limit=1');
    if (existing[0] && existing[0].file_name) {
      throw new Error('该通道已有文件，请先下载或清除后再上传');
    }
    const token = this._genFileToken();
    const path = 'channel-' + channelId + '/' + token;

    // 第一步：上传文件到 Storage（二进制 body，不走 JSON）
    const res = await fetch(this._storageUrl(path), {
      method: 'POST',
      headers: this._storageHeaders({
        'Content-Type': file.type || 'application/octet-stream',
        'x-upsert': 'true', // 同路径覆盖（token 随机，实际不会冲突）
      }),
      body: file,
    });
    if (!res.ok) {
      const err = await res.text().catch(() => '');
      throw new Error('文件上传失败 (' + res.status + ')');
    }

    // 第二步：更新数据库（记录文件元信息 + 密码）
    try {
      await MF.request('PATCH', 'file_channels',
        'id=eq.' + channelId,
        {
          file_name: file.name,
          file_token: token,
          file_type: file.type || 'application/octet-stream',
          file_size: file.size,
          password: password,
          uploader_id: uploader && uploader.id,
          uploader_name: uploader && uploader.username,
          uploaded_at: new Date().toISOString(),
        }
      );
    } catch (e) {
      // 数据库更新失败 → 删掉已上传的 Storage 文件，避免残留
      fetch(this._storageUrl(path), {
        method: 'DELETE',
        headers: this._storageHeaders(),
      }).catch(() => {});
      // 服务端 409：通道已被并发抢占，直接透传友好提示
      if (/通道已被占用/.test(e.message)) throw e;
      throw new Error('保存文件信息失败：' + e.message);
    }

    return true;
  },

  /**
   * 下载文件：验证密码后，用 fetch 拉取文件内容（blob），返回给前端触发下载。
   * 这样前端能可靠知道「文件已完整拿到」的时机，随后立即清空通道、彻底删除文件，无残留。
   * @param {number} channelId
   * @param {string} password
   * @returns {{blob: Blob, fileName: string, fileType: string}}
   */
  async downloadFile(channelId, password) {
    // 先从数据库获取通道信息 + 验证密码
    const rows = await MF.request('GET', 'file_channels',
      'id=eq.' + channelId + '&limit=1');
    const ch = rows[0];
    if (!ch || !ch.file_name) throw new Error('该通道没有文件');
    if (password !== ch.password) throw new Error('密码错误');

    // 拼 Storage URL，用 fetch 拉取（不用 ?download=，直接拿原始字节）
    const path = 'channel-' + channelId + '/' + ch.file_token;
    const url = this._storageUrl(path);

    const res = await fetch(url, {
      headers: this._storageHeaders(),
    });
    if (!res.ok) throw new Error('文件读取失败 (' + res.status + ')');
    const blob = await res.blob();

    return { blob, fileName: ch.file_name, fileType: ch.file_type };
  },

  /**
   * 清空指定通道（管理员手动 / 下载后自动 / 过期清理 都调这个）
   * 删除 Storage 里的文件 + 清除数据库里的元信息
   */
  async clearChannel(channelId) {
    // 先查通道有没有文件（需要 token 才能拼 Storage 路径删文件）
    const rows = await MF.request('GET', 'file_channels',
      'id=eq.' + channelId + '&limit=1');
    const ch = rows[0];

    if (ch && ch.file_token) {
      // 删除 Storage 里的文件（失败不阻塞，可能已经被删了）
      const path = 'channel-' + channelId + '/' + ch.file_token;
      await fetch(this._storageUrl(path), {
        method: 'DELETE',
        headers: this._storageHeaders(),
      }).catch(() => {});
    }

    // 清除数据库记录（全部置空，通道变回空闲）
    await MF.request('PATCH', 'file_channels',
      'id=eq.' + channelId,
      {
        file_name: null,
        file_token: null,
        file_type: null,
        file_size: null,
        password: null,
        uploader_id: null,
        uploader_name: null,
        uploaded_at: null,
      }
    );
    return true;
  },

  /** 清理过期通道（上传超过 3 天未领取的自动清除） */
  async cleanExpiredChannels() {
    const expireTime = new Date(Date.now() - FILE_EXPIRE_MS).toISOString();
    const rows = await MF.request('GET', 'file_channels',
      'file_name=not.is.null&uploaded_at=lt.' + encodeURIComponent(expireTime));
    for (const ch of rows) {
      await this.clearChannel(ch.id);
    }
    return rows.length;
  },

  // ---------- 群聊 ----------

  /** 把云端群聊行(snake_case)转成页面对象 */
  _mapGroup(g) {
    return {
      id: g.id,
      name: g.name,
      icon: g.icon || '',
      ownerId: g.owner_id,
      inviteCode: g.invite_code || '',
      createdAt: g.created_at || 0,
      memberCount: (typeof g.member_count === 'number') ? g.member_count : 0,
    };
  },

  /** 生成随机邀请码（8 位字母数字，去易混字符） */
  _genInviteCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s = '';
    for (let i = 0; i < 8; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  },

  /**
   * 创建群聊
   * @param {string} name    - 群名
   * @param {object} creator - 创建者用户对象 { id, username }
   * @returns {Promise<{ok, msg?, group?}>}
   */
  async createGroup(name, creator) {
    name = String(name || '').trim();
    if (!name) return { ok: false, msg: '群名不能为空' };
    if (name.length > 20) return { ok: false, msg: '群名最多 20 字' };
    // 检查该用户已创建的群数
    const owned = await MF.request('GET', 'groups',
      'owner_id=eq.' + encodeURIComponent(creator.id) + '&select=id');
    if (owned.length >= GROUP_MAX_PER_USER) {
      return { ok: false, msg: '你最多只能创建 ' + GROUP_MAX_PER_USER + ' 个群聊' };
    }
    // 生成唯一邀请码（重试 5 次防碰撞）
    let inviteCode = this._genInviteCode();
    for (let i = 0; i < 5; i++) {
      const dup = await MF.request('GET', 'groups',
        'invite_code=eq.' + inviteCode + '&select=id');
      if (dup.length === 0) break;
      inviteCode = this._genInviteCode();
    }
    // 创建群
    const rows = await MF.request('POST', 'groups', undefined, {
      name, owner_id: creator.id, invite_code: inviteCode,
    });
    const group = this._mapGroup(rows[0]);
    // 创建者自动入群
    await MF.request('POST', 'group_members', undefined, {
      group_id: group.id, user_id: creator.id,
    });
    return { ok: true, group };
  },

  /**
   * 获取「我」加入的所有群聊（含成员数）
   */
  async getMyGroups(userId) {
    const memberships = await MF.request('GET', 'group_members',
      'user_id=eq.' + encodeURIComponent(userId) + '&select=group_id');
    if (memberships.length === 0) return [];
    const ids = memberships.map(m => m.group_id);
    const groupIds = ids.map(id => '"' + id + '"').join(',');
    const groups = await MF.request('GET', 'groups',
      'id=in.(' + encodeURIComponent(groupIds) + ')&order=created_at.asc');
    return groups.map(g => this._mapGroup(g));
  },

  /** 获取所有群聊（管理员用，用于自动加入） */
  async getAllGroups() {
    const groups = await MF.request('GET', 'groups', 'order=created_at.asc');
    return groups.map(g => this._mapGroup(g));
  },

  /** 获取某个群的成员列表（用户 id 数组） */
  async getGroupMembers(groupId) {
    const rows = await MF.request('GET', 'group_members',
      'group_id=eq.' + encodeURIComponent(groupId) + '&select=user_id');
    return rows.map(r => r.user_id);
  },

  /** 获取某个群的成员数 */
  async getGroupMemberCount(groupId) {
    const rows = await MF.request('GET', 'group_members',
      'group_id=eq.' + encodeURIComponent(groupId) + '&select=user_id');
    return rows.length;
  },

  /**
   * 通过邀请码加入群聊
   * @param {string} inviteCode
   * @param {object} user - 当前用户对象 { id }
   * @returns {Promise<{ok, msg?, group?}>}
   */
  async joinGroupByInvite(inviteCode, user) {
    inviteCode = String(inviteCode || '').trim().toUpperCase();
    if (!inviteCode) return { ok: false, msg: '邀请码不能为空' };
    const rows = await MF.request('GET', 'groups',
      'invite_code=eq.' + inviteCode + '&limit=1');
    const g = rows[0];
    if (!g) return { ok: false, msg: '邀请码无效，群聊不存在' };
    const group = this._mapGroup(g);
    // 是否已在群里
    const exist = await MF.request('GET', 'group_members',
      'group_id=eq.' + encodeURIComponent(group.id) + '&user_id=eq.' + encodeURIComponent(user.id) + '&select=user_id');
    if (exist.length > 0) return { ok: false, msg: '你已经在这个群里了' };
    // 人数上限
    const count = await this.getGroupMemberCount(group.id);
    if (count >= GROUP_MAX_MEMBERS) return { ok: false, msg: '群已满（最多 ' + GROUP_MAX_MEMBERS + ' 人）' };
    await MF.request('POST', 'group_members', undefined, {
      group_id: group.id, user_id: user.id,
    });
    return { ok: true, group };
  },

  /** 管理员自动加入所有群（返回本次新加入的群数） */
  async adminJoinAllGroups(adminId) {
    const groups = await this.getAllGroups();
    let joined = 0;
    for (const g of groups) {
      const exist = await MF.request('GET', 'group_members',
        'group_id=eq.' + encodeURIComponent(g.id) + '&user_id=eq.' + encodeURIComponent(adminId) + '&select=user_id');
      if (exist.length === 0) {
        await MF.request('POST', 'group_members', undefined, {
          group_id: g.id, user_id: adminId,
        });
        joined++;
      }
    }
    return joined;
  },

  /**
   * 退出群聊
   * - 普通成员：删除自己的成员关系即可
   * - 群主：先把群主转让给群里其他成员，再退出；若没有别人则直接解散空群
   * @param {string} groupId - 群 id
   * @param {object} user - 当前用户对象 { id }
   * @returns {Promise<{ok, msg?, transferredTo?, disbanded?}>}
   */
  async leaveGroup(groupId, user) {
    const rows = await MF.request('GET', 'groups',
      'id=eq.' + encodeURIComponent(groupId) + '&select=owner_id&limit=1');
    const group = rows[0];
    if (!group) return { ok: false, msg: '群聊不存在' };

    if (group.owner_id !== user.id) {
      await MF.request('DELETE', 'group_members',
        'group_id=eq.' + encodeURIComponent(groupId) + '&user_id=eq.' + encodeURIComponent(user.id));
      return { ok: true };
    }

    // 群主退出：优先转让给剩下的第一个成员，避免群变成无主孤群
    const members = await this.getGroupMembers(groupId);
    const others = members.filter(id => id !== user.id);
    if (others.length === 0) {
      await this.disbandGroup(groupId, user);
      return { ok: true, disbanded: true };
    }
    await MF.request('PATCH', 'groups',
      'id=eq.' + encodeURIComponent(groupId), { owner_id: others[0] });
    await MF.request('DELETE', 'group_members',
      'group_id=eq.' + encodeURIComponent(groupId) + '&user_id=eq.' + encodeURIComponent(user.id));
    return { ok: true, transferredTo: others[0] };
  },

  /**
   * 群主踢出群成员
   * @param {string} groupId - 群 id
   * @param {string} targetUserId - 被踢用户的 id
   * @param {object} operator - 操作者（群主/管理员）{ id }
   * @returns {Promise<{ok, msg?}>}
   */
  async removeGroupMember(groupId, targetUserId, operator) {
    // 权限校验：只有群主或管理员能踢人
    const rows = await MF.request('GET', 'groups',
      'id=eq.' + encodeURIComponent(groupId) + '&select=owner_id&limit=1');
    const group = rows[0];
    if (!group) return { ok: false, msg: '群聊不存在' };
    const isOwner = group.owner_id === operator.id;
    const isAdmin = operator.isAdmin || operator.isSuperAdmin;
    if (!isOwner && !isAdmin) return { ok: false, msg: '只有群主或管理员能踢人' };
    // 不能踢群主
    if (targetUserId === group.owner_id) return { ok: false, msg: '不能把群主踢出去' };
    await MF.request('DELETE', 'group_members',
      'group_id=eq.' + encodeURIComponent(groupId) + '&user_id=eq.' + encodeURIComponent(targetUserId));
    return { ok: true };
  },

  /**
   * 解散群聊：删除群 + 所有成员关系 + 群内消息
   * @param {string} groupId - 群 id
   * @param {object} operator - 操作者（群主/管理员）{ id }
   * @returns {Promise<{ok, msg?}>}
   */
  async disbandGroup(groupId, operator) {
    const rows = await MF.request('GET', 'groups',
      'id=eq.' + encodeURIComponent(groupId) + '&select=owner_id&limit=1');
    const group = rows[0];
    if (!group) return { ok: false, msg: '群聊不存在' };
    const isOwner = group.owner_id === operator.id;
    const isAdmin = operator.isAdmin || operator.isSuperAdmin;
    if (!isOwner && !isAdmin) return { ok: false, msg: '只有群主或管理员能解散群聊' };
    // 删除成员关系
    await MF.request('DELETE', 'group_members',
      'group_id=eq.' + encodeURIComponent(groupId));
    // 删除群内消息（chatId 前缀 grp_）
    const grpChatId = 'grp_' + groupId;
    await MF.request('DELETE', 'messages',
      'chat_id=eq.' + encodeURIComponent(grpChatId));
    // 删除群本身
    await MF.request('DELETE', 'groups',
      'id=eq.' + encodeURIComponent(groupId));
    return { ok: true };
  },

  // ---------- 留念册（存 config 表，key = memorial-<id>，无需后端加表） ----------
  _memorialKey(id) {
    return 'memorial-' + String(id || '').trim();
  },

  /** 把 config 行里的 JSON 解析成统一的留念对象，过滤坏数据 */
  _mapMemorial(row) {
    try {
      const m = JSON.parse(row.value);
      if (!m || !m.id) return null;
      return {
        id: String(m.id),
        content: String(m.content || '').slice(0, 200),
        imageUrl: String(m.imageUrl || ''),
        authorId: String(m.authorId || ''),
        authorName: String(m.authorName || ''),
        status: (m.status === 'approved' || m.status === 'rejected') ? m.status : 'pending',
        createdAt: Number(m.createdAt) || 0,
        reviewedBy: String(m.reviewedBy || ''),
        reviewedAt: Number(m.reviewedAt) || 0,
      };
    } catch (e) { return null; }
  },

  /** 读取全部留念（审核状态由前端区分：仅 approved 全员可见）
   *  注意：config 表只有 id/key/value，没有 created_at 列，排序由前端按 JSON 里的 createdAt 做 */
  async getMemorials() {
    const rows = await MF.request('GET', 'config',
      'key=like.' + encodeURIComponent('memorial-%') + '&limit=200');
    return rows.map(r => this._mapMemorial(r)).filter(Boolean);
  },

  /** 提交一条留念，初始状态 pending，需管理员审核 */
  async addMemorial(author, content, imageUrl) {
    const text = String(content || '').trim().slice(0, 200);
    const img = String(imageUrl || '').trim();
    if (!text && !img) throw new Error('请写下留言或附带一张图片');
    const id = 'mm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    const item = {
      id, content: text, imageUrl: img,
      authorId: author.id, authorName: author.username,
      status: 'pending', createdAt: Date.now(),
      reviewedBy: '', reviewedAt: 0,
    };
    await MF.request('POST', 'config', undefined, {
      key: this._memorialKey(id), value: JSON.stringify(item),
    });
    return item;
  },

  /** 管理员审核：approved 通过 / rejected 驳回 */
  async reviewMemorial(id, status, admin) {
    const key = this._memorialKey(id);
    const rows = await MF.request('GET', 'config', 'key=eq.' + encodeURIComponent(key) + '&limit=1');
    if (!rows[0]) throw new Error('这条留念不存在');
    const item = this._mapMemorial(rows[0]);
    if (!item) throw new Error('留念数据损坏');
    item.status = status === 'approved' ? 'approved' : 'rejected';
    item.reviewedBy = admin ? admin.id : '';
    item.reviewedAt = Date.now();
    await MF.request('PATCH', 'config', 'key=eq.' + encodeURIComponent(key),
      { value: JSON.stringify(item) });
    return item;
  },

  /** 管理员删除一条留念 */
  async deleteMemorial(id) {
    await MF.request('DELETE', 'config', 'key=eq.' + encodeURIComponent(this._memorialKey(id)));
  },

  // ---------- 论坛（帖子 + 评论，评论 parent_id 表示回复某条评论） ----------
  /** 读取全部帖子（按创建时间倒序，前端再做分类筛选） */
  async getForumPosts() {
    return await MF.request('GET', 'forum_posts', 'order=created_at.desc&limit=200');
  },

  /** 读取全部评论（按时间升序，按 post_id 分组后展示） */
  async getForumComments() {
    return await MF.request('GET', 'forum_comments', 'order=created_at.asc&limit=500');
  },

  /** 发一条帖子：format 为 'markdown' 或 'html' */
  async addForumPost(author, category, title, content, format) {
    const text = String(title || '').trim();
    const body = String(content || '');
    const fmt = format === 'html' ? 'html' : 'markdown';
    if (!text) throw new Error('请填写帖子标题');
    if (text.length > 80) throw new Error('标题最多 80 字');
    if (!body.trim()) throw new Error('请填写帖子内容');
    if (body.length > 10000) throw new Error('正文最多 10000 字');
    const now = Date.now();
    const rows = await MF.request('POST', 'forum_posts', undefined, {
      category: String(category || 'general'),
      title: text,
      content: body,
      format: fmt,
      author_id: author.id,
      author_name: author.username,
      created_at: now,
      updated_at: now,
    });
    return rows[0];
  },

  /** 发表评论或回复评论：parentId 非空表示回复 */
  async addForumComment(author, postId, content, parentId) {
    const body = String(content || '').trim();
    if (!body) throw new Error('请填写评论内容');
    if (body.length > 1000) throw new Error('评论最多 1000 字');
    const rows = await MF.request('POST', 'forum_comments', undefined, {
      post_id: String(postId || ''),
      parent_id: parentId ? String(parentId) : null,
      content: body,
      author_id: author.id,
      author_name: author.username,
      created_at: Date.now(),
    });
    return rows[0];
  },

  /** 删除帖子及其全部评论（DELETE 必须带条件；先清评论避免留下孤儿） */
  async deleteForumPost(postId) {
    const pid = String(postId || '');
    if (!pid) throw new Error('缺少帖子 ID');
    await MF.request('DELETE', 'forum_comments', 'post_id=eq.' + encodeURIComponent(pid));
    await MF.request('DELETE', 'forum_posts', 'id=eq.' + encodeURIComponent(pid));
  },
};
