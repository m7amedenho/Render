#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod auth;
mod backup;
mod calc;
mod db;
mod docs;
mod excel;
mod reports;
#[cfg(test)]
mod tests;

use rusqlite::types::Value as SqlValue;
use rusqlite::Connection;
use serde_json::{json, Map, Value};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{Manager, State};

pub struct AppState {
    conn: Mutex<Connection>,
    user: Mutex<Option<auth::User>>,
    data_dir: PathBuf,
    db_path: PathBuf,
}

type R<T> = Result<T, String>;

fn user_of(s: &State<AppState>) -> R<auth::User> {
    s.user
        .lock()
        .map_err(db::err)?
        .clone()
        .ok_or_else(|| "سجّل الدخول الأول".to_string())
}

fn require(s: &State<AppState>, roles: &[&str]) -> R<auth::User> {
    let u = user_of(s)?;
    if roles.is_empty() || roles.contains(&u.role.as_str()) {
        Ok(u)
    } else {
        Err("الصلاحية دي مش متاحة لحسابك".into())
    }
}

const MANAGERS: &[&str] = &["admin", "estimator", "accountant"];

// ───────── الدخول والمستخدمين ─────────

#[tauri::command]
fn login(s: State<AppState>, username: String, password: String) -> R<Value> {
    let conn = s.conn.lock().map_err(db::err)?;
    let u = auth::login(&conn, &username, &password)?;
    let must_change = auth::is_default_password(&conn, u.id);
    db::audit(&conn, &u.username, "login", "users", u.id, "");
    *s.user.lock().map_err(db::err)? = Some(u.clone());
    Ok(json!({"user": u, "must_change": must_change}))
}

#[tauri::command]
fn logout(s: State<AppState>) -> R<()> {
    *s.user.lock().map_err(db::err)? = None;
    Ok(())
}

#[tauri::command]
fn current_user(s: State<AppState>) -> R<Option<auth::User>> {
    Ok(s.user.lock().map_err(db::err)?.clone())
}

#[tauri::command]
fn users_list(s: State<AppState>) -> R<Vec<Value>> {
    require(&s, &["admin"])?;
    let conn = s.conn.lock().map_err(db::err)?;
    db::rows_json(&conn, "SELECT id, username, full_name, role, active, created_at FROM users ORDER BY id", &[])
}

#[tauri::command]
fn user_save(
    s: State<AppState>,
    id: i64,
    username: String,
    full_name: String,
    role: String,
    password: String,
    active: bool,
) -> R<i64> {
    let me = require(&s, &["admin"])?;
    let conn = s.conn.lock().map_err(db::err)?;
    let id = auth::save_user(&conn, id, &username, &full_name, &role, &password, active)?;
    db::audit(&conn, &me.username, "save", "users", id, &username);
    Ok(id)
}

#[tauri::command]
fn user_delete(s: State<AppState>, id: i64) -> R<()> {
    let me = require(&s, &["admin"])?;
    if me.id == id {
        return Err("مينفعش تحذف حسابك وانت داخل بيه".into());
    }
    let conn = s.conn.lock().map_err(db::err)?;
    let admins = db::scalar_i(
        &conn,
        "SELECT COUNT(*) FROM users WHERE role='admin' AND active=1 AND id<>?",
        &[SqlValue::Integer(id)],
    );
    if admins == 0 {
        return Err("لازم يفضل مدير نظام واحد على الأقل".into());
    }
    conn.execute("DELETE FROM users WHERE id=?1", [id]).map_err(db::dberr)?;
    Ok(())
}

#[tauri::command]
fn change_password(s: State<AppState>, old_password: String, new_password: String) -> R<()> {
    let me = user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    auth::login(&conn, &me.username, &old_password).map_err(|_| "كلمة السر الحالية غلط".to_string())?;
    auth::set_password(&conn, me.id, &new_password)
}

// ───────── الإعدادات ─────────

#[tauri::command]
fn settings_get(s: State<AppState>) -> R<Map<String, Value>> {
    let conn = s.conn.lock().map_err(db::err)?;
    let rows = db::rows_json(&conn, "SELECT key, value FROM settings", &[])?;
    let mut m = Map::new();
    for r in rows {
        m.insert(
            r["key"].as_str().unwrap_or("").to_string(),
            r["value"].clone(),
        );
    }
    Ok(m)
}

