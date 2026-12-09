//! Repository for the servers the player keeps in the launcher.

use rusqlite::{OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

use ml_core::Result;

use crate::db::{PooledConnection, SqlitePool, now_iso8601};
use crate::repo::{storage_error, to_bool};

/// One server of the list.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ServerEntry {
    /// Stable identifier.
    pub id: String,
    /// The name the player gave it.
    pub name: String,
    /// The canonical `host:port` the ping asks.
    pub address: String,
    /// Whether the server is pinned to the top of the list.
    pub favorite: bool,
    /// When the server was added, ISO-8601.
    pub created_at: String,
}

/// Reads and writes the server list.
#[derive(Debug, Clone)]
pub struct ServerRepo {
    pool: SqlitePool,
}

impl ServerRepo {
    /// Create a repository backed by the given pool.
    #[must_use]
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    fn conn(&self) -> Result<PooledConnection> {
        crate::db::connection(&self.pool)
    }

    /// List every server, pinned ones first.
    pub fn list(&self) -> Result<Vec<ServerEntry>> {
        let conn = self.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, name, address, favorite, created_at
                 FROM servers
                 ORDER BY favorite DESC, name COLLATE NOCASE ASC, address ASC",
            )
            .map_err(|e| storage_error("cannot prepare the server list", &e))?;
        let rows = stmt
            .query_map([], row_to_entry)
            .map_err(|e| storage_error("cannot query the servers", &e))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| storage_error("cannot read the servers", &e))
    }

    /// Fetch one server.
    pub fn get(&self, id: &str) -> Result<Option<ServerEntry>> {
        let conn = self.conn()?;
        conn.query_row(
            "SELECT id, name, address, favorite, created_at FROM servers WHERE id = ?1",
            params![id],
            row_to_entry,
        )
        .optional()
        .map_err(|e| storage_error("cannot read a server", &e))
    }

    /// Add a server.
    ///
    /// # Errors
    /// Fails when a server with the same address is already in the list.
    pub fn add(&self, entry: &ServerEntry) -> Result<()> {
        let conn = self.conn()?;
        let created_at = if entry.created_at.is_empty() {
            now_iso8601()
        } else {
            entry.created_at.clone()
        };
        conn.execute(
            "INSERT INTO servers (id, name, address, favorite, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                entry.id,
                entry.name,
                entry.address,
                i64::from(entry.favorite),
                created_at,
            ],
        )
        .map_err(|error| {
            if is_unique_violation(&error) {
                ml_core::Error::InvalidInput("this server is already in the list".into())
            } else {
                storage_error("cannot add a server", &error)
            }
        })?;
        Ok(())
    }

    /// Remove a server.
    pub fn remove(&self, id: &str) -> Result<bool> {
        let conn = self.conn()?;
        let changed = conn
            .execute("DELETE FROM servers WHERE id = ?1", params![id])
            .map_err(|e| storage_error("cannot remove a server", &e))?;
        Ok(changed > 0)
    }

    /// Pin or unpin a server.
    pub fn set_favorite(&self, id: &str, favorite: bool) -> Result<bool> {
        let conn = self.conn()?;
        let changed = conn
            .execute(
                "UPDATE servers SET favorite = ?2 WHERE id = ?1",
                params![id, i64::from(favorite)],
            )
            .map_err(|e| storage_error("cannot change a server", &e))?;
        Ok(changed > 0)
    }
}

fn is_unique_violation(error: &rusqlite::Error) -> bool {
    matches!(
        error,
        rusqlite::Error::SqliteFailure(failure, _)
            if failure.code == rusqlite::ErrorCode::ConstraintViolation
    )
}

fn row_to_entry(row: &Row<'_>) -> rusqlite::Result<ServerEntry> {
    Ok(ServerEntry {
        id: row.get(0)?,
        name: row.get(1)?,
        address: row.get(2)?,
        favorite: to_bool(row.get(3)?),
        created_at: row.get(4)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    fn repo() -> (Database, ServerRepo) {
        let db = Database::open_in_memory().unwrap();
        let repo = ServerRepo::new(db.pool().clone());
        (db, repo)
    }

    fn entry(id: &str, name: &str, address: &str) -> ServerEntry {
        ServerEntry {
            id: id.to_string(),
            name: name.to_string(),
            address: address.to_string(),
            favorite: false,
            created_at: String::new(),
        }
    }

    #[test]
    fn a_server_round_trips() {
        let (_db, repo) = repo();
        repo.add(&entry("a", "Hypixel", "mc.hypixel.net:25565"))
            .unwrap();

        let read = repo.get("a").unwrap().unwrap();
        assert_eq!(read.name, "Hypixel");
        assert_eq!(read.address, "mc.hypixel.net:25565");
        assert!(!read.favorite);
        assert_ne!(read.created_at, "");
    }

    #[test]
    fn the_same_address_cannot_be_added_twice() {
        let (_db, repo) = repo();
        repo.add(&entry("a", "Hypixel", "mc.hypixel.net:25565"))
            .unwrap();
        let error = repo
            .add(&entry("b", "Again", "MC.HYPIXEL.NET:25565"))
            .unwrap_err();
        assert!(matches!(error, ml_core::Error::InvalidInput(_)));
    }

    #[test]
    fn favorites_come_first() {
        let (_db, repo) = repo();
        repo.add(&entry("a", "Alpha", "a.example.com:25565"))
            .unwrap();
        repo.add(&entry("b", "Beta", "b.example.com:25565"))
            .unwrap();
        repo.set_favorite("b", true).unwrap();

        let list = repo.list().unwrap();
        assert_eq!(list[0].id, "b");
        assert_eq!(list[1].id, "a");
    }

    #[test]
    fn a_server_can_be_removed() {
        let (_db, repo) = repo();
        repo.add(&entry("a", "Alpha", "a.example.com:25565"))
            .unwrap();
        assert!(repo.remove("a").unwrap());
        assert_eq!(repo.list().unwrap().len(), 0);
        assert!(!repo.remove("a").unwrap());
    }
}
