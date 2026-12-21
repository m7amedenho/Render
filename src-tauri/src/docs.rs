//! المستندات: المقايسات، طلبات الأسعار، المبيعات، المشتريات، المستخلصات.
use crate::calc::{self, r2};
use crate::db::{self, dberr, gets, geti, getn, F, F::*};
use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection};
use serde_json::{json, Map, Value};

pub struct DocKind {
    pub kind: &'static str,
    pub entity: &'static str,
    pub lines_table: &'static str,
    pub line_fields: &'static [(&'static str, F)],
    pub prefix_key: &'static str,
    pub default_prefix: &'static str,
}

pub fn kind(k: &str) -> Result<DocKind, String> {
    Ok(match k {
        "quotation" => DocKind {
            kind: "quotation",
            entity: "quotations",
            lines_table: "quotation_lines",
            line_fields: &[
                ("position", I), ("section", T), ("item_id", I), ("description", T), ("unit", T),
                ("qty", R), ("unit_cost", R), ("unit_price", R), ("price_locked", I), ("notes", T),
            ],
            prefix_key: "prefix_quotation",
            default_prefix: "Q",
        },
        "rfq" => DocKind {
            kind: "rfq",
            entity: "rfqs",
            lines_table: "rfq_lines",
            line_fields: &[
                ("position", I), ("item_id", I), ("description", T), ("unit", T), ("qty", R),
                ("unit_price", R), ("notes", T),
            ],
            prefix_key: "prefix_rfq",
            default_prefix: "RFQ",
        },
        "sales" => DocKind {
            kind: "sales",
            entity: "sales",
            lines_table: "sales_lines",
            line_fields: &[
                ("position", I), ("item_id", I), ("description", T), ("unit", T), ("qty", R),
                ("unit_price", R), ("unit_cost", R),
            ],
            prefix_key: "prefix_sales",
            default_prefix: "INV",
        },
        "purchase" => DocKind {
            kind: "purchase",
            entity: "purchases",
            lines_table: "purchase_lines",
            line_fields: &[
                ("position", I), ("item_id", I), ("description", T), ("unit", T), ("qty", R),
                ("unit_price", R),
            ],
            prefix_key: "prefix_purchase",
            default_prefix: "PO",
        },
        "extract" => DocKind {
            kind: "extract",
            entity: "extracts",
            lines_table: "extract_lines",
            line_fields: &[
                ("position", I), ("quotation_line_id", I), ("description", T), ("unit", T),
                ("contract_qty", R), ("unit_price", R), ("prev_qty", R), ("cum_qty", R),
            ],
            prefix_key: "prefix_extract",
            default_prefix: "EX",
        },
        _ => return Err("نوع مستند غير معروف".into()),
    })
}

pub fn next_number(conn: &Connection, dk: &DocKind) -> String {
    let mut prefix = db::setting(conn, dk.prefix_key);
    if prefix.trim().is_empty() {
        prefix = dk.default_prefix.to_string();
    }
    let year = chrono::Local::now().format("%Y").to_string();
    let base = format!("{}-{}-", prefix.trim(), year);
    let ent = db::entity(dk.entity).unwrap();
    let n = db::scalar_i(
        conn,
        &format!(
            "SELECT MAX(CAST(SUBSTR(number, {}) AS INTEGER)) FROM {} WHERE number LIKE ?",
            base.chars().count() + 1,
            ent.table
        ),
        &[SqlValue::Text(format!("{base}%"))],
    );
    format!("{base}{:04}", n + 1)
}

fn lines_of(conn: &Connection, dk: &DocKind, id: i64) -> Result<Vec<Value>, String> {
    let sql = if dk.kind == "extract" {
        format!("SELECT l.* FROM {} l WHERE l.doc_id=? ORDER BY l.position, l.id", dk.lines_table)
    } else {
        format!(
            "SELECT l.*, i.code AS item_code, i.kind AS item_kind FROM {} l LEFT JOIN items i ON i.id=l.item_id WHERE l.doc_id=? ORDER BY l.position, l.id",
            dk.lines_table
        )
    };
    db::rows_json(conn, &sql, &[SqlValue::Integer(id)])
}

