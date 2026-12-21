// شاشات القوائم والنماذج العامة + Excel + المرفقات.
import { call, lookups, pickSave, chooseFile } from './api.js';
import { ctx } from './ctx.js';
import { h, setIcons, form, table, toast, ok, bad, confirmBox, modal, fmt, History, today, num, refOptions, field } from './ui.js';
import { ENTITIES, MAPS } from './defs.js';
import { reportHtml, preview, printNow, recordHtml } from './print.js';
import * as extras from './extras.js';

// ───────── Excel ─────────
export async function exportExcel(title, cols, rows) {
  const path = await pickSave(`${title}-${today()}.xlsx`, [{ name: 'Excel', extensions: ['xlsx'] }]);
  if (!path) return;
  const headers = cols.map((c) => c.label);
  const data = rows.map((r) => cols.map((c) => {
    const v = r[c.key];
    if ((c.type === 'map' || c.type === 'pill') && c.map) return c.map[v] || v || '';
    if (['money', 'num', 'qty', 'pct'].includes(c.type)) return Number(v) || 0;
    if (c.type === 'bool') return Number(v) === 1 ? 'نعم' : 'لا';
    return v ?? '';
  }));
  await call('excel_write', { path, title, headers, rows: data });
  ok(`اتحفظ الملف: ${path}`);
}

function importFields(entity) {
  const def = ENTITIES[entity];
  const base = def.fields.filter((f) => f.type !== 'ref' && f.key);
  return [...(def.importExtra || []), ...base];
}

export async function downloadTemplate(entity) {
  const def = ENTITIES[entity];
  const fields = importFields(entity);
  const path = await pickSave(`قالب-${def.title}.xlsx`, [{ name: 'Excel', extensions: ['xlsx'] }]);
  if (!path) return;
  await call('excel_write', { path, title: def.title, headers: fields.map((f) => f.label), rows: [] });
  ok('اتحفظ القالب. املاه وارجع استورده.');
}

const norm = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').replace(/[*:]/g, '').toLowerCase();

/** استيراد Excel: مطابقة الأعمدة بالاسم أو المفتاح بالظبط، ومعاينة قبل الحفظ. */
export async function importExcel(entity, after) {
  const def = ENTITIES[entity];
  const f = await chooseFile('.xlsx,.xls,.xlsm,.ods');
  if (!f) return;
  let data;
  try { data = await call('excel_read', { data: f.bytes }); } catch (e) { return bad(e); }
  const rows = data.rows || [];
  if (rows.length < 2) return bad('الملف فاضي أو مفيهوش غير صف العناوين');
  const fields = importFields(entity);
  const headers = rows[0].map((x) => norm(x));
  const map = fields.map((fd) => ({ fd, col: headers.findIndex((hh) => hh === norm(fd.label) || hh === norm(fd.key)) }));
  const matched = map.filter((m) => m.col >= 0);
  if (!matched.length) return bad('مفيش ولا عمود اسمه مطابق لحقول الشاشة. نزّل القالب واستخدم نفس العناوين.');
  const records = rows.slice(1).map((r) => {
    const o = {};
    for (const { fd, col } of matched) {
      let v = r[col];
      if (['money', 'number', 'qty', 'percent'].includes(fd.type)) v = num(v);
      else if (fd.type === 'check') v = ['1', 'نعم', 'true', 'yes', '✓'].includes(String(v ?? '').trim().toLowerCase()) ? 1 : (v === null || v === '' ? 1 : 0);
      else if (fd.type === 'select') { const opt = (fd.options || []).find(([k, l]) => String(k) === String(v) || l === v); v = opt ? opt[0] : (fd.default ?? null); }
      else v = v === null || v === undefined ? '' : String(v);
      o[fd.key] = v;
    }
    return o;
  }).filter((o) => Object.values(o).some((v) => v !== '' && v !== null && v !== 0));
  const missingReq = fields.filter((fd) => fd.required && !matched.some((m) => m.fd.key === fd.key));
  const md = modal({
    title: `استيراد ${def.title} من Excel`,
    size: 'wide',
    body: h('div', {},
      h('p', {}, `الملف: ${f.name} — عدد الصفوف: `, h('b', {}, records.length)),
      h('p', {}, 'الأعمدة المطابقة: ', matched.map((m) => h('span', { class: 'pill', style: { margin: '2px' } }, m.fd.label))),
      missingReq.length ? h('div', { class: 'calc-error' }, `أعمدة مطلوبة مش موجودة: ${missingReq.map((x) => x.label).join('، ')}`) : null,
      h('p', { class: 'muted small' }, 'لو الكود موجود قبل كده السجل هيتعدّل، لو جديد هيتضاف. الأعمدة اللي مش مطابقة هتتجاهل.'),
      table(matched.map((m) => ({ key: m.fd.key, label: m.fd.label })), records.slice(0, 50), { sortable: false, footer: false })),
    foot: [
      h('button', {
        class: 'btn primary', disabled: !!missingReq.length,
        onclick: async () => {
          try {
            const r = await call('db_import', { entity, rows: records });
            md.close();
            lookups.invalidate(entity);
            const msg = `تم: ${r.inserted} جديد، ${r.updated} تعديل${r.errors.length ? `، ${r.errors.length} خطأ` : ''}`;
            if (r.errors.length) modal({ title: 'نتيجة الاستيراد', body: h('div', {}, h('p', {}, msg), h('ul', {}, r.errors.slice(0, 100).map((e) => h('li', {}, e)))) });
            else ok(msg);
            after && after();
          } catch (e) { bad(e); }
        },
      }, `استيراد ${records.length} صف`),
      h('button', { class: 'btn', onclick: () => md.close() }, 'إلغاء'),
    ],
  });
}

