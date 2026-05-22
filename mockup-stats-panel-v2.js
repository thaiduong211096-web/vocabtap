/* ===== Seeded RNG ===== */
function _rng(seed) {
  let s = seed >>> 0;
  return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

/* ===== Mock data ===== */
const JLPT = ['N5','N4','N3','N2','N1'];
const POS  = ['Danh từ','Động từ','Tính từ','Trạng từ'];
const WORDS = [
  ['学校','がっこう','Trường học'], ['先生','せんせい','Giáo viên'], ['図書館','としょかん','Thư viện'],
  ['宿題','しゅくだい','Bài tập về nhà'], ['会議','かいぎ','Cuộc họp'], ['機会','きかい','Cơ hội'],
  ['経験','けいけん','Kinh nghiệm'], ['理由','りゆう','Lý do'], ['結果','けっか','Kết quả'],
  ['説明','せつめい','Giải thích'], ['約束','やくそく','Lời hứa'], ['失敗','しっぱい','Thất bại'],
  ['成功','せいこう','Thành công'], ['経済','けいざい','Kinh tế'], ['政治','せいじ','Chính trị'],
  ['文化','ぶんか','Văn hóa'], ['歴史','れきし','Lịch sử'], ['科学','かがく','Khoa học'],
  ['技術','ぎじゅつ','Kỹ thuật'], ['情報','じょうほう','Thông tin'], ['環境','かんきょう','Môi trường'],
  ['社会','しゃかい','Xã hội'], ['世界','せかい','Thế giới'], ['人間','にんげん','Con người'],
  ['生活','せいかつ','Cuộc sống'], ['仕事','しごと','Công việc'], ['趣味','しゅみ','Sở thích'],
  ['家族','かぞく','Gia đình'], ['友達','ともだち','Bạn bè'], ['結婚','けっこん','Kết hôn'],
];
const DATA = (() => {
  const r = _rng(42);
  const out = [];
  for (let i = 0; i < 100; i++) {
    const base = WORDS[i % WORDS.length];
    out.push({
      id: 'w' + (i + 1),
      word: base[0] + (i >= WORDS.length ? '_' + Math.floor(i / WORDS.length) : ''),
      reading: base[1], meaning: base[2],
      correct: Math.floor(r() * 12), wrong: Math.floor(r() * 6),
      speed: 1.5 + r() * 6, isNew: r() < 0.14,
      jlpt: JLPT[Math.floor(r() * JLPT.length)],
      pos: POS[Math.floor(r() * POS.length)],
      note: '',
    });
  }
  return out;
})();

const COLS = [
  { key: 'word',    label: 'Từ',       type: 'text',   align: 'left'  },
  { key: 'reading', label: 'Phiên âm', type: 'text',   align: 'left'  },
  { key: 'meaning', label: 'Nghĩa',    type: 'text',   align: 'left'  },
  { key: 'correct', label: 'Đúng',     type: 'number', align: 'right' },
  { key: 'wrong',   label: 'Sai',      type: 'number', align: 'right' },
  { key: 'total',   label: 'Tổng',     type: 'number', align: 'right' },
  { key: 'speed',   label: 'Tốc độ',   type: 'speed',  align: 'right' },
];
const SPEED_BUCKETS = [
  { key: 'fast',   label: 'Nhanh (<3s)' },
  { key: 'medium', label: 'Vừa (3-5s)' },
  { key: 'slow',   label: 'Chậm (>5s)' },
];

const STATE = {
  sort: { key: null, dir: null },
  filters: {},
  pending: null,
  popoverCol: null,
  search: '',
  adv: { answer: 'all', speed: 'all', minAttempts: 0 },
  page: 1,
  pageSize: 20,
};

function speedBucket(v) { return v < 3 ? 'fast' : v <= 5 ? 'medium' : 'slow'; }
function rowTotal(r) { return r.correct + r.wrong; }
function rowValue(r, key) { return key === 'total' ? rowTotal(r) : r[key]; }
function distinctValues(key) {
  if (key === 'speed') return SPEED_BUCKETS.map((b) => b.key);
  if (key === 'total') {
    const set = new Set(); DATA.forEach((r) => set.add(rowTotal(r)));
    return Array.from(set).sort((a, b) => a - b);
  }
  const set = new Set(); DATA.forEach((r) => set.add(r[key]));
  return Array.from(set).sort((a, b) =>
    typeof a === 'number' ? a - b : String(a).localeCompare(String(b)));
}
function valueLabel(key, v) {
  if (key === 'speed') return SPEED_BUCKETS.find((b) => b.key === v)?.label || v;
  return String(v);
}
function rowMatchesValue(r, key, v) {
  if (key === 'speed') return speedBucket(r.speed) === v;
  if (key === 'total') return rowTotal(r) === Number(v);
  return r[key] === v;
}

function getFilteredRows() {
  return DATA.filter((r) => {
    if (STATE.search) {
      const q = STATE.search.toLowerCase();
      if (!r.word.toLowerCase().includes(q) &&
          !r.reading.toLowerCase().includes(q) &&
          !r.meaning.toLowerCase().includes(q)) return false;
    }
    const a = STATE.adv.answer;
    if (a === 'right' && r.correct === 0) return false;
    if (a === 'wrong' && r.wrong === 0) return false;
    if (a === 'onlywrong' && (r.correct > 0 || r.wrong === 0)) return false;
    if (STATE.adv.speed !== 'all' && speedBucket(r.speed) !== STATE.adv.speed) return false;
    if (STATE.adv.minAttempts > 0 && rowTotal(r) < STATE.adv.minAttempts) return false;
    for (const k of Object.keys(STATE.filters)) {
      const set = STATE.filters[k];
      if (!set || set.size === 0) continue;
      let ok = false;
      for (const v of set) { if (rowMatchesValue(r, k, v)) { ok = true; break; } }
      if (!ok) return false;
    }
    return true;
  }).sort((a, b) => {
    if (!STATE.sort.key) return 0;
    const va = rowValue(a, STATE.sort.key), vb = rowValue(b, STATE.sort.key);
    let cmp = typeof va === 'number' ? va - vb : String(va).localeCompare(String(vb));
    return STATE.sort.dir === 'desc' ? -cmp : cmp;
  });
}

function activeFilterCount() {
  let n = 0;
  for (const k of Object.keys(STATE.filters))
    if (STATE.filters[k] && STATE.filters[k].size > 0) n++;
  if (STATE.adv.answer !== 'all') n++;
  if (STATE.adv.speed !== 'all') n++;
  if (STATE.adv.minAttempts > 0) n++;
  if (STATE.search) n++;
  if (STATE.sort.key) n++;
  return n;
}

function renderHead() {
  const tr = document.getElementById('thRow');
  tr.innerHTML = COLS.map((c) => {
    const sortedClass = STATE.sort.key === c.key ? 'sorted' : '';
    const arrow = STATE.sort.key === c.key ? (STATE.sort.dir === 'asc' ? '↑' : '↓') : '';
    const filterClass = (STATE.filters[c.key] && STATE.filters[c.key].size > 0) ? 'has-filter' : '';
    const align = c.align === 'right' ? ' right' : '';
    return `<th>
      <div class="col-head${align}">
        <button class="col-name ${sortedClass}" data-col-name="${c.key}" type="button">
          <span>${c.label}</span><span class="sort-arrow">${arrow}</span>
        </button>
        <button class="col-fbtn ${filterClass}" data-col-filter="${c.key}" type="button" title="Lọc cột">
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
            <polygon points="22 3 2 3 10 12.5 10 19 14 21 14 12.5 22 3"></polygon>
          </svg>
        </button>
      </div>
    </th>`;
  }).join('');
}

function renderBody() {
  const tBody = document.getElementById('tBody');
  const all = getFilteredRows();
  const total = all.length;
  const pageCount = Math.max(1, Math.ceil(total / STATE.pageSize));
  if (STATE.page > pageCount) STATE.page = pageCount;
  const start = (STATE.page - 1) * STATE.pageSize;
  const end = Math.min(start + STATE.pageSize, total);
  const rows = all.slice(start, end);

  if (total === 0) {
    tBody.innerHTML = `<tr class="empty-row"><td colspan="${COLS.length}">Không có từ nào khớp bộ lọc.</td></tr>`;
  } else {
    tBody.innerHTML = rows.map((r) => {
      const newTag = r.isNew ? '<span class="tag-new">MỚI</span>' : '';
      const t = rowTotal(r);
      const bk = speedBucket(r.speed);
      return `<tr data-row-id="${r.id}">
        <td class="word">${r.word}${newTag}</td>
        <td class="reading">${r.reading}</td>
        <td class="meaning">${r.meaning}</td>
        <td class="ok right">${r.correct}</td>
        <td class="ng right">${r.wrong}</td>
        <td class="num right">${t}</td>
        <td class="right speed-${bk}">${r.speed.toFixed(1)}s</td>
      </tr>`;
    }).join('');
  }

  document.getElementById('totalLabel').textContent = total.toLocaleString();
  document.getElementById('grandTotalLabel').textContent = DATA.length.toLocaleString();
  document.getElementById('pgInfo').textContent = total === 0 ? '— / —' : `${start + 1}–${end} / ${total}`;
  renderPagination(total);
  renderChipStrip();
  padTableRows(rows.length);

  document.getElementById('resetAllBtn').disabled = activeFilterCount() === 0;
  const advN = (STATE.adv.answer !== 'all' ? 1 : 0) + (STATE.adv.speed !== 'all' ? 1 : 0) + (STATE.adv.minAttempts > 0 ? 1 : 0);
  const advBadge = document.getElementById('advFilterBadge');
  if (advN > 0) { advBadge.textContent = advN; advBadge.style.display = 'inline-flex'; }
  else { advBadge.style.display = 'none'; }
}

function padTableRows(actualRows) {
  const tbody = document.getElementById('tBody');
  if (!tbody) return;
  tbody.querySelectorAll('tr.pad-row').forEach((r) => r.remove());
  if (tbody.querySelector('tr.empty-row')) return;
  const padCount = Math.max(0, STATE.pageSize - actualRows);
  if (padCount === 0) return;
  const frag = document.createDocumentFragment();
  for (let i = 0; i < padCount; i++) {
    const tr = document.createElement('tr');
    tr.className = 'pad-row';
    tr.innerHTML = `<td colspan="${COLS.length}">&nbsp;</td>`;
    frag.appendChild(tr);
  }
  tbody.appendChild(frag);
}

function renderPagination(total) {
  document.getElementById('pgSizeGrp').innerHTML = [20, 50, 100].map((n) =>
    `<button data-size="${n}" class="${n === STATE.pageSize ? 'active' : ''}">${n}</button>`).join('');

  const pageCount = Math.max(1, Math.ceil(total / STATE.pageSize));
  const cur = STATE.page;
  const navWrap = document.getElementById('pgNav');
  let html = `<button data-pg="prev" ${cur === 1 ? 'disabled' : ''}>‹</button>`;
  const pages = [1];
  if (cur > 3) pages.push('...');
  for (let p = Math.max(2, cur - 1); p <= Math.min(pageCount - 1, cur + 1); p++) pages.push(p);
  if (cur < pageCount - 2) pages.push('...');
  if (pageCount > 1) pages.push(pageCount);
  const dedup = [];
  for (const p of pages) if (dedup[dedup.length - 1] !== p) dedup.push(p);
  for (const p of dedup) {
    if (p === '...') html += `<span class="ellipsis">…</span>`;
    else html += `<button data-pg="${p}" class="${p === cur ? 'active' : ''}">${p}</button>`;
  }
  html += `<button data-pg="next" ${cur === pageCount ? 'disabled' : ''}>›</button>`;
  navWrap.innerHTML = html;
}

function renderChipStrip() {
  const wrap = document.getElementById('chipStrip');
  wrap.innerHTML = '<span class="chip-strip-label">Bộ lọc đang dùng:</span>';
  const append = (cls, html, attr) => {
    const span = document.createElement('span');
    span.className = 'chip-pill ' + (cls || '');
    span.innerHTML = html + `<button class="x" ${attr}>✕</button>`;
    wrap.appendChild(span);
  };
  let any = false;
  if (STATE.search) { append('', `Tìm: "${STATE.search}"`, 'data-clear-search="1"'); any = true; }
  if (STATE.sort.key && STATE.sort.dir) {
    const col = COLS.find((c) => c.key === STATE.sort.key);
    append('sort', `Sort: ${col.label} ${STATE.sort.dir === 'asc' ? '↑' : '↓'}`, 'data-clear-sort="1"');
    any = true;
  }
  if (STATE.adv.answer !== 'all') {
    const map = { right: 'Có đúng', wrong: 'Có sai', onlywrong: 'Chỉ sai' };
    append('adv', `Đáp án: ${map[STATE.adv.answer]}`, 'data-clear-adv="answer"'); any = true;
  }
  if (STATE.adv.speed !== 'all') {
    const map = { fast: 'Nhanh', medium: 'Vừa', slow: 'Chậm' };
    append('adv', `Tốc độ: ${map[STATE.adv.speed]}`, 'data-clear-adv="speed"'); any = true;
  }
  if (STATE.adv.minAttempts > 0) {
    append('adv', `Min: ≥${STATE.adv.minAttempts}`, 'data-clear-adv="minAttempts"'); any = true;
  }
  for (const c of COLS) {
    const set = STATE.filters[c.key];
    if (!set || set.size === 0) continue;
    const display = Array.from(set).slice(0, 2).map((v) => valueLabel(c.key, v).split(' ')[0]).join(', ')
      + (set.size > 2 ? `…+${set.size - 2}` : '');
    append('', `${c.label}: ${display}`, `data-clear-col="${c.key}"`); any = true;
  }
  if (!any) {
    const e = document.createElement('span');
    e.className = 'chip-strip-empty'; e.textContent = 'Không có';
    wrap.appendChild(e);
  }
}

function renderMstripToday() {
  const wrap = document.getElementById('mstripToday');
  let correct = 0, wrong = 0, total = 0, newLearned = 0;
  DATA.forEach((r) => {
    correct += r.correct; wrong += r.wrong;
    total += r.correct + r.wrong;
    if (r.isNew) newLearned++;
  });
  const rate = total > 0 ? ((correct / total) * 100).toFixed(1) : '0';
  const items = [
    { l: 'Đã ôn',    v: DATA.length, h: 'Hôm nay',         c: 'var(--accent)' },
    { l: 'Mới học',  v: newLearned,  h: 'Đã đạt mức thuộc', c: 'var(--purple)' },
    { l: 'Phiên',    v: 5,           h: 'Lần học',         c: '#f59e0b' },
    { l: 'Đúng',     v: correct.toLocaleString(), h: `${total} câu`, c: '#22c55e' },
    { l: 'Sai',      v: wrong.toLocaleString(),   h: `${total} câu`, c: '#ef4444' },
    { l: 'Chính xác', v: rate, u: '%', h: 'Hôm nay', c: 'var(--accent-strong)' },
  ];
  wrap.innerHTML = items.map((it) => `
    <div class="mstrip-item">
      <span class="mstrip-label">${it.l}</span>
      <span class="mstrip-value" style="color:${it.c};">${it.v}${it.u ? `<span class="mstrip-unit">${it.u}</span>` : ''}</span>
      <span class="mstrip-hint">${it.h}</span>
    </div>`).join('');
}

/* ===== Sub-tab switching ===== */
function switchPane(pane) {
  document.querySelectorAll('.subtab').forEach((b) => b.classList.toggle('active', b.dataset.pane === pane));
  document.getElementById('paneToday').classList.toggle('active', pane === 'today');
  document.getElementById('paneActivity').classList.toggle('active', pane === 'activity');
  document.getElementById('todayCtrl').style.display = pane === 'today' ? 'flex' : 'none';
  document.getElementById('actCtrl').style.display = pane === 'activity' ? 'flex' : 'none';
  document.getElementById('barSub').textContent = pane === 'today'
    ? '07 thg 5, 2026 · Hôm nay'
    : '12 tháng qua · Tổng quan';
}
document.querySelector('.subtabs').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-pane]');
  if (btn) switchPane(btn.dataset.pane);
});

