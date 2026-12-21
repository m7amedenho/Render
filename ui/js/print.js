// الطباعة: عرض السعر، المقايسة الداخلية، الفواتير، المستخلصات، التقارير.
import { ctx } from './ctx.js';
import { h, esc, fmt, fmtQ, amountWords, modal, today } from './ui.js';
import { MAPS, DOCS } from './defs.js';
import { iconizeHtml } from './icons.js';

/** onDark = true للخلفيات الغامقة (الشريط العلوي) */
export function logoHtml(cls = 'lg', onDark = false) {
  if (ctx.settings.logo) return `<img class="${cls}" src="${ctx.settings.logo}" alt="logo">`;
  return `<img class="${cls} logo-mark" src="img/logo-${onDark ? 'white' : 'navy'}.png" alt="Render">`;
}

export function companyHeader() {
  const s = ctx.settings;
  const lines = [s.company_activity, s.company_address, [s.company_phone && `ت: ${s.company_phone}`, s.company_email].filter(Boolean).join(' — '),
    [s.company_tax_no && `رقم ضريبي: ${s.company_tax_no}`, s.company_cr && `سجل تجاري: ${s.company_cr}`].filter(Boolean).join(' — ')].filter(Boolean);
  return `<div class="dh"><div class="co"><h1>${esc(s.company_name || 'Render')}</h1>${lines.map((l) => `<div>${esc(l)}</div>`).join('')}</div>${logoHtml()}</div>`;
}

function footer() {
  const s = ctx.settings;
  return `<div class="foot">${esc(s.print_footer || '')} ${s.print_footer ? ' — ' : ''}طُبع بتاريخ ${today()} بواسطة ${esc(ctx.user?.full_name || ctx.user?.username || '')}</div>`;
}

function wrap(inner) {
  return `<div class="doc" style="--pc:${esc(ctx.settings.print_color || '#fbb321')}">${inner}</div>`;
}

const meta = (pairs) => `<div class="meta">${pairs.filter((p) => p[1] !== undefined && p[1] !== null && p[1] !== '').map(([k, v]) => `<div><b>${esc(k)}:</b>${esc(v)}</div>`).join('')}</div>`;
const tr = (cells) => `<tr>${cells.join('')}</tr>`;
const td = (v, n = false, cls = '') => `<td class="${n ? 'n' : ''} ${cls}">${v}</td>`;

/**
 * opts.internal = true → نسخة داخلية فيها التكلفة والربح لكل بند.
 */
