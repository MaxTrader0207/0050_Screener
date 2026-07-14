const STORAGE_KEY = 'twse0050screener.stocklist.v1';
const STREAK_KEY = 'twse0050screener.streak.v1';

let LATEST = null;       // data/latest.json 內容
let CUSTOM_LIST = null;  // 使用者自訂清單 [{code,name}]，null 代表用預設 data/stocklist.json

async function fetchJSON(path){
  const res = await fetch(path, { cache: 'no-store' });
  if(!res.ok) throw new Error(`載入失敗：${path}（HTTP ${res.status}）`);
  return await res.json();
}

function fmtNum(n){
  return Number(n).toLocaleString('zh-Hant');
}

function fmtUpdatedAt(iso){
  if(!iso) return '尚未更新';
  const d = new Date(iso);
  if(isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-Hant', {
    year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit'
  });
}

function isStale(iso){
  if(!iso) return true;
  const d = new Date(iso);
  if(isNaN(d.getTime())) return true;
  const hours = (Date.now() - d.getTime()) / 36e5;
  return hours > 30; // 超過約一個交易日還沒更新，視為過期
}

function loadStockList(){
  const raw = localStorage.getItem(STORAGE_KEY);
  if(raw){
    try{
      const parsed = JSON.parse(raw);
      if(Array.isArray(parsed) && parsed.length > 0) return parsed;
    }catch(e){ /* fall through to default */ }
  }
  return null; // 使用預設清單
}

function stockListToText(list){
  return list.map(s => `${s.code},${s.name}`).join('\n');
}

function textToStockList(text){
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  const seen = new Set();
  const out = [];
  lines.forEach(line => {
    const parts = line.split(',');
    if(parts.length >= 2){
      const code = parts[0].trim();
      const name = parts.slice(1).join(',').trim();
      if(code && !seen.has(code)){
        seen.add(code);
        out.push({ code, name });
      }
    }
  });
  return out;
}

function getActiveList(defaultList){
  return CUSTOM_LIST && CUSTOM_LIST.length > 0 ? CUSTOM_LIST : defaultList;
}

function renderUpdatedBadge(){
  const el = document.getElementById('updatedBadge');
  const stale = isStale(LATEST.updated_at);
  el.className = 'updated-badge' + (stale ? ' stale' : '');
  el.innerHTML = `<span class="dot"></span>資料更新：${fmtUpdatedAt(LATEST.updated_at)}${stale ? '（可能已過期，稍後再確認）' : ''}`;
}

function computeAndRender(defaultList){
  const streakDays = parseInt(document.getElementById('streakMode').value, 10);
  localStorage.setItem(STREAK_KEY, String(streakDays));

  const activeList = getActiveList(defaultList);
  const stocksData = LATEST.stocks || {};
  const results = [];

  activeList.forEach(({ code, name }) => {
    const s = stocksData[code];
    if(!s) return; // 該股票不在最新抓取資料中（可能不在成分股清單或當日無資料）
    const [f0, f1, f2] = s.foreign;
    const [m0, m1, m2] = s.margin;

    let foreignBuyStreak;
    if(streakDays === 1){
      foreignBuyStreak = f2 > 0;
    }else if(streakDays === 2){
      foreignBuyStreak = f1 > 0 && f2 > 0;
    }else{
      foreignBuyStreak = f0 > 0 && f1 > 0 && f2 > 0;
    }

    const marginDecreasing = m2 < m1;
    const hit = foreignBuyStreak && marginDecreasing;
    const marginDelta = m2 - m1;

    results.push({
      code, name: s.name || name,
      f0, f1, f2, m0, m1, m2, marginDelta, hit, streakDays
    });
  });

  results.sort((a, b) => {
    if(a.hit !== b.hit) return a.hit ? -1 : 1;
    const totalA = a.f0 + a.f1 + a.f2, totalB = b.f0 + b.f1 + b.f2;
    return totalB - totalA;
  });

  renderResults(results);
}

