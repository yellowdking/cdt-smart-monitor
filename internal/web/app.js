let appState = null;
let authStatus = { initialized: false, authenticated: false, has_passkeys: false, is_https: false };
let selectedStrategy = 'smart_hybrid';
let formsDirty = { strategy: false, notify: false };
let loadStatePromise = null;
let loadStateForceNext = false;
let delayedRefreshTimer = null;
let manualDutyBusy = false;
let slotOverrideBusy = false;
let selectedSlotScope = '1';
let serverViewMode = localStorage.getItem('cdt_view') === 'table' ? 'table' : 'cards';
let eventFilterLevel = 'all';

function esc(v) {
  return String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function applyBuffer(limit, buf) {
  const n = Number(limit) || 0;
  if (n <= 0) return 0;
  return n <= buf ? n * 0.9 : n - buf;
}

function currencySym(site) { return site === 'china' ? '¥' : '$'; }

function isLockActive(s) {
  if (!s || !s.locked_until) return false;
  const t = Date.parse(s.locked_until);
  return Number.isFinite(t) && t > Date.now();
}

function toast(msg, isErr) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'fixed bottom-20 sm:bottom-5 right-5 z-[60] px-4 py-2.5 rounded-xl text-sm leading-5 font-semibold shadow-lg border ' +
    (isErr ? 'bg-rose-600 text-white border-rose-700' : 'bg-slate-900 text-white border-slate-800');
  clearTimeout(window.__tt);
  window.__tt = setTimeout(() => el.classList.add('hidden'), 2600);
}

function copyText(text, label) {
  if (!text || text === '—') return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => toast('已复制 ' + label)).catch(() => fallbackCopy(text, label));
  } else { fallbackCopy(text, label); }
}

function fallbackCopy(text, label) {
  const ta = document.createElement('textarea');
  ta.value = text; document.body.appendChild(ta); ta.select();
  document.execCommand('copy'); document.body.removeChild(ta);
  toast('已复制 ' + label);
}

function fmtH(h) { return String(h).padStart(2, '0') + ':00'; }
function fillHours(sel, allow24) {
  sel.innerHTML = '';
  for (let h = 0; h <= (allow24 ? 24 : 23); h++) {
    const o = document.createElement('option');
    o.value = h; o.textContent = fmtH(h);
    sel.appendChild(o);
  }
}
function inRange(h, s, e) { return s === e ? true : (s < e ? (h >= s && h < e) : (h >= s || h < e)); }

function syncSiteCostLabel(siteSel, labelEl) {
  if (siteSel && labelEl) labelEl.textContent = siteSel.value === 'china' ? '金额上限 (¥)' : '金额上限 ($)';
}

function syncRevertMinsState() {
  const modeEl = document.getElementById('pRevertMode');
  const minsEl = document.getElementById('pRevertMins');
  if (!modeEl || !minsEl) return;
  const isDuration = modeEl.value === 'duration';
  minsEl.disabled = !isDuration;
  minsEl.classList.toggle('opacity-50', !isDuration);
  minsEl.classList.toggle('cursor-not-allowed', !isDuration);
}

async function withButtonLock(btn, fn) {
  if (!btn || btn.disabled) return;
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  try { return await fn(); }
  finally { btn.disabled = false; btn.removeAttribute('aria-busy'); }
}

function clearDelayedRefresh() {
  if (delayedRefreshTimer) { clearTimeout(delayedRefreshTimer); delayedRefreshTimer = null; }
}

function scheduleDelayedRefresh(ms = 3000) {
  clearDelayedRefresh();
  delayedRefreshTimer = setTimeout(() => {
    delayedRefreshTimer = null;
    if (authStatus && authStatus.authenticated && !document.hidden) loadState();
  }, ms);
}

async function api(url, opts) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.startsWith('/api/v1/auth/')) {
    authStatus.authenticated = false;
    clearDelayedRefresh();
    closeRegionCombobox(false);
    const gate = document.getElementById('authGate');
    if (gate) gate.classList.remove('hidden');
  }
  if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
  return data;
}

async function loadState(forceSyncForms) {
  if (forceSyncForms) loadStateForceNext = true;
  if (loadStatePromise) return loadStatePromise;
  loadStatePromise = (async () => {
    try {
      const data = await api('/api/v1/state');
      const force = loadStateForceNext;
      loadStateForceNext = false;
      appState = data;
      renderAll(force);
    } catch (e) {
      loadStateForceNext = false;
      if (authStatus && authStatus.authenticated) toast('加载失败: ' + e.message, true);
    } finally { loadStatePromise = null; }
  })();
  return loadStatePromise;
}

