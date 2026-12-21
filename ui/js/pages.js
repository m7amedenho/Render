// الرئيسية، التقويم، الإعدادات، المستخدمين، الدليل، الاختصارات.
import { call, pickOpen, chooseFile, fileToDataUrl, lookups } from './api.js';
import { ctx } from './ctx.js';
import { h, table, fmt, bad, ok, form, modal, confirmBox, today, addDays, esc } from './ui.js';
import { MAPS, DOCS, ENTITIES, opts } from './defs.js';
import { logoHtml, preview, reportHtml } from './print.js';

const kpi = (l, v, s, cls = '', onclick) => h('div', { class: `kpi ${cls}`, style: onclick ? { cursor: 'pointer' } : {}, onclick }, h('div', { class: 'l' }, l), h('div', { class: 'v' }, typeof v === 'number' ? fmt(v) : v), s ? h('div', { class: 's' }, s) : null);

// ───────── الرئيسية ─────────
export async function dashboardPage(main) {
  const d = await call('report_dashboard');
  const s = ctx.settings;
  main.append(h('div', { class: 'page-head' }, h('h2', {}, `أهلاً ${ctx.user.full_name || ctx.user.username} 👋`), h('span', { class: 'crumb' }, new Date().toLocaleDateString('ar-EG', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })),
    h('div', { class: 'actions' },
      h('button', { class: 'btn primary', onclick: () => ctx.go('#/quotations/new') }, '+ مقايسة / عرض سعر'),
      h('button', { class: 'btn', onclick: () => ctx.go('#/sales/new') }, '+ فاتورة مبيعات'),
      h('button', { class: 'btn', onclick: () => ctx.go('#/purchases/new') }, '+ مشتريات'),
      h('button', { class: 'btn', onclick: () => ctx.go('#/expenses/new') }, '+ مصروف'))));

  // تنبيهات النسخ الاحتياطي
  const lastB = d.last_backup_at;
  const days = lastB ? Math.floor((Date.now() - new Date(lastB.replace(' ', 'T')).getTime()) / 86400000) : null;
  main.append(h('div', { class: `banner ${!lastB || days > 3 ? 'bad' : 'ok'}` },
    h('div', { class: 'grow' }, h('b', {}, 'النسخ الاحتياطي:'), lastB ? `آخر نسخة ${lastB} (من ${days} يوم)` : 'لا توجد نسخة احتياطية بعد.'),
    h('button', { class: 'btn primary', onclick: () => backupNow() }, '💾 نسخة احتياطية الآن')));
  if (!s.backup_dir) {
    main.append(h('div', { class: 'banner bad' }, h('div', { class: 'grow' }, h('b', {}, 'النسخة الاحتياطية خارج الجهاز:'), 'مفيش فولدر نسخ محدد. لو الجهاز باظ البيانات تضيع. حدّد فلاشة أو فولدر OneDrive / Google Drive، والبرنامج هياخد نسخة تلقائي كل يوم.'),
      h('button', { class: 'btn', onclick: () => chooseBackupDir() }, '📁 تحديد الفولدر')));
  }

  if (ctx.canSeeCost()) {
    main.append(h('div', { class: 'kpis' },
      kpi('إيرادات الشهر', d.month.revenue, 'مبيعات + مستخلصات', '', () => ctx.go('#/pnl')),
      kpi('صافي ربح الشهر', d.month.net_profit, `هامش ${fmt(d.month.net_margin_pct)}%`, d.month.net_profit >= 0 ? 'good' : 'bad', () => ctx.go('#/pnl')),
      kpi('مستحقات على العملاء', d.receivables, '', '', () => ctx.go('#/clients')),
      kpi('مستحقات للموردين', d.payables, '', '', () => ctx.go('#/suppliers')),
      kpi('قيمة المخزون', d.stock_value, '', '', () => ctx.go('#/inventory')),
      kpi('نسبة الفوز بالعروض', `${fmt(d.win_rate)}%`, `${d.won} مكسوب / ${d.lost} خسارة`, '', () => ctx.go('#/quotations'))));
  }

  const left = h('div');
  const right = h('div');
  main.append(h('div', { class: 'two-col' }, left, right));

  // خطوات البداية
  const c = d.counts;
  const steps = [
    ['راجع الإعدادات: بيانات الشركة، اللوجو، الضريبة، المستخدمين، وفولدر النسخ', c.settings_done && c.backup_dir, '#/settings'],
    ['ضيف الأصناف (واحد واحد أو من Excel) بأكوادها', c.items > 0, '#/items'],
    ['سجّل الموردين بفروعهم ومواعيدهم', c.suppliers > 0, '#/suppliers'],
    ['سجّل عروض أسعار الموردين واعتمد الأسعار', c.approved_prices > 0, '#/approved_prices'],
    ['سجّل العملاء وبياناتهم الضريبية', c.clients > 0, '#/clients'],
    ['اعمل أول مقايسة: الأقسام والبنود ← التسعير ← الطباعة ← الاعتماد', c.quotations > 0, '#/quotations/new'],
    ['ضيف مخازنك واللي فيها (رصيد أول المدة)', c.warehouses_custom > 1 || c.purchases > 0, '#/inventory'],
    ['سجّل المشتريات ووزّعها على المخازن والمشروعات', c.purchases > 0, '#/purchases'],
    ['المبيعات والتحصيل والمستخلصات', c.sales > 0 || c.payments > 0, '#/sales'],
    ['تابع الأرباح والخسائر واليومية', c.expenses > 0, '#/pnl'],
  ];
  const doneN = steps.filter((x) => x[1]).length;
  if (s.onboarding_hidden !== '1') {
    left.append(h('div', { class: 'card accent' }, h('h3', {}, `🚀 خطوات البداية (${doneN} من ${steps.length})`,
      h('button', { class: 'btn sm', style: { marginInlineStart: 'auto' }, onclick: () => ctx.go('#/guide') }, 'الدليل'),
      h('button', { class: 'btn sm', onclick: async () => { await call('settings_set', { values: { onboarding_hidden: '1' } }); ctx.settings.onboarding_hidden = '1'; ctx.go('#/dashboard?' + Date.now()); } }, 'إخفاء')),
    h('ol', { class: 'steps' }, steps.map(([t, done, link]) => h('li', { class: done ? 'done' : '' }, t, done ? null : h('button', { class: 'btn sm', onclick: () => ctx.go(link) }, 'روح للشاشة ←'))))));
  }

  left.append(h('div', { class: 'card' }, h('h3', {}, '📐 آخر عروض الأسعار'), table([
    { key: 'number', label: 'الرقم' }, { key: 'client_name', label: 'العميل' }, { key: 'title', label: 'الموضوع' }, { key: 'status', label: 'الحالة', type: 'pill', map: MAPS.qStatus }, { key: 'total', label: 'الإجمالي', type: 'money' },
  ], d.recent_quotations, { onRow: (r) => ctx.go(`#/quotations/${r.id}`), footer: false, sortable: false, empty: 'مفيش عروض لسه' })));

  right.append(h('div', { class: 'card' }, h('h3', {}, '📅 المواعيد الجاية', d.overdue_appointments ? h('span', { class: 'pill lost' }, `${d.overdue_appointments} متأخر`) : null,
    h('button', { class: 'btn sm', style: { marginInlineStart: 'auto' }, onclick: () => ctx.go('#/calendar') }, 'التقويم')),
  table([{ key: 'date', label: 'التاريخ' }, { key: 'time', label: 'الساعة' }, { key: 'title', label: 'الموعد' }, { key: 'client_name', label: 'العميل' }], d.upcoming, { onRow: (r) => ctx.go(`#/appointments/${r.id}`), footer: false, sortable: false, empty: 'مفيش مواعيد' })));
  if (d.expiring_quotations.length) {
    right.append(h('div', { class: 'card' }, h('h3', {}, '⏳ عروض صلاحيتها قربت تخلص (تابع مع العميل)'), table([{ key: 'number', label: 'الرقم' }, { key: 'client_name', label: 'العميل' }, { key: 'expires', label: 'تنتهي' }], d.expiring_quotations, { onRow: (r) => ctx.go(`#/quotations/${r.id}`), footer: false, sortable: false })));
  }
  if (d.rfq_due.length) {
    right.append(h('div', { class: 'card' }, h('h3', {}, '📨 طلبات أسعار مستنية رد'), table([{ key: 'number', label: 'الرقم' }, { key: 'supplier_name', label: 'المورد' }, { key: 'due_date', label: 'آخر موعد' }], d.rfq_due, { onRow: (r) => ctx.go(`#/rfqs/${r.id}`), footer: false, sortable: false })));
  }
  if (d.low_stock.length) {
    right.append(h('div', { class: 'card' }, h('h3', {}, '⚠ أصناف تحت حد الطلب'), table([{ key: 'code', label: 'الكود' }, { key: 'name', label: 'الصنف' }, { key: 'stock', label: 'الرصيد', type: 'qty', signed: true }, { key: 'min_stock', label: 'حد الطلب', type: 'qty' }], d.low_stock, { onRow: (r) => ctx.go(`#/items/${r.id}`), footer: false, sortable: false })));
  }
  return { title: 'الرئيسية' };
}

