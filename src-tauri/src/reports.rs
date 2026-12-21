//! التقارير: الرئيسية، الأرباح والخسائر، المشروع، كشف الحساب، المخزون، اليومية، مقارنة الموردين.
use crate::calc::{self, r2};
use crate::db::{self, rows_json, scalar_f, scalar_i};
use rusqlite::types::Value as SqlValue;
use rusqlite::Connection;
use serde_json::{json, Value};

fn t(s: &str) -> SqlValue {
    SqlValue::Text(s.to_string())
}
fn i(x: i64) -> SqlValue {
    SqlValue::Integer(x)
}

pub fn dashboard(conn: &Connection) -> Result<Value, String> {
    let today = db::today();
    let month_start = format!("{}-01", &today[..7]);
    let q_status = rows_json(
        conn,
        "SELECT status, COUNT(*) AS n, ROUND(SUM(taxable),2) AS value FROM quotations GROUP BY status",
        &[],
    )?;
    let won = scalar_i(conn, "SELECT COUNT(*) FROM quotations WHERE status='won'", &[]);
    let lost = scalar_i(conn, "SELECT COUNT(*) FROM quotations WHERE status='lost'", &[]);
    let win_rate = if won + lost > 0 { r2(won as f64 / (won + lost) as f64 * 100.0) } else { 0.0 };
    let pnl_month = pnl(conn, &month_start, &today)?;
    let rec = scalar_f(
        conn,
        "SELECT SUM(balance) FROM (SELECT ROUND(BALX,2) AS balance FROM clients t)".replace("BALX", db::CLIENT_BAL).as_str(),
        &[],
    );
    let pay = scalar_f(
        conn,
        "SELECT SUM(balance) FROM (SELECT ROUND(BALX,2) AS balance FROM suppliers t)".replace("BALX", db::SUPPLIER_BAL).as_str(),
        &[],
    );
    let stock_value = scalar_f(conn, "SELECT SUM(qty*unit_cost) FROM stock_moves", &[]);
    let low_stock = rows_json(
        conn,
        "SELECT * FROM (SELECT t.id, t.code, t.name, t.unit, t.min_stock, ROUND(IFNULL((SELECT SUM(qty) FROM stock_moves m WHERE m.item_id=t.id),0),3) AS stock
         FROM items t WHERE t.kind='material' AND t.active=1) WHERE stock < min_stock OR stock < 0 ORDER BY stock LIMIT 15",
        &[],
    )?;
    let upcoming = rows_json(
        conn,
        "SELECT t.*, c.name AS client_name, p.name AS project_name FROM appointments t LEFT JOIN clients c ON c.id=t.client_id
         LEFT JOIN projects p ON p.id=t.project_id WHERE t.done=0 AND t.date>=? ORDER BY t.date, t.time LIMIT 8",
        &[t(&today)],
    )?;
    let overdue_appts = scalar_i(conn, "SELECT COUNT(*) FROM appointments WHERE done=0 AND date<?", &[t(&today)]);
    let expiring = rows_json(
        conn,
        "SELECT q.id, q.number, q.version, q.title, c.name AS client_name, DATE(q.date, '+'||IFNULL(q.validity_days,0)||' days') AS expires
         FROM quotations q LEFT JOIN clients c ON c.id=q.client_id
         WHERE q.status IN ('sent','negotiation') AND DATE(q.date, '+'||IFNULL(q.validity_days,0)||' days') <= DATE(?, '+7 days')
         ORDER BY expires LIMIT 10",
        &[t(&today)],
    )?;
    let rfq_due = rows_json(
        conn,
        "SELECT r.id, r.number, r.due_date, s.name AS supplier_name FROM rfqs r LEFT JOIN suppliers s ON s.id=r.supplier_id
         WHERE r.status IN ('draft','sent') AND r.due_date IS NOT NULL AND r.due_date<=DATE(?, '+3 days') ORDER BY r.due_date LIMIT 10",
        &[t(&today)],
    )?;
    let recent_q = rows_json(
        conn,
        "SELECT q.id, q.number, q.version, q.title, q.status, q.total, c.name AS client_name, q.date FROM quotations q
         LEFT JOIN clients c ON c.id=q.client_id ORDER BY q.id DESC LIMIT 6",
        &[],
    )?;
    let counts = json!({
        "clients": scalar_i(conn, "SELECT COUNT(*) FROM clients", &[]),
        "suppliers": scalar_i(conn, "SELECT COUNT(*) FROM suppliers", &[]),
        "items": scalar_i(conn, "SELECT COUNT(*) FROM items", &[]),
        "approved_prices": scalar_i(conn, "SELECT COUNT(*) FROM approved_prices", &[]),
        "quotations": scalar_i(conn, "SELECT COUNT(*) FROM quotations", &[]),
        "warehouses_custom": scalar_i(conn, "SELECT COUNT(*) FROM warehouses", &[]),
        "purchases": scalar_i(conn, "SELECT COUNT(*) FROM purchases", &[]),
        "sales": scalar_i(conn, "SELECT COUNT(*) FROM sales", &[]) + scalar_i(conn, "SELECT COUNT(*) FROM extracts", &[]),
        "payments": scalar_i(conn, "SELECT COUNT(*) FROM payments", &[]),
        "expenses": scalar_i(conn, "SELECT COUNT(*) FROM expenses", &[]),
        "projects": scalar_i(conn, "SELECT COUNT(*) FROM projects", &[]),
        "settings_done": !db::setting(conn, "company_address").is_empty() || !db::setting(conn, "company_phone").is_empty(),
        "backup_dir": !db::setting(conn, "backup_dir").is_empty(),
    });
    Ok(json!({
        "quotations_by_status": q_status, "win_rate": win_rate, "won": won, "lost": lost,
        "month": pnl_month, "receivables": r2(rec), "payables": r2(pay), "stock_value": r2(stock_value),
        "low_stock": low_stock, "upcoming": upcoming, "overdue_appointments": overdue_appts,
        "expiring_quotations": expiring, "rfq_due": rfq_due, "recent_quotations": recent_q,
        "counts": counts, "last_backup_at": db::setting(conn, "last_backup_at"),
    }))
}

