// شاشة المستندات: المقايسة/عرض السعر، طلب الأسعار، المبيعات، المشتريات، المستخلص.
import { call, lookups, chooseFile } from './api.js';
import { ctx } from './ctx.js';
import { h, setIcons, form, table, ok, bad, confirmBox, promptBox, modal, fmt, fmtQ, num, History, combo, refOptions } from './ui.js';
import { DOCS, UNITS } from './defs.js';
import { buildFilters, exportExcel, attachmentsPanel, addAttachment, quickAdd } from './crud.js';
import { docHtml, preview, printNow, reportHtml } from './print.js';

// ───────── قائمة المستندات ─────────
export async function docListPage(main, kind, opts = {}) {
  const def = DOCS[kind];
  const cols = def.cols.filter((c) => !c.costOnly || ctx.canSeeCost());
  let rows = [];
  const newBtn = kind === 'extract'
    ? h('button', { class: 'btn primary', onclick: () => pickProjectForExtract() }, '+ مستخلص جديد')
    : h('button', { class: 'btn primary', onclick: () => ctx.go(`#/${def.entity}/new`) }, `+ ${def.one} جديد`);
  const head = h('div', { class: 'page-head' }, h('h2', {}, `${def.icon} ${def.title}`), h('div', { class: 'actions' }, opts.extraActions || null, newBtn));
  const meta = h('div', { class: 'list-meta' });
  const tbl = table(cols, [], { onRow: (r) => ctx.go(`#/${def.entity}/${r.id}`), empty: `مفيش ${def.title} لسه.` });
  const flt = buildFilters(def.filters, true, (st) => load(st));
  main.append(head, opts.before || '', flt.el, meta, tbl);
  async function load(st = flt.state) {
    try { rows = await call('db_list', { entity: def.entity, query: st }); tbl.setRows(rows); meta.textContent = `${rows.length} مستند`; } catch (e) { bad(e); }
  }
  await load();
  setTimeout(() => flt.focusSearch(), 50);
  return {
    title: def.title,
    newItem: () => (kind === 'extract' ? pickProjectForExtract() : ctx.go(`#/${def.entity}/new`)),
    view: () => preview(reportHtml(def.title, cols, rows)),
    print: () => preview(reportHtml(def.title, cols, rows)),
    exportExcel: () => exportExcel(def.title, cols, rows),
    focusSearch: () => flt.focusSearch(),
  };
}

async function pickProjectForExtract() {
  const c = combo({ options: () => refOptions('projects'), placeholder: 'اختار المشروع...' });
  const md = modal({
    title: 'مستخلص جديد — اختار المشروع',
    body: h('div', { class: 'field' }, h('label', {}, 'المشروع (لازم يكون مربوط بعرض سعر تمت ترسيته)'), c.el),
    foot: [h('button', { class: 'btn primary', onclick: () => { if (!c.get()) return bad('اختار المشروع'); md.close(); ctx.go(`#/extracts/new?project_id=${c.get()}`); } }, 'متابعة'), h('button', { class: 'btn', onclick: () => md.close() }, 'إلغاء')],
  });
}

