// شاشات التقارير: الأرباح والخسائر، كشوف الحساب، المخزون، اليومية، مقارنة الموردين، تحليل العروض.
import { call } from './api.js';
import { ctx } from './ctx.js';
import { h, table, fmt, bad, modal, field, today, monthStart, yearStart, combo, refOptions, ok } from './ui.js';
import { MAPS, ENTITIES } from './defs.js';
import { reportHtml, preview } from './print.js';
import { exportExcel, listPage } from './crud.js';

function periodBar(onChange, def = { from: monthStart(), to: today() }) {
  const st = { ...def };
  const f1 = field({ key: 'from', label: 'من تاريخ', type: 'date' }, st.from, (k, v) => { st.from = v; onChange(st); });
  const f2 = field({ key: 'to', label: 'إلى تاريخ', type: 'date' }, st.to, (k, v) => { st.to = v; onChange(st); });
  const quick = (label, from, to) => h('button', { class: 'btn sm', onclick: () => { st.from = from; st.to = to; f1.set(from); f2.set(to); onChange(st); } }, label);
  const d = new Date();
  const lastMonthStart = new Date(d.getFullYear(), d.getMonth() - 1, 1).toLocaleDateString('en-CA');
  const lastMonthEnd = new Date(d.getFullYear(), d.getMonth(), 0).toLocaleDateString('en-CA');
  const bar = h('div', { class: 'filters' }, f1.el, f2.el,
    h('div', { class: 'row', style: { paddingBottom: '4px' } }, quick('الشهر ده', monthStart(), today()), quick('الشهر اللي فات', lastMonthStart, lastMonthEnd), quick('السنة دي', yearStart(), today()), quick('الكل', '2000-01-01', '2100-12-31')));
  return { el: bar, st };
}

const kpi = (l, v, s, cls = '') => h('div', { class: `kpi ${cls}` }, h('div', { class: 'l' }, l), h('div', { class: 'v' }, typeof v === 'number' ? fmt(v) : v), s ? h('div', { class: 's' }, s) : null);

// ───────── الأرباح والخسائر ─────────
export async function pnlPage(main) {
  if (!ctx.canSeeCost()) { main.append(h('div', { class: 'card' }, 'التقرير ده متاح للإدارة والمحاسبين بس.')); return {}; }
  const tabs = h('div', { class: 'tabs' });
  const body = h('div');
  main.append(h('div', { class: 'page-head' }, h('h2', {}, '📈 الأرباح والخسائر والتقارير')), tabs, body);
  let current = {};
  const T = {
    pnl: ['قائمة الأرباح والخسائر', pnlTab],
    quotes: ['تحليل عروض الأسعار', quotesTab],
    compare: ['مقارنة أسعار الموردين', compareTab],
    audit: ['سجل العمليات', auditTab],
  };
  if (!ctx.isAdmin()) delete T.audit;
  const btns = Object.entries(T).map(([k, [label]]) => h('button', { onclick: () => show(k) }, label));
  tabs.append(...btns);
  async function show(k) {
    btns.forEach((b, i) => b.classList.toggle('active', Object.keys(T)[i] === k));
    body.innerHTML = '';
    current = (await T[k][1](body)) || {};
  }
  await show('pnl');
  return { title: 'الأرباح والخسائر', print: () => current.print && current.print(), view: () => current.print && current.print(), exportExcel: () => current.exportExcel && current.exportExcel() };
}