export async function chooseBackupDir() {
  const dir = await pickOpen({ directory: true, title: 'اختار فولدر النسخ الاحتياطي' });
  if (!dir) return;
  try {
    await call('settings_set', { values: { backup_dir: dir } });
    ctx.settings.backup_dir = dir;
    ok(`فولدر النسخ: ${dir}`);
    await backupNow();
  } catch (e) { bad(e); }
}

export async function backupNow() {
  try {
    if (!ctx.settings.backup_dir) {
      const dir = await pickOpen({ directory: true, title: 'اختار فين تتحفظ النسخة' });
      if (!dir) return;
      const p = await call('backup_create', { dir });
      ok(`اتعملت نسخة: ${p}`);
    } else {
      const p = await call('backup_create', {});
      ok(`اتعملت نسخة: ${p}`);
    }
    ctx.settings.last_backup_at = new Date().toLocaleString('sv-SE');
  } catch (e) { bad(e); }
}

// ───────── التقويم ─────────
export async function calendarPage(main) {
  let cur = new Date();
  cur.setDate(1);
  const grid = h('div', { class: 'cal' });
  const title = h('h3', { style: { margin: 0, minWidth: '180px', textAlign: 'center' } });
  main.append(h('div', { class: 'page-head' }, h('h2', {}, '📅 التقويم والمواعيد'), h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: () => ctx.go('#/appointments/new') }, '+ موعد جديد'))),
    h('div', { class: 'card' }, h('div', { class: 'row', style: { marginBottom: '12px', justifyContent: 'center' } },
      h('button', { class: 'btn', onclick: () => { cur.setMonth(cur.getMonth() + 1); draw(); } }, '← الشهر الجاي'),
      title,
      h('button', { class: 'btn', onclick: () => { cur.setMonth(cur.getMonth() - 1); draw(); } }, 'الشهر اللي فات →'),
      h('button', { class: 'btn sm', onclick: () => { cur = new Date(); cur.setDate(1); draw(); } }, 'النهارده')), grid),
    h('p', { class: 'muted small' }, 'اضغط على أي يوم لإضافة موعد. البرتقالي = مواعيد استحقاق تلقائية (نهاية صلاحية عروض، ردود موردين، استحقاق فواتير).'));
  async function draw() {
    const y = cur.getFullYear(), m = cur.getMonth();
    title.textContent = cur.toLocaleDateString('ar-EG', { month: 'long', year: 'numeric' });
    const first = new Date(y, m, 1);
    const start = new Date(first); start.setDate(1 - ((first.getDay() + 1) % 7)); // السبت أول الأسبوع
    const end = new Date(start); end.setDate(start.getDate() + 41);
    const from = start.toLocaleDateString('en-CA'), to = end.toLocaleDateString('en-CA');
    const [appts, quotes, rfqs, sales, purch] = await Promise.all([
      call('db_list', { entity: 'appointments', query: { date_from: from, date_to: to } }),
      call('db_list', { entity: 'quotations', query: {} }),
      call('db_list', { entity: 'rfqs', query: {} }),
      call('db_list', { entity: 'sales', query: {} }),
      call('db_list', { entity: 'purchases', query: {} }),
    ]);
    const due = [];
    for (const q of quotes) if (['sent', 'negotiation'].includes(q.status) && q.date) due.push({ date: addDays(q.date, Number(q.validity_days) || 0), title: `نهاية عرض ${q.number}`, link: `#/quotations/${q.id}` });
    for (const r of rfqs) if (['draft', 'sent'].includes(r.status) && r.due_date) due.push({ date: r.due_date, title: `رد مورد ${r.number}`, link: `#/rfqs/${r.id}` });
    for (const s of sales) if (s.due_date && s.status === 'posted') due.push({ date: s.due_date, title: `استحقاق ${s.number}`, link: `#/sales/${s.id}` });
    for (const p of purch) if (p.due_date && p.status === 'posted') due.push({ date: p.due_date, title: `سداد ${p.number}`, link: `#/purchases/${p.id}` });
    grid.innerHTML = '';
    ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'].forEach((dn) => grid.append(h('div', { class: 'dname' }, dn)));
    const td = today();
    for (let i = 0; i < 42; i++) {
      const dt = new Date(start); dt.setDate(start.getDate() + i);
      const ds = dt.toLocaleDateString('en-CA');
      const cell = h('div', { class: `day ${dt.getMonth() !== m ? 'out' : ''} ${ds === td ? 'today' : ''}`, onclick: (e) => { if (e.target === cell || e.target.classList.contains('d')) ctx.go(`#/appointments/new?date=${ds}`); } }, h('div', { class: 'd' }, dt.getDate()));
      appts.filter((a) => a.date === ds).forEach((a) => cell.append(h('div', { class: `ev ${Number(a.done) ? 'done' : ''}`, title: a.title, onclick: () => ctx.go(`#/appointments/${a.id}`) }, `${a.time ? `${a.time} ` : ''}${a.title}`)));
      due.filter((a) => a.date === ds).forEach((a) => cell.append(h('div', { class: 'ev due', title: a.title, onclick: () => ctx.go(a.link) }, a.title)));
      grid.append(cell);
    }
  }
  await draw();
  return { title: 'التقويم', newItem: () => ctx.go('#/appointments/new') };
}