// ───────── محرر المستند ─────────
export async function docPage(main, kind, id, preset = {}) {
  const def = DOCS[kind];
  const seeCost = ctx.canSeeCost();
  let doc;
  try {
    if (id) doc = await call('doc_get', { kind, id });
    else if (kind === 'extract') {
      if (!preset.project_id) { await pickProjectForExtract(); return null; }
      doc = await call('extract_prepare', { projectId: Number(preset.project_id) });
    } else {
      doc = await call('doc_new', { kind });
      for (const [k, v] of Object.entries(preset)) doc.header[k] = v;
    }
  } catch (e) { bad(e); ctx.go(`#/${def.entity}`); return null; }

  const state = { header: doc.header, lines: doc.lines || [], totals: doc.totals || {} };
  const hist = new History();
  const snap = () => ({ header: state.header, lines: state.lines });
  hist.reset(snap());
  let dirty = false;
  let calcSeq = 0;
  let calcError = '';
  let itemsRows = await lookups.get('items');
  let itemById = new Map(itemsRows.map((r) => [r.id, r]));
  async function refreshItems() { lookups.invalidate('items'); itemsRows = await lookups.get('items'); itemById = new Map(itemsRows.map((r) => [r.id, r])); }

  // ── الرأس ──
  const statusPill = h('span', { class: 'pill' });
  const titleEl = h('h2', {});
  const actions = h('div', { class: 'actions' });
  main.append(h('div', { class: 'page-head' }, h('button', { class: 'btn', onclick: () => ctx.go(`#/${def.entity}`) }, '→ رجوع'), titleEl, statusPill, actions));

  const hdefs = def.header.filter((f) => !f.costOnly || seeCost).map((f) => (f.quickAdd ? { ...f, onAdd: (name) => quickAdd(f.quickAdd, name), addLabel: 'إضافة جديد' } : f));
  const applyShow = () => { for (const f of hdefs) if (f.show && hform.fields[f.key]) hform.fields[f.key].el.classList.toggle('hidden', !f.show(state.header)); };
  const hform = form(hdefs, state.header, (k, v) => {
    state.header[k] = v;
    touched();
    if (k === 'status') { updateTitle(); applyShow(); }
    if (k === 'client_id' && kind === 'quotation') { /* لا شيء */ }
  });
  applyShow();
  main.append(h('div', { class: 'card accent' }, h('h3', {}, 'بيانات المستند'), hform.el));

  // ── السطور ──
  const errBox = h('div');
  const tbody = h('tbody');
  const thead = h('thead');
  const linesCard = h('div', { class: 'card' },
    h('h3', {}, kind === 'extract' ? 'بنود المستخلص (اكتب الكمية التراكمية المنفّذة)' : 'البنود',
      h('span', { class: 'muted small' }, kind === 'extract' ? '' : '— Ctrl+Enter لإضافة سطر')),
    errBox,
    h('div', { class: 'table-wrap' }, h('table', { class: 'grid lines' }, thead, tbody)),
    kind !== 'extract' ? h('div', { class: 'row', style: { marginTop: '10px' } },
      h('button', { class: 'btn primary', onclick: () => addLine() }, '+ سطر جديد'),
      kind === 'quotation' ? h('button', { class: 'btn', onclick: () => addSection() }, '+ قسم جديد') : null,
      h('button', { class: 'btn', onclick: () => importLines() }, '⬆ استيراد بنود من Excel'),
      h('button', { class: 'btn', onclick: () => exportLines() }, '⬇ تصدير البنود Excel'),
      kind === 'quotation' && seeCost ? h('button', { class: 'btn', onclick: () => refreshCosts() }, '🔄 تحديث التكاليف من الأسعار الحالية') : null,
      kind === 'quotation' && seeCost ? h('button', { class: 'btn', onclick: () => applyMarkupAll() }, '🔓 إلغاء تثبيت كل الأسعار') : null) : null);
  main.append(linesCard);

  // ── الإجماليات ──
  const totalsBox = h('div');
  main.append(h('div', { class: 'card' }, h('h3', {}, 'الإجماليات (محسوبة بالمعادلات)'), totalsBox));
  const attBox = h('div');
  main.append(attBox);
  let att = null;
  async function renderAtt() { attBox.innerHTML = ''; att = await attachmentsPanel(def.entity, state.header.id || 0); attBox.append(att); }
  renderAtt();

  // ── تعريف الأعمدة ──
  const COLS = (() => {
    const itemCol = { key: 'item_id', label: 'الصنف', w: '220px', item: true };
    const desc = { key: 'description', label: 'البيان', w: '', desc: true };
    const unit = { key: 'unit', label: 'الوحدة', w: '90px', list: 'units-dl' };
    const qty = { key: 'qty', label: 'الكمية', w: '95px', n: true };
    const amount = { key: 'amount', label: 'الإجمالي', w: '120px', ro: true, money: true };
    switch (kind) {
      case 'quotation': return [
        { key: 'section', label: 'القسم', w: '130px', list: 'sections-dl' }, itemCol, desc, unit, qty,
        ...(seeCost ? [{ key: 'unit_cost', label: 'تكلفة الوحدة', w: '110px', n: true }] : []),
        { key: 'unit_price', label: 'سعر الوحدة', w: '120px', n: true, price: true }, amount,
        ...(seeCost ? [{ key: 'line_profit', label: 'ربح السطر', w: '105px', ro: true, money: true }] : [])];
      case 'sales': return [itemCol, desc, unit, qty, { key: 'unit_price', label: 'السعر', w: '115px', n: true }, amount, ...(seeCost ? [{ key: 'cost_amount', label: 'التكلفة', w: '105px', ro: true, money: true }] : [])];
      case 'purchase': return [itemCol, desc, unit, qty, { key: 'unit_price', label: 'السعر', w: '115px', n: true }, amount];
      case 'rfq': return [itemCol, desc, unit, qty, { key: 'unit_price', label: 'سعر المورد', w: '115px', n: true }, amount, { key: 'notes', label: 'ملاحظات', w: '150px' }];
      case 'extract': return [
        { key: 'description', label: 'البيان', ro: true, text: true }, { key: 'unit', label: 'الوحدة', ro: true, text: true, w: '70px' },
        { key: 'contract_qty', label: 'كمية التعاقد', ro: true, qty: true, w: '95px' }, { key: 'unit_price', label: 'السعر', ro: true, money: true, w: '100px' },
        { key: 'prev_qty', label: 'السابق', ro: true, qty: true, w: '90px' }, { key: 'cum_qty', label: 'التراكمي', n: true, w: '105px' },
        { key: 'current_qty', label: 'الحالي', ro: true, qty: true, w: '90px' }, { key: 'progress_pct', label: 'الإنجاز %', ro: true, money: true, w: '85px' },
        { key: 'current_amount', label: 'قيمة الحالي', ro: true, money: true, w: '115px' }, { key: 'cum_amount', label: 'التراكمي (قيمة)', ro: true, money: true, w: '120px' }];
      default: return [];
    }
  })();
  thead.append(h('tr', {}, h('th', { class: 'idx' }, '#'), COLS.map((c) => h('th', { class: c.n || c.ro && !c.text ? 'n' : '', style: { width: c.w || 'auto' } }, c.label)), kind !== 'extract' ? h('th', {}, '') : null));
  const unitsDl = h('datalist', { id: 'units-dl' }, UNITS.map((u) => h('option', { value: u })));
  const secDl = h('datalist', { id: 'sections-dl' });
  main.append(unitsDl, secDl);
  const refreshSecDl = () => { secDl.innerHTML = ''; [...new Set(state.lines.map((l) => l.section).filter(Boolean))].forEach((s) => secDl.append(h('option', { value: s }))); };

  const rowRefs = [];
  function renderLines() {
    tbody.innerHTML = '';
    rowRefs.length = 0;
    refreshSecDl();
    if (!state.lines.length) {
      tbody.append(h('tr', {}, h('td', { colspan: COLS.length + 2, class: 'empty-state' }, kind === 'extract' ? 'مفيش بنود' : 'مفيش بنود لسه — اضغط "+ سطر جديد" أو استورد من Excel')));
      return;
    }
    let lastSec = null;
    state.lines.forEach((l, i) => {
      if (kind === 'quotation' && (l.section || '') !== (lastSec ?? '') && l.section) {
        tbody.append(h('tr', { class: 'section-row' }, h('td', { colspan: COLS.length + 2 }, `▸ ${l.section}`)));
      }
      lastSec = l.section || '';
      const refs = {};
      const tr = h('tr');
      tr.append(h('td', { class: 'idx' }, i + 1));
      for (const c of COLS) {
        const td = h('td');
        if (c.item) {
          const cb = combo({
            value: l.item_id, placeholder: 'كود أو اسم...',
            options: () => refOptions('items', (r) => Number(r.active) !== 0 && (kind === 'quotation' || kind === 'rfq' || r.kind !== 'composite')),
            onChange: (v) => pickItem(i, v),
            onAdd: (name) => newItemFromLine(i, name),
            addLabel: 'تسجيل صنف جديد',
          });
          td.append(cb.el);
        } else if (c.desc) {
          const ta = h('textarea', { class: 'desc', rows: 1, placeholder: 'اكتب البيان بالتفصيل (المواصفات، الماركة، المقاس...)' });
          ta.value = l.description ?? '';
          const grow = () => { ta.style.height = 'auto'; ta.style.height = `${Math.max(ta.scrollHeight, 40)}px`; };
          ta.addEventListener('input', () => { l.description = ta.value; grow(); updateStatus(i); touched(); });
          setTimeout(grow, 0);
          const status = h('div', { class: 'line-status' });
          refs.status = status;
          refs.tr = tr;
          td.classList.add('desc-td');
          td.append(ta, status);
        } else if (c.ro) {
          const span = h('div', { class: c.text ? '' : 'ro' }, c.text ? (l[c.key] ?? '') : c.qty ? fmtQ(l[c.key]) : fmt(l[c.key]));
          refs[c.key] = span;
          td.append(span);
        } else {
          const inp = h('input', { class: c.n ? 'n' : '', list: c.list, inputmode: c.n ? 'decimal' : undefined, value: l[c.key] ?? '' });
          if (c.n && (l[c.key] === null || l[c.key] === undefined)) inp.value = '';
          if (c.price) { refs.priceInput = inp; refs.priceTd = td; if (Number(l.price_locked) === 1) td.classList.add('locked'); }
          inp.addEventListener('input', () => {
            l[c.key] = c.n ? num(inp.value) : inp.value;
            if (c.price) { l.price_locked = 1; td.classList.add('locked'); }
            touched();
          });
          inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || i === state.lines.length - 1 && c === COLS[COLS.length - 1])) { e.preventDefault(); addLine(); } });
          if (c.key === 'section') inp.addEventListener('change', () => renderLines());
          refs[c.key] = inp;
          td.append(inp);
        }
        tr.append(td);
      }
      if (kind !== 'extract') {
        tr.append(h('td', { class: 'line-actions' },
          kind === 'quotation' ? h('button', { title: Number(l.price_locked) === 1 ? 'السعر مثبّت يدوي — اضغط لإرجاعه للمعادلة' : 'السعر محسوب بالمعادلة', onclick: () => { l.price_locked = Number(l.price_locked) === 1 ? 0 : 1; renderLines(); touched(); } }, Number(l.price_locked) === 1 ? '🔒' : '🔓') : null,
          h('button', { title: 'لفوق', onclick: () => move(i, -1) }, '▲'),
          h('button', { title: 'لتحت', onclick: () => move(i, 1) }, '▼'),
          h('button', { title: 'تكرار السطر', onclick: () => { state.lines.splice(i + 1, 0, { ...l, id: undefined }); renderLines(); touched(); } }, '⧉'),
          h('button', { title: 'حذف السطر', onclick: () => { state.lines.splice(i, 1); renderLines(); touched(); } }, '✕')));
      }
      rowRefs.push(refs);
      tbody.append(tr);
      updateStatus(i);
    });
    updateUnlinkedBanner();
  }

  // حالة الربط بالصنف: واضحة لكل سطر
  function updateStatus(i) {
    const l = state.lines[i];
    const refs = rowRefs[i];
    if (!l || !refs || !refs.status) return;
    const it = l.item_id ? itemById.get(Number(l.item_id)) : null;
    refs.status.innerHTML = '';
    const unlinked = !it && String(l.description || '').trim() !== '';
    refs.tr.classList.toggle('unlinked', unlinked);
    if (it) {
      refs.status.append(h('span', { class: 'chip ok' }, `✓ صنف مسجّل: ${it.code || ''} — ${it.unit || ''}`));
    } else if (l.item_id) {
      refs.status.append(h('span', { class: 'chip bad' }, '⚠ الصنف المربوط اتحذف من الأصناف'));
    } else if (unlinked) {
      refs.status.append(
        h('span', { class: 'chip bad' }, '⚠ الصنف ده مش متسجّل في الأصناف'),
        h('button', { class: 'btn sm', onclick: () => newItemFromLine(i, l.description) }, '+ سجّله كصنف'));
    }
    updateUnlinkedBanner();
  }
  const unlinkedBanner = h('div', { class: 'calc-error hidden', style: { background: 'var(--warn-l)', color: '#8a5a00', borderColor: '#f0d48a' } });
  errBox.after(unlinkedBanner);
  function updateUnlinkedBanner() {
    if (kind === 'extract') return;
    const n = state.lines.filter((l) => !(l.item_id && itemById.get(Number(l.item_id))) && String(l.description || '').trim()).length;
    unlinkedBanner.classList.toggle('hidden', n === 0);
    unlinkedBanner.replaceChildren(setIcons(n ? `⚠ ${n} بند مش مربوط بصنف مسجّل (معلّم باللون البرتقالي). البنود دي مش هتتحسب في المخزون${kind === 'quotation' ? ' ولا هتتحدّث تكلفتها من الأسعار المعتمدة' : ''}. اضغط "+ سجّله كصنف" جنب البند.` : ''));
  }
  // تسجيل صنف جديد من سطر المستند وربطه بيه
  function newItemFromLine(i, name) {
    const l = state.lines[i];
    return new Promise((resolve) => {
      let done = false;
      const frm = form([
        { key: 'name', label: 'اسم الصنف', required: true, span: 2 },
        { key: 'code', label: 'الكود', help: 'فاضي = تلقائي' },
        { key: 'kind', label: 'النوع', type: 'select', noEmpty: true, options: Object.entries({ material: 'خامة / بضاعة', labor: 'عمالة', equipment: 'معدات', service: 'خدمة / مقاول باطن', composite: 'بند مركّب (تحليل سعر)' }) },
        { key: 'unit', label: 'الوحدة', suggest: UNITS },
        { key: 'cost_price', label: 'سعر التكلفة', type: 'money' },
        { key: 'sale_price', label: 'سعر البيع', type: 'money' },
      ], {
        name: String(name || l?.description || '').trim(), kind: 'material', unit: l?.unit || '',
        cost_price: kind === 'purchase' || kind === 'rfq' ? (l?.unit_price || 0) : (l?.unit_cost || 0),
        sale_price: kind === 'sales' ? (l?.unit_price || 0) : 0,
      });
      const md = modal({
        title: 'تسجيل صنف جديد وربطه بالبند',
        body: frm.el,
        foot: [h('button', { class: 'btn primary', onclick: async () => {
          if (!frm.validate()) return;
          try {
            const it = await call('db_save', { entity: 'items', record: { ...frm.values(), use_approved_price: 1, active: 1 } });
            await refreshItems();
            done = true; md.close();
            if (l) { l.item_id = it.id; l.item_code = it.code; if (!l.unit) l.unit = it.unit; if (!String(l.description || '').trim()) l.description = it.name; }
            renderLines(); touched();
            ok(`اتسجّل الصنف ${it.code} واترَبط بالبند`);
            resolve(null);
          } catch (e) { bad(e); }
        } }, 'حفظ وربط'), h('button', { class: 'btn', onclick: () => md.close() }, 'إلغاء')],
        onClose: () => { if (!done) resolve(null); },
      });
    });
  }

  function pickItem(i, itemId) {
    const l = state.lines[i];
    l.item_id = itemId;
    const it = itemById.get(Number(itemId));
    if (it) {
      l.description = it.name;
      l.unit = it.unit || l.unit;
      l.item_code = it.code;
      const cost = Number(it.current_cost) || 0;
      if (kind === 'quotation') { l.unit_cost = cost; l.price_locked = 0; }
      if (kind === 'sales') { l.unit_price = Number(it.sale_price) || 0; l.unit_cost = 0; }
      if (kind === 'purchase') l.unit_price = cost;
      if (!l.qty) l.qty = 1;
    }
    renderLines();
    touched();
    // التركيز على الكمية
    setTimeout(() => rowRefs[i]?.qty?.focus(), 30);
  }
  function addLine(extra = {}) {
    const prev = state.lines[state.lines.length - 1];
    state.lines.push({ section: prev?.section || '', item_id: null, description: '', unit: '', qty: 1, unit_cost: 0, unit_price: 0, price_locked: 0, ...extra });
    renderLines();
    touched();
    setTimeout(() => { const last = tbody.querySelectorAll('tr'); const tr = last[last.length - 1]; tr?.querySelector('.combo input, input')?.focus(); }, 30);
  }
  async function addSection() {
    const name = await promptBox('اسم القسم (مثال: أعمال الكهرباء، أعمال السباكة)', '', { title: 'قسم جديد' });
    if (!name) return;
    addLine({ section: name.trim() });
  }
  function move(i, d) {
    const j = i + d;
    if (j < 0 || j >= state.lines.length) return;
    [state.lines[i], state.lines[j]] = [state.lines[j], state.lines[i]];
    renderLines();
    touched();
  }

  // ── الحساب (من الباك إند — مصدر واحد للمعادلات) ──
  let calcTimer;
  function touched() {
    dirty = true;
    hist.pushLater(snap);
    clearTimeout(calcTimer);
    calcTimer = setTimeout(recalc, 120);
    ctx.refreshToolbar();
  }
  async function recalc() {
    const seq = ++calcSeq;
    try {
      const r = await call('doc_calc', { kind, doc: { header: state.header, lines: state.lines } });
      if (seq !== calcSeq) return;
      calcError = '';
      const computed = ['amount', 'cost_amount', 'line_profit', 'position', 'prev_qty', 'current_qty', 'cum_amount', 'prev_amount', 'current_amount', 'progress_pct'];
      r.lines.forEach((nl, i) => {
        const l = state.lines[i];
        if (!l) return;
        for (const k of computed) if (k in nl) l[k] = nl[k];
        if (kind === 'quotation' && Number(l.price_locked) !== 1) l.unit_price = nl.unit_price;
        if (kind === 'sales') l.unit_cost = nl.unit_cost;
        const refs = rowRefs[i] || {};
        for (const [k, el] of Object.entries(refs)) {
          if (k === 'priceInput' || k === 'priceTd') continue;
          if (el.tagName === 'DIV') el.textContent = ['current_qty', 'prev_qty', 'contract_qty'].includes(k) ? fmtQ(l[k]) : fmt(l[k]);
        }
        if (refs.priceInput && document.activeElement !== refs.priceInput) refs.priceInput.value = l.unit_price;
      });
      for (const k of ['subtotal', 'taxable', 'vat_amount', 'total', 'total_cost', 'gross_to_date', 'previous_amount', 'current_amount', 'advance_deduct', 'retention_amount', 'net']) if (k in r.header) state.header[k] = r.header[k];
      state.totals = r.totals;
    } catch (e) {
      if (seq !== calcSeq) return;
      calcError = e.message;
    }
    renderTotals();
  }

  function renderTotals() {
    errBox.innerHTML = '';
    if (calcError) errBox.append(h('div', { class: 'calc-error' }, `⚠ ${calcError}`));
    const t = state.totals || {};
    const hd = state.header;
    totalsBox.innerHTML = '';
    const rows = [];
    const add = (label, v, cls = '') => rows.push(h('div', { class: cls }, label), h('div', { class: cls }, typeof v === 'string' ? v : fmt(v)));
    if (kind === 'extract') {
      add('إجمالي الأعمال حتى تاريخه', t.gross_to_date);
      add('يخصم: الأعمال السابقة', -t.previous_amount);
      add('قيمة أعمال المستخلص الحالي', t.current_amount);
      add(`+ ضريبة ${fmt(hd.vat_pct, 0)}%`, t.vat_amount);
      add(`− استقطاع دفعة مقدمة ${fmt(hd.advance_deduct_pct, 0)}%`, -t.advance_deduct);
      add(`− ضمان أعمال ${fmt(hd.retention_pct, 0)}%`, -t.retention_amount);
      add('− خصومات أخرى', -t.other_deductions);
      add(`الصافي المستحق (${ctx.cur()})`, t.net, 'grand');
    } else {
      if (kind === 'quotation' && seeCost) add('إجمالي التكلفة المباشرة', t.total_cost);
      add('الإجمالي', t.subtotal);
      if (Number(t.discount)) add('− الخصم', -t.discount);
      add('الخاضع للضريبة', t.taxable);
      add(`+ ضريبة القيمة المضافة ${fmt(hd.vat_pct, 0)}%`, t.vat_amount);
      add(`الإجمالي النهائي (${ctx.cur()})`, t.total, 'grand');
      if (kind === 'quotation') {
        if (Number(hd.advance_pct)) add(`الدفعة المقدمة ${fmt(hd.advance_pct, 0)}%`, t.advance_amount);
        if (Number(hd.retention_pct)) add(`ضمان الأعمال ${fmt(hd.retention_pct, 0)}%`, t.retention_amount);
      }
      if ((kind === 'quotation' || kind === 'sales') && seeCost) {
        const cls = t.profit >= 0 ? 'profit' : 'loss';
        add('صافي الربح (قبل الضريبة)', t.profit, cls);
        add('هامش الربح من البيع', `${fmt(t.margin_pct)}%`, cls);
        if (kind === 'quotation') add('نسبة الربح على التكلفة', `${fmt(t.markup_pct)}%`, cls);
      }
    }
    const formula = {
      quotation: 'سعر الوحدة = التكلفة × (1 + مصاريف إدارية%) × (1 + ربح%) • الإجمالي = Σ الكمية × السعر • الخاضع = الإجمالي − الخصم • الضريبة = الخاضع × النسبة • الربح = الخاضع − التكلفة • الهامش = الربح ÷ الخاضع',
      sales: 'الإجمالي = Σ الكمية × السعر • الخاضع = الإجمالي − الخصم • الضريبة = الخاضع × النسبة • التكلفة = Σ الكمية × متوسط تكلفة المخزون • الربح = الخاضع − التكلفة',
      purchase: 'الإجمالي = Σ الكمية × السعر • الخاضع = الإجمالي − الخصم • تكلفة الوحدة في المخزن = السعر × (1 − الخصم ÷ الإجمالي)',
      rfq: 'الإجمالي = Σ الكمية × سعر المورد • عند "اعتماد الأسعار" كل سعر بيتسجل في الأسعار المعتمدة بتاريخ الطلب',
      extract: 'الحالي = (التراكمي − السابق) × السعر • الضريبة/المقدم/الضمان = الحالي × النسبة • الصافي = الحالي + الضريبة − المقدم − الضمان − الخصومات',
    }[kind];
    let sectionsTbl = null;
    if (kind === 'quotation' && (t.sections || []).filter((s) => s.section).length > 0) {
      sectionsTbl = table([{ key: 'section', label: 'القسم', render: (r) => r.section || '(بدون قسم)' }, ...(seeCost ? [{ key: 'cost', label: 'التكلفة', type: 'money', sum: true }] : []), { key: 'amount', label: 'سعر البيع', type: 'money', sum: true }], t.sections, { sortable: false });
    }
    totalsBox.append(h('div', { class: 'two-col' }, h('div', {}, sectionsTbl, h('div', { class: 'formula', style: { marginTop: '10px' } }, formula)), h('div', { class: 'totals' }, rows)));
  }

  // ── أزرار الإجراءات ──
  function updateTitle() {
    const hd = state.header;
    titleEl.replaceChildren(setIcons(`${def.icon} ${hd.id ? def.one : `${def.one} جديد`}: ${hd.number || ''}${kind === 'quotation' && hd.version > 1 ? ` (إصدار ${hd.version})` : ''}`));
    statusPill.className = `pill ${hd.status}`;
    statusPill.textContent = def.statusMap[hd.status] || hd.status;
    actions.innerHTML = '';
    const A = (label, fn, cls = '') => actions.append(h('button', { class: `btn ${cls}`, onclick: fn }, label));
    A('💾 حفظ', () => save(), 'primary');
    A('👁 معاينة', () => view());
    if (kind === 'quotation') {
      if (seeCost) A('🧮 التحليل الداخلي', () => preview(docHtml(kind, fullDoc(), { internal: true }), 'تحليل التكلفة (داخلي)'));
      if (hd.id) {
        A('📄 إصدار جديد', () => run('quotation_new_version', 'اتعمل إصدار جديد من العرض', (r) => ctx.go(`#/quotations/${r.header.id}`)));
        A('⧉ تكرار', () => run('doc_duplicate', 'اتعمل عرض جديد بنفس البنود', (r) => ctx.go(`#/quotations/${r.header.id}`), { kind }));
        if (seeCost) A('🏗️ تحويل لمشروع', () => toProject(), 'ok');
        A('🧾 فاتورة مبيعات', () => run('quotation_to_sales', 'اتعملت فاتورة مبيعات (مسودة)', (r) => ctx.go(`#/sales/${r.header.id}`)));
      }
    } else if (kind === 'rfq') {
      A('🖨️ طلب بدون أسعار', () => preview(docHtml(kind, fullDoc(), { blank: true }), 'طلب عرض أسعار للمورد'));
      if (hd.id && seeCost) {
        A('✅ اعتماد الأسعار', () => approveRfq(), 'ok');
        A('🛒 تحويل لمشتريات', () => run('rfq_to_purchase', 'اتعملت فاتورة مشتريات (مسودة)', (r) => ctx.go(`#/purchases/${r.header.id}`)));
      }
    } else if (kind === 'sales' || kind === 'purchase') {
      if (hd.status !== 'posted') A('✅ ترحيل', () => post(), 'ok');
      if (hd.id && hd.status === 'posted') A(kind === 'sales' ? '💰 تحصيل' : '💸 سداد', () => ctx.go(kind === 'sales'
        ? `#/payments/new?party_type=client&direction=in&client_id=${hd.client_id || ''}&project_id=${hd.project_id || ''}&amount=${hd.total}&doc_ref=${encodeURIComponent(hd.number)}`
        : `#/payments/new?party_type=supplier&direction=out&supplier_id=${hd.supplier_id || ''}&project_id=${hd.project_id || ''}&amount=${hd.total}&doc_ref=${encodeURIComponent(hd.number)}`));
      if (hd.id) A('⧉ تكرار', () => run('doc_duplicate', 'اتعمل مستند جديد بنفس البنود', (r) => ctx.go(`#/${def.entity}/${r.header.id}`), { kind }));
    } else if (kind === 'extract') {
      if (hd.status !== 'approved') A('✅ اعتماد المستخلص', () => { state.header.status = 'approved'; hform.set({ status: 'approved' }); save(); }, 'ok');
      if (hd.id && hd.status === 'approved') A('💰 تحصيل', () => ctx.go(`#/payments/new?party_type=client&direction=in&client_id=${hd.client_id || ''}&project_id=${hd.project_id}&amount=${hd.net}&doc_ref=${encodeURIComponent(hd.number)}`));
    }
    if (hd.id) A('🗑 حذف', () => del(), 'danger');
  }

  const fullDoc = () => ({ header: { ...state.header, ...names() }, lines: state.lines, totals: state.totals });
  function names() {
    // أسماء العميل/المورد/المشروع للطباعة حتى قبل الحفظ
    const o = {};
    const pick = (ent, key, out) => { const c = hform.fields[key]?.el?._combo; if (c) o[out] = c.input.value || state.header[out]; };
    pick('clients', 'client_id', 'client_name');
    pick('suppliers', 'supplier_id', 'supplier_name');
    pick('projects', 'project_id', 'project_name');
    pick('warehouses', 'warehouse_id', 'warehouse_name');
    return o;
  }

  async function run(cmd, msg, then, extra = {}) {
    if (dirty && !(await saveFirst())) return;
    try { const r = await call(cmd, { id: state.header.id, ...extra }); ok(msg); dirty = false; then && then(r); } catch (e) { bad(e); }
  }
  async function saveFirst() {
    if (!(await confirmBox('فيه تعديلات مش محفوظة. أحفظها الأول؟', { okText: 'احفظ وكمّل' }))) return false;
    return save();
  }
  async function toProject() {
    if (dirty && !(await saveFirst())) return;
    if (!(await confirmBox('هيتعلّم العرض "تم الترسية" ويتعمل مشروع جديد (أو يتربط بالمشروع المختار) بقيمة التعاقد = الإجمالي قبل الضريبة. متابعة؟', { okText: 'تحويل لمشروع' }))) return;
    try { const pid = await call('quotation_to_project', { id: state.header.id }); lookups.invalidate('projects'); ok('اتعمل المشروع'); ctx.go(`#/projects/${pid}`); } catch (e) { bad(e); }
  }
  async function approveRfq() {
    if (dirty && !(await saveFirst())) return;
    try { const n = await call('rfq_approve', { id: state.header.id }); ok(`اتعتمد ${n} سعر في الأسعار المعتمدة`); await reload(); } catch (e) { bad(e); }
  }
  async function post() {
    if (!(await confirmBox(kind === 'sales' ? 'الترحيل هيخصم الخامات من المخزن ويضيف المبلغ على حساب العميل. متابعة؟' : 'الترحيل هيدخل الخامات المخزن (أو يحمّلها على المشروع) ويضيف المبلغ لحساب المورد. متابعة؟', { okText: 'ترحيل' }))) return;
    state.header.status = 'posted';
    hform.set({ status: 'posted' });
    await save();
  }
  async function del() {
    if (!(await confirmBox(`متأكد إنك عايز تحذف ${def.one} ${state.header.number}؟ ${kind === 'sales' || kind === 'purchase' ? 'حركات المخزن المرتبطة هتتمسح كمان.' : ''}`, { danger: true, okText: 'حذف نهائي' }))) return;
    try { await call('db_delete', { entity: def.entity, id: state.header.id }); dirty = false; ok('اتحذف'); ctx.go(`#/${def.entity}`); } catch (e) { bad(e); }
  }
  async function save() {
    if (!hform.validate()) { bad('فيه حقول مطلوبة فاضية'); return false; }
    try {
      const r = await call('doc_save', { kind, doc: { header: state.header, lines: state.lines } });
      dirty = false;
      ok('اتحفظ ✓');
      lookups.invalidate(def.entity);
      if (!state.header.id) { ctx.go(`#/${def.entity}/${r.header.id}`); return true; }
      load(r);
      return true;
    } catch (e) { bad(e); return false; }
  }
  async function reload() { load(await call('doc_get', { kind, id: state.header.id })); }
  function load(d) {
    state.header = d.header; state.lines = d.lines || []; state.totals = d.totals || {};
    hform.set(state.header);
    applyShow();
    renderLines(); renderTotals(); updateTitle();
    hist.reset(snap());
    ctx.refreshToolbar();
  }

  // ── Excel للبنود ──
  async function importLines() {
    const f = await chooseFile('.xlsx,.xls,.xlsm,.ods');
    if (!f) return;
    let data;
    try { data = await call('excel_read', { data: f.bytes }); } catch (e) { return bad(e); }
    const rows = data.rows || [];
    if (rows.length < 2) return bad('الملف فاضي');
    const n = (s) => String(s ?? '').trim().toLowerCase();
    const hdr = rows[0].map(n);
    const find = (...names) => hdr.findIndex((x) => names.some((nm) => x === nm || x.includes(nm)));
    const ix = {
      section: find('القسم', 'section'), code: find('الكود', 'كود', 'code'), desc: find('البيان', 'الوصف', 'description', 'بند'),
      unit: find('الوحدة', 'unit'), qty: find('الكمية', 'qty', 'quantity'), price: find('سعر الوحدة', 'السعر', 'price'), cost: find('التكلفة', 'cost'),
    };
    if (ix.desc < 0 && ix.code < 0) return bad('لازم يكون فيه عمود "البيان" أو "الكود"');
    const byCode = new Map(itemsRows.map((r) => [String(r.code || '').trim().toLowerCase(), r]));
    const unmatched = [];
    const newLines = rows.slice(1).map((r, i) => {
      const code = ix.code >= 0 ? String(r[ix.code] ?? '').trim() : '';
      const it = code ? byCode.get(code.toLowerCase()) : null; // مطابقة بالكود بالظبط بس
      if (code && !it) unmatched.push(`صف ${i + 2}: الكود ${code}`);
      const l = {
        section: ix.section >= 0 ? String(r[ix.section] ?? '') : '',
        item_id: it ? it.id : null,
        description: (ix.desc >= 0 && r[ix.desc]) ? String(r[ix.desc]) : (it ? it.name : ''),
        unit: ix.unit >= 0 && r[ix.unit] ? String(r[ix.unit]) : (it?.unit || ''),
        qty: ix.qty >= 0 ? num(r[ix.qty]) : 0,
        unit_cost: ix.cost >= 0 ? num(r[ix.cost]) : (it ? Number(it.current_cost) || 0 : 0),
        unit_price: ix.price >= 0 ? num(r[ix.price]) : 0,
        price_locked: 0,
      };
      if (kind === 'quotation' && ix.price >= 0 && num(r[ix.price]) > 0) l.price_locked = 1;
      if (kind === 'purchase' && !l.unit_price && it) l.unit_price = Number(it.current_cost) || 0;
      if (kind === 'sales' && !l.unit_price && it) l.unit_price = Number(it.sale_price) || 0;
      return l;
    }).filter((l) => l.description || l.item_id);
    const replace = state.lines.length ? await confirmBox(`هيتضاف ${newLines.length} بند. تحب تستبدل البنود الحالية (${state.lines.length})؟\n"تأكيد" = استبدال، "إلغاء" = إضافة في الآخر`, { okText: 'استبدال' }) : true;
    if (replace) state.lines = newLines; else state.lines.push(...newLines);
    renderLines(); touched();
    if (unmatched.length) modal({ title: 'أكواد مش موجودة في الأصناف', body: h('div', {}, h('p', {}, 'البنود دي اتضافت كنص بدون ربط بصنف (البرنامج مش بيخمّن). ضيف الأصناف أو اختارها يدوي:'), h('ul', {}, unmatched.slice(0, 100).map((u) => h('li', {}, u)))) });
    else ok(`اتضاف ${newLines.length} بند`);
  }
  function exportLines() {
    const cols = COLS.filter((c) => !c.item).map((c) => ({ key: c.key, label: c.label, type: c.n || c.money ? 'num' : c.qty ? 'qty' : 'text' }));
    exportExcel(`${def.one} ${state.header.number}`, [{ key: 'item_code', label: 'الكود' }, ...cols], state.lines.map((l) => ({ ...l, item_code: l.item_code || itemById.get(Number(l.item_id))?.code || '' })));
  }
  async function refreshCosts() {
    const ids = [...new Set(state.lines.map((l) => l.item_id).filter(Boolean))];
    if (!ids.length) return bad('مفيش بنود مربوطة بأصناف');
    const costs = await call('item_costs', { ids: ids.map(Number) });
    let n = 0;
    for (const l of state.lines) {
      const c = costs[String(l.item_id)];
      if (c && Number(l.unit_cost) !== c.cost) { l.unit_cost = c.cost; n += 1; }
    }
    renderLines(); touched();
    ok(n ? `اتحدّثت تكلفة ${n} بند من الأسعار المعتمدة الحالية` : 'كل التكاليف محدّثة بالفعل');
  }
  function applyMarkupAll() { state.lines.forEach((l) => { l.price_locked = 0; }); renderLines(); touched(); ok('كل الأسعار رجعت تتحسب بالمعادلة'); }

  function view() {
    preview(docHtml(kind, fullDoc()), `معاينة ${def.printTitle}`, kind === 'quotation' && seeCost ? [h('button', { class: 'btn', onclick: () => preview(docHtml(kind, fullDoc(), { internal: true })) }, 'النسخة الداخلية')] : []);
  }

  renderLines();
  updateTitle();
  await recalc();

  return {
    title: def.one,
    save: () => save(),
    view,
    print: () => printNow(docHtml(kind, fullDoc())),
    exportExcel: exportLines,
    undo: () => { const s = hist.undo(); if (s) { state.header = s.header; state.lines = s.lines; hform.set(s.header); applyShow(); renderLines(); recalc(); } ctx.refreshToolbar(); },
    redo: () => { const s = hist.redo(); if (s) { state.header = s.header; state.lines = s.lines; hform.set(s.header); applyShow(); renderLines(); recalc(); } ctx.refreshToolbar(); },
    canUndo: () => hist.canUndo(),
    canRedo: () => hist.canRedo(),
    scan: () => addAttachment(def.entity, state.header.id, () => att?.reload && att.reload()),
    newItem: () => (kind === 'extract' ? pickProjectForExtract() : ctx.go(`#/${def.entity}/new?${Date.now()}`)),
    addLine: kind !== 'extract' ? () => addLine() : null,
    isDirty: () => dirty,
  };
}