#[tauri::command]
fn settings_set(s: State<AppState>, values: Map<String, Value>) -> R<()> {
    let me = user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    // أي مستخدم يقدر يخفي خطوات البداية، لكن باقي الإعدادات للمدير بس
    let only_ui = values.keys().all(|k| k == "onboarding_hidden");
    if !only_ui && me.role != "admin" {
        return Err("الإعدادات متاحة لمدير النظام بس".into());
    }
    for (k, v) in values {
        let val = match v {
            Value::String(x) => x,
            Value::Null => String::new(),
            other => other.to_string(),
        };
        db::set_setting(&conn, &k, &val)?;
    }
    db::audit(&conn, &me.username, "settings", "settings", 0, "");
    Ok(())
}

// ───────── الـ CRUD العام ─────────

fn is_doc_entity(e: &str) -> Option<&'static str> {
    match e {
        "quotations" => Some("quotation"),
        "rfqs" => Some("rfq"),
        "sales" => Some("sales"),
        "purchases" => Some("purchase"),
        "extracts" => Some("extract"),
        _ => None,
    }
}

#[tauri::command]
fn db_list(s: State<AppState>, entity: String, query: Option<Map<String, Value>>) -> R<Vec<Value>> {
    user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    let ent = db::entity(&entity)?;
    let mut rows = db::list(&conn, &ent, &query.unwrap_or_default())?;
    if entity == "items" {
        for r in rows.iter_mut() {
            let id = r["id"].as_i64().unwrap_or(0);
            r["current_cost"] = json!(calc::item_cost(&conn, id));
        }
    }
    Ok(rows)
}

#[tauri::command]
fn db_get(s: State<AppState>, entity: String, id: i64) -> R<Value> {
    user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    let mut v = db::get(&conn, &db::entity(&entity)?, id)?;
    if entity == "items" {
        v["current_cost"] = json!(calc::item_cost(&conn, id));
        v["avg_cost"] = json!(calc::avg_cost(&conn, id));
    }
    Ok(v)
}

#[tauri::command]
fn db_save(s: State<AppState>, entity: String, record: Map<String, Value>) -> R<Value> {
    let me = user_of(&s)?;
    if is_doc_entity(&entity).is_some() {
        return Err("المستندات بتتحفظ من شاشتها".into());
    }
    let conn = s.conn.lock().map_err(db::err)?;
    let ent = db::entity(&entity)?;
    let mut rec = record;
    match entity.as_str() {
        "stock_moves" => docs::normalize_move(&conn, &mut rec)?,
        "item_components" => {
            let item = db::geti(&rec, "item_id").ok_or("البند مش محدد")?;
            let comp = db::geti(&rec, "component_id").ok_or("اختار المكوّن")?;
            if item == comp {
                return Err("البند مينفعش يكون مكوّن في نفسه".into());
            }
            // منع التكرار الدائري: المكوّن ميكونش بيستخدم البند ده جواه
            if uses_item(&conn, comp, item, 0) {
                return Err("المكوّن ده بيستخدم البند ده جواه (تكرار دائري)".into());
            }
            if db::getn(&rec, "qty") <= 0.0 {
                return Err("الكمية لكل وحدة لازم تكون أكبر من صفر".into());
            }
            if db::getn(&rec, "waste_pct") < 0.0 {
                return Err("نسبة الهالك مينفعش تكون بالسالب".into());
            }
        }
        "approved_prices" => {
            if db::getn(&rec, "price") < 0.0 {
                return Err("السعر مينفعش يكون بالسالب".into());
            }
            if rec.contains_key("exchange_rate") && db::getn(&rec, "exchange_rate") <= 0.0 {
                return Err("سعر الصرف لازم يكون أكبر من صفر (1 للجنيه)".into());
            }
            let from = db::gets(&rec, "valid_from");
            let to = db::gets(&rec, "valid_to");
            if !from.is_empty() && !to.is_empty() && to < from {
                return Err("تاريخ نهاية السعر قبل تاريخ بدايته".into());
            }
        }
        "expenses" | "payments" => {
            if db::getn(&rec, "amount") <= 0.0 {
                return Err("المبلغ لازم يكون أكبر من صفر".into());
            }
            if entity == "payments" {
                let pt = db::gets(&rec, "party_type");
                if pt == "client" && db::geti(&rec, "client_id").is_none() {
                    return Err("اختار العميل".into());
                }
                if pt == "supplier" && db::geti(&rec, "supplier_id").is_none() {
                    return Err("اختار المورد".into());
                }
                if pt == "client" {
                    rec.insert("supplier_id".into(), Value::Null);
                } else {
                    rec.insert("client_id".into(), Value::Null);
                }
            }
        }
        _ => {}
    }
    let id = db::save(&conn, &ent, &rec)?;
    db::audit(&conn, &me.username, "save", &entity, id, "");
    let mut v = db::get(&conn, &ent, id)?;
    if entity == "items" {
        v["current_cost"] = json!(calc::item_cost(&conn, id));
    }
    Ok(v)
}

