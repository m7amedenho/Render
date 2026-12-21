//! استيراد وتصدير Excel.
use calamine::{open_workbook_auto_from_rs, Data, Reader};
use rust_xlsxwriter::{Format, FormatAlign, Workbook};
use serde_json::{json, Value};
use std::io::Cursor;

/// قراءة أول شيت في ملف Excel (xlsx / xls / ods) كصفوف.
pub fn read(bytes: Vec<u8>) -> Result<Value, String> {
    let mut wb = open_workbook_auto_from_rs(Cursor::new(bytes))
        .map_err(|e| format!("الملف مش Excel صالح: {e}"))?;
    let names = wb.sheet_names().to_vec();
    let range = wb
        .worksheet_range_at(0)
        .ok_or("الملف مفيهوش شيتات")?
        .map_err(|e| format!("مش قادر أقرا الشيت: {e}"))?;
    let mut rows = vec![];
    for r in range.rows() {
        let row: Vec<Value> = r
            .iter()
            .map(|c| match c {
                Data::Empty => Value::Null,
                Data::String(s) => json!(s.trim()),
                Data::Float(f) => json!(f),
                Data::Int(i) => json!(i),
                Data::Bool(b) => json!(b),
                Data::DateTime(d) => {
                    // تاريخ Excel = عدد الأيام من 1899-12-30
                    let base = chrono::NaiveDate::from_ymd_opt(1899, 12, 30).unwrap();
                    match base.checked_add_signed(chrono::Duration::days(d.as_f64().floor() as i64)) {
                        Some(dt) => json!(dt.format("%Y-%m-%d").to_string()),
                        None => json!(d.as_f64()),
                    }
                }
                Data::DateTimeIso(s) => json!(s),
                Data::DurationIso(s) => json!(s),
                Data::Error(_) => Value::Null,
            })
            .collect();
        if row.iter().all(|v| v.is_null() || v.as_str() == Some("")) {
            continue;
        }
        rows.push(Value::Array(row));
    }
    Ok(json!({"sheet": names.first().cloned().unwrap_or_default(), "rows": rows}))
}

/// كتابة جدول لملف Excel من اليمين للشمال.
pub fn write(path: &str, title: &str, headers: Vec<String>, rows: Vec<Vec<Value>>) -> Result<(), String> {
    let mut wb = Workbook::new();
    let ws = wb.add_worksheet();
    let name: String = title.chars().filter(|c| !"[]:*?/\\".contains(*c)).take(31).collect();
    if !name.is_empty() {
        ws.set_name(&name).map_err(|e| e.to_string())?;
    }
    ws.set_right_to_left(true);
    let head = Format::new()
        .set_bold()
        .set_background_color("#FBB321")
        .set_align(FormatAlign::Center)
        .set_border(rust_xlsxwriter::FormatBorder::Thin);
    let cell = Format::new().set_border(rust_xlsxwriter::FormatBorder::Thin);
    let numf = Format::new()
        .set_border(rust_xlsxwriter::FormatBorder::Thin)
        .set_num_format("#,##0.00");
    for (c, h) in headers.iter().enumerate() {
        ws.write_string_with_format(0, c as u16, h, &head).map_err(|e| e.to_string())?;
        ws.set_column_width(c as u16, 18).map_err(|e| e.to_string())?;
    }
    for (r, row) in rows.iter().enumerate() {
        for (c, v) in row.iter().enumerate() {
            let (rr, cc) = ((r + 1) as u32, c as u16);
            match v {
                Value::Number(n) => {
                    ws.write_number_with_format(rr, cc, n.as_f64().unwrap_or(0.0), &numf)
                        .map_err(|e| e.to_string())?;
                }
                Value::Null => {
                    ws.write_blank(rr, cc, &cell).map_err(|e| e.to_string())?;
                }
                Value::String(s) => {
                    ws.write_string_with_format(rr, cc, s, &cell).map_err(|e| e.to_string())?;
                }
                other => {
                    ws.write_string_with_format(rr, cc, other.to_string(), &cell)
                        .map_err(|e| e.to_string())?;
                }
            }
        }
    }
    ws.set_freeze_panes(1, 0).map_err(|e| e.to_string())?;
    wb.save(path).map_err(|e| format!("مش قادر أحفظ الملف: {e}"))?;
    Ok(())
}