pub fn get(conn: &Connection, k: &str, id: i64) -> Result<Value, String> {
    let dk = kind(k)?;
    let ent = db::entity(dk.entity)?;
    let header = db::get(conn, &ent, id)?;
    let lines = lines_of(conn, &dk, id)?;
    let mut doc = Map::new();
    doc.insert("header".into(), header);
    doc.insert("lines".into(), Value::Array(lines));
    calc::calc_doc(conn, k, &mut doc).ok();
    Ok(Value::Object(doc))
}

pub fn new_doc(conn: &Connection, k: &str) -> Result<Value, String> {
    let dk = kind(k)?;
    let mut h = Map::new();
    h.insert("id".into(), json!(0));
    h.insert("number".into(), json!(next_number(conn, &dk)));
    h.insert("date".into(), json!(db::today()));
    h.insert("status".into(), json!("draft"));
    h.insert("discount".into(), json!(0));
    let vat = db::parse_num(&db::setting(conn, "vat_pct"));
    match k {
        "quotation" => {
            h.insert("version".into(), json!(1));
            h.insert("scope".into(), json!("supply_install"));
            h.insert("overhead_pct".into(), json!(db::parse_num(&db::setting(conn, "overhead_pct"))));
            h.insert("profit_pct".into(), json!(db::parse_num(&db::setting(conn, "profit_pct"))));
            h.insert("vat_pct".into(), json!(vat));
            h.insert("advance_pct".into(), json!(0));
            h.insert("retention_pct".into(), json!(0));
            h.insert("validity_days".into(), json!(db::parse_num(&db::setting(conn, "validity_days")) as i64));
            h.insert("terms".into(), json!(db::setting(conn, "quotation_terms")));
            h.insert("payment_terms".into(), json!(db::setting(conn, "payment_terms")));
        }
        "rfq" => {
            h.insert("vat_pct".into(), json!(0));
        }
        "extract" => {
            h.insert("vat_pct".into(), json!(vat));
            h.insert("advance_deduct_pct".into(), json!(0));
            h.insert("retention_pct".into(), json!(0));
            h.insert("other_deductions".into(), json!(0));
        }
        _ => {
            h.insert("vat_pct".into(), json!(vat));
            let w = db::scalar_i(conn, "SELECT MIN(id) FROM warehouses", &[]);
            if w > 0 {
                h.insert("warehouse_id".into(), json!(w));
            }
        }
    }
    let mut doc = Map::new();
    doc.insert("header".into(), Value::Object(h));
    doc.insert("lines".into(), json!([]));
    calc::calc_doc(conn, k, &mut doc).ok();
    Ok(Value::Object(doc))
}