fn uses_item(conn: &Connection, root: i64, target: i64, depth: u32) -> bool {
    if depth > 12 {
        return true;
    }
    let comps: Vec<i64> = conn
        .prepare("SELECT component_id FROM item_components WHERE item_id=?1")
        .and_then(|mut st| {
            st.query_map([root], |r| r.get(0))
                .map(|it| it.filter_map(|x| x.ok()).collect())
        })
        .unwrap_or_default();
    comps
        .into_iter()
        .any(|c| c == target || uses_item(conn, c, target, depth + 1))
}

#[tauri::command]
fn db_delete(s: State<AppState>, entity: String, id: i64) -> R<()> {
    let me = user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    if let Some(k) = is_doc_entity(&entity) {
        return docs::delete(&conn, k, id, &me.username);
    }
    let ent = db::entity(&entity)?;
    db::delete(&conn, &ent, id)?;
    db::audit(&conn, &me.username, "delete", &entity, id, "");
    Ok(())
}

/// استيراد صفوف (من Excel) — لو الكود موجود بيتعدّل، لو جديد بيتضاف.
#[tauri::command]
fn db_import(s: State<AppState>, entity: String, rows: Vec<Map<String, Value>>) -> R<Value> {
    let me = user_of(&s)?;
    if is_doc_entity(&entity).is_some() {
        return Err("مينفعش تستورد المستندات بالطريقة دي".into());
    }
    let conn = s.conn.lock().map_err(db::err)?;
    let ent = db::entity(&entity)?;
    let has_code = ent.fields.iter().any(|(f, _)| *f == "code");
    let tx = conn.unchecked_transaction().map_err(db::dberr)?;
    let (mut ins, mut upd) = (0, 0);
    let mut errors: Vec<String> = vec![];
    for (i, mut r) in rows.into_iter().enumerate() {
        r.remove("id");
        if has_code {
            let code = db::gets(&r, "code");
            if !code.trim().is_empty() {
                let id = db::scalar_i(
                    &tx,
                    &format!("SELECT id FROM {} WHERE code=?", ent.table),
                    &[SqlValue::Text(code.trim().to_string())],
                );
                if id > 0 {
                    r.insert("id".into(), json!(id));
                }
            }
        }
        // ربط المورد/الصنف بالكود في الأسعار المعتمدة
        if entity == "approved_prices" {
            for (key, table, field) in [("item_code", "items", "item_id"), ("supplier_code", "suppliers", "supplier_id")] {
                let c = db::gets(&r, key);
                if !c.is_empty() {
                    let id = db::scalar_i(
                        &tx,
                        &format!("SELECT id FROM {table} WHERE code=? OR name=?"),
                        &[SqlValue::Text(c.clone()), SqlValue::Text(c.clone())],
                    );
                    if id > 0 {
                        r.insert(field.into(), json!(id));
                    }
                }
                r.remove(key);
            }
            if db::geti(&r, "item_id").is_none() {
                errors.push(format!("الصف {}: كود الصنف مش موجود", i + 2));
                continue;
            }
        }
        let is_upd = r.contains_key("id");
        match db::save(&tx, &ent, &r) {
            Ok(_) => {
                if is_upd {
                    upd += 1
                } else {
                    ins += 1
                }
            }
            Err(e) => errors.push(format!("الصف {}: {}", i + 2, e)),
        }
    }
    db::audit(&tx, &me.username, "import", &entity, 0, &format!("{ins}+{upd}"));
    tx.commit().map_err(db::dberr)?;
    Ok(json!({"inserted": ins, "updated": upd, "errors": errors}))
}

