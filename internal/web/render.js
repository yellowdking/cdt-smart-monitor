const SERVER_COLORS = ['#3B82F6', '#10B981', '#8B5CF6', '#F59E0B', '#EC4899', '#06B6D4'];

function serverColor(serverId, servers) {
  const idx = (servers || []).findIndex(s => s.id === serverId);
  return SERVER_COLORS[(idx >= 0 ? idx : 0) % SERVER_COLORS.length];
}

function computeNextTransition(sched) {
  if (!sched || !Array.isArray(sched.hours) || sched.hours.length < 24) return null;
  const curH = sched.current_hour;
  const curSlot = sched.hours[curH];
  if (!curSlot) return null;
  const nowMin = new Date().getMinutes();
  for (let step = 1; step <= 24; step++) {
    const nextH = (curH + step) % 24;
    const slot = sched.hours[nextH];
    if (slot.server_id !== curSlot.server_id || slot.phase !== curSlot.phase) {
      const totalMins = step * 60 - nowMin;
      const hrs = Math.floor(totalMins / 60);
      const mins = totalMins % 60;
      const dur = hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
      const action = slot.phase === 'idle' ? '休眠' : (slot.server_name || '切换');
      return { hour: nextH, dur, action, isWake: curSlot.phase === 'idle' && slot.phase !== 'idle' };
    }
  }
  return null;
}

function renderPasskeys(list) {
  const box = document.getElementById('passkeysList');
  const badge = document.getElementById('httpsStatusBadge');
  if (!box || !badge) return;
  const isSecure = window.isSecureContext || authStatus.is_https;
  badge.textContent = isSecure ? 'HTTPS 可用' : '需 HTTPS';
  badge.className = isSecure
    ? 'px-2.5 py-1 rounded-full text-xs leading-4 border border-emerald-300 bg-emerald-50 text-emerald-800'
    : 'px-2.5 py-1 rounded-full text-xs leading-4 border border-amber-300 bg-amber-50 text-amber-900';
  if (!list || list.length === 0) {
    box.innerHTML = '<div class="text-slate-600 text-[13px] leading-5 py-3">暂无 Passkey</div>';
    return;
  }
  box.innerHTML = list.map(pk => `
    <div class="flex items-center justify-between gap-2 py-2.5">
      <div class="min-w-0 truncate"><span class="text-slate-900 font-semibold">${esc(pk.name)}</span> <span class="font-mono-num text-xs leading-4 text-slate-600 ml-2">${esc(pk.created_at)}</span></div>
      <button type="button" data-del-pk="${esc(pk.id)}" class="h-7 px-2.5 rounded-lg border border-slate-300 hover:border-rose-400 text-xs leading-4 text-slate-700 hover:text-rose-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed shrink-0">删除</button>
    </div>
  `).join('');
}

