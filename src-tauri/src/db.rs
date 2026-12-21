//! قاعدة البيانات: الجداول، والتحديثات، والـ CRUD العام لكل الشاشات.
use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{params, params_from_iter, Connection};
use serde_json::{json, Map, Value};
use std::path::Path;

pub const SCHEMA_V1: &str = r#"
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  full_name TEXT,
  role TEXT NOT NULL DEFAULT 'admin',
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS clients(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE, name TEXT NOT NULL, contact_person TEXT, phone TEXT, phone2 TEXT,
  email TEXT, address TEXT, tax_no TEXT, commercial_reg TEXT,
  opening_balance REAL NOT NULL DEFAULT 0, notes TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS suppliers(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE, name TEXT NOT NULL, contact_person TEXT, phone TEXT, phone2 TEXT,
  email TEXT, address TEXT, branches TEXT, tax_no TEXT, payment_terms TEXT,
  delivery_days INTEGER, opening_balance REAL NOT NULL DEFAULT 0, notes TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS items(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE, name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'material',
  category TEXT, unit TEXT, brand TEXT,
  cost_price REAL NOT NULL DEFAULT 0, sale_price REAL NOT NULL DEFAULT 0,
  use_approved_price INTEGER NOT NULL DEFAULT 1,
  min_stock REAL NOT NULL DEFAULT 0, notes TEXT, active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS item_components(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  component_id INTEGER NOT NULL REFERENCES items(id),
  qty REAL NOT NULL DEFAULT 0, waste_pct REAL NOT NULL DEFAULT 0, notes TEXT
);

CREATE TABLE IF NOT EXISTS approved_prices(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  supplier_id INTEGER REFERENCES suppliers(id),
  price REAL NOT NULL DEFAULT 0, currency TEXT DEFAULT 'EGP', exchange_rate REAL NOT NULL DEFAULT 1,
  shipping REAL NOT NULL DEFAULT 0, customs REAL NOT NULL DEFAULT 0, other_costs REAL NOT NULL DEFAULT 0,
  valid_from TEXT, valid_to TEXT, is_approved INTEGER NOT NULL DEFAULT 1, rfq_id INTEGER, notes TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS warehouses(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE, name TEXT NOT NULL, location TEXT, keeper TEXT, notes TEXT
);

CREATE TABLE IF NOT EXISTS projects(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE, name TEXT NOT NULL,
  client_id INTEGER REFERENCES clients(id), quotation_id INTEGER,
  location TEXT, start_date TEXT, end_date TEXT, status TEXT NOT NULL DEFAULT 'active',
  contract_value REAL NOT NULL DEFAULT 0, notes TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS employees(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE, name TEXT NOT NULL, job_title TEXT, phone TEXT, national_id TEXT,
  pay_type TEXT NOT NULL DEFAULT 'monthly', salary REAL NOT NULL DEFAULT 0, hire_date TEXT,
  active INTEGER NOT NULL DEFAULT 1, notes TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS expenses(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL, category TEXT, description TEXT, amount REAL NOT NULL DEFAULT 0,
  project_id INTEGER REFERENCES projects(id), employee_id INTEGER REFERENCES employees(id),
  method TEXT, ref_no TEXT, notes TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS payments(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL, direction TEXT NOT NULL DEFAULT 'in', party_type TEXT NOT NULL DEFAULT 'client',
  client_id INTEGER REFERENCES clients(id), supplier_id INTEGER REFERENCES suppliers(id),
  project_id INTEGER REFERENCES projects(id), doc_ref TEXT,
  amount REAL NOT NULL DEFAULT 0, method TEXT, ref_no TEXT, notes TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS appointments(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL, time TEXT, title TEXT NOT NULL, kind TEXT,
  client_id INTEGER REFERENCES clients(id), project_id INTEGER REFERENCES projects(id),
  notes TEXT, done INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS stock_moves(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL, item_id INTEGER NOT NULL REFERENCES items(id),
  warehouse_id INTEGER REFERENCES warehouses(id), qty REAL NOT NULL DEFAULT 0,
  unit_cost REAL NOT NULL DEFAULT 0, move_type TEXT NOT NULL,
  project_id INTEGER REFERENCES projects(id), doc_type TEXT, doc_id INTEGER, notes TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS ix_moves_item ON stock_moves(item_id);
CREATE INDEX IF NOT EXISTS ix_moves_doc ON stock_moves(doc_type, doc_id);

CREATE TABLE IF NOT EXISTS attachments(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity TEXT NOT NULL, record_id INTEGER NOT NULL, file_name TEXT, mime TEXT, data BLOB,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);

CREATE TABLE IF NOT EXISTS audit_log(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT DEFAULT (datetime('now','localtime')), username TEXT, action TEXT,
  entity TEXT, record_id INTEGER, details TEXT
);

CREATE TABLE IF NOT EXISTS quotations(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, parent_id INTEGER,
  date TEXT, client_id INTEGER REFERENCES clients(id), project_id INTEGER REFERENCES projects(id),
  title TEXT, status TEXT NOT NULL DEFAULT 'draft', scope TEXT NOT NULL DEFAULT 'supply_install',
  overhead_pct REAL NOT NULL DEFAULT 0, profit_pct REAL NOT NULL DEFAULT 0, discount REAL NOT NULL DEFAULT 0,
  vat_pct REAL NOT NULL DEFAULT 14, advance_pct REAL NOT NULL DEFAULT 0, retention_pct REAL NOT NULL DEFAULT 0,
  validity_days INTEGER DEFAULT 15, payment_terms TEXT, delivery_terms TEXT, terms TEXT, notes TEXT,
  lost_reason TEXT,
  total_cost REAL NOT NULL DEFAULT 0, subtotal REAL NOT NULL DEFAULT 0, taxable REAL NOT NULL DEFAULT 0,
  vat_amount REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0,
  created_by TEXT, created_at TEXT DEFAULT (datetime('now','localtime')), updated_at TEXT,
  UNIQUE(number, version)
);
CREATE TABLE IF NOT EXISTS quotation_lines(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id INTEGER NOT NULL REFERENCES quotations(id) ON DELETE CASCADE,
  position INTEGER, section TEXT, item_id INTEGER REFERENCES items(id),
  description TEXT, unit TEXT, qty REAL NOT NULL DEFAULT 0,
  unit_cost REAL NOT NULL DEFAULT 0, unit_price REAL NOT NULL DEFAULT 0,
  price_locked INTEGER NOT NULL DEFAULT 0, notes TEXT
);

CREATE TABLE IF NOT EXISTS rfqs(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE, date TEXT, due_date TEXT,
  supplier_id INTEGER REFERENCES suppliers(id), project_id INTEGER REFERENCES projects(id),
  status TEXT NOT NULL DEFAULT 'draft', vat_pct REAL NOT NULL DEFAULT 0, discount REAL NOT NULL DEFAULT 0,
  notes TEXT, subtotal REAL NOT NULL DEFAULT 0, taxable REAL NOT NULL DEFAULT 0,
  vat_amount REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS rfq_lines(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id INTEGER NOT NULL REFERENCES rfqs(id) ON DELETE CASCADE,
  position INTEGER, item_id INTEGER REFERENCES items(id), description TEXT, unit TEXT,
  qty REAL NOT NULL DEFAULT 0, unit_price REAL NOT NULL DEFAULT 0, notes TEXT
);

CREATE TABLE IF NOT EXISTS sales(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE, date TEXT, due_date TEXT,
  client_id INTEGER REFERENCES clients(id), project_id INTEGER REFERENCES projects(id),
  warehouse_id INTEGER REFERENCES warehouses(id), quotation_id INTEGER,
  status TEXT NOT NULL DEFAULT 'draft', discount REAL NOT NULL DEFAULT 0, vat_pct REAL NOT NULL DEFAULT 14,
  notes TEXT, total_cost REAL NOT NULL DEFAULT 0, subtotal REAL NOT NULL DEFAULT 0,
  taxable REAL NOT NULL DEFAULT 0, vat_amount REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS sales_lines(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  position INTEGER, item_id INTEGER REFERENCES items(id), description TEXT, unit TEXT,
  qty REAL NOT NULL DEFAULT 0, unit_price REAL NOT NULL DEFAULT 0, unit_cost REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS purchases(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE, date TEXT, due_date TEXT,
  supplier_id INTEGER REFERENCES suppliers(id), supplier_invoice_no TEXT,
  project_id INTEGER REFERENCES projects(id), warehouse_id INTEGER REFERENCES warehouses(id),
  rfq_id INTEGER, status TEXT NOT NULL DEFAULT 'draft',
  discount REAL NOT NULL DEFAULT 0, vat_pct REAL NOT NULL DEFAULT 14, notes TEXT,
  subtotal REAL NOT NULL DEFAULT 0, taxable REAL NOT NULL DEFAULT 0,
  vat_amount REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS purchase_lines(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id INTEGER NOT NULL REFERENCES purchases(id) ON DELETE CASCADE,
  position INTEGER, item_id INTEGER REFERENCES items(id), description TEXT, unit TEXT,
  qty REAL NOT NULL DEFAULT 0, unit_price REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS extracts(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE, date TEXT,
  project_id INTEGER NOT NULL REFERENCES projects(id), quotation_id INTEGER REFERENCES quotations(id),
  status TEXT NOT NULL DEFAULT 'draft',
  advance_deduct_pct REAL NOT NULL DEFAULT 0, retention_pct REAL NOT NULL DEFAULT 0,
  vat_pct REAL NOT NULL DEFAULT 14, other_deductions REAL NOT NULL DEFAULT 0, notes TEXT,
  gross_to_date REAL NOT NULL DEFAULT 0, previous_amount REAL NOT NULL DEFAULT 0,
  current_amount REAL NOT NULL DEFAULT 0, advance_deduct REAL NOT NULL DEFAULT 0,
  retention_amount REAL NOT NULL DEFAULT 0, vat_amount REAL NOT NULL DEFAULT 0, net REAL NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS extract_lines(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  doc_id INTEGER NOT NULL REFERENCES extracts(id) ON DELETE CASCADE,
  position INTEGER, quotation_line_id INTEGER, description TEXT, unit TEXT,
  contract_qty REAL NOT NULL DEFAULT 0, unit_price REAL NOT NULL DEFAULT 0,
  prev_qty REAL NOT NULL DEFAULT 0, cum_qty REAL NOT NULL DEFAULT 0
);
"#;

pub fn open(path: &Path) -> Result<Connection, String> {
    let conn = Connection::open(path).map_err(dberr)?;
    conn.execute_batch(
        "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;",
    )
    .map_err(dberr)?;
    migrate(&conn)?;
    Ok(conn)
}

pub const CCTV_SERVICES: &str = "('CCTV-S01','تركيب كاميرا مراقبة داخلية (Dome)','service','خدمات CCTV - كاميرات المراقبة','نقطة','خدمة مقترحة — حدّد سعر التكلفة والبيع'),
('CCTV-S02','تركيب كاميرا مراقبة خارجية (Bullet) مع الحامل','service','خدمات CCTV - كاميرات المراقبة','نقطة','خدمة مقترحة — حدّد سعر التكلفة والبيع'),
('CCTV-S03','تركيب كاميرا متحركة PTZ','service','خدمات CCTV - كاميرات المراقبة','نقطة','خدمة مقترحة — حدّد سعر التكلفة والبيع'),
('CCTV-S04','تمديد كابل كاميرا (كواكسيال / UTP)','service','خدمات CCTV - كاميرات المراقبة','م','خدمة مقترحة — حدّد سعر التكلفة والبيع'),
('CCTV-S05','توريد وتركيب خرطوم / ماسورة PVC للكابلات','service','خدمات CCTV - كاميرات المراقبة','م','خدمة مقترحة — حدّد سعر التكلفة والبيع'),
('CCTV-S06','تركيب وبرمجة جهاز تسجيل DVR / NVR','service','خدمات CCTV - كاميرات المراقبة','جهاز','خدمة مقترحة — حدّد سعر التكلفة والبيع'),
('CCTV-S07','تركيب هارد ديسك وضبط مدة التسجيل','service','خدمات CCTV - كاميرات المراقبة','جهاز','خدمة مقترحة — حدّد سعر التكلفة والبيع'),
('CCTV-S08','تركيب وتوصيل سويتش PoE','service','خدمات CCTV - كاميرات المراقبة','جهاز','خدمة مقترحة — حدّد سعر التكلفة والبيع'),
('CCTV-S09','تركيب شاشة عرض وتوصيلها بجهاز التسجيل','service','خدمات CCTV - كاميرات المراقبة','شاشة','خدمة مقترحة — حدّد سعر التكلفة والبيع'),
('CCTV-S10','تركيب باور سبلاي / UPS لنظام المراقبة','service','خدمات CCTV - كاميرات المراقبة','جهاز','خدمة مقترحة — حدّد سعر التكلفة والبيع'),
('CCTV-S11','تركيب كابينة (Rack) وتنظيم الكابلات','service','خدمات CCTV - كاميرات المراقبة','كابينة','خدمة مقترحة — حدّد سعر التكلفة والبيع'),
('CCTV-S12','تركيب كونكتورات BNC / RJ45 واختبار النقطة','service','خدمات CCTV - كاميرات المراقبة','نقطة','خدمة مقترحة — حدّد سعر التكلفة والبيع'),
('CCTV-S13','ضبط زوايا الكاميرات والتركيز','service','خدمات CCTV - كاميرات المراقبة','كاميرا','خدمة مقترحة — حدّد سعر التكلفة والبيع'),
('CCTV-S14','إعداد المشاهدة عن بعد على الموبايل والكمبيوتر','service','خدمات CCTV - كاميرات المراقبة','نظام','خدمة مقترحة — حدّد سعر التكلفة والبيع'),
('CCTV-S15','معاينة الموقع وتصميم توزيع الكاميرات','service','خدمات CCTV - كاميرات المراقبة','زيارة','خدمة مقترحة — حدّد سعر التكلفة والبيع'),
('CCTV-S16','صيانة دورية لنظام المراقبة','service','خدمات CCTV - كاميرات المراقبة','زيارة','خدمة مقترحة — حدّد سعر التكلفة والبيع'),
('CCTV-S17','عقد صيانة سنوي لنظام المراقبة','service','خدمات CCTV - كاميرات المراقبة','سنة','خدمة مقترحة — حدّد سعر التكلفة والبيع'),
('CCTV-S18','فك ونقل كاميرا لمكان جديد','service','خدمات CCTV - كاميرات المراقبة','كاميرا','خدمة مقترحة — حدّد سعر التكلفة والبيع'),
('CCTV-S19','تدريب العميل على تشغيل النظام','service','خدمات CCTV - كاميرات المراقبة','جلسة','خدمة مقترحة — حدّد سعر التكلفة والبيع'),
('CCTV-S20','تركيب حساس حركة / إنذار مرتبط بالكاميرات','service','خدمات CCTV - كاميرات المراقبة','نقطة','خدمة مقترحة — حدّد سعر التكلفة والبيع')";

pub fn migrate(conn: &Connection) -> Result<(), String> {
    let v: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(dberr)?;
    if v < 1 {
        conn.execute_batch(SCHEMA_V1).map_err(dberr)?;
        let defaults: &[(&str, &str)] = &[
            ("company_name", "Render"),
            ("company_name_en", "Render"),
            ("company_activity", "مقاولات وتوريدات"),
            ("company_address", ""),
            ("company_phone", ""),
            ("company_email", ""),
            ("company_tax_no", ""),
            ("company_cr", ""),
            ("currency", "ج.م"),
            ("vat_pct", "14"),
            ("overhead_pct", "10"),
            ("profit_pct", "15"),
            ("validity_days", "15"),
            ("prefix_quotation", "Q"),
            ("prefix_rfq", "RFQ"),
            ("prefix_sales", "INV"),
            ("prefix_purchase", "PO"),
            ("prefix_extract", "EX"),
            ("quotation_terms", "1. الأسعار سارية لمدة العرض المذكورة.\n2. الأسعار شاملة/غير شاملة ضريبة القيمة المضافة حسب الموضح بالعرض.\n3. يتم التوريد خلال المدة المتفق عليها من تاريخ استلام الدفعة المقدمة.\n4. أي أعمال إضافية خارج المقايسة يتم تسعيرها بشكل منفصل."),
            ("payment_terms", "دفعة مقدمة عند التعاقد، والباقي حسب المستخلصات."),
            ("print_signature", "المدير العام"),
            ("print_footer", ""),
            ("print_color", "#fbb321"),
            ("backup_dir", ""),
            ("last_backup_at", ""),
            ("auto_backup", "1"),
            ("logo", ""),
            ("onboarding_hidden", "0"),
        ];
        for (k, val) in defaults {
            conn.execute(
                "INSERT OR IGNORE INTO settings(key,value) VALUES(?1,?2)",
                params![k, val],
            )
            .map_err(dberr)?;
        }
        conn.execute(
            "INSERT INTO warehouses(code,name,location) VALUES('W-0001','المخزن الرئيسي','')",
            [],
        )
        .map_err(dberr)?;
        conn.execute_batch("PRAGMA user_version=1").map_err(dberr)?;
    }
    if v < 2 {
        // خدمات CCTV المقترحة (بدون أسعار: المستخدم يحدّدها)
        conn.execute_batch(&format!(
            "INSERT OR IGNORE INTO items(code,name,kind,category,unit,notes) VALUES\n{}; PRAGMA user_version=2;",
            CCTV_SERVICES
        ))
        .map_err(dberr)?;
    }
    Ok(())
}

/// ترجمة أخطاء SQLite لرسائل مفهومة.
pub fn dberr(e: rusqlite::Error) -> String {
    let s = e.to_string();
    if s.contains("UNIQUE constraint failed") {
        if s.contains("number") {
            return "رقم المستند ده مستخدم قبل كده".into();
        }
        if s.contains("username") {
            return "اسم المستخدم موجود قبل كده".into();
        }
        return "الكود ده مستخدم قبل كده، اختار كود تاني".into();
    }
    if s.contains("FOREIGN KEY constraint failed") {
        return "مينفعش تحذف أو تربط السجل ده: مرتبط بمستندات أو بيانات تانية".into();
    }
    if s.contains("NOT NULL constraint failed") {
        return format!("فيه حقل مطلوب فاضي ({})", s.split('.').last().unwrap_or(""));
    }
    s
}

pub fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum F {
    T,
    R,
    I,
}
use F::*;

pub struct Entity {
    pub name: &'static str,
    pub table: &'static str,
    pub fields: &'static [(&'static str, F)],
    pub required: &'static [(&'static str, &'static str)],
    pub search: &'static [&'static str],
    pub list_sql: &'static str,
    pub order: &'static str,
    pub date_col: Option<&'static str>,
    pub code_prefix: Option<&'static str>,
}

pub const CLIENT_BAL: &str = "(t.opening_balance
 + IFNULL((SELECT SUM(s.total) FROM sales s WHERE s.client_id=t.id AND s.status='posted'),0)
 + IFNULL((SELECT SUM(e.net) FROM extracts e JOIN projects p ON p.id=e.project_id WHERE p.client_id=t.id AND e.status='approved'),0)
 - IFNULL((SELECT SUM(y.amount) FROM payments y WHERE y.client_id=t.id AND y.party_type='client' AND y.direction='in'),0)
 + IFNULL((SELECT SUM(y.amount) FROM payments y WHERE y.client_id=t.id AND y.party_type='client' AND y.direction='out'),0))";

pub const SUPPLIER_BAL: &str = "(t.opening_balance
 + IFNULL((SELECT SUM(p.total) FROM purchases p WHERE p.supplier_id=t.id AND p.status='posted'),0)
 - IFNULL((SELECT SUM(y.amount) FROM payments y WHERE y.supplier_id=t.id AND y.party_type='supplier' AND y.direction='out'),0)
 + IFNULL((SELECT SUM(y.amount) FROM payments y WHERE y.supplier_id=t.id AND y.party_type='supplier' AND y.direction='in'),0))";

pub fn entities() -> Vec<Entity> {
    vec![
        Entity {
            name: "clients",
            table: "clients",
            fields: &[
                ("code", T), ("name", T), ("contact_person", T), ("phone", T), ("phone2", T),
                ("email", T), ("address", T), ("tax_no", T), ("commercial_reg", T),
                ("opening_balance", R), ("notes", T),
            ],
            required: &[("name", "اسم العميل")],
            search: &["t.code", "t.name", "t.phone", "t.contact_person", "t.tax_no"],
            list_sql: "SELECT t.*, ROUND(BAL,2) AS balance FROM clients t",
            order: "t.name",
            date_col: None,
            code_prefix: Some("C"),
        },
        Entity {
            name: "suppliers",
            table: "suppliers",
            fields: &[
                ("code", T), ("name", T), ("contact_person", T), ("phone", T), ("phone2", T),
                ("email", T), ("address", T), ("branches", T), ("tax_no", T), ("payment_terms", T),
                ("delivery_days", I), ("opening_balance", R), ("notes", T),
            ],
            required: &[("name", "اسم المورد")],
            search: &["t.code", "t.name", "t.phone", "t.contact_person", "t.branches"],
            list_sql: "SELECT t.*, ROUND(SBAL,2) AS balance FROM suppliers t",
            order: "t.name",
            date_col: None,
            code_prefix: Some("S"),
        },
        Entity {
            name: "items",
            table: "items",
            fields: &[
                ("code", T), ("name", T), ("kind", T), ("category", T), ("unit", T), ("brand", T),
                ("cost_price", R), ("sale_price", R), ("use_approved_price", I), ("min_stock", R),
                ("notes", T), ("active", I),
            ],
            required: &[("name", "اسم الصنف")],
            search: &["t.code", "t.name", "t.category", "t.brand"],
            list_sql: "SELECT t.*, ROUND(IFNULL((SELECT SUM(m.qty) FROM stock_moves m WHERE m.item_id=t.id),0),3) AS stock FROM items t",
            order: "t.code",
            date_col: None,
            code_prefix: Some("I"),
        },
        Entity {
            name: "item_components",
            table: "item_components",
            fields: &[("item_id", I), ("component_id", I), ("qty", R), ("waste_pct", R), ("notes", T)],
            required: &[("item_id", "البند"), ("component_id", "المكوّن")],
            search: &["c.name", "c.code"],
            list_sql: "SELECT t.*, c.code AS component_code, c.name AS component_name, c.unit AS component_unit, c.kind AS component_kind FROM item_components t JOIN items c ON c.id=t.component_id",
            order: "t.id",
            date_col: None,
            code_prefix: None,
        },
        Entity {
            name: "approved_prices",
            table: "approved_prices",
            fields: &[
                ("item_id", I), ("supplier_id", I), ("price", R), ("currency", T), ("exchange_rate", R),
                ("shipping", R), ("customs", R), ("other_costs", R), ("valid_from", T), ("valid_to", T),
                ("is_approved", I), ("rfq_id", I), ("notes", T),
            ],
            required: &[("item_id", "الصنف")],
            search: &["i.code", "i.name", "s.name"],
            list_sql: "SELECT t.*, i.code AS item_code, i.name AS item_name, i.unit AS item_unit, s.name AS supplier_name,
              ROUND((t.price+t.shipping+t.customs+t.other_costs)*t.exchange_rate,4) AS landed_cost
              FROM approved_prices t JOIN items i ON i.id=t.item_id LEFT JOIN suppliers s ON s.id=t.supplier_id",
            order: "t.valid_from DESC, t.id DESC",
            date_col: Some("t.valid_from"),
            code_prefix: None,
        },
        Entity {
            name: "warehouses",
            table: "warehouses",
            fields: &[("code", T), ("name", T), ("location", T), ("keeper", T), ("notes", T)],
            required: &[("name", "اسم المخزن")],
            search: &["t.code", "t.name", "t.location"],
            list_sql: "SELECT t.*, ROUND(IFNULL((SELECT SUM(m.qty*m.unit_cost) FROM stock_moves m WHERE m.warehouse_id=t.id),0),2) AS stock_value FROM warehouses t",
            order: "t.id",
            date_col: None,
            code_prefix: Some("W"),
        },
        Entity {
            name: "projects",
            table: "projects",
            fields: &[
                ("code", T), ("name", T), ("client_id", I), ("quotation_id", I), ("location", T),
                ("start_date", T), ("end_date", T), ("status", T), ("contract_value", R), ("notes", T),
            ],
            required: &[("name", "اسم المشروع")],
            search: &["t.code", "t.name", "c.name", "t.location"],
            list_sql: "SELECT t.*, c.name AS client_name FROM projects t LEFT JOIN clients c ON c.id=t.client_id",
            order: "t.id DESC",
            date_col: None,
            code_prefix: Some("P"),
        },
        Entity {
            name: "employees",
            table: "employees",
            fields: &[
                ("code", T), ("name", T), ("job_title", T), ("phone", T), ("national_id", T),
                ("pay_type", T), ("salary", R), ("hire_date", T), ("active", I), ("notes", T),
            ],
            required: &[("name", "اسم الموظف")],
            search: &["t.code", "t.name", "t.job_title", "t.phone"],
            list_sql: "SELECT t.*, ROUND(IFNULL((SELECT SUM(x.amount) FROM expenses x WHERE x.employee_id=t.id),0),2) AS total_paid FROM employees t",
            order: "t.name",
            date_col: None,
            code_prefix: Some("E"),
        },
        Entity {
            name: "expenses",
            table: "expenses",
            fields: &[
                ("date", T), ("category", T), ("description", T), ("amount", R), ("project_id", I),
                ("employee_id", I), ("method", T), ("ref_no", T), ("notes", T),
            ],
            required: &[("date", "التاريخ"), ("amount", "المبلغ")],
            search: &["t.category", "t.description", "p.name", "e.name", "t.ref_no"],
            list_sql: "SELECT t.*, p.name AS project_name, e.name AS employee_name FROM expenses t LEFT JOIN projects p ON p.id=t.project_id LEFT JOIN employees e ON e.id=t.employee_id",
            order: "t.date DESC, t.id DESC",
            date_col: Some("t.date"),
            code_prefix: None,
        },
        Entity {
            name: "payments",
            table: "payments",
            fields: &[
                ("date", T), ("direction", T), ("party_type", T), ("client_id", I), ("supplier_id", I),
                ("project_id", I), ("doc_ref", T), ("amount", R), ("method", T), ("ref_no", T), ("notes", T),
            ],
            required: &[("date", "التاريخ"), ("amount", "المبلغ")],
            search: &["c.name", "s.name", "t.doc_ref", "t.ref_no", "t.notes"],
            list_sql: "SELECT t.*, c.name AS client_name, s.name AS supplier_name, p.name AS project_name,
              COALESCE(c.name, s.name) AS party_name FROM payments t LEFT JOIN clients c ON c.id=t.client_id
              LEFT JOIN suppliers s ON s.id=t.supplier_id LEFT JOIN projects p ON p.id=t.project_id",
            order: "t.date DESC, t.id DESC",
            date_col: Some("t.date"),
            code_prefix: None,
        },
        Entity {
            name: "appointments",
            table: "appointments",
            fields: &[
                ("date", T), ("time", T), ("title", T), ("kind", T), ("client_id", I), ("project_id", I),
                ("notes", T), ("done", I),
            ],
            required: &[("date", "التاريخ"), ("title", "العنوان")],
            search: &["t.title", "t.notes", "c.name", "p.name"],
            list_sql: "SELECT t.*, c.name AS client_name, p.name AS project_name FROM appointments t LEFT JOIN clients c ON c.id=t.client_id LEFT JOIN projects p ON p.id=t.project_id",
            order: "t.date, t.time",
            date_col: Some("t.date"),
            code_prefix: None,
        },
        Entity {
            name: "stock_moves",
            table: "stock_moves",
            fields: &[
                ("date", T), ("item_id", I), ("warehouse_id", I), ("qty", R), ("unit_cost", R),
                ("move_type", T), ("project_id", I), ("doc_type", T), ("doc_id", I), ("notes", T),
            ],
            required: &[("date", "التاريخ"), ("item_id", "الصنف"), ("move_type", "نوع الحركة")],
            search: &["i.code", "i.name", "w.name", "p.name", "t.notes"],
            list_sql: "SELECT t.*, i.code AS item_code, i.name AS item_name, i.unit AS item_unit, w.name AS warehouse_name, p.name AS project_name,
              ROUND(t.qty*t.unit_cost,2) AS value
              FROM stock_moves t JOIN items i ON i.id=t.item_id LEFT JOIN warehouses w ON w.id=t.warehouse_id LEFT JOIN projects p ON p.id=t.project_id",
            order: "t.date DESC, t.id DESC",
            date_col: Some("t.date"),
            code_prefix: None,
        },
        // ── المستندات (الحفظ من docs.rs، العرض والحذف من هنا) ──
        Entity {
            name: "quotations",
            table: "quotations",
            fields: &[
                ("number", T), ("version", I), ("parent_id", I), ("date", T), ("client_id", I), ("project_id", I),
                ("title", T), ("status", T), ("scope", T), ("overhead_pct", R), ("profit_pct", R),
                ("discount", R), ("vat_pct", R), ("advance_pct", R), ("retention_pct", R),
                ("validity_days", I), ("payment_terms", T), ("delivery_terms", T), ("terms", T),
                ("notes", T), ("lost_reason", T), ("total_cost", R), ("subtotal", R), ("taxable", R),
                ("vat_amount", R), ("total", R), ("created_by", T), ("updated_at", T),
            ],
            required: &[("number", "رقم العرض")],
            search: &["t.number", "t.title", "c.name", "p.name"],
            list_sql: "SELECT t.*, c.name AS client_name, p.name AS project_name,
              ROUND(t.taxable - t.total_cost,2) AS profit FROM quotations t
              LEFT JOIN clients c ON c.id=t.client_id LEFT JOIN projects p ON p.id=t.project_id",
            order: "t.date DESC, t.id DESC",
            date_col: Some("t.date"),
            code_prefix: None,
        },
        Entity {
            name: "rfqs",
            table: "rfqs",
            fields: &[
                ("number", T), ("date", T), ("due_date", T), ("supplier_id", I), ("project_id", I),
                ("status", T), ("vat_pct", R), ("discount", R), ("notes", T), ("subtotal", R),
                ("taxable", R), ("vat_amount", R), ("total", R),
            ],
            required: &[("number", "رقم الطلب")],
            search: &["t.number", "s.name", "p.name", "t.notes"],
            list_sql: "SELECT t.*, s.name AS supplier_name, p.name AS project_name FROM rfqs t
              LEFT JOIN suppliers s ON s.id=t.supplier_id LEFT JOIN projects p ON p.id=t.project_id",
            order: "t.date DESC, t.id DESC",
            date_col: Some("t.date"),
            code_prefix: None,
        },
        Entity {
            name: "sales",
            table: "sales",
            fields: &[
                ("number", T), ("date", T), ("due_date", T), ("client_id", I), ("project_id", I),
                ("warehouse_id", I), ("quotation_id", I), ("status", T), ("discount", R), ("vat_pct", R),
                ("notes", T), ("total_cost", R), ("subtotal", R), ("taxable", R), ("vat_amount", R), ("total", R),
            ],
            required: &[("number", "رقم الفاتورة")],
            search: &["t.number", "c.name", "p.name", "t.notes"],
            list_sql: "SELECT t.*, c.name AS client_name, p.name AS project_name, w.name AS warehouse_name,
              ROUND(t.taxable - t.total_cost,2) AS profit FROM sales t
              LEFT JOIN clients c ON c.id=t.client_id LEFT JOIN projects p ON p.id=t.project_id LEFT JOIN warehouses w ON w.id=t.warehouse_id",
            order: "t.date DESC, t.id DESC",
            date_col: Some("t.date"),
            code_prefix: None,
        },
        Entity {
            name: "purchases",
            table: "purchases",
            fields: &[
                ("number", T), ("date", T), ("due_date", T), ("supplier_id", I), ("supplier_invoice_no", T),
                ("project_id", I), ("warehouse_id", I), ("rfq_id", I), ("status", T), ("discount", R),
                ("vat_pct", R), ("notes", T), ("subtotal", R), ("taxable", R), ("vat_amount", R), ("total", R),
            ],
            required: &[("number", "رقم الفاتورة")],
            search: &["t.number", "t.supplier_invoice_no", "s.name", "p.name"],
            list_sql: "SELECT t.*, s.name AS supplier_name, p.name AS project_name, w.name AS warehouse_name FROM purchases t
              LEFT JOIN suppliers s ON s.id=t.supplier_id LEFT JOIN projects p ON p.id=t.project_id LEFT JOIN warehouses w ON w.id=t.warehouse_id",
            order: "t.date DESC, t.id DESC",
            date_col: Some("t.date"),
            code_prefix: None,
        },
        Entity {
            name: "extracts",
            table: "extracts",
            fields: &[
                ("number", T), ("date", T), ("project_id", I), ("quotation_id", I), ("status", T),
                ("advance_deduct_pct", R), ("retention_pct", R), ("vat_pct", R), ("other_deductions", R),
                ("notes", T), ("gross_to_date", R), ("previous_amount", R), ("current_amount", R),
                ("advance_deduct", R), ("retention_amount", R), ("vat_amount", R), ("net", R),
            ],
            required: &[("number", "رقم المستخلص"), ("project_id", "المشروع")],
            search: &["t.number", "p.name", "c.name"],
            list_sql: "SELECT t.*, p.name AS project_name, p.client_id AS client_id, c.name AS client_name, q.number AS quotation_number FROM extracts t
              JOIN projects p ON p.id=t.project_id LEFT JOIN clients c ON c.id=p.client_id LEFT JOIN quotations q ON q.id=t.quotation_id",
            order: "t.date DESC, t.id DESC",
            date_col: Some("t.date"),
            code_prefix: None,
        },
    ]
}

pub fn entity(name: &str) -> Result<Entity, String> {
    entities()
        .into_iter()
        .find(|e| e.name == name)
        .ok_or_else(|| format!("شاشة غير معروفة: {name}"))
}

pub fn list_sql(e: &Entity) -> String {
    e.list_sql
        .replace("SBAL", SUPPLIER_BAL)
        .replace("BAL", CLIENT_BAL)
}

/// تحويل أي قيمة لرقم: بيقبل الأرقام العربية والفواصل.
pub fn num(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(0.0),
        Value::String(s) => parse_num(s),
        Value::Bool(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        _ => 0.0,
    }
}

pub fn parse_num(s: &str) -> f64 {
    let mut out = String::new();
    for ch in s.trim().chars() {
        match ch {
            '٠'..='٩' => out.push(char::from_u32('0' as u32 + (ch as u32 - '٠' as u32)).unwrap()),
            '۰'..='۹' => out.push(char::from_u32('0' as u32 + (ch as u32 - '۰' as u32)).unwrap()),
            '٫' => out.push('.'),
            ',' | '٬' | ' ' | '%' => {}
            _ => out.push(ch),
        }
    }
    out.parse::<f64>().unwrap_or(0.0)
}

pub fn getn(m: &Map<String, Value>, k: &str) -> f64 {
    m.get(k).map(num).unwrap_or(0.0)
}

pub fn gets(m: &Map<String, Value>, k: &str) -> String {
    match m.get(k) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Null) | None => String::new(),
        Some(v) => v.to_string(),
    }
}

pub fn geti(m: &Map<String, Value>, k: &str) -> Option<i64> {
    let x = m.get(k).map(num).unwrap_or(0.0) as i64;
    if x > 0 {
        Some(x)
    } else {
        None
    }
}

fn is_empty(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => true,
        Some(Value::String(s)) => s.trim().is_empty(),
        Some(Value::Number(n)) => n.as_f64() == Some(0.0) && false,
        _ => false,
    }
}

pub fn to_sql(v: &Value, f: F) -> SqlValue {
    match f {
        T => match v {
            Value::Null => SqlValue::Null,
            Value::String(s) => {
                if s.trim().is_empty() {
                    SqlValue::Null
                } else {
                    SqlValue::Text(s.trim().to_string())
                }
            }
            Value::Number(n) => SqlValue::Text(n.to_string()),
            Value::Bool(b) => SqlValue::Text(b.to_string()),
            other => SqlValue::Text(other.to_string()),
        },
        R => SqlValue::Real(num(v)),
        I => match v {
            Value::Null => SqlValue::Null,
            Value::Bool(b) => SqlValue::Integer(*b as i64),
            Value::String(s) if s.trim().is_empty() => SqlValue::Null,
            other => SqlValue::Integer(num(other).round() as i64),
        },
    }
}

pub fn rows_json(conn: &Connection, sql: &str, params: &[SqlValue]) -> Result<Vec<Value>, String> {
    let mut st = conn.prepare(sql).map_err(dberr)?;
    let names: Vec<String> = st.column_names().iter().map(|s| s.to_string()).collect();
    let mut rows = st.query(params_from_iter(params.iter())).map_err(dberr)?;
    let mut out = Vec::new();
    while let Some(r) = rows.next().map_err(dberr)? {
        let mut m = Map::new();
        for (i, n) in names.iter().enumerate() {
            let v = match r.get_ref(i).map_err(dberr)? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(x) => json!(x),
                ValueRef::Real(x) => json!(x),
                ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
                ValueRef::Blob(_) => Value::Null,
            };
            m.insert(n.clone(), v);
        }
        out.push(Value::Object(m));
    }
    Ok(out)
}

pub fn one_json(conn: &Connection, sql: &str, params: &[SqlValue]) -> Result<Option<Value>, String> {
    Ok(rows_json(conn, sql, params)?.into_iter().next())
}

pub fn scalar_f(conn: &Connection, sql: &str, params: &[SqlValue]) -> f64 {
    conn.query_row(sql, params_from_iter(params.iter()), |r| {
        r.get::<_, Option<f64>>(0)
    })
    .ok()
    .flatten()
    .unwrap_or(0.0)
}

pub fn scalar_i(conn: &Connection, sql: &str, params: &[SqlValue]) -> i64 {
    conn.query_row(sql, params_from_iter(params.iter()), |r| {
        r.get::<_, Option<i64>>(0)
    })
    .ok()
    .flatten()
    .unwrap_or(0)
}

pub fn list(conn: &Connection, ent: &Entity, q: &Map<String, Value>) -> Result<Vec<Value>, String> {
    let mut sql = format!("SELECT * FROM ({}) WHERE 1=1", "SELECT 1");
    // نبني الاستعلام مباشرة بدون subquery حتى تشتغل أسماء الأعمدة المختصرة t.
    sql.clear();
    sql.push_str(&list_sql(ent));
    let mut wh: Vec<String> = vec![];
    let mut ps: Vec<SqlValue> = vec![];
    let search = gets(q, "search");
    if !search.trim().is_empty() && !ent.search.is_empty() {
        let like = format!("%{}%", search.trim());
        let parts: Vec<String> = ent
            .search
            .iter()
            .map(|c| {
                ps.push(SqlValue::Text(like.clone()));
                format!("{c} LIKE ?")
            })
            .collect();
        wh.push(format!("({})", parts.join(" OR ")));
    }
    if let Some(Value::Object(f)) = q.get("filters") {
        for (k, v) in f {
            if v.is_null() || (v.is_string() && v.as_str() == Some("")) {
                continue;
            }
            if let Some((name, ft)) = ent.fields.iter().find(|(n, _)| n == k) {
                wh.push(format!("t.{name} = ?"));
                ps.push(to_sql(v, *ft));
            } else if k == "id" {
                wh.push("t.id = ?".into());
                ps.push(SqlValue::Integer(num(v) as i64));
            }
        }
    }
    if let Some(dc) = ent.date_col {
        let from = gets(q, "date_from");
        let to = gets(q, "date_to");
        if !from.is_empty() {
            wh.push(format!("{dc} >= ?"));
            ps.push(SqlValue::Text(from));
        }
        if !to.is_empty() {
            wh.push(format!("{dc} <= ?"));
            ps.push(SqlValue::Text(to));
        }
    }
    if !wh.is_empty() {
        sql.push_str(" WHERE ");
        sql.push_str(&wh.join(" AND "));
    }
    sql.push_str(" ORDER BY ");
    sql.push_str(ent.order);
    let limit = getn(q, "limit") as i64;
    if limit > 0 {
        sql.push_str(&format!(" LIMIT {limit}"));
    }
    rows_json(conn, &sql, &ps)
}

pub fn get(conn: &Connection, ent: &Entity, id: i64) -> Result<Value, String> {
    let sql = format!("{} WHERE t.id = ?", list_sql(ent));
    one_json(conn, &sql, &[SqlValue::Integer(id)])?
        .ok_or_else(|| "السجل غير موجود (ممكن يكون اتحذف)".to_string())
}

pub fn next_code(conn: &Connection, table: &str, prefix: &str) -> String {
    let n = scalar_i(
        conn,
        &format!(
            "SELECT MAX(CAST(SUBSTR(code, {}) AS INTEGER)) FROM {table} WHERE code LIKE ?",
            prefix.chars().count() + 2
        ),
        &[SqlValue::Text(format!("{prefix}-%"))],
    );
    format!("{prefix}-{:04}", n + 1)
}

pub fn save(conn: &Connection, ent: &Entity, rec: &Map<String, Value>) -> Result<i64, String> {
    let id = getn(rec, "id") as i64;
    for (k, label) in ent.required {
        if (id == 0 || rec.contains_key(*k)) && is_empty(rec.get(*k)) {
            return Err(format!("لازم تكتب: {label}"));
        }
    }
    let mut cols: Vec<&str> = vec![];
    let mut vals: Vec<SqlValue> = vec![];
    for (f, t) in ent.fields {
        if let Some(v) = rec.get(*f) {
            cols.push(f);
            vals.push(to_sql(v, *t));
        }
    }
    if id > 0 {
        if cols.is_empty() {
            return Ok(id);
        }
        let set: Vec<String> = cols.iter().map(|c| format!("{c}=?")).collect();
        let sql = format!("UPDATE {} SET {} WHERE id=?", ent.table, set.join(","));
        vals.push(SqlValue::Integer(id));
        let n = conn
            .execute(&sql, params_from_iter(vals.iter()))
            .map_err(dberr)?;
        if n == 0 {
            return Err("السجل غير موجود".into());
        }
        Ok(id)
    } else {
        if let Some(p) = ent.code_prefix {
            let pos = cols.iter().position(|c| *c == "code");
            let empty = match pos {
                Some(i) => matches!(vals[i], SqlValue::Null),
                None => true,
            };
            if empty {
                let code = next_code(conn, ent.table, p);
                match pos {
                    Some(i) => vals[i] = SqlValue::Text(code),
                    None => {
                        cols.push("code");
                        vals.push(SqlValue::Text(code));
                    }
                }
            }
        }
        let qs: Vec<&str> = cols.iter().map(|_| "?").collect();
        let sql = format!(
            "INSERT INTO {}({}) VALUES({})",
            ent.table,
            cols.join(","),
            qs.join(",")
        );
        conn.execute(&sql, params_from_iter(vals.iter()))
            .map_err(dberr)?;
        Ok(conn.last_insert_rowid())
    }
}

pub fn delete(conn: &Connection, ent: &Entity, id: i64) -> Result<(), String> {
    conn.execute(&format!("DELETE FROM {} WHERE id=?", ent.table), [id])
        .map_err(dberr)?;
    conn.execute(
        "DELETE FROM attachments WHERE entity=?1 AND record_id=?2",
        params![ent.name, id],
    )
    .map_err(dberr)?;
    Ok(())
}

pub fn audit(conn: &Connection, user: &str, action: &str, entity: &str, id: i64, details: &str) {
    let _ = conn.execute(
        "INSERT INTO audit_log(username,action,entity,record_id,details) VALUES(?1,?2,?3,?4,?5)",
        params![user, action, entity, id, details],
    );
}

pub fn setting(conn: &Connection, key: &str) -> String {
    conn.query_row("SELECT value FROM settings WHERE key=?1", [key], |r| {
        r.get::<_, Option<String>>(0)
    })
    .ok()
    .flatten()
    .unwrap_or_default()
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        params![key, value],
    )
    .map_err(dberr)?;
    Ok(())
}

pub fn today() -> String {
    chrono::Local::now().format("%Y-%m-%d").to_string()
}

pub fn now() -> String {
    chrono::Local::now().format("%Y-%m-%d %H:%M:%S").to_string()
}