// ───────── الإعدادات ─────────
export async function settingsPage(main) {
  const s = await call('settings_get');
  const isAdmin = ctx.isAdmin();
  main.append(h('div', { class: 'page-head' }, h('h2', {}, '⚙️ الإعدادات')));
  const tabs = h('div', { class: 'tabs' });
  const body = h('div');
  main.append(tabs, body);
  let saveFn = null;
  const T = {
    company: ['بيانات الشركة واللوجو', company],
    defaults: ['التسعير والترقيم', defaults],
    print: ['الطباعة', printTab],
    backup: ['النسخ الاحتياطي', backupTab],
    users: ['المستخدمين', usersTab],
    account: ['حسابي', accountTab],
  };
  if (!isAdmin) { delete T.company; delete T.defaults; delete T.print; delete T.users; }
  const btns = Object.entries(T).map(([k, [label]]) => h('button', { onclick: () => show(k) }, label));
  tabs.append(...btns);
  async function show(k) {
    btns.forEach((b, i) => b.classList.toggle('active', Object.keys(T)[i] === k));
    body.innerHTML = '';
    saveFn = null;
    await T[k][1](body);
    ctx.refreshToolbar();
  }
  function settingsForm(box, defs, title) {
    const frm = form(defs, s);
    const doSave = async () => {
      try { const v = frm.values(); await call('settings_set', { values: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, String(x ?? '')])) }); Object.assign(s, v); Object.assign(ctx.settings, v); ok('اتحفظت الإعدادات'); ctx.renderShell && ctx.renderShell(); } catch (e) { bad(e); }
    };
    saveFn = doSave;
    box.append(h('div', { class: 'card accent' }, h('h3', {}, title), frm.el, h('div', { class: 'row', style: { marginTop: '14px' } }, h('button', { class: 'btn primary', onclick: doSave }, '💾 حفظ الإعدادات'))));
    return frm;
  }
  async function company(box) {
    settingsForm(box, [
      { key: 'company_name', label: 'اسم الشركة', required: true, span: 2 },
      { key: 'company_name_en', label: 'الاسم بالإنجليزي' },
      { key: 'company_activity', label: 'النشاط' },
      { key: 'company_phone', label: 'التليفونات' },
      { key: 'company_email', label: 'البريد الإلكتروني' },
      { key: 'company_tax_no', label: 'الرقم الضريبي' },
      { key: 'company_cr', label: 'السجل التجاري' },
      { key: 'company_address', label: 'العنوان', span: 'all' },
    ], 'بيانات الشركة (بتظهر في كل المطبوعات)');
    const prev = h('div', { class: 'logo-preview', html: logoHtml('') });
    box.append(h('div', { class: 'card' }, h('h3', {}, '🖼️ اللوجو'),
      h('div', { class: 'row', style: { alignItems: 'flex-start', gap: '20px' } }, prev,
        h('div', {}, h('p', {}, 'اللوجو بيظهر في الشريط فوق وفي عروض الأسعار والفواتير وكل التقارير.'), h('p', { class: 'muted small' }, 'الأفضل صورة PNG بخلفية شفافة، أقل من 1 ميجا.'),
          h('div', { class: 'row' },
            h('button', { class: 'btn primary', onclick: async () => {
              const f = await chooseFile('image/png,image/jpeg,image/svg+xml,image/webp');
              if (!f) return;
              if (f.size > 1.5 * 1024 * 1024) return bad('الصورة أكبر من 1.5 ميجا، صغّرها الأول');
              const url = await fileToDataUrl(f.file);
              await call('settings_set', { values: { logo: url } });
              ctx.settings.logo = url; s.logo = url;
              prev.innerHTML = logoHtml('');
              ctx.renderShell && ctx.renderShell();
              ok('اتغيّر اللوجو');
            } }, '⬆ رفع لوجو جديد'),
            h('button', { class: 'btn', onclick: async () => { await call('settings_set', { values: { logo: '' } }); ctx.settings.logo = ''; s.logo = ''; prev.innerHTML = logoHtml(''); ctx.renderShell && ctx.renderShell(); ok('رجع لوجو Render الأصلي'); } }, 'إرجاع اللوجو الأصلي'))))));
  }
  async function defaults(box) {
    settingsForm(box, [
      { section: 'القيم الافتراضية للعروض الجديدة' },
      { key: 'vat_pct', label: 'ضريبة القيمة المضافة %', type: 'percent' },
      { key: 'overhead_pct', label: 'مصاريف إدارية وعمومية %', type: 'percent' },
      { key: 'profit_pct', label: 'نسبة الربح %', type: 'percent' },
      { key: 'validity_days', label: 'صلاحية العرض (يوم)', type: 'number' },
      { key: 'currency', label: 'العملة (للطباعة)', placeholder: 'ج.م' },
      { key: 'payment_terms', label: 'شروط الدفع الافتراضية', type: 'textarea', span: 2 },
      { key: 'quotation_terms', label: 'الشروط والأحكام الافتراضية لعرض السعر', type: 'textarea', span: 'all', rows: 6 },
      { section: 'بادئة الترقيم (الرقم = البادئة-السنة-مسلسل)' },
      { key: 'prefix_quotation', label: 'عروض الأسعار' },
      { key: 'prefix_rfq', label: 'طلبات الأسعار' },
      { key: 'prefix_sales', label: 'فواتير المبيعات' },
      { key: 'prefix_purchase', label: 'فواتير المشتريات' },
      { key: 'prefix_extract', label: 'المستخلصات' },
    ], 'التسعير والترقيم');
  }
  async function printTab(box) {
    settingsForm(box, [
      { key: 'print_signature', label: 'التوقيع الأخير في المطبوعات', placeholder: 'المدير العام' },
      { key: 'print_color', label: 'لون الخط تحت الهيدر', placeholder: '#fbb321' },
      { key: 'print_footer', label: 'تذييل الصفحة', span: 2, placeholder: 'مثال: شكراً لثقتكم — www.render.com' },
    ], 'شكل المطبوعات');
    box.append(h('div', { class: 'card' }, h('button', { class: 'btn', onclick: () => preview(reportHtml('صفحة تجربة', [{ key: 'a', label: 'عمود' }, { key: 'b', label: 'قيمة', type: 'money' }], [{ a: 'مثال', b: 1234.5 }])) }, '👁 معاينة شكل الطباعة')));
  }
  async function backupTab(box) {
    const info = await call('db_info');
    box.append(h('div', { class: 'card accent' }, h('h3', {}, '💾 النسخ الاحتياطي'),
      h('p', {}, 'فولدر النسخ: ', h('b', { class: 'num' }, ctx.settings.backup_dir || 'غير محدد')),
      h('p', {}, 'آخر نسخة: ', h('b', {}, ctx.settings.last_backup_at || 'لا توجد')),
      h('label', { class: 'check' }, (() => { const cb = h('input', { type: 'checkbox' }); cb.checked = ctx.settings.auto_backup === '1'; cb.onchange = async () => { await call('settings_set', { values: { auto_backup: cb.checked ? '1' : '0' } }); ctx.settings.auto_backup = cb.checked ? '1' : '0'; ok('اتحفظ'); }; return cb; })(), 'نسخة تلقائية يومياً عند فتح البرنامج'),
      h('div', { class: 'row', style: { marginTop: '12px' } },
        h('button', { class: 'btn primary', onclick: () => backupNow() }, 'نسخة احتياطية الآن'),
        h('button', { class: 'btn', onclick: () => chooseBackupDir() }, '📁 تغيير الفولدر'),
        isAdmin ? h('button', { class: 'btn danger', onclick: () => restore() }, '♻ استرجاع نسخة') : null),
      h('p', { class: 'muted small', style: { marginTop: '14px' } }, 'نصيحة: خلّي الفولدر جوه OneDrive أو Google Drive أو فلاشة عشان لو الجهاز حصله حاجة البيانات تفضل موجودة. البرنامج بيحتفظ بآخر 30 نسخة.')));
    box.append(h('div', { class: 'card' }, h('h3', {}, 'قاعدة البيانات'),
      h('p', {}, 'المكان: ', h('span', { class: 'num' }, info.db_path)),
      h('p', {}, 'الحجم: ', `${fmt(info.size / 1024 / 1024, 2)} MB`), h('p', {}, 'إصدار البرنامج: ', info.version)));
  }
  async function restore() {
    const p = await pickOpen({ filters: [{ name: 'Render Backup', extensions: ['db'] }], title: 'اختار ملف النسخة' });
    if (!p) return;
    if (!(await confirmBox(`هيتم استبدال كل البيانات الحالية بالنسخة:\n${p}\n\nالبرنامج هياخد نسخة أمان من البيانات الحالية الأول. متابعة؟`, { danger: true, okText: 'استرجاع' }))) return;
    try { const safety = await call('backup_restore', { path: p }); ok(`اتسترجعت النسخة. نسخة الأمان: ${safety}`); lookups.invalidate(); setTimeout(() => location.reload(), 1200); } catch (e) { bad(e); }
  }
  async function usersTab(box) {
    const users = await call('users_list');
    box.append(h('div', { class: 'card' }, h('h3', {}, '👤 المستخدمين والصلاحيات', h('button', { class: 'btn primary sm', style: { marginInlineStart: 'auto' }, onclick: () => userDialog(null) }, '+ مستخدم جديد')),
      table([{ key: 'username', label: 'اسم الدخول' }, { key: 'full_name', label: 'الاسم' }, { key: 'role', label: 'الصلاحية', type: 'map', map: MAPS.role }, { key: 'active', label: 'نشط', type: 'bool' }, { key: 'created_at', label: 'تاريخ الإنشاء' },
        { key: '_', label: '', render: (u) => h('button', { class: 'btn sm danger', onclick: async () => { if (await confirmBox(`تحذف المستخدم ${u.username}؟`, { danger: true, okText: 'حذف' })) { try { await call('user_delete', { id: u.id }); show('users'); } catch (e) { bad(e); } } } }, 'حذف') }],
      users, { onRow: (u) => userDialog(u) }),
      h('div', { class: 'formula', style: { marginTop: '12px' } }, 'مدير النظام: كل حاجة. مهندس تسعير ومحاسب: كل حاجة ما عدا الإعدادات والمستخدمين. مبيعات: بيشوف أسعار البيع بس (التكلفة والربح والتقارير المالية مخفية).')));
  }
  function userDialog(u) {
    const frm = form([
      { key: 'username', label: 'اسم الدخول', required: true },
      { key: 'full_name', label: 'الاسم الكامل' },
      { key: 'role', label: 'الصلاحية', type: 'select', options: opts(MAPS.role), noEmpty: true, default: 'estimator' },
      { key: 'password', label: u ? 'كلمة سر جديدة (فاضي = بدون تغيير)' : 'كلمة السر', required: !u },
      { key: 'active', label: 'نشط', type: 'check', default: 1, checkLabel: 'الحساب شغال' },
    ], u ? { ...u, password: '' } : { role: 'estimator', active: 1 });
    const md = modal({
      title: u ? `تعديل ${u.username}` : 'مستخدم جديد',
      body: frm.el,
      foot: [h('button', { class: 'btn primary', onclick: async () => {
        if (!frm.validate()) return;
        const v = frm.values();
        try { await call('user_save', { id: u?.id || 0, username: v.username, fullName: v.full_name || '', role: v.role, password: v.password || '', active: Number(v.active) === 1 }); md.close(); ok('اتحفظ'); show('users'); } catch (e) { bad(e); }
      } }, 'حفظ'), h('button', { class: 'btn', onclick: () => md.close() }, 'إلغاء')],
    });
  }
  async function accountTab(box) {
    changePasswordCard(box);
  }
  await show(Object.keys(T)[0]);
  return { title: 'الإعدادات', save: () => saveFn && saveFn() };
}