/// الأرباح والخسائر لفترة:
/// الإيرادات = مبيعات مُرحّلة (قبل الضريبة) + مستخلصات معتمدة (قيمة الحالي قبل الضريبة)
/// تكلفة المبيعات = Σ كمية × تكلفة الوحدة لسطور المبيعات المُرحّلة
/// تكاليف المشروعات = مشتريات على مشروع مباشرة + صرف مخزني لمشروع + مصروفات على مشروع
/// المصروفات العامة = مصروفات مش على مشروع
/// مجمل الربح = الإيرادات − تكلفة المبيعات − تكاليف المشروعات ، صافي الربح = مجمل الربح − المصروفات العامة
pub fn pnl(conn: &Connection, from: &str, to: &str) -> Result<Value, String> {
    let p = [t(from), t(to)];
    let sales_rev = scalar_f(conn, "SELECT SUM(taxable) FROM sales WHERE status='posted' AND date BETWEEN ? AND ?", &p);
    let extract_rev = scalar_f(conn, "SELECT SUM(current_amount) FROM extracts WHERE status='approved' AND date BETWEEN ? AND ?", &p);
    let cogs = scalar_f(
        conn,
        "SELECT SUM(l.qty*l.unit_cost) FROM sales_lines l JOIN sales s ON s.id=l.doc_id WHERE s.status='posted' AND s.date BETWEEN ? AND ?",
        &p,
    );
    let direct_purch = scalar_f(
        conn,
        "SELECT SUM(taxable) FROM purchases WHERE status='posted' AND project_id IS NOT NULL AND warehouse_id IS NULL AND date BETWEEN ? AND ?",
        &p,
    );
    let issues = -scalar_f(
        conn,
        "SELECT SUM(qty*unit_cost) FROM stock_moves WHERE move_type IN ('issue','return') AND project_id IS NOT NULL AND date BETWEEN ? AND ?",
        &p,
    );
    let proj_exp = scalar_f(conn, "SELECT SUM(amount) FROM expenses WHERE project_id IS NOT NULL AND date BETWEEN ? AND ?", &p);
    let gen_exp = rows_json(
        conn,
        "SELECT IFNULL(category,'أخرى') AS category, ROUND(SUM(amount),2) AS amount FROM expenses
         WHERE project_id IS NULL AND date BETWEEN ? AND ? GROUP BY IFNULL(category,'أخرى') ORDER BY amount DESC",
        &p,
    )?;
    let gen_total: f64 = gen_exp.iter().map(|r| r["amount"].as_f64().unwrap_or(0.0)).sum();
    let adjust_loss = -scalar_f(
        conn,
        "SELECT SUM(qty*unit_cost) FROM stock_moves WHERE move_type IN ('adjust_out','adjust_in') AND date BETWEEN ? AND ?",
        &p,
    );
    let revenue = r2(sales_rev + extract_rev);
    let project_costs = r2(direct_purch + issues + proj_exp);
    let gross = r2(revenue - cogs - project_costs);
    let net = r2(gross - gen_total - adjust_loss);
    let by_month = rows_json(
        conn,
        "WITH m AS (
           SELECT SUBSTR(date,1,7) AS ym, taxable AS rev, 0 AS cost FROM sales WHERE status='posted' AND date BETWEEN ?1 AND ?2
           UNION ALL SELECT SUBSTR(date,1,7), current_amount, 0 FROM extracts WHERE status='approved' AND date BETWEEN ?1 AND ?2
           UNION ALL SELECT SUBSTR(s.date,1,7), 0, l.qty*l.unit_cost FROM sales_lines l JOIN sales s ON s.id=l.doc_id WHERE s.status='posted' AND s.date BETWEEN ?1 AND ?2
           UNION ALL SELECT SUBSTR(date,1,7), 0, taxable FROM purchases WHERE status='posted' AND project_id IS NOT NULL AND warehouse_id IS NULL AND date BETWEEN ?1 AND ?2
           UNION ALL SELECT SUBSTR(date,1,7), 0, -qty*unit_cost FROM stock_moves WHERE move_type IN ('issue','return','adjust_out','adjust_in') AND date BETWEEN ?1 AND ?2
           UNION ALL SELECT SUBSTR(date,1,7), 0, amount FROM expenses WHERE date BETWEEN ?1 AND ?2
         ) SELECT ym, ROUND(SUM(rev),2) AS revenue, ROUND(SUM(cost),2) AS costs, ROUND(SUM(rev)-SUM(cost),2) AS profit FROM m GROUP BY ym ORDER BY ym",
        &p,
    )?;
    let by_project = rows_json(
        conn,
        "SELECT p.id, p.code, p.name, c.name AS client_name,
          ROUND(IFNULL((SELECT SUM(current_amount) FROM extracts e WHERE e.project_id=p.id AND e.status='approved' AND e.date BETWEEN ?1 AND ?2),0)
              + IFNULL((SELECT SUM(taxable) FROM sales s WHERE s.project_id=p.id AND s.status='posted' AND s.date BETWEEN ?1 AND ?2),0),2) AS revenue,
          ROUND(IFNULL((SELECT SUM(taxable) FROM purchases x WHERE x.project_id=p.id AND x.warehouse_id IS NULL AND x.status='posted' AND x.date BETWEEN ?1 AND ?2),0)
              - IFNULL((SELECT SUM(qty*unit_cost) FROM stock_moves m WHERE m.project_id=p.id AND m.move_type IN ('issue','return') AND m.date BETWEEN ?1 AND ?2),0)
              + IFNULL((SELECT SUM(amount) FROM expenses x WHERE x.project_id=p.id AND x.date BETWEEN ?1 AND ?2),0)
              + IFNULL((SELECT SUM(l.qty*l.unit_cost) FROM sales_lines l JOIN sales s ON s.id=l.doc_id WHERE s.project_id=p.id AND s.status='posted' AND s.date BETWEEN ?1 AND ?2),0),2) AS costs
         FROM projects p LEFT JOIN clients c ON c.id=p.client_id ORDER BY p.id DESC",
        &p,
    )?;
    let by_project: Vec<Value> = by_project
        .into_iter()
        .filter(|r| r["revenue"].as_f64().unwrap_or(0.0) != 0.0 || r["costs"].as_f64().unwrap_or(0.0) != 0.0)
        .map(|mut r| {
            let rev = r["revenue"].as_f64().unwrap_or(0.0);
            let c = r["costs"].as_f64().unwrap_or(0.0);
            r["profit"] = json!(r2(rev - c));
            r["margin_pct"] = json!(if rev > 0.0 { r2((rev - c) / rev * 100.0) } else { 0.0 });
            r
        })
        .collect();
    Ok(json!({
        "from": from, "to": to,
        "sales_revenue": r2(sales_rev), "extract_revenue": r2(extract_rev), "revenue": revenue,
        "cogs": r2(cogs), "direct_purchases": r2(direct_purch), "stock_issues": r2(issues),
        "project_expenses": r2(proj_exp), "project_costs": project_costs,
        "gross_profit": gross, "general_expenses": gen_exp, "general_total": r2(gen_total),
        "stock_adjustments": r2(adjust_loss), "net_profit": net,
        "net_margin_pct": if revenue > 0.0 { r2(net / revenue * 100.0) } else { 0.0 },
        "by_month": by_month, "by_project": by_project,
    }))
}