function renderAll(forceSyncForms) {
  if (!appState) return;
  const p = appState.pool || {};
  const servers = appState.servers || [];
  const sched = appState.schedule || null;
  const healthy = servers.filter(s => s.in_pool && !isLockActive(s));
  const curSlot = (sched && Array.isArray(sched.hours)) ? sched.hours[sched.current_hour] : null;
  const curPhase = curSlot ? curSlot.phase : '';
  const activeDutyID = (!p.enabled || curPhase === 'idle' || curPhase === 'exhausted') ? 0 : (p.current_server_id || 0);

  const badge = document.getElementById('peakSplitBadge');
  if (sched && sched.mode === 'manual_live') {
    badge.textContent = `手动：${sched.manual_server_name || '已指定'}` + (sched.manual_until ? ` · ${sched.manual_until} 切回` : '');
  } else if (sched && sched.mode === 'manual_slot') {
    badge.textContent = curPhase === 'idle' ? '手动休眠' : `手动排班 · 均衡 ${sched.balance_score}%`;
  } else if (!p.enabled) {
    badge.textContent = '轮换未启用';
  } else if (curPhase === 'idle') {
    badge.textContent = '休眠中';
  } else if (curPhase === 'exhausted') {
    badge.textContent = '全池熔断';
  } else {
    badge.textContent = healthy.length >= 2
      ? `均衡 ${sched ? sched.balance_score + '%' : ''} · ${healthy.length} 台`
      : `健康 ${healthy.length} 台`;
  }

  const dutySrv = activeDutyID > 0 ? servers.find(s => s.id === activeDutyID) : null;
  const totalTraffic = servers.reduce((acc, s) => acc + (Number(s.used_traffic_gb) || 0), 0);
  const totalTrafficCap = servers.reduce((acc, s) => acc + (Number(s.max_traffic_gb) || 0), 0);
  let usdCost = 0, cnyCost = 0, hasUSD = false, hasCNY = false;
  servers.forEach(s => {
    const c = Number(s.billed_cost_usd) || 0;
    if (s.site === 'china') { cnyCost += c; hasCNY = true; }
    else { usdCost += c; hasUSD = true; }
  });

  document.getElementById('kpiHealthy').textContent = `${healthy.length} / ${servers.length}`;
  let dutyLabel = '待分配';
  if (!p.enabled) dutyLabel = '未启用';
  else if (curPhase === 'idle') dutyLabel = '休眠中';
  else if (curPhase === 'exhausted') dutyLabel = '全池熔断';
  else if (dutySrv) dutyLabel = (dutySrv.status === 'Running' || dutySrv.status === 'Starting') ? dutySrv.name : `${dutySrv.name} · 待拉起`;
  document.getElementById('kpiDuty').textContent = dutyLabel;
  document.getElementById('kpiTraffic').textContent = `${totalTraffic.toFixed(1)} GB`;
  const kpiTrafficSub = document.getElementById('kpiTrafficSub');
  if (kpiTrafficSub) kpiTrafficSub.textContent = totalTrafficCap > 0 ? `/ ${totalTrafficCap} GB` : '';

  const kpiCostEl = document.getElementById('kpiCost');
  if (hasUSD && hasCNY) {
    kpiCostEl.textContent = `$${usdCost.toFixed(2)} + ¥${cnyCost.toFixed(2)}`;
    kpiCostEl.title = `$${usdCost.toFixed(3)} + ¥${cnyCost.toFixed(3)}`;
    kpiCostEl.className = 'font-mono-num text-base sm:text-lg leading-7 font-semibold text-slate-900 mt-1 truncate';
  } else if (hasCNY) {
    kpiCostEl.textContent = `¥${cnyCost.toFixed(3)}`;
    kpiCostEl.title = '';
    kpiCostEl.className = 'font-mono-num text-xl leading-7 font-semibold text-slate-900 mt-1';
  } else {
    kpiCostEl.textContent = `$${usdCost.toFixed(3)}`;
    kpiCostEl.title = '';
    kpiCostEl.className = 'font-mono-num text-xl leading-7 font-semibold text-slate-900 mt-1';
  }

  if (forceSyncForms || !formsDirty.strategy) {
    document.getElementById('pEnabled').checked = !!p.enabled;
    document.getElementById('pActiveStart').value = p.active_start_hour;
    document.getElementById('pActiveEnd').value = p.active_end_hour;
    document.getElementById('pPeakStart').value = p.peak_start_hour;
    document.getElementById('pPeakEnd').value = p.peak_end_hour;
    document.getElementById('pPeakBurst').value = p.peak_max_slice_gb;
    document.getElementById('pMaxTraffic').value = p.default_max_traffic_gb;
    document.getElementById('pMaxCost').value = p.default_max_cost_usd;
    document.getElementById('pRevertMode').value = p.manual_auto_revert_mode || 'next_slot';
    document.getElementById('pRevertMins').value = p.manual_auto_revert_minutes || 120;
    document.getElementById('pOverridesAutoReset').checked = p.manual_overrides_auto_reset_daily !== false;
    selectedStrategy = p.strategy || 'smart_hybrid';
    document.querySelectorAll('.strategy-card').forEach(c => c.classList.toggle('selected', c.dataset.strategy === selectedStrategy));
    syncRevertMinsState();
  }

  if (forceSyncForms || !formsDirty.notify) {
    const n = appState.notify || {};
    document.getElementById('nProxyURL').value = n.proxy_url || '';
    document.getElementById('nTgApiBase').value = n.telegram_api_base || '';
    document.getElementById('nTgEnabled').checked = !!n.telegram_enabled;
    document.getElementById('nTgToken').value = n.telegram_bot_token || '';
    document.getElementById('nTgChat').value = n.telegram_chat_id || '';
    document.getElementById('nWhEnabled').checked = !!n.webhook_enabled;
    document.getElementById('nWhURL').value = n.webhook_url || '';
    document.getElementById('nWeeklyEnabled').checked = !!n.weekly_report_enabled;
  }

  if (appState.auth) renderPasskeys(appState.auth.passkeys || []);

  renderDutyControl(servers, p, sched, activeDutyID, curPhase);
  renderServers(servers, activeDutyID);
  renderRecentEvents(appState.events || []);
  renderGantt(servers, p, sched);
  renderEvents(appState.events || []);
}

