// أقسام إضافية تحت نموذج كل شاشة (البيانات المرتبطة).
import { call, lookups } from './api.js';
import { ctx } from './ctx.js';
import { h, table, fmt, fmtQ, bad, ok, modal, form, confirmBox, field, refOptions } from './ui.js';
import { DOCS, MAPS, ENTITIES } from './defs.js';
import { preview, reportHtml } from './print.js';
import { statementDialog } from './reports.js';

const card = (title, ...kids) => h('div', { class: 'card' }, h('h3', {}, title), ...kids);
const docCols = (k) => DOCS[k].cols.filter((c) => !c.costOnly || ctx.canSeeCost());

export async function clients(box, rec) {
  const [quotes, sales, projects] = await Promise.all([
    call('db_list', { entity: 'quotations', query: { filters: { client_id: rec.id } } }),
    call('db_list', { entity: 'sales', query: { filters: { client_id: rec.id } } }),
    call('db_list', { entity: 'projects', query: { filters: { client_id: rec.id } } }),
  ]);
  box.append(h('div', { class: 'card' }, h('div', { class: 'row' },
    h('div', { class: 'grow' }, h('b', {}, 'رصيد العميل (عليه): '), h('span', { class: `num ${rec.balance < 0 ? 'neg' : ''}`, style: { fontSize: '20px', fontWeight: 800 } }, fmt(rec.balance)), ' ', ctx.cur()),
    h('button', { class: 'btn', onclick: () => statementDialog('client', rec.id) }, '📄 كشف حساب'),
    h('button', { class: 'btn', onclick: () => ctx.go(`#/payments/new?party_type=client&direction=in&client_id=${rec.id}`) }, '💰 تحصيل'),
    h('button', { class: 'btn primary', onclick: () => ctx.go(`#/quotations/new?client_id=${rec.id}`) }, '+ عرض سعر جديد'))));
  box.append(card(`📐 عروض الأسعار (${quotes.length})`, table(docCols('quotation'), quotes, { onRow: (r) => ctx.go(`#/quotations/${r.id}`) })));
  box.append(card(`🏗️ المشروعات (${projects.length})`, table(ENTITIES.projects.cols, projects, { onRow: (r) => ctx.go(`#/projects/${r.id}`) })));
  if (sales.length) box.append(card(`🧾 فواتير المبيعات (${sales.length})`, table(docCols('sales'), sales, { onRow: (r) => ctx.go(`#/sales/${r.id}`) })));
}

export async function suppliers(box, rec) {
  const [prices, purch, rfqs] = await Promise.all([
    ctx.canSeeCost() ? call('db_list', { entity: 'approved_prices', query: { filters: { supplier_id: rec.id } } }) : [],
    call('db_list', { entity: 'purchases', query: { filters: { supplier_id: rec.id } } }),
    call('db_list', { entity: 'rfqs', query: { filters: { supplier_id: rec.id } } }),
  ]);
  box.append(h('div', { class: 'card' }, h('div', { class: 'row' },
    h('div', { class: 'grow' }, h('b', {}, 'رصيد المورد (له): '), h('span', { class: 'num', style: { fontSize: '20px', fontWeight: 800 } }, fmt(rec.balance)), ' ', ctx.cur()),
    h('button', { class: 'btn', onclick: () => statementDialog('supplier', rec.id) }, '📄 كشف حساب'),
    h('button', { class: 'btn', onclick: () => ctx.go(`#/payments/new?party_type=supplier&direction=out&supplier_id=${rec.id}`) }, '💸 سداد'),
    h('button', { class: 'btn', onclick: () => ctx.go(`#/rfqs/new?supplier_id=${rec.id}`) }, '📨 طلب أسعار'),
    h('button', { class: 'btn primary', onclick: () => ctx.go(`#/approved_prices/new?supplier_id=${rec.id}`) }, '+ سعر معتمد'))));
  if (ctx.canSeeCost()) box.append(card(`🏷️ الأسعار المعتمدة (${prices.length})`, table(ENTITIES.approved_prices.cols, prices, { onRow: (r) => ctx.go(`#/approved_prices/${r.id}`) })));
  box.append(card(`📨 طلبات الأسعار (${rfqs.length})`, table(docCols('rfq'), rfqs, { onRow: (r) => ctx.go(`#/rfqs/${r.id}`) })));
  box.append(card(`🛒 المشتريات (${purch.length})`, table(docCols('purchase'), purch, { onRow: (r) => ctx.go(`#/purchases/${r.id}`) })));
}