/// تقرير المشروع: المقدّر في المقايسة مقابل الفعلي.
pub fn project_report(conn: &Connection, id: i64) -> Result<Value, String> {
    let p = db::get(conn, &db::entity("projects")?, id)?;
    let qid = p["quotation_id"].as_i64().unwrap_or(0);
    let (est_cost, est_rev) = if qid > 0 {
        (
            scalar_f(conn, "SELECT total_cost FROM quotations WHERE id=?", &[i(qid)]),
            scalar_f(conn, "SELECT taxable FROM quotations WHERE id=?", &[i(qid)]),
        )
    } else {
        (0.0, p["contract_value"].as_f64().unwrap_or(0.0))
    };
    let extracts = rows_json(
        conn,
        "SELECT id, number, date, status, current_amount, retention_amount, advance_deduct, vat_amount, net FROM extracts WHERE project_id=? ORDER BY id",
        &[i(id)],
    )?;
    let billed = scalar_f(conn, "SELECT SUM(current_amount) FROM extracts WHERE project_id=? AND status='approved'", &[i(id)])
        + scalar_f(conn, "SELECT SUM(taxable) FROM sales WHERE project_id=? AND status='posted'", &[i(id)]);
    let retention = scalar_f(conn, "SELECT SUM(retention_amount) FROM extracts WHERE project_id=? AND status='approved'", &[i(id)]);
    let collected = scalar_f(conn, "SELECT SUM(amount) FROM payments WHERE project_id=? AND party_type='client' AND direction='in'", &[i(id)]);
    let purch = scalar_f(conn, "SELECT SUM(taxable) FROM purchases WHERE project_id=? AND warehouse_id IS NULL AND status='posted'", &[i(id)]);
    let issues = -scalar_f(conn, "SELECT SUM(qty*unit_cost) FROM stock_moves WHERE project_id=? AND move_type IN ('issue','return')", &[i(id)]);
    let sales_cost = scalar_f(
        conn,
        "SELECT SUM(l.qty*l.unit_cost) FROM sales_lines l JOIN sales s ON s.id=l.doc_id WHERE s.project_id=? AND s.status='posted'",
        &[i(id)],
    );
    let exp = rows_json(
        conn,
        "SELECT IFNULL(category,'أخرى') AS category, ROUND(SUM(amount),2) AS amount FROM expenses WHERE project_id=? GROUP BY 1 ORDER BY 2 DESC",
        &[i(id)],
    )?;
    let exp_total: f64 = exp.iter().map(|r| r["amount"].as_f64().unwrap_or(0.0)).sum();
    let actual = r2(purch + issues + exp_total + sales_cost);
    let contract = p["contract_value"].as_f64().unwrap_or(0.0);
    let progress = if contract > 0.0 { r2(billed / contract * 100.0) } else { 0.0 };
    // التكلفة المتوقعة للجزء المنفّذ = التكلفة المقدّرة × نسبة الإنجاز
    let earned_cost = r2(est_cost * progress / 100.0);
    Ok(json!({
        "project": p, "estimated_cost": r2(est_cost), "estimated_revenue": r2(est_rev),
        "estimated_profit": r2(est_rev - est_cost), "billed": r2(billed), "progress_pct": progress,
        "retention_held": r2(retention), "collected": r2(collected),
        "direct_purchases": r2(purch), "stock_issues": r2(issues), "sales_cost": r2(sales_cost),
        "expenses": exp, "expenses_total": r2(exp_total), "actual_cost": actual,
        "actual_profit": r2(billed - actual), "earned_cost": earned_cost,
        "cost_variance": r2(earned_cost - actual), "extracts": extracts,
    }))
}