function renderDutyControl(servers, p, sched, activeDutyID, curPhase) {
  const modeBadge = document.getElementById('dutyModeBadge');
  const scoreBadge = document.getElementById('balanceScoreBadge');
  const nextBadge = document.getElementById('nextSwitchBadge');
  const pillsBox = document.getElementById('dutySelectorPills');
  const returnBtn = document.getElementById('returnAutoBtn');
  const quickSel = document.getElementById('quickRevertSelect');
  const miniBar = document.getElementById('miniShiftBar');

  const mode = (sched && sched.mode) || 'auto';
  const score = sched ? sched.balance_score : 100;
  const isManual = mode === 'manual_live' || mode === 'manual_slot';

  syncQuickRevertSelect(quickSel, p.manual_auto_revert_mode || 'next_slot', p.manual_auto_revert_minutes || 120);

  if (mode === 'manual_live') {
    const rem = sched.manual_until ? `${sched.manual_until} 切回` : '保持手动';
    modeBadge.textContent = `手动：${sched.manual_server_name || '—'} · ${rem}`;
    modeBadge.className = 'inline-flex items-center px-2.5 py-1 rounded-full text-xs leading-4 border border-indigo-300 bg-indigo-50 text-indigo-900';
  } else if (mode === 'manual_slot') {
    modeBadge.textContent = sched.mode_summary || '手动排班';
    modeBadge.className = 'inline-flex items-center px-2.5 py-1 rounded-full text-xs leading-4 border border-sky-300 bg-sky-50 text-sky-900';
  } else if (curPhase === 'idle') {
    modeBadge.textContent = '休眠时段';
    modeBadge.className = 'inline-flex items-center px-2.5 py-1 rounded-full text-xs leading-4 border border-slate-300 bg-slate-100 text-slate-700';
  } else if (curPhase === 'exhausted') {
    modeBadge.textContent = '全池熔断';
    modeBadge.className = 'inline-flex items-center px-2.5 py-1 rounded-full text-xs leading-4 border border-rose-300 bg-rose-50 text-rose-800';
  } else {
    modeBadge.textContent = '智能排班';
    modeBadge.className = 'inline-flex items-center px-2.5 py-1 rounded-full text-xs leading-4 border border-emerald-300 bg-emerald-50 text-emerald-800';
  }

  scoreBadge.textContent = `均衡 ${score}%`;
  scoreBadge.className = score >= 85
    ? 'inline-flex items-center px-2.5 py-1 rounded-full text-xs leading-4 font-mono-num border border-emerald-300 bg-emerald-50 text-emerald-800'
    : (score >= 65
      ? 'inline-flex items-center px-2.5 py-1 rounded-full text-xs leading-4 font-mono-num border border-amber-300 bg-amber-50 text-amber-900'
      : 'inline-flex items-center px-2.5 py-1 rounded-full text-xs leading-4 font-mono-num border border-rose-300 bg-rose-50 text-rose-800');

  if (nextBadge) {
    const next = computeNextTransition(sched);
    if (next && p.enabled) {
      const verb = next.isWake ? '距开机' : '距切换';
      nextBadge.textContent = `${verb} ${next.dur} → ${next.action}`;
      nextBadge.classList.remove('hidden');
    } else {
      nextBadge.classList.add('hidden');
    }
  }

  if (isManual) {
    returnBtn.className = 'h-8 px-3 rounded-lg text-xs leading-4 font-semibold btn-primary whitespace-nowrap inline-flex items-center disabled:opacity-50 disabled:cursor-not-allowed';
    returnBtn.disabled = manualDutyBusy;
  } else {
    returnBtn.className = 'h-8 px-3 rounded-lg text-xs leading-4 bg-slate-100 text-slate-600 border border-slate-300 whitespace-nowrap inline-flex items-center cursor-default opacity-60';
    returnBtn.disabled = true;
  }

  const autoCls = !isManual
    ? 'border-slate-900 bg-slate-900 text-white font-semibold'
    : 'border-slate-300 bg-white text-slate-800 hover:border-slate-900';

  const pills = [
    `<button type="button" data-pick-duty="0" ${manualDutyBusy ? 'disabled' : ''} class="h-8 px-3 rounded-xl border text-[13px] leading-4 inline-flex items-center transition-colors disabled:opacity-50 ${autoCls}">智能自动</button>`
  ];
  servers.forEach(s => {
    const locked = isLockActive(s);
    const hr = Math.round(serverHeadroom(s) * 100);
    const isManualSelected = mode === 'manual_live' && sched.manual_server_id === s.id;
    const isCurrentAuto = !isManual && activeDutyID > 0 && activeDutyID === s.id;
    let cls = 'border-slate-300 bg-white text-slate-800 hover:border-indigo-500';
    if (locked) cls = 'border-slate-300 bg-slate-100 text-slate-600 opacity-75 cursor-not-allowed';
    else if (isManualSelected) cls = 'border-indigo-600 bg-indigo-600 text-white font-semibold';
    else if (isCurrentAuto) cls = 'border-emerald-400 bg-emerald-50 text-emerald-900 font-semibold';
    const tag = locked ? '已锁' : (isManualSelected ? '手动' : `${hr}%`);
    const tagCls = isManualSelected ? 'text-indigo-100' : (isCurrentAuto ? 'text-emerald-800' : 'text-slate-600');
    const dot = `<span class="w-2 h-2 rounded-full shrink-0" style="background:${serverColor(s.id, servers)}"></span>`;
    pills.push(`<button type="button" data-pick-duty="${s.id}" ${(locked || manualDutyBusy) ? 'disabled' : ''} class="h-8 px-3 rounded-xl border text-[13px] leading-4 inline-flex items-center gap-1.5 transition-colors disabled:opacity-60 ${cls}">${dot}<span>${esc(s.name)}</span><span class="font-mono-num text-xs leading-4 font-normal ${tagCls}">${tag}</span></button>`);
  });
  pillsBox.innerHTML = pills.join('');

  if (miniBar && sched && Array.isArray(sched.hours) && sched.hours.length === 24) {
    miniBar.innerHTML = sched.hours.map(slot => {
      let bg = 'var(--bg-muted)';
      if (slot.phase === 'exhausted') bg = '#F43F5E';
      else if (slot.server_id > 0) bg = serverColor(slot.server_id, servers);
      const opacity = slot.phase === 'peak' ? '1' : (slot.server_id > 0 ? '0.62' : '0.45');
      const curRing = slot.is_current_hour ? 'box-shadow:0 0 0 2px var(--text-primary);z-index:2;' : '';
      const tip = `${String(slot.hour).padStart(2, '0')}:00 ${slot.server_name || '休眠'}${slot.phase === 'peak' ? ' (高峰)' : ''}`;
      return `<button type="button" data-edit-hour="${slot.hour}" title="${esc(tip)}" class="shift-cell" style="background:${bg};opacity:${opacity};${curRing}"></button>`;
    }).join('');
  }
}

