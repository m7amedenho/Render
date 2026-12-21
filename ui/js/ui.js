// أدوات الواجهة: عناصر، رسائل، نوافذ، حقول، جداول، تنسيق أرقام.
import { lookups } from './api.js';
import { iconize, iconizeHtml, EMOJI_RE } from './icons.js';
export { icon } from './icons.js';
export const setIcons = (s) => iconize(String(s)) || document.createTextNode(String(s));

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = iconizeHtml(v);
    else if (k === 'value') el.value = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    if (kid instanceof Node) { el.append(kid); continue; }
    const s = String(kid);
    el.append(tag === 'option' || tag === 'title' ? s.replace(EMOJI_RE, '') : (iconize(s) || document.createTextNode(s)));
  }
  return el;
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function fmt(n, d = 2) {
  const x = Number(n);
  if (!isFinite(x)) return '0.00';
  return x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}
export function fmtQ(n) {
  const x = Number(n) || 0;
  return x.toLocaleString('en-US', { maximumFractionDigits: 3 });
}
export function fmtPct(n) { return `${fmt(n, 2)}%`; }
export function num(v) {
  if (typeof v === 'number') return v;
  if (v === null || v === undefined) return 0;
  const s = String(v).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[٫]/g, '.').replace(/[,٬\s%]/g, '');
  const x = parseFloat(s);
  return isFinite(x) ? x : 0;
}
export const today = () => new Date().toLocaleDateString('en-CA');
export function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x.toLocaleDateString('en-CA'); }
export function monthStart(d = new Date()) { return new Date(d.getFullYear(), d.getMonth(), 1).toLocaleDateString('en-CA'); }
export function yearStart(d = new Date()) { return `${d.getFullYear()}-01-01`; }

export function toast(msg, kind = '') {
  const t = h('div', { class: `toast ${kind}` }, msg);
  document.getElementById('toast-root').append(t);
  setTimeout(() => t.remove(), kind === 'bad' ? 6000 : 3200);
}
export const ok = (m) => toast(m, 'ok');
export const bad = (e) => toast(e?.message || String(e), 'bad');

// نافذة منبثقة
export function modal({ title, body, foot, size = '', onClose } = {}) {
  const root = document.getElementById('modal-root');
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); onClose && onClose(); };
  const onKey = (e) => { if (e.key === 'Escape' && root.lastElementChild === back) { e.stopPropagation(); close(); } };
  const m = h('div', { class: `modal ${size}` },
    h('div', { class: 'modal-head' }, h('h3', {}, title || ''), h('button', { class: 'x', onclick: close, title: 'إغلاق (Esc)' }, '×')),
    h('div', { class: 'modal-body' }, body || ''),
    foot ? h('div', { class: 'modal-foot' }, foot) : null);
  const back = h('div', { class: 'modal-back', onmousedown: (e) => { if (e.target === back) close(); } }, m);
  root.append(back);
  document.addEventListener('keydown', onKey);
  setTimeout(() => { const f = m.querySelector('input:not([readonly]),select,textarea'); f && f.focus(); }, 30);
  return { close, el: m };
}

export function confirmBox(message, { okText = 'تأكيد', danger = false, title = 'تأكيد' } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } md.close(); };
    const md = modal({
      title,
      body: h('div', { style: { lineHeight: '1.9', fontSize: '15px', whiteSpace: 'pre-wrap' } }, message),
      foot: [
        h('button', { class: `btn ${danger ? 'danger' : 'primary'}`, onclick: () => finish(true) }, okText),
        h('button', { class: 'btn', onclick: () => finish(false) }, 'إلغاء'),
      ],
      onClose: () => { if (!done) { done = true; resolve(false); } },
    });
    setTimeout(() => md.el.querySelector('.modal-foot .btn')?.focus(), 40);
  });
}

export function promptBox(message, def = '', { title = 'إدخال', multiline = false } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const inp = multiline ? h('textarea', { class: 'inp', rows: 4 }) : h('input', { class: 'inp' });
    inp.value = def;
    const finish = (v) => { if (!done) { done = true; resolve(v); } md.close(); };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !multiline) finish(inp.value); });
    const md = modal({
      title,
      body: h('div', { class: 'field' }, h('label', {}, message), inp),
      foot: [h('button', { class: 'btn primary', onclick: () => finish(inp.value) }, 'موافق'), h('button', { class: 'btn', onclick: () => finish(null) }, 'إلغاء')],
      onClose: () => { if (!done) { done = true; resolve(null); } },
    });
  });
}