export function changePasswordCard(box, onDone) {
  const frm = form([
    { key: 'old', label: 'كلمة السر الحالية', required: true },
    { key: 'n1', label: 'كلمة السر الجديدة', required: true },
    { key: 'n2', label: 'تأكيد كلمة السر الجديدة', required: true },
  ], {});
  for (const f of Object.values(frm.fields)) f.el.querySelector('input').type = 'password';
  box.append(h('div', { class: 'card accent' }, h('h3', {}, '🔑 تغيير كلمة السر'), frm.el, h('div', { class: 'row', style: { marginTop: '12px' } }, h('button', { class: 'btn primary', onclick: async () => {
    if (!frm.validate()) return;
    const v = frm.values();
    if (v.n1 !== v.n2) return bad('كلمتين السر الجديدة مش زي بعض');
    try { await call('change_password', { oldPassword: v.old, newPassword: v.n1 }); ok('اتغيرت كلمة السر'); onDone && onDone(); } catch (e) { bad(e); }
  } }, 'تغيير'))));
}

// ───────── الاختصارات ─────────
export const SHORTCUTS = [
  ['Ctrl + S', 'حفظ'], ['Ctrl + P', 'طباعة'], ['Ctrl + E', 'عرض / معاينة'], ['Ctrl + Z', 'تراجع'], ['Ctrl + Y', 'إعادة'],
  ['Ctrl + N', 'جديد في الشاشة الحالية'], ['Ctrl + F', 'بحث في البرنامج كله'], ['Ctrl + Enter', 'سطر جديد في المستند'], ['Ctrl + Shift + X', 'تصدير Excel'],
  ['F1', 'دليل الاستخدام'], ['Alt + 1', 'الرئيسية'], ['Alt + 2', 'المقايسات'], ['Alt + 3', 'العملاء'], ['Alt + 4', 'الأصناف'], ['Alt + 5', 'المشتريات'], ['Alt + 6', 'المبيعات'], ['Alt + 7', 'المخزون'], ['Alt + 8', 'اليوميات'], ['Alt + 9', 'الأرباح والخسائر'], ['Esc', 'إغلاق النافذة'],
];
export async function shortcutsPage(main) {
  main.append(h('div', { class: 'page-head' }, h('h2', {}, '⌨️ الاختصارات')));
  main.append(h('div', { class: 'two-col' },
    h('div', { class: 'card' }, h('h3', {}, 'اختصارات الكيبورد'), table([{ key: 'k', label: 'الاختصار', render: (r) => h('span', { class: 'kbd' }, r.k) }, { key: 'd', label: 'الوظيفة' }], SHORTCUTS.map(([k, d]) => ({ k, d })), { sortable: false, footer: false })),
    h('div', { class: 'card' }, h('h3', {}, 'إنشاء سريع'), h('div', { style: { display: 'grid', gap: '8px' } },
      ...[['📐 عرض سعر / مقايسة جديدة', '#/quotations/new'], ['📨 طلب أسعار من مورد', '#/rfqs/new'], ['🛒 فاتورة مشتريات', '#/purchases/new'], ['🧾 فاتورة مبيعات', '#/sales/new'], ['📑 مستخلص', '#/extracts/new'],
        ['💰 تحصيل من عميل', '#/payments/new?direction=in&party_type=client'], ['💸 سداد لمورد', '#/payments/new?direction=out&party_type=supplier'], ['💵 مصروف', '#/expenses/new'],
        ['📦 صنف جديد', '#/items/new'], ['👥 عميل جديد', '#/clients/new'], ['🚚 مورد جديد', '#/suppliers/new'], ['📅 موعد', '#/appointments/new'], ['🔁 حركة مخزنية', '#/stock_moves/new']]
        .map(([l, link]) => h('button', { class: 'btn', style: { justifyContent: 'flex-start' }, onclick: () => ctx.go(link) }, l))))));
  return { title: 'الاختصارات' };
}