/// كشف حساب عميل أو مورد برصيد جاري.
pub fn statement(conn: &Connection, party: &str, id: i64, from: &str, to: &str) -> Result<Value, String> {
    let (ent, sql) = if party == "client" {
        (
            "clients",
            "SELECT date, 'فاتورة مبيعات' AS kind, number AS ref, total AS debit, 0 AS credit FROM sales WHERE client_id=?1 AND status='posted'
             UNION ALL SELECT e.date, 'مستخلص', e.number, e.net, 0 FROM extracts e JOIN projects p ON p.id=e.project_id WHERE p.client_id=?1 AND e.status='approved'
             UNION ALL SELECT date, 'تحصيل', IFNULL(ref_no, IFNULL(doc_ref,'')), 0, amount FROM payments WHERE client_id=?1 AND party_type='client' AND direction='in'
             UNION ALL SELECT date, 'رد مبلغ', IFNULL(ref_no,''), amount, 0 FROM payments WHERE client_id=?1 AND party_type='client' AND direction='out'",
        )
    } else {
        (
            "suppliers",
            "SELECT date, 'فاتورة مشتريات' AS kind, number || IFNULL(' / '||supplier_invoice_no,'') AS ref, 0 AS debit, total AS credit FROM purchases WHERE supplier_id=?1 AND status='posted'
             UNION ALL SELECT date, 'سداد', IFNULL(ref_no, IFNULL(doc_ref,'')), amount, 0 FROM payments WHERE supplier_id=?1 AND party_type='supplier' AND direction='out'
             UNION ALL SELECT date, 'مرتجع/استرداد', IFNULL(ref_no,''), 0, amount FROM payments WHERE supplier_id=?1 AND party_type='supplier' AND direction='in'",
        )
    };
    let party_row = db::get(conn, &db::entity(ent)?, id)?;
    let opening_base = party_row["opening_balance"].as_f64().unwrap_or(0.0);
    let all = rows_json(conn, &format!("SELECT * FROM ({sql}) ORDER BY date"), &[i(id)])?;
    // للعميل: الرصيد = مدين − دائن (عليه) ، للمورد: الرصيد = دائن − مدين (له)
    let sign = if party == "client" { 1.0 } else { -1.0 };
    let mut opening = opening_base;
    let mut rows = vec![];
    let mut bal;
    for r in &all {
        let d = r["date"].as_str().unwrap_or("");
        let delta = sign * (r["debit"].as_f64().unwrap_or(0.0) - r["credit"].as_f64().unwrap_or(0.0));
        if !from.is_empty() && d < from {
            opening += delta;
        }
    }
    bal = opening;
    let (mut td, mut tc) = (0.0, 0.0);
    for r in all {
        let d = r["date"].as_str().unwrap_or("").to_string();
        if (!from.is_empty() && d.as_str() < from) || (!to.is_empty() && d.as_str() > to) {
            continue;
        }
        let de = r["debit"].as_f64().unwrap_or(0.0);
        let cr = r["credit"].as_f64().unwrap_or(0.0);
        td += de;
        tc += cr;
        bal += sign * (de - cr);
        let mut o = r.clone();
        o["balance"] = json!(r2(bal));
        rows.push(o);
    }
    Ok(json!({"party": party_row, "party_type": party, "opening": r2(opening), "rows": rows,
              "total_debit": r2(td), "total_credit": r2(tc), "closing": r2(bal), "from": from, "to": to}))
}