function buildServerMetrics(s) {
  const pl = getServerPlan(s.id);
  const usedT = Number(s.used_traffic_gb) || 0;
  const maxT = Number(s.max_traffic_gb) || 0;
  const billedC = Number(s.billed_cost_usd) || 0;
  const maxC = Number(s.max_cost_usd) || 0;
  const effT = applyBuffer(maxT, 30);
  const hasProj = !!(pl && pl.has_cost_projection);
  const projNow = hasProj ? (Number(pl.projected_cost_usd) || billedC) : billedC;
  const projMonthEnd = hasProj ? (Number(pl.projected_month_end_usd) || projNow) : projNow;
  const effC = (pl && Number(pl.effective_cost_cap) > 0) ? Number(pl.effective_cost_cap) : applyBuffer(maxC, 0.05);
  const displayC = Math.max(billedC, projNow);
  const tPct = Math.max(0, Math.min(100, (usedT / Math.max(1, maxT)) * 100));
  const cPct = Math.max(0, Math.min(100, (displayC / Math.max(0.01, maxC)) * 100));
  const tTickPct = maxT > 0 && effT > 0 && effT < maxT ? (effT / maxT) * 100 : 0;
  const cTickPct = maxC > 0 && effC > 0 && effC < maxC ? (effC / maxC) * 100 : 0;
  const locked = isLockActive(s);
  const lockReason = String(s.lock_reason || '').trim();
  const isProjLock = lockReason === 'projected_cost_cutoff';
  const sym = currencySym(s.site);
  const showLiveProj = hasProj && projNow > billedC + 0.004;
  const showMonthEndProj = hasProj && (isProjLock || (effC > 0 && projMonthEnd >= effC * 0.85)) && projMonthEnd > displayC + 0.004;
  const costSuffix = showMonthEndProj
    ? ` <span class="text-amber-700 font-medium">· 月底 ${sym}${projMonthEnd.toFixed(3)}</span>`
    : (showLiveProj ? ` <span class="text-amber-700 font-medium">· 实时 ${sym}${projNow.toFixed(3)}</span>` : '');
  const costAlert = effC > 0 && (displayC >= effC || (showMonthEndProj && projMonthEnd >= effC));
  const hourlyRate = pl && Number(pl.effective_hourly_rate) > 0 ? Number(pl.effective_hourly_rate) : 0;
  const costTitle = hourlyRate > 0 ? `实账 ${sym}${billedC.toFixed(3)} · 实时 ${sym}${projNow.toFixed(3)} · ${sym}${hourlyRate.toFixed(4)}/h` : '';
  return {
    pl, usedT, maxT, billedC, maxC, effT, effC, displayC, tPct, cPct, tTickPct, cTickPct,
    locked, lockReason, isProjLock, sym, costSuffix, costAlert, costTitle,
    headroomPct: Math.round(serverHeadroom(s) * 100),
    weightPct: pl ? (Number(pl.weight_pct) || 0) : 0,
    schedHours: pl ? (Number(pl.scheduled_hours) || 0) : 0
  };
}