export async function items(box, rec, { reload }) {
  const seeCost = ctx.canSeeCost();
  // ملخص التكلفة
  box.append(h('div', { class: 'kpis' },
    seeCost ? h('div', { class: 'kpi' }, h('div', { class: 'l' }, 'التكلفة الحالية للوحدة'), h('div', { class: 'v' }, fmt(rec.current_cost)), h('div', { class: 's' }, rec.kind === 'composite' ? 'من تحليل السعر' : 'أقل سعر معتمد ساري أو السعر اليدوي')) : null,
    seeCost && rec.kind === 'material' ? h('div', { class: 'kpi' }, h('div', { class: 'l' }, 'متوسط تكلفة المخزون'), h('div', { class: 'v' }, fmt(rec.avg_cost))) : null,
    rec.kind === 'material' ? h('div', { class: 'kpi' }, h('div', { class: 'l' }, 'الرصيد الحالي'), h('div', { class: 'v' }, `${fmtQ(rec.stock)} ${rec.unit || ''}`), h('div', { class: 's' }, `حد الطلب: ${fmtQ(rec.min_stock)}`)) : null));

  if (rec.kind === 'composite' && seeCost) {
    const an = await call('item_analysis', { id: rec.id });
    const cols = [
      { key: 'component_code', label: 'الكود' }, { key: 'component_name', label: 'المكوّن' }, { key: 'component_kind', label: 'النوع', type: 'map', map: MAPS.itemKind },
      { key: 'component_unit', label: 'الوحدة' }, { key: 'qty', label: 'الكمية لكل وحدة', type: 'qty' }, { key: 'waste_pct', label: 'هالك %', type: 'pct' },
      { key: 'effective_qty', label: 'الكمية الفعلية', type: 'qty' }, { key: 'unit_cost', label: 'تكلفة الوحدة', type: 'money' }, { key: 'amount', label: 'القيمة', type: 'money', sum: true },
      { key: '_a', label: '', render: (r) => h('div', { class: 'row' },
        h('button', { class: 'btn sm', onclick: () => compDialog(rec, r, reload) }, 'تعديل'),
        h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmBox('تشيل المكوّن ده من التحليل؟', { danger: true, okText: 'حذف' })) { await call('db_delete', { entity: 'item_components', id: r.id }); reload(); } } }, '×')) },
    ];
    const byKind = Object.entries(an.by_kind || {}).map(([k, v]) => `${MAPS.itemKind[k] || k}: ${fmt(v)}`).join(' — ');
    box.append(card('🧮 تحليل سعر البند (مكونات الوحدة الواحدة)',
      h('div', { class: 'formula', style: { marginBottom: '10px' } }, 'تكلفة البند = Σ (تكلفة المكوّن × الكمية لكل وحدة × (1 + الهالك%)). للعمالة والمعدات: الكمية = يوم لكل وحدة = 1 ÷ الإنتاجية اليومية. مثال: لو الطقم بيخلص 20 م² في اليوم، الكمية = 0.05 يوم.'),
      table(cols, an.components, { sortable: false, empty: 'مفيش مكونات. ضيف خامات وعمالة ومعدات.' }),
      h('div', { class: 'row', style: { marginTop: '10px' } },
        h('button', { class: 'btn primary', onclick: () => compDialog(rec, null, reload) }, '+ إضافة مكوّن'),
        h('span', { class: 'muted' }, byKind),
        h('span', { class: 'grow' }),
        h('b', {}, `إجمالي تكلفة الوحدة: ${fmt(an.total)} ${ctx.cur()}`),
        h('button', { class: 'btn', onclick: () => preview(reportHtml(`تحليل سعر: ${rec.code} — ${rec.name} (لكل ${rec.unit || 'وحدة'})`, cols.slice(0, -1), an.components, { summary: [['إجمالي تكلفة الوحدة', an.total, true]] })) }, '🖨️ طباعة التحليل'))));
  }
  if (seeCost && rec.kind !== 'composite') {
    const prices = await call('db_list', { entity: 'approved_prices', query: { filters: { item_id: rec.id } } });
    box.append(card(`🏷️ أسعار الموردين المعتمدة (${prices.length})`,
      table(ENTITIES.approved_prices.cols.filter((c) => c.key !== 'item_code' && c.key !== 'item_name'), prices, { onRow: (r) => ctx.go(`#/approved_prices/${r.id}`), empty: 'مفيش أسعار معتمدة، التكلفة هتتاخد من السعر اليدوي.' }),
      h('div', { style: { marginTop: '10px' } }, h('button', { class: 'btn primary', onclick: () => ctx.go(`#/approved_prices/new?item_id=${rec.id}`) }, '+ سعر معتمد جديد'))));
  }
  if (rec.kind === 'material') {
    const moves = await call('db_list', { entity: 'stock_moves', query: { filters: { item_id: rec.id }, limit: 200 } });
    box.append(card(`🔁 حركات المخزون (آخر ${moves.length})`, table(ENTITIES.stock_moves.cols.filter((c) => !['item_code', 'item_name'].includes(c.key)), moves, { onRow: (r) => ctx.go(`#/stock_moves/${r.id}`) }),
      h('div', { style: { marginTop: '10px' } }, h('button', { class: 'btn', onclick: () => ctx.go(`#/stock_moves/new?item_id=${rec.id}`) }, '+ حركة مخزنية'))));
  }
}

