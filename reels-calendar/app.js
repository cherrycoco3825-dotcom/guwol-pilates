'use strict';
/* ============================================================
   릴스 캘린더 — 인스타 릴스 전용 · 멀티 계정 업로드 캘린더
   정적 웹앱 (IndexedDB 저장, 백업 JSON)
   ============================================================ */

/* ---------------- constants ---------------- */
const STATUSES = [
  { key:'plan',      label:'기획 중',     short:'기획', color:'#98A2B3', soft:'#F3F4F6' },
  { key:'edit',      label:'편집 중',     short:'편집', color:'#8B5CF6', soft:'#F4EFFF' },
  { key:'scheduled', label:'예약',        short:'예약', color:'#2E90FA', soft:'#EAF3FF' },
  { key:'done',      label:'업로드 완료', short:'완료', color:'#12B76A', soft:'#E7F8F0' }
];
const STATUS_MAP = STATUSES.reduce((m,s)=>{ m[s.key]=s; return m; }, {});
const PALETTE = ['#F0658A','#FF9F43','#F2C230','#20B49B','#4DABF7','#8B7CF6','#E884F0','#20C997','#7C8794','#111315'];
const WEEK_KO = ['일','월','화','수','목','금','토'];
const DB_NAME = 'reels-calendar';
const DB_VER = 1;