/* ===== Search ===== */
const searchInput = document.getElementById('searchInput');
let searchTimer = null;
searchInput.addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    STATE.search = e.target.value.trim();
    STATE.page = 1;
    renderHead(); renderBody();
  }, 150);
});

document.getElementById('resetAllBtn').addEventListener('click', () => {
  STATE.filters = {};
  STATE.sort = { key: null, dir: null };
  STATE.adv = { answer: 'all', speed: 'all', minAttempts: 0 };
  STATE.search = '';
  searchInput.value = '';
  STATE.page = 1;
  ['answer','speed'].forEach((k) => {
    document.querySelectorAll(`.adv-chip[data-adv^="${k}:"]`).forEach((c) => c.classList.remove('active'));
    document.querySelector(`.adv-chip[data-adv="${k}:all"]`).classList.add('active');
  });
  document.getElementById('advMinAttempts').value = 0;
  renderHead(); renderBody();
});

/* ===== Header click ===== */
document.getElementById('thRow').addEventListener('click', (e) => {
  const sortBtn = e.target.closest('button[data-col-name]');
  if (sortBtn) {
    const k = sortBtn.dataset.colName;
    if (STATE.sort.key === k) {
      if (STATE.sort.dir === 'asc') STATE.sort.dir = 'desc';
      else { STATE.sort.key = null; STATE.sort.dir = null; }
    } else { STATE.sort.key = k; STATE.sort.dir = 'asc'; }
    STATE.page = 1;
    renderHead(); renderBody();
    return;
  }
  const fbtn = e.target.closest('button[data-col-filter]');
  if (fbtn) openPopover(fbtn.dataset.colFilter, fbtn);
});