// ───────── المستندات ─────────

#[tauri::command]
fn doc_new(s: State<AppState>, kind: String) -> R<Value> {
    user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    docs::new_doc(&conn, &kind)
}

#[tauri::command]
fn doc_get(s: State<AppState>, kind: String, id: i64) -> R<Value> {
    user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    docs::get(&conn, &kind, id)
}

#[tauri::command]
fn doc_calc(s: State<AppState>, kind: String, doc: Map<String, Value>) -> R<Value> {
    user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    let mut d = doc;
    calc::calc_doc(&conn, &kind, &mut d)?;
    Ok(Value::Object(d))
}

#[tauri::command]
fn doc_save(s: State<AppState>, kind: String, doc: Map<String, Value>) -> R<Value> {
    let me = user_of(&s)?;
    if me.role == "sales" && (kind == "purchase" || kind == "extract") {
        return Err("الصلاحية دي مش متاحة لحسابك".into());
    }
    let conn = s.conn.lock().map_err(db::err)?;
    docs::save(&conn, &kind, doc, &me.username)
}

#[tauri::command]
fn doc_duplicate(s: State<AppState>, kind: String, id: i64) -> R<Value> {
    let me = user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    docs::duplicate(&conn, &kind, id, &me.username)
}

#[tauri::command]
fn quotation_new_version(s: State<AppState>, id: i64) -> R<Value> {
    let me = user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    docs::quotation_new_version(&conn, id, &me.username)
}

#[tauri::command]
fn quotation_to_project(s: State<AppState>, id: i64) -> R<i64> {
    let me = require(&s, MANAGERS)?;
    let conn = s.conn.lock().map_err(db::err)?;
    docs::quotation_to_project(&conn, id, &me.username)
}

#[tauri::command]
fn quotation_to_sales(s: State<AppState>, id: i64) -> R<Value> {
    let me = user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    docs::quotation_to_sales(&conn, id, &me.username)
}

#[tauri::command]
fn rfq_approve(s: State<AppState>, id: i64) -> R<i64> {
    let me = require(&s, MANAGERS)?;
    let conn = s.conn.lock().map_err(db::err)?;
    docs::rfq_approve(&conn, id, &me.username)
}

#[tauri::command]
fn rfq_to_purchase(s: State<AppState>, id: i64) -> R<Value> {
    let me = require(&s, MANAGERS)?;
    let conn = s.conn.lock().map_err(db::err)?;
    docs::rfq_to_purchase(&conn, id, &me.username)
}

#[tauri::command]
fn extract_prepare(s: State<AppState>, project_id: i64) -> R<Value> {
    require(&s, MANAGERS)?;
    let conn = s.conn.lock().map_err(db::err)?;
    docs::extract_prepare(&conn, project_id)
}

#[tauri::command]
fn stock_transfer(
    s: State<AppState>,
    item_id: i64,
    from_wh: i64,
    to_wh: i64,
    qty: f64,
    date: String,
    notes: String,
) -> R<()> {
    let me = user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    docs::stock_transfer(&conn, item_id, from_wh, to_wh, qty, &date, &notes)?;
    db::audit(&conn, &me.username, "transfer", "stock_moves", item_id, "");
    Ok(())
}

#[tauri::command]
fn item_costs(s: State<AppState>, ids: Vec<i64>) -> R<Map<String, Value>> {
    user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    let mut m = Map::new();
    for id in ids {
        m.insert(
            id.to_string(),
            json!({
                "cost": calc::item_cost(&conn, id),
                "avg_cost": calc::avg_cost(&conn, id),
                "stock": calc::stock_qty(&conn, id, None),
            }),
        );
    }
    Ok(m)
}

#[tauri::command]
fn item_analysis(s: State<AppState>, id: i64) -> R<Value> {
    user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    calc::item_analysis(&conn, id)
}

// ───────── التقارير ─────────