pub fn inventory(conn: &Connection, warehouse: Option<i64>) -> Result<Value, String> {
    let (cond, ps) = match warehouse {
        Some(w) => ("AND m.warehouse_id=?", vec![i(w)]),
        None => ("", vec![]),
    };
    let rows = rows_json(
        conn,
        &format!(
            "SELECT t.id, t.code, t.name, t.unit, t.category, t.min_stock,
              ROUND(IFNULL((SELECT SUM(m.qty) FROM stock_moves m WHERE m.item_id=t.id {cond}),0),3) AS stock
             FROM items t WHERE t.kind='material' ORDER BY t.code"
        ),
        &ps,
    )?;
    let mut total = 0.0;
    let rows: Vec<Value> = rows
        .into_iter()
        .map(|mut r| {
            let id = r["id"].as_i64().unwrap_or(0);
            let ac = calc::avg_cost(conn, id);
            let q = r["stock"].as_f64().unwrap_or(0.0);
            let v = r2(q * ac);
            total += v;
            r["avg_cost"] = json!(ac);
            r["value"] = json!(v);
            r["low"] = json!(q < r["min_stock"].as_f64().unwrap_or(0.0));
            r
        })
        .collect();
    Ok(json!({"rows": rows, "total_value": r2(total)}))
}