export function docHtml(kind, doc, opts = {}) {
  const def = DOCS[kind];
  const hd = doc.header || {};
  const t = doc.totals || {};
  const L = doc.lines || [];
  const cur = ctx.cur();
  let title = opts.title || def.printTitle;
  if (kind === 'quotation' && opts.internal) title = 'تحليل تكلفة المقايسة (داخلي)';
  let out = companyHeader();
  out += `<div class="dt"><h2>${esc(title)}</h2></div>`;
  if (kind === 'quotation') {
    out += meta([
      ['رقم العرض', `${hd.number}${hd.version > 1 ? ` (إصدار ${hd.version})` : ''}`], ['التاريخ', hd.date],
      ['السادة', hd.client_name], ['المشروع', hd.project_name],
      ['الموضوع', hd.title], ['نطاق العمل', MAPS.scope[hd.scope]],
      ['صلاحية العرض', hd.validity_days ? `${hd.validity_days} يوم` : ''], ['العملة', cur],
    ]);
    if (!opts.internal) out += '<p style="margin:4px 0 10px">تحية طيبة وبعد، يسعدنا أن نتقدم لسيادتكم بعرض أسعارنا التالي:</p>';
    const head = opts.internal
      ? ['م', 'البيان', 'الوحدة', 'الكمية', 'تكلفة الوحدة', 'إجمالي التكلفة', 'سعر الوحدة', 'الإجمالي', 'الربح']
      : ['م', 'البيان', 'الوحدة', 'الكمية', 'سعر الوحدة', 'الإجمالي'];
    const numCols = opts.internal ? 6 : 3;
    out += `<table><thead><tr>${head.map((x, i) => `<th class="${i >= 3 ? 'n' : ''}">${x}</th>`).join('')}</tr></thead><tbody>`;
    let sec = null, n = 0, secAmt = 0, secCost = 0;
    const closeSec = () => {
      if (sec) out += `<tr class="sub"><td colspan="${head.length - (opts.internal ? 4 : 1)}">إجمالي ${esc(sec)}</td>${opts.internal ? td(fmt(secCost), true) + td('') : ''}${td(fmt(secAmt), true)}${opts.internal ? td(fmt(secAmt - secCost), true) : ''}</tr>`;
    };
    for (const l of L) {
      const s = l.section || '';
      if (s !== (sec ?? '')) {
        closeSec();
        sec = s || null; secAmt = 0; secCost = 0;
        if (s) out += `<tr class="sec"><td colspan="${head.length}">${esc(s)}</td></tr>`;
      }
      n += 1; secAmt += Number(l.amount) || 0; secCost += Number(l.cost_amount) || 0;
      const desc = `${esc(l.description || '')}${l.notes ? `<div style="color:#666;font-size:11px">${esc(l.notes)}</div>` : ''}`;
      out += opts.internal
        ? tr([td(n), td(desc), td(esc(l.unit || '')), td(fmtQ(l.qty), true), td(fmt(l.unit_cost), true), td(fmt(l.cost_amount), true), td(fmt(l.unit_price), true), td(fmt(l.amount), true), td(fmt(l.line_profit), true, l.line_profit < 0 ? 'neg' : '')])
        : tr([td(n), td(desc), td(esc(l.unit || '')), td(fmtQ(l.qty), true), td(fmt(l.unit_price), true), td(fmt(l.amount), true)]);
    }
    closeSec();
    out += '</tbody></table>';
    void numCols;
    const rows = [['الإجمالي', t.subtotal]];
    if (Number(t.discount)) rows.push(['الخصم', -t.discount], ['الإجمالي بعد الخصم', t.taxable]);
    if (Number(hd.vat_pct)) rows.push([`ضريبة القيمة المضافة ${fmt(hd.vat_pct, 0)}%`, t.vat_amount]);
    out += `<table class="tot">${rows.map(([k, v]) => tr([td(k), td(fmt(v), true)])).join('')}${tr([td('الإجمالي النهائي'), td(`${fmt(t.total)} ${esc(cur)}`, true)]).replace('<tr>', '<tr class="g">')}</table>`;
    out += `<div class="words">${esc(amountWords(t.total))}</div>`;
    if (Number(hd.advance_pct) || Number(hd.retention_pct)) {
      out += '<p>';
      if (Number(hd.advance_pct)) out += `الدفعة المقدمة ${fmt(hd.advance_pct, 0)}% = <b>${fmt(t.advance_amount)}</b> ${esc(cur)}. `;
      if (Number(hd.retention_pct)) out += `ضمان أعمال (محتجز) ${fmt(hd.retention_pct, 0)}% = <b>${fmt(t.retention_amount)}</b> ${esc(cur)}.`;
      out += '</p>';
    }
    if (opts.internal) {
      out += `<table class="tot">${[
        ['إجمالي التكلفة المباشرة', t.total_cost], ['المصاريف الإدارية %', hd.overhead_pct], ['نسبة الربح %', hd.profit_pct],
        ['صافي الربح (قبل الضريبة)', t.profit], ['هامش الربح من البيع %', t.margin_pct], ['نسبة الربح على التكلفة %', t.markup_pct],
      ].map(([k, v]) => tr([td(k), td(fmt(v), true)])).join('')}</table>`;
      out += '<div class="terms">المعادلة: سعر الوحدة = تكلفة الوحدة × (1 + المصاريف الإدارية%) × (1 + الربح%)، إلا البنود المثبّت سعرها يدوياً.</div>';
    }
    const terms = [hd.payment_terms && `شروط الدفع: ${hd.payment_terms}`, hd.delivery_terms && `مدة ومكان التنفيذ: ${hd.delivery_terms}`, hd.terms].filter(Boolean).join('\n\n');
    if (terms && !opts.internal) out += `<div class="terms"><b>الشروط والأحكام</b>\n${esc(terms)}</div>`;
  } else if (kind === 'extract') {
    out += meta([['رقم المستخلص', hd.number], ['التاريخ', hd.date], ['المشروع', hd.project_name], ['العميل', hd.client_name], ['عرض السعر', hd.quotation_number], ['الحالة', MAPS.exStatus[hd.status]]]);
    const head = ['م', 'البيان', 'الوحدة', 'كمية التعاقد', 'السعر', 'الكمية السابقة', 'الكمية الحالية', 'الكمية التراكمية', 'نسبة الإنجاز', 'قيمة الحالي', 'القيمة التراكمية'];
    out += `<table><thead><tr>${head.map((x, i) => `<th class="${i >= 3 ? 'n' : ''}">${x}</th>`).join('')}</tr></thead><tbody>`;
    L.forEach((l, i) => { out += tr([td(i + 1), td(esc(l.description || '')), td(esc(l.unit || '')), td(fmtQ(l.contract_qty), true), td(fmt(l.unit_price), true), td(fmtQ(l.prev_qty), true), td(fmtQ(l.current_qty), true), td(fmtQ(l.cum_qty), true), td(`${fmt(l.progress_pct, 1)}%`, true), td(fmt(l.current_amount), true), td(fmt(l.cum_amount), true)]); });
    out += '</tbody></table>';
    const rows = [
      ['إجمالي الأعمال حتى تاريخه', t.gross_to_date], ['يخصم: الأعمال السابقة', -t.previous_amount], ['قيمة أعمال هذا المستخلص', t.current_amount],
      [`ضريبة ${fmt(hd.vat_pct, 0)}%`, t.vat_amount], [`يخصم: استقطاع الدفعة المقدمة ${fmt(hd.advance_deduct_pct, 0)}%`, -t.advance_deduct],
      [`يخصم: ضمان الأعمال ${fmt(hd.retention_pct, 0)}%`, -t.retention_amount], ['يخصم: خصومات أخرى', -t.other_deductions],
    ];
    out += `<table class="tot">${rows.map(([k, v]) => tr([td(k), td(fmt(v), true)])).join('')}<tr class="g">${td('الصافي المستحق')}${td(`${fmt(t.net)} ${esc(cur)}`, true)}</tr></table>`;
    out += `<div class="words">${esc(amountWords(t.net))}</div>`;
  } else {
    const party = kind === 'sales' ? ['العميل', hd.client_name] : ['المورد', hd.supplier_name];
    out += meta([
      [kind === 'rfq' ? 'رقم الطلب' : 'الرقم', hd.number], ['التاريخ', hd.date], party, ['المشروع', hd.project_name],
      kind === 'purchase' ? ['فاتورة المورد', hd.supplier_invoice_no] : kind === 'rfq' ? ['آخر موعد للرد', hd.due_date] : ['تاريخ الاستحقاق', hd.due_date],
      kind === 'purchase' ? ['المخزن', hd.warehouse_name] : ['', ''],
    ]);
    if (kind === 'rfq') out += '<p>السادة / ' + esc(hd.supplier_name || '') + '، تحية طيبة وبعد، برجاء موافاتنا بأفضل أسعاركم ومدة التوريد للأصناف التالية:</p>';
    const head = ['م', 'الكود', 'البيان', 'الوحدة', 'الكمية', 'السعر', 'الإجمالي'];
    out += `<table><thead><tr>${head.map((x, i) => `<th class="${i >= 4 ? 'n' : ''}">${x}</th>`).join('')}</tr></thead><tbody>`;
    const blankPrices = kind === 'rfq' && opts.blank;
    L.forEach((l, i) => { out += tr([td(i + 1), td(esc(l.item_code || '')), td(esc(l.description || '') + (l.notes ? `<div style="color:#666;font-size:11px">${esc(l.notes)}</div>` : '')), td(esc(l.unit || '')), td(fmtQ(l.qty), true), td(blankPrices ? '' : fmt(l.unit_price), true), td(blankPrices ? '' : fmt(l.amount), true)]); });
    out += '</tbody></table>';
    if (!blankPrices) {
      const rows = [['الإجمالي', t.subtotal]];
      if (Number(t.discount)) rows.push(['الخصم', -t.discount], ['بعد الخصم', t.taxable]);
      if (Number(hd.vat_pct)) rows.push([`ضريبة ${fmt(hd.vat_pct, 0)}%`, t.vat_amount]);
      out += `<table class="tot">${rows.map(([k, v]) => tr([td(k), td(fmt(v), true)])).join('')}<tr class="g">${td('الإجمالي النهائي')}${td(`${fmt(t.total)} ${esc(cur)}`, true)}</tr></table>`;
      out += `<div class="words">${esc(amountWords(t.total))}</div>`;
    }
    if (hd.notes) out += `<div class="terms"><b>ملاحظات:</b> ${esc(hd.notes)}</div>`;
  }
  const sigs = kind === 'quotation' ? ['إعداد', 'مراجعة', ctx.settings.print_signature || 'المدير العام']
    : kind === 'extract' ? ['المهندس المشرف', 'مندوب العميل', ctx.settings.print_signature || 'المدير العام']
      : kind === 'sales' ? ['المستلم', 'المحاسب', ctx.settings.print_signature || 'المدير العام']
        : ['أمين المخزن', 'المشتريات', ctx.settings.print_signature || 'المدير العام'];
  out += `<div class="sign">${sigs.map((s) => `<div>${esc(s)}</div>`).join('')}</div>`;
  out += footer();
  return wrap(out);
}