function getServerPlan(serverId) {
  const plans = (appState && appState.schedule && appState.schedule.server_plans) || [];
  return plans.find(pl => pl.server_id === serverId) || null;
}

function serverHeadroom(s) {
  const pl = s ? getServerPlan(s.id) : null;
  if (pl && Number.isFinite(Number(pl.headroom_pct))) return Math.max(0, Math.min(1, Number(pl.headroom_pct) / 100));
  const effT = applyBuffer(Number(s && s.max_traffic_gb) || 0, 30);
  const effC = applyBuffer(Number(s && s.max_cost_usd) || 0, 0.05);
  const tR = effT > 0 ? Math.max(0, Math.min(1, (effT - (Number(s && s.used_traffic_gb) || 0)) / effT)) : 1;
  const cR = effC > 0 ? Math.max(0, Math.min(1, (effC - (Number(s && s.billed_cost_usd) || 0)) / effC)) : 1;
  return Math.min(tR, cR);
}

function formatLockReason(reason) {
  if (reason === 'projected_cost_cutoff') return '预判停机（复核中）';
  if (reason === 'cost_cutoff') return '本月已锁（金额）';
  if (reason === 'traffic_cutoff') return '本月已锁（流量）';
  return reason ? `本月已锁（${reason}）` : '本月已锁';
}

function parseQuickRevert(val) {
  if (!val) return { mode: 'next_slot', minutes: 120 };
  if (val.startsWith('duration:')) {
    const m = Math.round(Number(val.split(':')[1]));
    return { mode: 'duration', minutes: (Number.isFinite(m) && m > 0) ? m : 120 };
  }
  return { mode: val, minutes: 120 };
}

function encodeQuickRevert(mode, mins) {
  if (mode === 'duration') {
    const m = Math.round(Number(mins));
    return 'duration:' + ((Number.isFinite(m) && m > 0) ? m : 120);
  }
  return ['next_slot', 'next_day', 'never'].includes(mode) ? mode : 'next_slot';
}

function syncQuickRevertSelect(quickSel, mode, mins) {
  if (!quickSel) return;
  quickSel.querySelectorAll('option[data-custom-duration]').forEach(o => o.remove());
  const encoded = encodeQuickRevert(mode || 'next_slot', mins || 120);
  if (encoded.startsWith('duration:')) {
    const m = Number(encoded.split(':')[1]);
    if (![60, 120, 240].includes(m)) {
      const opt = document.createElement('option');
      opt.value = encoded; opt.dataset.customDuration = '1'; opt.textContent = `${m} 分钟后`;
      const nextDayOpt = quickSel.querySelector('option[value="next_day"]');
      if (nextDayOpt) quickSel.insertBefore(opt, nextDayOpt); else quickSel.appendChild(opt);
    }
  }
  quickSel.value = encoded;
}

function applyTheme(dark) {
  document.documentElement.classList.toggle('dark', dark);
  localStorage.setItem('cdt_theme', dark ? 'dark' : 'light');
  const sun = document.getElementById('themeIconSun');
  const moon = document.getElementById('themeIconMoon');
  if (sun && moon) { sun.classList.toggle('hidden', !dark); moon.classList.toggle('hidden', dark); }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#0B1120' : '#FFFFFF');
}

function applyPrivacy(enabled) {
  document.body.classList.toggle('privacy-mode', enabled);
  localStorage.setItem('cdt_privacy', enabled ? '1' : '0');
  const btn = document.getElementById('privacyToggleBtn');
  if (btn) {
    btn.classList.toggle('border-indigo-400', enabled);
    btn.classList.toggle('bg-indigo-50', enabled);
    btn.classList.toggle('text-indigo-700', enabled);
    btn.title = enabled ? '关闭隐私打码 (P)' : '开启隐私打码 (P)';
  }
}

function switchTab(tabName) {
  closeRegionCombobox(false);
  document.querySelectorAll('.tab-btn, .mobile-nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === tabName));
  document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('hidden', p.id !== 'tab-' + tabName));
}

