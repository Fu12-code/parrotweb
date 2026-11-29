/* ============================================================
   鹦鹉论坛2.0 · 悬停信息卡（PkTip）
   ------------------------------------------------------------
   借鉴《更好的论坛》交付版的 tooltip.js，适配本站真实数据。

   一个单例浮层，两种触发方式：
     PkTip.bind(root, rules)   跟随鼠标（用户头像/昵称/股票面板）
     PkTip.pin(el, resolver)   常驻在元素旁边（实时刷新）

   浮层不接收指针事件（pointer-events:none），不会挡住按钮点击。
   超出视口会自动翻到另一侧。

   说明：本站用户对象字段是 username / coins / role / bio / banned /
        avatarUrl / createdAt / stockCount / lastSeenAt，与交付版的
        name / online / lastSeen 不同，resolver 里按本站字段取。
   ============================================================ */

window.PkTip = (function () {

  var tipEl = null;        // 浮层单例
  var activeEl = null;     // 当前 hover 的元素
  var followCursor = true; // 是否跟随鼠标
  var showTimer = null;    // 悬停延迟
  var lastX = 0, lastY = 0;

  var DELAY = 120;         // 悬停 120ms 才出现，避免扫过时乱闪

  /* ---------- 浮层 ---------- */

  function ensure() {
    if (tipEl) return tipEl;
    tipEl = document.createElement('div');
    tipEl.className = 'pk-tip';
    tipEl.setAttribute('role', 'tooltip');
    document.body.appendChild(tipEl);
    return tipEl;
  }

  /* 把浮层放到 (x, y) 附近，自动避让视口边缘 */
  function placeAt(x, y) {
    var t = ensure();
    var w = t.offsetWidth, h = t.offsetHeight;
    var vw = window.innerWidth, vh = window.innerHeight;
    var gap = 16;

    var left = x + gap;
    var top = y + gap;

    if (left + w > vw - 8) left = x - w - gap;   // 右边放不下，翻到左边
    if (top + h > vh - 8) top = y - h - gap;     // 下边放不下，翻到上边
    if (left < 8) left = 8;
    if (top < 8) top = 8;

    t.style.left = Math.round(left) + 'px';
    t.style.top = Math.round(top) + 'px';
  }

  /* 把浮层贴到某个元素旁边（默认下方左对齐） */
  function placeNear(el) {
    var t = ensure();
    var r = el.getBoundingClientRect();
    var w = t.offsetWidth, h = t.offsetHeight;
    var vw = window.innerWidth, vh = window.innerHeight;
    var gap = 8;

    var left = r.left;
    var top = r.bottom + gap;

    if (left + w > vw - 8) left = vw - w - 8;
    if (left < 8) left = 8;
    if (top + h > vh - 8) top = r.top - h - gap;   // 下方放不下就翻到上方
    if (top < 8) top = 8;

    t.style.left = Math.round(left) + 'px';
    t.style.top = Math.round(top) + 'px';
  }

  function render(html) {
    var t = ensure();
    if (t.innerHTML !== html) t.innerHTML = html;
  }

  function reveal() {
    var t = ensure();
    t.classList.add('on');
  }

  function showAt(html, x, y) {
    render(html);
    reveal();
    placeAt(x, y);
  }

  function showNear(html, el) {
    render(html);
    reveal();
    placeNear(el);
  }

  function hide() {
    if (showTimer) { clearTimeout(showTimer); showTimer = null; }
    activeEl = null;
    if (tipEl) tipEl.classList.remove('on');
  }

  /* ---------- 跟随鼠标的绑定（事件委托） ---------- */

  /**
   * 事件委托绑定（一个容器可绑多组规则）
   * @param root  容器
   * @param rules [{ selector, resolver }, ...]
   *              resolver(el) -> html 字符串 | null（返回 null 不显示）
   */
  function bind(root, rules) {
    if (!root || root.__pkTipBound) return;
    root.__pkTipBound = true;

    if (!Array.isArray(rules)) rules = [rules];

    function match(e) {
      for (var i = 0; i < rules.length; i++) {
        var el = e.target.closest(rules[i].selector);
        if (el && root.contains(el)) {
          return { el: el, resolver: rules[i].resolver };
        }
      }
      return null;
    }

    root.addEventListener('pointerover', function (e) {
      var hit = match(e);
      if (!hit) return;
      if (hit.el === activeEl) return;

      if (showTimer) { clearTimeout(showTimer); showTimer = null; }
      activeEl = hit.el;
      followCursor = true;
      lastX = e.clientX;
      lastY = e.clientY;

      var html = hit.resolver(hit.el);
      if (!html) { hide(); return; }

      showTimer = setTimeout(function () {
        showTimer = null;
        if (activeEl !== hit.el) return;    // 期间已经移开
        showAt(html, lastX, lastY);
      }, DELAY);
    });

    root.addEventListener('pointermove', function (e) {
      lastX = e.clientX;
      lastY = e.clientY;
      if (!activeEl || !followCursor || !tipEl || !tipEl.classList.contains('on')) return;
      placeAt(e.clientX, e.clientY);
    });

    root.addEventListener('pointerout', function (e) {
      var el = e.target.closest(rules.map(function (r) { return r.selector; }).join(','));
      if (!el) return;
      // 指针移到该元素内部子节点，不算离开
      if (e.relatedTarget && el.contains(e.relatedTarget)) return;
      hide();
    });
  }

  /* ---------- 常驻绑定 ---------- */

  function pin(el, resolver) {
    if (!el || el.__pkPinned) return;
    el.__pkPinned = true;

    var alive = false;

    function refresh() {
      var html = resolver(el);
      if (!html) {
        alive = false;
        if (tipEl) tipEl.classList.remove('on');
        return;
      }
      alive = true;
      followCursor = false;
      showNear(html, el);
    }

    el.addEventListener('input', refresh);
    el.addEventListener('focus', refresh);
    el.addEventListener('blur', function () {
      setTimeout(function () {
        if (!alive) return;
        alive = false;
        if (tipEl) tipEl.classList.remove('on');
      }, 80);
    });

    window.addEventListener('scroll', function () {
      if (alive) placeNear(el);
    }, true);
    window.addEventListener('resize', function () {
      if (alive) placeNear(el);
    });
  }

  return {
    bind: bind,
    pin: pin,
    showAt: showAt,
    showNear: showNear,
    hide: hide,
    isOpen: function () { return !!tipEl && tipEl.classList.contains('on'); }
  };
})();
