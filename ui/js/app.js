// الهيكل العام: الدخول، القائمة، شريط الأدوات، التنقل، الاختصارات، البحث.
import { call, lookups } from './api.js';
import { ctx } from './ctx.js';
import { h, bad, ok, confirmBox, modal, esc } from './ui.js';
import { ENTITIES, DOCS, DOC_BY_ENTITY, MAPS } from './defs.js';
import { listPage, formPage } from './crud.js';
import { docListPage, docPage } from './doc.js';
import { pnlPage, inventoryPage, journalPage } from './reports.js';
import { dashboardPage, calendarPage, settingsPage, guidePage, shortcutsPage, changePasswordCard } from './pages.js';
import { logoHtml } from './print.js';

const NAV = [
  ['الأساس', [
    ['dashboard', '🏠', 'الرئيسية'], ['clients', '👥', 'العملاء'], ['suppliers', '🚚', 'الموردين'],
    ['items', '📦', 'الأصناف وتحليل الأسعار'], ['approved_prices', '🏷️', 'الأسعار المعتمدة', true]]],
  ['العمليات', [
    ['quotations', '📐', 'المقاولات والمقايسات'], ['projects', '🏗️', 'المشروعات'], ['extracts', '📑', 'المستخلصات', true],
    ['rfqs', '📨', 'طلبات الأسعار (RFQ)'], ['sales', '🧾', 'المبيعات (خامات)'], ['purchases', '🛒', 'المشتريات', true], ['inventory', '🏬', 'المخزون (Inventory)']]],
  ['المال والإدارة', [
    ['journal', '📒', 'اليوميات والمصروفات'], ['pnl', '📈', 'الأرباح والخسائر', true], ['employees', '👷', 'العاملون'],
    ['shortcuts', '⌨️', 'الاختصارات'], ['calendar', '📅', 'التقويم والمواعيد'], ['guide', '📘', 'دليل الاستخدام'], ['settings', '⚙️', 'الإعدادات']]],
];
const ALT_KEYS = ['dashboard', 'quotations', 'clients', 'items', 'purchases', 'sales', 'inventory', 'journal', 'pnl'];
const PARENT = { warehouses: 'inventory', stock_moves: 'inventory', expenses: 'journal', payments: 'journal', appointments: 'calendar' };

const app = document.getElementById('app');
let mainEl, toolbarEl, sidebarEl, brandEl;

// بيانات المسؤول والمطوّر (بتظهر تحت في كل الشاشات)
const SUPPORT = { phone: '01278548269', dev: 'Ammar Mohamed', linkedin: 'https://www.linkedin.com/in/engineermaro76/' };
function appFooter(extraClass = '') {
  const link = (label, url, ic) => h('a', { href: '#', class: 'fl', title: url, onclick: (e) => { e.preventDefault(); call('open_url', { url }).catch(bad); } }, ic, ' ', label);
  return h('footer', { class: `app-footer ${extraClass}` },
    h('span', { class: 'fi' }, '👤 مسؤول التطبيق: ', h('b', { dir: 'ltr' }, SUPPORT.phone)),
    link('واتساب', `https://wa.me/2${SUPPORT.phone}`, '📨'),
    h('span', { class: 'dot' }, '•'),
    h('span', { class: 'fi' }, '⌨ تطوير: ', h('b', { dir: 'ltr' }, SUPPORT.dev)),
    link('LinkedIn', SUPPORT.linkedin, '🔗'),
    h('span', { class: 'spacer' }),
    h('span', { class: 'fi muted' }, 'Render BOQ v1.0'));
}

// ───────── التشغيل ─────────
async function boot() {
  try { ctx.settings = await call('settings_get'); } catch (e) { app.innerHTML = `<div style="padding:40px">${esc(e.message)}</div>`; return; }
  ctx.user = await call('current_user');
  if (!ctx.user) return loginScreen();
  startApp();
}

