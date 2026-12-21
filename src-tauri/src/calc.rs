//! كل الحسابات هنا: معادلات واضحة، من غير تخمين.
//! أي رقم في البرنامج (سعر بند، إجمالي، ضريبة، ربح، رصيد) بيطلع من الدوال دي.
use crate::db::{self, getn, geti, num};
use rusqlite::types::Value as SqlValue;
use rusqlite::Connection;
use serde_json::{json, Map, Value};

/// تقريب لأقرب قرشين (منزلتين عشريتين) بطريقة ثابتة.
pub fn r2(x: f64) -> f64 {
    let v = (x * 100.0).round() / 100.0;
    if v == 0.0 {
        0.0
    } else {
        v
    }
}
pub fn r4(x: f64) -> f64 {
    (x * 10000.0).round() / 10000.0
}

fn pct(h: &Map<String, Value>, k: &str, label: &str) -> Result<f64, String> {
    let p = getn(h, k);
    if !(0.0..=100.0).contains(&p) {
        return Err(format!("{label} لازم تكون بين 0 و 100٪ (المكتوب {p})"));
    }
    Ok(p / 100.0)
}

/// تكلفة الوحدة الحالية لأي صنف:
/// - البند المركّب (تحليل سعر) = Σ (تكلفة المكوّن × الكمية × (1 + نسبة الهالك))
/// - الصنف العادي = أقل سعر معتمد ساري اليوم (السعر + الشحن + الجمارك + مصاريف أخرى) × سعر الصرف
///   ولو مفيش سعر معتمد ساري = سعر التكلفة المكتوب في الصنف.
pub fn item_cost(conn: &Connection, id: i64) -> f64 {
    item_cost_depth(conn, id, 0)
}