async function compDialog(item, row, reload) {
  const defs = [
    { key: 'component_id', label: 'المكوّن (خامة / عمالة / معدات / بند آخر)', type: 'ref', ref: 'items', refFilter: (r) => r.id !== item.id, required: true, span: 2 },
    { key: 'qty', label: 'الكمية لكل وحدة من البند', type: 'qty', required: true },
    { key: 'waste_pct', label: 'نسبة الهالك %', type: 'percent' },
    { key: 'notes', label: 'ملاحظات', span: 'all' },
  ];
  const frm = form(defs, row || { waste_pct: 0 });
  const md = modal({
    title: row ? 'تعديل مكوّن' : 'إضافة مكوّن',
    body: frm.el,
    foot: [h('button', { class: 'btn primary', onclick: async () => {
      if (!frm.validate()) return;
      try { await call('db_save', { entity: 'item_components', record: { ...frm.values(), item_id: item.id, id: row?.id || 0 } }); md.close(); ok('اتحفظ'); reload(); } catch (e) { bad(e); }
    } }, 'حفظ'), h('button', { class: 'btn', onclick: () => md.close() }, 'إلغاء')],
  });
}

export async function projects(box, rec) {
  const canMgr = ctx.canSeeCost();
  const exs = await call('db_list', { entity: 'extracts', query: { filters: { project_id: rec.id } } });
  box.append(h('div', { class: 'card' }, h('div', { class: 'row' },
    h('button', { class: 'btn primary', onclick: () => ctx.go(`#/extracts/new?project_id=${rec.id}`) }, '+ مستخلص جديد'),
    h('button', { class: 'btn', onclick: () => ctx.go(`#/stock_moves/new?move_type=issue&project_id=${rec.id}`) }, '📤 صرف خامات للمشروع'),
    h('button', { class: 'btn', onclick: () => ctx.go(`#/expenses/new?project_id=${rec.id}`) }, '💸 مصروف على المشروع'),
    h('button', { class: 'btn', onclick: () => ctx.go(`#/purchases/new?project_id=${rec.id}`) }, '🛒 مشتريات للمشروع'),
    h('button', { class: 'btn', onclick: () => ctx.go(`#/payments/new?party_type=client&direction=in&client_id=${rec.client_id || ''}&project_id=${rec.id}`) }, '💰 تحصيل'),
    rec.quotation_id ? h('button', { class: 'btn', onclick: () => ctx.go(`#/quotations/${rec.quotation_id}`) }, '📐 المقايسة') : null)));
  if (canMgr) {
    const r = await call('report_project', { id: rec.id });
    const k = (l, v, s, cls = '') => h('div', { class: `kpi ${cls}` }, h('div', { class: 'l' }, l), h('div', { class: 'v' }, fmt(v)), s ? h('div', { class: 's' }, s) : null);
    box.append(card('📊 المقدّر مقابل الفعلي',
      h('div', { class: 'kpis' },
        k('قيمة التعاقد', rec.contract_value),
        k('التكلفة المقدّرة', r.estimated_cost, 'من المقايسة'),
        k('الربح المتوقع', r.estimated_profit, '', r.estimated_profit >= 0 ? 'good' : 'bad'),
        k('المنفّذ (مستخلصات)', r.billed, `نسبة الإنجاز ${fmt(r.progress_pct)}%`),
        k('التكلفة الفعلية', r.actual_cost, `المفروض للمنفّذ: ${fmt(r.earned_cost)}`),
        k('الربح الفعلي حتى الآن', r.actual_profit, '', r.actual_profit >= 0 ? 'good' : 'bad'),
        k('انحراف التكلفة', r.cost_variance, r.cost_variance >= 0 ? 'أقل من المقدّر ✓' : 'أعلى من المقدّر ⚠', r.cost_variance >= 0 ? 'good' : 'bad'),
        k('المحصّل', r.collected, `المحتجز (ضمان): ${fmt(r.retention_held)}`)),
      h('div', { class: 'formula' }, 'نسبة الإنجاز = المنفّذ ÷ قيمة التعاقد. التكلفة المفروضة للمنفّذ = التكلفة المقدّرة × نسبة الإنجاز. الانحراف = المفروض − الفعلي (موجب = وفّرت). التكلفة الفعلية = مشتريات على المشروع + صرف خامات + مصروفات + تكلفة مبيعات المشروع.'),
      h('div', { class: 'two-col', style: { marginTop: '12px' } },
        table([{ key: 'k', label: 'بند التكلفة الفعلية' }, { key: 'v', label: 'المبلغ', type: 'money', sum: true }], [
          { k: 'مشتريات مباشرة', v: r.direct_purchases }, { k: 'صرف من المخزن', v: r.stock_issues }, { k: 'تكلفة مبيعات للمشروع', v: r.sales_cost },
          ...r.expenses.map((e) => ({ k: `مصروفات: ${e.category}`, v: e.amount }))], { sortable: false }),
        h('div', {}, h('button', { class: 'btn', onclick: () => preview(reportHtml(`تقرير مشروع: ${rec.name}`, [{ key: 'k', label: 'البند' }, { key: 'v', label: 'القيمة', type: 'money' }], [
          { k: 'قيمة التعاقد', v: rec.contract_value }, { k: 'التكلفة المقدّرة', v: r.estimated_cost }, { k: 'الربح المتوقع', v: r.estimated_profit },
          { k: 'المنفّذ', v: r.billed }, { k: 'نسبة الإنجاز %', v: r.progress_pct }, { k: 'التكلفة الفعلية', v: r.actual_cost },
          { k: 'التكلفة المفروضة للمنفّذ', v: r.earned_cost }, { k: 'انحراف التكلفة', v: r.cost_variance }, { k: 'الربح الفعلي', v: r.actual_profit },
          { k: 'المحصّل', v: r.collected }, { k: 'المحتجز', v: r.retention_held }], { metaPairs: [['العميل', rec.client_name], ['الموقع', rec.location], ['الحالة', MAPS.projStatus[rec.status]]] })) }, '🖨️ طباعة تقرير المشروع')))));
  }
  box.append(card(`📑 المستخلصات (${exs.length})`, table(docCols('extract'), exs, { onRow: (x) => ctx.go(`#/extracts/${x.id}`) })));
}