function loginScreen(msg = '') {
  app.innerHTML = '';
  const u = h('input', { class: 'inp', autocomplete: 'username' });
  const p = h('input', { class: 'inp', type: 'password', autocomplete: 'current-password' });
  const err = h('div', { class: 'err', style: { color: 'var(--bad)', minHeight: '20px', marginBottom: '6px' } }, msg);
  const go = async () => {
    try {
      const r = await call('login', { username: u.value, password: p.value });
      ctx.user = r.user;
      startApp();
      if (r.must_change) mustChange();
    } catch (e) { err.textContent = e.message; p.select(); }
  };
  [u, p].forEach((x) => x.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); }));
  app.append(h('div', { class: 'login-wrap' }, h('div', { class: 'login' },
    h('div', { class: 'lg', html: `${logoHtml('logo')}<div><h1>${esc(ctx.settings.company_name || 'Render')}</h1><div class="muted">برنامج المقايسات وعروض الأسعار</div></div>` }),
    h('div', { class: 'field' }, h('label', {}, 'اسم المستخدم'), u),
    h('div', { class: 'field' }, h('label', {}, 'كلمة السر'), p),
    err,
    h('button', { class: 'btn primary', onclick: go }, 'دخول'),
  ), appFooter('on-login')));
  setTimeout(() => u.focus(), 50);
}

function mustChange() {
  const box = h('div');
  box.append(h('p', {}, 'انت داخل بكلمة السر الافتراضية. غيّرها دلوقتي عشان محدش يدخل على بياناتك.'));
  let md;
  changePasswordCard(box, () => md.close());
  md = modal({ title: '🔐 غيّر كلمة السر', body: box, foot: [h('button', { class: 'btn', onclick: () => md.close() }, 'بعدين')] });
}

function startApp() {
  app.innerHTML = '';
  brandEl = h('div', { class: 'brand' });
  const search = globalSearch();
  const userBox = h('div', { class: 'userbox' },
    h('div', { class: 'who' }, ctx.user.full_name || ctx.user.username, h('small', {}, MAPS.role[ctx.user.role] || ctx.user.role)),
    h('button', { onclick: async () => { if (await confirmBox('تسجيل خروج؟', { okText: 'خروج' })) { await call('logout'); ctx.user = null; lookups.invalidate(); loginScreen(); } } }, 'خروج'));
  sidebarEl = h('nav', { class: 'sidebar' });
  toolbarEl = h('div', { class: 'toolbar' });
  mainEl = h('main', { class: 'main' });
  app.append(h('div', { class: 'shell' }, h('header', { class: 'topbar' }, brandEl, search, h('div', { class: 'spacer' }), userBox), sidebarEl, toolbarEl, mainEl, appFooter()));
  ctx.renderShell = renderBrand;
  ctx.setPage = (p) => { ctx.page = p || {}; renderToolbar(); };
  ctx.refreshToolbar = renderToolbar;
  renderBrand();
  renderNav();
  route();
}

function renderBrand() {
  brandEl.innerHTML = `${ctx.settings.logo ? `<img class="logo-img" src="${ctx.settings.logo}" alt="">` : logoHtml('logo', true)}<h1>برنامج المقايسات<small>${esc(ctx.settings.company_name || 'Render')}</small></h1>`;
  brandEl.style.cursor = 'pointer';
  brandEl.onclick = () => ctx.go('#/dashboard');
}

function renderNav(active) {
  sidebarEl.innerHTML = '';
  for (const [g, items] of NAV) {
    const grp = h('div', { class: 'nav-group' }, h('h4', {}, g));
    for (const [key, icon, label, costOnly] of items) {
      if (costOnly && !ctx.canSeeCost() && key !== 'extracts' && key !== 'purchases') continue;
      if (key === 'pnl' && !ctx.canSeeCost()) continue;
      grp.append(h('a', { class: `nav-item ${active === key ? 'active' : ''}`, href: `#/${key}` }, h('span', { class: 'ic' }, icon), label));
    }
    sidebarEl.append(grp);
  }
}

