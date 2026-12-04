'use strict';
/* ============================================================
   릴스 캘린더 — 인스타 릴스 전용 · 멀티 계정 업로드 캘린더
   다크 글래스 / 도트 매트릭스 UI · IndexedDB 저장 · JSON 백업
   (DB 이름·스토어·필드 스키마는 기존 버전과 동일하게 유지)
   ============================================================ */

/* ---------------- constants ---------------- */
const STATUSES = [
  { key:'plan',      label:'기획 중',     short:'기획', color:'#AEBBCB', soft:'rgba(174,187,203,.16)' },
  { key:'edit',      label:'편집 중',     short:'편집', color:'#B49BFF', soft:'rgba(180,155,255,.16)' },
  { key:'scheduled', label:'예약',        short:'예약', color:'#74B9FF', soft:'rgba(116,185,255,.16)' },
  { key:'done',      label:'업로드 완료', short:'완료', color:'#2DD4BF', soft:'rgba(45,212,191,.17)' }
];
const STATUS_MAP = STATUSES.reduce((m,s)=>{ m[s.key]=s; return m; }, {});
const PALETTE = ['#FF7A9B','#FFA95C','#F2D14E','#2DD4BF','#5CA8FF','#A78BFA','#F07AE0','#43E0A8','#94A3B8','#E2E8F0'];
const WEEK_KO = ['일','월','화','수','목','금','토'];
const DB_NAME = 'reels-calendar';
const DB_VER = 1;

/* 5×7 dot matrix digits (UI only) */
const DOT_FONT = {
  '0': ['01110','10001','10011','10101','11001','10001','01110'],
  '1': ['00100','01100','00100','00100','00100','00100','01110'],
  '2': ['01110','10001','00001','00010','00100','01000','11111'],
  '3': ['11111','00010','00100','00010','00001','10001','01110'],
  '4': ['00010','00110','01010','10010','11111','00010','00010'],
  '5': ['11111','10000','11110','00001','00001','10001','01110'],
  '6': ['00110','01000','10000','11110','10001','10001','01110'],
  '7': ['11111','00001','00010','00100','01000','01000','01000'],
  '8': ['01110','10001','10001','01110','10001','10001','01110'],
  '9': ['01110','10001','10001','01111','00001','00010','01100']
};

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

/* dot-matrix number → HTML */
function dotNumber(value, cls){
  const str = String(value == null ? 0 : value);
  const digits = str.split('').map(ch => {
    const rows = DOT_FONT[ch];
    if(!rows) return '';
    let cells = '';
    for(let r=0;r<7;r++){
      for(let c=0;c<5;c++) cells += `<i class="${rows[r][c]==='1'?'on':''}"></i>`;
    }
    return `<span class="dm-digit">${cells}</span>`;
  }).join('');
  return `<span class="dot-num ${cls||''}" role="img" aria-label="${escapeHtml(str)}">${digits}</span>`;
}

/* vertical tick gauge */
function gaugeHtml(pct){
  pct = Math.max(0, Math.min(100, Math.round(pct)||0));
  const ticks = 14;
  const lit = Math.round(pct / 100 * ticks);
  let html = '';
  for(let i=0;i<ticks;i++) html += `<i class="${i<lit?'on':''}"></i>`;
  return `<div class="gauge-wrap"><div class="gauge">${html}</div><b class="pin" style="bottom:calc(${pct}% - 3px)"></b></div>`;
}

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
let detailReturn = null;
let confirmResolve = null;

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

/* ---------------- rendering: shell ---------------- */
function render(){ renderAccountBar(); renderToolbar(); renderSampleNote(); renderView(); }

function renderAccountBar(){
  const bar = $('#accountBar');
  let html = `<button type="button" class="acct-chip ${state.accountId==='all'?'active':''}" data-act="chip-account" data-acct="all" role="tab" aria-selected="${state.accountId==='all'}"><span class="chip-dot" style="--c:#2DD4BF"></span>전체</button>`;
  html += state.accounts.map(a => `
    <button type="button" class="acct-chip ${state.accountId===a.id?'active':''}" data-act="chip-account" data-acct="${a.id}" role="tab" aria-selected="${state.accountId===a.id}">
      <span class="chip-dot" style="--c:${a.color}"></span>${escapeHtml(a.handle || a.name)}
    </button>`).join('');
  html += `<button type="button" class="acct-chip add" data-act="add-account">+ 계정</button>`;
  html += `<button type="button" class="acct-chip manage" data-act="manage-accounts" aria-label="계정 관리">✎</button>`;
  bar.innerHTML = html;
}