async function pnlTab(body) {
  const out = h('div');
  let data = null;
  const pb = periodBar((st) => load(st), { from: yearStart(), to: today() });
  body.append(pb.el, out);
  async function load(st) {
    try { data = await call('report_pnl', { from: st.from, to: st.to }); } catch (e) { return bad(e); }
    const d = data;
    out.innerHTML = '';
    out.append(h('div', { class: 'kpis' },
      kpi('الإيرادات', d.revenue, `مبيعات ${fmt(d.sales_revenue)} + مستخلصات ${fmt(d.extract_revenue)}`),
      kpi('التكاليف المباشرة', d.cogs + d.project_costs, `بضاعة مباعة ${fmt(d.cogs)} + مشروعات ${fmt(d.project_costs)}`),
      kpi('مجمل الربح', d.gross_profit, '', d.gross_profit >= 0 ? 'good' : 'bad'),
      kpi('المصروفات العامة', d.general_total),
      kpi('صافي الربح', d.net_profit, `هامش ${fmt(d.net_margin_pct)}%`, d.net_profit >= 0 ? 'good' : 'bad')));
    const stmt = [
      { k: 'إيرادات المبيعات (قبل الضريبة)', v: d.sales_revenue }, { k: 'إيرادات المستخلصات المعتمدة', v: d.extract_revenue },
      { k: '= إجمالي الإيرادات', v: d.revenue, b: 1 },
      { k: '− تكلفة البضاعة المباعة', v: -d.cogs }, { k: '− مشتريات على المشروعات مباشرة', v: -d.direct_purchases },
      { k: '− خامات مصروفة للمشروعات', v: -d.stock_issues }, { k: '− مصروفات المشروعات', v: -d.project_expenses },
      { k: '= مجمل الربح', v: d.gross_profit, b: 1 },
      ...d.general_expenses.map((e) => ({ k: `− ${e.category}`, v: -e.amount })),
      { k: '− عجز/زيادة تسويات المخزون', v: -d.stock_adjustments },
      { k: '= صافي الربح', v: d.net_profit, b: 1 },
    ];
    const stCols = [{ key: 'k', label: 'البند', render: (r) => (r.b ? h('b', {}, r.k) : r.k) }, { key: 'v', label: 'المبلغ', type: 'money', signed: true }];
    out.append(h('div', { class: 'two-col' },
      h('div', { class: 'card' }, h('h3', {}, 'قائمة الدخل'), table(stCols, stmt, { sortable: false, footer: false })),
      h('div', { class: 'card' }, h('h3', {}, 'حسب الشهر'), table([{ key: 'ym', label: 'الشهر' }, { key: 'revenue', label: 'الإيرادات', type: 'money', sum: true }, { key: 'costs', label: 'التكاليف والمصروفات', type: 'money', sum: true }, { key: 'profit', label: 'الربح', type: 'money', sum: true, signed: true }], d.by_month, { sortable: false }))));
    out.append(h('div', { class: 'card' }, h('h3', {}, 'ربحية المشروعات في الفترة'),
      table([{ key: 'code', label: 'الكود' }, { key: 'name', label: 'المشروع' }, { key: 'client_name', label: 'العميل' }, { key: 'revenue', label: 'الإيرادات', type: 'money', sum: true }, { key: 'costs', label: 'التكاليف', type: 'money', sum: true }, { key: 'profit', label: 'الربح', type: 'money', sum: true, signed: true }, { key: 'margin_pct', label: 'الهامش', type: 'pct' }], d.by_project, { onRow: (r) => ctx.go(`#/projects/${r.id}`) })));
    out.append(h('div', { class: 'formula' }, 'الإيرادات = مبيعات مُرحّلة + مستخلصات معتمدة (قبل الضريبة). مشتريات المخزن مش مصروف لحد ما تتباع أو تتصرف لمشروع. مجمل الربح = الإيرادات − تكلفة المبيعات − تكاليف المشروعات. صافي الربح = مجمل الربح − المصروفات العامة − تسويات المخزون.'));
    out._stmt = stmt; out._cols = stCols;
  }
  await load(pb.st);
  const cols = [{ key: 'k', label: 'البند' }, { key: 'v', label: 'المبلغ', type: 'money' }];
  return {
    print: () => preview(reportHtml('قائمة الأرباح والخسائر', cols, out._stmt || [], { metaPairs: [['من', pb.st.from], ['إلى', pb.st.to]] })),
    exportExcel: () => exportExcel('الأرباح والخسائر', cols, out._stmt || []),
  };
}

