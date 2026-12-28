/* ============================================================================
   Radiant Platform · BounceUp 账户模块（第一阶段：账户系统）
   功能：邮箱注册 / 登录 / 邮箱验证提示 / 忘记密码 / 重置密码 / 个人资料
        （昵称、头像）/ 账户菜单 / 退出登录 / 登录状态保持与识别。
   边界：不改动量化筛选、行情与图表逻辑；邮箱变更不在此处（走独立 Auth 流程）；
        会员等级只读展示，用户端无任何写权限（由数据库 RLS 保证）。
   ============================================================================ */
(function () {
  'use strict';
  if (!window.supabase) return;

  var SUPABASE_URL = 'https://oeadempvsplwkhctybfg.supabase.co';
  var SUPABASE_KEY = 'sb_publishable_4rkdifOwEMXyUyVuPFsUxg_kxnp7mEU';
  var sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
  window.radiantAuth = sb; // 供第二阶段（自选云端同步）复用同一客户端

  var state = { user: null, profile: null, plan: 'free' };
  var $ = function (id) { return document.getElementById(id); };
  var toastFn = window.toast || function (m) { console.log(m); };

  function errText(e) {
    var m = (e && e.message) || String(e || '');
    if (/Invalid login credentials/i.test(m)) return '邮箱或密码不正确。';
    if (/Email not confirmed/i.test(m)) return '邮箱还没有验证，请先打开验证邮件里的链接完成验证。';
    if (/already registered/i.test(m)) return '这个邮箱已经注册过了，请直接登录。';
    if (/Password should be at least/i.test(m)) return '密码至少需要 6 位。';
    if (/rate limit/i.test(m)) return '操作太频繁，请稍等一会儿再试。';
    if (/Failed to fetch|NetworkError/i.test(m)) return '网络连接失败，请检查网络后重试。';
    return m || '操作失败，请重试。';
  }

  /* ---------------- 顶栏账户区 ---------------- */
  var btnLogin = $('btnLogin');
  var chip = document.createElement('button');
  chip.className = 'acct-chip';
  chip.id = 'acctChip';
  chip.style.display = 'none';
  if (btnLogin && btnLogin.parentNode) btnLogin.parentNode.insertBefore(chip, btnLogin.nextSibling);

  var menu = document.createElement('div');
  menu.className = 'acct-menu';
  menu.innerHTML =
    '<div class="am-head"><div class="am-name"></div><div class="am-mail"></div></div>' +
    '<div class="am-plan"></div>' +
    '<button type="button" data-act="profile">个人资料</button>' +
    '<button type="button" data-act="logout">退出登录</button>';
  document.body.appendChild(menu);

  function displayName() {
    if (state.profile && state.profile.display_name) return state.profile.display_name;
    if (state.user && state.user.email) return state.user.email.split('@')[0];
    return '账户';
  }
  function avatarHtml(size) {
    if (state.profile && state.profile.avatar_url)
      return '<img src="' + state.profile.avatar_url + '" alt="">';
    return '<span class="ava-fallback">' + displayName().slice(0, 1).toUpperCase() + '</span>';
  }
  function planLabel(p) {
    return { free: 'Free 免费版', premium_monthly: 'Premium 月度', premium_annual: 'Premium 年度', lifetime: 'Lifetime 终身' }[p] || p;
  }

  function renderHeader() {
    if (!btnLogin) return;
    if (state.user) {
      btnLogin.style.display = 'none';
      chip.style.display = 'inline-flex';
      chip.innerHTML = avatarHtml() + '<span class="nm">' + displayName() + '</span>';
      menu.querySelector('.am-name').textContent = displayName();
      menu.querySelector('.am-mail').textContent = state.user.email || '';
      menu.querySelector('.am-plan').textContent = '当前等级：' + planLabel(state.plan);
    } else {
      chip.style.display = 'none';
      btnLogin.style.display = '';
      menu.classList.remove('open');
    }
  }

  chip.addEventListener('click', function (ev) {
    ev.stopPropagation();
    var r = chip.getBoundingClientRect();
    menu.style.top = (r.bottom + 8) + 'px';
    menu.style.right = Math.max(8, window.innerWidth - r.right) + 'px';
    menu.classList.toggle('open');
  });
  document.addEventListener('click', function (ev) {
    if (!menu.contains(ev.target)) menu.classList.remove('open');
  });
  menu.addEventListener('click', function (ev) {
    var act = ev.target && ev.target.getAttribute('data-act');
    if (!act) return;
    menu.classList.remove('open');
    if (act === 'logout') doLogout();
    if (act === 'profile') openProfile();
  });

  /* ---------------- 通用弹窗 ---------------- */
  function buildModal(id, title) {
    var mask = document.createElement('div');
    mask.className = 'modal-mask';
    mask.id = id;
    mask.innerHTML =
      '<div class="modal auth-modal"><div class="modal-head"><span class="mt">' + title + '</span>' +
      '<button class="modal-x" type="button" title="关闭">✕</button></div>' +
      '<div class="auth-body"></div></div>';
    mask.querySelector('.modal-x').addEventListener('click', function () { closeModal(id); });
    mask.addEventListener('click', function (ev) { if (ev.target === mask) closeModal(id); });
    document.body.appendChild(mask);
    return mask;
  }
  function openModal(id) { var m = $(id); if (m) m.classList.add('open'); }
  function closeModal(id) { var m = $(id); if (m) m.classList.remove('open'); }

  /* ---------------- 登录 / 注册 / 找回 ---------------- */
  var authModal = buildModal('authModal', '登录 BounceUp');
  var authBody = authModal.querySelector('.auth-body');
  var authMode = 'login'; // login | signup | forgot

  function renderAuth() {
    var isLogin = authMode === 'login', isSignup = authMode === 'signup';
    authModal.querySelector('.mt').textContent =
      authMode === 'forgot' ? '找回密码' : (isSignup ? '注册 BounceUp 账户' : '登录 BounceUp');
    authBody.innerHTML =
      (authMode !== 'forgot'
        ? '<div class="auth-tabs"><button type="button" data-m="login" class="' + (isLogin ? 'on' : '') + '">登录</button>' +
          '<button type="button" data-m="signup" class="' + (isSignup ? 'on' : '') + '">注册</button></div>'
        : '') +
      '<div class="auth-field"><label>邮箱</label><input id="authEmail" type="email" autocomplete="email" placeholder="you@example.com"></div>' +
      (authMode !== 'forgot'
        ? '<div class="auth-field"><label>密码</label><input id="authPw" type="password" autocomplete="' +
          (isSignup ? 'new-password' : 'current-password') + '" placeholder="至少 6 位"></div>'
        : '') +
      '<button class="auth-submit" id="authSubmit" type="button">' +
      (authMode === 'forgot' ? '发送重置邮件' : (isSignup ? '注册' : '登录')) + '</button>' +
      '<p class="auth-msg" id="authMsg"></p>' +
      (isLogin ? '<div class="auth-links"><a id="toForgot">忘记密码？</a><a id="toSignup">没有账户，去注册</a></div>' : '') +
      (authMode === 'forgot' ? '<div class="auth-links"><a id="backLogin">返回登录</a></div>' : '') +
      (isSignup ? '<p class="auth-note">注册后系统会向您的邮箱发送一封验证邮件，点击邮件里的链接完成验证后即可登录。</p>' : '');

    var tabs = authBody.querySelectorAll('.auth-tabs button');
    for (var i = 0; i < tabs.length; i++)
      tabs[i].addEventListener('click', function () { authMode = this.getAttribute('data-m'); renderAuth(); });
    var f = $('toForgot'); if (f) f.addEventListener('click', function () { authMode = 'forgot'; renderAuth(); });
    var s = $('toSignup'); if (s) s.addEventListener('click', function () { authMode = 'signup'; renderAuth(); });
    var b = $('backLogin'); if (b) b.addEventListener('click', function () { authMode = 'login'; renderAuth(); });
    $('authSubmit').addEventListener('click', submitAuth);
    var pw = $('authPw');
    if (pw) pw.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') submitAuth(); });
  }

  function authMsg(text, ok) {
    var el = $('authMsg');
    if (el) { el.textContent = text; el.className = 'auth-msg ' + (ok ? 'ok' : 'err'); }
  }

  function submitAuth() {
    var email = ($('authEmail').value || '').trim();
    var btn = $('authSubmit');
    if (!email) { authMsg('请填写邮箱。', false); return; }
    btn.disabled = true;
    var done = function () { btn.disabled = false; };
    var redirectTo = window.location.origin + window.location.pathname;

    if (authMode === 'forgot') {
      sb.auth.resetPasswordForEmail(email, { redirectTo: redirectTo }).then(function (res) {
        done();
        if (res.error) authMsg(errText(res.error), false);
        else authMsg('重置邮件已发送，请查收邮箱并按邮件里的链接设置新密码。', true);
      });
      return;
    }
    var pw = $('authPw').value || '';
    if (!pw) { authMsg('请填写密码。', false); done(); return; }

    if (authMode === 'signup') {
      sb.auth.signUp({ email: email, password: pw, options: { emailRedirectTo: redirectTo } }).then(function (res) {
        done();
        if (res.error) { authMsg(errText(res.error), false); return; }
        if (res.data && res.data.session) { closeModal('authModal'); toastFn('注册成功，已登录。'); }
        else authMsg('注册成功，验证邮件已发送到 ' + email + '，请点击邮件里的链接完成验证，然后回来登录。', true);
      });
    } else {
      sb.auth.signInWithPassword({ email: email, password: pw }).then(function (res) {
        done();
        if (res.error) { authMsg(errText(res.error), false); return; }
        closeModal('authModal');
        toastFn('登录成功。');
      });
    }
  }

  if (btnLogin) btnLogin.addEventListener('click', function () { authMode = 'login'; renderAuth(); openModal('authModal'); });

  /* ---------------- 重置密码（从邮件链接回来） ---------------- */
  var resetModal = buildModal('resetModal', '设置新密码');
  var resetBody = resetModal.querySelector('.auth-body');
  resetBody.innerHTML =
    '<div class="auth-field"><label>新密码</label><input id="newPw" type="password" autocomplete="new-password" placeholder="至少 6 位"></div>' +
    '<div class="auth-field"><label>再输入一次</label><input id="newPw2" type="password" autocomplete="new-password"></div>' +
    '<button class="auth-submit" id="resetSubmit" type="button">保存新密码</button>' +
    '<p class="auth-msg" id="resetMsg"></p>';
  resetBody.querySelector('#resetSubmit').addEventListener('click', function () {
    var p1 = $('newPw').value || '', p2 = $('newPw2').value || '';
    var msg = resetBody.querySelector('#resetMsg');
    if (p1.length < 6) { msg.textContent = '密码至少需要 6 位。'; msg.className = 'auth-msg err'; return; }
    if (p1 !== p2) { msg.textContent = '两次输入的密码不一致。'; msg.className = 'auth-msg err'; return; }
    sb.auth.updateUser({ password: p1 }).then(function (res) {
      if (res.error) { msg.textContent = errText(res.error); msg.className = 'auth-msg err'; return; }
      closeModal('resetModal');
      toastFn('密码已更新，请用新密码登录。');
      sb.auth.signOut();
    });
  });

  /* ---------------- 个人资料 ---------------- */
  var pfModal = buildModal('pfModal', '个人资料');
  var pfBody = pfModal.querySelector('.auth-body');
  var pendingAvatarFile = null;

  function openProfile() {
    if (!state.user) return;
    pendingAvatarFile = null;
    pfBody.innerHTML =
      '<div class="pf-ava">' + avatarHtml() +
      '<div><div style="font-size:14px;font-weight:700">' + displayName() + '</div>' +
      '<label class="pf-up">更换头像<input id="pfFile" type="file" accept="image/*" style="display:none"></label></div></div>' +
      '<div class="auth-field"><label>昵称</label><input id="pfName" type="text" maxlength="40" value="' +
      (state.profile && state.profile.display_name ? state.profile.display_name.replace(/"/g, '&quot;') : '') + '"></div>' +
      '<div class="auth-field"><label>邮箱（登录邮箱，不可在此修改）</label><div class="pf-ro">' + (state.user.email || '') + '</div></div>' +
      '<div class="auth-field"><label>会员等级（由系统管理）</label><div class="pf-ro">' + planLabel(state.plan) + '</div></div>' +
      '<button class="auth-submit" id="pfSave" type="button">保存</button>' +
      '<p class="auth-msg" id="pfMsg"></p>';
    pfBody.querySelector('#pfFile').addEventListener('change', function () {
      pendingAvatarFile = this.files && this.files[0] ? this.files[0] : null;
      if (pendingAvatarFile) pfBody.querySelector('#pfMsg').textContent = '已选择新头像，点保存后上传。';
    });
    pfBody.querySelector('#pfSave').addEventListener('click', saveProfile);
    openModal('pfModal');
  }

  function saveProfile() {
    var msg = pfBody.querySelector('#pfMsg');
    var btn = pfBody.querySelector('#pfSave');
    var name = pfBody.querySelector('#pfName').value.trim();
    btn.disabled = true;
    msg.textContent = '保存中…'; msg.className = 'auth-msg';

    var finish = function (avatarUrl) {
      var patch = { display_name: name };
      if (avatarUrl) patch.avatar_url = avatarUrl;
      sb.from('profiles').update(patch).eq('id', state.user.id).then(function (res) {
        btn.disabled = false;
        if (res.error) { msg.textContent = errText(res.error); msg.className = 'auth-msg err'; return; }
        if (avatarUrl) state.profile.avatar_url = avatarUrl;
        state.profile.display_name = name;
        renderHeader();
        closeModal('pfModal');
        toastFn('个人资料已保存。');
      });
    };

    if (pendingAvatarFile) {
      var ext = (pendingAvatarFile.name.split('.').pop() || 'png').toLowerCase();
      var path = state.user.id + '/avatar.' + ext;
      sb.storage.from('avatars').upload(path, pendingAvatarFile, { upsert: true }).then(function (res) {
        if (res.error) { btn.disabled = false; msg.textContent = '头像上传失败：' + errText(res.error); msg.className = 'auth-msg err'; return; }
        var url = sb.storage.from('avatars').getPublicUrl(path).data.publicUrl;
        finish(url + '?t=' + Date.now());
      });
    } else finish(null);
  }

  /* ---------------- 会话与状态 ---------------- */
  function loadProfile() {
    if (!state.user) { state.profile = null; state.plan = 'free'; renderHeader(); return; }
    sb.from('profiles').select('display_name,avatar_url').eq('id', state.user.id).single()
      .then(function (res) { if (!res.error) state.profile = res.data; renderHeader(); });
    sb.from('entitlements').select('plan_key').eq('product_key', 'bounceup').single()
      .then(function (res) { if (!res.error && res.data) state.plan = res.data.plan_key; renderHeader(); });
  }

  function doLogout() {
    sb.auth.signOut().then(function () { toastFn('已退出登录。'); });
  }

  sb.auth.getSession().then(function (res) {
    state.user = res.data.session ? res.data.session.user : null;
    loadProfile();
    renderHeader();
  });
  sb.auth.onAuthStateChange(function (event, session) {
    state.user = session ? session.user : null;
    if (event === 'PASSWORD_RECOVERY') openModal('resetModal');
    if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') loadProfile();
    renderHeader();
  });
})();