function renderServers(servers, currentID) {
  const grid = document.getElementById('serversGrid');
  document.querySelectorAll('[data-view-mode]').forEach(btn => {
    const active = btn.dataset.viewMode === serverViewMode;
    btn.className = active
      ? 'h-7 px-2.5 rounded-lg text-xs leading-4 font-semibold btn-primary'
      : 'h-7 px-2.5 rounded-lg text-xs leading-4 text-slate-600 hover:text-slate-900 transition-colors';
  });

  if (servers.length === 0) {
    grid.className = 'grid grid-cols-1';
    grid.innerHTML = '<div class="text-center py-14 card-surface rounded-2xl text-sm leading-5 text-slate-600">暂无节点，点击右上角「+ 添加节点」</div>';
    return;
  }

  if (serverViewMode === 'table') {
    grid.className = 'block';
    grid.innerHTML = renderServersTable(servers, currentID);
    return;
  }

  grid.className = 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4';
  grid.innerHTML = servers.map(s => {
    const m = buildServerMetrics(s);
    const isDutySlot = currentID > 0 && s.id === currentID;
    const isRun = s.status === 'Running';
    const isRunLike = isRun || s.status === 'Starting';
    const isActiveDuty = isDutySlot && isRunLike;
    const dotCls = isRun ? 'bg-emerald-500 live-dot' : 'bg-slate-400';
    const stText = isRun ? 'text-emerald-800' : 'text-slate-600';
    const dutyTag = isActiveDuty
      ? '<span class="shrink-0 text-xs leading-4 font-semibold px-2 py-0.5 rounded-full bg-indigo-600 text-white">当班中</span>'
      : (isDutySlot ? '<span class="shrink-0 text-xs leading-4 font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800">待拉起</span>' : '');
    const powerBtn = isRunLike
      ? `<button type="button" data-act="stop" data-confirm="1" data-id="${s.id}" class="h-7 px-2.5 rounded-lg border border-slate-300 hover:border-rose-400 font-medium text-slate-800 hover:text-rose-700 bg-white transition-colors disabled:opacity-50">停机</button>`
      : `<button type="button" data-act="start" data-id="${s.id}" class="h-7 px-2.5 rounded-lg border border-slate-300 hover:border-emerald-500 font-medium text-slate-800 hover:text-emerald-800 bg-white transition-colors disabled:opacity-50">开机</button>`;
    const ipPill = s.public_ip
      ? `<button type="button" data-copy-ip="${esc(s.public_ip)}" title="点击复制公网 IP" class="privacy-blur inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-50 border border-slate-200 hover:border-slate-400 font-mono-num text-xs leading-4 text-slate-700 transition-colors">${esc(s.public_ip)}</button>`
      : '';
    const planTag = !m.locked && m.weightPct > 0
      ? `<span class="font-mono-num text-[11px] leading-4 text-slate-600" title="今日权重与排班时长">${m.weightPct}% · ${m.schedHours}h</span>`
      : '';

    const cardBody = `
      <div class="p-5 flex flex-col justify-between gap-4 h-full cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 rounded-2xl" tabindex="0" role="button" data-open-detail="${s.id}">
        <div class="space-y-3">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <div class="flex items-center gap-2 min-w-0">
                <span class="w-2 h-2 rounded-full shrink-0" style="background:${serverColor(s.id, servers)}"></span>
                <span class="font-semibold text-base leading-6 text-slate-900 truncate">${esc(s.name)}</span>
                ${dutyTag}
              </div>
              <div class="flex flex-wrap items-center gap-1.5 mt-1">
                ${s.region ? `<span class="text-xs leading-4 text-slate-600 truncate" title="${esc(formatRegionLabel(s.region))}">${esc(ALIYUN_REGION_MAP[s.region] || s.region)}</span>` : ''}
                ${ipPill}
              </div>
            </div>
            <span class="shrink-0 inline-flex items-center gap-1.5 text-xs leading-4 font-medium mt-1 ${stText}">
              <span class="w-2 h-2 rounded-full ${dotCls}"></span>${esc(s.status || 'Unknown')}
            </span>
          </div>

          ${m.locked ? `<div class="text-xs leading-4 px-3 py-1.5 rounded-lg ${m.isProjLock ? 'bg-amber-50 border border-amber-300 text-amber-900' : 'bg-rose-50 border border-rose-300 text-rose-800'}">${esc(formatLockReason(m.lockReason))}</div>` : ''}
          ${s.last_error ? `<div class="text-xs leading-4 px-3 py-1.5 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 truncate" title="${esc(s.last_error)}">${esc(s.last_error)}</div>` : ''}

          <div class="space-y-3 pt-0.5">
            <div>
              <div class="flex justify-between text-sm leading-5 mb-1.5">
                <span class="text-slate-700">CDT 流量</span>
                <span class="font-mono-num font-semibold text-slate-900">${m.usedT.toFixed(2)} <span class="text-slate-600 font-normal">/ ${m.maxT} GB</span></span>
              </div>
              <div class="meter-track">
                <div class="meter-fill ${m.effT > 0 && m.usedT >= m.effT ? 'bg-rose-600' : 'bg-slate-900'}" style="width:${m.tPct.toFixed(1)}%"></div>
                ${m.tTickPct > 0 ? `<span class="threshold-tick" style="left:${m.tTickPct.toFixed(1)}%" title="保护线 ${m.effT.toFixed(0)} GB"></span>` : ''}
              </div>
            </div>
            <div ${m.costTitle ? `title="${esc(m.costTitle)}"` : ''}>
              <div class="flex justify-between text-sm leading-5 mb-1.5 gap-2">
                <span class="text-slate-700 shrink-0">本月费用</span>
                <span class="font-mono-num font-semibold text-slate-900 text-right">${m.sym}${m.billedC.toFixed(3)}${m.costSuffix} <span class="text-slate-600 font-normal">/ ${m.sym}${m.maxC.toFixed(2)}</span></span>
              </div>
              <div class="meter-track">
                <div class="meter-fill ${m.costAlert ? 'bg-rose-600' : 'bg-amber-500'}" style="width:${m.cPct.toFixed(1)}%"></div>
                ${m.cTickPct > 0 ? `<span class="threshold-tick" style="left:${m.cTickPct.toFixed(1)}%" title="保护线 ${m.sym}${m.effC.toFixed(2)}"></span>` : ''}
              </div>
            </div>
          </div>
        </div>

        <div class="pt-3 border-t border-slate-200 flex items-center justify-between gap-1.5 text-xs leading-4">
          <div class="flex flex-wrap items-center gap-1.5">
            ${powerBtn}
            <button type="button" data-act="refresh" data-id="${s.id}" class="h-7 px-2.5 rounded-lg border border-slate-300 hover:border-slate-900 font-medium text-slate-800 bg-white transition-colors disabled:opacity-50">刷新</button>
            <button type="button" data-act="toggle-keepalive" data-id="${s.id}" class="h-7 px-2.5 rounded-lg border font-medium transition-colors disabled:opacity-50 ${s.keep_alive ? 'border-emerald-300 bg-emerald-50 text-emerald-800' : 'border-slate-300 text-slate-700 bg-white'}">${s.keep_alive ? '保活' : '未保活'}</button>
            ${m.locked ? `<button type="button" data-act="unlock" data-id="${s.id}" class="h-7 px-2.5 rounded-lg border border-blue-300 bg-blue-50 font-medium text-blue-800 transition-colors disabled:opacity-50">解锁</button>` : ''}
          </div>
          <div class="flex items-center gap-2 shrink-0">
            ${planTag}
            <span class="font-mono-num text-xs leading-4 font-semibold text-slate-700" title="综合余量">${m.headroomPct}%</span>
          </div>
        </div>
      </div>`;

    return isActiveDuty
      ? `<div class="duty-glow-wrap"><div class="duty-glow-inner">${cardBody}</div></div>`
      : `<div class="server-card-normal rounded-2xl">${cardBody}</div>`;
  }).join('');
}

