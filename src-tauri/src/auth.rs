//! المستخدمين والصلاحيات.
use crate::db::{self, dberr};
use rusqlite::{params, Connection};
use serde::Serialize;
use sha2::{Digest, Sha256};

#[derive(Clone, Serialize, Debug)]
pub struct User {
    pub id: i64,
    pub username: String,
    pub full_name: String,
    pub role: String,
}

pub fn hash(salt: &str, password: &str) -> String {
    let mut h = Sha256::new();
    h.update(salt.as_bytes());
    h.update(b":");
    h.update(password.as_bytes());
    format!("{:x}", h.finalize())
}

fn new_salt(username: &str) -> String {
    let n = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    hash(&format!("{n}"), username)[..16].to_string()
}

/// أول تشغيل: مستخدم admin بكلمة سر admin (البرنامج بيطلب تغييرها).
pub fn ensure_admin(conn: &Connection) -> Result<(), String> {
    let n = db::scalar_i(conn, "SELECT COUNT(*) FROM users", &[]);
    if n == 0 {
        let salt = new_salt("admin");
        conn.execute(
            "INSERT INTO users(username, full_name, role, password_hash, salt) VALUES('admin','مدير النظام','admin',?1,?2)",
            params![hash(&salt, "admin"), salt],
        )
        .map_err(dberr)?;
    }
    Ok(())
}

pub fn login(conn: &Connection, username: &str, password: &str) -> Result<User, String> {
    let row: Option<(i64, String, String, String, String, i64)> = conn
        .query_row(
            "SELECT id, IFNULL(full_name,''), role, password_hash, salt, active FROM users WHERE username=?1",
            [username.trim()],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?)),
        )
        .ok();
    let Some((id, full_name, role, ph, salt, active)) = row else {
        return Err("اسم المستخدم أو كلمة السر غلط".into());
    };
    if hash(&salt, password) != ph {
        return Err("اسم المستخدم أو كلمة السر غلط".into());
    }
    if active != 1 {
        return Err("المستخدم ده متوقف، كلم مدير النظام".into());
    }
    Ok(User { id, username: username.trim().into(), full_name, role })
}

pub fn save_user(
    conn: &Connection,
    id: i64,
    username: &str,
    full_name: &str,
    role: &str,
    password: &str,
    active: bool,
) -> Result<i64, String> {
    if username.trim().is_empty() {
        return Err("اكتب اسم المستخدم".into());
    }
    if !["admin", "estimator", "sales", "accountant"].contains(&role) {
        return Err("صلاحية غير معروفة".into());
    }
    if id == 0 && password.len() < 4 {
        return Err("كلمة السر لازم تكون 4 حروف على الأقل".into());
    }
    if id > 0 && !active || id > 0 && role != "admin" {
        let admins = db::scalar_i(
            conn,
            "SELECT COUNT(*) FROM users WHERE role='admin' AND active=1 AND id<>?",
            &[rusqlite::types::Value::Integer(id)],
        );
        if admins == 0 {
            return Err("لازم يفضل مدير نظام واحد على الأقل شغال".into());
        }
    }
    if id > 0 {
        conn.execute(
            "UPDATE users SET username=?1, full_name=?2, role=?3, active=?4 WHERE id=?5",
            params![username.trim(), full_name, role, active as i64, id],
        )
        .map_err(dberr)?;
        if !password.is_empty() {
            set_password(conn, id, password)?;
        }
        Ok(id)
    } else {
        let salt = new_salt(username);
        conn.execute(
            "INSERT INTO users(username, full_name, role, password_hash, salt, active) VALUES(?1,?2,?3,?4,?5,?6)",
            params![username.trim(), full_name, role, hash(&salt, password), salt, active as i64],
        )
        .map_err(dberr)?;
        Ok(conn.last_insert_rowid())
    }
}

pub fn set_password(conn: &Connection, id: i64, password: &str) -> Result<(), String> {
    if password.len() < 4 {
        return Err("كلمة السر لازم تكون 4 حروف على الأقل".into());
    }
    let salt = new_salt(&id.to_string());
    conn.execute(
        "UPDATE users SET password_hash=?1, salt=?2 WHERE id=?3",
        params![hash(&salt, password), salt, id],
    )
    .map_err(dberr)?;
    Ok(())
}

pub fn is_default_password(conn: &Connection, id: i64) -> bool {
    conn.query_row(
        "SELECT username, password_hash, salt FROM users WHERE id=?1",
        [id],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)),
    )
    .map(|(u, h, s)| u == "admin" && hash(&s, "admin") == h)
    .unwrap_or(false)
}