/* ===== Popover ===== */
const fpop = document.getElementById('fpop');
const fpopList = document.getElementById('fpopList');
const fpopSearch = document.getElementById('fpopSearch');
const sortAscBtn = document.getElementById('sortAscBtn');
const sortDescBtn = document.getElementById('sortDescBtn');
const sortAscLab = document.getElementById('sortAscLabel');
const sortDescLab = document.getElementById('sortDescLabel');

function openPopover(colKey, anchorEl) {
  const col = COLS.find((c) => c.key === colKey);
  STATE.popoverCol = colKey;
  STATE.pending = new Set(STATE.filters[colKey] || []);
  if (col.type === 'number') { sortAscLab.textContent = '0→9'; sortDescLab.textContent = '9→0'; }
  else if (col.type === 'speed') { sortAscLab.textContent = 'Chậm→Nhanh'; sortDescLab.textContent = 'Nhanh→Chậm'; }
  else { sortAscLab.textContent = 'A→Z'; sortDescLab.textContent = 'Z→A'; }
  sortAscBtn.classList.toggle('active', STATE.sort.key === colKey && STATE.sort.dir === 'asc');
  sortDescBtn.classList.toggle('active', STATE.sort.key === colKey && STATE.sort.dir === 'desc');
  fpopSearch.value = '';
  buildList(colKey, '');
  positionPopover(anchorEl);
  fpop.classList.add('open');
  setTimeout(() => fpopSearch.focus(), 30);
}
function closePopover() {
  fpop.classList.remove('open');
  STATE.popoverCol = null; STATE.pending = null;
}
function positionPopover(anchorEl) {
  const card = document.querySelector('.tbl-card');
  fpop.style.visibility = 'hidden';
  fpop.classList.add('open');
  const a = anchorEl.getBoundingClientRect();
  const c = card.getBoundingClientRect();
  let left = a.left - c.left;
  const popW = fpop.offsetWidth;
  if (left + popW > c.width - 6) left = c.width - popW - 6;
  if (left < 6) left = 6;
  fpop.style.left = left + 'px';
  fpop.style.top = (a.bottom - c.top + 4) + 'px';
  fpop.classList.remove('open');
  fpop.style.visibility = '';
}
function buildList(colKey, q) {
  const vals = distinctValues(colKey);
  const norm = (q || '').trim().toLowerCase();
  const html = vals
    .filter((v) => !norm || valueLabel(colKey, v).toLowerCase().includes(norm))
    .map((v) => {
      const checked = STATE.pending && STATE.pending.has(String(v)) ? 'checked' : '';
      return `<label class="fpop-item">
        <input type="checkbox" data-val="${v}" ${checked} />
        <span>${valueLabel(colKey, v)}</span>
      </label>`;
    }).join('');
  fpopList.innerHTML = html || '<div style="padding:20px 12px;text-align:center;color:var(--text-mute);font-size:12px;">Không có giá trị</div>';
  updateSelCount();
}
function updateSelCount() {
  document.getElementById('fpopSelCount').textContent = STATE.pending ? STATE.pending.size : 0;
}
fpopSearch.addEventListener('input', (e) => buildList(STATE.popoverCol, e.target.value));
fpopList.addEventListener('change', (e) => {
  if (!e.target.matches('input[type="checkbox"]')) return;
  if (!STATE.pending) return;
  const v = e.target.dataset.val;
  if (e.target.checked) STATE.pending.add(v);
  else STATE.pending.delete(v);
  updateSelCount();
});
document.getElementById('selectAllBtn').addEventListener('click', () => {
  if (!STATE.pending) return;
  fpopList.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
    cb.checked = true; STATE.pending.add(cb.dataset.val);
  });
  updateSelCount();
});
document.getElementById('clearSelBtn').addEventListener('click', () => {
  if (!STATE.pending) return;
  fpopList.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
    cb.checked = false; STATE.pending.delete(cb.dataset.val);
  });
  updateSelCount();
});
sortAscBtn.addEventListener('click', () => {
  if (!STATE.popoverCol) return;
  STATE.sort = { key: STATE.popoverCol, dir: 'asc' };
  STATE.page = 1; renderHead(); renderBody(); closePopover();
});
sortDescBtn.addEventListener('click', () => {
  if (!STATE.popoverCol) return;
  STATE.sort = { key: STATE.popoverCol, dir: 'desc' };
  STATE.page = 1; renderHead(); renderBody(); closePopover();
});
document.getElementById('clearColBtn').addEventListener('click', () => {
  if (!STATE.popoverCol) return;
  delete STATE.filters[STATE.popoverCol];
  STATE.page = 1; renderHead(); renderBody(); closePopover();
});
document.getElementById('applyBtn').addEventListener('click', () => {
  if (!STATE.popoverCol) return;
  if (STATE.pending && STATE.pending.size > 0) STATE.filters[STATE.popoverCol] = new Set(STATE.pending);
  else delete STATE.filters[STATE.popoverCol];
  STATE.page = 1; renderHead(); renderBody(); closePopover();
});
document.addEventListener('click', (e) => {
  if (!fpop.classList.contains('open')) return;
  if (fpop.contains(e.target)) return;
  if (e.target.closest('button[data-col-filter]')) return;
  closePopover();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (fpop.classList.contains('open')) closePopover();
    else if (document.getElementById('advModal').classList.contains('open')) closeAdv();
    else if (document.getElementById('drawer').classList.contains('show')) closeDrawer();
  }
});