// ───────── Combobox بحث واختيار ─────────
let openList = null;
document.addEventListener('mousedown', (e) => {
  if (openList && !openList.contains(e.target) && !openList._owner.contains(e.target)) { openList.remove(); openList = null; }
});
window.addEventListener('resize', () => { if (openList) { openList.remove(); openList = null; } });

/**
 * options: [{value, label, code, sub}] أو دالة async ترجعها.
 */
export function combo({ value = null, options = [], placeholder = 'اختار...', onChange, onAdd, addLabel, allowClear = true, disabled = false, inputClass = '' }) {
  let opts = Array.isArray(options) ? options : [];
  let current = value;
  const input = h('input', { placeholder, class: inputClass, autocomplete: 'off', disabled });
  const wrap = h('div', { class: 'combo' }, input, h('span', { class: 'arrow' }, '▼'));
  const clearBtn = h('span', { class: 'clear', title: 'مسح', onmousedown: (e) => { e.preventDefault(); set(null, true); } }, '×');
  if (allowClear && !disabled) wrap.append(clearBtn);
  let active = 0, shown = [];

  async function load() {
    if (typeof options === 'function') opts = await options();
    syncLabel();
  }
  function labelOf(v) {
    const o = opts.find((x) => String(x.value) === String(v));
    return o ? o.label : '';
  }
  function syncLabel() {
    input.value = current === null || current === undefined || current === '' ? '' : labelOf(current);
    clearBtn.style.display = input.value ? '' : 'none';
  }
  function set(v, fire) {
    current = v === '' ? null : v;
    syncLabel();
    if (fire && onChange) onChange(current, opts.find((x) => String(x.value) === String(current)));
  }
  function render(filter) {
    if (openList) openList.remove();
    const q = (filter || '').trim().toLowerCase();
    shown = opts.filter((o) => !q || `${o.label} ${o.code || ''} ${o.sub || ''}`.toLowerCase().includes(q)).slice(0, 200);
    active = 0;
    const list = h('div', { class: 'combo-list' });
    list._owner = wrap;
    shown.forEach((o, i) => list.append(h('div', {
      class: `opt ${i === 0 ? 'active' : ''}`,
      onmousedown: (e) => { e.preventDefault(); pick(i); },
    }, h('span', {}, o.label), o.code ? h('span', { class: 'c' }, o.code) : null)));
    if (!shown.length) list.append(h('div', { class: 'empty' }, 'مفيش نتايج'));
    if (onAdd) list.append(h('div', { class: 'opt add', onmousedown: async (e) => { e.preventDefault(); close(); const nv = await onAdd(input.value); if (nv) { await load(); set(nv.value ?? nv, true); } } }, `+ ${addLabel || 'إضافة جديد'}${q ? `: ${filter}` : ''}`));
    const r = input.getBoundingClientRect();
    Object.assign(list.style, { top: `${r.bottom + 2}px`, right: `${window.innerWidth - r.right}px`, width: `${Math.max(r.width, 260)}px` });
    if (r.bottom + 300 > window.innerHeight) { list.style.top = ''; list.style.bottom = `${window.innerHeight - r.top + 2}px`; }
    document.body.append(list);
    openList = list;
  }
  function close() { if (openList) { openList.remove(); openList = null; } }
  function pick(i) { const o = shown[i]; if (o) set(o.value, true); close(); }
  input.addEventListener('focus', () => { input.select(); render(''); });
  input.addEventListener('input', () => render(input.value));
  input.addEventListener('blur', () => setTimeout(() => { close(); syncLabel(); }, 120));
  input.addEventListener('keydown', (e) => {
    if (!openList) { if (e.key === 'ArrowDown') render(''); return; }
    const items = openList.querySelectorAll('.opt:not(.add)');
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(active + 1, items.length - 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(active - 1, 0); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(active); return; }
    else if (e.key === 'Escape') { close(); return; }
    else return;
    items.forEach((x, i) => x.classList.toggle('active', i === active));
    items[active]?.scrollIntoView({ block: 'nearest' });
  });
  load();
  return { el: wrap, input, get: () => current, set: (v) => set(v, false), reload: load, focus: () => input.focus() };
}