/// الحفظ: يعيد الحساب في الباك إند (مصدر الحقيقة)، ويحفظ الرأس والسطور ويحدّث المخزون في معاملة واحدة.
pub fn save(conn: &Connection, k: &str, mut doc: Map<String, Value>, user: &str) -> Result<Value, String> {
    let dk = kind(k)?;
    let ent = db::entity(dk.entity)?;
    calc::calc_doc(conn, k, &mut doc)?;
    let mut h = doc
        .get("header")
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    let lines: Vec<Map<String, Value>> = doc
        .get("lines")
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|v| v.as_object().cloned())
        .collect();

    // تحقق منطقي
    for (i, l) in lines.iter().enumerate() {
        if gets(l, "description").trim().is_empty() && geti(l, "item_id").is_none() {
            return Err(format!("السطر {}: لازم تختار صنف أو تكتب بيان", i + 1));
        }
    }
    match k {
        "sales" if gets(&h, "status") == "posted" && geti(&h, "client_id").is_none() => {
            return Err("اختار العميل قبل ترحيل الفاتورة".into())
        }
        "purchase" if gets(&h, "status") == "posted" => {
            if geti(&h, "supplier_id").is_none() {
                return Err("اختار المورد قبل ترحيل الفاتورة".into());
            }
            if geti(&h, "warehouse_id").is_none() && geti(&h, "project_id").is_none() {
                return Err("اختار المخزن اللي هيستلم البضاعة، أو المشروع اللي هتتصرف عليه مباشرة".into());
            }
        }
        "sales" if gets(&h, "status") == "posted" && geti(&h, "warehouse_id").is_none() => {
            let has_stock = lines.iter().any(|l| is_stock_line(conn, l));
            if has_stock {
                return Err("اختار المخزن اللي هيتصرف منه".into());
            }
        }
        "rfq" if geti(&h, "supplier_id").is_none() => return Err("اختار المورد".into()),
        "extract" if geti(&h, "project_id").is_none() => return Err("اختار المشروع".into()),
        _ => {}
    }
    if k == "quotation" {
        h.insert("updated_at".into(), json!(db::now()));
        if getn(&h, "id") as i64 == 0 {
            h.insert("created_by".into(), json!(user));
        }
        if gets(&h, "status") == "lost" && gets(&h, "lost_reason").trim().is_empty() {
            return Err("اكتب سبب خسارة العرض (مهم للتحليل بعدين)".into());
        }
    }

    let tx = conn.unchecked_transaction().map_err(dberr)?;
    let id = db::save(&tx, &ent, &h)?;
    // السطور بتحتفظ بأرقامها (مهم عشان المستخلصات مربوطة بسطور المقايسة)
    let existing: Vec<i64> = {
        let mut st = tx
            .prepare(&format!("SELECT id FROM {} WHERE doc_id=?1", dk.lines_table))
            .map_err(dberr)?;
        let v = st
            .query_map([id], |r| r.get(0))
            .map_err(dberr)?
            .filter_map(|x| x.ok())
            .collect();
        v
    };
    let keep: Vec<i64> = lines
        .iter()
        .filter_map(|l| geti(l, "id"))
        .filter(|x| existing.contains(x))
        .collect();
    for old in &existing {
        if !keep.contains(old) {
            if k == "quotation" {
                let used = db::scalar_i(
                    &tx,
                    "SELECT COUNT(*) FROM extract_lines WHERE quotation_line_id=?",
                    &[SqlValue::Integer(*old)],
                );
                if used > 0 {
                    return Err("مينفعش تمسح بند عليه كميات في مستخلصات".into());
                }
            }
            tx.execute(&format!("DELETE FROM {} WHERE id=?", dk.lines_table), [old])
                .map_err(dberr)?;
        }
    }
    let cols: Vec<&str> = dk.line_fields.iter().map(|(n, _)| *n).collect();
    let sql = format!(
        "INSERT INTO {}(doc_id,{}) VALUES(?,{})",
        dk.lines_table,
        cols.join(","),
        cols.iter().map(|_| "?").collect::<Vec<_>>().join(",")
    );
    let usql = format!(
        "UPDATE {} SET {} WHERE id=? AND doc_id=?",
        dk.lines_table,
        cols.iter().map(|c| format!("{c}=?")).collect::<Vec<_>>().join(",")
    );
    for l in &lines {
        if let Some(lid) = geti(l, "id").filter(|x| keep.contains(x)) {
            let mut vals: Vec<SqlValue> = vec![];
            for (f, t) in dk.line_fields {
                vals.push(match l.get(*f) {
                    Some(v) => db::to_sql(v, *t),
                    None => match t {
                        R => SqlValue::Real(0.0),
                        I if *f == "price_locked" => SqlValue::Integer(0),
                        _ => SqlValue::Null,
                    },
                });
            }
            vals.push(SqlValue::Integer(lid));
            vals.push(SqlValue::Integer(id));
            tx.execute(&usql, params_from_iter(vals.iter())).map_err(dberr)?;
            continue;
        }
        let mut vals = vec![SqlValue::Integer(id)];
        for (f, t) in dk.line_fields {
            vals.push(match l.get(*f) {
                Some(v) => db::to_sql(v, *t),
                None => match t {
                    R => SqlValue::Real(0.0),
                    I if *f == "price_locked" => SqlValue::Integer(0),
                    _ => SqlValue::Null,
                },
            });
        }
        tx.execute(&sql, params_from_iter(vals.iter())).map_err(dberr)?;
    }
    post_stock(&tx, k, id, &h, &lines)?;
    if k == "quotation" {
        // لو العرض اتكسب ومربوط بمشروع: قيمة العقد = الخاضع للضريبة
        if gets(&h, "status") == "won" {
            if let Some(p) = geti(&h, "project_id") {
                tx.execute(
                    "UPDATE projects SET contract_value=?1, quotation_id=?2 WHERE id=?3",
                    params![getn(&h, "taxable"), id, p],
                )
                .map_err(dberr)?;
            }
        }
    }
    db::audit(&tx, user, "save", dk.entity, id, &gets(&h, "number"));
    tx.commit().map_err(dberr)?;
    get(conn, k, id)
}