export async function employees(box, rec) {
  const exp = await call('db_list', { entity: 'expenses', query: { filters: { employee_id: rec.id } } });
  box.append(card(`💵 المنصرف للموظف (${exp.length})`,
    table(ENTITIES.expenses.cols.filter((c) => c.key !== 'employee_name'), exp, { onRow: (r) => ctx.go(`#/expenses/${r.id}`) }),
    h('div', { style: { marginTop: '10px' } }, h('button', { class: 'btn primary', onclick: () => ctx.go(`#/expenses/new?employee_id=${rec.id}&category=${encodeURIComponent('رواتب')}&amount=${rec.salary || 0}`) }, '+ صرف راتب / سلفة'))));
}

export async function warehouses(box, rec) {
  const inv = await call('report_inventory', { warehouseId: rec.id });
  const cols = [{ key: 'code', label: 'الكود' }, { key: 'name', label: 'الصنف' }, { key: 'unit', label: 'الوحدة' }, { key: 'stock', label: 'الرصيد', type: 'qty' }, { key: 'avg_cost', label: 'متوسط التكلفة', type: 'money' }, { key: 'value', label: 'القيمة', type: 'money', sum: true }];
  box.append(card('📦 أرصدة المخزن', table(cols, inv.rows.filter((r) => r.stock !== 0), { onRow: (r) => ctx.go(`#/items/${r.id}`) })));
}

export { field, refOptions, lookups };