/* ===== Chip strip ===== */
document.getElementById('chipStrip').addEventListener('click', (e) => {
  if (e.target.dataset.clearSearch) { STATE.search = ''; searchInput.value = ''; }
  else if (e.target.dataset.clearSort) { STATE.sort = { key: null, dir: null }; }
  else if (e.target.dataset.clearAdv) {
    const k = e.target.dataset.clearAdv;
    if (k === 'minAttempts') { STATE.adv.minAttempts = 0; document.getElementById('advMinAttempts').value = 0; }
    else {
      STATE.adv[k] = 'all';
      document.querySelectorAll(`.adv-chip[data-adv^="${k}:"]`).forEach((c) => c.classList.remove('active'));
      document.querySelector(`.adv-chip[data-adv="${k}:all"]`).classList.add('active');
    }
  } else if (e.target.dataset.clearCol) {
    delete STATE.filters[e.target.dataset.clearCol];
  } else return;
  STATE.page = 1; renderHead(); renderBody();
});

/* ===== Pagination ===== */
document.getElementById('pgSizeGrp').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-size]');
  if (!btn) return;
  STATE.pageSize = Number(btn.dataset.size);
  STATE.page = 1;
  renderBody();
});
document.getElementById('pgNav').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-pg]');
  if (!btn) return;
  const total = getFilteredRows().length;
  const pageCount = Math.max(1, Math.ceil(total / STATE.pageSize));
  if (btn.dataset.pg === 'prev') STATE.page = Math.max(1, STATE.page - 1);
  else if (btn.dataset.pg === 'next') STATE.page = Math.min(pageCount, STATE.page + 1);
  else STATE.page = Number(btn.dataset.pg);
  renderBody();
  document.getElementById('tblScroll').scrollTo({ top: 0 });
});