fn is_stock_line(conn: &Connection, l: &Map<String, Value>) -> bool {
    match geti(l, "item_id") {
        Some(item) => {
            let kind: String = conn
                .query_row("SELECT kind FROM items WHERE id=?1", [item], |r| r.get(0))
                .unwrap_or_default();
            kind == "material"
        }
        None => false,
    }
}

/// حركات المخزون من المستند: بتتمسح وتتعمل من جديد كل حفظ، وبتتعمل بس لو المستند "مُرحّل".
fn post_stock(
    conn: &Connection,
    k: &str,
    id: i64,
    h: &Map<String, Value>,
    lines: &[Map<String, Value>],
) -> Result<(), String> {
    if k != "sales" && k != "purchase" {
        return Ok(());
    }
    conn.execute(
        "DELETE FROM stock_moves WHERE doc_type=?1 AND doc_id=?2",
        params![k, id],
    )
    .map_err(dberr)?;
    if gets(h, "status") != "posted" {
        return Ok(());
    }
    let date = gets(h, "date");
    let wh = geti(h, "warehouse_id");
    let project = geti(h, "project_id");
    let subtotal = getn(h, "subtotal");
    let discount = getn(h, "discount");
    // الخصم بيتوزع على الأصناف بنسبة قيمتها: تكلفة الوحدة الفعلية = السعر × (1 − الخصم ÷ الإجمالي)
    let disc_factor = if subtotal > 0.0 { 1.0 - discount / subtotal } else { 1.0 };
    for l in lines {
        if !is_stock_line(conn, l) {
            continue;
        }
        let item = geti(l, "item_id").unwrap();
        let qty = getn(l, "qty");
        if qty == 0.0 {
            continue;
        }
        if k == "purchase" {
            if project.is_some() && wh.is_none() {
                continue; // مشتريات على المشروع مباشرة = تكلفة مشروع مش مخزون
            }
            let uc = calc::r4(getn(l, "unit_price") * disc_factor);
            conn.execute(
                "INSERT INTO stock_moves(date,item_id,warehouse_id,qty,unit_cost,move_type,project_id,doc_type,doc_id,notes)
                 VALUES(?1,?2,?3,?4,?5,'purchase',NULL,'purchase',?6,?7)",
                params![date, item, wh, qty, uc, id, gets(h, "number")],
            )
            .map_err(dberr)?;
        } else {
            let uc = getn(l, "unit_cost");
            conn.execute(
                "INSERT INTO stock_moves(date,item_id,warehouse_id,qty,unit_cost,move_type,project_id,doc_type,doc_id,notes)
                 VALUES(?1,?2,?3,?4,?5,'sale',?6,'sales',?7,?8)",
                params![date, item, wh, -qty, uc, project, id, gets(h, "number")],
            )
            .map_err(dberr)?;
        }
    }
    Ok(())
}