// ───────── المرفقات (سكان) ─────────
export async function attachmentsPanel(entity, id) {
  const box = h('div', { class: 'att' });
  const card = h('div', { class: 'card' }, h('h3', {}, '📎 المرفقات والمستندات الممسوحة',
    h('button', { class: 'btn sm', style: { marginInlineStart: 'auto' }, onclick: () => addAttachment(entity, id, load) }, '+ إضافة ملف / سكان')), box);
  async function load() {
    box.innerHTML = '';
    const list = await call('attach_list', { entity, recordId: id });
    if (!list.length) box.append(h('div', { class: 'muted' }, 'مفيش مرفقات. اضغط "سكان" في الشريط فوق أو "إضافة ملف".'));
    for (const a of list) {
      const thumb = h('div', { style: { height: '100px', display: 'grid', placeItems: 'center', background: '#f3f5f8', borderRadius: '6px', fontSize: '34px' } }, a.mime?.includes('pdf') ? '📄' : '🖼️');
      if (a.mime?.startsWith('image/')) call('attach_get', { id: a.id }).then((x) => { const img = h('img', { src: URL.createObjectURL(new Blob([new Uint8Array(x.data)], { type: x.mime })) }); thumb.replaceWith(img); });
      box.append(h('div', { class: 'a' }, thumb, h('div', { class: 'nm', title: a.file_name }, a.file_name), h('div', { class: 'muted' }, `${fmt(a.size / 1024, 0)} KB`),
        h('div', { class: 'row' },
          h('button', { class: 'btn sm', onclick: () => openAttachment(a.id) }, 'فتح'),
          h('button', { class: 'btn sm', onclick: async () => { const p = await pickSave(a.file_name); if (p) { await call('attach_save_to', { id: a.id, path: p }); ok('اتحفظ'); } } }, 'حفظ'),
          h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmBox('تحذف المرفق ده؟', { danger: true, okText: 'حذف' })) { await call('attach_delete', { id: a.id }); load(); } } }, '×'))));
    }
  }
  if (id > 0) await load(); else box.append(h('div', { class: 'muted' }, 'احفظ السجل الأول عشان تقدر تضيف مرفقات.'));
  card.reload = load;
  return card;
}

export async function addAttachment(entity, id, after) {
  if (!id) return bad('احفظ السجل الأول وبعدين ضيف المرفقات');
  const f = await chooseFile('image/*,.pdf,.doc,.docx,.xls,.xlsx');
  if (!f) return;
  try {
    await call('attach_add', { entity, recordId: id, fileName: f.name, mime: f.type || 'application/octet-stream', data: f.bytes });
    ok('اتضاف المرفق');
    after && after();
  } catch (e) { bad(e); }
}

async function openAttachment(id) {
  const x = await call('attach_get', { id });
  const url = URL.createObjectURL(new Blob([new Uint8Array(x.data)], { type: x.mime }));
  const body = x.mime.startsWith('image/') ? h('img', { src: url, style: { maxWidth: '100%' } })
    : x.mime.includes('pdf') ? h('iframe', { src: url, style: { width: '100%', height: '75vh', border: 'none' } })
      : h('p', {}, 'الملف ده مينفعش يتعرض هنا، استخدم "حفظ" وافتحه من الجهاز.');
  modal({ title: x.file_name, size: 'wide', body });
}

