//! النسخ الاحتياطي والاسترجاع.
use crate::db::{self, dberr};
use rusqlite::Connection;
use std::path::{Path, PathBuf};

pub fn create(conn: &Connection, dir: &str) -> Result<String, String> {
    if dir.trim().is_empty() {
        return Err("اختار فولدر النسخ الاحتياطي الأول".into());
    }
    let d = PathBuf::from(dir);
    std::fs::create_dir_all(&d).map_err(|e| format!("مش قادر أوصل للفولدر: {e}"))?;
    let name = format!(
        "render-backup-{}.db",
        chrono::Local::now().format("%Y%m%d-%H%M%S")
    );
    let path = d.join(name);
    let p = path.to_string_lossy().replace('\'', "''");
    conn.execute_batch(&format!("VACUUM INTO '{p}'")).map_err(dberr)?;
    db::set_setting(conn, "last_backup_at", &db::now())?;
    // الاحتفاظ بآخر 30 نسخة بس في الفولدر
    if let Ok(rd) = std::fs::read_dir(&d) {
        let mut files: Vec<PathBuf> = rd
            .filter_map(|e| e.ok().map(|e| e.path()))
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .map(|n| n.starts_with("render-backup-") && n.ends_with(".db"))
                    .unwrap_or(false)
            })
            .collect();
        files.sort();
        while files.len() > 30 {
            let _ = std::fs::remove_file(files.remove(0));
        }
    }
    Ok(path.to_string_lossy().to_string())
}

/// استرجاع نسخة: بيتأكد إن الملف نسخة من البرنامج، وبياخد نسخة أمان من الحالي الأول.
pub fn restore(conn: &mut Connection, file: &str, safety_dir: &Path) -> Result<String, String> {
    let src = Connection::open(file).map_err(|e| format!("مش قادر أفتح الملف: {e}"))?;
    let ok: i64 = src
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('quotations','items','clients','settings')",
            [],
            |r| r.get(0),
        )
        .map_err(|_| "الملف ده مش نسخة احتياطية من البرنامج".to_string())?;
    if ok < 4 {
        return Err("الملف ده مش نسخة احتياطية من البرنامج".into());
    }
    std::fs::create_dir_all(safety_dir).ok();
    let safety = create(conn, &safety_dir.to_string_lossy())?;
    {
        let backup = rusqlite::backup::Backup::new(&src, conn).map_err(dberr)?;
        backup
            .run_to_completion(200, std::time::Duration::from_millis(5), None)
            .map_err(dberr)?;
    }
    db::migrate(conn)?;
    Ok(safety)
}
