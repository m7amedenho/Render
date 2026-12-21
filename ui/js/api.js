// الاتصال بالباك إند (Rust) عن طريق Tauri.
const T = window.__TAURI__;

export async function call(cmd, args = {}) {
  if (!T || !T.core) throw new Error('البرنامج لازم يشتغل من تطبيق الديسكتوب');
  try {
    return await T.core.invoke(cmd, args);
  } catch (e) {
    throw new Error(typeof e === 'string' ? e : (e && e.message) || String(e));
  }
}

// نوافذ اختيار الملفات والفولدرات (plugin dialog)
export async function pickSave(defaultPath, filters) {
  const options = { defaultPath, filters };
  if (T?.dialog?.save) return await T.dialog.save(options);
  return await call('plugin:dialog|save', { options });
}

export async function pickOpen({ directory = false, filters, title } = {}) {
  const options = { directory, multiple: false, filters, title };
  let r;
  if (T?.dialog?.open) r = await T.dialog.open(options);
  else r = await call('plugin:dialog|open', { options });
  if (Array.isArray(r)) r = r[0];
  if (r && typeof r === 'object' && r.path) r = r.path;
  return r || null;
}

// قراءة ملف اختاره المستخدم من <input type=file>
export function chooseFile(accept) {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    if (accept) inp.accept = accept;
    inp.onchange = async () => {
      const f = inp.files && inp.files[0];
      if (!f) return resolve(null);
      const buf = await f.arrayBuffer();
      resolve({ name: f.name, type: f.type, size: f.size, bytes: Array.from(new Uint8Array(buf)), file: f });
    };
    inp.click();
  });
}

export function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

// كاش القوائم المرجعية (العملاء، الأصناف، ...) للاختيار السريع
const cache = new Map();
export const lookups = {
  async get(entity, force = false) {
    if (!force && cache.has(entity)) return cache.get(entity);
    const rows = await call('db_list', { entity, query: {} });
    cache.set(entity, rows);
    return rows;
  },
  invalidate(entity) {
    if (entity) cache.delete(entity); else cache.clear();
  },
};