// ───────── بناء الفلاتر ─────────
export function buildFilters(defs, dated, onChange) {
  const state = { search: '', filters: {}, date_from: '', date_to: '' };
  const bar = h('div', { class: 'filters' });
  let timer;
  const search = h('input', { class: 'inp', placeholder: '🔍 بحث بالاسم أو الكود أو الرقم...' });
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { state.search = search.value; onChange(state); }, 250); });
  bar.append(h('div', { class: 'field search' }, h('label', {}, 'بحث'), search));
  for (const d of defs || []) {
    const f = field({ ...d, required: false }, '', (k, v) => { state.filters[k] = v; onChange(state); });
    bar.append(f.el);
  }
  if (dated) {
    for (const [k, l] of [['date_from', 'من تاريخ'], ['date_to', 'إلى تاريخ']]) {
      const f = field({ key: k, label: l, type: 'date' }, '', (kk, v) => { state[kk] = v; onChange(state); });
      bar.append(f.el);
    }
  }
  bar.focusSearch = () => search.focus();
  return { el: bar, state };
}

// ───────── شاشة القائمة ─────────
export async function listPage(main, entity, opts = {}) {
  const def = ENTITIES[entity];
  const cols = def.cols.filter((c) => !c.costOnly || ctx.canSeeCost());
  let rows = [];
  const head = h('div', { class: 'page-head' },
    h('h2', {}, `${def.icon} ${opts.title || def.title}`),
    h('div', { class: 'actions' },
      def.importable ? h('button', { class: 'btn', onclick: () => importExcel(entity, load) }, '⬆ استيراد Excel') : null,
      def.importable ? h('button', { class: 'btn', onclick: () => downloadTemplate(entity) }, 'قالب Excel') : null,
      opts.extraActions || null,
      h('button', { class: 'btn primary', onclick: () => ctx.go(`#/${entity}/new`) }, `+ ${def.one} جديد`)));
  const meta = h('div', { class: 'list-meta' });
  const tbl = table(cols, [], { onRow: (r) => ctx.go(`#/${entity}/${r.id}`), empty: `مفيش ${def.title} لسه. اضغط "${def.one} جديد".` });
  const flt = buildFilters(def.filters, def.dated, (st) => load(st));
  if (def.formula) main.append(h('div', { class: 'formula', style: { marginBottom: '12px' } }, def.formula));
  main.append(head, opts.before || '', flt.el, meta, tbl);
  async function load(st = flt.state) {
    try {
      rows = await call('db_list', { entity, query: { ...st, ...(opts.query || {}) } });
      tbl.setRows(rows);
      meta.textContent = `${rows.length} سجل`;
    } catch (e) { bad(e); }
  }
  await load();
  setTimeout(() => flt.focusSearch(), 50);
  return {
    title: def.title,
    newItem: () => ctx.go(`#/${entity}/new`),
    print: () => preview(reportHtml(def.title, cols, rows)),
    view: () => preview(reportHtml(def.title, cols, rows)),
    exportExcel: () => exportExcel(def.title, cols, rows),
    focusSearch: () => flt.focusSearch(),
  };
}

