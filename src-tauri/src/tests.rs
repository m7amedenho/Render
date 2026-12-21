//! اختبارات السيناريوهات الكاملة بأرقام محسوبة يدوياً.
use crate::{calc, db, docs, reports};
use rusqlite::Connection;
use serde_json::{json, Map, Value};

fn mem() -> Connection {
    let c = Connection::open_in_memory().unwrap();
    c.execute_batch("PRAGMA foreign_keys=ON").unwrap();
    db::migrate(&c).unwrap();
    c
}
fn obj(v: Value) -> Map<String, Value> {
    v.as_object().unwrap().clone()
}
fn save(c: &Connection, e: &str, v: Value) -> i64 {
    db::save(c, &db::entity(e).unwrap(), &obj(v)).unwrap()
}
fn f(v: &Value, k: &str) -> f64 {
    v[k].as_f64().unwrap_or_else(|| panic!("missing {k} in {v}"))
}

#[test]
fn full_scenario() {
    let c = mem();
    let today = db::today();
    let client = save(&c, "clients", json!({"name": "عميل تجربة"}));
    let sup_a = save(&c, "suppliers", json!({"name": "مورد أ"}));
    let sup_b = save(&c, "suppliers", json!({"name": "مورد ب"}));
    // كود تلقائي
    let code: String = c.query_row("SELECT code FROM clients WHERE id=?1", [client], |r| r.get(0)).unwrap();
    assert_eq!(code, "C-0001");

    let cable = save(&c, "items", json!({"code": "CB1", "name": "كابل", "unit": "م", "kind": "material", "cost_price": 99, "use_approved_price": 1}));
    let labor = save(&c, "items", json!({"code": "LB1", "name": "فني", "unit": "يوم", "kind": "labor", "cost_price": 400}));
    // بدون سعر معتمد = السعر اليدوي
    assert_eq!(calc::item_cost(&c, cable), 99.0);
    // سعرين معتمدين: يختار الأقل بعد الإضافات
    save(&c, "approved_prices", json!({"item_id": cable, "supplier_id": sup_a, "price": 10, "exchange_rate": 1, "shipping": 0, "customs": 0, "other_costs": 0, "valid_from": today, "is_approved": 1}));
    save(&c, "approved_prices", json!({"item_id": cable, "supplier_id": sup_b, "price": 0.2, "exchange_rate": 50, "shipping": 0.01, "customs": 0, "other_costs": 0, "valid_from": today, "is_approved": 1}));
    // (0.2+0.01)*50 = 10.5 > 10 → 10
    assert_eq!(calc::item_cost(&c, cable), 10.0);

    // بند مركّب: 1.1 م كابل بهالك 10% + 0.05 يوم فني
    let point = save(&c, "items", json!({"code": "PT1", "name": "مخرج كهرباء", "unit": "نقطة", "kind": "composite"}));
    save(&c, "item_components", json!({"item_id": point, "component_id": cable, "qty": 1.1, "waste_pct": 10}));
    save(&c, "item_components", json!({"item_id": point, "component_id": labor, "qty": 0.05, "waste_pct": 0}));
    // 10*1.1*1.1 + 400*0.05 = 12.1 + 20 = 32.1
    assert!((calc::item_cost(&c, point) - 32.1).abs() < 1e-9);

    // مقايسة: 100 نقطة، مصاريف 10% ربح 20% ضريبة 14% خصم 100 مقدم 20% ضمان 5%
    let mut q = obj(docs::new_doc(&c, "quotation").unwrap());
    {
        let h = q.get_mut("header").unwrap().as_object_mut().unwrap();
        h.insert("client_id".into(), json!(client));
        h.insert("overhead_pct".into(), json!(10));
        h.insert("profit_pct".into(), json!(20));
        h.insert("vat_pct".into(), json!(14));
        h.insert("discount".into(), json!(100));
        h.insert("advance_pct".into(), json!(20));
        h.insert("retention_pct".into(), json!(5));
        h.insert("title".into(), json!("فيلا"));
    }
    q.insert("lines".into(), json!([
        {"section": "كهرباء", "item_id": point, "description": "مخرج", "unit": "نقطة", "qty": 100, "unit_cost": 32.1},
        {"section": "كهرباء", "description": "بند بسعر ثابت", "unit": "مقطوعية", "qty": 1, "unit_cost": 500, "unit_price": 450, "price_locked": 1}
    ]));
    let saved = docs::save(&c, "quotation", q, "admin").unwrap();
    let t = &saved["totals"];
    // سعر الوحدة = 32.1*1.1*1.2 = 42.372 → 42.37 ؛ 100 × 42.37 = 4237 ؛ + 450 = 4687
    assert_eq!(saved["lines"][0]["unit_price"].as_f64().unwrap(), 42.37);
    assert_eq!(f(t, "subtotal"), 4687.0);
    assert_eq!(f(t, "total_cost"), 3710.0); // 3210 + 500
    assert_eq!(f(t, "taxable"), 4587.0);
    assert_eq!(f(t, "vat_amount"), 642.18);
    assert_eq!(f(t, "total"), 5229.18);
    assert_eq!(f(t, "advance_amount"), 1045.84); // 5229.18*0.2 = 1045.836
    assert_eq!(f(t, "retention_amount"), 229.35);
    assert_eq!(f(t, "profit"), 877.0);
    let qid = saved["header"]["id"].as_i64().unwrap();
    assert_eq!(saved["header"]["number"].as_str().unwrap(), format!("Q-{}-0001", &today[..4]));

    // أخطاء منطقية
    let mut bad = obj(docs::get(&c, "quotation", qid).unwrap());
    bad.get_mut("header").unwrap()["discount"] = json!(999999);
    assert!(calc::calc_doc(&c, "quotation", &mut bad).is_err());
    let mut bad2 = obj(docs::get(&c, "quotation", qid).unwrap());
    bad2.get_mut("header").unwrap()["vat_pct"] = json!(140);
    assert!(calc::calc_doc(&c, "quotation", &mut bad2).is_err());

    // إصدار جديد
    let v2 = docs::quotation_new_version(&c, qid, "admin").unwrap();
    assert_eq!(v2["header"]["version"].as_i64().unwrap(), 2);
    assert_eq!(v2["header"]["number"], saved["header"]["number"]);

    // تحويل لمشروع
    let pid = docs::quotation_to_project(&c, qid, "admin").unwrap();
    let proj = db::get(&c, &db::entity("projects").unwrap(), pid).unwrap();
    assert_eq!(f(&proj, "contract_value"), 4587.0);

    // مستخلص 1: تنفيذ 40 نقطة
    let mut ex = obj(docs::extract_prepare(&c, pid).unwrap());
    ex.get_mut("lines").unwrap()[0]["cum_qty"] = json!(40);
    {
        let h = ex.get_mut("header").unwrap();
        h["status"] = json!("approved");
    }
    let ex1 = docs::save(&c, "extract", ex, "admin").unwrap();
    // 40 × 42.37 = 1694.8 ؛ ضريبة 14% = 237.27 ؛ مقدم 20% = 338.96 ؛ ضمان 5% = 84.74
    let t1 = &ex1["totals"];
    assert_eq!(f(t1, "current_amount"), 1694.8);
    assert_eq!(f(t1, "vat_amount"), 237.27);
    assert_eq!(f(t1, "advance_deduct"), 338.96);
    assert_eq!(f(t1, "retention_amount"), 84.74);
    assert_eq!(f(t1, "net"), 1508.37);
    // مستخلص 2: تراكمي 100 → الحالي 60
    let mut ex = obj(docs::extract_prepare(&c, pid).unwrap());
    assert_eq!(ex["lines"][0]["prev_qty"].as_f64().unwrap(), 40.0);
    ex.get_mut("lines").unwrap()[0]["cum_qty"] = json!(100);
    ex.get_mut("header").unwrap()["status"] = json!("approved");
    let ex2 = docs::save(&c, "extract", ex, "admin").unwrap();
    assert_eq!(f(&ex2["totals"], "current_amount"), 2542.2); // 60 × 42.37
    // تراكمي أقل من السابق = خطأ
    let mut ex = obj(docs::extract_prepare(&c, pid).unwrap());
    ex.get_mut("lines").unwrap()[0]["cum_qty"] = json!(10);
    assert!(docs::save(&c, "extract", ex, "admin").is_err());

    // مشتريات مُرحّلة لمخزن: 100 م × 10 خصم 100 → تكلفة الوحدة 9
    let wh: i64 = c.query_row("SELECT MIN(id) FROM warehouses", [], |r| r.get(0)).unwrap();
    let mut p = obj(docs::new_doc(&c, "purchase").unwrap());
    {
        let h = p.get_mut("header").unwrap();
        h["supplier_id"] = json!(sup_a);
        h["warehouse_id"] = json!(wh);
        h["status"] = json!("posted");
        h["discount"] = json!(100);
        h["vat_pct"] = json!(14);
    }
    p.insert("lines".into(), json!([{ "item_id": cable, "description": "كابل", "qty": 100, "unit_price": 10 }]));
    let pur = docs::save(&c, "purchase", p, "admin").unwrap();
    assert_eq!(f(&pur["totals"], "total"), 1026.0); // 900 × 1.14
    assert_eq!(calc::stock_qty(&c, cable, Some(wh)), 100.0);
    assert_eq!(calc::avg_cost(&c, cable), 9.0);

    // مبيعات مُرحّلة: 30 م × 15
    let mut s = obj(docs::new_doc(&c, "sales").unwrap());
    {
        let h = s.get_mut("header").unwrap();
        h["client_id"] = json!(client);
        h["warehouse_id"] = json!(wh);
        h["status"] = json!("posted");
        h["vat_pct"] = json!(0);
    }
    s.insert("lines".into(), json!([{ "item_id": cable, "description": "كابل", "qty": 30, "unit_price": 15 }]));
    let sale = docs::save(&c, "sales", s, "admin").unwrap();
    assert_eq!(f(&sale["totals"], "total_cost"), 270.0);
    assert_eq!(f(&sale["totals"], "profit"), 180.0);
    assert_eq!(calc::stock_qty(&c, cable, None), 70.0);

    // صرف 20 م لمشروع
    let mut mv = obj(json!({"date": today, "item_id": cable, "warehouse_id": wh, "qty": 20, "move_type": "issue", "project_id": pid}));
    docs::normalize_move(&c, &mut mv).unwrap();
    save(&c, "stock_moves", Value::Object(mv));
    assert_eq!(calc::stock_qty(&c, cable, None), 50.0);
    // صرف أكتر من الرصيد = خطأ
    let mut mv = obj(json!({"date": today, "item_id": cable, "warehouse_id": wh, "qty": 500, "move_type": "issue", "project_id": pid}));
    assert!(docs::normalize_move(&c, &mut mv).is_err());

    // مصروفات وتحصيل
    save(&c, "expenses", json!({"date": today, "category": "إيجار", "amount": 1000}));
    save(&c, "expenses", json!({"date": today, "category": "نقل", "amount": 200, "project_id": pid}));
    save(&c, "payments", json!({"date": today, "direction": "in", "party_type": "client", "client_id": client, "amount": 500}));
    save(&c, "payments", json!({"date": today, "direction": "out", "party_type": "supplier", "supplier_id": sup_a, "amount": 1026}));

    // الأرباح والخسائر
    let pnl = reports::pnl(&c, "2000-01-01", "2100-01-01").unwrap();
    // إيرادات = 450 + 1694.8 + 2542.2 = 4687
    assert_eq!(f(&pnl, "revenue"), 4687.0);
    assert_eq!(f(&pnl, "cogs"), 270.0);
    assert_eq!(f(&pnl, "stock_issues"), 180.0); // 20 × 9
    assert_eq!(f(&pnl, "project_expenses"), 200.0);
    assert_eq!(f(&pnl, "gross_profit"), 4037.0); // 4687 − 270 − 180 − 200
    assert_eq!(f(&pnl, "net_profit"), 3037.0);

    // رصيد العميل = 450 + 1508.37 + net2 − 500
    let net2 = f(&ex2["totals"], "net");
    let st = reports::statement(&c, "client", client, "", "").unwrap();
    assert!((f(&st, "closing") - calc::r2(450.0 + 1508.37 + net2 - 500.0)).abs() < 0.001);
    let sst = reports::statement(&c, "supplier", sup_a, "", "").unwrap();
    assert_eq!(f(&sst, "closing"), 0.0);
    let cl = db::list(&c, &db::entity("clients").unwrap(), &Map::new()).unwrap();
    assert!((f(&cl[0], "balance") - f(&st, "closing")).abs() < 0.001);

    // اليومية: 500 وارد − 1026 − 1000 − 200
    let j = reports::journal(&c, "2000-01-01", "2100-01-01").unwrap();
    assert_eq!(f(&j, "closing"), -1726.0);

    // طلب أسعار واعتماده
    let mut r = obj(docs::new_doc(&c, "rfq").unwrap());
    r.get_mut("header").unwrap()["supplier_id"] = json!(sup_b);
    r.insert("lines".into(), json!([{ "item_id": cable, "description": "كابل", "qty": 10, "unit_price": 8 }]));
    let rf = docs::save(&c, "rfq", r, "admin").unwrap();
    assert_eq!(docs::rfq_approve(&c, rf["header"]["id"].as_i64().unwrap(), "admin").unwrap(), 1);
    assert_eq!(calc::item_cost(&c, cable), 8.0);

    // تعديل المقايسة بعد المستخلص يحافظ على أرقام السطور
    let qdoc = docs::get(&c, "quotation", qid).unwrap();
    let line_id = qdoc["lines"][0]["id"].as_i64().unwrap();
    let again = docs::save(&c, "quotation", obj(qdoc), "admin").unwrap();
    assert_eq!(again["lines"][0]["id"].as_i64().unwrap(), line_id);

    // التقارير بتشتغل
    reports::dashboard(&c).unwrap();
    reports::project_report(&c, pid).unwrap();
    reports::inventory(&c, None).unwrap();
    reports::supplier_comparison(&c, None).unwrap();
    reports::quotation_stats(&c, "2000-01-01", "2100-01-01").unwrap();
    assert!(!reports::global_search(&c, "كابل").unwrap().as_array().unwrap().is_empty());

    // حذف فاتورة مبيعات يرجّع المخزون
    docs::delete(&c, "sales", sale["header"]["id"].as_i64().unwrap(), "admin").unwrap();
    assert_eq!(calc::stock_qty(&c, cable, None), 80.0);
    // حذف صنف مستخدم = ممنوع
    assert!(db::delete(&c, &db::entity("items").unwrap(), cable).is_err());
}

#[test]
fn cctv_services_seeded() {
    let c = mem();
    let n: i64 = c.query_row("SELECT COUNT(*) FROM items WHERE code LIKE 'CCTV-%' AND kind='service'", [], |r| r.get(0)).unwrap();
    assert_eq!(n, 20);
    db::migrate(&c).unwrap(); // إعادة الترحيل ما تكررش
    let n2: i64 = c.query_row("SELECT COUNT(*) FROM items WHERE code LIKE 'CCTV-%'", [], |r| r.get(0)).unwrap();
    assert_eq!(n2, 20);
}

#[test]
fn arabic_numbers_and_rounding() {
    assert_eq!(db::parse_num("١٬٢٣٤٫٥"), 1234.5);
    assert_eq!(db::parse_num("1,000"), 1000.0);
    assert_eq!(calc::r2(1045.836), 1045.84);
    assert_eq!(calc::r2(-0.001), 0.0);
}