function renderToolbar(){
  const gridMode = state.view === 'grid';
  const seg = $('#viewToggle');
  seg.dataset.view = state.view;
  $$('#viewToggle button').forEach(b => {
    const on = b.dataset.view === state.view;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
  $('#calendarView').classList.toggle('hidden', gridMode);
  $('#gridView').classList.toggle('hidden', !gridMode);
  const todayBtn = $('.today-btn');
  if(todayBtn) todayBtn.classList.toggle('hidden', gridMode);
}

function renderSampleNote(){
  const el = $('#sampleNote');
  const show = !!state.meta.sample && !state.meta.sampleNoteDismissed;
  const n = state.posts.filter(p => p.sample).length;
  el.classList.toggle('hidden', !show || n === 0);
  if(show && n > 0){
    el.innerHTML = `<span>샘플 일정 ${n}개를 넣어 뒀어요</span><button type="button" data-act="clear-sample">샘플 지우기</button>`;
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

  const monthPosts = visiblePosts().filter(p => {
    const d = parseISO(p.date);
    return d.getFullYear() === y && d.getMonth() === m;
  });
  const doneCount = monthPosts.filter(p => p.status === 'done').length;
  const planned = monthPosts.length - doneCount;
  const pct = monthPosts.length ? Math.round(doneCount / monthPosts.length * 100) : 0;

  $('#heroKicker').textContent = `${y} · REELS CALENDAR`;
  $('#monthDots').innerHTML = dotNumber(m + 1, 'lg');
  $('#monthLabel').setAttribute('aria-label', `${y}년 ${m+1}월, 이번 달로 이동`);
  $('#gaugePct').textContent = pct + '%';
  $('#monthGauge').innerHTML = gaugeHtml(pct);

  $('#monthSummary').innerHTML = `
    <div class="tile">
      <span class="tile-label"><i style="--tc:rgba(245,247,250,.55)"></i>이 달 릴스</span>
      <span class="tile-num">${dotNumber(monthPosts.length,'sm')}<em>개</em></span>
    </div>
    <div class="tile">
      <span class="tile-label"><i style="--tc:#2DD4BF"></i>완료</span>
      <span class="tile-num">${dotNumber(doneCount,'sm teal')}<em>개</em></span>
    </div>
    <div class="tile">
      <span class="tile-label"><i style="--tc:#22D3EE"></i>예정</span>
      <span class="tile-num">${dotNumber(planned,'sm cyan')}<em>개</em></span>
    </div>`;

  let html = '';
  for(let i = 0; i < cells; i++){
    const dayNum = i - startPad + 1;
    if(dayNum < 1 || dayNum > daysInMonth){ html += `<span class="cell blank" aria-hidden="true"></span>`; continue; }
    const dateStr = `${y}-${pad2(m+1)}-${pad2(dayNum)}`;
    const items = postsOn(dateStr);
    const isToday = dateStr === todayStr;
    const dObj = new Date(y, m, dayNum);
    const wd = dObj.getDay();
    const dayCls = wd === 0 ? ' sun' : (wd === 6 ? ' sat' : '');
    const label = `${m+1}월 ${dayNum}일 ${WEEK_KO[wd]}요일${items.length ? `, 릴스 ${items.length}개` : ''}`;

    if(!items.length){
      html += `<button type="button" class="cell empty${isToday?' today':''}" data-act="cell" data-date="${dateStr}" aria-label="${label}">
        <span class="day-num${dayCls}">${dayNum}</span>
      </button>`;
      continue;
    }
    const first = items[0];
    const st = statusOf(first.status);
    const acct = accountById(first.accountId);
    const extra = items.length - 1;
    const inner = first.thumb
      ? `<img src="${first.thumb}" alt="" loading="lazy" decoding="async">`
      : `<span class="cell-title"><span>${escapeHtml(first.title || '제목 없는 릴스')}</span></span>`;

    html += `<button type="button" class="cell card${isToday?' today':''}${first.thumb?'':' no-thumb'}"
        data-act="cell" data-date="${dateStr}" aria-label="${label}"
        style="${first.thumb?'':`--soft:${st.soft}`}">
      ${inner}
      <span class="day-num${dayCls}">${dayNum}</span>
      ${showAcctBadge && acct ? `<span class="acct-badge" style="--c:${acct.color}">${escapeHtml(initialOf(acct))}</span>` : ''}
      ${extra > 0 ? `<span class="more">+${extra}</span>` : ''}
      <span class="sbar" style="--sc:${st.color}"></span>
    </button>`;
  }
  grid.innerHTML = html;

  $('#legend').innerHTML = STATUSES.map(s =>
    `<span><i style="background:${s.color};box-shadow:0 0 5px ${s.color}"></i>${s.label}</span>`).join('');

  const hint = $('#monthHint');
  if(!monthPosts.length){
    hint.textContent = '이 달엔 아직 계획이 없어요 · 빈 날짜를 탭해 바로 추가할 수 있어요';
    hint.classList.remove('hidden');
  }else{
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
    <div class="avatar-ring"><div class="avatar" style="--c:${acct ? acct.color : '#103B40'}">${acct ? escapeHtml(initialOf(acct)) : '<span class="all-mark">전체</span>'}</div></div>
    <div class="profile-info">
      <div class="ph-handle">${acct ? escapeHtml(acct.handle || acct.name) : '모든 계정'}</div>
      <div class="ph-name">${acct ? escapeHtml(acct.name) : `계정 ${state.accounts.length}개 · 릴스 기록 모아보기`}</div>
      <div class="profile-stats">
        <span class="pstat">${dotNumber(all.length,'sm')}<em>릴스</em></span>
        <span class="pstat">${dotNumber(done.length,'sm teal')}<em>완료</em></span>
        <span class="pstat">${dotNumber(planned.length,'sm cyan')}<em>예정</em></span>
      </div>
    </div>`;

  const filters = [['all','전체',all.length],['done','완료',done.length],['upcoming','예정',planned.length]];
  $('#filterTabs').innerHTML = filters.map(([k,label,n]) =>
    `<button type="button" class="ftab ${state.gridFilter===k?'active':''}" data-act="filter" data-filter="${k}">${label}<i>${n}</i></button>`
  ).join('');

  const list = state.gridFilter === 'done' ? done : state.gridFilter === 'upcoming' ? planned : all;
  const grid = $('#reelGrid');
  const empty = $('#gridEmpty');

  if(!list.length){
    grid.innerHTML = '';
    empty.classList.remove('hidden');
    empty.innerHTML = `<div class="empty-icon">🎬</div>
      <b>${state.gridFilter==='done'?'아직 완료된 릴스가 없어요':(state.gridFilter==='upcoming'?'예정된 릴스가 없어요':'아직 기록한 릴스가 없어요')}</b>
      ${state.gridFilter==='all' ? '첫 릴스 계획을 추가해 보세요.' : '다른 필터를 눌러 확인해 보세요.'}
      ${state.gridFilter==='all' ? '<div><button type="button" data-act="add">릴스 계획 만들기</button></div>' : ''}`;
    return;
  }
  empty.classList.add('hidden');

  grid.innerHTML = list.map(p => {
    const st = statusOf(p.status);
    const ac = accountById(p.accountId);
    return `<button type="button" class="reel ${p.thumb?'':'no-thumb'}" data-act="reel" data-id="${p.id}"
        style="${p.thumb?'':`--soft:${st.soft}`}" aria-label="${escapeHtml(p.title||'릴스')} · ${st.label} · ${fmtMD(p.date)}">
      ${p.thumb ? `<img src="${p.thumb}" alt="" loading="lazy" decoding="async">` : `<span class="reel-title">${escapeHtml(p.title || '제목 없는 릴스')}</span>`}
      <span class="reel-scrim"></span>
      <span class="r-date">${fmtMD(p.date)}</span>
      <span class="r-status"><i style="--sc:${st.color}"></i>${st.short}</span>
      ${showAcctBadge && ac ? `<span class="r-acct" style="--c:${ac.color}">${escapeHtml(initialOf(ac))}</span>` : ''}
    </button>`;
  }).join('');
}

/* ---------------- sheets ---------------- */
function openSheet(html, opts){
  opts = opts || {};
  const root = $('#sheetRoot');
  root.innerHTML = `<div class="sheet-backdrop" data-act="backdrop"><div class="sheet" role="dialog" aria-modal="true" aria-label="${escapeHtml(opts.label || '시트')}"><div class="sheet-grip" aria-hidden="true"></div>${html}</div></div>`;
  document.body.classList.add('no-scroll');
  const sheet = $('.sheet', root);
  if(sheet) sheet.scrollTop = 0;
}
function closeSheet(){
  $('#sheetRoot').innerHTML = '';
  document.body.classList.remove('no-scroll');
  returnDay = null;
  detailReturn = null;
  draft = null;
}
function toast(msg){
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.remove('show'), 2300);
}

function confirmAction({ title, message, okText='확인', cancelText='취소', danger=false }){
  return new Promise(resolve => {
    confirmResolve = resolve;
    const layer = document.createElement('div');
    layer.className = 'dialog-layer';
    layer.innerHTML = `
      <div class="dialog" role="alertdialog" aria-modal="true">
        <div class="dialog-icon ${danger?'danger':''}">${danger ? '🗑' : '✦'}</div>
        <h3>${escapeHtml(title)}</h3>
        <p>${escapeHtml(message)}</p>
        <div class="dialog-btns">
          <button type="button" class="btn-soft" data-act="confirm-cancel">${escapeHtml(cancelText)}</button>
          <button type="button" class="btn-primary ${danger?'is-danger':''}" data-act="confirm-ok">${escapeHtml(okText)}</button>
        </div>
      </div>`;
    layer.addEventListener('click', (e) => { if(e.target === layer) closeConfirm(false); });
    $('#sheetRoot').appendChild(layer);
  });
}
function closeConfirm(value){
  if(!confirmResolve) return;
  const r = confirmResolve;
  confirmResolve = null;
  $$('#sheetRoot .dialog-layer').forEach(b => b.remove());
  r(value);
}

async function copyText(text){
  const value = String(text || '').trim();
  if(!value){ toast('복사할 링크가 없어요'); return; }
  try{
    if(navigator.clipboard && navigator.clipboard.writeText){
      await navigator.clipboard.writeText(value);
    }else{
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast('링크를 복사했어요');
  }catch(e){
    toast('복사하지 못했어요. 링크를 길게 눌러 복사해 주세요');
  }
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
    ? `<img src="${draft.thumb}" alt="썸네일"><span class="cover-edit">사진 변경</span>`
    : `<span class="cover-ph">
         <svg viewBox="0 0 24 24" width="22" height="22" fill="none" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="3.6" stroke="currentColor" stroke-width="1.4"/><path d="M3.5 9.2h17" stroke="currentColor" stroke-width="1.1" opacity=".55"/><circle cx="7.8" cy="7.1" r=".9" fill="currentColor"/></svg>
         <em>사진 추가</em>
       </span>`;

  const acctChips = state.accounts.map(a => `
    <button type="button" class="pick-chip ${draft.accountId===a.id?'on':''}" data-act="draft-account" data-id="${a.id}">
      <span class="chip-dot" style="--c:${a.color}"></span>${escapeHtml(a.handle || a.name)}
    </button>`).join('');

  const statusChips = STATUSES.map(s => `
    <button type="button" class="status-chip ${draft.status===s.key?'on':''}"
      data-act="draft-status" data-status="${s.key}"
      style="--sc:${s.color};--soft:${s.soft}"><i></i>${s.short}</button>`).join('');

  const urlOn = isHttp(draft.url);

  openSheet(`
    <div class="sheet-head">
      <button type="button" class="sheet-close" data-act="sheet-close" aria-label="닫기">✕</button>
      <h2>${isEdit ? '릴스 기록 수정' : '새 릴스 계획'}</h2>
      <button type="button" class="sheet-save" data-act="save">저장</button>
    </div>
    <div class="sheet-body">
      <div class="cover-row">
        <button type="button" class="cover-pick" data-act="pick-thumb" aria-label="썸네일 사진 선택">${thumbHtml}</button>
        <div class="cover-side">
          <p class="cover-hint">9:16 세로 사진을 넣으면<br>달력과 그리드에 예쁘게 보여요.</p>
          <div class="cover-btns">
            <button type="button" class="mini-btn" data-act="pick-thumb">사진 ${draft.thumb?'변경':'선택'}</button>
            ${draft.thumb ? `<button type="button" class="mini-btn ghost" data-act="clear-thumb">삭제</button>` : ''}
          </div>
          <span class="cover-note">자동 압축 · 이 기기에만 저장</span>
        </div>
      </div>

      <label class="field">
        <span class="field-label">날짜</span>
        <input class="inp" type="date" id="fDate" value="${escapeHtml(draft.date)}">
      </label>

      <div class="field">
        <span class="field-label">상태</span>
        <div class="status-seg" id="fStatus">${statusChips}</div>
      </div>

      <div class="field">
        <span class="field-label">계정</span>
        <div class="chip-row" id="fAccounts">${acctChips}</div>
      </div>

      <label class="field">
        <span class="field-label">제목</span>
        <input class="inp" type="text" id="fTitle" value="${escapeHtml(draft.title)}" placeholder="예: 성수동 카페 3곳">
      </label>

      <label class="field">
        <span class="field-label">메모</span>
        <textarea class="inp" id="fMemo" rows="4" placeholder="후킹 멘트 · 캡션 · BGM · 해시태그">${escapeHtml(draft.memo)}</textarea>
      </label>

      <div class="field">
        <span class="field-label">릴스 링크</span>
        <div class="url-wrap">
          <input class="inp" type="url" id="fUrl" value="${escapeHtml(draft.url)}" placeholder="https://www.instagram.com/reel/..." inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false">
          <button type="button" class="url-btn" data-act="open-url" aria-label="릴스 링크 열기" ${urlOn?'':'disabled'}>
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" aria-hidden="true"><path d="M14 5h5v5M19 5l-7.5 7.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M17.5 13.5v4A2.5 2.5 0 0 1 15 20H6.5A2.5 2.5 0 0 1 4 17.5V9a2.5 2.5 0 0 1 2.5-2.5h4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
          </button>
          <button type="button" class="url-btn" data-act="copy-url" aria-label="릴스 링크 복사" ${urlOn?'':'disabled'}>
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" aria-hidden="true"><rect x="8.6" y="8.6" width="10.6" height="10.6" rx="2.6" stroke="currentColor" stroke-width="1.5"/><path d="M15.2 5.8H6.9A2.4 2.4 0 0 0 4.5 8.2v8.3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
          </button>
        </div>
      </div>

      <div class="sheet-foot">
        ${isEdit ? `<button type="button" class="btn-danger" data-act="delete">삭제</button>` : ''}
        <button type="button" class="btn-primary" data-act="save">${isEdit ? '저장' : '계획 추가'}</button>
      </div>
    </div>
  `, { label:'릴스 편집' });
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
  if(!draft) return;
  $$('#fStatus .status-chip').forEach(b => b.classList.toggle('on', b.dataset.status === draft.status));
  $$('#fAccounts .pick-chip').forEach(b => b.classList.toggle('on', b.dataset.id === draft.accountId));
}

async function pickThumb(){
  if(!draft) return;
  syncDraftFromForm();
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0';
  document.body.appendChild(input);
  input.addEventListener('change', async () => {
    const file = input.files && input.files[0];
    input.remove();
    if(!file || !draft) return;
    toast('사진 압축 중…');
    try{
      const data = await compressImage(file);
      if(!draft) return;
      draft.thumb = data;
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
  if(!draft) return;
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

  const back = returnDay;
  const savedDate = record.date;
  state.month = new Date(parseISO(savedDate).getFullYear(), parseISO(savedDate).getMonth(), 1);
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
  const back = returnDay;
  try{ await dbDel('posts', id); }catch(e){ console.error(e); }
  state.posts = state.posts.filter(p => p.id !== id);
  closeSheet();
  render();
  toast('삭제했어요');
  if(back) openDaySheet(back);
}

/* ---------------- detail ---------------- */
function openDetail(postId, backDate){
  const p = state.posts.find(x => x.id === postId);
  if(!p) return;
  detailReturn = backDate || null;
  const st = statusOf(p.status);
  const ac = accountById(p.accountId);
  const d = parseISO(p.date);
  const cover = p.thumb
    ? `<img src="${p.thumb}" alt="">`
    : `<span class="detail-cover-title">${escapeHtml(p.title || '제목 없는 릴스')}</span>`;

  openSheet(`
    <div class="sheet-head">
      <button type="button" class="sheet-close" data-act="sheet-close" aria-label="닫기">✕</button>
      <h2>릴스 기록</h2>
      <button type="button" class="sheet-save soft" data-act="edit-post" data-id="${p.id}">수정</button>
    </div>
    <div class="sheet-body">
      <div class="detail-cover ${p.thumb?'':'no-thumb'}" style="${p.thumb?'':`--soft:${st.soft}`}">
        ${cover}
        <span class="dc-status" style="--sc:${st.color}"><i></i>${st.label}</span>
        ${ac ? `<span class="dc-acct" style="--c:${ac.color}">${escapeHtml(initialOf(ac))}</span>` : ''}
        <span class="dc-date">${d.getMonth()+1}월 ${d.getDate()}일 ${WEEK_KO[d.getDay()]}요일</span>
      </div>
      <h3 class="detail-title">${escapeHtml(p.title || '제목 없는 릴스')}</h3>
      <div class="detail-meta">
        ${ac ? `<span class="account-pill"><i style="--c:${ac.color}"></i>${escapeHtml(ac.handle || ac.name)}</span>` : ''}
        <span class="detail-stamp">${d.getFullYear()}.${pad2(d.getMonth()+1)}.${pad2(d.getDate())}</span>
      </div>
      ${p.memo ? `<div class="detail-memo">${escapeHtml(p.memo)}</div>` : ''}
      ${isHttp(p.url)
        ? `<div class="link-row">
             <a class="btn-link" href="${escapeHtml(String(p.url).trim())}" target="_blank" rel="noopener noreferrer">릴스 열기 <span>↗</span></a>
             <button type="button" class="btn-link ghost" data-act="copy-link" data-id="${p.id}">링크 복사</button>
           </div>`
        : `<p class="detail-empty-link">아직 릴스 링크가 없어요 · 수정에서 링크를 넣어 두면 바로 열 수 있어요.</p>`}
      <div class="sheet-foot">
        <button type="button" class="btn-danger" data-act="delete-post" data-id="${p.id}">삭제</button>
        <button type="button" class="btn-primary" data-act="edit-post" data-id="${p.id}">수정하기</button>
      </div>
    </div>
  `, { label:'릴스 기록' });
}

/* ---------------- day sheet ---------------- */
function openDaySheet(dateStr){
  const d = parseISO(dateStr);
  const items = postsOn(dateStr);
  const rows = items.map(p => {
    const st = statusOf(p.status);
    const ac = accountById(p.accountId);
    return `<button type="button" class="day-item" data-act="day-item" data-id="${p.id}" data-date="${dateStr}">
      <span class="day-thumb" style="${p.thumb?'':`--soft:${st.soft}`}">${p.thumb ? `<img src="${p.thumb}" alt="">` : '🎬'}</span>
      <span class="day-body">
        <span class="day-title ${p.title?'':'none'}">${escapeHtml(p.title || '제목 없는 릴스')}</span>
        <span class="day-meta">
          <span class="pill" style="--sc:${st.color};--soft:${st.soft}"><i></i>${st.label}</span>
          ${state.accountId==='all' && ac ? `<span class="day-acct"><i style="--c:${ac.color}"></i>${escapeHtml(ac.handle||ac.name)}</span>` : ''}
        </span>
        ${p.memo ? `<span class="day-memo">${escapeHtml(String(p.memo).slice(0,80))}</span>` : ''}
      </span>
      <span class="day-chev">›</span>
    </button>`;
  }).join('');

  openSheet(`
    <div class="sheet-head">
      <button type="button" class="sheet-close" data-act="sheet-close" aria-label="닫기">✕</button>
      <div class="sheet-title-wrap">
        <h2>${d.getMonth()+1}월 ${d.getDate()}일</h2>
        <p>${WEEK_KO[d.getDay()]}요일 · 릴스 ${items.length}개</p>
      </div>
      <button type="button" class="sheet-save" data-act="add-to-day" data-date="${dateStr}">+ 추가</button>
    </div>
    <div class="sheet-body">
      ${items.length ? `<div class="day-list">${rows}</div>` : `<div class="day-empty"><span>✦</span>이 날엔 아직 계획이 없어요</div>`}
      ${items.length ? '' : `<button type="button" class="btn-primary btn-wide" data-act="add-to-day" data-date="${dateStr}">이 날짜로 릴스 계획 추가</button>`}
    </div>
  `, { label:'날짜별 릴스' });
}

/* ---------------- accounts ---------------- */
function openAccounts(){
  const list = state.accounts.map(a => `
    <div class="acct-card" data-aid="${a.id}">
      <div class="acct-head">
        <span class="acct-avatar" style="--c:${a.color}">${escapeHtml(initialOf(a))}</span>
        <input class="acct-name-input" data-field="name" value="${escapeHtml(a.name)}" placeholder="계정 이름" aria-label="계정 이름">
        <button type="button" class="icon-del" data-act="acct-del" data-id="${a.id}" aria-label="계정 삭제">✕</button>
      </div>
      <input class="acct-handle-input" data-field="handle" value="${escapeHtml(a.handle)}" placeholder="@handle" aria-label="인스타 핸들" autocapitalize="off" autocorrect="off" spellcheck="false">
      <div class="swatches">
        ${PALETTE.map(c => `<button type="button" class="swatch ${c===a.color?'on':''}" style="background:${c}" data-act="acct-color" data-id="${a.id}" data-color="${c}" aria-label="테마 색 ${c}"></button>`).join('')}
      </div>
    </div>`).join('');

  openSheet(`
    <div class="sheet-head">
      <button type="button" class="sheet-close" data-act="sheet-close" aria-label="닫기">✕</button>
      <h2>계정 관리</h2>
      <span style="width:32px;flex:0 0 auto"></span>
    </div>
    <div class="sheet-body">
      <p class="sheet-note">이름·핸들·테마 색은 바로 저장돼요. 계정을 지우면 그 계정의 릴스 기록도 함께 지워져요.</p>
      ${list || `<p class="sheet-note" style="margin-bottom:14px">아직 계정이 없어요. 아래에서 추가해 주세요.</p>`}
      <button type="button" class="btn-soft btn-wide" data-act="acct-add">+ 계정 추가</button>
    </div>
  `, { label:'계정 관리' });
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
    if(state.view === 'grid') renderGrid();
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
      <button type="button" class="sheet-close" data-act="sheet-close" aria-label="닫기">✕</button>
      <h2>설정 · 백업</h2>
      <span style="width:32px;flex:0 0 auto"></span>
    </div>
    <div class="sheet-body">
      <div class="stat-grid">
        <div class="stat-tile"><span>계정</span><b>${state.accounts.length}개</b></div>
        <div class="stat-tile"><span>릴스 기록</span><b>${state.posts.length}개</b></div>
        <div class="stat-tile"><span>썸네일</span><b>${thumbs.length}장</b></div>
        <div class="stat-tile"><span>사진 용량</span><b>${fmtBytes(approx)}</b></div>
      </div>

      <div class="settings-group">
        <button type="button" class="setting-btn" data-act="export">
          <span>백업 파일 내보내기 (.json)<small>계정·일정·압축된 썸네일이 모두 담겨요</small></span>
          <span class="chev">↓</span>
        </button>
        <button type="button" class="setting-btn" data-act="import-merge">
          <span>백업 불러오기 — 기존 데이터에 추가<small>지금 기록은 그대로 두고 합쳐요</small></span>
          <span class="chev">↑</span>
        </button>
        <button type="button" class="setting-btn" data-act="import-replace">
          <span>백업 불러오기 — 현재 데이터를 교체<small>지금 기록을 지우고 백업 내용으로 채워요</small></span>
          <span class="chev">↑</span>
        </button>
        <button type="button" class="setting-btn" data-act="manage-accounts">
          <span>계정 관리<small>이름 · 핸들 · 테마 색 · 삭제</small></span>
          <span class="chev">›</span>
        </button>
        ${state.posts.some(p => p.sample) ? `<button type="button" class="setting-btn danger" data-act="clear-sample">
          <span>샘플 일정 지우기<small>처음 넣어 둔 예시 기록만 지워요</small></span><span class="chev">›</span></button>` : ''}
      </div>

      <details class="guide">
        <summary>사용법 보기</summary>
        <ul>
          <li>위쪽 계정 칩으로 <b>한 계정만</b> 보거나 <b>전체</b>를 모아 볼 수 있어요.</li>
          <li>계정을 더 만들거나 이름·핸들·색을 바꾸려면 칩 옆 <b>✎</b>를 누르세요.</li>
          <li>달력의 <b>빈 날짜를 탭</b>하면 그 날짜로 바로 계획을 쓸 수 있어요.</li>
          <li><b>그리드</b> 탭은 인스타 릴스 탭처럼 9:16 3열로 보여 줘요.</li>
          <li>사진은 올릴 때 자동으로 압축돼 이 기기에만 저장되고, 백업은 아래 버튼으로 해요.</li>
        </ul>
      </details>

      <p class="fineprint">모든 기록은 이 휴대폰 브라우저(IndexedDB)에만 저장되고 서버로 보내지 않아요.${quota?` 이 기기에서 저장 공간을 최대 ${quota}까지 쓸 수 있어요.`:''} 폰을 바꾸거나 홈 화면 앱을 삭제하기 전에 백업 파일을 꼭 내보내 두세요. 아이폰 사파리의 공유 버튼 → <b>홈 화면에 추가</b>로 앱처럼 열 수 있어요.</p>
    </div>
  `, { label:'설정 및 백업' });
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
    url: '', thumb: sampleThumb('Reels Plan', '#1BA7A0', '#0E4A58'), createdAt: Date.now() + 1, sample: true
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
  renderCalendar();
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

function defaultAddDate(){
  const today = new Date();
  const sameMonth = state.month.getFullYear() === today.getFullYear() && state.month.getMonth() === today.getMonth();
  if(sameMonth) return toISODate(today);
  return toISODate(new Date(state.month.getFullYear(), state.month.getMonth(), 1));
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
        renderCalendar();
        break;
      }
      case 'view': setView(el.dataset.view); break;
      case 'filter':
        state.gridFilter = el.dataset.filter;
        renderGrid();
        break;
      case 'add': openEditor({ date: defaultAddDate() }); break;
      case 'add-month': openEditor({ date: defaultAddDate() }); break;
      case 'cell': {
        const dateStr = el.dataset.date;
        if(postsOn(dateStr).length) openDaySheet(dateStr);
        else openEditor({ date: dateStr, returnDay: dateStr });
        break;
      }
      case 'reel': openDetail(el.dataset.id, null); break;
      case 'sheet-close': closeSheet(); break;
      case 'day-item': openDetail(el.dataset.id, el.dataset.date); break;
      case 'add-to-day': openEditor({ date: el.dataset.date, returnDay: el.dataset.date }); break;
      case 'draft-status':
        if(draft){ draft.status = el.dataset.status; refreshDraftChips(); }
        break;
      case 'draft-account':
        if(draft){ draft.accountId = el.dataset.id; refreshDraftChips(); }
        break;
      case 'pick-thumb': await pickThumb(); break;
      case 'clear-thumb':
        if(draft){ syncDraftFromForm(); draft.thumb = ''; renderEditor(); }
        break;
      case 'save': await saveDraft(); break;
      case 'delete': await deleteDraft(); break;
      case 'open-url':
        if(draft && isHttp(draft.url)) window.open(String(draft.url).trim(), '_blank', 'noopener,noreferrer');
        else toast('먼저 릴스 링크를 넣어 주세요');
        break;
      case 'copy-url': if(draft) await copyText(draft.url); break;
      case 'edit-post': {
        const p = state.posts.find(x => x.id === el.dataset.id);
        if(p) openEditor({ post: p, returnDay: detailReturn });
        break;
      }
      case 'delete-post': {
        const id = el.dataset.id;
        const p = state.posts.find(x => x.id === id);
        if(!p) break;
        const ok = await confirmAction({
          title: '이 릴스를 삭제할까요?',
          message: `"${p.title || '제목 없는 릴스'}" 기록과 썸네일이 함께 사라져요.`,
          okText: '삭제', danger: true
        });
        if(!ok) break;
        const back = detailReturn;
        try{ await dbDel('posts', id); }catch(err){ console.error(err); }
        state.posts = state.posts.filter(x => x.id !== id);
        closeSheet(); render(); toast('삭제했어요');
        if(back) openDaySheet(back);
        break;
      }
      case 'copy-link': {
        const p = state.posts.find(x => x.id === el.dataset.id);
        if(p) await copyText(p.url);
        break;
      }
      case 'clear-sample': await clearSample(); break;
      case 'export': await exportBackup(); break;
      case 'import-merge': pickImport('merge'); break;
      case 'import-replace': pickImport('replace'); break;
      case 'confirm-ok': closeConfirm(true); break;
      case 'confirm-cancel': closeConfirm(false); break;
    }
  });

  document.addEventListener('input', (e) => {
    const t = e.target;
    if(!t) return;
    if(t.id === 'fUrl' && draft){
      draft.url = t.value;
      const on = isHttp(draft.url);
      $$('#sheetRoot .url-btn').forEach(b => { b.disabled = !on; });
    }
  });

  document.addEventListener('keydown', (e) => {
    if(e.key === 'Escape'){
      if(confirmResolve){ closeConfirm(false); return; }
      if($('#sheetRoot').innerHTML) closeSheet();
    }
  });
}

/* ---------------- boot ---------------- */
async function boot(){
  try{
    db = await openDB();
  }catch(e){
    console.error(e);
    document.body.innerHTML = '<p style="padding:40px 24px;text-align:center;line-height:1.7;color:#F5F7FA">브라우저 저장소를 열 수 없어요.<br>사파리 설정에서 쿠키 차단을 해제하거나, 시크릿 모드가 아닌 창에서 다시 열어 주세요.</p>';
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