// ───────── شاشة النموذج ─────────
export async function formPage(main, entity, id, opts = {}) {
  const def = ENTITIES[entity];
  let rec = {};
  if (id) {
    try { rec = await call('db_get', { entity, id }); } catch (e) { bad(e); ctx.go(`#/${entity}`); return null; }
  } else {
    for (const f of def.fields) if (f.default !== undefined) rec[f.key] = f.default;
    Object.assign(rec, opts.preset || {});
  }
  const readonly = def.readonlyWhen && def.readonlyWhen(rec);
  const fdefs = def.fields.filter((f) => !f.costOnly || ctx.canSeeCost()).map((f) => (readonly ? { ...f, readonly: true } : f));
  const hist = new History();
  let dirty = false;
  const titleEl = h('h2', {}, `${def.icon} ${id ? `${def.one}: ${rec.name || rec.title || rec.item_name || rec.number || ''}` : `${def.one} جديد`}`);
  const head = h('div', { class: 'page-head' },
    h('button', { class: 'btn', onclick: () => ctx.go(`#/${entity}`) }, '→ رجوع للقائمة'),
    titleEl,
    h('div', { class: 'actions' },
      !readonly ? h('button', { class: 'btn primary', onclick: () => save() }, '💾 حفظ') : null,
      !readonly ? h('button', { class: 'btn', onclick: () => save(true) }, 'حفظ وجديد') : null,
      id ? h('button', { class: 'btn danger', onclick: () => del() }, '🗑 حذف') : null));
  const applyShow = (vals) => { for (const f of fdefs) if (f.show && frm.fields[f.key]) frm.fields[f.key].el.classList.toggle('hidden', !f.show(vals)); };
  const frm = form(fdefs, rec, () => { dirty = true; const v = frm.values(); applyShow(v); hist.pushLater(() => frm.values()); ctx.refreshToolbar(); opts.onChange && opts.onChange(v, frm); });
  applyShow(rec);
  hist.reset(frm.values());
  const card = h('div', { class: 'card accent' }, readonly ? h('div', { class: 'calc-error' }, 'الحركة دي جاية من مستند (فاتورة)، عدّلها من المستند نفسه.') : null, frm.el);
  main.append(head, card);
  if (def.formula) card.append(h('div', { class: 'formula', style: { marginTop: '12px' } }, def.formula));

  const extraBox = h('div');
  main.append(extraBox);
  let att = null;
  async function renderExtras() {
    extraBox.innerHTML = '';
    if (extras[entity] && id) {
      try { await extras[entity](extraBox, rec, { reload: renderExtras }); } catch (e) { bad(e); }
    }
    att = await attachmentsPanel(entity, id || 0);
    extraBox.append(att);
  }
  await renderExtras();

  async function save(andNew = false) {
    if (readonly) return;
    if (!frm.validate()) return bad('فيه حقول مطلوبة فاضية أو قيم غلط');
    const values = frm.values();
    for (const f of fdefs) if (f.show && !f.show(values)) values[f.key] = null;
    try {
      const saved = await call('db_save', { entity, record: { ...values, id: id || 0 } });
      dirty = false;
      lookups.invalidate(entity);
      ok('اتحفظ ✓');
      if (andNew) { ctx.go(`#/${entity}/new?${Date.now()}`); return; }
      if (!id) { ctx.go(`#/${entity}/${saved.id}`); return; }
      rec = saved;
      titleEl.replaceChildren(setIcons(`${def.icon} ${def.one}: ${rec.name || rec.title || rec.item_name || ''}`));
      await renderExtras();
    } catch (e) { bad(e); }
  }
  async function del() {
    if (!(await confirmBox(`متأكد إنك عايز تحذف ${def.one} ده؟ مش هينفع ترجعه.`, { danger: true, okText: 'حذف نهائي' }))) return;
    try { await call('db_delete', { entity, id }); lookups.invalidate(entity); ok('اتحذف'); dirty = false; ctx.go(`#/${entity}`); } catch (e) { bad(e); }
  }
  const html = () => recordHtml(`${def.one}: ${rec.name || rec.title || ''}`, fdefs, { ...rec, ...frm.values() });
  return {
    title: def.one,
    save: readonly ? null : () => save(),
    view: () => preview(html()),
    print: () => printNow(html()),
    undo: () => { const s = hist.undo(); if (s) { frm.set(s); applyShow(s); } ctx.refreshToolbar(); },
    redo: () => { const s = hist.redo(); if (s) { frm.set(s); applyShow(s); } ctx.refreshToolbar(); },
    canUndo: () => hist.canUndo(),
    canRedo: () => hist.canRedo(),
    scan: () => addAttachment(entity, id, () => att && att.reload && att.reload()),
    newItem: () => ctx.go(`#/${entity}/new`),
    isDirty: () => dirty,
    form: frm,
  };
}

// نافذة إضافة سريعة (عميل أو مورد) من جوه المستند
export async function quickAdd(entity, name = '') {
  const def = ENTITIES[entity];
  const fdefs = def.fields.filter((f) => ['name', 'phone', 'contact_person', 'tax_no', 'address'].includes(f.key));
  return new Promise((resolve) => {
    const frm = form(fdefs, { name });
    let done = false;
    const md = modal({
      title: `${def.one} جديد`,
      body: frm.el,
      foot: [
        h('button', { class: 'btn primary', onclick: async () => {
          if (!frm.validate()) return;
          try { const r = await call('db_save', { entity, record: frm.values() }); lookups.invalidate(entity); done = true; md.close(); resolve({ value: r.id }); } catch (e) { bad(e); }
        } }, 'حفظ'),
        h('button', { class: 'btn', onclick: () => md.close() }, 'إلغاء')],
      onClose: () => { if (!done) resolve(null); },
    });
  });
}

export { refOptions, MAPS, toast };
