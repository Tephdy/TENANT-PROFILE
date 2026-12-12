const DEFAULT_APPS_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbyKLEVzmeb04T0LlaQpEJhQm2IXaWaxEtLl-9d2mOpYnXAPx_-XsMHUcPJh_phG7E75Gw/exec';
let APPS_SCRIPT_URL = localStorage.getItem('tenant_apps_script_url') || DEFAULT_APPS_SCRIPT_URL;
let activeProperty = 'Property 1';
let selectedTenantId = null;
let editingContractId = null;
let editingTxId = null;

// Initial State (Populated automatically on load from your Google Sheet)
let state = {
  properties: {
    'Property 1': []
  },
  contracts: [],
  transactions: []
};

const CONTRACT_LABEL_OPTIONS = ['MONTHLY', 'TRIAL', 'EXTENDED TRIAL', 'LONG TERM'];

const fmtMoney = (n) => '₱' + Number(n || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function formatShortDate(val, mode = 'date') {
  if (!val) return '';
  let str = String(val).trim();
  if (!str || str === '-') return '';

  // Strip parenthetical timezone names like "(Standard Time)" or "(Philippine Standard Time)"
  str = str.replace(/\s*\([^)]*\)\s*$/, '').trim();

  if (mode === 'month' && /^\d{4}-\d{2}$/.test(str)) return str;
  if (mode === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(str)) return str;

  const parsed = new Date(str);
  if (Number.isNaN(parsed.getTime())) {
    return str.split('T')[0];
  }

  // Format in Asia/Manila (UTC+8) so UTC evening timestamps do not shift back a day
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(parsed);

  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return mode === 'month'
    ? `${map.year}-${map.month}`
    : `${map.year}-${map.month}-${map.day}`;
}

function toInputDate(val) {
  if (!val) return '';
  const str = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;

  // Handle MM/DD/YYYY (e.g., 12/11/2026)
  const slashMatch = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slashMatch) {
    const [, mm, dd, yyyy] = slashMatch;
    return `${yyyy}-${mm.padStart(2, '0')}-${dd.padStart(2, '0')}`;
  }

  return formatShortDate(str, 'date');
}

function toInputMonth(val) {
  if (!val) return '';
  const str = String(val).trim();
  if (/^\d{4}-\d{2}$/.test(str)) return str;
  const fullDate = toInputDate(str);
  return /^\d{4}-\d{2}-\d{2}$/.test(fullDate) ? fullDate.slice(0, 7) : formatShortDate(str, 'month');
}

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function setSelectWithFallback(selectEl, rawVal) {
  if (!selectEl) return;
  const val = String(rawVal || '').trim();
  if (selectEl.tagName !== 'SELECT') {
    selectEl.value = val;
    return;
  }
  Array.from(selectEl.querySelectorAll('option[data-legacy="true"]')).forEach(opt => opt.remove());

  if (val && !Array.from(selectEl.options).some(opt => opt.value === val)) {
    const legacyOpt = document.createElement('option');
    legacyOpt.value = val;
    legacyOpt.textContent = val;
    legacyOpt.dataset.legacy = 'true';
    selectEl.appendChild(legacyOpt);
  }
  selectEl.value = val;
}

function buildContractLabelOptionsHtml(selectedVal) {
  const current = String(selectedVal || '').trim();
  const options = [...CONTRACT_LABEL_OPTIONS];
  if (current && !options.includes(current)) {
    options.unshift(current);
  }
  return options
    .map(opt => `<option value="${escapeHtml(opt)}" ${opt === current ? 'selected' : ''}>${escapeHtml(opt)}</option>`)
    .join('');
}

function getTenantKey(t, index = 0) {
  const id = String(t?.tenantId || '').trim();
  if (id) return id;
  return `idx:${index}`;
}

function findTenantByKey(key) {
  const cleanKey = String(key ?? '').trim();
  if (!cleanKey) return null;
  const tenants = state.properties[activeProperty] || [];
  for (let i = 0; i < tenants.length; i++) {
    const t = tenants[i];
    const currentKey = getTenantKey(t, i);
    if (String(t.tenantId || '').trim() === cleanKey || currentKey === cleanKey) {
      return { tenant: t, key: currentKey };
    }
  }
  return null;
}

function bindTableEvents() {
  const tbody = document.getElementById('tenantTableBody');
  if (tbody && tbody.dataset.bound !== 'true') {
    tbody.dataset.bound = 'true';
    tbody.addEventListener('click', (event) => {
      const trigger = event.target.closest('[data-open-tenant]');
      if (!trigger) return;
      const key = trigger.getAttribute('data-tenant-key') || '';
      const tab = trigger.getAttribute('data-tenant-tab') || 'profile';
      openTenantModal(key, tab);
    });
  }

  const tabsContainer = document.getElementById('propertyTabsContainer');
  if (tabsContainer && tabsContainer.dataset.bound !== 'true') {
    tabsContainer.dataset.bound = 'true';
    tabsContainer.addEventListener('click', (event) => {
      const btn = event.target.closest('[data-select-property]');
      if (!btn) return;
      const propName = btn.getAttribute('data-property-name');
      if (propName) selectProperty(propName);
    });
  }
}

function initApp() {
  bindTableEvents();
  updateConnectionBadge();
  if (APPS_SCRIPT_URL) {
    syncFromGoogle();
  } else {
    renderPropertyTabs();
    renderTable();
  }
}

function updateConnectionBadge() {
  const badge = document.getElementById('connectionBadge');
  if (!badge) return;
  if (APPS_SCRIPT_URL) {
    badge.className = 'text-xs px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/30';
    badge.innerHTML = '<i class="fa-solid fa-circle-check mr-1"></i> Live Sheet Sync';
  } else {
    badge.className = 'text-xs px-2.5 py-1 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30';
    badge.innerHTML = '<i class="fa-solid fa-flask mr-1"></i> Demo Mode';
  }
}

async function apiCall(payload) {
  if (!APPS_SCRIPT_URL) return null;
  const res = await fetch(APPS_SCRIPT_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/plain;charset=utf-8'
    },
    body: JSON.stringify(payload)
  });
  return res.json();
}