function openServerDetail(id) {
  if (!appState) return;
  const s = (appState.servers || []).find(x => x.id === id);
  if (!s) return;
  closeRegionCombobox(false);
  document.getElementById('eId').value = s.id;
  document.getElementById('modalTitle').textContent = `${s.name} · 节点配置`;
  const regionInfo = s.region ? formatRegionLabel(s.region) : '';
  const syncText = s.last_sync_at ? `同步于 ${s.last_sync_at}` : '尚未同步';
  document.getElementById('modalSyncTime').textContent = regionInfo ? `${regionInfo} · ${syncText}` : syncText;
  document.getElementById('ePublicIP').textContent = s.public_ip || '—';
  document.getElementById('eInstDisplay').textContent = s.instance_id || '—';
  document.getElementById('eName').value = s.name;
  const eSiteEl = document.getElementById('eSite');
  eSiteEl.value = s.site || 'intl';
  syncSiteCostLabel(eSiteEl, document.getElementById('eMaxCostLabel'));
  setRegionSelectValue(document.getElementById('eRegion'), s.region);
  document.getElementById('eInstanceID').value = s.instance_id;
  document.getElementById('eAkID').value = s.access_key_id;
  document.getElementById('eAkSecret').value = '';
  document.getElementById('eMaxGB').value = s.max_traffic_gb;
  document.getElementById('eMaxUSD').value = s.max_cost_usd;
  document.getElementById('eCustomRate').value = Number(s.custom_hourly_rate) > 0 ? s.custom_hourly_rate : '';
  document.getElementById('eKeepAlive').checked = !!s.keep_alive;
  const delBtn = document.getElementById('modalDeleteBtn');
  delBtn.dataset.armed = '0';
  delBtn.textContent = '删除节点';
  document.getElementById('serverModal').classList.remove('hidden');
}

function openSlotModal(hour) {
  if (!appState || !appState.schedule || !appState.schedule.hours) return;
  const slot = appState.schedule.hours[hour];
  if (!slot) return;
  document.getElementById('slotModalHour').value = hour;
  document.getElementById('slotModalTitle').textContent = `${String(hour).padStart(2, '0')}:00 排班`;
  const autoDesc = slot.auto_server_id > 0 ? (slot.auto_server_name || '—') : '休眠';
  document.getElementById('slotModalSub').textContent = `智能推荐：${autoDesc}`;
  selectedSlotScope = '1';
  document.querySelectorAll('.slot-scope-btn').forEach(b => {
    const active = b.dataset.scope === '1';
    b.className = 'slot-scope-btn h-8 px-2.5 rounded-lg border text-xs leading-4 transition-colors ' +
      (active ? 'border-slate-900 bg-slate-900 text-white font-semibold' : 'border-slate-300 bg-white text-slate-700 hover:border-slate-500');
  });
  const list = document.getElementById('slotTargetList');
  const items = [
    `<button type="button" data-slot-target="0" class="w-full text-left px-3.5 py-2.5 rounded-xl border ${slot.manual_override === 0 ? 'border-slate-900 bg-slate-50' : 'border-slate-300 bg-white'} flex items-center justify-between gap-2 text-[13px] leading-5 transition-colors">
      <span class="font-semibold text-slate-900">跟随智能（${esc(autoDesc)}）</span>
      <span class="text-xs text-slate-600">自动</span>
    </button>`,
    `<button type="button" data-slot-target="-1" class="w-full text-left px-3.5 py-2.5 rounded-xl border ${slot.manual_override === -1 ? 'border-indigo-500 bg-indigo-50' : 'border-slate-300 bg-white'} flex items-center justify-between gap-2 text-[13px] leading-5 transition-colors">
      <span class="font-semibold text-slate-900">强制休眠</span>
      <span class="text-xs text-slate-600">手动</span>
    </button>`
  ];
  (appState.servers || []).forEach(s => {
    const locked = isLockActive(s);
    const hr = Math.round(serverHeadroom(s) * 100);
    const active = slot.manual_override === s.id;
    items.push(`<button type="button" data-slot-target="${s.id}" ${locked ? 'disabled' : ''} class="w-full text-left px-3.5 py-2.5 rounded-xl border ${active ? 'border-indigo-500 bg-indigo-50' : 'border-slate-300 bg-white'} flex items-center justify-between gap-2 text-[13px] leading-5 transition-colors ${locked ? 'opacity-50 cursor-not-allowed' : ''}">
      <span class="font-semibold text-slate-900">${esc(s.name)}</span>
      <span class="font-mono-num text-xs ${locked ? 'text-rose-700' : 'text-slate-700'}">${locked ? '已锁' : '余量 ' + hr + '%'}</span>
    </button>`);
  });
  list.innerHTML = items.join('');
  document.getElementById('slotModal').classList.remove('hidden');
}