// ───────── الدليل ─────────
export async function guidePage(main) {
  const sec = (t, ...p) => [h('h4', {}, t), ...p.map((x) => (Array.isArray(x) ? h('ul', {}, x.map((li) => h('li', {}, li))) : h('p', {}, x)))];
  main.append(h('div', { class: 'page-head' }, h('h2', {}, '📘 دليل الاستخدام')));
  main.append(h('div', { class: 'card guide' },
    ...sec('فكرة البرنامج', 'كل رقم في البرنامج بيطلع من معادلة واضحة وبيانات متسجلة، مش تخمين. الحسابات بتتعمل في محرك واحد (Rust) وبتظهر المعادلة تحت كل إجمالي. لو فيه بيانات ناقصة أو قيمة مش منطقية (كمية بالسالب، نسبة أكبر من 100%، خصم أكبر من الإجمالي) البرنامج بيوقف ويقولك.'),
    ...sec('1. الإعدادات', ['بيانات الشركة واللوجو (بيظهروا في كل المطبوعات).', 'نسب الضريبة والمصاريف الإدارية والربح الافتراضية.', 'فولدر النسخ الاحتياطي (يفضل OneDrive أو فلاشة) — البرنامج بياخد نسخة كل يوم تلقائي.', 'المستخدمين وصلاحياتهم، وغيّر كلمة سر admin.']),
    ...sec('2. الأصناف وتحليل الأسعار', ['خامة/بضاعة: ليها رصيد مخزن. عمالة ومعدات: تكلفتها باليوم أو الساعة. خدمة: مقاول باطن أو بند مقطوعية.', 'البند المركّب (تحليل سعر): سعره = Σ (تكلفة المكوّن × الكمية لكل وحدة × (1 + الهالك%)). العمالة: الكمية = 1 ÷ الإنتاجية اليومية.', 'تكلفة الصنف = أقل سعر معتمد ساري النهارده، ولو مفيش = سعر التكلفة اليدوي.', 'تقدر تستورد الأصناف من Excel: نزّل القالب، املاه، واستورده. لو الكود موجود بيتعدل.']),
    ...sec('3. الموردين والأسعار المعتمدة', ['سجّل المورد بفروعه ومدة التوريد وشروط الدفع.', 'اعمل "طلب أسعار" لكذا مورد بنفس الأصناف، واكتب أسعار كل مورد لما ترد.', '"اعتماد الأسعار" بينقلها للأسعار المعتمدة. التكلفة بالجنيه = (السعر + شحن + جمارك + مصاريف) × سعر الصرف.', 'تقرير "مقارنة أسعار الموردين" بيوريك أرخص مورد لكل صنف.']),
    ...sec('4. المقايسة / عرض السعر', ['اختار العميل، وضيف الأقسام (كهرباء، سباكة...) والبنود.', 'اختيار صنف بيملا البيان والوحدة والتكلفة تلقائي. اكتب الكمية.', 'سعر الوحدة = التكلفة × (1 + مصاريف إدارية%) × (1 + ربح%). لو كتبت سعر بإيدك بيتثبّت (🔒) ومش بيتأثر بالنسب.', '"تحديث التكاليف" بيجيب آخر أسعار معتمدة. "التحليل الداخلي" بيطبع التكلفة والربح لكل بند (للإدارة بس).', 'استيراد بنود من Excel: الأعمدة (القسم، الكود، البيان، الوحدة، الكمية، سعر الوحدة). الربط بالصنف بالكود بالظبط بس.', 'الحالات: مسودة ← تم الإرسال ← تفاوض ← تم الترسية أو مرفوض (مع السبب).', '"إصدار جديد" بيحفظ العرض القديم زي ما هو ويعمل نسخة معدلة بنفس الرقم. "تحويل لمشروع" لما العميل يوافق.']),
    ...sec('5. المشروعات والمستخلصات', ['المشروع بيتربط بعرض السعر المعتمد، والمستخلص بيجيب بنوده تلقائي.', 'في المستخلص اكتب الكمية التراكمية المنفّذة؛ البرنامج بيحسب السابق والحالي ونسبة الإنجاز والخصومات والصافي.', 'صفحة المشروع بتقارن المقدّر بالفعلي: التكلفة المفروضة للمنفّذ = التكلفة المقدّرة × نسبة الإنجاز.']),
    ...sec('6. المشتريات والمخزون والمبيعات', ['فاتورة المشتريات "المُرحّلة" بتدخل المخزن (أو تتحمل على المشروع لو مفيش مخزن). الخصم بيتوزع على تكلفة الأصناف.', 'تكلفة المخزون = متوسط مرجّح لكل حركات الدخول.', 'صرف خامات لمشروع = تكلفة على المشروع. تحويل بين مخازن بنفس التكلفة. رصيد أول المدة وتسويات الجرد من "حركة مخزنية".', 'فاتورة المبيعات المُرحّلة بتخصم من المخزن وتحسب الربح = البيع − متوسط التكلفة.']),
    ...sec('7. الفلوس', ['التحصيل والسداد بيأثروا على رصيد العميل والمورد. كشف الحساب فيه رصيد جاري.', 'المصروف على مشروع = تكلفة مشروع، غير كده مصروف عام.', 'اليومية = كل حركة نقدية بالترتيب برصيد جاري.', 'الأرباح والخسائر: الإيرادات − تكلفة المبيعات − تكاليف المشروعات − المصروفات العامة.']),
    ...sec('8. الطباعة و PDF', 'أي شاشة فيها "طباعة" أو "عرض". لحفظ PDF اختار "Microsoft Print to PDF" من نافذة الطباعة. اللوجو وبيانات الشركة بيظهروا تلقائي.'),
    ...sec('9. سكان والمرفقات', 'زرار "سكان" في الشريط بيضيف صورة أو PDF (عقد، فاتورة مورد، رسم) للسجل المفتوح. لازم السجل يكون متحفظ الأول.'),
  ));
  return { title: 'الدليل' };
}

export { DOCS, ENTITIES, esc };