// خيارات مرجعية من الكاش
export async function refOptions(entity, filter) {
  let rows = await lookups.get(entity);
  if (filter) rows = rows.filter(filter);
  return rows.map((r) => ({
    value: r.id,
    label: r.name || r.title || r.number || r.username || `#${r.id}`,
    code: r.code || (r.number && r.version ? `v${r.version}` : ''),
    row: r,
  }));
}

// ───────── بناء الحقول ─────────
/**
 * def: {key,label,type,options,ref,refFilter,required,span,help,readonly,placeholder,suggest,min,step}
 * type: text|number|money|percent|date|time|select|ref|textarea|check|email|tel|qty
 */
export function field(def, value, onChange) {
  const wrap = h('div', { class: `field ${def.span === 2 ? 'span-2' : def.span === 'all' ? 'span-all' : ''}` });
  const label = h('label', {}, def.label, def.required ? h('span', { class: 'req' }, '*') : null);
  let ctl, get, set;
  const fire = () => onChange && onChange(def.key, get());
  const t = def.type || 'text';
  if (t === 'check') {
    const cb = h('input', { type: 'checkbox' });
    cb.checked = Number(value) === 1 || value === true;
    cb.disabled = !!def.readonly;
    cb.addEventListener('change', fire);
    ctl = h('label', { class: 'check' }, cb, def.checkLabel || def.label);
    wrap.append(h('label', {}, '\u00a0'), ctl);
    get = () => (cb.checked ? 1 : 0);
    set = (v) => { cb.checked = Number(v) === 1 || v === true; };
  } else if (t === 'select') {
    const sel = h('select', { disabled: def.readonly });
    if (!def.noEmpty) sel.append(h('option', { value: '' }, '—'));
    for (const [v, l] of def.options || []) sel.append(h('option', { value: v }, l));
    sel.value = value ?? (def.noEmpty ? def.options?.[0]?.[0] : '');
    sel.addEventListener('change', fire);
    ctl = sel;
    get = () => sel.value;
    set = (v) => { sel.value = v ?? ''; };
    wrap.append(label, ctl);
  } else if (t === 'ref') {
    const c = combo({
      value,
      options: () => refOptions(def.ref, def.refFilter),
      placeholder: def.placeholder || 'ابحث واختار...',
      onChange: fire,
      disabled: def.readonly,
      onAdd: def.onAdd,
      addLabel: def.addLabel,
    });
    ctl = c.el;
    get = () => c.get();
    set = (v) => c.set(v);
    wrap.append(label, ctl);
    wrap._combo = c;
  } else if (t === 'textarea') {
    const ta = h('textarea', { rows: def.rows || 3, readonly: def.readonly, placeholder: def.placeholder || '' });
    ta.value = value ?? '';
    ta.addEventListener('input', fire);
    ctl = ta;
    get = () => ta.value;
    set = (v) => { ta.value = v ?? ''; };
    wrap.append(label, ctl);
  } else {
    const numeric = ['number', 'money', 'percent', 'qty'].includes(t);
    const inp = h('input', {
      type: t === 'date' ? 'date' : t === 'time' ? 'time' : t === 'email' ? 'email' : 'text',
      inputmode: numeric ? 'decimal' : undefined,
      class: numeric ? 'num-input' : '',
      readonly: def.readonly,
      placeholder: def.placeholder || (t === 'percent' ? '0 %' : numeric ? '0.00' : ''),
      list: def.suggest ? `dl-${def.key}` : undefined,
    });
    inp.value = value ?? '';
    if (numeric && value !== null && value !== undefined && value !== '') inp.value = String(value);
    inp.addEventListener('input', fire);
    if (numeric) inp.addEventListener('blur', () => { if (inp.value.trim() !== '') { const x = num(inp.value); inp.value = String(x); fire(); } });
    ctl = inp;
    get = () => (numeric ? (inp.value.trim() === '' ? (def.nullable ? null : 0) : num(inp.value)) : inp.value);
    set = (v) => { inp.value = v ?? ''; };
    wrap.append(label, ctl);
    if (def.suggest) {
      const dl = h('datalist', { id: `dl-${def.key}` });
      Promise.resolve(typeof def.suggest === 'function' ? def.suggest() : def.suggest).then((arr) => (arr || []).forEach((s) => dl.append(h('option', { value: s }))));
      wrap.append(dl);
    }
  }
  const errEl = h('div', { class: 'err' });
  if (def.help) wrap.append(h('div', { class: 'help' }, def.help));
  wrap.append(errEl);
  const validate = () => {
    const v = get();
    let msg = '';
    if (def.required && (v === null || v === undefined || String(v).trim() === '')) msg = 'الحقل ده مطلوب';
    if (!msg && def.type === 'percent' && (v < 0 || v > 100)) msg = 'النسبة لازم تكون بين 0 و 100';
    if (!msg && def.min !== undefined && v !== null && v < def.min) msg = `أقل قيمة ${def.min}`;
    wrap.classList.toggle('invalid', !!msg);
    errEl.textContent = msg;
    return !msg;
  };
  return { el: wrap, get, set, validate, def };
}