/* ===== Adv modal ===== */
const advModal = document.getElementById('advModal');
function openAdv() { advModal.classList.add('open'); }
function closeAdv() { advModal.classList.remove('open'); }
document.getElementById('advFilterBtn').addEventListener('click', openAdv);
document.getElementById('advCloseBtn').addEventListener('click', closeAdv);
advModal.addEventListener('click', (e) => { if (e.target === advModal) closeAdv(); });
advModal.addEventListener('click', (e) => {
  const chip = e.target.closest('.adv-chip[data-adv]');
  if (!chip) return;
  const [k, v] = chip.dataset.adv.split(':');
  document.querySelectorAll(`.adv-chip[data-adv^="${k}:"]`).forEach((c) => c.classList.remove('active'));
  chip.classList.add('active');
  STATE.adv[k] = v;
});
document.getElementById('advMinAttempts').addEventListener('input', (e) => {
  STATE.adv.minAttempts = Math.max(0, Math.min(50, Number(e.target.value) || 0));
});
document.getElementById('advClearBtn').addEventListener('click', () => {
  STATE.adv = { answer: 'all', speed: 'all', minAttempts: 0 };
  ['answer','speed'].forEach((k) => {
    document.querySelectorAll(`.adv-chip[data-adv^="${k}:"]`).forEach((c) => c.classList.remove('active'));
    document.querySelector(`.adv-chip[data-adv="${k}:all"]`).classList.add('active');
  });
  document.getElementById('advMinAttempts').value = 0;
  STATE.page = 1; renderBody();
});
document.getElementById('advApplyBtn').addEventListener('click', () => {
  STATE.page = 1; renderBody(); closeAdv();
});