/** تقرير جدول عام */
export function reportHtml(title, cols, rows, { metaPairs = [], summary = [], note = '' } = {}) {
  const isNum = (c) => ['money', 'num', 'qty', 'pct'].includes(c.type);
  const val = (c, r) => {
    const v = r[c.key];
    if (c.print) return esc(c.print(r));
    if (c.type === 'money' || c.type === 'num') return fmt(v);
    if (c.type === 'qty') return fmtQ(v);
    if (c.type === 'pct') return `${fmt(v)}%`;
    if ((c.type === 'map' || c.type === 'pill') && c.map) return esc(c.map[v] || v || '');
    if (c.type === 'bool') return Number(v) === 1 ? '✓' : '—';
    return esc(v ?? '');
  };
  let out = companyHeader() + `<div class="dt"><h2>${esc(title)}</h2></div>`;
  if (metaPairs.length) out += meta(metaPairs);
  out += `<table><thead><tr>${cols.map((c) => `<th class="${isNum(c) ? 'n' : ''}">${esc(c.label)}</th>`).join('')}</tr></thead><tbody>`;
  for (const r of rows) out += `<tr>${cols.map((c) => `<td class="${isNum(c) ? 'n' : ''} ${c.signed && Number(r[c.key]) < 0 ? 'neg' : ''}">${val(c, r)}</td>`).join('')}</tr>`;
  if (cols.some((c) => c.sum)) out += `<tr class="sub">${cols.map((c, i) => `<td class="${isNum(c) ? 'n' : ''}">${c.sum ? fmt(rows.reduce((s, r) => s + (Number(r[c.key]) || 0), 0)) : i === 0 ? `الإجمالي (${rows.length})` : ''}</td>`).join('')}</tr>`;
  out += '</tbody></table>';
  if (summary.length) out += `<table class="tot">${summary.map(([k, v, g]) => `<tr class="${g ? 'g' : ''}">${td(esc(k))}${td(typeof v === 'number' ? fmt(v) : esc(v), true)}</tr>`).join('')}</table>`;
  if (note) out += `<div class="terms">${esc(note)}</div>`;
  out += footer();
  return wrap(out);
}