#[tauri::command]
fn report_dashboard(s: State<AppState>) -> R<Value> {
    user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    reports::dashboard(&conn)
}

#[tauri::command]
fn report_pnl(s: State<AppState>, from: String, to: String) -> R<Value> {
    require(&s, MANAGERS)?;
    let conn = s.conn.lock().map_err(db::err)?;
    reports::pnl(&conn, &from, &to)
}

#[tauri::command]
fn report_project(s: State<AppState>, id: i64) -> R<Value> {
    require(&s, MANAGERS)?;
    let conn = s.conn.lock().map_err(db::err)?;
    reports::project_report(&conn, id)
}

#[tauri::command]
fn report_statement(s: State<AppState>, party: String, id: i64, from: String, to: String) -> R<Value> {
    user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    reports::statement(&conn, &party, id, &from, &to)
}

#[tauri::command]
fn report_inventory(s: State<AppState>, warehouse_id: Option<i64>) -> R<Value> {
    user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    reports::inventory(&conn, warehouse_id)
}

#[tauri::command]
fn report_journal(s: State<AppState>, from: String, to: String) -> R<Value> {
    require(&s, MANAGERS)?;
    let conn = s.conn.lock().map_err(db::err)?;
    reports::journal(&conn, &from, &to)
}

#[tauri::command]
fn report_supplier_comparison(s: State<AppState>, project_id: Option<i64>) -> R<Value> {
    user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    reports::supplier_comparison(&conn, project_id)
}

#[tauri::command]
fn report_quotation_stats(s: State<AppState>, from: String, to: String) -> R<Value> {
    user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    reports::quotation_stats(&conn, &from, &to)
}

#[tauri::command]
fn global_search(s: State<AppState>, q: String) -> R<Value> {
    user_of(&s)?;
    if q.trim().is_empty() {
        return Ok(json!([]));
    }
    let conn = s.conn.lock().map_err(db::err)?;
    reports::global_search(&conn, &q)
}

#[tauri::command]
fn audit_list(s: State<AppState>, limit: i64) -> R<Vec<Value>> {
    require(&s, &["admin"])?;
    let conn = s.conn.lock().map_err(db::err)?;
    db::rows_json(
        &conn,
        "SELECT * FROM audit_log ORDER BY id DESC LIMIT ?",
        &[SqlValue::Integer(limit.clamp(1, 2000))],
    )
}

// ───────── المرفقات (سكان) ─────────

#[tauri::command]
fn attach_list(s: State<AppState>, entity: String, record_id: i64) -> R<Vec<Value>> {
    user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    db::rows_json(
        &conn,
        "SELECT id, file_name, mime, LENGTH(data) AS size, created_at FROM attachments WHERE entity=? AND record_id=? ORDER BY id DESC",
        &[SqlValue::Text(entity), SqlValue::Integer(record_id)],
    )
}

#[tauri::command]
fn attach_add(
    s: State<AppState>,
    entity: String,
    record_id: i64,
    file_name: String,
    mime: String,
    data: Vec<u8>,
) -> R<i64> {
    user_of(&s)?;
    if record_id <= 0 {
        return Err("احفظ السجل الأول وبعدين ضيف المرفقات".into());
    }
    if data.len() > 25 * 1024 * 1024 {
        return Err("الملف أكبر من 25 ميجا".into());
    }
    let conn = s.conn.lock().map_err(db::err)?;
    conn.execute(
        "INSERT INTO attachments(entity, record_id, file_name, mime, data) VALUES(?1,?2,?3,?4,?5)",
        rusqlite::params![entity, record_id, file_name, mime, data],
    )
    .map_err(db::dberr)?;
    Ok(conn.last_insert_rowid())
}