/* ===== Drawer ===== */
const drawer = document.getElementById('drawer');
const drawerBd = document.getElementById('drawerBd');
let editingId = null;

function openDrawer(rowId) {
  const r = DATA.find((x) => x.id === rowId);
  if (!r) return;
  editingId = rowId;
  document.getElementById('drTitle').textContent = `Chỉnh sửa: ${r.word}`;
  document.getElementById('drSub').textContent = `${r.reading} · ${r.meaning}`;
  document.getElementById('drStatOk').textContent = r.correct;
  document.getElementById('drStatNg').textContent = r.wrong;
  document.getElementById('drStatSpd').textContent = r.speed.toFixed(1) + 's';
  document.getElementById('drWord').value = r.word;
  document.getElementById('drReading').value = r.reading;
  document.getElementById('drMeaning').value = r.meaning;
  document.getElementById('drNote').value = r.note || '';
  document.querySelectorAll('#drJlpt .field-chip').forEach((c) =>
    c.classList.toggle('active', c.dataset.v === r.jlpt));
  document.querySelectorAll('#drPos .field-chip').forEach((c) =>
    c.classList.toggle('active', c.dataset.v === r.pos));
  drawer.classList.add('show');
  drawerBd.classList.add('show');
}
function closeDrawer() {
  drawer.classList.remove('show');
  drawerBd.classList.remove('show');
  editingId = null;
}
document.getElementById('drCloseBtn').addEventListener('click', closeDrawer);
document.getElementById('drCancelBtn').addEventListener('click', closeDrawer);
drawerBd.addEventListener('click', closeDrawer);
document.getElementById('drSaveBtn').addEventListener('click', () => {
  if (!editingId) return;
  const r = DATA.find((x) => x.id === editingId);
  if (!r) return;
  r.word = document.getElementById('drWord').value;
  r.reading = document.getElementById('drReading').value;
  r.meaning = document.getElementById('drMeaning').value;
  r.note = document.getElementById('drNote').value;
  const j = document.querySelector('#drJlpt .field-chip.active');
  if (j) r.jlpt = j.dataset.v;
  const p = document.querySelector('#drPos .field-chip.active');
  if (p) r.pos = p.dataset.v;
  renderHead(); renderBody();
  closeDrawer();
});
document.querySelectorAll('#drJlpt, #drPos').forEach((wrap) => {
  wrap.addEventListener('click', (e) => {
    const chip = e.target.closest('.field-chip');
    if (!chip) return;
    wrap.querySelectorAll('.field-chip').forEach((c) => c.classList.remove('active'));
    chip.classList.add('active');
  });
});
document.getElementById('tBody').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-row-id]');
  if (tr) openDrawer(tr.dataset.rowId);
});