// ───────── شريط الأدوات ─────────
function renderToolbar() {
  if (!toolbarEl) return;
  const p = ctx.page || {};
  toolbarEl.innerHTML = '';
  const B = (label, icon, fn, key, primary = false, enabled = !!fn) => toolbarEl.append(h('button', { class: `tb ${primary ? 'primary' : ''}`, disabled: !enabled, title: key || '', onclick: () => fn && fn() }, icon, ' ', label, key ? h('span', { class: 'k' }, key) : null));
  B('حفظ', '💾', p.save, 'Ctrl+S', true);
  B('عرض', '👁', p.view, 'Ctrl+E');
  B('طباعة', '🖨️', p.print, 'Ctrl+P');
  B('Excel', '📊', p.exportExcel, '');
  toolbarEl.append(h('span', { class: 'sep' }));
  B('تراجع', '↶', p.undo, 'Ctrl+Z', false, !!p.undo && (!p.canUndo || p.canUndo()));
  B('إعادة', '↷', p.redo, 'Ctrl+Y', false, !!p.redo && (!p.canRedo || p.canRedo()));
  toolbarEl.append(h('span', { class: 'sep' }));
  B('جديد', '➕', p.newItem, 'Ctrl+N');
  B('سكان', '📷', p.scan, '');
  B('مساعدة', '❔', () => ctx.go('#/guide'), 'F1');
}

// ───────── التنقل ─────────
let lastHash = location.hash;
let ignoreNext = false;
window.addEventListener('hashchange', async () => {
  if (!ctx.user || !mainEl) return;
  if (ignoreNext) { ignoreNext = false; return; }
  if (ctx.page?.isDirty && ctx.page.isDirty()) {
    const leave = await confirmBox('فيه تعديلات مش محفوظة. تخرج من غير حفظ؟', { okText: 'اخرج بدون حفظ', danger: true });
    if (!leave) { ignoreNext = true; location.hash = lastHash; return; }
  }
  route();
});

async function route() {
  lastHash = location.hash;
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, qs] = raw.split('?');
  const parts = path.split('/').filter(Boolean);
  const name = parts[0] || 'dashboard';
  const id = parts[1];
  const preset = {};
  if (qs) for (const [k, v] of new URLSearchParams(qs)) if (v !== '' && !/^\d{10,}$/.test(k)) preset[k] = v;
  renderNav(PARENT[name] || name);
  mainEl.innerHTML = '';
  mainEl.scrollTop = 0;
  ctx.setPage({});
  const box = h('div');
  mainEl.append(box);
  try {
    let page;
    const docKind = DOC_BY_ENTITY[name];
    if (name === 'dashboard') page = await dashboardPage(box);
    else if (docKind) page = id ? await docPage(box, docKind, id === 'new' ? null : Number(id), preset) : await docListPage(box, docKind);
    else if (ENTITIES[name]) page = id ? await formPage(box, name, id === 'new' ? null : Number(id), { preset }) : await listPage(box, name);
    else if (name === 'inventory') page = await inventoryPage(box);
    else if (name === 'journal') page = await journalPage(box, preset.tab);
    else if (name === 'pnl') page = await pnlPage(box);
    else if (name === 'calendar') page = await calendarPage(box);
    else if (name === 'settings') page = await settingsPage(box);
    else if (name === 'guide') page = await guidePage(box);
    else if (name === 'shortcuts') page = await shortcutsPage(box);
    else { box.append(h('div', { class: 'card empty-state' }, 'الصفحة دي مش موجودة')); page = {}; }
    if (page && lastHash === location.hash) ctx.setPage(page);
  } catch (e) {
    console.error(e);
    box.append(h('div', { class: 'calc-error' }, `حصل خطأ: ${e.message}`));
  }
}

