/* ============================================================
   鹦鹉论坛2.0 · 麻雀输入法（PkIME）
   ------------------------------------------------------------
   为什么需要它：NoiLinux（NOI 考试环境）默认没有中文输入法，
   拼音打出来全是字母。这个面板用虚拟键盘 + 内置拼音词典，
   纯前端实现中文输入，不依赖系统 IME。

   用法：点字母拼拼音 → 上方出候选 → 点候选上屏
        空格键 = 选第一个候选，退格 = 删一个字母
   ============================================================ */

window.PkIME = (function () {

  /* ============================================================
     一、拼音词典
     格式：`拼音 候选字`，用 | 分隔。顺序即候选顺序，常用字放前面。
     覆盖聊天常用字约 900 个。
     ============================================================ */
  var RAW =
    'a 啊阿|ai 爱哎哀挨|an 安按暗岸案|ang 昂|ao 奥熬澳' +
    '|ba 把八吧爸拔罢|bai 白百摆败拜|ban 班半办板版般搬伴扮|bang 帮棒榜绑|bao 包报抱宝保饱暴|bei 被北背倍杯备悲贝|ben 本笨奔|bi 比必笔币闭避毕彼逼|bian 边变便遍编辨|biao 表标|bie 别憋|bing 并病冰兵饼屏|bo 波播博伯薄拨剥|bu 不部步布补捕' +
    '|cai 才菜猜彩采财踩|can 参餐残惨|cang 藏仓|cao 草操|ce 测侧策册|ceng 层曾|cha 查茶差插叉察|chan 产|chang 长常场唱厂尝畅|chao 超朝吵炒|che 车撤彻|chen 陈沉晨趁称|cheng 成城程承乘诚撑|chi 吃持迟尺池赤翅|chong 冲充虫重|chou 抽丑愁臭|chu 出除初楚处触储厨|chuan 传穿船川串|chuang 窗床创|chui 吹垂|chun 春纯|ci 次此词刺磁慈辞|cong 从聪匆葱|cu 粗促醋|cuo 错措' +
    '|da 大打答达搭|dai 带代待戴袋呆贷|dan 但单蛋淡担胆弹|dang 当挡档党|dao 到道倒刀导岛盗|de 的得德|deng 等灯登邓|di 地第低底弟滴敌递抵|dian 点电店典垫|diao 掉调吊钓|die 爹跌叠|ding 定顶订丁钉|diu 丢|dong 动东懂冬洞栋|dou 都豆斗抖|du 读度独毒堵肚渡|duan 段短断端|dui 对队堆|dun 顿蹲盾吨|duo 多夺朵躲' +
    '|e 饿恶额鹅|en 嗯恩|er 二而儿耳尔' +
    '|fa 发法罚乏伐|fan 反饭翻凡犯范烦|fang 方放房防访仿|fei 非飞费肥废|fen 分份粉奋愤|feng 风封峰疯丰|fo 佛|fou 否|fu 服复父付副富妇负附福幅符' +
    '|gai 该改盖概|gan 干感敢赶甘杆|gang 刚钢岗港|gao 高告搞稿糕|ge 个各歌哥格割隔革|gei 给|gen 跟根|geng 更耕|gong 工公共功供宫攻|gou 够狗构购沟|gu 故古顾股骨鼓固估|gua 挂瓜刮|guai 怪拐|guan 关管观官馆惯灌|guang 光广逛|gui 贵归规鬼柜|gun 滚棍|guo 过国果锅郭' +
    '|ha 哈|hai 还海害孩|han 汉喊含寒汗韩|hang 行航|hao 好号毫豪耗|he 和喝合河何盒荷贺|hei 黑嘿|hen 很恨狠|heng 横哼|hong 红宏洪轰|hou 后厚候猴吼|hu 户互呼湖虎护忽糊|hua 话化花画划华|huai 坏怀|huan 换还欢环缓唤|huang 黄慌皇晃谎|hui 会回灰汇挥恢慧毁|hun 混婚昏魂|huo 或活火货获伙祸' +
    '|ji 机几及级记计既即集技急鸡积极己挤季继寄|jia 家加假价架甲佳夹|jian 见间件建简减检键坚尖肩监剑|jiang 讲将江降奖酱|jiao 叫教交脚角焦较娇搅|jie 接结解姐街节借介界阶截洁|jin 今进金近紧尽仅禁劲锦|jing 京经精静竟景敬惊警镜竞|jiu 就九久旧酒救究纠|ju 局举句具剧巨居聚拒距据|juan 卷娟捐|jue 觉决绝掘|jun 军均君俊' +
    '|ka 卡咖|kai 开凯|kan 看砍刊堪|kang 抗康扛|kao 考靠烤|ke 可课克客刻科棵颗渴|ken 肯啃|kong 空控孔恐|kou 口扣|ku 苦哭库裤酷|kua 夸跨|kuai 快块筷|kuan 宽款|kuang 况矿框狂|kui 亏愧|kun 困昆|kuo 扩阔' +
    '|la 拉啦辣蜡|lai 来赖|lan 蓝懒烂拦栏|lang 浪狼朗|lao 老劳牢捞|le 了乐勒|lei 累类雷泪|len 冷|leng 冷愣|li 里理力立利例离李历丽礼厉励粒|lia 俩|lian 连脸练联恋链廉|liang 两亮量良凉辆谅|liao 聊料疗|lie 列烈裂猎|lin 林临邻淋琳|ling 领另令零灵铃岭|liu 六流留刘柳溜|long 龙隆笼|lou 楼漏搂|lu 路录露陆鲁炉鹿|lv 绿律旅虑率履|luan 乱|lue 略|luo 落罗络骆逻' +
    '|ma 吗妈马码骂麻|mai 买卖麦埋迈|man 满慢蛮漫曼|mang 忙盲茫|mao 毛猫冒帽贸矛|me 么|mei 没每美妹煤梅眉媒|men 们门闷|meng 梦猛蒙孟|mi 米密迷秘蜜谜|mian 面免棉眠绵|miao 秒苗妙描庙|mie 灭|min 民敏|ming 名明命鸣|mo 摸摩模魔末莫默墨磨抹|mou 某谋|mu 目木母幕慕牧亩' +
    '|na 那拿哪纳|nai 奶耐乃|nan 难南男楠|nao 脑闹恼|ne 呢|nei 内|nen 嫩|neng 能|ni 你呢尼泥逆妮|nian 年念粘|niang 娘酿|niao 鸟尿|nie 捏|nin 您|ning 宁凝|niu 牛扭纽|nong 弄农浓|nu 奴努怒|nv 女|nuan 暖|nuo 诺挪' +
    '|o 哦|ou 偶欧' +
    '|pa 怕爬啪趴|pai 排拍派牌|pan 盘判盼潘攀|pang 旁胖|pao 跑炮泡抛|pei 配陪培赔佩|pen 盆喷|peng 朋碰棚蓬鹏|pi 批皮匹屁披劈疲|pian 片偏骗篇|piao 票漂飘|pin 品拼贫频|ping 平评瓶屏苹凭|po 破迫泼婆坡颇|pu 普铺扑谱朴' +
    '|qi 起其气期七奇齐骑棋器企弃欺妻戚|qia 恰掐|qian 前钱千签浅欠牵潜歉|qiang 强墙枪抢腔|qiao 桥巧敲悄瞧乔|qie 切且窃茄|qin 亲琴勤侵秦寝|qing 情请清轻青庆晴倾|qiong 穷|qiu 求球秋丘囚|qu 去取区曲趣趋驱渠|quan 全权圈劝泉拳|que 却确缺雀|qun 群裙' +
    '|ran 然燃染|rang 让嚷|rao 绕扰|re 热惹|ren 人认任仁忍|reng 仍扔|ri 日|rong 容荣融熔溶|rou 肉柔揉|ru 如入乳儒|ruan 软阮|rui 锐瑞|run 润|ruo 若弱' +
    '|sa 撒洒|sai 赛塞腮|san 三散伞|sang 桑嗓|sao 扫嫂骚|se 色涩|sen 森|sha 啥沙杀傻纱|shai 晒筛|shan 山闪善衫扇删珊|shang 上商伤尚赏|shao 少烧稍绍勺|she 社设舍射蛇涉摄|shei 谁|shen 什身深神甚审伸申沈|sheng 生声省胜升剩圣盛|shi 是时事十使世市试实识石师失始式士视示适史湿诗拾|shou 手受收首守售授瘦|shu 书数树输熟属术束述舒叔暑鼠蔬|shua 刷|shuai 摔甩帅|shuang 双爽霜|shui 水谁睡税|shun 顺瞬|shuo 说硕|si 四死思私司丝似撕寺|song 送松宋颂|sou 搜艘|su 素速苏诉宿俗塑|suan 算酸蒜|sui 岁虽随碎|sun 孙损笋|suo 所锁缩索' +
    '|ta 他她它塔踏塌|tai 太台抬态泰胎|tan 谈弹探坦摊贪叹碳|tang 堂躺糖汤唐烫|tao 套逃桃讨陶淘|te 特|teng 疼腾藤|ti 题体提替踢梯剃|tian 天田填甜添|tiao 条跳挑调|tie 铁贴帖|ting 听停挺厅庭亭|tong 同通统痛童桶筒铜|tou 头投偷透|tu 图土突途徒兔吐|tuan 团|tui 推退腿|tun 吞屯|tuo 脱拖托妥拓' +
    '|wa 挖瓦哇娃|wai 外歪|wan 完万玩晚弯碗湾挽|wang 网王往忘望亡旺|wei 为位维未味微危围委伟喂胃尾卫违|wen 问文闻温稳吻纹|weng 翁|wo 我握窝卧|wu 鹉无五物务误武午舞屋乌污吴悟' +
    '|xi 系西希洗喜细习吸息席戏惜稀溪膝|xia 下夏吓虾峡狭|xian 先现线显限县险鲜闲嫌陷献仙|xiang 想向相像项象香乡响箱享详|xiao 小笑校效消销晓萧肖|xie 写些谢鞋斜血协携械卸|xin 新心信欣辛薪|xing 行性形型星兴姓醒幸刑|xiong 兄胸雄熊凶|xiu 修休秀袖锈羞|xu 需许续序须虚徐蓄叙绪|xuan 选宣旋悬玄炫|xue 学雪血穴|xun 训迅寻询巡循' +
    '|ya 呀压牙鸭雅亚押芽|yan 眼严烟研言演验沿颜燕延咽炎|yang 样阳养洋杨央扬氧仰|yao 要药摇咬腰妖邀遥耀|ye 也业夜叶页爷野液耶|yi 羿一已以意义议易医衣依移疑异益艺亿忆亦翼抑|yin 因音引印银阴饮隐|ying 鹦应影英赢硬迎营映鹰|yo 哟|yong 用永勇涌拥泳|you 有又由友右油游优邮尤犹诱悠|yu 于与语雨育鱼遇预余玉域欲愈愚愉予誉|yuan 原元员院远愿圆园源缘援怨|yue 月越约跃阅悦|yun 云运允晕匀韵' +
    '|za 杂砸咋|zai 在再载灾栽|zan 咱赞暂攒|zang 脏葬|zao 早造遭糟燥噪澡|ze 则责择泽|zei 贼|zen 怎|zeng 增赠憎|zha 扎炸渣眨诈|zhai 摘宅窄债|zhan 站战占展粘沾斩盏|zhang 长张章涨帐账掌障丈仗|zhao 找照招着朝赵召罩|zhe 这着者折哲遮浙|zhen 真针阵镇振珍侦诊|zheng 正整争证政挣睁症郑征|zhi 只知直之制治指至志支织职植值纸止址质智置执汁|zhong 中种重众终钟忠肿|zhou 周州洲轴皱昼舟粥|zhu 主住注助猪竹逐筑祝著珠株诸|zhua 抓|zhuan 转专砖赚|zhuang 装状壮撞庄|zhui 追坠|zhun 准|zhuo 桌捉卓浊';

  var DICT = {};
  (function parseDict() {
    RAW.split('|').forEach(function (seg) {
      var parts = seg.trim().split(/\s+/);
      if (parts.length < 2) return;
      DICT[parts[0]] = parts.slice(1).join('');
    });
  })();

  /* 短语快捷（NoiLinux 下打一句完整的话太慢，常用句一键发） */
  var PHRASES = ['收到', '我到了', '老师好', '作业写完了', '等等我', '明天见', '这道题不会', '谢谢'];

  /* ============================================================
     二、状态
     ============================================================ */
  var panel = null;
  var buf = '';            // 当前拼音串
  var cands = [];          // 当前候选
  var target = null;       // 上屏目标输入框
  var onCommit = null;     // 上屏回调（外部可选）
  var visible = false;

  /* 记录最后一个聚焦的输入框，点击虚拟键盘时它不会失焦 */
  document.addEventListener('focusin', function (e) {
    var t = e.target;
    if (t && (t.tagName === 'TEXTAREA' ||
        (t.tagName === 'INPUT' && /^(text|search|)$/i.test(t.type || '')))) {
      target = t;
    }
  });

  /* 目标可能因为页面重渲染而失效，每次上屏前都确认它还挂在文档里，失效就重新兜底找 */
  function ensureTarget() {
    if (!target || !document.contains(target)) {
      target = document.querySelector('[data-ime-target]') || null;
    }
    return target;
  }

  /* ============================================================
     三、上屏
     ============================================================ */
  function commit(text) {
    var el = ensureTarget();
    if (!el || !text) return;
    var start = el.selectionStart;
    var end = el.selectionEnd;

    if (typeof start === 'number' && typeof end === 'number') {
      el.value = el.value.slice(0, start) + text + el.value.slice(end);
      el.selectionStart = el.selectionEnd = start + text.length;
    } else {
      el.value += text;
    }

    // 触发 input，让监听者能收到
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.focus();

    if (onCommit) onCommit(text);
  }

  /* ============================================================
     四、候选
     ============================================================ */
  function refresh() {
    var pre = panel.querySelector('.pk-ime-pre');
    if (!buf) {
      pre.textContent = '点字母拼拼音';
      pre.classList.add('empty');
      cands = [];
    } else {
      pre.textContent = buf;
      pre.classList.remove('empty');
      var hit = DICT[buf];
      cands = hit ? hit.split('') : [];
      // 没有全拼命中就尝试前缀（边打边猜）
      if (!cands.length) {
        var pre2 = null;
        for (var k in DICT) {
          if (k.indexOf(buf) === 0) { pre2 = DICT[k]; break; }
        }
        if (pre2) cands = pre2.split('');
      }
    }

    var box = panel.querySelector('.pk-ime-cand');
    if (!cands.length) {
      box.innerHTML = buf
        ? '<span class="pk-ime-none">没有这个音，换个拼法</span>'
        : '<span class="pk-ime-none">' + PHRASES.length + ' 个常用短语在下面</span>';
      return;
    }

    box.innerHTML = cands.slice(0, 12).map(function (ch, i) {
      return '<button class="pk-ime-c" data-i="' + i + '">' +
        '<em>' + (i + 1) + '</em>' + ch + '</button>';
    }).join('');
  }

  /* ============================================================
     五、面板 DOM
     ============================================================ */
  var KEYS = [
    'q w e r t y u i o p'.split(' '),
    'a s d f g h j k l'.split(' '),
    ['z', 'x', 'c', 'v', 'b', 'n', 'm', '⌫']
  ];

  function build() {
    var wrap = document.createElement('div');
    wrap.className = 'pk-ime';
    wrap.innerHTML =
      '<div class="pk-ime-head">' +
        '<span class="pk-ime-title">麻雀输入法</span>' +
        '<span class="pk-ime-badge">NoiLinux</span>' +
        '<button class="pk-ime-close" title="收起">收起</button>' +
      '</div>' +
      '<div class="pk-ime-pre empty">点字母拼拼音</div>' +
      '<div class="pk-ime-cand"></div>' +
      '<div class="pk-ime-keys">' +
        KEYS.map(function (row) {
          return '<div class="pk-ime-row">' + row.map(function (k) {
            return '<button class="pk-ime-k" data-k="' + k + '">' + k + '</button>';
          }).join('') + '</div>';
        }).join('') +
      '</div>' +
      '<div class="pk-ime-foot">' +
        '<button class="pk-ime-sp" data-sp="1">空格</button>' +
        '<button class="pk-ime-sp" data-sp="0">清空</button>' +
      '</div>' +
      '<div class="pk-ime-phrases"></div>';

    // 短语
    var ph = wrap.querySelector('.pk-ime-phrases');
    ph.innerHTML = PHRASES.map(function (p) {
      return '<button class="pk-ime-phrase" data-p="' + p + '">' + p + '</button>';
    }).join('');

    /* --- 所有点击都要阻止焦点转移，否则输入框失焦 --- */
    wrap.addEventListener('pointerdown', function (e) {
      if (e.target.closest('button')) e.preventDefault();
    });

    wrap.querySelector('.pk-ime-keys').addEventListener('click', function (e) {
      var k = e.target.closest('.pk-ime-k');
      if (!k) return;
      var key = k.getAttribute('data-k');
      if (key === '⌫') {
        buf = buf.slice(0, -1);
      } else if (buf.length < 12) {
        buf += key;
      }
      refresh();
    });

    wrap.querySelector('.pk-ime-cand').addEventListener('click', function (e) {
      var c = e.target.closest('.pk-ime-c');
      if (!c) return;
      commit(cands[Number(c.getAttribute('data-i'))] || '');
      buf = '';
      refresh();
    });

    wrap.querySelector('.pk-ime-foot').addEventListener('click', function (e) {
      var b = e.target.closest('.pk-ime-sp');
      if (!b) return;
      if (b.getAttribute('data-sp') === '1') {
        // 空格 = 选第一个候选
        if (cands.length) {
          commit(cands[0]);
          buf = '';
          refresh();
        } else {
          commit(' ');
        }
      } else {
        buf = '';
        refresh();
      }
    });

    wrap.querySelector('.pk-ime-phrases').addEventListener('click', function (e) {
      var p = e.target.closest('.pk-ime-phrase');
      if (!p) return;
      commit(p.getAttribute('data-p'));
    });

    wrap.querySelector('.pk-ime-close').addEventListener('click', function () {
      PkIME.hide();
    });

    return wrap;
  }

  /* ============================================================
     六、对外接口
     ============================================================ */
  function show() {
    if (!panel) {
      panel = build();
      document.body.appendChild(panel);
      refresh();
    }
    panel.classList.add('on');
    visible = true;
    // 默认把目标指向聊天输入框，省得用户还要先点一下
    if (!target) {
      var box = document.querySelector('[data-ime-target]');
      if (box) target = box;
    }
  }

  function hide() {
    if (!panel) return;
    panel.classList.remove('on');
    visible = false;
    buf = '';
  }

  function toggle() {
    if (visible) hide(); else show();
  }

  /* 面板是浮层，位置固定在右下角，用 CSS 控制 */
  return {
    show: show,
    hide: hide,
    toggle: toggle,
    isOpen: function () { return visible; },
    /* 供外部把某句话直接塞进输入框（不经过拼音） */
    type: function (text) { commit(text); },
    /* 上屏回调 */
    setOnCommit: function (fn) { onCommit = fn; },
    /* 指定上屏目标（工单输入框等非默认入口）；切换目标时清空未完成的拼音 */
    setTarget: function (el) {
      if (!el || (el.tagName !== 'TEXTAREA' && el.tagName !== 'INPUT')) return;
      target = el;
      buf = '';
      if (panel) refresh();
    },
    /* 词典里有多少字，供显示"词库规模" */
    size: function () {
      var n = 0;
      for (var k in DICT) n += DICT[k].length;
      return n;
    }
  };
})();