/* ===== Activity visuals ===== */
function renderHeatmap() {
  const svg = document.getElementById('heatSvg');
  if (!svg) return;
  const r = _rng(7);
  const cellW = 12, cellH = 12, gap = 2;
  const weeks = 52;
  const colors = ['#1e293b', '#075985', '#0369a1', '#0284c7', '#38bdf8'];
  let html = '';
  for (let w = 0; w < weeks; w++) {
    for (let d = 0; d < 7; d++) {
      const v = r();
      const idx = v < 0.55 ? 0 : v < 0.7 ? 1 : v < 0.85 ? 2 : v < 0.95 ? 3 : 4;
      const x = w * (cellW + gap) + 4;
      const y = d * (cellH + gap) + 4;
      html += `<rect x="${x}" y="${y}" width="${cellW}" height="${cellH}" rx="2.5" fill="${colors[idx]}" opacity="${0.5 + idx * 0.12}" />`;
    }
  }
  svg.innerHTML = html;
}

function renderCalendar() {
  const wrap = document.getElementById('calGrid');
  if (!wrap) return;
  const dows = ['CN','T2','T3','T4','T5','T6','T7'];
  let html = dows.map((d) => `<div class="cal-dow">${d}</div>`).join('');
  // May 2026 starts on Friday (day 5)
  for (let i = 0; i < 5; i++) html += `<div></div>`;
  const r = _rng(13);
  for (let d = 1; d <= 31; d++) {
    let cls = 'cal-day';
    if (d > 7) cls += ' future';
    else {
      if (r() > 0.3) cls += ' active';
      if (d === 7) cls += ' today';
    }
    html += `<div class="${cls}">${d}</div>`;
  }
  wrap.innerHTML = html;
}