function renderServersTable(servers, currentID) {
  const rows = servers.map(s => {
    const m = buildServerMetrics(s);
    const isDutySlot = currentID > 0 && s.id === currentID;
    const isRun = s.status === 'Running';
    const isRunLike = isRun || s.status === 'Starting';
    const isActiveDuty = isDutySlot && isRunLike;
    const dutyTag = isActiveDuty
      ? '<span class="text-[11px] leading-4 font-semibold px-1.5 py-0.5 rounded-full bg-indigo-600 text-white">当班</span>'
      : (isDutySlot ? '<span class="text-[11px] leading-4 font-semibold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800">待拉起</span>' : '');
    const powerBtn = isRunLike
      ? `<button type="button" data-act="stop" data-confirm="1" data-id="${s.id}" class="h-7 px-2 rounded-lg border border-slate-300 hover:border-rose-400 text-xs text-slate-800 hover:text-rose-700 bg-white">停机</button>`
      : `<button type="button" data-act="start" data-id="${s.id}" class="h-7 px-2 rounded-lg border border-slate-300 hover:border-emerald-500 text-xs text-slate-800 hover:text-emerald-800 bg-white">开机</button>`;

    return `<tr data-open-detail="${s.id}" class="hover:bg-slate-50 cursor-pointer transition-colors">
      <td class="px-4 py-3 whitespace-nowrap">
        <div class="flex items-center gap-2">
          <span class="w-2 h-2 rounded-full ${isRun ? 'bg-emerald-500 live-dot' : 'bg-slate-400'}"></span>
          <span class="font-semibold text-slate-900">${esc(s.name)}</span>
          ${dutyTag}
          ${m.locked ? '<span class="text-[11px] px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-300">已锁</span>' : ''}
        </div>
        <div class="text-xs text-slate-600 mt-0.5">${esc(ALIYUN_REGION_MAP[s.region] || s.region || '—')}</div>
      </td>
      <td class="px-4 py-3 whitespace-nowrap">
        ${s.public_ip ? `<button type="button" data-copy-ip="${esc(s.public_ip)}" class="privacy-blur font-mono-num text-xs text-slate-700 hover:text-slate-900 underline decoration-dotted underline-offset-2">${esc(s.public_ip)}</button>` : '<span class="text-xs text-slate-600">—</span>'}
      </td>
      <td class="px-4 py-3 min-w-[140px]">
        <div class="font-mono-num text-xs text-slate-900 mb-1">${m.usedT.toFixed(1)} / ${m.maxT} GB</div>
        <div class="meter-track"><div class="meter-fill ${m.effT > 0 && m.usedT >= m.effT ? 'bg-rose-600' : 'bg-slate-900'}" style="width:${m.tPct.toFixed(1)}%"></div>${m.tTickPct > 0 ? `<span class="threshold-tick" style="left:${m.tTickPct.toFixed(1)}%"></span>` : ''}</div>
      </td>
      <td class="px-4 py-3 min-w-[140px]">
        <div class="font-mono-num text-xs text-slate-900 mb-1">${m.sym}${m.billedC.toFixed(3)}${m.costSuffix} / ${m.sym}${m.maxC.toFixed(2)}</div>
        <div class="meter-track"><div class="meter-fill ${m.costAlert ? 'bg-rose-600' : 'bg-amber-500'}" style="width:${m.cPct.toFixed(1)}%"></div>${m.cTickPct > 0 ? `<span class="threshold-tick" style="left:${m.cTickPct.toFixed(1)}%"></span>` : ''}</div>
      </td>
      <td class="px-4 py-3 whitespace-nowrap font-mono-num text-xs text-slate-700">
        ${m.locked ? '—' : `${m.weightPct}% · ${m.schedHours}h`}
      </td>
      <td class="px-4 py-3 whitespace-nowrap text-right">
        <div class="inline-flex items-center gap-1.5">
          ${powerBtn}
          <button type="button" data-act="refresh" data-id="${s.id}" class="h-7 px-2 rounded-lg border border-slate-300 text-xs text-slate-800 bg-white">刷新</button>
          ${m.locked ? `<button type="button" data-act="unlock" data-id="${s.id}" class="h-7 px-2 rounded-lg border border-blue-300 bg-blue-50 text-xs text-blue-800">解锁</button>` : ''}
        </div>
      </td>
    </tr>`;
  }).join('');

  return `<div class="card-surface rounded-2xl overflow-x-auto">
    <table class="w-full text-left text-sm">
      <thead class="border-b border-slate-200 text-xs text-slate-600 bg-slate-50">
        <tr>
          <th class="px-4 py-2.5 font-medium">节点</th>
          <th class="px-4 py-2.5 font-medium">公网 IP</th>
          <th class="px-4 py-2.5 font-medium">CDT 流量</th>
          <th class="px-4 py-2.5 font-medium">本月费用</th>
          <th class="px-4 py-2.5 font-medium">权重 / 今日</th>
          <th class="px-4 py-2.5 font-medium text-right">操作</th>
        </tr>
      </thead>
      <tbody class="divide-y divide-slate-200">${rows}</tbody>
    </table>
  </div>`;
}