async function quotesTab(body) {
  const out = h('div');
  let d;
  const pb = periodBar((st) => load(st), { from: yearStart(), to: today() });
  body.append(pb.el, out);
  async function load(st) {
    try { d = await call('report_quotation_stats', { from: st.from, to: st.to }); } catch (e) { return bad(e); }
    out.innerHTML = '';
    const won = d.by_status.find((x) => x.status === 'won')?.n || 0;
    const lost = d.by_status.find((x) => x.status === 'lost')?.n || 0;
    out.append(h('div', { class: 'kpis' },
      kpi('عدد العروض', d.by_status.reduce((s, x) => s + x.n, 0), ''),
      kpi('نسبة الفوز', won + lost ? `${fmt((won / (won + lost)) * 100)}%` : '—', 'تم الترسية ÷ (ترسية + خسارة)'),
      kpi('قيمة العروض المكسوبة', d.by_status.find((x) => x.status === 'won')?.value || 0)));
    out.append(h('div', { class: 'two-col' },
      h('div', { class: 'card' }, h('h3', {}, 'حسب الحالة'), table([{ key: 'status', label: 'الحالة', type: 'pill', map: MAPS.qStatus }, { key: 'n', label: 'العدد', type: 'qty', sum: true }, { key: 'value', label: 'القيمة', type: 'money', sum: true }, { key: 'profit', label: 'الربح المتوقع', type: 'money', sum: true }], d.by_status)),
      h('div', { class: 'card' }, h('h3', {}, 'أسباب الخسارة'), table([{ key: 'reason', label: 'السبب' }, { key: 'n', label: 'العدد', type: 'qty', sum: true }], d.lost_reasons))));
    out.append(h('div', { class: 'card' }, h('h3', {}, 'حسب العميل'), table([{ key: 'client_name', label: 'العميل' }, { key: 'n', label: 'العروض', type: 'qty', sum: true }, { key: 'won', label: 'المكسوب', type: 'qty', sum: true }, { key: 'value', label: 'القيمة', type: 'money', sum: true }], d.by_client)));
  }
  await load(pb.st);
  const cols = [{ key: 'client_name', label: 'العميل' }, { key: 'n', label: 'العروض', type: 'qty' }, { key: 'won', label: 'المكسوب', type: 'qty' }, { key: 'value', label: 'القيمة', type: 'money', sum: true }];
  return { print: () => preview(reportHtml('تحليل عروض الأسعار حسب العميل', cols, d.by_client, { metaPairs: [['من', pb.st.from], ['إلى', pb.st.to]] })), exportExcel: () => exportExcel('تحليل العروض', cols, d.by_client) };
}

async function compareTab(body) {
  const out = h('div');
  const c = combo({ options: () => refOptions('projects'), placeholder: 'كل المشروعات', onChange: () => load() });
  body.append(h('div', { class: 'filters' }, h('div', { class: 'field', style: { minWidth: '300px' } }, h('label', {}, 'المشروع'), c.el)), out);
  let flat = [];
  async function load() {
    const d = await call('report_supplier_comparison', { projectId: c.get() ? Number(c.get()) : null });
    out.innerHTML = '';
    flat = [];
    if (!d.items.length) { out.append(h('div', { class: 'card empty-state' }, 'مفيش أسعار في طلبات الأسعار لسه. اعمل طلبات أسعار لأكتر من مورد واكتب أسعارهم.')); return; }
    for (const it of d.items) {
      const rows = it.offers.map((o) => ({ ...o, best: o.unit_price === it.min }));
      flat.push(...rows.map((r) => ({ ...r, item: `${it.code} ${it.name}` })));
      out.append(h('div', { class: 'card' }, h('h3', {}, `${it.code} — ${it.name}`, h('span', { class: 'muted small' }, `أقل سعر ${fmt(it.min)} (${it.best_supplier || ''}) • الفرق بين الأعلى والأقل ${fmt(it.saving_pct)}%`)),
        table([{ key: 'supplier_name', label: 'المورد', render: (r) => (r.best ? h('b', { style: { color: 'var(--ok)' } }, `✓ ${r.supplier_name || ''}`) : r.supplier_name) }, { key: 'rfq_number', label: 'طلب الأسعار' }, { key: 'date', label: 'التاريخ' }, { key: 'unit_price', label: 'السعر', type: 'money' }], rows, { sortable: false, footer: false })));
    }
  }
  await load();
  const cols = [{ key: 'item', label: 'الصنف' }, { key: 'supplier_name', label: 'المورد' }, { key: 'rfq_number', label: 'الطلب' }, { key: 'date', label: 'التاريخ' }, { key: 'unit_price', label: 'السعر', type: 'money' }];
  return { print: () => preview(reportHtml('مقارنة أسعار الموردين', cols, flat)), exportExcel: () => exportExcel('مقارنة الموردين', cols, flat) };
}