pub fn delete(conn: &Connection, k: &str, id: i64, user: &str) -> Result<(), String> {
    let dk = kind(k)?;
    let ent = db::entity(dk.entity)?;
    let tx = conn.unchecked_transaction().map_err(dberr)?;
    if k == "quotation" {
        let n = db::scalar_i(
            &tx,
            "SELECT COUNT(*) FROM extracts WHERE quotation_id=?",
            &[SqlValue::Integer(id)],
        );
        if n > 0 {
            return Err("العرض ده عليه مستخلصات، احذفها الأول".into());
        }
        tx.execute("UPDATE projects SET quotation_id=NULL WHERE quotation_id=?1", [id])
            .map_err(dberr)?;
    }
    if k == "sales" || k == "purchase" {
        tx.execute(
            "DELETE FROM stock_moves WHERE doc_type=?1 AND doc_id=?2",
            params![k, id],
        )
        .map_err(dberr)?;
    }
    db::delete(&tx, &ent, id)?;
    db::audit(&tx, user, "delete", dk.entity, id, "");
    tx.commit().map_err(dberr)?;
    Ok(())
}

fn strip_ids(doc: &mut Map<String, Value>) {
    if let Some(Value::Object(h)) = doc.get_mut("header") {
        for k in ["id", "created_at", "updated_at"] {
            h.remove(k);
        }
        h.insert("id".into(), json!(0));
    }
    if let Some(Value::Array(ls)) = doc.get_mut("lines") {
        for l in ls.iter_mut() {
            if let Some(o) = l.as_object_mut() {
                o.remove("id");
                o.remove("doc_id");
            }
        }
    }
}

/// نسخة جديدة من العرض (نفس الرقم، رقم إصدار أعلى) — العرض القديم بيفضل زي ما هو.
pub fn quotation_new_version(conn: &Connection, id: i64, user: &str) -> Result<Value, String> {
    let mut doc = get(conn, "quotation", id)?.as_object().cloned().unwrap();
    let number = doc["header"]["number"].as_str().unwrap_or("").to_string();
    let maxv = db::scalar_i(
        conn,
        "SELECT MAX(version) FROM quotations WHERE number=?",
        &[SqlValue::Text(number)],
    );
    strip_ids(&mut doc);
    if let Some(Value::Object(h)) = doc.get_mut("header") {
        h.insert("version".into(), json!(maxv + 1));
        h.insert("parent_id".into(), json!(id));
        h.insert("status".into(), json!("draft"));
        h.insert("date".into(), json!(db::today()));
        h.insert("lost_reason".into(), Value::Null);
    }
    save(conn, "quotation", doc, user)
}

pub fn duplicate(conn: &Connection, k: &str, id: i64, user: &str) -> Result<Value, String> {
    let dk = kind(k)?;
    let mut doc = get(conn, k, id)?.as_object().cloned().unwrap();
    strip_ids(&mut doc);
    if let Some(Value::Object(h)) = doc.get_mut("header") {
        h.insert("number".into(), json!(next_number(conn, &dk)));
        h.insert("status".into(), json!("draft"));
        h.insert("date".into(), json!(db::today()));
        if k == "quotation" {
            h.insert("version".into(), json!(1));
            h.insert("parent_id".into(), Value::Null);
            h.insert("lost_reason".into(), Value::Null);
        }
    }
    save(conn, k, doc, user)
}