async function syncFromGoogle() {
  if (!APPS_SCRIPT_URL) {
    renderPropertyTabs();
    renderTable();
    return;
  }
  const btn = document.getElementById('syncBtn');
  if (btn) {
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-1"></i>Syncing...';
    btn.disabled = true;
  }

  try {
    const res = await fetch(`${APPS_SCRIPT_URL}?action=init`);
    const data = await res.json();
    if (data.error) {
      throw new Error(data.error);
    }
    if (data.properties && Object.keys(data.properties).length > 0) {
      state = {
        properties: data.properties,
        contracts: data.contracts || [],
        transactions: data.transactions || []
      };
      if (!state.properties[activeProperty]) {
        activeProperty = Object.keys(state.properties)[0];
      }
    }
  } catch (err) {
    alert('Error syncing with Apps Script: ' + err.message);
  } finally {
    if (btn) {
      btn.innerHTML = '<i class="fa-solid fa-rotate mr-1"></i>Refresh Data';
      btn.disabled = false;
    }
    renderPropertyTabs();
    renderTable();
  }
}

function renderPropertyTabs() {
  const container = document.getElementById('propertyTabsContainer');
  if (!container) return;
  const propNames = Object.keys(state.properties);
  container.innerHTML = propNames.map(prop => {
    const isActive = prop === activeProperty;
    return `
      <button type="button" data-select-property="true" data-property-name="${escapeHtml(prop)}"
        class="px-4 py-1.5 text-xs font-semibold rounded-t-md border-t border-x transition ${
          isActive
            ? 'bg-white text-emerald-700 border-slate-300 shadow-xs'
            : 'bg-slate-200/70 text-slate-600 border-transparent hover:bg-slate-300/60'
        }">
        <i class="fa-solid fa-table-cells mr-1.5 ${isActive ? 'text-emerald-600' : 'text-slate-400'}"></i>${escapeHtml(prop)}
      </button>
    `;
  }).join('');
}

function selectProperty(propName) {
  activeProperty = propName;
  renderPropertyTabs();
  renderTable();
}

async function addNewPropertyTab() {
  const propName = prompt('Enter new Property Tab name (also creates a Drive folder):');
  if (!propName || !propName.trim()) return;
  const cleanName = propName.trim();
  if (state.properties[cleanName]) {
    alert('A property tab with that name already exists.');
    return;
  }

  if (APPS_SCRIPT_URL) {
    const res = await apiCall({ action: 'addProperty', propertyName: cleanName });
    if (res && res.success) {
      state = res.data;
    } else {
      alert(res?.error || 'Failed to create property tab');
      return;
    }
  } else {
    state.properties[cleanName] = [];
  }

  activeProperty = cleanName;
  renderPropertyTabs();
  renderTable();
}