async function applyManualDuty(serverID) {
  if (manualDutyBusy) return false;
  manualDutyBusy = true;
  const quickSel = document.getElementById('quickRevertSelect');
  const rev = parseQuickRevert(quickSel ? quickSel.value : 'next_slot');
  if (quickSel) quickSel.disabled = true;
  if (appState) renderAll(false);
  try {
    appState = await api('/api/v1/pool/manual', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ server_id: Number(serverID), revert_mode: rev.mode, revert_minutes: rev.minutes })
    });
    manualDutyBusy = false;
    if (quickSel) quickSel.disabled = false;
    renderAll(false);
    toast(Number(serverID) === 0 ? '已切回智能排班' : '已切换当班节点');
    return true;
  } catch (e) {
    manualDutyBusy = false;
    if (quickSel) quickSel.disabled = false;
    if (appState) renderAll(false);
    toast('切换失败: ' + e.message, true);
    return false;
  }
}

async function applySlotOverride(targetID) {
  if (slotOverrideBusy) return;
  slotOverrideBusy = true;
  const startH = Number(document.getElementById('slotModalHour').value);
  const p = (appState && appState.pool) || {};
  let hours = [startH];
  if (selectedSlotScope === '2') hours = [startH, (startH + 1) % 24];
  else if (selectedSlotScope === '3') hours = [startH, (startH + 1) % 24, (startH + 2) % 24];
  else if (selectedSlotScope === 'peak') {
    hours = [];
    for (let h = 0; h < 24; h++) { if (inRange(h, p.peak_start_hour, p.peak_end_hour)) hours.push(h); }
    if (hours.length === 0) hours = [startH];
  }
  const listBtns = document.querySelectorAll('#slotTargetList button[data-slot-target]');
  listBtns.forEach(b => { b.dataset.wasDisabled = b.disabled ? '1' : '0'; b.disabled = true; });
  try {
    appState = await api('/api/v1/pool/schedule', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hours, server_id: Number(targetID) })
    });
    document.getElementById('slotModal').classList.add('hidden');
    renderAll(false);
    toast(Number(targetID) === 0 ? '已恢复智能排班' : `已更新 ${hours.length} 个时段`);
  } catch (e) {
    toast('修改失败: ' + e.message, true);
  } finally {
    slotOverrideBusy = false;
    listBtns.forEach(b => { b.disabled = b.dataset.wasDisabled === '1'; });
  }
}

function collectNotifyPayload() {
  return {
    proxy_url: document.getElementById('nProxyURL').value.trim(),
    telegram_api_base: document.getElementById('nTgApiBase').value.trim(),
    telegram_enabled: document.getElementById('nTgEnabled').checked,
    telegram_bot_token: document.getElementById('nTgToken').value.trim(),
    telegram_chat_id: document.getElementById('nTgChat').value.trim(),
    webhook_enabled: document.getElementById('nWhEnabled').checked,
    webhook_url: document.getElementById('nWhURL').value.trim(),
    weekly_report_enabled: document.getElementById('nWeeklyEnabled').checked
  };
}

