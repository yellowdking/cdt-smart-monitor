const DEFAULT_REGION_ID = 'cn-hongkong';
const ALIYUN_REGIONS = [
  {
    group: '中国香港及亚太',
    items: [
      { id: 'cn-hongkong', name: '中国香港' },
      { id: 'ap-southeast-1', name: '新加坡' },
      { id: 'ap-northeast-1', name: '日本（东京）' },
      { id: 'ap-northeast-2', name: '韩国（首尔）' },
      { id: 'ap-southeast-3', name: '马来西亚（吉隆坡）' },
      { id: 'ap-southeast-8', name: '马来西亚（柔佛）' },
      { id: 'ap-southeast-5', name: '印度尼西亚（雅加达）' },
      { id: 'ap-southeast-6', name: '菲律宾（马尼拉）' },
      { id: 'ap-southeast-7', name: '泰国（曼谷）' }
    ]
  },
  {
    group: '欧美及中东',
    items: [
      { id: 'us-west-1', name: '美国（硅谷）' },
      { id: 'us-east-1', name: '美国（弗吉尼亚）' },
      { id: 'na-south-1', name: '墨西哥' },
      { id: 'sa-east-1', name: '巴西（圣保罗）' },
      { id: 'eu-central-1', name: '德国（法兰克福）' },
      { id: 'eu-west-1', name: '英国（伦敦）' },
      { id: 'eu-west-2', name: '法国（巴黎）' },
      { id: 'eu-west-3', name: '荷兰（阿姆斯特丹）' },
      { id: 'me-east-1', name: '阿联酋（迪拜）' },
      { id: 'me-central-1', name: '沙特（利雅得）' }
    ]
  },
  {
    group: '中国内地',
    items: [
      { id: 'cn-hangzhou', name: '华东1（杭州）' },
      { id: 'cn-shanghai', name: '华东2（上海）' },
      { id: 'cn-qingdao', name: '华北1（青岛）' },
      { id: 'cn-beijing', name: '华北2（北京）' },
      { id: 'cn-zhangjiakou', name: '华北3（张家口）' },
      { id: 'cn-huhehaote', name: '华北5（呼和浩特）' },
      { id: 'cn-wulanchabu', name: '华北6（乌兰察布）' },
      { id: 'cn-shenzhen', name: '华南1（深圳）' },
      { id: 'cn-heyuan', name: '华南2（河源）' },
      { id: 'cn-guangzhou', name: '华南3（广州）' },
      { id: 'cn-chengdu', name: '西南1（成都）' },
      { id: 'cn-zhongwei', name: '西北2（中卫）' },
      { id: 'cn-wuhan-lr', name: '华中1（武汉-本地地域）' }
    ]
  }
];

const ALIYUN_REGION_MAP = Object.create(null);
ALIYUN_REGIONS.forEach(g => {
  g.items.forEach(item => { ALIYUN_REGION_MAP[item.id] = item.name; });
});

function formatRegionLabel(regionId) {
  const id = String(regionId || '').trim();
  if (!id) return '';
  const name = ALIYUN_REGION_MAP[id];
  return name ? `${name} (${id})` : id;
}

let activeRegionInput = null;
let activeRegionTrigger = null;
let regionFilteredOptions = [];
let regionHighlightIdx = -1;

function getRegionTrigger(inputEl) {
  return (inputEl && inputEl.id) ? document.getElementById(inputEl.id + 'Trigger') : null;
}

function updateRegionTriggerUI(inputEl) {
  const triggerEl = getRegionTrigger(inputEl);
  if (!inputEl || !triggerEl) return;
  const val = String(inputEl.value || '').trim() || DEFAULT_REGION_ID;
  const name = ALIYUN_REGION_MAP[val] || '自定义地域';
  const nameEl = triggerEl.querySelector('[data-region-name]');
  const codeEl = triggerEl.querySelector('[data-region-code]');
  if (nameEl) nameEl.textContent = name;
  if (codeEl) codeEl.textContent = val;
  triggerEl.title = `${name} (${val})`;
}

function setRegionSelectValue(inputEl, regionId) {
  if (!inputEl) return;
  const val = String(regionId || '').trim();
  if (!val) {
    inputEl.value = DEFAULT_REGION_ID;
    delete inputEl.dataset.customRegion;
  } else if (ALIYUN_REGION_MAP[val]) {
    inputEl.value = val;
    delete inputEl.dataset.customRegion;
  } else {
    inputEl.value = val;
    inputEl.dataset.customRegion = val;
  }
  updateRegionTriggerUI(inputEl);
}

function positionRegionCombobox() {
  const portal = document.getElementById('regionComboboxPortal');
  const listEl = document.getElementById('regionComboboxList');
  if (!portal || !listEl || !activeRegionTrigger) return;
  const rect = activeRegionTrigger.getBoundingClientRect();
  if ((rect.width === 0 && rect.height === 0) || rect.bottom < 0 || rect.top > window.innerHeight) {
    closeRegionCombobox(false);
    return;
  }
  const vw = window.innerWidth, vh = window.innerHeight;
  const width = Math.round(Math.min(vw - 16, Math.max(rect.width, 296)));
  let left = Math.round(rect.left);
  if (left + width > vw - 8) left = Math.max(8, vw - width - 8);
  if (left < 8) left = 8;
  const spaceBelow = vh - rect.bottom - 8;
  const spaceAbove = rect.top - 8;
  portal.style.width = width + 'px';
  portal.style.left = left + 'px';
  if (spaceBelow < 240 && spaceAbove > spaceBelow) {
    listEl.style.maxHeight = Math.max(120, Math.min(240, Math.floor(spaceAbove - 56))) + 'px';
    portal.style.top = 'auto';
    portal.style.bottom = Math.round(vh - rect.top + 4) + 'px';
  } else {
    listEl.style.maxHeight = Math.max(120, Math.min(240, Math.floor(spaceBelow - 56))) + 'px';
    portal.style.bottom = 'auto';
    portal.style.top = Math.round(rect.bottom + 4) + 'px';
  }
}