/** بطاقة سجل (اسم الحقل: القيمة) */
export function recordHtml(title, defs, rec) {
  const pairs = defs.filter((d) => d.key && !d.section).map((d) => {
    let v = rec[d.key];
    if (d.type === 'ref') v = rec[d.key.replace(/_id$/, '_name')] ?? v;
    if (d.type === 'select' && d.options) v = (d.options.find((o) => String(o[0]) === String(v)) || [])[1] ?? v;
    if (d.type === 'check') v = Number(v) === 1 ? 'نعم' : 'لا';
    if (['money', 'number'].includes(d.type) && v !== null && v !== '') v = fmt(v);
    return [d.label, v ?? ''];
  });
  return wrap(companyHeader() + `<div class="dt"><h2>${esc(title)}</h2></div>` + meta(pairs) + footer());
}

export function printNow(html) {
  const root = document.getElementById('print-root');
  root.innerHTML = iconizeHtml(`<div class="page">${html}</div>`);
  setTimeout(() => { window.print(); }, 60);
}

/** معاينة قبل الطباعة */
export function preview(html, title = 'معاينة الطباعة', extraButtons = []) {
  const paper = h('div', { class: 'paper', html });
  const md = modal({
    title,
    size: 'xwide',
    body: h('div', { class: 'preview-area' }, paper),
    foot: [
      h('button', { class: 'btn primary', onclick: () => printNow(html) }, '🖨️ طباعة / حفظ PDF'),
      ...extraButtons,
      h('span', { class: 'muted small grow' }, 'لحفظ PDF: اضغط طباعة واختار "Microsoft Print to PDF" أو "Save as PDF"'),
      h('button', { class: 'btn', onclick: () => md.close() }, 'إغلاق'),
    ],
  });
  return md;
}