// ───────── البحث في البرنامج ─────────
const ENT_ROUTE = { clients: 'clients', suppliers: 'suppliers', items: 'items', projects: 'projects', quotations: 'quotations', sales: 'sales', purchases: 'purchases', rfqs: 'rfqs', extracts: 'extracts', employees: 'employees' };
function globalSearch() {
  const inp = h('input', { placeholder: 'بحث في البرنامج...   Ctrl+F', id: 'gsearch' });
  const res = h('div', { class: 'results hidden' });
  let timer, items = [], active = 0;
  const close = () => res.classList.add('hidden');
  const open = (r) => { close(); inp.value = ''; ctx.go(`#/${ENT_ROUTE[r.entity]}/${r.id}`); };
  inp.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = inp.value.trim();
      if (!q) return close();
      items = await call('global_search', { q });
      active = 0;
      res.innerHTML = '';
      if (!items.length) res.append(h('div', { class: 'r' }, 'مفيش نتايج'));
      items.forEach((r, i) => res.append(h('div', { class: `r ${i === 0 ? 'active' : ''}`, onmousedown: (e) => { e.preventDefault(); open(r); } }, h('span', { class: 'tag' }, r.label), h('span', {}, r.title), h('span', { class: 'sub' }, r.sub || ''))));
      res.classList.remove('hidden');
    }, 200);
  });
  inp.addEventListener('keydown', (e) => {
    const rows = res.querySelectorAll('.r');
    if (e.key === 'ArrowDown') { active = Math.min(active + 1, items.length - 1); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = Math.max(active - 1, 0); e.preventDefault(); }
    else if (e.key === 'Enter') { if (items[active]) open(items[active]); return; }
    else if (e.key === 'Escape') { close(); inp.blur(); return; }
    else return;
    rows.forEach((r, i) => r.classList.toggle('active', i === active));
  });
  inp.addEventListener('blur', () => setTimeout(close, 150));
  return h('div', { class: 'gsearch' }, inp, res);
}

// ───────── اختصارات الكيبورد ─────────
document.addEventListener('keydown', (e) => {
  if (!ctx.user || !mainEl) return;
  const p = ctx.page || {};
  const modalOpen = document.getElementById('modal-root').children.length > 0;
  const k = e.key.toLowerCase();
  const inField = ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName);
  if (e.ctrlKey && !e.altKey) {
    if (k === 's') { e.preventDefault(); if (!modalOpen && p.save) p.save(); return; }
    if (k === 'p') { e.preventDefault(); if (p.print) p.print(); return; }
    if (k === 'e') { e.preventDefault(); if (p.view) p.view(); return; }
    if (k === 'f') { e.preventDefault(); document.getElementById('gsearch')?.focus(); return; }
    if (k === 'n') { e.preventDefault(); if (p.newItem) p.newItem(); return; }
    if (k === 'enter') { if (p.addLine) { e.preventDefault(); p.addLine(); } return; }
    if (k === 'x' && e.shiftKey) { e.preventDefault(); if (p.exportExcel) p.exportExcel(); return; }
    if (k === 'z' && !e.shiftKey && !inField && p.undo) { e.preventDefault(); p.undo(); return; }
    if ((k === 'y' || (k === 'z' && e.shiftKey)) && !inField && p.redo) { e.preventDefault(); p.redo(); return; }
  }
  if (e.key === 'F1') { e.preventDefault(); ctx.go('#/guide'); return; }
  if (e.altKey && /^[1-9]$/.test(e.key)) { e.preventDefault(); ctx.go(`#/${ALT_KEYS[Number(e.key) - 1]}`); }
});

// منع زر الماوس اليمين الافتراضي بره الحقول (شكل برنامج ديسكتوب)
document.addEventListener('contextmenu', (e) => { if (!['INPUT', 'TEXTAREA'].includes(e.target.tagName)) e.preventDefault(); });

void DOCS; void ok;
boot();