function renderRecentEvents(events) {
  const box = document.getElementById('recentEventsList');
  if (!box) return;
  const top = (events || []).slice(0, 4);
  if (top.length === 0) {
    box.innerHTML = '<div class="text-slate-600 text-xs py-3 text-center">暂无动态</div>';
    return;
  }
  box.innerHTML = top.map(ev => {
    const badge = ev.level === 'error'
      ? 'text-rose-800 bg-rose-50 border-rose-300'
      : (ev.level === 'warn' ? 'text-amber-900 bg-amber-50 border-amber-300' : 'text-slate-700 bg-slate-50 border-slate-300');
    return `<div class="flex flex-wrap items-center gap-2 py-2 text-xs leading-5">
      <span class="font-mono-num text-slate-600 shrink-0">${esc(String(ev.time || '').slice(5))}</span>
      <span class="px-1.5 py-0.5 rounded border text-[11px] leading-4 shrink-0 ${badge}">${esc(ev.action)}</span>
      <span class="font-semibold text-slate-900 shrink-0">${esc(ev.server)}</span>
      <span class="text-slate-700 truncate">${esc(ev.message)}</span>
    </div>`;
  }).join('');
}

function renderGantt(servers, p, sched) {
  const box = document.getElementById('ganttPreview');
  const modeBadge = document.getElementById('ganttModeBadge');
  const strip = document.getElementById('serverLoadStrip');
  const autoResetCb = document.getElementById('ganttAutoResetDaily');
  const resetAllBtn = document.getElementById('resetAllScheduleBtn');
  if (autoResetCb) autoResetCb.checked = p.manual_overrides_auto_reset_daily !== false;
  if (!sched || !sched.hours) {
    box.innerHTML = '<div class="col-span-full text-sm text-slate-600 py-4 text-center">加载中...</div>';
    return;
  }
  if (modeBadge) {
    const ovTxt = sched.active_override_count > 0 ? ` · ${sched.active_override_count} 处手动` : '';
    modeBadge.textContent = `均衡 ${sched.balance_score}% · ${sched.balance_status}${ovTxt}`;
  }
  if (resetAllBtn) {
    const hasManual = sched.active_override_count > 0 || sched.mode !== 'auto';
    resetAllBtn.classList.toggle('opacity-50', !hasManual);
  }
  if (strip) {
    const plans = sched.server_plans || [];
    strip.innerHTML = plans.map(pl => {
      const cls = pl.eligible ? 'border-slate-300 bg-slate-50 text-slate-700' : 'border-rose-300 bg-rose-50 text-rose-800';
      return `<span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border font-mono-num text-xs leading-4 ${cls}">
        <span class="w-2 h-2 rounded-full" style="background:${serverColor(pl.server_id, servers)}"></span>
        <strong class="font-sans text-slate-900">${esc(pl.name)}</strong>
        <span>余量 ${Number(pl.headroom_pct) || 0}%</span>
        <span class="text-slate-400">·</span>
        <span>权重 ${Number(pl.weight_pct) || 0}%</span>
        <span class="text-slate-400">·</span>
        <span>${Number(pl.scheduled_hours) || 0}h (高峰 ${Number(pl.peak_hours) || 0}h)</span>
      </span>`;
    }).join('');
  }
  box.innerHTML = sched.hours.map(slot => {
    const safeName = String(slot.server_name || '—');
    let cls = 'bg-slate-50 text-slate-700 border-slate-300 hover:border-slate-500';
    let hrCls = 'text-slate-600';
    let lbl = '休眠';
    if (slot.phase === 'exhausted') {
      cls = 'bg-rose-50 text-rose-800 border-rose-300'; hrCls = 'text-rose-700'; lbl = '无可用';
    } else if (slot.source === 'manual_slot' || slot.source === 'manual_live') {
      cls = 'bg-indigo-50 text-indigo-900 border-indigo-400'; hrCls = 'text-indigo-700'; lbl = slot.server_id > 0 ? safeName.slice(0, 6) : '休眠';
    } else if (slot.phase === 'peak') {
      cls = 'bg-amber-50 text-amber-900 border-amber-400'; hrCls = 'text-amber-800'; lbl = safeName.slice(0, 6);
    } else if (slot.phase === 'normal') {
      cls = 'bg-blue-50 text-blue-900 border-blue-300'; hrCls = 'text-blue-800'; lbl = safeName.slice(0, 6);
    }
    const curRing = slot.is_current_hour ? ' ring-2 ring-slate-900 ring-offset-1' : '';
    const manualDot = (slot.source === 'manual_slot' || slot.source === 'manual_live')
      ? '<span class="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-indigo-600"></span>' : '';
    return `<button type="button" data-edit-hour="${slot.hour}" title="${esc(String(slot.hour).padStart(2, '0') + ':00 · ' + (slot.server_name || '休眠'))}" class="relative flex flex-col items-center py-2 px-1 rounded-lg border transition-colors cursor-pointer ${cls}${curRing}">
      ${manualDot}
      <span class="font-mono-num text-[11px] leading-4 ${hrCls}">${String(slot.hour).padStart(2, '0')}</span>
      <span class="text-xs leading-4 mt-1 truncate max-w-full">${esc(lbl)}</span>
    </button>`;
  }).join('');
}