/// تحويل عرض سعر لمشروع (لما العميل يوافق).
pub fn quotation_to_project(conn: &Connection, id: i64, user: &str) -> Result<i64, String> {
    let doc = get(conn, "quotation", id)?;
    let h = doc["header"].as_object().cloned().unwrap_or_default();
    if let Some(p) = geti(&h, "project_id") {
        conn.execute(
            "UPDATE projects SET quotation_id=?1, contract_value=?2 WHERE id=?3",
            params![id, getn(&h, "taxable"), p],
        )
        .map_err(dberr)?;
        conn.execute("UPDATE quotations SET status='won' WHERE id=?1", [id])
            .map_err(dberr)?;
        return Ok(p);
    }
    let ent = db::entity("projects")?;
    let title = gets(&h, "title");
    let mut p = Map::new();
    p.insert(
        "name".into(),
        json!(if title.trim().is_empty() { format!("مشروع {}", gets(&h, "number")) } else { title }),
    );
    p.insert("client_id".into(), h.get("client_id").cloned().unwrap_or(Value::Null));
    p.insert("quotation_id".into(), json!(id));
    p.insert("start_date".into(), json!(db::today()));
    p.insert("status".into(), json!("active"));
    p.insert("contract_value".into(), json!(getn(&h, "taxable")));
    let tx = conn.unchecked_transaction().map_err(dberr)?;
    let pid = db::save(&tx, &ent, &p)?;
    tx.execute(
        "UPDATE quotations SET status='won', project_id=?1 WHERE id=?2",
        params![pid, id],
    )
    .map_err(dberr)?;
    db::audit(&tx, user, "to_project", "quotations", id, "");
    tx.commit().map_err(dberr)?;
    Ok(pid)
}

/// فاتورة مبيعات (مسودة) من أصناف الخامات اللي في العرض.
pub fn quotation_to_sales(conn: &Connection, id: i64, user: &str) -> Result<Value, String> {
    let q = get(conn, "quotation", id)?;
    let h = q["header"].as_object().cloned().unwrap_or_default();
    let mut doc = new_doc(conn, "sales")?.as_object().cloned().unwrap();
    if let Some(Value::Object(sh)) = doc.get_mut("header") {
        sh.insert("client_id".into(), h.get("client_id").cloned().unwrap_or(Value::Null));
        sh.insert("project_id".into(), h.get("project_id").cloned().unwrap_or(Value::Null));
        sh.insert("quotation_id".into(), json!(id));
        sh.insert("vat_pct".into(), h.get("vat_pct").cloned().unwrap_or(json!(0)));
        sh.insert("notes".into(), json!(format!("من عرض السعر {}", gets(&h, "number"))));
    }
    let lines: Vec<Value> = q["lines"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|l| {
            let o = l.as_object()?;
            Some(json!({
                "item_id": o.get("item_id").cloned().unwrap_or(Value::Null),
                "description": o.get("description").cloned().unwrap_or(Value::Null),
                "unit": o.get("unit").cloned().unwrap_or(Value::Null),
                "qty": o.get("qty").cloned().unwrap_or(json!(0)),
                "unit_price": o.get("unit_price").cloned().unwrap_or(json!(0)),
                "unit_cost": 0
            }))
        })
        .collect();
    doc.insert("lines".into(), Value::Array(lines));
    save(conn, "sales", doc, user)
}