async function savePool(syncLimits, btnEl) {
  return withButtonLock(btnEl, async () => {
    const prev = (appState && appState.pool) || {};
    const body = {
      enabled: document.getElementById('pEnabled').checked,
      timezone: prev.timezone || 'Asia/Shanghai',
      active_start_hour: Number(document.getElementById('pActiveStart').value),
      active_end_hour: Number(document.getElementById('pActiveEnd').value),
      peak_start_hour: Number(document.getElementById('pPeakStart').value),
      peak_end_hour: Number(document.getElementById('pPeakEnd').value),
      peak_max_slice_gb: Number(document.getElementById('pPeakBurst').value) || 0,
      strategy: selectedStrategy,
      default_max_traffic_gb: Number(document.getElementById('pMaxTraffic').value) || 200,
      default_max_cost_usd: Number(document.getElementById('pMaxCost').value) || 0.50,
      stop_mode: prev.stop_mode || 'StopCharging',
      make_before_break: prev.make_before_break !== undefined ? prev.make_before_break : true,
      poll_interval_minutes: prev.poll_interval_minutes || 5,
      manual_auto_revert_mode: document.getElementById('pRevertMode').value || 'next_slot',
      manual_auto_revert_minutes: Number(document.getElementById('pRevertMins').value) || 120,
      manual_overrides_auto_reset_daily: document.getElementById('pOverridesAutoReset').checked
    };
    try {
      appState = await api('/api/v1/pool' + (syncLimits ? '?sync_limits=1' : ''), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      formsDirty.strategy = false;
      renderAll(false);
      toast(syncLimits ? '已保存并同步至全池' : '策略已保存');
    } catch (e) { toast('保存失败: ' + e.message, true); }
  });
}

document.addEventListener('DOMContentLoaded', () => {
  applyTheme(document.documentElement.classList.contains('dark'));
  applyPrivacy(localStorage.getItem('cdt_privacy') === '1');

  fillHours(document.getElementById('pActiveStart'), false);
  fillHours(document.getElementById('pActiveEnd'), true);
  fillHours(document.getElementById('pPeakStart'), false);
  fillHours(document.getElementById('pPeakEnd'), true);

  bindRegionCombobox('fRegion');
  bindRegionCombobox('eRegion');
  setRegionSelectValue(document.getElementById('fRegion'), DEFAULT_REGION_ID);
  setRegionSelectValue(document.getElementById('eRegion'), DEFAULT_REGION_ID);

  document.getElementById('themeToggleBtn').addEventListener('click', () => {
    applyTheme(!document.documentElement.classList.contains('dark'));
  });
  document.getElementById('privacyToggleBtn').addEventListener('click', () => {
    const next = !document.body.classList.contains('privacy-mode');
    applyPrivacy(next);
    toast(next ? '隐私打码已开启' : '隐私打码已关闭');
  });

  // Region combobox portal events
  const portalEl = document.getElementById('regionComboboxPortal');
  const searchEl = document.getElementById('regionComboboxSearch');
  const listEl = document.getElementById('regionComboboxList');
  searchEl.addEventListener('input', () => renderRegionComboboxList(searchEl.value));
  searchEl.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' && regionFilteredOptions.length > 0) {
      e.preventDefault(); regionHighlightIdx = (regionHighlightIdx + 1) % regionFilteredOptions.length; updateRegionHighlight(true);
    } else if (e.key === 'ArrowUp' && regionFilteredOptions.length > 0) {
      e.preventDefault(); regionHighlightIdx = (regionHighlightIdx - 1 + regionFilteredOptions.length) % regionFilteredOptions.length; updateRegionHighlight(true);
    } else if (e.key === 'Enter') {
      e.preventDefault(); if (regionHighlightIdx >= 0 && regionFilteredOptions[regionHighlightIdx]) selectRegionOption(regionFilteredOptions[regionHighlightIdx].id);
    } else if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation(); closeRegionCombobox(true);
    } else if (e.key === 'Tab') { closeRegionCombobox(false); }
  });
  listEl.addEventListener('mousemove', e => {
    const optBtn = e.target.closest('button[data-region-idx]');
    if (!optBtn) return;
    const idx = Number(optBtn.dataset.regionIdx);
    if (idx !== regionHighlightIdx) { regionHighlightIdx = idx; updateRegionHighlight(false); }
  });
  listEl.addEventListener('click', e => {
    const optBtn = e.target.closest('button[data-region-opt]');
    if (optBtn) selectRegionOption(optBtn.dataset.regionOpt);
  });
  document.addEventListener('mousedown', e => {
    if (!activeRegionInput || portalEl.contains(e.target) || (activeRegionTrigger && activeRegionTrigger.contains(e.target))) return;
    closeRegionCombobox(false);
  });
  window.addEventListener('resize', () => { if (activeRegionInput) positionRegionCombobox(); });
  window.addEventListener('scroll', e => { if (activeRegionInput && !portalEl.contains(e.target)) positionRegionCombobox(); }, true);

  const fSiteEl = document.getElementById('fSite');
  const eSiteEl = document.getElementById('eSite');
  fSiteEl.addEventListener('change', () => syncSiteCostLabel(fSiteEl, document.getElementById('fMaxCostLabel')));
  eSiteEl.addEventListener('change', () => syncSiteCostLabel(eSiteEl, document.getElementById('eMaxCostLabel')));
  syncSiteCostLabel(fSiteEl, document.getElementById('fMaxCostLabel'));
  syncSiteCostLabel(eSiteEl, document.getElementById('eMaxCostLabel'));
  document.getElementById('pRevertMode').addEventListener('change', syncRevertMinsState);
  syncRevertMinsState();

  document.querySelectorAll('.tab-btn, .mobile-nav-btn').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  const viewAllEventsBtn = document.getElementById('viewAllEventsBtn');
  if (viewAllEventsBtn) viewAllEventsBtn.addEventListener('click', () => switchTab('events'));

  document.querySelectorAll('[data-view-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      serverViewMode = btn.dataset.viewMode;
      localStorage.setItem('cdt_view', serverViewMode);
      if (appState) renderAll(false);
    });
  });

  document.querySelectorAll('[data-ev-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      eventFilterLevel = btn.dataset.evFilter;
      if (appState) renderEvents(appState.events || []);
    });
  });

  document.querySelectorAll('.strategy-card').forEach(c => {
    c.addEventListener('click', () => {
      selectedStrategy = c.dataset.strategy;
      formsDirty.strategy = true;
      document.querySelectorAll('.strategy-card').forEach(x => x.classList.toggle('selected', x === c));
    });
  });
  document.getElementById('tab-strategy').addEventListener('input', () => { formsDirty.strategy = true; });
  document.getElementById('tab-strategy').addEventListener('change', () => { formsDirty.strategy = true; });
  const notifyCard = document.getElementById('notifySettingsCard');
  notifyCard.addEventListener('input', () => { formsDirty.notify = true; });
  notifyCard.addEventListener('change', () => { formsDirty.notify = true; });

  const closeAddModal = () => { closeRegionCombobox(false); document.getElementById('addModal').classList.add('hidden'); };
  const closeServerModal = () => { closeRegionCombobox(false); document.getElementById('serverModal').classList.add('hidden'); };
  const closeSlotModal = () => { document.getElementById('slotModal').classList.add('hidden'); };

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      if (activeRegionInput) { closeRegionCombobox(true); return; }
      closeAddModal(); closeServerModal(); closeSlotModal();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target && e.target.tagName) || '';
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag) || !authStatus.authenticated) return;
    const k = e.key.toLowerCase();
    if (k === 'd') applyTheme(!document.documentElement.classList.contains('dark'));
    else if (k === 'p') {
      const next = !document.body.classList.contains('privacy-mode');
      applyPrivacy(next);
      toast(next ? '隐私打码已开启' : '隐私打码已关闭');
    } else if (k === 'r') {
      document.getElementById('refreshAllBtn').click();
    }
  });

  document.getElementById('dutySelectorPills').addEventListener('click', e => {
    const btn = e.target.closest('button[data-pick-duty]');
    if (btn && !btn.disabled) applyManualDuty(Number(btn.dataset.pickDuty));
  });
  document.getElementById('miniShiftBar').addEventListener('click', e => {
    const btn = e.target.closest('button[data-edit-hour]');
    if (btn) openSlotModal(Number(btn.dataset.editHour));
  });
  document.getElementById('returnAutoBtn').addEventListener('click', () => applyManualDuty(0));
  document.getElementById('quickRevertSelect').addEventListener('change', async e => {
    if (!appState || !appState.pool) return;
    const sel = e.target, prevPool = appState.pool;
    const rev = parseQuickRevert(sel.value);
    const curManualID = (appState.schedule && appState.schedule.mode === 'manual_live') ? appState.schedule.manual_server_id : 0;
    if (curManualID > 0) {
      const ok = await applyManualDuty(curManualID);
      if (!ok) syncQuickRevertSelect(sel, prevPool.manual_auto_revert_mode, prevPool.manual_auto_revert_minutes);
    } else {
      sel.disabled = true;
      try {
        appState = await api('/api/v1/pool', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...prevPool, manual_auto_revert_mode: rev.mode, manual_auto_revert_minutes: rev.minutes })
        });
        renderAll(false);
        toast('已更新切回规则');
      } catch (err) {
        syncQuickRevertSelect(sel, prevPool.manual_auto_revert_mode, prevPool.manual_auto_revert_minutes);
        toast('更新失败: ' + err.message, true);
      } finally { sel.disabled = false; }
    }
  });

  const slotModal = document.getElementById('slotModal');
  document.getElementById('closeSlotModal').addEventListener('click', closeSlotModal);
  slotModal.addEventListener('click', e => { if (e.target === slotModal || e.target.dataset.modalBackdrop === 'slotModal') closeSlotModal(); });
  document.getElementById('ganttPreview').addEventListener('click', e => {
    const btn = e.target.closest('button[data-edit-hour]');
    if (btn) openSlotModal(Number(btn.dataset.editHour));
  });
  document.getElementById('slotScopeBtns').addEventListener('click', e => {
    const btn = e.target.closest('button[data-scope]');
    if (!btn) return;
    selectedSlotScope = btn.dataset.scope;
    document.querySelectorAll('.slot-scope-btn').forEach(b => {
      const active = b.dataset.scope === selectedSlotScope;
      b.className = 'slot-scope-btn h-8 px-2.5 rounded-lg border text-xs leading-4 transition-colors ' +
        (active ? 'border-slate-900 bg-slate-900 text-white font-semibold' : 'border-slate-300 bg-white text-slate-700 hover:border-slate-500');
    });
  });
  document.getElementById('slotTargetList').addEventListener('click', e => {
    const btn = e.target.closest('button[data-slot-target]');
    if (btn && !btn.disabled) applySlotOverride(Number(btn.dataset.slotTarget));
  });
  document.getElementById('resetAllScheduleBtn').addEventListener('click', e => {
    withButtonLock(e.currentTarget, async () => {
      try {
        appState = await api('/api/v1/pool/schedule', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reset_all: true }) });
        renderAll(false);
        toast('已恢复智能排班');
      } catch (err) { toast('恢复失败: ' + err.message, true); }
    });
  });
  document.getElementById('ganttAutoResetDaily').addEventListener('change', async e => {
    const cb = e.target, nextVal = cb.checked;
    cb.disabled = true;
    try {
      appState = await api('/api/v1/pool/schedule', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ auto_reset_daily: nextVal }) });
      renderAll(false);
      toast(nextVal ? '次日自动恢复已开启' : '手动排班将跨日保留');
    } catch (err) { cb.checked = !nextVal; toast('更新失败: ' + err.message, true); }
    finally { cb.disabled = false; }
  });

  document.getElementById('savePoolBtn').addEventListener('click', e => savePool(false, e.currentTarget));
  document.getElementById('saveAndSyncLimitsBtn').addEventListener('click', e => savePool(true, e.currentTarget));

  const addModal = document.getElementById('addModal');
  document.getElementById('openAddModalBtn').addEventListener('click', () => {
    closeRegionCombobox(false);
    if (!document.getElementById('fName').value.trim()) setRegionSelectValue(document.getElementById('fRegion'), DEFAULT_REGION_ID);
    syncSiteCostLabel(fSiteEl, document.getElementById('fMaxCostLabel'));
    addModal.classList.remove('hidden');
  });
  document.getElementById('closeAddModal').addEventListener('click', closeAddModal);
  document.getElementById('cancelAddModal').addEventListener('click', closeAddModal);
  addModal.addEventListener('click', e => { if (e.target === addModal || e.target.dataset.modalBackdrop === 'addModal') closeAddModal(); });

  const serverModal = document.getElementById('serverModal');
  document.getElementById('closeServerModal').addEventListener('click', closeServerModal);
  document.getElementById('cancelServerModal').addEventListener('click', closeServerModal);
  serverModal.addEventListener('click', e => { if (e.target === serverModal || e.target.dataset.modalBackdrop === 'serverModal') closeServerModal(); });
  document.getElementById('copyIPBtn').addEventListener('click', () => copyText(document.getElementById('ePublicIP').textContent, '公网 IP'));
  document.getElementById('copyInstBtn').addEventListener('click', () => copyText(document.getElementById('eInstDisplay').textContent, '实例 ID'));

  document.getElementById('editServerForm').addEventListener('submit', async e => {
    e.preventDefault();
    await withButtonLock(document.getElementById('saveServerBtn'), async () => {
      const id = document.getElementById('eId').value;
      try {
        appState = await api(`/api/v1/servers/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: document.getElementById('eName').value.trim(),
            site: document.getElementById('eSite').value,
            region: document.getElementById('eRegion').value.trim(),
            instance_id: document.getElementById('eInstanceID').value.trim(),
            access_key_id: document.getElementById('eAkID').value.trim(),
            access_key_secret: document.getElementById('eAkSecret').value.trim(),
            max_traffic_gb: Number(document.getElementById('eMaxGB').value) || 200,
            max_cost_usd: Number(document.getElementById('eMaxUSD').value) || 0.50,
            custom_hourly_rate: Math.max(0, Number(document.getElementById('eCustomRate').value) || 0),
            keep_alive: document.getElementById('eKeepAlive').checked
          })
        });
        closeServerModal(); renderAll(false); toast('已保存');
      } catch (err) { toast('保存失败: ' + err.message, true); }
    });
  });

  document.getElementById('modalDeleteBtn').addEventListener('click', async e => {
    const btn = e.currentTarget;
    if (btn.dataset.armed !== '1') { btn.dataset.armed = '1'; btn.textContent = '确认删除'; return; }
    await withButtonLock(btn, async () => {
      try {
        appState = await api(`/api/v1/servers/${document.getElementById('eId').value}`, { method: 'DELETE' });
        closeServerModal(); renderAll(false); toast('已删除');
      } catch (err) { toast('删除失败: ' + err.message, true); }
    });
  });

  document.getElementById('addServerForm').addEventListener('submit', async e => {
    e.preventDefault();
    const formEl = e.target;
    await withButtonLock(document.getElementById('addServerSubmitBtn'), async () => {
      try {
        appState = await api('/api/v1/servers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: document.getElementById('fName').value.trim(),
            site: document.getElementById('fSite').value,
            region: document.getElementById('fRegion').value.trim(),
            instance_id: document.getElementById('fInstanceID').value.trim(),
            access_key_id: document.getElementById('fAkID').value.trim(),
            access_key_secret: document.getElementById('fAkSecret').value.trim(),
            max_traffic_gb: Number(document.getElementById('fMaxGB').value) || 200,
            max_cost_usd: Number(document.getElementById('fMaxUSD').value) || 0.50,
            keep_alive: document.getElementById('fKeepAlive').checked
          })
        });
        formEl.reset();
        setRegionSelectValue(document.getElementById('fRegion'), DEFAULT_REGION_ID);
        syncSiteCostLabel(fSiteEl, document.getElementById('fMaxCostLabel'));
        document.getElementById('fKeepAlive').checked = true;
        closeAddModal(); renderAll(false); toast('已添加，正在同步'); scheduleDelayedRefresh(3000);
      } catch (err) { toast('添加失败: ' + err.message, true); }
    });
  });

  const serversGrid = document.getElementById('serversGrid');
  serversGrid.addEventListener('click', async e => {
    const ipBtn = e.target.closest('button[data-copy-ip]');
    if (ipBtn) { e.stopPropagation(); copyText(ipBtn.dataset.copyIp, '公网 IP'); return; }
    const btn = e.target.closest('button[data-act]');
    if (btn) {
      e.stopPropagation();
      if (btn.dataset.confirm === '1' && btn.dataset.armed !== '1') {
        btn.dataset.armed = '1';
        btn.textContent = '确认停机';
        btn.classList.add('border-rose-400', 'text-rose-700', 'bg-rose-50');
        setTimeout(() => {
          if (btn.isConnected && btn.dataset.armed === '1') {
            btn.dataset.armed = '0';
            btn.textContent = '停机';
            btn.classList.remove('border-rose-400', 'text-rose-700', 'bg-rose-50');
          }
        }, 3000);
        return;
      }
      await withButtonLock(btn, async () => {
        try {
          appState = await api(`/api/v1/servers/${btn.dataset.id}/${btn.dataset.act}`, { method: 'POST' });
          renderAll(false);
          toast('已执行');
        } catch (err) { toast('操作失败: ' + err.message, true); }
      });
      return;
    }
    const card = e.target.closest('[data-open-detail]');
    if (card) openServerDetail(Number(card.dataset.openDetail));
  });
  serversGrid.addEventListener('keydown', e => {
    if ((e.key !== 'Enter' && e.key !== ' ') || e.target.closest('button')) return;
    const card = e.target.closest('[data-open-detail]');
    if (card) { e.preventDefault(); openServerDetail(Number(card.dataset.openDetail)); }
  });

  document.getElementById('refreshAllBtn').addEventListener('click', e => {
    withButtonLock(e.currentTarget, async () => {
      try { await api('/api/v1/refresh-all', { method: 'POST' }); toast('同步中...'); scheduleDelayedRefresh(3000); }
      catch (err) { toast('同步失败: ' + err.message, true); }
    });
  });

  document.getElementById('testNotifyBtn').addEventListener('click', e => {
    withButtonLock(e.currentTarget, async () => {
      try {
        const res = await api('/api/v1/notify/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(collectNotifyPayload()) });
        toast(res.message || '测试消息已发送'); loadState();
      } catch (err) { toast('发送失败: ' + err.message, true); }
    });
  });
  document.getElementById('testWeeklyBtn').addEventListener('click', e => {
    withButtonLock(e.currentTarget, async () => {
      try {
        const res = await api('/api/v1/notify/weekly-test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(collectNotifyPayload()) });
        toast(res.message || '周报已发送'); loadState();
      } catch (err) { toast('发送失败: ' + err.message, true); }
    });
  });
  document.getElementById('saveNotifyBtn').addEventListener('click', e => {
    withButtonLock(e.currentTarget, async () => {
      try {
        appState = await api('/api/v1/notify', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(collectNotifyPayload()) });
        formsDirty.notify = false; renderAll(false); toast('通知设置已保存');
      } catch (err) { toast('保存失败: ' + err.message, true); }
    });
  });

  bindAuthEvents();
  checkAuthAndBoot();
  setInterval(() => { if (authStatus.authenticated && !document.hidden) loadState(); }, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && authStatus.authenticated) loadState(); });
});