// نموذج كامل من تعريفات الحقول
export function form(defs, rec = {}, onChange) {
  const grid = h('div', { class: 'form-grid' });
  const fields = {};
  for (const d of defs) {
    if (d.section) { grid.append(h('h4', { class: 'span-all', style: { margin: '8px 0 -4px', color: 'var(--navy)', borderBottom: '1px solid var(--line)', paddingBottom: '6px' } }, d.section)); continue; }
    const f = field(d, rec[d.key] ?? d.default ?? (d.type === 'check' ? 0 : ''), (k, v) => { onChange && onChange(k, v, fields); });
    fields[d.key] = f;
    grid.append(f.el);
  }
  return {
    el: grid,
    fields,
    values() { const o = {}; for (const [k, f] of Object.entries(fields)) o[k] = f.get(); return o; },
    set(values) { for (const [k, v] of Object.entries(values || {})) fields[k]?.set(v); },
    validate() { let okAll = true; let first = null; for (const f of Object.values(fields)) { if (!f.validate()) { okAll = false; first = first || f; } } if (first) first.el.querySelector('input,select,textarea')?.focus(); return okAll; },
  };
}

// ───────── جدول عرض ─────────
/** cols: [{key,label,type:'money'|'num'|'qty'|'pct'|'date'|'pill'|'text', render(row), sum:true, cls}] */
export function table(cols, rows, { onRow, empty = 'مفيش بيانات لسه', footer = true, sortable = true } = {}) {
  let data = rows.slice();
  let sortKey = null, dir = 1;
  const wrap = h('div', { class: 'table-wrap' });
  function cell(c, r) {
    if (c.render) return c.render(r);
    const v = r[c.key];
    switch (c.type) {
      case 'money': return fmt(v);
      case 'num': return fmt(v);
      case 'qty': return fmtQ(v);
      case 'pct': return fmtPct(v);
      case 'pill': return h('span', { class: `pill ${v || ''}` }, (c.map && c.map[v]) || v || '');
      case 'map': return (c.map && c.map[v]) || v || '';
      case 'bool': return Number(v) === 1 ? '✓' : '—';
      default: return v ?? '';
    }
  }
  const isNum = (c) => ['money', 'num', 'qty', 'pct'].includes(c.type);
  function draw() {
    wrap.innerHTML = '';
    if (!data.length) { wrap.append(h('div', { class: 'empty-state' }, h('div', { class: 'big' }, '📭'), empty)); return; }
    const thead = h('thead', {}, h('tr', {}, cols.map((c) => h('th', {
      class: `${isNum(c) ? 'n' : ''} ${sortable ? 'sortable' : ''}`,
      onclick: sortable ? () => { dir = sortKey === c.key ? -dir : 1; sortKey = c.key; data.sort((a, b) => { const x = a[c.key], y = b[c.key]; if (typeof x === 'number' || typeof y === 'number') return ((x || 0) - (y || 0)) * dir; return String(x ?? '').localeCompare(String(y ?? ''), 'ar') * dir; }); draw(); } : undefined,
    }, c.label, sortKey === c.key ? (dir > 0 ? ' ▲' : ' ▼') : ''))));
    const tbody = h('tbody', {}, data.map((r) => {
      const tr = h('tr', { class: onRow ? 'click' : '' }, cols.map((c) => {
        const v = r[c.key];
        const cls = [isNum(c) ? 'n' : '', c.cls ? (typeof c.cls === 'function' ? c.cls(r) : c.cls) : '', c.signed && Number(v) < 0 ? 'neg' : ''].join(' ');
        return h('td', { class: cls }, cell(c, r));
      }));
      if (onRow) tr.addEventListener('click', (e) => { if (!e.target.closest('button')) onRow(r); });
      return tr;
    }));
    const t = h('table', { class: 'grid' }, thead, tbody);
    if (footer && cols.some((c) => c.sum)) {
      t.append(h('tfoot', {}, h('tr', {}, cols.map((c, i) => h('td', { class: isNum(c) ? 'n' : '' },
        c.sum ? fmt(data.reduce((s, r) => s + (Number(r[c.key]) || 0), 0)) : i === 0 ? `الإجمالي (${data.length})` : '')))));
    }
    wrap.append(t);
  }
  draw();
  wrap.setRows = (r) => { data = r.slice(); draw(); };
  return wrap;
}