async function auditTab(body) {
  const rows = await call('audit_list', { limit: 500 });
  const cols = [{ key: 'at', label: 'الوقت' }, { key: 'username', label: 'المستخدم' }, { key: 'action', label: 'العملية' }, { key: 'entity', label: 'الشاشة' }, { key: 'record_id', label: 'رقم السجل' }, { key: 'details', label: 'تفاصيل' }];
  body.append(table(cols, rows));
  return { print: () => preview(reportHtml('سجل العمليات', cols, rows)), exportExcel: () => exportExcel('سجل العمليات', cols, rows) };
}

// ───────── كشف الحساب ─────────
export async function statementDialog(party, id) {
  const st = { from: yearStart(), to: today() };
  const out = h('div');
  let d;
  const f1 = field({ key: 'from', label: 'من', type: 'date' }, st.from, (k, v) => { st.from = v; load(); });
  const f2 = field({ key: 'to', label: 'إلى', type: 'date' }, st.to, (k, v) => { st.to = v; load(); });
  const cols = [{ key: 'date', label: 'التاريخ' }, { key: 'kind', label: 'البيان' }, { key: 'ref', label: 'المرجع' }, { key: 'debit', label: 'مدين', type: 'money', sum: true }, { key: 'credit', label: 'دائن', type: 'money', sum: true }, { key: 'balance', label: 'الرصيد', type: 'money', signed: true }];
  async function load() {
    try { d = await call('report_statement', { party, id, from: st.from, to: st.to }); } catch (e) { return bad(e); }
    out.innerHTML = '';
    out.append(h('div', { class: 'kpis' }, kpi('رصيد أول الفترة', d.opening), kpi('إجمالي مدين', d.total_debit), kpi('إجمالي دائن', d.total_credit), kpi(party === 'client' ? 'الرصيد (عليه)' : 'الرصيد (له)', d.closing, '', d.closing > 0 ? 'bad' : 'good')), table(cols, d.rows, { sortable: false }));
  }
  await load();
  const title = () => `كشف حساب ${party === 'client' ? 'عميل' : 'مورد'}: ${d.party.name}`;
  const printIt = () => preview(reportHtml(title(), cols, d.rows, { metaPairs: [['من', st.from], ['إلى', st.to], ['الكود', d.party.code], ['التليفون', d.party.phone]], summary: [['رصيد أول الفترة', d.opening], ['إجمالي مدين', d.total_debit], ['إجمالي دائن', d.total_credit], ['الرصيد الختامي', d.closing, true]] }));
  modal({
    title: title(),
    size: 'wide',
    body: h('div', {}, h('div', { class: 'filters' }, f1.el, f2.el), out),
    foot: [h('button', { class: 'btn primary', onclick: printIt }, '🖨️ طباعة'), h('button', { class: 'btn', onclick: () => exportExcel(title(), cols, d.rows) }, 'Excel')],
  });
}

// ───────── المخزون ─────────
export async function inventoryPage(main) {
  const tabs = h('div', { class: 'tabs' });
  const body = h('div');
  main.append(h('div', { class: 'page-head' }, h('h2', {}, '🏬 المخزون (Inventory)'),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', onclick: () => transferDialog() }, '⇄ تحويل بين مخازن'),
      h('button', { class: 'btn', onclick: () => ctx.go('#/stock_moves/new?move_type=issue') }, '📤 صرف لمشروع'),
      h('button', { class: 'btn primary', onclick: () => ctx.go('#/stock_moves/new') }, '+ حركة مخزنية'))), tabs, body);
  let current = {};
  const T = { balance: ['الأرصدة والقيمة', balanceTab], moves: ['حركات المخزون', (b) => listPage(b, 'stock_moves', { title: 'حركات المخزون' })], wh: ['المخازن', (b) => listPage(b, 'warehouses')] };
  const btns = Object.entries(T).map(([k, [label]]) => h('button', { onclick: () => show(k) }, label));
  tabs.append(...btns);
  async function show(k) {
    btns.forEach((b, i) => b.classList.toggle('active', Object.keys(T)[i] === k));
    body.innerHTML = '';
    current = (await T[k][1](body)) || {};
    ctx.setPage({ ...page, ...current, title: 'المخزون' });
  }
  const page = { title: 'المخزون' };
  await show('balance');
  return { ...page, ...current };
}