fn item_cost_depth(conn: &Connection, id: i64, depth: u32) -> f64 {
    if depth > 12 {
        return 0.0; // حماية من التكرار الدائري في التحليل
    }
    let row: Option<(String, f64, i64)> = conn
        .query_row(
            "SELECT kind, cost_price, use_approved_price FROM items WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .ok();
    let Some((kind, cost_price, use_ap)) = row else {
        return 0.0;
    };
    if kind == "composite" {
        let comps: Vec<(i64, f64, f64)> = {
            let mut st = match conn
                .prepare("SELECT component_id, qty, waste_pct FROM item_components WHERE item_id=?1")
            {
                Ok(s) => s,
                Err(_) => return 0.0,
            };
            st.query_map([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .map(|it| it.filter_map(|x| x.ok()).collect())
                .unwrap_or_default()
        };
        let mut total = 0.0;
        for (cid, qty, waste) in comps {
            total += item_cost_depth(conn, cid, depth + 1) * qty * (1.0 + waste / 100.0);
        }
        return r4(total);
    }
    if use_ap == 1 {
        if let Some(c) = approved_cost(conn, id) {
            return r4(c);
        }
    }
    cost_price
}

pub fn approved_cost(conn: &Connection, id: i64) -> Option<f64> {
    let today = db::today();
    conn.query_row(
        "SELECT MIN((price+shipping+customs+other_costs)*exchange_rate) FROM approved_prices
         WHERE item_id=?1 AND is_approved=1
           AND (valid_from IS NULL OR valid_from='' OR valid_from<=?2)
           AND (valid_to IS NULL OR valid_to='' OR valid_to>=?2)",
        rusqlite::params![id, today],
        |r| r.get::<_, Option<f64>>(0),
    )
    .ok()
    .flatten()
}

/// متوسط التكلفة المرجّح من حركات الدخول للمخزن، ولو مفيش حركات = تكلفة الصنف.
pub fn avg_cost(conn: &Connection, id: i64) -> f64 {
    let (q, v): (f64, f64) = conn
        .query_row(
            "SELECT IFNULL(SUM(qty),0), IFNULL(SUM(qty*unit_cost),0) FROM stock_moves WHERE item_id=?1 AND qty>0",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap_or((0.0, 0.0));
    if q > 0.0 {
        r4(v / q)
    } else {
        item_cost(conn, id)
    }
}

pub fn stock_qty(conn: &Connection, id: i64, warehouse: Option<i64>) -> f64 {
    match warehouse {
        Some(w) => db::scalar_f(
            conn,
            "SELECT SUM(qty) FROM stock_moves WHERE item_id=? AND warehouse_id=?",
            &[SqlValue::Integer(id), SqlValue::Integer(w)],
        ),
        None => db::scalar_f(
            conn,
            "SELECT SUM(qty) FROM stock_moves WHERE item_id=?",
            &[SqlValue::Integer(id)],
        ),
    }
}

fn lines_mut(doc: &mut Map<String, Value>) -> Vec<Map<String, Value>> {
    match doc.get("lines") {
        Some(Value::Array(a)) => a
            .iter()
            .filter_map(|v| v.as_object().cloned())
            .collect(),
        _ => vec![],
    }
}

fn header(doc: &Map<String, Value>) -> Map<String, Value> {
    doc.get("header")
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

fn check_qty(l: &Map<String, Value>, i: usize) -> Result<f64, String> {
    let q = getn(l, "qty");
    if q < 0.0 {
        return Err(format!("السطر {}: الكمية مينفعش تكون بالسالب", i + 1));
    }
    Ok(q)
}

/// المقايسة / عرض السعر.
/// سعر بيع الوحدة = تكلفة الوحدة × (1 + المصاريف الإدارية٪) × (1 + الربح٪)  (إلا لو السعر مثبّت يدوي)
/// الإجمالي قبل الخصم = Σ الكمية × سعر الوحدة
/// الخاضع للضريبة = الإجمالي − الخصم ، الضريبة = الخاضع × نسبة الضريبة
/// الإجمالي النهائي = الخاضع + الضريبة
/// الدفعة المقدمة = الإجمالي النهائي × نسبة الدفعة ، ضمان الأعمال = الخاضع × نسبة الضمان
/// صافي الربح = الخاضع − إجمالي التكلفة ، هامش الربح = الربح ÷ الخاضع
pub fn calc_quotation(doc: &mut Map<String, Value>) -> Result<(), String> {
    let mut h = header(doc);
    let oh = pct(&h, "overhead_pct", "المصاريف الإدارية")?;
    let pr = pct(&h, "profit_pct", "نسبة الربح")?;
    let vat = pct(&h, "vat_pct", "الضريبة")?;
    let adv = pct(&h, "advance_pct", "الدفعة المقدمة")?;
    let ret = pct(&h, "retention_pct", "ضمان الأعمال")?;
    let discount = getn(&h, "discount");
    let mut lines = lines_mut(doc);
    let mut total_cost = 0.0;
    let mut subtotal = 0.0;
    let mut sections: Vec<(String, f64, f64)> = vec![];
    for (i, l) in lines.iter_mut().enumerate() {
        let qty = check_qty(l, i)?;
        let uc = getn(l, "unit_cost");
        if uc < 0.0 {
            return Err(format!("السطر {}: التكلفة مينفعش تكون بالسالب", i + 1));
        }
        let locked = getn(l, "price_locked") as i64 == 1;
        let up = if locked {
            getn(l, "unit_price")
        } else {
            r2(uc * (1.0 + oh) * (1.0 + pr))
        };
        let amount = r2(qty * up);
        let cost_amount = r2(qty * uc);
        l.insert("position".into(), json!(i + 1));
        l.insert("unit_price".into(), json!(up));
        l.insert("amount".into(), json!(amount));
        l.insert("cost_amount".into(), json!(cost_amount));
        l.insert("line_profit".into(), json!(r2(amount - cost_amount)));
        total_cost += cost_amount;
        subtotal += amount;
        let sec = db::gets(l, "section");
        match sections.iter_mut().find(|s| s.0 == sec) {
            Some(s) => {
                s.1 += amount;
                s.2 += cost_amount;
            }
            None => sections.push((sec, amount, cost_amount)),
        }
    }
    let subtotal = r2(subtotal);
    let total_cost = r2(total_cost);
    if discount < 0.0 || discount > subtotal {
        return Err(format!(
            "الخصم لازم يكون بين 0 وإجمالي العرض ({subtotal})"
        ));
    }
    let taxable = r2(subtotal - discount);
    let vat_amount = r2(taxable * vat);
    let total = r2(taxable + vat_amount);
    let profit = r2(taxable - total_cost);
    h.insert("total_cost".into(), json!(total_cost));
    h.insert("subtotal".into(), json!(subtotal));
    h.insert("taxable".into(), json!(taxable));
    h.insert("vat_amount".into(), json!(vat_amount));
    h.insert("total".into(), json!(total));
    let mut t = Map::new();
    t.insert("total_cost".into(), json!(total_cost));
    t.insert("subtotal".into(), json!(subtotal));
    t.insert("discount".into(), json!(r2(discount)));
    t.insert("taxable".into(), json!(taxable));
    t.insert("vat_amount".into(), json!(vat_amount));
    t.insert("total".into(), json!(total));
    t.insert("advance_amount".into(), json!(r2(total * adv)));
    t.insert("retention_amount".into(), json!(r2(taxable * ret)));
    t.insert("profit".into(), json!(profit));
    t.insert(
        "margin_pct".into(),
        json!(if taxable > 0.0 { r2(profit / taxable * 100.0) } else { 0.0 }),
    );
    t.insert(
        "markup_pct".into(),
        json!(if total_cost > 0.0 { r2(profit / total_cost * 100.0) } else { 0.0 }),
    );
    t.insert(
        "sections".into(),
        Value::Array(
            sections
                .into_iter()
                .map(|(n, a, c)| json!({"section": n, "amount": r2(a), "cost": r2(c)}))
                .collect(),
        ),
    );
    doc.insert("header".into(), Value::Object(h));
    doc.insert(
        "lines".into(),
        Value::Array(lines.into_iter().map(Value::Object).collect()),
    );
    doc.insert("totals".into(), Value::Object(t));
    Ok(())
}

/// فواتير المبيعات والمشتريات وطلبات الأسعار:
/// قيمة السطر = الكمية × السعر ، الخاضع = الإجمالي − الخصم ، الضريبة = الخاضع × النسبة.
/// في المبيعات: تكلفة البضاعة = Σ الكمية × متوسط التكلفة، والربح = الخاضع − التكلفة.
pub fn calc_simple(conn: &Connection, kind: &str, doc: &mut Map<String, Value>) -> Result<(), String> {
    let mut h = header(doc);
    let vat = pct(&h, "vat_pct", "الضريبة")?;
    let discount = getn(&h, "discount");
    let mut lines = lines_mut(doc);
    let mut subtotal = 0.0;
    let mut total_cost = 0.0;
    for (i, l) in lines.iter_mut().enumerate() {
        let qty = check_qty(l, i)?;
        let price = getn(l, "unit_price");
        if price < 0.0 {
            return Err(format!("السطر {}: السعر مينفعش يكون بالسالب", i + 1));
        }
        let amount = r2(qty * price);
        l.insert("position".into(), json!(i + 1));
        l.insert("amount".into(), json!(amount));
        subtotal += amount;
        if kind == "sales" {
            let mut uc = getn(l, "unit_cost");
            if uc == 0.0 {
                if let Some(item) = geti(l, "item_id") {
                    uc = avg_cost(conn, item);
                }
            }
            l.insert("unit_cost".into(), json!(r4(uc)));
            let ca = r2(qty * uc);
            l.insert("cost_amount".into(), json!(ca));
            total_cost += ca;
        }
    }
    let subtotal = r2(subtotal);
    if discount < 0.0 || discount > subtotal {
        return Err(format!("الخصم لازم يكون بين 0 والإجمالي ({subtotal})"));
    }
    let taxable = r2(subtotal - discount);
    let vat_amount = r2(taxable * vat);
    let total = r2(taxable + vat_amount);
    h.insert("subtotal".into(), json!(subtotal));
    h.insert("taxable".into(), json!(taxable));
    h.insert("vat_amount".into(), json!(vat_amount));
    h.insert("total".into(), json!(total));
    let mut t = Map::new();
    t.insert("subtotal".into(), json!(subtotal));
    t.insert("discount".into(), json!(r2(discount)));
    t.insert("taxable".into(), json!(taxable));
    t.insert("vat_amount".into(), json!(vat_amount));
    t.insert("total".into(), json!(total));
    if kind == "sales" {
        let tc = r2(total_cost);
        h.insert("total_cost".into(), json!(tc));
        t.insert("total_cost".into(), json!(tc));
        t.insert("profit".into(), json!(r2(taxable - tc)));
        t.insert(
            "margin_pct".into(),
            json!(if taxable > 0.0 { r2((taxable - tc) / taxable * 100.0) } else { 0.0 }),
        );
    }
    doc.insert("header".into(), Value::Object(h));
    doc.insert(
        "lines".into(),
        Value::Array(lines.into_iter().map(Value::Object).collect()),
    );
    doc.insert("totals".into(), Value::Object(t));
    Ok(())
}

/// المستخلص (تراكمي):
/// الكمية السابقة = الكمية التراكمية في آخر مستخلص قبله لنفس بند المقايسة
/// قيمة الأعمال حتى تاريخه = Σ الكمية التراكمية × سعر الوحدة
/// قيمة السابق = Σ الكمية السابقة × سعر الوحدة ، الحالي = حتى تاريخه − السابق
/// خصم الدفعة المقدمة = الحالي × النسبة ، ضمان الأعمال = الحالي × النسبة
/// الضريبة = الحالي × النسبة ، الصافي = الحالي + الضريبة − خصم المقدم − الضمان − خصومات أخرى
pub fn calc_extract(conn: &Connection, doc: &mut Map<String, Value>) -> Result<(), String> {
    let mut h = header(doc);
    let adv = pct(&h, "advance_deduct_pct", "خصم الدفعة المقدمة")?;
    let ret = pct(&h, "retention_pct", "ضمان الأعمال")?;
    let vat = pct(&h, "vat_pct", "الضريبة")?;
    let other = getn(&h, "other_deductions");
    if other < 0.0 {
        return Err("الخصومات الأخرى مينفعش تكون بالسالب".into());
    }
    let this_id = getn(&h, "id") as i64;
    let qid = geti(&h, "quotation_id");
    let mut lines = lines_mut(doc);
    let mut gross = 0.0;
    let mut prev_total = 0.0;
    for (i, l) in lines.iter_mut().enumerate() {
        let cum = getn(l, "cum_qty");
        if cum < 0.0 {
            return Err(format!("السطر {}: الكمية التراكمية مينفعش تكون بالسالب", i + 1));
        }
        let prev = match (qid, geti(l, "quotation_line_id")) {
            (Some(_), Some(ql)) => {
                let sql = if this_id > 0 {
                    "SELECT l.cum_qty FROM extract_lines l JOIN extracts e ON e.id=l.doc_id
                     WHERE l.quotation_line_id=?1 AND e.id<?2 ORDER BY e.id DESC LIMIT 1"
                } else {
                    "SELECT l.cum_qty FROM extract_lines l JOIN extracts e ON e.id=l.doc_id
                     WHERE l.quotation_line_id=?1 AND e.id<?2 ORDER BY e.id DESC LIMIT 1"
                };
                let bound = if this_id > 0 { this_id } else { i64::MAX };
                db::scalar_f(conn, sql, &[SqlValue::Integer(ql), SqlValue::Integer(bound)])
            }
            _ => getn(l, "prev_qty"),
        };
        if cum + 1e-9 < prev {
            return Err(format!(
                "السطر {}: الكمية التراكمية ({cum}) أقل من السابقة ({prev}). التراكمي لازم يكون ≥ السابق",
                i + 1
            ));
        }
        let up = getn(l, "unit_price");
        let contract = getn(l, "contract_qty");
        l.insert("position".into(), json!(i + 1));
        l.insert("prev_qty".into(), json!(prev));
        l.insert("current_qty".into(), json!(r4(cum - prev)));
        l.insert("cum_amount".into(), json!(r2(cum * up)));
        l.insert("prev_amount".into(), json!(r2(prev * up)));
        l.insert("current_amount".into(), json!(r2((cum - prev) * up)));
        l.insert(
            "progress_pct".into(),
            json!(if contract > 0.0 { r2(cum / contract * 100.0) } else { 0.0 }),
        );
        gross += r2(cum * up);
        prev_total += r2(prev * up);
    }
    let gross = r2(gross);
    let previous = r2(prev_total);
    let current = r2(gross - previous);
    let adv_d = r2(current * adv);
    let ret_a = r2(current * ret);
    let vat_a = r2(current * vat);
    let net = r2(current + vat_a - adv_d - ret_a - other);
    for (k, v) in [
        ("gross_to_date", gross),
        ("previous_amount", previous),
        ("current_amount", current),
        ("advance_deduct", adv_d),
        ("retention_amount", ret_a),
        ("vat_amount", vat_a),
        ("net", net),
    ] {
        h.insert(k.into(), json!(v));
    }
    let t = json!({
        "gross_to_date": gross, "previous_amount": previous, "current_amount": current,
        "advance_deduct": adv_d, "retention_amount": ret_a, "vat_amount": vat_a,
        "other_deductions": r2(other), "net": net
    });
    doc.insert("header".into(), Value::Object(h));
    doc.insert(
        "lines".into(),
        Value::Array(lines.into_iter().map(Value::Object).collect()),
    );
    doc.insert("totals".into(), t);
    Ok(())
}

pub fn calc_doc(conn: &Connection, kind: &str, doc: &mut Map<String, Value>) -> Result<(), String> {
    match kind {
        "quotation" => calc_quotation(doc),
        "sales" | "purchase" | "rfq" => calc_simple(conn, kind, doc),
        "extract" => calc_extract(conn, doc),
        _ => Err("نوع مستند غير معروف".into()),
    }
}

/// تفاصيل تحليل سعر بند مركّب (للعرض والطباعة).
pub fn item_analysis(conn: &Connection, id: i64) -> Result<Value, String> {
    let comps = db::rows_json(
        conn,
        "SELECT t.*, c.code AS component_code, c.name AS component_name, c.unit AS component_unit, c.kind AS component_kind
         FROM item_components t JOIN items c ON c.id=t.component_id WHERE t.item_id=? ORDER BY t.id",
        &[SqlValue::Integer(id)],
    )?;
    let mut rows = vec![];
    let mut total = 0.0;
    let mut by_kind: Map<String, Value> = Map::new();
    for c in comps {
        let mut m = c.as_object().cloned().unwrap_or_default();
        let cid = getn(&m, "component_id") as i64;
        let uc = item_cost(conn, cid);
        let qty = getn(&m, "qty");
        let waste = getn(&m, "waste_pct");
        let eff = qty * (1.0 + waste / 100.0);
        let amount = r4(uc * eff);
        total += amount;
        let k = db::gets(&m, "component_kind");
        let prev = by_kind.get(&k).map(num).unwrap_or(0.0);
        by_kind.insert(k, json!(r4(prev + amount)));
        m.insert("unit_cost".into(), json!(uc));
        m.insert("effective_qty".into(), json!(r4(eff)));
        m.insert("amount".into(), json!(amount));
        rows.push(Value::Object(m));
    }
    Ok(json!({"components": rows, "total": r4(total), "by_kind": by_kind}))
}