function renderResults(results){
  const listEl = document.getElementById('resultList');
  const emptyEl = document.getElementById('emptyState');
  const summaryEl = document.getElementById('summaryWrap');
  listEl.innerHTML = '';

  if(results.length === 0){
    listEl.style.display = 'none';
    emptyEl.style.display = 'block';
    emptyEl.textContent = '沒有可比對的資料，請確認股票清單代號是否正確，或資料尚未更新。';
    summaryEl.innerHTML = '';
    return;
  }

  const hitCount = results.filter(r => r.hit).length;
  const dates = LATEST.trading_dates || [];
  summaryEl.innerHTML = `
    <div class="summary">
      <div class="stat"><div class="num">${results.length}</div><div class="lbl">檢查檔數</div></div>
      <div class="stat"><div class="num" style="color:var(--accent)">${hitCount}</div><div class="lbl">符合條件</div></div>
      <div class="stat stat-dates"><div class="num">${dates.join(' / ')}</div><div class="lbl">比對交易日（D-2 / D-1 / D0）</div></div>
    </div>
  `;

  const fcls = v => v > 0 ? 'pos' : (v < 0 ? 'neg' : '');

  results.forEach(r => {
    const mcls = r.marginDelta < 0 ? 'pos' : (r.marginDelta > 0 ? 'neg' : '');
    const card = document.createElement('div');
    card.className = 'stock-card' + (r.hit ? ' hit' : '');
    card.innerHTML = `
      <div class="row-head">
        <div><span class="code">${r.code}</span><span class="name">${r.name}</span></div>
        ${r.hit ? '<span class="badge-hit">✓ 符合</span>' : ''}
      </div>
      <div class="kv-grid">
        <div class="kv-row"><span class="k">外資買超 D-2</span><span class="v ${fcls(r.f0)} ${r.streakDays < 3 ? 'dim' : ''}">${fmtNum(r.f0)}</span></div>
        <div class="kv-row"><span class="k">外資買超 D-1</span><span class="v ${fcls(r.f1)} ${r.streakDays < 2 ? 'dim' : ''}">${fmtNum(r.f1)}</span></div>
        <div class="kv-row"><span class="k">外資買超 D0</span><span class="v ${fcls(r.f2)}">${fmtNum(r.f2)}</span></div>
        <div class="kv-row"><span class="k">融資餘額 D-2</span><span class="v">${fmtNum(r.m0)}</span></div>
        <div class="kv-row"><span class="k">融資餘額 D-1</span><span class="v">${fmtNum(r.m1)}</span></div>
        <div class="kv-row"><span class="k">融資餘額 D0</span><span class="v">${fmtNum(r.m2)}</span></div>
      </div>
      <div class="kv-row" style="margin-top:4px;padding-top:6px;border-top:1px solid var(--border);">
        <span class="k">融資日增減 (D0-D-1)</span>
        <span class="v ${mcls}">${r.marginDelta > 0 ? '+' : ''}${fmtNum(r.marginDelta)}</span>
      </div>
    `;
    listEl.appendChild(card);
  });

  listEl.style.display = 'flex';
  emptyEl.style.display = 'none';
}

async function init(){
  const statusEl = document.getElementById('loadStatus');
  let defaultList = [];

  try{
    defaultList = await fetchJSON('data/stocklist.json');
  }catch(e){
    statusEl.textContent = `成分股清單載入失敗：${e.message}`;
  }

  try{
    LATEST = await fetchJSON('data/latest.json');
  }catch(e){
    statusEl.textContent = `資料載入失敗：${e.message}`;
    return;
  }

  renderUpdatedBadge();

  const hasData = !!(LATEST.trading_dates && LATEST.trading_dates.length > 0 &&
    LATEST.stocks && Object.keys(LATEST.stocks).length > 0);

  if(!hasData){
    document.getElementById('emptyState').style.display = 'block';
    document.getElementById('emptyState').textContent =
      LATEST.note || '尚無資料，請確認 GitHub Actions 的資料抓取工作流程是否已成功執行過。';
    document.getElementById('resultList').style.display = 'none';
    document.getElementById('summaryWrap').innerHTML = '';
  }

  const savedList = loadStockList();
  CUSTOM_LIST = savedList;
  document.getElementById('stockListText').value = stockListToText(getActiveList(defaultList));

  const savedStreak = localStorage.getItem(STREAK_KEY);
  if(savedStreak){
    document.getElementById('streakMode').value = savedStreak;
  }

  document.getElementById('streakMode').addEventListener('change', () => {
    if(hasData) computeAndRender(defaultList);
  });

  document.getElementById('applyListBtn').addEventListener('click', () => {
    const text = document.getElementById('stockListText').value;
    const parsed = textToStockList(text);
    if(parsed.length === 0){
      alert('清單是空的，請至少輸入一檔（格式：代號,名稱）');
      return;
    }
    CUSTOM_LIST = parsed;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
    if(hasData) computeAndRender(defaultList);
    document.getElementById('editPanel').open = false;
  });

  document.getElementById('resetListBtn').addEventListener('click', () => {
    CUSTOM_LIST = null;
    localStorage.removeItem(STORAGE_KEY);
    document.getElementById('stockListText').value = stockListToText(defaultList);
    if(hasData) computeAndRender(defaultList);
  });

  document.getElementById('refreshBtn').addEventListener('click', () => {
    window.location.reload();
  });

  statusEl.textContent = '';
  if(hasData) computeAndRender(defaultList);
}

init();