function renderTable() {
  const tbody = document.getElementById('tenantTableBody');
  if (!tbody) return;
  const search = (document.getElementById('searchInput')?.value || '').toLowerCase();
  const intentFilter = document.getElementById('intentFilter')?.value || '';
  const tenants = state.properties[activeProperty] || [];

  const filtered = tenants
    .map((t, index) => ({ tenant: t, key: getTenantKey(t, index) }))
    .filter(({ tenant: t }) => {
      const matchesSearch =
        String(t.unit || '').toLowerCase().includes(search) ||
        String(t.name || '').toLowerCase().includes(search) ||
        String(t.messengerName || '').toLowerCase().includes(search) ||
        String(t.intent || '').toLowerCase().includes(search);
      const matchesIntent = !intentFilter || t.intent === intentFilter;
      return matchesSearch && matchesIntent;
    });

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="14" class="px-6 py-12 text-center text-slate-400">
          No tenant records found in <strong>${escapeHtml(activeProperty)}</strong>. Click <strong>Add Tenant</strong> to create one.
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = filtered.map(({ tenant: t, key }) => {
    const intentColors = {
      'Active': 'bg-emerald-100 text-emerald-800',
      'Renew': 'bg-blue-100 text-blue-800',
      'Move-out': 'bg-rose-100 text-rose-800',
      'Pending': 'bg-amber-100 text-amber-800'
    };
    const badgeClass = intentColors[t.intent] || 'bg-slate-100 text-slate-700';
    const escapedKey = escapeHtml(key);

    return `
      <tr class="hover:bg-emerald-50/40 bg-white transition group">
        <td class="px-3 py-2 font-semibold text-slate-900 whitespace-nowrap sticky-col-1">${escapeHtml(t.unit)}</td>
        <td class="px-3 py-2 font-medium text-emerald-700 hover:underline cursor-pointer whitespace-nowrap sticky-col-2"
            data-open-tenant="true" data-tenant-key="${escapedKey}" data-tenant-tab="profile">
          <span class="sticky-col-2-inner">${escapeHtml(t.name)}</span>
        </td>
        <td class="px-3 py-2 whitespace-nowrap">${escapeHtml(t.messengerName) || '-'}</td>
        <td class="px-3 py-2 whitespace-nowrap">${escapeHtml(t.contactNumber) || '-'}</td>
        <td class="px-3 py-2 whitespace-nowrap">${escapeHtml(t.contract) || '-'}</td>
        <td class="px-3 py-2 text-right font-mono whitespace-nowrap">${fmtMoney(t.occupancySupportFee)}</td>
        <td class="px-3 py-2 text-right font-mono whitespace-nowrap">${fmtMoney(t.rate)}</td>
        <td class="px-3 py-2 text-right font-mono whitespace-nowrap">${fmtMoney(t.firstDepo)}</td>
        <td class="px-3 py-2 text-right font-mono whitespace-nowrap">${fmtMoney(t.secondDepo)}</td>
        <td class="px-3 py-2 whitespace-nowrap">${formatShortDate(t.renewalMovein, 'date') || '-'}</td>
        <td class="px-3 py-2 whitespace-nowrap">${formatShortDate(t.endOfContract, 'date') || '-'}</td>
        <td class="px-3 py-2 whitespace-nowrap">
          <span class="px-2 py-0.5 rounded-full text-[11px] font-semibold ${badgeClass}">${escapeHtml(t.intent) || 'Active'}</span>
        </td>
        <td class="px-3 py-2 whitespace-nowrap">${formatShortDate(t.date, 'date') || '-'}</td>
        <td class="px-3 py-2 whitespace-nowrap">
          <div class="inline-flex items-center gap-1">
            <button type="button" data-open-tenant="true" data-tenant-key="${escapedKey}" data-tenant-tab="profile" title="Edit Tenant Details"
              class="px-2 py-1 rounded bg-amber-50 hover:bg-amber-100 text-amber-700 font-medium border border-amber-200">
              <i class="fa-solid fa-pen-to-square"></i>
            </button>
            <button type="button" data-open-tenant="true" data-tenant-key="${escapedKey}" data-tenant-tab="transactions" title="Monthly Transactions"
              class="px-2 py-1 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-medium border border-emerald-200">
              <i class="fa-solid fa-receipt mr-1"></i>Ledger
            </button>
            <button type="button" data-open-tenant="true" data-tenant-key="${escapedKey}" data-tenant-tab="contracts" title="Contracts List"
              class="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium">
              <i class="fa-solid fa-file-contract"></i>
            </button>
            ${t.folderUrl ? `
              <a href="${escapeHtml(t.folderUrl)}" target="_blank" title="Open Tenant Drive Folder"
                class="inline-flex items-center px-2 py-1 rounded bg-blue-50 hover:bg-blue-100 text-blue-600">
                <i class="fa-brands fa-google-drive"></i>
              </a>
            ` : ''}
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

// ==========================================
// MODAL & SUB-TABS LOGIC (STRICT TENANT SCOPING)
// ==========================================
function openTenantModal(tenantKey = null, defaultTab = 'profile') {
  const modal = document.getElementById('tenantModal');
  if (!modal) return;
  document.getElementById('modalPropertyBadge').textContent = activeProperty;

  selectedTenantId = null;
  editingContractId = null;
  editingTxId = null;
  document.getElementById('tenantForm').reset();
  setSelectWithFallback(document.getElementById('f_contract'), '');
  document.getElementById('f_tenantId').value = '';
  document.getElementById('modalDriveLink').classList.add('hidden');
  document.getElementById('tenantContractsBody').innerHTML = '';
  document.getElementById('tenantTransactionsBody').innerHTML = '';
  document.getElementById('contractCountBadge').textContent = '0';
  document.getElementById('txCountBadge').textContent = '0';
  document.getElementById('txPreviewTotal').textContent = fmtMoney(0);

  ['tx_occupancyFee', 'tx_penalties', 'tx_addOns', 'tx_waterBill', 'tx_electric', 'tx_balance', 'tx_over'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = 0;
  });
  ['tx_month', 'tx_modeOfPayment', 'tx_referenceNumber', 'tx_officialReceipt', 'tx_paidDate', 'tx_notes'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });
  const txStatusEl = document.getElementById('tx_status');
  if (txStatusEl) txStatusEl.value = 'Paid';

  const matched = findTenantByKey(tenantKey);
  const tenant = matched ? matched.tenant : null;
  const resolvedId = String(tenant?.tenantId || '').trim();

  if (tenant) {
    selectedTenantId = resolvedId || matched.key;
    document.getElementById('modalTitle').textContent = `${tenant.unit} — ${tenant.name}`;
    document.getElementById('f_tenantId').value = resolvedId;
    document.getElementById('f_unit').value = tenant.unit || '';
    document.getElementById('f_name').value = tenant.name || '';
    document.getElementById('f_messengerName').value = tenant.messengerName || '';
    document.getElementById('f_contactNumber').value = tenant.contactNumber || '';
    setSelectWithFallback(document.getElementById('f_contract'), tenant.contract || '');
    const occFeeEl = document.getElementById('f_occupancySupportFee');
    if (occFeeEl) occFeeEl.value = tenant.occupancySupportFee ?? '';
    document.getElementById('f_rate').value = tenant.rate ?? '';
    document.getElementById('f_firstDepo').value = tenant.firstDepo ?? '';
    document.getElementById('f_secondDepo').value = tenant.secondDepo ?? '';
    document.getElementById('f_renewalMovein').value = toInputDate(tenant.renewalMovein);
    document.getElementById('f_endOfContract').value = toInputDate(tenant.endOfContract);
    document.getElementById('f_intent').value = tenant.intent || 'Active';
    document.getElementById('f_date').value = toInputDate(tenant.date);

    document.getElementById('tx_rent').value = tenant.rate || 0;
    const txOccEl = document.getElementById('tx_occupancyFee');
    if (txOccEl) txOccEl.value = tenant.occupancySupportFee || 0;
    document.getElementById('c_rate').value = tenant.rate || 0;
    updateTxPreview();

    const driveBtn = document.getElementById('modalDriveLink');
    if (tenant.folderUrl) {
      driveBtn.href = tenant.folderUrl;
      driveBtn.classList.remove('hidden');
    }

    document.getElementById('tabBtn-contracts').classList.remove('hidden');
    document.getElementById('tabBtn-transactions').classList.remove('hidden');
    renderTenantContracts(resolvedId);
    renderTenantTransactions(resolvedId);
  } else {
    document.getElementById('modalTitle').textContent = 'New Tenant Profile';
    document.getElementById('tabBtn-contracts').classList.add('hidden');
    document.getElementById('tabBtn-transactions').classList.add('hidden');
  }

  switchModalTab(tenant ? defaultTab : 'profile');
  modal.classList.remove('hidden');
  modal.classList.add('flex');
}

function closeTenantModal() {
  selectedTenantId = null;
  editingContractId = null;
  editingTxId = null;
  document.getElementById('tenantContractsBody').innerHTML = '';
  document.getElementById('tenantTransactionsBody').innerHTML = '';
  const modal = document.getElementById('tenantModal');
  modal.classList.add('hidden');
  modal.classList.remove('flex');
}

function switchModalTab(tab) {
  ['profile', 'contracts', 'transactions'].forEach(t => {
    const btn = document.getElementById(`tabBtn-${t}`);
    if (!btn) return;
    if (t === tab) {
      btn.className = 'py-3 border-b-2 border-emerald-600 text-emerald-700';
    } else {
      btn.className = 'py-3 border-b-2 border-transparent text-slate-500 hover:text-slate-800';
    }
  });

  document.getElementById('tenantForm').classList.toggle('hidden', tab !== 'profile');
  document.getElementById('contractsSection').classList.toggle('hidden', tab !== 'contracts');
  document.getElementById('transactionsSection').classList.toggle('hidden', tab !== 'transactions');
}

async function saveTenantProfile(e) {
  e.preventDefault();
  const btn = document.getElementById('saveTenantBtn');
  btn.disabled = true;
  btn.textContent = 'Saving & Syncing...';

  const existingId = document.getElementById('f_tenantId').value.trim();

  const tenantPayload = {
    tenantId: existingId || null,
    unit: document.getElementById('f_unit').value.trim(),
    name: document.getElementById('f_name').value.trim(),
    messengerName: document.getElementById('f_messengerName').value.trim(),
    contactNumber: document.getElementById('f_contactNumber').value.trim(),
    contract: document.getElementById('f_contract').value.trim(),
    occupancySupportFee: Number(document.getElementById('f_occupancySupportFee')?.value) || 0,
    rate: Number(document.getElementById('f_rate').value) || 0,
    firstDepo: Number(document.getElementById('f_firstDepo').value) || 0,
    secondDepo: Number(document.getElementById('f_secondDepo').value) || 0,
    renewalMovein: document.getElementById('f_renewalMovein').value,
    endOfContract: document.getElementById('f_endOfContract').value,
    intent: document.getElementById('f_intent').value,
    date: document.getElementById('f_date').value
  };

  try {
    if (APPS_SCRIPT_URL) {
      const res = await apiCall({
        action: 'saveTenant',
        property: activeProperty,
        tenant: tenantPayload
      });
      if (res && res.success) {
        state = res.data;
        renderPropertyTabs();
      } else {
        throw new Error(res?.error || 'Error saving tenant.');
      }
    } else {
      const list = state.properties[activeProperty] || [];
      if (!tenantPayload.tenantId) {
        tenantPayload.tenantId = 'TNT-' + Date.now().toString().slice(-5);
        tenantPayload.folderUrl = 'https://drive.google.com/drive/folders/1DraqO3SqDKgdk85mpo7JxEu2acAGAimX';
        list.push(tenantPayload);
      } else {
        const idx = list.findIndex(x => String(x.tenantId).trim() === tenantPayload.tenantId);
        if (idx >= 0) {
          tenantPayload.folderUrl = list[idx].folderUrl;
          list[idx] = tenantPayload;
        }
      }
    }

    renderTable();
    closeTenantModal();
  } catch (err) {
    alert(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Save Tenant & Sync Folder';
  }
}

// ==========================================
// CONTRACTS LIST LOGIC (INLINE EDITABLE)
// ==========================================
function renderTenantContracts(tenantId) {
  const cleanId = String(tenantId || '').trim();
  const tbody = document.getElementById('tenantContractsBody');

  if (!cleanId) {
    document.getElementById('contractCountBadge').textContent = '0';
    tbody.innerHTML = '<tr><td colspan="7" class="px-3 py-6 text-center text-slate-400">Save tenant profile first to add contracts.</td></tr>';
    return;
  }

  const list = (state.contracts || []).filter(c =>
    String(c.tenantId || '').trim() === cleanId &&
    String(c.property || '').trim() === String(activeProperty).trim()
  );

  document.getElementById('contractCountBadge').textContent = list.length;

  if (list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="px-3 py-6 text-center text-slate-400">No contracts recorded for this tenant yet.</td></tr>';
    return;
  }

  tbody.innerHTML = list.map(c => {
    const contractId = String(c.contractId || '').trim();
    const safeContractId = contractId.replace(/'/g, "\\'");
    const startVal = toInputDate(c.startDate);
    const endVal = toInputDate(c.endDate);
    const rateVal = Number(c.rate) || 0;
    const statusVal = String(c.status || 'Active').trim();
    const fileUrlVal = String(c.fileUrl || '').trim();

    if (editingContractId === contractId) {
      return `
        <tr class="bg-emerald-50/70" data-edit-contract-id="${escapeHtml(contractId)}">
          <td class="px-3 py-1.5 font-mono text-slate-500">${escapeHtml(contractId)}</td>
          <td class="px-2 py-1.5">
            <select id="edit_c_label_${escapeHtml(contractId)}"
              class="w-44 text-xs border border-slate-300 rounded px-2 py-1 bg-white font-semibold text-slate-800">
              ${buildContractLabelOptionsHtml(c.contractLabel)}
            </select>
          </td>
          <td class="px-2 py-1.5">
            <div class="flex items-center gap-1.5">
              <input id="edit_c_start_${escapeHtml(contractId)}" type="date" value="${startVal}"
                class="w-32 text-xs border border-slate-300 rounded px-1.5 py-1 bg-white" />
              <span class="text-slate-400">→</span>
              <input id="edit_c_end_${escapeHtml(contractId)}" type="date" value="${endVal}"
                class="w-32 text-xs border border-slate-300 rounded px-1.5 py-1 bg-white" />
            </div>
          </td>
          <td class="px-2 py-1.5 text-right">
            <input id="edit_c_rate_${escapeHtml(contractId)}" type="number" step="0.01" value="${rateVal}"
              class="w-24 text-xs border border-slate-300 rounded px-1.5 py-1 bg-white text-right font-mono" />
          </td>
          <td class="px-2 py-1.5">
            <select id="edit_c_status_${escapeHtml(contractId)}" class="text-xs border border-slate-300 rounded px-1.5 py-1 bg-white">
              <option value="Active" ${statusVal === 'Active' ? 'selected' : ''}>Active</option>
              <option value="Expired" ${statusVal === 'Expired' ? 'selected' : ''}>Expired</option>
              <option value="Terminated" ${statusVal === 'Terminated' ? 'selected' : ''}>Terminated</option>
            </select>
          </td>
          <td class="px-2 py-1.5">
            <input id="edit_c_url_${escapeHtml(contractId)}" type="url" value="${escapeHtml(fileUrlVal)}" placeholder="https://drive.google.com/..."
              class="w-44 text-xs border border-slate-300 rounded px-2 py-1 bg-white" />
          </td>
          <td class="px-2 py-1.5 text-center whitespace-nowrap space-x-1">
            <button type="button" onclick="saveEditedContract('${safeContractId}')" title="Save Changes"
              class="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold">
              <i class="fa-solid fa-check"></i>
            </button>
            <button type="button" onclick="cancelEditContract()" title="Cancel"
              class="px-2 py-1 rounded bg-slate-200 hover:bg-slate-300 text-slate-700 text-[11px] font-semibold">
              <i class="fa-solid fa-xmark"></i>
            </button>
          </td>
        </tr>
      `;
    }

    const statusBadgeClass =
      statusVal === 'Active'
        ? 'bg-emerald-100 text-emerald-800'
        : statusVal === 'Terminated'
        ? 'bg-rose-100 text-rose-800'
        : 'bg-slate-200 text-slate-700';

    return `
      <tr class="hover:bg-slate-50">
        <td class="px-3 py-2 font-mono text-slate-500">${escapeHtml(contractId)}</td>
        <td class="px-3 py-2 font-semibold text-slate-800">${escapeHtml(c.contractLabel)}</td>
        <td class="px-3 py-2">${startVal || '-'} → ${endVal || '-'}</td>
        <td class="px-3 py-2 text-right font-mono">${fmtMoney(rateVal)}</td>
        <td class="px-3 py-2">
          <span class="px-2 py-0.5 rounded-full text-[11px] font-semibold ${statusBadgeClass}">
            ${escapeHtml(statusVal)}
          </span>
        </td>
        <td class="px-3 py-2 text-center">
          ${fileUrlVal ? `<a href="${escapeHtml(fileUrlVal)}" target="_blank" class="text-blue-600 hover:underline"><i class="fa-solid fa-up-right-from-square"></i> View</a>` : '-'}
        </td>
        <td class="px-3 py-2 text-center">
          <button type="button" onclick="startEditContract('${safeContractId}')" title="Edit Contract"
            class="px-2 py-1 rounded bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 text-[11px] font-medium">
            <i class="fa-solid fa-pen-to-square"></i> Edit
          </button>
        </td>
      </tr>
    `;
  }).join('');
}

function startEditContract(contractId) {
  editingContractId = String(contractId || '').trim();
  renderTenantContracts(selectedTenantId);
}

function cancelEditContract() {
  editingContractId = null;
  renderTenantContracts(selectedTenantId);
}

async function saveEditedContract(contractId) {
  const id = String(contractId || '').trim();
  const cleanTenantId = String(selectedTenantId || '').trim();
  const tenant = (state.properties[activeProperty] || []).find(t => String(t.tenantId || '').trim() === cleanTenantId);
  const existingContract = (state.contracts || []).find(c => String(c.contractId || '').trim() === id);
  if (!existingContract) return;

  const label = (document.getElementById(`edit_c_label_${id}`)?.value || '').trim();
  if (!label) {
    alert('Contract Label is required.');
    return;
  }

  const updatedPayload = {
    contractId: id,
    tenantId: cleanTenantId || existingContract.tenantId,
    property: activeProperty,
    unit: tenant ? tenant.unit : existingContract.unit,
    tenantName: tenant ? tenant.name : existingContract.tenantName,
    contractLabel: label,
    startDate: document.getElementById(`edit_c_start_${id}`)?.value || '',
    endDate: document.getElementById(`edit_c_end_${id}`)?.value || '',
    rate: Number(document.getElementById(`edit_c_rate_${id}`)?.value) || 0,
    fileUrl: (document.getElementById(`edit_c_url_${id}`)?.value || '').trim(),
    status: document.getElementById(`edit_c_status_${id}`)?.value || 'Active'
  };

  try {
    if (APPS_SCRIPT_URL) {
      const res = await apiCall({ action: 'saveContract', contract: updatedPayload });
      if (res && res.success) {
        state = res.data;
      } else {
        throw new Error(res?.error || 'Failed to update contract.');
      }
    } else {
      const idx = (state.contracts || []).findIndex(c => String(c.contractId || '').trim() === id);
      if (idx >= 0) state.contracts[idx] = updatedPayload;
    }

    editingContractId = null;
    renderTenantContracts(cleanTenantId);
  } catch (err) {
    alert(err.message);
  }
}

async function addContractRecord(e) {
  e.preventDefault();
  const cleanId = String(selectedTenantId || '').trim();
  const tenant = (state.properties[activeProperty] || []).find(t => String(t.tenantId || '').trim() === cleanId);
  if (!tenant) return;

  const submitBtn = e.target.querySelector('button[type="submit"]');
  submitBtn.disabled = true;

  const contractPayload = {
    tenantId: cleanId,
    property: activeProperty,
    unit: tenant.unit,
    tenantName: tenant.name,
    contractLabel: document.getElementById('c_label').value.trim(),
    startDate: document.getElementById('c_start').value,
    endDate: document.getElementById('c_end').value,
    rate: Number(document.getElementById('c_rate').value) || 0,
    fileUrl: document.getElementById('c_url').value.trim(),
    status: document.getElementById('c_status').value
  };

  try {
    if (APPS_SCRIPT_URL) {
      const res = await apiCall({ action: 'saveContract', contract: contractPayload });
      if (res && res.success) {
        state = res.data;
      } else {
        throw new Error(res?.error || 'Failed to save contract.');
      }
    } else {
      contractPayload.contractId = 'CTR-' + Date.now().toString().slice(-5);
      state.contracts.unshift(contractPayload);
    }

    document.getElementById('c_label').value = '';
    document.getElementById('c_url').value = '';
    renderTenantContracts(cleanId);
  } catch (err) {
    alert(err.message);
  } finally {
    submitBtn.disabled = false;
  }
}

// ==========================================
// TRANSACTION HISTORY MODAL LOGIC (INLINE EDITABLE)
// ==========================================
function updateTxPreview() {
  const rent = Number(document.getElementById('tx_rent')?.value) || 0;
  const occFee = Number(document.getElementById('tx_occupancyFee')?.value) || 0;
  const pen = Number(document.getElementById('tx_penalties')?.value) || 0;
  const add = Number(document.getElementById('tx_addOns')?.value) || 0;
  const water = Number(document.getElementById('tx_waterBill')?.value) || 0;
  const electric = Number(document.getElementById('tx_electric')?.value) || 0;
  const totalEl = document.getElementById('txPreviewTotal');
  if (totalEl) {
    totalEl.textContent = fmtMoney(rent + occFee + pen + add + water + electric);
  }
}

function renderTenantTransactions(tenantId) {
  const cleanId = String(tenantId || '').trim();
  const tbody = document.getElementById('tenantTransactionsBody');

  if (!cleanId) {
    document.getElementById('txCountBadge').textContent = '0';
    tbody.innerHTML = '<tr><td colspan="17" class="px-3 py-6 text-center text-slate-400">Save tenant profile first to record transactions.</td></tr>';
    return;
  }

  const list = (state.transactions || []).filter(tx =>
    String(tx.tenantId || '').trim() === cleanId &&
    String(tx.property || '').trim() === String(activeProperty).trim()
  );

  document.getElementById('txCountBadge').textContent = list.length;

  if (list.length === 0) {
    tbody.innerHTML = '<tr><td colspan="17" class="px-3 py-6 text-center text-slate-400">No monthly transactions recorded for this tenant yet.</td></tr>';
    return;
  }

  const tenant = (state.properties[activeProperty] || []).find(t => String(t.tenantId || '').trim() === cleanId);
  const defaultOccFee = Number(tenant?.occupancySupportFee) || 0;

  tbody.innerHTML = list.map(tx => {
    const txId = String(tx.transactionId || '').trim();
    const safeTxId = txId.replace(/'/g, "\\'");
    const shortMonth = formatShortDate(tx.billingMonth, 'month');
    const shortPaidDate = formatShortDate(tx.paidDate, 'date');
    const rent = Number(tx.rent) || 0;
    const penalties = Number(tx.penalties) || 0;
    const addOns = Number(tx.addOns) || 0;
    const waterBill = Number(tx.waterBill) || 0;
    const electric = Number(tx.electric) || 0;
    const rawTotal = Number(tx.total) || 0;
    const baseSum = rent + penalties + addOns + waterBill + electric;
    const occupancyFee = tx.occupancyFee !== undefined && tx.occupancyFee !== null
      ? Number(tx.occupancyFee) || 0
      : (rawTotal > baseSum ? Number((rawTotal - baseSum).toFixed(2)) : defaultOccFee);
    const total = rawTotal > 0 ? rawTotal : (rent + occupancyFee + penalties + addOns + waterBill + electric);
    const balance = Number(tx.balance) || 0;
    const over = Number(tx.over) || 0;
    const modeOfPayment = String(tx.modeOfPayment || '').trim();
    const referenceNumber = String(tx.referenceNumber || '').trim();
    const officialReceipt = String(tx.officialReceipt || '').trim();

    if (editingTxId === txId) {
      return `
        <tr class="bg-emerald-50/70" data-edit-tx-id="${escapeHtml(txId)}">
          <td class="px-2 py-1.5">
            <input id="edit_tx_month_${escapeHtml(txId)}" type="month" value="${toInputMonth(tx.billingMonth)}"
              class="w-32 text-xs border border-slate-300 rounded px-1.5 py-1 bg-white" />
          </td>
          <td class="px-2 py-1.5 text-right">
            <input id="edit_tx_rent_${escapeHtml(txId)}" type="number" step="0.01" value="${rent}" oninput="updateEditTxRowTotal('${safeTxId}')"
              class="w-24 text-xs border border-slate-300 rounded px-1.5 py-1 bg-white text-right font-mono" />
          </td>
          <td class="px-2 py-1.5 text-right">
            <input id="edit_tx_occupancyFee_${escapeHtml(txId)}" type="number" step="0.01" value="${occupancyFee}" oninput="updateEditTxRowTotal('${safeTxId}')"
              class="w-24 text-xs border border-slate-300 rounded px-1.5 py-1 bg-white text-right font-mono" />
          </td>
          <td class="px-2 py-1.5 text-right">
            <input id="edit_tx_penalties_${escapeHtml(txId)}" type="number" step="0.01" value="${penalties}" oninput="updateEditTxRowTotal('${safeTxId}')"
              class="w-20 text-xs border border-slate-300 rounded px-1.5 py-1 bg-white text-right font-mono text-rose-600" />
          </td>
          <td class="px-2 py-1.5 text-right">
            <input id="edit_tx_addOns_${escapeHtml(txId)}" type="number" step="0.01" value="${addOns}" oninput="updateEditTxRowTotal('${safeTxId}')"
              class="w-20 text-xs border border-slate-300 rounded px-1.5 py-1 bg-white text-right font-mono" />
          </td>
          <td class="px-2 py-1.5 text-right">
            <input id="edit_tx_waterBill_${escapeHtml(txId)}" type="number" step="0.01" value="${waterBill}" oninput="updateEditTxRowTotal('${safeTxId}')"
              class="w-20 text-xs border border-slate-300 rounded px-1.5 py-1 bg-white text-right font-mono text-sky-700" />
          </td>
          <td class="px-2 py-1.5 text-right">
            <input id="edit_tx_electric_${escapeHtml(txId)}" type="number" step="0.01" value="${electric}" oninput="updateEditTxRowTotal('${safeTxId}')"
              class="w-20 text-xs border border-slate-300 rounded px-1.5 py-1 bg-white text-right font-mono text-amber-700" />
          </td>
          <td id="edit_tx_total_${escapeHtml(txId)}" class="px-3 py-1.5 text-right font-mono font-bold text-slate-900">
            ${fmtMoney(total)}
          </td>
          <td class="px-2 py-1.5 text-right">
            <input id="edit_tx_balance_${escapeHtml(txId)}" type="number" step="0.01" value="${balance}"
              class="w-24 text-xs border border-slate-300 rounded px-1.5 py-1 bg-white text-right font-mono text-amber-700" />
          </td>
          <td class="px-2 py-1.5 text-right">
            <input id="edit_tx_over_${escapeHtml(txId)}" type="number" step="0.01" value="${over}"
              class="w-24 text-xs border border-slate-300 rounded px-1.5 py-1 bg-white text-right font-mono text-emerald-700" />
          </td>
          <td class="px-2 py-1.5">
            <input id="edit_tx_modeOfPayment_${escapeHtml(txId)}" type="text" list="paymentModeOptions" value="${escapeHtml(modeOfPayment)}" placeholder="GCash / Cash / Bank"
              class="w-28 text-xs border border-slate-300 rounded px-1.5 py-1 bg-white" />
          </td>
          <td class="px-2 py-1.5">
            <input id="edit_tx_referenceNumber_${escapeHtml(txId)}" type="text" value="${escapeHtml(referenceNumber)}" placeholder="Ref #"
              class="w-28 text-xs border border-slate-300 rounded px-1.5 py-1 bg-white font-mono" />
          </td>
          <td class="px-2 py-1.5">
            <input id="edit_tx_officialReceipt_${escapeHtml(txId)}" type="text" value="${escapeHtml(officialReceipt)}" placeholder="OR #"
              class="w-28 text-xs border border-slate-300 rounded px-1.5 py-1 bg-white font-mono" />
          </td>
          <td class="px-2 py-1.5">
            <select id="edit_tx_status_${escapeHtml(txId)}" class="text-xs border border-slate-300 rounded px-1.5 py-1 bg-white">
              <option value="Paid" ${tx.status === 'Paid' ? 'selected' : ''}>Paid</option>
              <option value="Unpaid" ${tx.status === 'Unpaid' ? 'selected' : ''}>Unpaid</option>
              <option value="Partial" ${tx.status === 'Partial' ? 'selected' : ''}>Partial</option>
            </select>
          </td>
          <td class="px-2 py-1.5">
            <input id="edit_tx_paidDate_${escapeHtml(txId)}" type="date" value="${toInputDate(tx.paidDate)}"
              class="w-32 text-xs border border-slate-300 rounded px-1.5 py-1 bg-white" />
          </td>
          <td class="px-2 py-1.5">
            <input id="edit_tx_notes_${escapeHtml(txId)}" type="text" value="${escapeHtml(tx.notes)}" placeholder="Notes"
              class="w-36 text-xs border border-slate-300 rounded px-1.5 py-1 bg-white" />
          </td>
          <td class="px-2 py-1.5 text-center whitespace-nowrap space-x-1">
            <button type="button" onclick="saveEditedTransaction('${safeTxId}')" title="Save Changes"
              class="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold">
              <i class="fa-solid fa-check"></i>
            </button>
            <button type="button" onclick="cancelEditTransaction()" title="Cancel"
              class="px-2 py-1 rounded bg-slate-200 hover:bg-slate-300 text-slate-700 text-[11px] font-semibold">
              <i class="fa-solid fa-xmark"></i>
            </button>
          </td>
        </tr>
      `;
    }

    return `
      <tr class="hover:bg-slate-50">
        <td class="px-3 py-2 font-semibold text-slate-800">${escapeHtml(shortMonth) || '-'}</td>
        <td class="px-3 py-2 text-right font-mono">${fmtMoney(rent)}</td>
        <td class="px-3 py-2 text-right font-mono">${fmtMoney(occupancyFee)}</td>
        <td class="px-3 py-2 text-right font-mono text-rose-600">${fmtMoney(penalties)}</td>
        <td class="px-3 py-2 text-right font-mono">${fmtMoney(addOns)}</td>
        <td class="px-3 py-2 text-right font-mono text-sky-700">${fmtMoney(waterBill)}</td>
        <td class="px-3 py-2 text-right font-mono text-amber-700">${fmtMoney(electric)}</td>
        <td class="px-3 py-2 text-right font-mono font-bold text-slate-900">${fmtMoney(total)}</td>
        <td class="px-3 py-2 text-right font-mono text-amber-700">${fmtMoney(balance)}</td>
        <td class="px-3 py-2 text-right font-mono text-emerald-700">${fmtMoney(over)}</td>
        <td class="px-3 py-2">${escapeHtml(modeOfPayment) || '-'}</td>
        <td class="px-3 py-2 font-mono text-slate-700">${escapeHtml(referenceNumber) || '-'}</td>
        <td class="px-3 py-2 font-mono text-slate-700">${escapeHtml(officialReceipt) || '-'}</td>
        <td class="px-3 py-2">
          <span class="px-2 py-0.5 rounded-full text-[11px] font-semibold ${
            tx.status === 'Paid' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
          }">${escapeHtml(tx.status)}</span>
        </td>
        <td class="px-3 py-2">${shortPaidDate || '-'}</td>
        <td class="px-3 py-2 text-slate-500">${escapeHtml(tx.notes) || '-'}</td>
        <td class="px-3 py-2 text-center">
          <button type="button" onclick="startEditTransaction('${safeTxId}')" title="Edit Transaction"
            class="px-2 py-1 rounded bg-amber-50 hover:bg-amber-100 text-amber-700 border border-amber-200 text-[11px] font-medium">
            <i class="fa-solid fa-pen-to-square"></i> Edit
          </button>
        </td>
      </tr>
    `;
  }).join('');
}

function startEditTransaction(txId) {
  editingTxId = String(txId || '').trim();
  renderTenantTransactions(selectedTenantId);
}

function cancelEditTransaction() {
  editingTxId = null;
  renderTenantTransactions(selectedTenantId);
}

function updateEditTxRowTotal(txId) {
  const id = String(txId || '').trim();
  const rent = Number(document.getElementById(`edit_tx_rent_${id}`)?.value) || 0;
  const occupancyFee = Number(document.getElementById(`edit_tx_occupancyFee_${id}`)?.value) || 0;
  const penalties = Number(document.getElementById(`edit_tx_penalties_${id}`)?.value) || 0;
  const addOns = Number(document.getElementById(`edit_tx_addOns_${id}`)?.value) || 0;
  const waterBill = Number(document.getElementById(`edit_tx_waterBill_${id}`)?.value) || 0;
  const electric = Number(document.getElementById(`edit_tx_electric_${id}`)?.value) || 0;
  const totalEl = document.getElementById(`edit_tx_total_${id}`);
  if (totalEl) {
    totalEl.textContent = fmtMoney(rent + occupancyFee + penalties + addOns + waterBill + electric);
  }
}

async function saveEditedTransaction(txId) {
  const id = String(txId || '').trim();
  const cleanTenantId = String(selectedTenantId || '').trim();
  const tenant = (state.properties[activeProperty] || []).find(t => String(t.tenantId || '').trim() === cleanTenantId);
  const existingTx = (state.transactions || []).find(tx => String(tx.transactionId || '').trim() === id);
  if (!existingTx) return;

  const rent = Number(document.getElementById(`edit_tx_rent_${id}`)?.value) || 0;
  const occupancyFee = Number(document.getElementById(`edit_tx_occupancyFee_${id}`)?.value) || 0;
  const penalties = Number(document.getElementById(`edit_tx_penalties_${id}`)?.value) || 0;
  const addOns = Number(document.getElementById(`edit_tx_addOns_${id}`)?.value) || 0;
  const waterBill = Number(document.getElementById(`edit_tx_waterBill_${id}`)?.value) || 0;
  const electric = Number(document.getElementById(`edit_tx_electric_${id}`)?.value) || 0;
  const balance = Number(document.getElementById(`edit_tx_balance_${id}`)?.value) || 0;
  const over = Number(document.getElementById(`edit_tx_over_${id}`)?.value) || 0;

  const updatedPayload = {
    transactionId: id,
    tenantId: cleanTenantId || existingTx.tenantId,
    property: activeProperty,
    unit: tenant ? tenant.unit : existingTx.unit,
    tenantName: tenant ? tenant.name : existingTx.tenantName,
    billingMonth: document.getElementById(`edit_tx_month_${id}`)?.value || existingTx.billingMonth,
    rent,
    occupancyFee,
    penalties,
    addOns,
    waterBill,
    electric,
    total: rent + occupancyFee + penalties + addOns + waterBill + electric,
    balance,
    over,
    modeOfPayment: (document.getElementById(`edit_tx_modeOfPayment_${id}`)?.value || '').trim(),
    referenceNumber: (document.getElementById(`edit_tx_referenceNumber_${id}`)?.value || '').trim(),
    officialReceipt: (document.getElementById(`edit_tx_officialReceipt_${id}`)?.value || '').trim(),
    status: document.getElementById(`edit_tx_status_${id}`)?.value || existingTx.status,
    paidDate: document.getElementById(`edit_tx_paidDate_${id}`)?.value || '',
    notes: (document.getElementById(`edit_tx_notes_${id}`)?.value || '').trim()
  };

  try {
    if (APPS_SCRIPT_URL) {
      const res = await apiCall({ action: 'saveTransaction', transaction: updatedPayload });
      if (res && res.success) {
        state = res.data;
      } else {
        throw new Error(res?.error || 'Failed to update transaction.');
      }
    } else {
      const idx = (state.transactions || []).findIndex(tx => String(tx.transactionId || '').trim() === id);
      if (idx >= 0) state.transactions[idx] = updatedPayload;
    }

    editingTxId = null;
    renderTenantTransactions(cleanTenantId);
  } catch (err) {
    alert(err.message);
  }
}

async function addTransactionRecord(e) {
  e.preventDefault();
  const cleanId = String(selectedTenantId || '').trim();
  const tenant = (state.properties[activeProperty] || []).find(t => String(t.tenantId || '').trim() === cleanId);
  if (!tenant) return;

  const submitBtn = e.target.querySelector('button[type="submit"]');
  submitBtn.disabled = true;

  const rent = Number(document.getElementById('tx_rent')?.value) || 0;
  const occupancyFee = Number(document.getElementById('tx_occupancyFee')?.value) || 0;
  const penalties = Number(document.getElementById('tx_penalties')?.value) || 0;
  const addOns = Number(document.getElementById('tx_addOns')?.value) || 0;
  const waterBill = Number(document.getElementById('tx_waterBill')?.value) || 0;
  const electric = Number(document.getElementById('tx_electric')?.value) || 0;
  const balance = Number(document.getElementById('tx_balance')?.value) || 0;
  const over = Number(document.getElementById('tx_over')?.value) || 0;

  const txPayload = {
    tenantId: cleanId,
    property: activeProperty,
    unit: tenant.unit,
    tenantName: tenant.name,
    billingMonth: document.getElementById('tx_month')?.value || '',
    rent,
    occupancyFee,
    penalties,
    addOns,
    waterBill,
    electric,
    total: rent + occupancyFee + penalties + addOns + waterBill + electric,
    balance,
    over,
    modeOfPayment: (document.getElementById('tx_modeOfPayment')?.value || '').trim(),
    referenceNumber: (document.getElementById('tx_referenceNumber')?.value || '').trim(),
    officialReceipt: (document.getElementById('tx_officialReceipt')?.value || '').trim(),
    status: document.getElementById('tx_status')?.value || 'Paid',
    paidDate: document.getElementById('tx_paidDate')?.value || '',
    notes: (document.getElementById('tx_notes')?.value || '').trim()
  };

  try {
    if (APPS_SCRIPT_URL) {
      const res = await apiCall({ action: 'saveTransaction', transaction: txPayload });
      if (res && res.success) {
        state = res.data;
      } else {
        throw new Error(res?.error || 'Failed to save transaction.');
      }
    } else {
      txPayload.transactionId = 'TRX-' + Date.now().toString().slice(-5);
      state.transactions.unshift(txPayload);
    }

    ['tx_penalties', 'tx_addOns', 'tx_waterBill', 'tx_electric', 'tx_balance', 'tx_over'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = 0;
    });
    const txOccEl = document.getElementById('tx_occupancyFee');
    if (txOccEl) txOccEl.value = tenant.occupancySupportFee || 0;

    ['tx_month', 'tx_modeOfPayment', 'tx_referenceNumber', 'tx_officialReceipt', 'tx_paidDate', 'tx_notes'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    const txStatusEl = document.getElementById('tx_status');
    if (txStatusEl) txStatusEl.value = 'Paid';

    updateTxPreview();
    renderTenantTransactions(cleanId);
  } catch (err) {
    alert(err.message);
  } finally {
    submitBtn.disabled = false;
  }
}

// ==========================================
// CONFIG MODAL LOGIC
// ==========================================
function openConfigModal() {
  document.getElementById('scriptUrlInput').value = APPS_SCRIPT_URL;
  document.getElementById('configModal').classList.remove('hidden');
  document.getElementById('configModal').classList.add('flex');
}

function closeConfigModal() {
  document.getElementById('configModal').classList.add('hidden');
  document.getElementById('configModal').classList.remove('flex');
}

function saveScriptUrl() {
  const inputVal = document.getElementById('scriptUrlInput').value.trim();
  APPS_SCRIPT_URL = inputVal || DEFAULT_APPS_SCRIPT_URL;
  localStorage.setItem('tenant_apps_script_url', APPS_SCRIPT_URL);
  updateConnectionBadge();
  closeConfigModal();
  syncFromGoogle();
}

initApp();