async function balanceTab(body) {
  const c = combo({ options: () => refOptions('warehouses'), placeholder: 'كل المخازن', onChange: () => load() });
  const onlyLow = h('input', { type: 'checkbox' });
  onlyLow.addEventListener('change', () => draw());
  const out = h('div');
  const cols = [{ key: 'code', label: 'الكود' }, { key: 'name', label: 'الصنف' }, { key: 'category', label: 'التصنيف' }, { key: 'unit', label: 'الوحدة' }, { key: 'stock', label: 'الرصيد', type: 'qty', signed: true }, { key: 'min_stock', label: 'حد الطلب', type: 'qty' },
    ...(ctx.canSeeCost() ? [{ key: 'avg_cost', label: 'متوسط التكلفة', type: 'money' }, { key: 'value', label: 'القيمة', type: 'money', sum: true }] : []),
    { key: 'low', label: 'تنبيه', render: (r) => (r.low ? h('span', { class: 'pill lost' }, 'تحت حد الطلب') : '') }];
  body.append(h('div', { class: 'filters' }, h('div', { class: 'field', style: { minWidth: '260px' } }, h('label', {}, 'المخزن'), c.el), h('label', { class: 'check' }, onlyLow, 'الأصناف اللي تحت حد الطلب بس')), out);
  let d;
  async function load() { d = await call('report_inventory', { warehouseId: c.get() ? Number(c.get()) : null }); draw(); }
  function draw() {
    out.innerHTML = '';
    const rows = onlyLow.checked ? d.rows.filter((r) => r.low) : d.rows;
    if (ctx.canSeeCost()) out.append(h('div', { class: 'kpis' }, kpi('قيمة المخزون', d.total_value, 'الكمية × متوسط التكلفة المرجّح'), kpi('أصناف تحت حد الطلب', String(d.rows.filter((r) => r.low).length))));
    out.append(table(cols, rows, { onRow: (r) => ctx.go(`#/items/${r.id}`) }));
  }
  await load();
  return { print: () => preview(reportHtml('أرصدة المخزون', cols.filter((x) => x.key !== 'low'), d.rows, { summary: ctx.canSeeCost() ? [['إجمالي القيمة', d.total_value, true]] : [] })), exportExcel: () => exportExcel('أرصدة المخزون', cols.filter((x) => x.key !== 'low'), d.rows) };
}

function transferDialog() {
  const st = { date: today(), qty: 0, notes: '' };
  const item = combo({ options: () => refOptions('items', (r) => r.kind === 'material'), placeholder: 'الصنف' });
  const from = combo({ options: () => refOptions('warehouses'), placeholder: 'من مخزن' });
  const to = combo({ options: () => refOptions('warehouses'), placeholder: 'إلى مخزن' });
  const q = field({ key: 'qty', label: 'الكمية', type: 'qty', required: true }, '', (k, v) => { st.qty = v; });
  const dt = field({ key: 'date', label: 'التاريخ', type: 'date' }, st.date, (k, v) => { st.date = v; });
  const nt = field({ key: 'notes', label: 'ملاحظات' }, '', (k, v) => { st.notes = v; });
  const md = modal({
    title: 'تحويل بين مخازن',
    body: h('div', { class: 'form-grid' }, h('div', { class: 'field span-2' }, h('label', {}, 'الصنف'), item.el), h('div', { class: 'field' }, h('label', {}, 'من مخزن'), from.el), h('div', { class: 'field' }, h('label', {}, 'إلى مخزن'), to.el), q.el, dt.el, nt.el),
    foot: [h('button', { class: 'btn primary', onclick: async () => {
      if (!item.get() || !from.get() || !to.get()) return bad('اختار الصنف والمخزنين');
      try { await call('stock_transfer', { itemId: Number(item.get()), fromWh: Number(from.get()), toWh: Number(to.get()), qty: Number(st.qty), date: st.date, notes: st.notes }); md.close(); ok('اتعمل التحويل'); } catch (e) { bad(e); }
    } }, 'تحويل'), h('button', { class: 'btn', onclick: () => md.close() }, 'إلغاء')],
  });
}