function updateRegionHighlight(scrollIntoView) {
  const listEl = document.getElementById('regionComboboxList');
  if (!listEl) return;
  listEl.querySelectorAll('button[data-region-idx]').forEach(row => {
    const active = Number(row.dataset.regionIdx) === regionHighlightIdx;
    row.classList.toggle('bg-slate-100', active);
    if (active && scrollIntoView) row.scrollIntoView({ block: 'nearest' });
  });
}

function renderRegionComboboxList(query) {
  const listEl = document.getElementById('regionComboboxList');
  if (!listEl || !activeRegionInput) return;
  const q = String(query || '').trim().toLowerCase();
  const currentVal = String(activeRegionInput.value || '').trim() || DEFAULT_REGION_ID;
  const customVal = String(activeRegionInput.dataset.customRegion || '').trim();
  const groups = ALIYUN_REGIONS.map(g => ({ group: g.group, items: g.items }));
  if (customVal && !ALIYUN_REGION_MAP[customVal]) {
    groups.push({ group: '其他 / 历史地域', items: [{ id: customVal, name: '自定义地域' }] });
  }
  regionFilteredOptions = [];
  const htmlParts = [];
  groups.forEach(g => {
    const matched = g.items.filter(item =>
      !q || item.name.toLowerCase().includes(q) || item.id.toLowerCase().includes(q) || g.group.toLowerCase().includes(q)
    );
    if (matched.length === 0) return;
    htmlParts.push(`<div class="px-2.5 pt-2 pb-1 first:pt-1 text-[11px] leading-4 font-semibold text-slate-600 uppercase tracking-wide select-none">${esc(g.group)}</div>`);
    matched.forEach(item => {
      const idx = regionFilteredOptions.length;
      regionFilteredOptions.push(item);
      const isSelected = item.id === currentVal;
      htmlParts.push(`<button type="button" role="option" aria-selected="${isSelected ? 'true' : 'false'}" data-region-opt="${esc(item.id)}" data-region-idx="${idx}" class="w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 text-[13px] leading-4 hover:bg-slate-100 transition-colors cursor-pointer">
        <span class="truncate text-slate-900 ${isSelected ? 'font-semibold' : 'font-normal'}">${esc(item.name)}</span>
        <span class="inline-flex items-center gap-1.5 shrink-0">
          <span class="font-mono-num text-[11px] leading-4 text-slate-600">${esc(item.id)}</span>
          <span class="w-3.5 h-3.5 inline-flex items-center justify-center ${isSelected ? 'text-slate-900' : 'text-transparent'}">
            <svg class="w-3.5 h-3.5" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 10.5l3.5 3.5 7.5-8"/></svg>
          </span>
        </span>
      </button>`);
    });
  });
  if (regionFilteredOptions.length === 0) {
    listEl.innerHTML = '<div class="px-3 py-4 text-center text-xs leading-4 text-slate-600">未找到匹配地域</div>';
    regionHighlightIdx = -1;
    return;
  }
  listEl.innerHTML = htmlParts.join('');
  regionHighlightIdx = !q ? Math.max(0, regionFilteredOptions.findIndex(item => item.id === currentVal)) : 0;
  updateRegionHighlight(true);
}

function openRegionCombobox(inputEl, triggerEl) {
  if (!inputEl || !triggerEl) return;
  if (activeRegionInput === inputEl) { closeRegionCombobox(true); return; }
  if (activeRegionInput) closeRegionCombobox(false);
  activeRegionInput = inputEl;
  activeRegionTrigger = triggerEl;
  triggerEl.setAttribute('aria-expanded', 'true');
  const chev = triggerEl.querySelector('[data-region-chevron]');
  if (chev) chev.classList.add('rotate-180');
  const portal = document.getElementById('regionComboboxPortal');
  const searchEl = document.getElementById('regionComboboxSearch');
  searchEl.value = '';
  portal.classList.remove('hidden');
  positionRegionCombobox();
  renderRegionComboboxList('');
  searchEl.focus();
}

function closeRegionCombobox(returnFocus) {
  if (!activeRegionInput) return;
  const portal = document.getElementById('regionComboboxPortal');
  if (portal) portal.classList.add('hidden');
  const prevTrigger = activeRegionTrigger;
  if (prevTrigger) {
    prevTrigger.setAttribute('aria-expanded', 'false');
    const chev = prevTrigger.querySelector('[data-region-chevron]');
    if (chev) chev.classList.remove('rotate-180');
  }
  activeRegionInput = null;
  activeRegionTrigger = null;
  regionFilteredOptions = [];
  regionHighlightIdx = -1;
  if (returnFocus && prevTrigger) prevTrigger.focus();
}

function selectRegionOption(val) {
  if (!activeRegionInput || !val) return;
  activeRegionInput.value = val;
  updateRegionTriggerUI(activeRegionInput);
  closeRegionCombobox(true);
}

function bindRegionCombobox(inputId) {
  const inputEl = document.getElementById(inputId);
  const triggerEl = getRegionTrigger(inputEl);
  if (!inputEl || !triggerEl) return;
  updateRegionTriggerUI(inputEl);
  triggerEl.addEventListener('click', () => openRegionCombobox(inputEl, triggerEl));
  triggerEl.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openRegionCombobox(inputEl, triggerEl);
    }
  });
}