/// اليومية: كل حركة فلوس (تحصيل، سداد، مصروف) مرتبة بالتاريخ برصيد جاري.
pub fn journal(conn: &Connection, from: &str, to: &str) -> Result<Value, String> {
    let opening = scalar_f(
        conn,
        "SELECT IFNULL((SELECT SUM(CASE direction WHEN 'in' THEN amount ELSE -amount END) FROM payments WHERE date<?1),0)
              - IFNULL((SELECT SUM(amount) FROM expenses WHERE date<?1),0)",
        &[t(from)],
    );
    let rows = rows_json(
        conn,
        "SELECT * FROM (
           SELECT y.date, y.id, 'payment' AS src, CASE y.direction WHEN 'in' THEN 'تحصيل' ELSE 'سداد' END AS kind,
             COALESCE(c.name, s.name, '') AS party, IFNULL(y.notes, IFNULL(y.doc_ref,'')) AS description, y.method,
             CASE y.direction WHEN 'in' THEN y.amount ELSE 0 END AS cash_in, CASE y.direction WHEN 'out' THEN y.amount ELSE 0 END AS cash_out
           FROM payments y LEFT JOIN clients c ON c.id=y.client_id LEFT JOIN suppliers s ON s.id=y.supplier_id WHERE y.date BETWEEN ?1 AND ?2
           UNION ALL
           SELECT x.date, x.id, 'expense', 'مصروف: '||IFNULL(x.category,''), IFNULL(e.name, IFNULL(p.name,'')), IFNULL(x.description,''), x.method, 0, x.amount
           FROM expenses x LEFT JOIN employees e ON e.id=x.employee_id LEFT JOIN projects p ON p.id=x.project_id WHERE x.date BETWEEN ?1 AND ?2
         ) ORDER BY date, src, id",
        &[t(from), t(to)],
    )?;
    let mut bal = opening;
    let (mut tin, mut tout) = (0.0, 0.0);
    let rows: Vec<Value> = rows
        .into_iter()
        .map(|mut r| {
            let a = r["cash_in"].as_f64().unwrap_or(0.0);
            let b = r["cash_out"].as_f64().unwrap_or(0.0);
            tin += a;
            tout += b;
            bal += a - b;
            r["balance"] = json!(r2(bal));
            r
        })
        .collect();
    Ok(json!({"opening": r2(opening), "rows": rows, "total_in": r2(tin), "total_out": r2(tout), "closing": r2(bal), "from": from, "to": to}))
}