// ───────── اليوميات والمصروفات ─────────
export async function journalPage(main, tab = 'journal') {
  const tabs = h('div', { class: 'tabs' });
  const body = h('div');
  main.append(h('div', { class: 'page-head' }, h('h2', {}, '📒 اليوميات والمصروفات'),
    h('div', { class: 'actions' },
      h('button', { class: 'btn', onclick: () => ctx.go('#/payments/new?direction=in&party_type=client') }, '💰 تحصيل من عميل'),
      h('button', { class: 'btn', onclick: () => ctx.go('#/payments/new?direction=out&party_type=supplier') }, '💸 سداد لمورد'),
      h('button', { class: 'btn primary', onclick: () => ctx.go('#/expenses/new') }, '+ مصروف'))), tabs, body);
  const T = {
    journal: ['اليومية (حركة الخزينة)', journalTab],
    expenses: ['المصروفات', (b) => listPage(b, 'expenses')],
    payments: ['التحصيل والمدفوعات', (b) => listPage(b, 'payments')],
  };
  if (!ctx.canSeeCost()) delete T.journal;
  const btns = Object.entries(T).map(([k, [label]]) => h('button', { onclick: () => show(k) }, label));
  tabs.append(...btns);
  const page = { title: 'اليوميات' };
  async function show(k) {
    btns.forEach((b, i) => b.classList.toggle('active', Object.keys(T)[i] === k));
    body.innerHTML = '';
    const cur = (await T[k][1](body)) || {};
    ctx.setPage({ ...page, ...cur, title: 'اليوميات والمصروفات' });
  }
  await show(T[tab] ? tab : Object.keys(T)[0]);
  return ctx.page;
}

async function journalTab(body) {
  const out = h('div');
  let d;
  const pb = periodBar(() => load());
  body.append(pb.el, out);
  const cols = [{ key: 'date', label: 'التاريخ' }, { key: 'kind', label: 'النوع' }, { key: 'party', label: 'الطرف' }, { key: 'description', label: 'البيان' }, { key: 'method', label: 'الدفع', type: 'map', map: MAPS.method }, { key: 'cash_in', label: 'وارد', type: 'money', sum: true }, { key: 'cash_out', label: 'منصرف', type: 'money', sum: true }, { key: 'balance', label: 'الرصيد', type: 'money', signed: true }];
  async function load() {
    try { d = await call('report_journal', { from: pb.st.from, to: pb.st.to }); } catch (e) { return bad(e); }
    out.innerHTML = '';
    out.append(h('div', { class: 'kpis' }, kpi('رصيد أول الفترة', d.opening), kpi('إجمالي الوارد', d.total_in, '', 'good'), kpi('إجمالي المنصرف', d.total_out, '', 'bad'), kpi('رصيد آخر الفترة', d.closing)),
      table(cols, d.rows, { sortable: false, onRow: (r) => ctx.go(r.src === 'payment' ? `#/payments/${r.id}` : `#/expenses/${r.id}`) }));
  }
  await load();
  return {
    print: () => preview(reportHtml('اليومية (حركة الخزينة)', cols, d.rows, { metaPairs: [['من', pb.st.from], ['إلى', pb.st.to]], summary: [['رصيد أول الفترة', d.opening], ['الوارد', d.total_in], ['المنصرف', d.total_out], ['رصيد آخر الفترة', d.closing, true]] })),
    view: () => preview(reportHtml('اليومية', cols, d.rows)),
    exportExcel: () => exportExcel('اليومية', cols, d.rows),
  };
}

export { ENTITIES };