// ───────── تراجع / إعادة ─────────
export class History {
  constructor(limit = 100) { this.stack = []; this.redoStack = []; this.limit = limit; this.timer = null; }
  reset(state) { this.stack = [JSON.stringify(state)]; this.redoStack = []; }
  push(state) {
    const s = JSON.stringify(state);
    if (this.stack[this.stack.length - 1] === s) return;
    this.stack.push(s);
    if (this.stack.length > this.limit) this.stack.shift();
    this.redoStack = [];
  }
  pushLater(getState, ms = 500) { clearTimeout(this.timer); this.timer = setTimeout(() => this.push(getState()), ms); }
  canUndo() { return this.stack.length > 1; }
  canRedo() { return this.redoStack.length > 0; }
  undo() { if (!this.canUndo()) return null; this.redoStack.push(this.stack.pop()); return JSON.parse(this.stack[this.stack.length - 1]); }
  redo() { if (!this.canRedo()) return null; const s = this.redoStack.pop(); this.stack.push(s); return JSON.parse(s); }
}

// ───────── تفقيط المبالغ بالعربي ─────────
const ones = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة', 'عشرة', 'أحد عشر', 'اثنا عشر', 'ثلاثة عشر', 'أربعة عشر', 'خمسة عشر', 'ستة عشر', 'سبعة عشر', 'ثمانية عشر', 'تسعة عشر'];
const tens = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
const hundreds = ['', 'مائة', 'مائتان', 'ثلاثمائة', 'أربعمائة', 'خمسمائة', 'ستمائة', 'سبعمائة', 'ثمانمائة', 'تسعمائة'];
function below1000(n) {
  const parts = [];
  const hu = Math.floor(n / 100), r = n % 100;
  if (hu) parts.push(hundreds[hu]);
  if (r) {
    if (r < 20) parts.push(ones[r]);
    else { const o = r % 10, t = Math.floor(r / 10); parts.push(o ? `${ones[o]} و${tens[t]}` : tens[t]); }
  }
  return parts.join(' و');
}
function scale(n, one, two, plural, single) {
  if (n === 0) return '';
  if (n === 1) return one;
  if (n === 2) return two;
  if (n >= 3 && n <= 10) return `${below1000(n)} ${plural}`;
  return `${below1000(n)} ${single}`;
}
export function amountWords(amount, currency = 'جنيه', sub = 'قرش') {
  const x = Math.round((Number(amount) || 0) * 100) / 100;
  let n = Math.floor(x);
  const piasters = Math.round((x - n) * 100);
  if (n === 0 && piasters === 0) return `صفر ${currency}`;
  const b = Math.floor(n / 1e9); n %= 1e9;
  const m = Math.floor(n / 1e6); n %= 1e6;
  const th = Math.floor(n / 1e3); n %= 1e3;
  const parts = [
    scale(b, 'مليار', 'ملياران', 'مليارات', 'مليار'),
    scale(m, 'مليون', 'مليونان', 'ملايين', 'مليون'),
    scale(th, 'ألف', 'ألفان', 'آلاف', 'ألف'),
    below1000(n),
  ].filter(Boolean);
  let s = parts.length ? `${parts.join(' و')} ${currency}` : '';
  if (piasters) s += `${s ? ' و' : ''}${below1000(piasters)} ${sub}`;
  return `فقط ${s} لا غير`;
}

export function downloadBlob(bytes, name, mime) {
  const blob = new Blob([new Uint8Array(bytes)], { type: mime || 'application/octet-stream' });
  return URL.createObjectURL(blob);
}