function renderEvents(events) {
  const list = document.getElementById('eventsList');
  if (!list) return;
  document.querySelectorAll('[data-ev-filter]').forEach(btn => {
    const active = btn.dataset.evFilter === eventFilterLevel;
    btn.className = active
      ? 'h-7 px-2.5 rounded-lg text-xs leading-4 font-semibold btn-primary'
      : 'h-7 px-2.5 rounded-lg text-xs leading-4 border border-slate-300 bg-white text-slate-700 hover:border-slate-500 transition-colors';
  });
  const prevScrollTop = list.scrollTop;
  const filtered = (events || []).filter(ev => eventFilterLevel === 'all' || ev.level === eventFilterLevel);
  if (filtered.length === 0) {
    list.innerHTML = '<div class="text-slate-600 py-6 text-center text-sm">暂无匹配日志</div>';
    return;
  }
  list.innerHTML = filtered.map(ev => {
    const badge = ev.level === 'error'
      ? 'text-rose-800 bg-rose-50 border-rose-300'
      : (ev.level === 'warn' ? 'text-amber-900 bg-amber-50 border-amber-300' : 'text-slate-700 bg-slate-50 border-slate-300');
    return `<div class="flex flex-wrap items-center gap-2.5 py-2.5">
      <span class="font-mono-num text-xs leading-4 text-slate-600">${esc(ev.time)}</span>
      <span class="px-2 py-0.5 rounded-md border text-xs leading-4 ${badge}">${esc(ev.action)}</span>
      <span class="text-slate-900 font-semibold">${esc(ev.server)}</span>
      <span class="text-slate-700">${esc(ev.message)}</span>
    </div>`;
  }).join('');
  list.scrollTop = prevScrollTop;
}