/// اعتماد أسعار طلب عرض الأسعار: كل سطر عليه سعر بيتسجل في "الأسعار المعتمدة".
pub fn rfq_approve(conn: &Connection, id: i64, user: &str) -> Result<i64, String> {
    let doc = get(conn, "rfq", id)?;
    let h = doc["header"].as_object().cloned().unwrap_or_default();
    let sup = geti(&h, "supplier_id").ok_or("الطلب مفيهوش مورد")?;
    let date = gets(&h, "date");
    let tx = conn.unchecked_transaction().map_err(dberr)?;
    tx.execute("DELETE FROM approved_prices WHERE rfq_id=?1", [id])
        .map_err(dberr)?;
    let mut n = 0;
    for l in doc["lines"].as_array().cloned().unwrap_or_default() {
        let o = l.as_object().cloned().unwrap_or_default();
        let price = getn(&o, "unit_price");
        if let (Some(item), true) = (geti(&o, "item_id"), price > 0.0) {
            tx.execute(
                "INSERT INTO approved_prices(item_id,supplier_id,price,currency,exchange_rate,valid_from,is_approved,rfq_id,notes)
                 VALUES(?1,?2,?3,'EGP',1,?4,1,?5,?6)",
                params![item, sup, price, date, id, format!("من طلب الأسعار {}", gets(&h, "number"))],
            )
            .map_err(dberr)?;
            n += 1;
        }
    }
    if n == 0 {
        return Err("مفيش أسطر عليها أصناف وأسعار عشان تتعتمد".into());
    }
    tx.execute("UPDATE rfqs SET status='approved' WHERE id=?1", [id])
        .map_err(dberr)?;
    db::audit(&tx, user, "approve", "rfqs", id, "");
    tx.commit().map_err(dberr)?;
    Ok(n)
}

pub fn rfq_to_purchase(conn: &Connection, id: i64, user: &str) -> Result<Value, String> {
    let r = get(conn, "rfq", id)?;
    let h = r["header"].as_object().cloned().unwrap_or_default();
    let mut doc = new_doc(conn, "purchase")?.as_object().cloned().unwrap();
    if let Some(Value::Object(ph)) = doc.get_mut("header") {
        ph.insert("supplier_id".into(), h.get("supplier_id").cloned().unwrap_or(Value::Null));
        ph.insert("project_id".into(), h.get("project_id").cloned().unwrap_or(Value::Null));
        ph.insert("rfq_id".into(), json!(id));
        ph.insert("notes".into(), json!(format!("من طلب الأسعار {}", gets(&h, "number"))));
    }
    let lines: Vec<Value> = r["lines"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|l| {
            json!({"item_id": l["item_id"], "description": l["description"], "unit": l["unit"], "qty": l["qty"], "unit_price": l["unit_price"]})
        })
        .collect();
    doc.insert("lines".into(), Value::Array(lines));
    save(conn, "purchase", doc, user)
}

/// تجهيز مستخلص جديد لمشروع: بنود المقايسة المعتمدة + الكميات السابقة.
pub fn extract_prepare(conn: &Connection, project_id: i64) -> Result<Value, String> {
    let qid = db::scalar_i(
        conn,
        "SELECT COALESCE((SELECT quotation_id FROM projects WHERE id=?1),
                         (SELECT id FROM quotations WHERE project_id=?1 AND status='won' ORDER BY version DESC, id DESC LIMIT 1))",
        &[SqlValue::Integer(project_id)],
    );
    if qid == 0 {
        return Err("المشروع ده مش مربوط بعرض سعر معتمد (حالته \"تم الترسية\"). اربطه الأول من شاشة المقايسات".into());
    }
    let mut doc = new_doc(conn, "extract")?.as_object().cloned().unwrap();
    let q = get(conn, "quotation", qid)?;
    let qh = q["header"].as_object().cloned().unwrap_or_default();
    let prev_ret = db::scalar_f(
        conn,
        "SELECT retention_pct FROM extracts WHERE project_id=? ORDER BY id DESC LIMIT 1",
        &[SqlValue::Integer(project_id)],
    );
    if let Some(Value::Object(h)) = doc.get_mut("header") {
        h.insert("project_id".into(), json!(project_id));
        h.insert("quotation_id".into(), json!(qid));
        h.insert("vat_pct".into(), qh.get("vat_pct").cloned().unwrap_or(json!(0)));
        h.insert("advance_deduct_pct".into(), qh.get("advance_pct").cloned().unwrap_or(json!(0)));
        h.insert(
            "retention_pct".into(),
            json!(if prev_ret > 0.0 { prev_ret } else { getn(&qh, "retention_pct") }),
        );
    }
    let lines: Vec<Value> = q["lines"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|l| {
            let ql = l["id"].as_i64().unwrap_or(0);
            let prev = db::scalar_f(
                conn,
                "SELECT l.cum_qty FROM extract_lines l WHERE l.quotation_line_id=? ORDER BY l.doc_id DESC LIMIT 1",
                &[SqlValue::Integer(ql)],
            );
            json!({
                "quotation_line_id": ql, "description": l["description"], "unit": l["unit"],
                "contract_qty": l["qty"], "unit_price": l["unit_price"], "prev_qty": prev, "cum_qty": prev
            })
        })
        .collect();
    doc.insert("lines".into(), Value::Array(lines));
    calc::calc_doc(conn, "extract", &mut doc)?;
    Ok(Value::Object(doc))
}