/// مقارنة أسعار الموردين لكل صنف من طلبات الأسعار والأسعار المعتمدة.
pub fn supplier_comparison(conn: &Connection, project: Option<i64>) -> Result<Value, String> {
    let (cond, ps) = match project {
        Some(p) => ("AND r.project_id=?", vec![i(p)]),
        None => ("", vec![]),
    };
    let rows = rows_json(
        conn,
        &format!(
            "SELECT i.id AS item_id, i.code, i.name, i.unit, s.name AS supplier_name, r.number AS rfq_number, r.date, l.unit_price
             FROM rfq_lines l JOIN rfqs r ON r.id=l.doc_id JOIN items i ON i.id=l.item_id LEFT JOIN suppliers s ON s.id=r.supplier_id
             WHERE l.unit_price>0 {cond} ORDER BY i.code, l.unit_price"
        ),
        &ps,
    )?;
    let mut items: Vec<Value> = vec![];
    for r in rows {
        let id = r["item_id"].as_i64().unwrap_or(0);
        match items.iter_mut().find(|x| x["item_id"].as_i64() == Some(id)) {
            Some(x) => x["offers"].as_array_mut().unwrap().push(r.clone()),
            None => items.push(json!({"item_id": id, "code": r["code"], "name": r["name"], "unit": r["unit"], "offers": [r.clone()]})),
        }
    }
    for x in items.iter_mut() {
        let offers = x["offers"].as_array().cloned().unwrap_or_default();
        let prices: Vec<f64> = offers.iter().map(|o| o["unit_price"].as_f64().unwrap_or(0.0)).collect();
        let min = prices.iter().cloned().fold(f64::INFINITY, f64::min);
        let max = prices.iter().cloned().fold(0.0, f64::max);
        x["min"] = json!(min);
        x["max"] = json!(max);
        x["saving_pct"] = json!(if max > 0.0 { r2((max - min) / max * 100.0) } else { 0.0 });
        x["best_supplier"] = offers.first().map(|o| o["supplier_name"].clone()).unwrap_or(Value::Null);
    }
    Ok(json!({"items": items}))
}

pub fn quotation_stats(conn: &Connection, from: &str, to: &str) -> Result<Value, String> {
    let p = [t(from), t(to)];
    let by_status = rows_json(
        conn,
        "SELECT status, COUNT(*) AS n, ROUND(SUM(taxable),2) AS value, ROUND(SUM(taxable-total_cost),2) AS profit FROM quotations WHERE date BETWEEN ? AND ? GROUP BY status",
        &p,
    )?;
    let lost_reasons = rows_json(
        conn,
        "SELECT IFNULL(lost_reason,'غير محدد') AS reason, COUNT(*) AS n FROM quotations WHERE status='lost' AND date BETWEEN ? AND ? GROUP BY 1 ORDER BY 2 DESC",
        &p,
    )?;
    let by_client = rows_json(
        conn,
        "SELECT c.name AS client_name, COUNT(*) AS n, SUM(CASE WHEN q.status='won' THEN 1 ELSE 0 END) AS won, ROUND(SUM(q.taxable),2) AS value
         FROM quotations q LEFT JOIN clients c ON c.id=q.client_id WHERE q.date BETWEEN ? AND ? GROUP BY q.client_id ORDER BY value DESC LIMIT 20",
        &p,
    )?;
    Ok(json!({"by_status": by_status, "lost_reasons": lost_reasons, "by_client": by_client}))
}