#[tauri::command]
fn attach_get(s: State<AppState>, id: i64) -> R<Value> {
    user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    let (name, mime, data): (String, String, Vec<u8>) = conn
        .query_row(
            "SELECT IFNULL(file_name,''), IFNULL(mime,''), data FROM attachments WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(db::dberr)?;
    Ok(json!({"file_name": name, "mime": mime, "data": data}))
}

#[tauri::command]
fn attach_save_to(s: State<AppState>, id: i64, path: String) -> R<()> {
    user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    let data: Vec<u8> = conn
        .query_row("SELECT data FROM attachments WHERE id=?1", [id], |r| r.get(0))
        .map_err(db::dberr)?;
    std::fs::write(&path, data).map_err(db::err)
}

#[tauri::command]
fn attach_delete(s: State<AppState>, id: i64) -> R<()> {
    user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    conn.execute("DELETE FROM attachments WHERE id=?1", [id])
        .map_err(db::dberr)?;
    Ok(())
}

// ───────── Excel ─────────

#[tauri::command]
fn excel_read(data: Vec<u8>) -> R<Value> {
    excel::read(data)
}

#[tauri::command]
fn excel_write(path: String, title: String, headers: Vec<String>, rows: Vec<Vec<Value>>) -> R<()> {
    excel::write(&path, &title, headers, rows)
}

#[tauri::command]
fn save_text_file(path: String, content: String) -> R<()> {
    std::fs::write(&path, content.as_bytes()).map_err(db::err)
}

// ───────── النسخ الاحتياطي ─────────

#[tauri::command]
fn backup_create(s: State<AppState>, dir: Option<String>) -> R<String> {
    user_of(&s)?;
    let conn = s.conn.lock().map_err(db::err)?;
    let d = dir.unwrap_or_else(|| db::setting(&conn, "backup_dir"));
    backup::create(&conn, &d)
}

#[tauri::command]
fn backup_restore(s: State<AppState>, path: String) -> R<String> {
    let me = require(&s, &["admin"])?;
    let mut conn = s.conn.lock().map_err(db::err)?;
    let safety = backup::restore(&mut conn, &path, &s.data_dir.join("safety-backups"))?;
    auth::ensure_admin(&conn)?;
    db::audit(&conn, &me.username, "restore", "backup", 0, &path);
    Ok(safety)
}

#[tauri::command]
fn open_url(url: String) -> R<()> {
    let ok = url.starts_with("https://www.linkedin.com/") || url.starts_with("https://wa.me/");
    if !ok {
        return Err("رابط غير مسموح".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", &url])
            .creation_flags(0x0800_0000)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn db_info(s: State<AppState>) -> R<Value> {
    user_of(&s)?;
    let size = std::fs::metadata(&s.db_path).map(|m| m.len()).unwrap_or(0);
    Ok(json!({
        "db_path": s.db_path.to_string_lossy(),
        "data_dir": s.data_dir.to_string_lossy(),
        "size": size,
        "version": env!("CARGO_PKG_VERSION"),
    }))
}

fn auto_backup(conn: &Connection) {
    if db::setting(conn, "auto_backup") != "1" {
        return;
    }
    let dir = db::setting(conn, "backup_dir");
    if dir.is_empty() {
        return;
    }
    let last = db::setting(conn, "last_backup_at");
    if last.starts_with(&db::today()) {
        return;
    }
    let _ = backup::create(conn, &dir);
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let db_path = dir.join("render.db");
            let conn = db::open(&db_path).map_err(|e| Box::<dyn std::error::Error>::from(e))?;
            auth::ensure_admin(&conn).map_err(|e| Box::<dyn std::error::Error>::from(e))?;
            auto_backup(&conn);
            app.manage(AppState {
                conn: Mutex::new(conn),
                user: Mutex::new(None),
                data_dir: dir,
                db_path,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            login,
            logout,
            current_user,
            users_list,
            user_save,
            user_delete,
            change_password,
            settings_get,
            settings_set,
            db_list,
            db_get,
            db_save,
            db_delete,
            db_import,
            doc_new,
            doc_get,
            doc_calc,
            doc_save,
            doc_duplicate,
            quotation_new_version,
            quotation_to_project,
            quotation_to_sales,
            rfq_approve,
            rfq_to_purchase,
            extract_prepare,
            stock_transfer,
            item_costs,
            item_analysis,
            report_dashboard,
            report_pnl,
            report_project,
            report_statement,
            report_inventory,
            report_journal,
            report_supplier_comparison,
            report_quotation_stats,
            global_search,
            audit_list,
            attach_list,
            attach_add,
            attach_get,
            attach_save_to,
            attach_delete,
            excel_read,
            excel_write,
            save_text_file,
            backup_create,
            backup_restore,
            db_info,
            open_url,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Render BOQ");
}
