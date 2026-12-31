function b64uToBuf(str) {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const raw = atob((str + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const arr = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
  return arr.buffer;
}

function bufToB64u(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function checkAuthAndBoot() {
  try {
    authStatus = await api('/api/v1/auth/status');
    const gate = document.getElementById('authGate');
    if (!authStatus.authenticated) {
      clearDelayedRefresh(); closeRegionCombobox(false); gate.classList.remove('hidden');
      const isInit = authStatus.initialized;
      document.getElementById('authTitle').textContent = isInit ? '管理员登录' : '初始化密码';
      document.getElementById('authSubtitle').textContent = isInit ? '输入管理员密码或使用 Passkey 登录' : '设置本地管理员密码（至少 6 位）';
      document.getElementById('authSubmitBtn').textContent = isInit ? '登录' : '设置并进入';
      document.getElementById('authConfirmWrap').classList.toggle('hidden', isInit);
      document.getElementById('passkeyLoginWrap').classList.toggle('hidden', !(isInit && authStatus.has_passkeys && window.PublicKeyCredential));
    } else {
      gate.classList.add('hidden');
      formsDirty.strategy = false; formsDirty.notify = false;
      await loadState(true);
      renderPasskeys((appState && appState.auth && appState.auth.passkeys) || []);
    }
  } catch (e) { toast('认证状态异常: ' + e.message, true); }
}

function bindAuthEvents() {
  document.getElementById('authForm').addEventListener('submit', async e => {
    e.preventDefault();
    await withButtonLock(document.getElementById('authSubmitBtn'), async () => {
      const pwd = document.getElementById('authPassword').value;
      try {
        if (!authStatus.initialized) {
          if (pwd !== document.getElementById('authPasswordConfirm').value) { toast('两次密码不一致', true); return; }
          await api('/api/v1/auth/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pwd }) });
          toast('初始化成功');
        } else {
          await api('/api/v1/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: pwd }) });
          toast('登录成功');
        }
        document.getElementById('authPassword').value = '';
        document.getElementById('authPasswordConfirm').value = '';
        await checkAuthAndBoot();
      } catch (err) { toast(err.message, true); }
    });
  });

  document.getElementById('passkeyLoginBtn').addEventListener('click', e => {
    if (!window.isSecureContext || !navigator.credentials) { toast('需在 HTTPS 下使用 Passkey', true); return; }
    withButtonLock(e.currentTarget, async () => {
      try {
        const opts = await api('/api/v1/auth/passkey/login/begin', { method: 'POST' });
        const cred = await navigator.credentials.get({
          publicKey: {
            challenge: b64uToBuf(opts.challenge), rpId: opts.rp_id,
            allowCredentials: (opts.allow_ids || []).map(id => ({ type: 'public-key', id: b64uToBuf(id) })),
            userVerification: 'preferred', timeout: 60000
          }
        });
        await api('/api/v1/auth/passkey/login/finish', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: cred.id, client_data_b64: bufToB64u(cred.response.clientDataJSON), auth_data_b64: bufToB64u(cred.response.authenticatorData), signature_b64: bufToB64u(cred.response.signature) })
        });
        toast('登录成功'); await checkAuthAndBoot();
      } catch (err) { toast('Passkey 登录失败: ' + err.message, true); }
    });
  });

  document.getElementById('registerPasskeyBtn').addEventListener('click', e => {
    if (!window.isSecureContext || !navigator.credentials) { toast('需在 HTTPS 下绑定 Passkey', true); return; }
    withButtonLock(e.currentTarget, async () => {
      try {
        const opts = await api('/api/v1/auth/passkey/register/begin', { method: 'POST' });
        const cred = await navigator.credentials.create({
          publicKey: {
            challenge: b64uToBuf(opts.challenge), rp: { id: opts.rp_id, name: opts.rp_name },
            user: { id: new Uint8Array([1, 2, 3, 4]), name: 'admin', displayName: 'CDT Admin' },
            pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
            excludeCredentials: (opts.exclude_ids || []).map(id => ({ type: 'public-key', id: b64uToBuf(id) })),
            authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' }, timeout: 60000
          }
        });
        if (!cred.response.getPublicKey || !cred.response.getAuthenticatorData) { toast('当前浏览器不支持', true); return; }
        const res = await api('/api/v1/auth/passkey/register/finish', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: cred.id, name: document.getElementById('pkNameInput').value.trim(), client_data_b64: bufToB64u(cred.response.clientDataJSON), auth_data_b64: bufToB64u(cred.response.getAuthenticatorData()), public_key_b64: bufToB64u(cred.response.getPublicKey()) })
        });
        if (res && res.schedule) { appState = res; renderAll(false); }
        else if (res && res.auth) { appState = appState || {}; appState.auth = res.auth; renderPasskeys(appState.auth.passkeys || []); }
        document.getElementById('pkNameInput').value = ''; toast('Passkey 已绑定');
      } catch (err) { toast('绑定失败: ' + err.message, true); }
    });
  });

  document.getElementById('passkeysList').addEventListener('click', e => {
    const btn = e.target.closest('button[data-del-pk]');
    if (!btn) return;
    withButtonLock(btn, async () => {
      try {
        const res = await api('/api/v1/auth/passkey/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: btn.dataset.delPk }) });
        if (res && res.schedule) { appState = res; renderAll(false); }
        else if (res && res.auth) { appState = appState || {}; appState.auth = res.auth; renderPasskeys(appState.auth.passkeys || []); }
        toast('已删除');
      } catch (err) { toast('删除失败: ' + err.message, true); }
    });
  });

  document.getElementById('changePwdBtn').addEventListener('click', e => {
    withButtonLock(e.currentTarget, async () => {
      try {
        await api('/api/v1/auth/password', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ old_password: document.getElementById('oldPwdInput').value, new_password: document.getElementById('newPwdInput').value }) });
        document.getElementById('oldPwdInput').value = ''; document.getElementById('newPwdInput').value = ''; toast('密码已更新');
      } catch (err) { toast('修改失败: ' + err.message, true); }
    });
  });

  document.getElementById('logoutBtn').addEventListener('click', e => {
    withButtonLock(e.currentTarget, async () => {
      try { clearDelayedRefresh(); await api('/api/v1/auth/logout', { method: 'POST' }); await checkAuthAndBoot(); }
      catch (err) { toast('退出失败: ' + err.message, true); }
    });
  });
}