pub fn global_search(conn: &Connection, q: &str) -> Result<Value, String> {
    let like = t(&format!("%{}%", q.trim()));
    let mut out = vec![];
    let specs: &[(&str, &str, &str)] = &[
        ("clients", "العملاء", "SELECT id, name AS title, IFNULL(code,'')||' '||IFNULL(phone,'') AS sub FROM clients WHERE name LIKE ?1 OR code LIKE ?1 OR phone LIKE ?1 LIMIT 8"),
        ("suppliers", "الموردين", "SELECT id, name AS title, IFNULL(code,'')||' '||IFNULL(phone,'') AS sub FROM suppliers WHERE name LIKE ?1 OR code LIKE ?1 OR phone LIKE ?1 LIMIT 8"),
        ("items", "الأصناف", "SELECT id, name AS title, IFNULL(code,'')||' — '||IFNULL(unit,'') AS sub FROM items WHERE name LIKE ?1 OR code LIKE ?1 LIMIT 8"),
        ("projects", "المشروعات", "SELECT id, name AS title, IFNULL(code,'') AS sub FROM projects WHERE name LIKE ?1 OR code LIKE ?1 LIMIT 8"),
        ("quotations", "المقايسات", "SELECT q.id, q.number||' (v'||q.version||') '||IFNULL(q.title,'') AS title, IFNULL(c.name,'') AS sub FROM quotations q LEFT JOIN clients c ON c.id=q.client_id WHERE q.number LIKE ?1 OR q.title LIKE ?1 OR c.name LIKE ?1 LIMIT 8"),
        ("sales", "المبيعات", "SELECT s.id, s.number AS title, IFNULL(c.name,'') AS sub FROM sales s LEFT JOIN clients c ON c.id=s.client_id WHERE s.number LIKE ?1 OR c.name LIKE ?1 LIMIT 8"),
        ("purchases", "المشتريات", "SELECT p.id, p.number AS title, IFNULL(s.name,'') AS sub FROM purchases p LEFT JOIN suppliers s ON s.id=p.supplier_id WHERE p.number LIKE ?1 OR p.supplier_invoice_no LIKE ?1 OR s.name LIKE ?1 LIMIT 8"),
        ("rfqs", "طلبات الأسعار", "SELECT r.id, r.number AS title, IFNULL(s.name,'') AS sub FROM rfqs r LEFT JOIN suppliers s ON s.id=r.supplier_id WHERE r.number LIKE ?1 OR s.name LIKE ?1 LIMIT 8"),
        ("extracts", "المستخلصات", "SELECT e.id, e.number AS title, IFNULL(p.name,'') AS sub FROM extracts e JOIN projects p ON p.id=e.project_id WHERE e.number LIKE ?1 OR p.name LIKE ?1 LIMIT 8"),
        ("employees", "العاملون", "SELECT id, name AS title, IFNULL(job_title,'') AS sub FROM employees WHERE name LIKE ?1 OR code LIKE ?1 LIMIT 8"),
    ];
    for (ent, label, sql) in specs {
        for r in rows_json(conn, sql, &[like.clone()])? {
            out.push(json!({"entity": ent, "label": label, "id": r["id"], "title": r["title"], "sub": r["sub"]}));
        }
    }
    Ok(Value::Array(out))
}