function renderWeeklyChart() {
  const r = _rng(99);
  const data = [];
  for (let i = 0; i < 12; i++) {
    let v = Math.floor(60 + r() * 240);
    if (i === 9) v = 380; // peak
    if (i === 4) v = 0;   // skipped week
    data.push(v);
  }
  const max = Math.max(...data, 100);
  const niceMax = Math.ceil(max / 50) * 50;
  // Y-axis
  const yWrap = document.getElementById('wchartY');
  const yTicks = [niceMax, Math.round(niceMax * 0.75), Math.round(niceMax * 0.5), Math.round(niceMax * 0.25), 0];
  yWrap.innerHTML = yTicks.map((v) => `<div>${v}</div>`).join('');

  const peakIdx = data.indexOf(Math.max(...data));
  const cols = document.getElementById('wchartCols');
  const today = new Date('2026-05-07');
  const weekStarts = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(d.getDate() - i * 7);
    weekStarts.push(d);
  }

  cols.innerHTML = data.map((v, i) => {
    const h = (v / niceMax) * 100;
    const cls = ['wchart-col'];
    if (i === peakIdx) cls.push('peak');
    if (v === 0) cls.push('zero');
    const peakBadge = i === peakIdx ? `<div class="wchart-peak-badge">PEAK</div>` : '';
    return `<div class="${cls.join(' ')}">
      ${peakBadge}
      <div class="wchart-value">${v} lượt</div>
      <div class="wchart-bar" style="height:${Math.max(h, 1)}%"></div>
    </div>`;
  }).join('');

  const xWrap = document.getElementById('wchartX');
  const monthNames = ['Th1','Th2','Th3','Th4','Th5','Th6','Th7','Th8','Th9','Th10','Th11','Th12'];
  let lastM = -1;
  xWrap.innerHTML = weekStarts.map((d) => {
    const day = d.getDate();
    const m = d.getMonth();
    const showM = m !== lastM;
    lastM = m;
    return `<div>${day}<div class="mlabel">${showM ? monthNames[m] : ''}</div></div>`;
  }).join('');

  // Stats
  const sum = data.reduce((a, b) => a + b, 0);
  const nonZero = data.filter((v) => v > 0);
  const avg = nonZero.length ? Math.round(sum / nonZero.length) : 0;
  document.getElementById('wkAvg').textContent = avg.toLocaleString();
  document.getElementById('wkPeak').textContent = Math.max(...data).toLocaleString();
}

/* ===== Init ===== */
renderMstripToday();
renderHead();
renderBody();
renderHeatmap();
renderCalendar();
renderWeeklyChart();