/* ---------------- helpers ---------------- */
const $  = (sel, root=document) => root.querySelector(sel);
const $$ = (sel, root=document) => Array.prototype.slice.call(root.querySelectorAll(sel));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2,8);
const pad2 = n => String(n).padStart(2,'0');
const toISODate = d => `${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`;
const parseISO = s => { const p = String(s).split('-').map(Number); return new Date(p[0], p[1]-1, p[2]||1); };
const escapeHtml = s => String(s==null?'':s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const statusOf = k => STATUS_MAP[k] || STATUSES[0];
const initialOf = a => (a.name || a.handle || '?').replace(/^@/,'').trim().charAt(0).toUpperCase() || '?';
const normHandle = h => String(h||'').replace(/^@+/,'').trim().toLowerCase();
const isHttp = u => /^https?:\/\//i.test(String(u||'').trim());
const fmtMD = iso => { const d = parseISO(iso); return `${d.getMonth()+1}.${d.getDate()}`; };

/* ---------------- state ---------------- */
const state = {
  accounts: [],
  posts: [],
  meta: {},
  accountId: 'all',
  view: 'calendar',
  month: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  gridFilter: 'all'
};
let db = null;
let draft = null;
let returnDay = null;

/* ---------------- IndexedDB ---------------- */
function openDB(){
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const d = req.result;
      if(!d.objectStoreNames.contains('accounts')) d.createObjectStore('accounts', { keyPath:'id' });
      if(!d.objectStoreNames.contains('posts')){
        const s = d.createObjectStore('posts', { keyPath:'id' });
        s.createIndex('date','date');
        s.createIndex('accountId','accountId');
      }
      if(!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath:'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function rawReq(req){
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
const store = (name, mode) => db.transaction(name, mode).objectStore(name);
const dbAll = name => rawReq(store(name,'readonly').getAll());
const dbPut = (name, val) => rawReq(store(name,'readwrite').put(val));
const dbDel = (name, key) => rawReq(store(name,'readwrite').delete(key));
const dbClear = name => rawReq(store(name,'readwrite').clear());
async function metaGet(key){ const r = await rawReq(store('meta','readonly').get(key)); return r ? r.value : undefined; }
function metaSet(key, value){ return dbPut('meta', { key, value }); }

/* ---------------- derived data ---------------- */
function accountById(id){ return state.accounts.find(a => a.id === id) || null; }
function acctLabel(a){ return a ? (a.handle || a.name) : '계정'; }
function visiblePosts(){
  return state.accountId === 'all' ? state.posts : state.posts.filter(p => p.accountId === state.accountId);
}
function postsOn(dateStr){
  return visiblePosts().filter(p => p.date === dateStr)
    .sort((a,b) => (a.createdAt||0) - (b.createdAt||0));
}
function byDateDesc(a,b){
  if(a.date !== b.date) return a.date < b.date ? 1 : -1;
  return (b.createdAt||0) - (a.createdAt||0);
}
function activeAccountColor(){
  const a = state.accountId === 'all' ? null : accountById(state.accountId);
  return a ? a.color : '#111315';
}

/* ---------------- rendering: shell ---------------- */
function render(){ renderAccountBar(); renderToolbar(); renderSampleNote(); renderView(); }

function renderAccountBar(){
  const bar = $('#accountBar');
  let html = `<button class="acct-chip ${state.accountId==='all'?'active':''}" data-act="chip-account" data-acct="all" role="tab" aria-selected="${state.accountId==='all'}"><span class="chip-dot" style="--c:#111315"></span>전체</button>`;
  html += state.accounts.map(a => `
    <button class="acct-chip ${state.accountId===a.id?'active':''}" data-act="chip-account" data-acct="${a.id}" role="tab" aria-selected="${state.accountId===a.id}">
      <span class="chip-dot" style="--c:${a.color}"></span>${escapeHtml(a.handle || a.name)}
    </button>`).join('');
  html += `<button class="acct-chip add" data-act="add-account">+ 계정</button>`;
  html += `<button class="acct-chip manage" data-act="manage-accounts" aria-label="계정 관리">✎ 편집</button>`;
  bar.innerHTML = html;
}

function renderToolbar(){
  const m = state.month;
  $('#monthLabel').textContent = `${m.getFullYear()}년 ${m.getMonth()+1}월`;
  const gridMode = state.view === 'grid';
  $('.month-row .month-nav').classList.toggle('hidden', gridMode);
  $$('#viewToggle button').forEach(b => {
    const on = b.dataset.view === state.view;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  const calView = $('#calendarView'), gridView = $('#gridView');
  calView.classList.toggle('hidden', gridMode);
  gridView.classList.toggle('hidden', !gridMode);
}

function renderSampleNote(){
  const el = $('#sampleNote');
  const show = !!state.meta.sample && !state.meta.sampleNoteDismissed;
  const n = state.posts.filter(p => p.sample).length;
  el.classList.toggle('hidden', !show || n === 0);
  if(show && n > 0){
    el.innerHTML = `<span>샘플 일정 ${n}개를 넣어 뒀어요</span>
      <button data-act="clear-sample">샘플 지우기</button>`;
  }
}

function renderView(){
  if(state.view === 'calendar') renderCalendar(); else renderGrid();
}

/* ---------------- calendar ---------------- */
function renderCalendar(){
  const grid = $('#calGrid');
  const y = state.month.getFullYear(), m = state.month.getMonth();
  const startPad = new Date(y, m, 1).getDay();
  const daysInMonth = new Date(y, m+1, 0).getDate();
  const cells = Math.ceil((startPad + daysInMonth) / 7) * 7;
  const todayStr = toISODate(new Date());
  const showAcctBadge = state.accountId === 'all';
  let html = '';

  for(let i = 0; i < cells; i++){
    const dayNum = i - startPad + 1;
    if(dayNum < 1 || dayNum > daysInMonth){ html += `<div class="cell blank" aria-hidden="true"></div>`; continue; }
    const dateStr = `${y}-${pad2(m+1)}-${pad2(dayNum)}`;
    const items = postsOn(dateStr);
    const isToday = dateStr === todayStr;
    const label = `${m+1}월 ${dayNum}일${items.length ? `, 릴스 ${items.length}개` : ''}`;

    if(!items.length){
      html += `<button class="cell ${isToday?'today':''}" data-act="cell" data-date="${dateStr}" aria-label="${label}">
        <span class="day-num center">${dayNum}</span>
      </button>`;
      continue;
    }
    const first = items.find(p => p.thumb) || items[0];
    const st = statusOf(first.status);
    const acct = accountById(first.accountId);
    const extra = items.length - 1;
    const inner = first.thumb
      ? `<img src="${first.thumb}" alt="" loading="lazy">`
      : `<span class="cell-title"><span>${escapeHtml(first.title || '제목 없는 릴스')}</span></span>`;

    html += `<button class="cell card ${isToday?'today':''} ${first.thumb?'':'no-thumb'}"
        data-act="cell" data-date="${dateStr}" aria-label="${label}"
        style="${first.thumb?'':`--soft:${st.soft}`}">
      ${inner}
      <span class="day-num tag">${dayNum}</span>
      ${showAcctBadge && acct ? `<span class="acct-badge" style="--c:${acct.color}">${escapeHtml(initialOf(acct))}</span>` : ''}
      ${extra > 0 ? `<span class="more">+${extra}</span>` : ''}
      <span class="sbar" style="--sc:${st.color}"></span>
    </button>`;
  }
  grid.innerHTML = html;

  $('#legend').innerHTML = STATUSES.map(s => `<span><i style="background:${s.color}"></i>${s.label}</span>`).join('');

  const count = visiblePosts().filter(p => {
    const d = parseISO(p.date);
    return d.getFullYear() === y && d.getMonth() === m;
  }).length;
  const hint = $('#monthHint');
  if(!count){
    hint.textContent = '이 달에는 아직 계획이 없어요 · + 업로드 계획 추가로 시작해 보세요';
    hint.classList.remove('hidden');
  } else {
    hint.classList.add('hidden');
  }
}

/* ---------------- reel grid ---------------- */
function renderGrid(){
  const showAcctBadge = state.accountId === 'all';
  const acct = state.accountId === 'all' ? null : accountById(state.accountId);
  const all = visiblePosts().slice().sort(byDateDesc);
  const done = all.filter(p => p.status === 'done');
  const planned = all.filter(p => p.status !== 'done');

  $('#profileHead').innerHTML = `
    <div class="avatar" style="--c:${acct ? acct.color : '#111315'};font-size:${acct?'18px':'11.5px'}">${acct ? escapeHtml(initialOf(acct)) : '전체'}</div>
    <div>
      <div class="ph-handle">${acct ? escapeHtml(acct.handle || acct.name) : '전체 계정'}</div>
      <div class="ph-sub">릴스 <b>${all.length}</b>개 · 완료 <b>${done.length}</b> · 예정 <b>${planned.length}</b></div>
    </div>`;

  const filters = [['all','전체'],['done','완료'],['upcoming','예정']];
  $('#filterTabs').innerHTML = filters.map(([k,label]) =>
    `<button class="${state.gridFilter===k?'active':''}" data-act="filter" data-filter="${k}">${label}${k==='all'?` ${all.length}`:''}</button>`
  ).join('');

  const list = state.gridFilter === 'done' ? done : state.gridFilter === 'upcoming' ? planned : all;
  const grid = $('#reelGrid');
  const empty = $('#gridEmpty');

  if(!list.length){
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    empty.innerHTML = `<b>${state.gridFilter==='done'?'아직 완료된 릴스가 없어요':(state.gridFilter==='upcoming'?'예정된 릴스가 없어요':'아직 기록한 릴스가 없어요')}</b>
      ${state.gridFilter==='all' ? '달력에서 첫 릴스를 추가해 보세요.' : '다른 필터를 눌러 확인해 보세요.'}`;
    return;
  }
  empty.classList.add('hidden');

  grid.innerHTML = list.map(p => {
    const st = statusOf(p.status);
    const ac = accountById(p.accountId);
    return `<button class="reel ${p.thumb?'':'no-thumb'}" data-act="reel" data-id="${p.id}"
        style="${p.thumb?'':`--soft:${st.soft}`}" aria-label="${escapeHtml(p.title||'릴스')} ${st.label}">
      ${p.thumb ? `<img src="${p.thumb}" alt="" loading="lazy">` : `<span>${escapeHtml(p.title || '제목 없는 릴스')}</span>`}
      <span class="r-date">${fmtMD(p.date)}</span>
      <span class="r-status" style="--sc:${st.color}"></span>
      ${showAcctBadge && ac ? `<span class="r-acct" style="--c:${ac.color}">${escapeHtml(initialOf(ac))}</span>` : ''}
    </button>`;
  }).join('');
}

/* ---------------- sheets ---------------- */
function openSheet(html){
  const root = $('#sheetRoot');
  root.innerHTML = `<div class="sheet-backdrop" data-act="backdrop"><div class="sheet" role="dialog" aria-modal="true"><div class="sheet-handle"></div>${html}</div></div>`;
  document.body.classList.add('no-scroll');
  const sheet = $('.sheet', root);
  sheet.scrollTop = 0;
}
function closeSheet(){
  $('#sheetRoot').innerHTML = '';
  document.body.classList.remove('no-scroll');
  returnDay = null;
}
function toast(msg){
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 2300);
}

let confirmResolve = null;
function confirmAction({ title, message, okText='확인', cancelText='취소', danger=false }){
  return new Promise(resolve => {
    confirmResolve = resolve;
    $('#sheetRoot').insertAdjacentHTML('beforeend', `
      <div class="sheet-backdrop confirm-layer" data-act="backdrop" style="z-index:70">
        <div class="sheet" role="dialog" aria-modal="true" style="padding-bottom:calc(20px + var(--safe-b))">
          <div class="sheet-handle"></div>
          <div class="sheet-head"><h2>${escapeHtml(title)}</h2></div>
          <p style="margin:0 0 18px;font-size:13px;color:var(--ink-2);line-height:1.6">${escapeHtml(message)}</p>
          <div class="sheet-foot">
            <button class="btn-soft" data-act="confirm-cancel">${escapeHtml(cancelText)}</button>
            <button class="btn-primary" data-act="confirm-ok" style="${danger?'background:var(--danger)':''}">${escapeHtml(okText)}</button>
          </div>
        </div>
      </div>`);
  });
}
function closeConfirm(value){
  if(!confirmResolve) return;
  const r = confirmResolve;
  confirmResolve = null;
  $$('#sheetRoot .confirm-layer').forEach(b => b.remove());
  r(value);
}

/* ---------------- editor ---------------- */
function openEditor(opts){
  opts = opts || {};
  if(!state.accounts.length){
    toast('먼저 계정을 추가해 주세요');
    openAccounts();
    return;
  }
  returnDay = opts.returnDay || null;
  const post = opts.post || null;
  draft = post ? Object.assign({}, post) : {
    id: null,
    accountId: opts.accountId || (state.accountId !== 'all' ? state.accountId : state.accounts[0].id),
    date: opts.date || toISODate(new Date()),
    status: 'plan',
    title: '',
    memo: '',
    url: '',
    thumb: '',
    createdAt: Date.now()
  };
  renderEditor();
}

function renderEditor(){
  const isEdit = !!draft.id;
  const thumbHtml = draft.thumb
    ? `<img src="${draft.thumb}" alt="썸네일">`
    : `<span class="ph">＋<small>사진 추가</small></span>`;
  const acctChips = state.accounts.map(a => `
    <button type="button" class="pick-chip ${draft.accountId===a.id?'on':''}" data-act="draft-account" data-id="${a.id}">
      <span class="chip-dot" style="--c:${a.color}"></span>${escapeHtml(a.handle || a.name)}
    </button>`).join('');
  const statusChips = STATUSES.map(s => `
    <button type="button" class="pick-chip status ${draft.status===s.key?'on':''}"
      data-act="draft-status" data-status="${s.key}"
      style="--sc:${s.color}">${s.label}</button>`).join('');

  openSheet(`
    <div class="sheet-head">
      <button class="sheet-close" data-act="sheet-close" aria-label="닫기">✕</button>
      <h2>${isEdit ? '업로드 기록 수정' : '업로드 계획 추가'}</h2>
      <button class="sheet-save" data-act="save">저장</button>
    </div>
    <div class="sheet-body">
      <div class="thumb-row">
        <button type="button" class="thumb-pick" data-act="pick-thumb" aria-label="썸네일 사진 선택">${thumbHtml}</button>
        <div class="thumb-side">
          <p class="hint">9:16 세로 사진이 가장 예쁘게 들어가요.<br>올리면 자동으로 압축해 저장해요.</p>
          <div class="thumb-actions">
            <button type="button" data-act="pick-thumb">사진 ${draft.thumb?'변경':'선택'}</button>
            ${draft.thumb ? `<button type="button" data-act="clear-thumb">사진 삭제</button>` : ''}
          </div>
          <a class="btn-open ${isHttp(draft.url)?'':'hidden'}" id="openLink" href="${escapeHtml(draft.url||'#')}" target="_blank" rel="noopener">릴스 열기 ↗</a>
        </div>
      </div>

      <label class="field">
        <span>날짜</span>
        <input type="date" id="fDate" value="${escapeHtml(draft.date)}">
      </label>

      <div class="field">
        <span>계정</span>
        <div class="chip-row" id="fAccounts">${acctChips}</div>
      </div>

      <div class="field">
        <span>상태</span>
        <div class="chip-row" id="fStatus">${statusChips}</div>
      </div>

      <label class="field">
        <span>제목</span>
        <input type="text" id="fTitle" value="${escapeHtml(draft.title)}" placeholder="예: 성수동 카페 3곳">
      </label>

      <label class="field">
        <span>메모</span>
        <textarea id="fMemo" rows="4" placeholder="후킹 멘트 / 캡션 / BGM / 해시태그">${escapeHtml(draft.memo)}</textarea>
      </label>

      <label class="field">
        <span>릴스 URL (선택)</span>
        <input type="url" id="fUrl" value="${escapeHtml(draft.url)}" placeholder="https://www.instagram.com/reel/..." inputmode="url" autocapitalize="off" autocorrect="off">
      </label>

      <div class="sheet-foot">
        ${isEdit ? `<button class="btn-danger" data-act="delete">삭제</button>` : ''}
        <button class="btn-primary" data-act="save">${isEdit ? '저장' : '계획 추가'}</button>
      </div>
    </div>
  `);
  syncDraftFromForm();
}

function syncDraftFromForm(){
  if(!draft) return;
  const d = $('#fDate'), t = $('#fTitle'), m = $('#fMemo'), u = $('#fUrl');
  if(d) draft.date = d.value;
  if(t) draft.title = t.value;
  if(m) draft.memo = m.value;
  if(u) draft.url = u.value;
}

function refreshDraftChips(){
  $$('#fStatus .pick-chip').forEach(b => b.classList.toggle('on', b.dataset.status === draft.status));
  $$('#fAccounts .pick-chip').forEach(b => b.classList.toggle('on', b.dataset.id === draft.accountId));
}

async function pickThumb(){
  syncDraftFromForm();
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0';
  document.body.appendChild(input);
  input.addEventListener('change', async () => {
    const file = input.files && input.files[0];
    input.remove();
    if(!file) return;
    toast('사진 압축 중…');
    try{
      draft.thumb = await compressImage(file);
      renderEditor();
      toast('사진을 추가했어요');
    }catch(err){
      console.error(err);
      toast('사진을 불러오지 못했어요. 다른 사진으로 시도해 주세요.');
    }
  });
  input.click();
}

function compressImage(file, maxW, maxH, quality){
  maxW = maxW || 360; maxH = maxH || 640; quality = quality || 0.78;
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try{
        const nw = img.naturalWidth || img.width, nh = img.naturalHeight || img.height;
        if(!nw || !nh) throw new Error('empty image');
        const scale = Math.min(maxW / nw, maxH / nh, 1);
        const w = Math.max(1, Math.round(nw * scale));
        const h = Math.max(1, Math.round(nh * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, w, h);
        let data = canvas.toDataURL('image/webp', quality);
        if(data.indexOf('data:image/webp') !== 0){
          data = canvas.toDataURL('image/jpeg', quality);
        }
        URL.revokeObjectURL(url);
        resolve(data);
      }catch(err){
        URL.revokeObjectURL(url);
        reject(err);
      }
    };
    img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
    img.src = url;
  });
}

async function saveDraft(){
  syncDraftFromForm();
  if(!draft.date){ toast('날짜를 선택해 주세요'); return; }
  if(!draft.accountId || !accountById(draft.accountId)){ toast('계정을 선택해 주세요'); return; }
  const isNew = !draft.id;
  if(isNew) draft.id = uid();
  draft.title = (draft.title || '').trim();
  draft.url = (draft.url || '').trim();
  draft.updatedAt = Date.now();
  const record = Object.assign({}, draft);
  delete record.sample;
  const idx = state.posts.findIndex(p => p.id === record.id);
  try{
    await dbPut('posts', record);
  }catch(e){
    console.error(e);
    toast('저장에 실패했어요. 잠시 후 다시 시도해 주세요.');
    return;
  }
  if(idx >= 0) state.posts[idx] = record; else state.posts.push(record);

  state.month = new Date(parseISO(record.date).getFullYear(), parseISO(record.date).getMonth(), 1);
  const back = returnDay;
  closeSheet();
  render();
  toast(isNew ? '계획을 추가했어요' : '저장했어요');
  if(back) openDaySheet(back);
}

async function deleteDraft(){
  if(!draft || !draft.id) return;
  syncDraftFromForm();
  const ok = await confirmAction({
    title: '이 릴스를 삭제할까요?',
    message: `"${draft.title || '제목 없는 릴스'}" 기록과 썸네일이 함께 사라져요.`,
    okText: '삭제', danger: true
  });
  if(!ok) return;
  const id = draft.id;
  try{ await dbDel('posts', id); }catch(e){ console.error(e); }
  state.posts = state.posts.filter(p => p.id !== id);
  const back = returnDay;
  closeSheet();
  render();
  toast('삭제했어요');
  if(back) openDaySheet(back);
}

/* ---------------- day sheet ---------------- */
function openDaySheet(dateStr){
  const d = parseISO(dateStr);
  const items = postsOn(dateStr);
  const rows = items.map(p => {
    const st = statusOf(p.status);
    const ac = accountById(p.accountId);
    return `<button class="day-item" data-act="day-item" data-id="${p.id}">
      <span class="day-thumb" style="${p.thumb?'':`background:${st.soft}`}">${p.thumb ? `<img src="${p.thumb}" alt="">` : '🎬'}</span>
      <span class="day-body">
        <span class="day-title ${p.title?'':'none'}">${escapeHtml(p.title || '제목 없는 릴스')}</span>
        <span class="day-meta">
          <span class="pill" style="--sc:${st.color};--soft:${st.soft}"><i></i>${st.label}</span>
          ${state.accountId==='all' && ac ? `<span class="day-acct"><i style="--c:${ac.color}"></i>${escapeHtml(ac.handle||ac.name)}</span>` : ''}
        </span>
      </span>
    </button>`;
  }).join('');

  openSheet(`
    <div class="sheet-head">
      <h2>${d.getMonth()+1}월 ${d.getDate()}일 (${WEEK_KO[d.getDay()]})</h2>
      <button class="sheet-close" data-act="sheet-close" aria-label="닫기">✕</button>
    </div>
    <div class="sheet-body">
      ${items.length ? `<div class="day-list">${rows}</div>` : `<p style="margin:4px 2px 16px;font-size:12.5px;color:var(--ink-3)">이 날에는 아직 계획이 없어요.</p>`}
      <button class="btn-primary btn-wide" data-act="add-to-day" data-date="${dateStr}">+ 이 날짜로 계획 추가</button>
    </div>
  `);
}

/* ---------------- accounts ---------------- */
function openAccounts(){
  const list = state.accounts.map(a => `
    <div class="acct-card" data-aid="${a.id}">
      <div class="acct-head">
        <span class="acct-avatar" style="background:${a.color}">${escapeHtml(initialOf(a))}</span>
        <input class="acct-name-input" data-field="name" value="${escapeHtml(a.name)}" placeholder="계정 이름" aria-label="계정 이름">
        <button class="icon-del" data-act="acct-del" data-id="${a.id}" aria-label="계정 삭제">✕</button>
      </div>
      <input class="acct-handle-input" data-field="handle" value="${escapeHtml(a.handle)}" placeholder="@handle" aria-label="인스타 핸들" autocapitalize="off" autocorrect="off">
      <div class="swatches">
        ${PALETTE.map(c => `<button class="swatch ${c===a.color?'on':''}" style="background:${c}" data-act="acct-color" data-id="${a.id}" data-color="${c}" aria-label="테마 색 ${c}"></button>`).join('')}
      </div>
    </div>`).join('');

  openSheet(`
    <div class="sheet-head">
      <h2>계정 관리</h2>
      <button class="sheet-close" data-act="sheet-close" aria-label="닫기">✕</button>
    </div>
    <div class="sheet-body">
      <p style="margin:0 2px 12px;font-size:11.5px;color:var(--ink-3);line-height:1.5">이름·핸들·테마 색을 바꾸면 바로 저장돼요. 계정을 지우면 그 계정의 릴스 기록도 함께 지워져요.</p>
      ${list || `<p style="margin:0 0 14px;font-size:13px;color:var(--ink-2)">아직 계정이 없어요. 아래에서 추가해 주세요.</p>`}
      <button class="btn-soft btn-wide" data-act="acct-add">+ 계정 추가</button>
    </div>
  `);
  bindAccountInputs();
}

function bindAccountInputs(){
  const sheet = $('#sheetRoot .sheet');
  if(!sheet) return;
  const apply = async (input, normalize) => {
    const card = input.closest('.acct-card');
    if(!card || !input.dataset.field) return;
    const a = accountById(card.dataset.aid);
    if(!a) return;
    const field = input.dataset.field;
    a[field] = field === 'handle' ? (normalize ? normalizeHandleInput(input.value) : input.value) : input.value;
    if(field === 'handle' && normalize) input.value = a.handle;
    if(field === 'name'){
      const av = $('.acct-avatar', card);
      if(av) av.textContent = initialOf(a);
    }
    await dbPut('accounts', a);
    renderAccountBar();
  };
  sheet.addEventListener('input', (e) => {
    if(e.target && e.target.dataset && e.target.dataset.field) apply(e.target, false);
  });
  sheet.addEventListener('change', (e) => {
    if(e.target && e.target.dataset && e.target.dataset.field === 'handle') apply(e.target, true);
  });
}
function normalizeHandleInput(v){
  let s = String(v || '').trim();
  if(s && s.charAt(0) !== '@') s = '@' + s.replace(/^@+/, '');
  return s;
}

async function addAccount(){
  const n = state.accounts.length;
  const a = {
    id: uid(),
    name: `계정 ${n+1}`,
    handle: '@new_account',
    color: PALETTE[n % PALETTE.length],
    createdAt: Date.now()
  };
  await dbPut('accounts', a);
  state.accounts.push(a);
  if(state.meta.seeded !== true) await metaSet('seeded', true);
  render();
  openAccounts();
  setTimeout(() => {
    const input = $(`#sheetRoot .acct-card[data-aid="${a.id}"] .acct-name-input`);
    if(input){ input.focus(); input.select(); }
  }, 60);
}

async function removeAccount(id){
  const a = accountById(id);
  if(!a) return;
  const n = state.posts.filter(p => p.accountId === id).length;
  const ok = await confirmAction({
    title: `${a.handle || a.name} 계정을 삭제할까요?`,
    message: n ? `이 계정의 릴스 기록 ${n}개와 썸네일도 함께 삭제돼요.` : '이 계정에는 저장된 릴스가 없어요.',
    okText: '삭제', danger: true
  });
  if(!ok) return;
  for(const p of state.posts.filter(p => p.accountId === id)) await dbDel('posts', p.id);
  state.posts = state.posts.filter(p => p.accountId !== id);
  await dbDel('accounts', id);
  state.accounts = state.accounts.filter(x => x.id !== id);
  if(state.accountId === id) state.accountId = 'all';
  render();
  openAccounts();
  toast('계정을 삭제했어요');
}

/* ---------------- settings ---------------- */
async function openSettings(){
  const thumbs = state.posts.filter(p => p.thumb);
  const approx = thumbs.reduce((s, p) => s + Math.round(p.thumb.length * 0.75), 0);
  let quota = '';
  try{
    if(navigator.storage && navigator.storage.estimate){
      const est = await navigator.storage.estimate();
      if(est && est.quota) quota = `${(est.quota/1024/1024/1024).toFixed(1)}GB`;
    }
  }catch(e){}

  openSheet(`
    <div class="sheet-head">
      <h2>설정 · 백업</h2>
      <button class="sheet-close" data-act="sheet-close" aria-label="닫기">✕</button>
    </div>
    <div class="sheet-body">
      <div class="stat-card">
        <div class="stat-row"><span>계정</span><b>${state.accounts.length}개</b></div>
        <div class="stat-row"><span>릴스 기록</span><b>${state.posts.length}개</b></div>
        <div class="stat-row"><span>썸네일 사진</span><b>${thumbs.length}장 · 약 ${fmtBytes(approx)}</b></div>
        <div class="stat-row"><span>저장 위치</span><b>이 기기 브라우저</b></div>
      </div>

      <details class="guide">
        <summary>사용법 보기</summary>
        <ul>
          <li>위쪽 계정 칩으로 <b>한 계정만</b> 보거나 <b>전체</b>를 모아 볼 수 있어요.</li>
          <li>계정을 더 만들거나 이름·핸들·색을 바꾸려면 칩 옆 <b>✎ 편집</b>을 누르세요.</li>
          <li>달력 칸을 탭하면 그날 릴스를 보고 바로 추가할 수 있어요.</li>
          <li><b>릴스 그리드</b> 탭은 인스타 프로필처럼 3열로 보여 줘요.</li>
          <li>사진은 올릴 때 자동으로 압축돼 이 기기에만 저장되고, 백업은 아래 버튼으로 해요.</li>
        </ul>
      </details>

      <button class="setting-btn" data-act="export">
        <span>백업 파일 내보내기 (.json)<small>계정·일정·압축된 썸네일이 모두 담겨요</small></span>
        <span class="chev">↓</span>
      </button>
      <button class="setting-btn" data-act="import-merge">
        <span>백업 불러오기 — 기존 데이터에 추가<small>지금 기록은 그대로 두고 합쳐요</small></span>
        <span class="chev">↑</span>
      </button>
      <button class="setting-btn" data-act="import-replace">
        <span>백업 불러오기 — 현재 데이터를 교체<small>지금 기록을 지우고 백업 내용으로 채워요</small></span>
        <span class="chev">↑</span>
      </button>
      <button class="setting-btn" data-act="manage-accounts">
        <span>계정 관리<small>이름 · 핸들 · 테마 색 · 삭제</small></span>
        <span class="chev">›</span>
      </button>
      ${state.posts.some(p => p.sample) ? `<button class="setting-btn danger" data-act="clear-sample">
        <span>샘플 일정 지우기<small>처음 넣어 둔 예시 기록만 지워요</small></span><span class="chev">›</span></button>` : ''}

      <p class="fineprint">모든 기록은 이 휴대폰 브라우저(IndexedDB)에만 저장되고 서버로 보내지 않아요.${quota?` 이 기기에서 저장 공간을 최대 ${quota}까지 쓸 수 있어요.`:''} 폰을 바꾸거나 홈 화면 앱을 삭제하기 전에 백업 파일을 꼭 내보내 두세요. 아이폰 사파리의 공유 버튼 → <b>홈 화면에 추가</b>로 앱처럼 열 수 있어요.</p>
    </div>
  `);
}

function fmtBytes(n){
  if(!n) return '0KB';
  if(n < 1024 * 1024) return `${Math.max(1, Math.round(n/1024))}KB`;
  return `${(n/1024/1024).toFixed(1)}MB`;
}

function backupPayload(){
  return {
    app: 'reels-calendar',
    version: 1,
    exportedAt: new Date().toISOString(),
    accounts: state.accounts,
    posts: state.posts
  };
}

async function exportBackup(){
  const stamp = (() => { const d = new Date(); return `${d.getFullYear()}${pad2(d.getMonth()+1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`; })();
  const name = `reels-calendar-backup-${stamp}.json`;
  const json = JSON.stringify(backupPayload());
  try{
    const file = new File([json], name, { type: 'application/json' });
    if(navigator.canShare && navigator.canShare({ files: [file] })){
      try{
        await navigator.share({ files: [file], title: '릴스 캘린더 백업' });
        toast('백업 파일을 내보냈어요');
        return;
      }catch(err){
        if(err && err.name === 'AbortError') return;
      }
    }
  }catch(e){ /* fall through */ }

  const blob = new Blob([json], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
  toast('백업 파일을 내보냈어요');
}

function pickImport(mode){
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json,.json';
  input.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0';
  document.body.appendChild(input);
  input.addEventListener('change', async () => {
    const file = input.files && input.files[0];
    input.remove();
    if(!file) return;
    await importBackup(file, mode);
  });
  input.click();
}

async function importBackup(file, mode){
  let data;
  try{
    data = JSON.parse(await file.text());
  }catch(e){
    toast('백업 파일을 읽을 수 없어요');
    return;
  }
  if(!data || !Array.isArray(data.accounts) || !Array.isArray(data.posts)){
    toast('릴스 캘린더 백업 파일이 아니에요');
    return;
  }
  const inAccounts = data.accounts.filter(a => a && a.id).map(a => ({
    id: String(a.id),
    name: String(a.name || '계정'),
    handle: String(a.handle || ''),
    color: String(a.color || PALETTE[0]),
    createdAt: a.createdAt || Date.now()
  }));
  const inPosts = data.posts.filter(p => p && p.id && p.date).map(p => ({
    id: String(p.id),
    accountId: String(p.accountId || ''),
    date: String(p.date).slice(0,10),
    status: STATUS_MAP[p.status] ? p.status : 'plan',
    title: String(p.title || ''),
    memo: String(p.memo || ''),
    url: String(p.url || ''),
    thumb: typeof p.thumb === 'string' ? p.thumb : '',
    sample: !!p.sample,
    createdAt: p.createdAt || Date.now(),
    updatedAt: p.updatedAt || Date.now()
  }));

  if(mode === 'replace'){
    const ok = await confirmAction({
      title: '현재 데이터를 교체할까요?',
      message: `지금 저장된 계정 ${state.accounts.length}개 · 릴스 ${state.posts.length}개가 백업 파일 내용으로 완전히 바뀝니다. 되돌릴 수 없어요.`,
      okText: '교체', danger: true
    });
    if(!ok) return;
    await dbClear('accounts'); await dbClear('posts');
    for(const a of inAccounts) await dbPut('accounts', a);
    for(const p of inPosts) await dbPut('posts', p);
    state.accounts = inAccounts.slice();
    state.posts = inPosts.slice();
    state.accountId = 'all';
    await metaSet('seeded', true);
    state.meta.seeded = true;
    state.meta.sample = state.posts.some(p => p.sample);
    await metaSet('sample', state.meta.sample);
    closeSheet(); render();
    toast(`백업으로 교체했어요 · 계정 ${inAccounts.length}개, 릴스 ${inPosts.length}개`);
    return;
  }

  /* merge */
  const idMap = {};
  const existingHandles = new Map(state.accounts.map(a => [normHandle(a.handle), a.id]));
  let addA = 0, addP = 0;
  for(const a of inAccounts){
    const byHandle = a.handle ? existingHandles.get(normHandle(a.handle)) : null;
    const existing = accountById(a.id) || (byHandle ? accountById(byHandle) : null);
    if(existing){ idMap[a.id] = existing.id; continue; }
    await dbPut('accounts', a);
    state.accounts.push(a);
    idMap[a.id] = a.id;
    if(a.handle) existingHandles.set(normHandle(a.handle), a.id);
    addA++;
  }
  const postIds = new Set(state.posts.map(p => p.id));
  for(const p of inPosts){
    if(postIds.has(p.id)) continue;
    const mapped = idMap[p.accountId] || p.accountId;
    if(!accountById(mapped)) continue;
    p.accountId = mapped;
    await dbPut('posts', p);
    state.posts.push(p);
    postIds.add(p.id);
    addP++;
  }
  await metaSet('seeded', true);
  closeSheet(); render();
  toast(`백업에서 계정 ${addA}개, 릴스 ${addP}개를 추가했어요`);
}

async function clearSample(){
  const samplePosts = state.posts.filter(p => p.sample);
  if(!samplePosts.length){ toast('샘플 일정이 없어요'); return; }
  const ok = await confirmAction({
    title: '샘플 일정을 지울까요?',
    message: `예시로 넣어 둔 릴스 ${samplePosts.length}개와 샘플 계정이 지워져요. 직접 추가한 기록은 그대로 남아요.`,
    okText: '지우기', danger: true
  });
  if(!ok) return;
  const sampleAcctIds = new Set(samplePosts.map(p => p.accountId));
  for(const p of samplePosts) await dbDel('posts', p.id);
  state.posts = state.posts.filter(p => !p.sample);
  for(const id of sampleAcctIds){
    if(state.posts.some(p => p.accountId === id)) continue;
    if(state.accounts.some(a => a.id === id && a.sample)){
      await dbDel('accounts', id);
      state.accounts = state.accounts.filter(a => a.id !== id);
    }
  }
  if(state.accountId !== 'all' && !accountById(state.accountId)) state.accountId = 'all';
  await metaSet('sample', false);
  state.meta.sample = false;
  closeSheet(); render();
  toast('샘플을 지웠어요');
}

/* ---------------- sample seed ---------------- */
function sampleThumb(label, c1, c2){
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="640" viewBox="0 0 360 640">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/>
    </linearGradient></defs>
    <rect width="360" height="640" fill="url(#g)"/>
    <circle cx="180" cy="250" r="52" fill="rgba(255,255,255,.22)"/>
    <path d="M166 226 L166 274 L202 250 Z" fill="rgba(255,255,255,.92)"/>
    <text x="180" y="368" text-anchor="middle" font-family="-apple-system,sans-serif" font-size="22" font-weight="700" fill="rgba(255,255,255,.94)">${label}</text>
    <text x="180" y="396" text-anchor="middle" font-family="-apple-system,sans-serif" font-size="13" fill="rgba(255,255,255,.72)">SAMPLE · 9:16</text>
  </svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

async function seedSample(){
  const now = new Date();
  const today = toISODate(now);
  const later = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 3);
  const acct = { id: uid(), name: '내 첫 계정', handle: '@my_reels', color: PALETTE[3], createdAt: Date.now(), sample: true };
  await dbPut('accounts', acct);
  state.accounts.push(acct);

  const p1 = {
    id: uid(), accountId: acct.id, date: today, status: 'plan',
    title: '샘플) 첫 릴스 기획',
    memo: '후킹: 3초 안에 시선을 끄는 첫 문장\nBGM: 잔잔한 로파이\n#릴스 #샘플',
    url: '', thumb: '', createdAt: Date.now(), sample: true
  };
  const p2 = {
    id: uid(), accountId: acct.id, date: toISODate(later), status: 'done',
    title: '샘플) 업로드 완료 예시',
    memo: '올린 뒤 릴스 링크를 넣어 두면 여기서 바로 열 수 있어요.',
    url: '', thumb: sampleThumb('Reels Plan', '#7BC6B4', '#2F7F8C'), createdAt: Date.now() + 1, sample: true
  };
  await dbPut('posts', p1);
  await dbPut('posts', p2);
  state.posts.push(p1, p2);
  await metaSet('seeded', true);
  await metaSet('sample', true);
  state.meta.seeded = true;
  state.meta.sample = true;
}

/* ---------------- events ---------------- */
function goMonth(delta){
  const y = state.month.getFullYear(), m = state.month.getMonth() + delta;
  state.month = new Date(y, m, 1);
  renderToolbar(); renderCalendar();
}

function setAccount(id){
  state.accountId = id;
  render();
  metaSet('ui', { accountId: state.accountId, view: state.view });
}

function setView(view){
  state.view = view;
  render();
  metaSet('ui', { accountId: state.accountId, view: state.view });
}

function bindEvents(){
  document.addEventListener('click', async (e) => {
    const el = e.target.closest('[data-act]');
    if(!el) return;
    const act = el.dataset.act;

    if(act === 'backdrop'){
      if(e.target === el && !confirmResolve) closeSheet();
      return;
    }

    switch(act){
      case 'settings': openSettings(); break;
      case 'manage-accounts': openAccounts(); break;
      case 'add-account': await addAccount(); break;
      case 'acct-add': await addAccount(); break;
      case 'acct-del':
        e.stopPropagation();
        await removeAccount(el.dataset.id);
        break;
      case 'acct-color': {
        const a = accountById(el.dataset.id);
        if(a){ a.color = el.dataset.color; await dbPut('accounts', a); render(); openAccounts(); }
        break;
      }
      case 'chip-account': setAccount(el.dataset.acct); break;
      case 'prev-month': goMonth(-1); break;
      case 'next-month': goMonth(1); break;
      case 'this-month': {
        const n = new Date();
        state.month = new Date(n.getFullYear(), n.getMonth(), 1);
        renderToolbar(); renderCalendar();
        break;
      }
      case 'view': setView(el.dataset.view); break;
      case 'filter':
        state.gridFilter = el.dataset.filter;
        renderGrid();
        break;
      case 'add': openEditor({ date: defaultAddDate() }); break;
      case 'cell': openDaySheet(el.dataset.date); break;
      case 'reel': {
        const p = state.posts.find(x => x.id === el.dataset.id);
        if(p) openEditor({ post: p, returnDay: state.view === 'calendar' ? p.date : null });
        break;
      }
      case 'sheet-close': closeSheet(); break;
      case 'day-item': {
        const p = state.posts.find(x => x.id === el.dataset.id);
        if(p) openEditor({ post: p, returnDay: p.date });
        break;
      }
      case 'add-to-day': openEditor({ date: el.dataset.date, returnDay: el.dataset.date }); break;
      case 'draft-status':
        if(draft){ draft.status = el.dataset.status; refreshDraftChips(); }
        break;
      case 'draft-account':
        if(draft){ draft.accountId = el.dataset.id; refreshDraftChips(); }
        break;
      case 'pick-thumb': await pickThumb(); break;
      case 'clear-thumb':
        if(draft){ draft.thumb = ''; syncDraftFromForm(); renderEditor(); }
        break;
      case 'save': await saveDraft(); break;
      case 'delete': await deleteDraft(); break;
      case 'clear-sample': await clearSample(); break;
      case 'export': await exportBackup(); break;
      case 'import-merge': pickImport('merge'); break;
      case 'import-replace': pickImport('replace'); break;
      case 'confirm-ok': closeConfirm(true); break;
      case 'confirm-cancel': closeConfirm(false); break;
    }
  });

  document.addEventListener('keydown', (e) => {
    if(e.key === 'Escape'){
      if(confirmResolve){ closeConfirm(false); return; }
      if($('#sheetRoot').innerHTML) closeSheet();
    }
  });

  /* live url → 릴스 열기 link */
  document.addEventListener('input', (e) => {
    if(e.target && e.target.id === 'fUrl'){
      const link = $('#openLink');
      if(link){
        const v = e.target.value.trim();
        if(isHttp(v)){ link.href = v; link.classList.remove('hidden'); }
        else link.classList.add('hidden');
      }
    }
  });
}

function defaultAddDate(){
  const today = new Date();
  const sameMonth = state.month.getFullYear() === today.getFullYear() && state.month.getMonth() === today.getMonth();
  if(sameMonth) return toISODate(today);
  return toISODate(new Date(state.month.getFullYear(), state.month.getMonth(), 1));
}

/* ---------------- boot ---------------- */
async function boot(){
  try{
    db = await openDB();
  }catch(e){
    console.error(e);
    document.body.innerHTML = '<p style="padding:40px 24px;text-align:center;line-height:1.7">브라우저 저장소를 열 수 없어요.<br>사파리 설정에서 쿠키 차단을 해제하거나, 시크릿 모드가 아닌 창에서 다시 열어 주세요.</p>';
    return;
  }
  try{ if(navigator.storage && navigator.storage.persist) await navigator.storage.persist(); }catch(e){}

  state.accounts = await dbAll('accounts');
  state.posts = await dbAll('posts');
  const metas = await dbAll('meta');
  state.meta = metas.reduce((m, x) => { m[x.key] = x.value; return m; }, {});

  if(!state.meta.seeded){
    try{ await seedSample(); }catch(e){ console.error(e); }
  }

  const ui = state.meta.ui || {};
  if(ui.accountId && (ui.accountId === 'all' || state.accounts.some(a => a.id === ui.accountId))) state.accountId = ui.accountId;
  if(ui.view === 'grid' || ui.view === 'calendar') state.view = ui.view;

  bindEvents();
  render();
}

boot();