/// تحويل مخزني بين مخزنين بنفس متوسط التكلفة.
pub fn stock_transfer(
    conn: &Connection,
    item: i64,
    from: i64,
    to: i64,
    qty: f64,
    date: &str,
    notes: &str,
) -> Result<(), String> {
    if from == to {
        return Err("المخزن المحوَّل منه هو نفس المحوَّل إليه".into());
    }
    if qty <= 0.0 {
        return Err("الكمية لازم تكون أكبر من صفر".into());
    }
    let avail = calc::stock_qty(conn, item, Some(from));
    if qty > avail + 1e-9 {
        return Err(format!("الرصيد المتاح في المخزن {avail} أقل من الكمية المطلوبة {qty}"));
    }
    let uc = calc::avg_cost(conn, item);
    let tx = conn.unchecked_transaction().map_err(dberr)?;
    tx.execute(
        "INSERT INTO stock_moves(date,item_id,warehouse_id,qty,unit_cost,move_type,notes) VALUES(?1,?2,?3,?4,?5,'transfer_out',?6)",
        params![date, item, from, -qty, uc, notes],
    )
    .map_err(dberr)?;
    tx.execute(
        "INSERT INTO stock_moves(date,item_id,warehouse_id,qty,unit_cost,move_type,notes) VALUES(?1,?2,?3,?4,?5,'transfer_in',?6)",
        params![date, item, to, qty, uc, notes],
    )
    .map_err(dberr)?;
    tx.commit().map_err(dberr)?;
    Ok(())
}

/// تجهيز حركة مخزنية يدوية قبل الحفظ: الإشارة حسب النوع والتكلفة من المتوسط لو فاضية.
pub fn normalize_move(conn: &Connection, rec: &mut Map<String, Value>) -> Result<(), String> {
    let t = gets(rec, "move_type");
    let qty = getn(rec, "qty").abs();
    if qty == 0.0 {
        return Err("الكمية لازم تكون أكبر من صفر".into());
    }
    let out = matches!(t.as_str(), "issue" | "adjust_out" | "sale" | "transfer_out");
    if t == "issue" && geti(rec, "project_id").is_none() {
        return Err("الصرف لازم يكون على مشروع".into());
    }
    if geti(rec, "warehouse_id").is_none() {
        return Err("اختار المخزن".into());
    }
    let item = geti(rec, "item_id").ok_or("اختار الصنف")?;
    if out {
        let avail = calc::stock_qty(conn, item, geti(rec, "warehouse_id"));
        let own = if getn(rec, "id") > 0.0 {
            db::scalar_f(conn, "SELECT qty FROM stock_moves WHERE id=?", &[SqlValue::Integer(getn(rec, "id") as i64)])
        } else {
            0.0
        };
        let avail = avail - own;
        if qty > avail + 1e-9 {
            return Err(format!("الرصيد المتاح {} أقل من الكمية {}", r2(avail), qty));
        }
    }
    rec.insert("qty".into(), json!(if out { -qty } else { qty }));
    if getn(rec, "unit_cost") <= 0.0 {
        rec.insert("unit_cost".into(), json!(calc::avg_cost(conn, item)));
    }
    Ok(())
}
