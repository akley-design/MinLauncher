//! Repository for player accounts.
//!
//! Only the *public* half of an account lives here. Access and refresh tokens
//! are stored separately, encrypted, in the secrets file — see
//! [`crate::secrets`].

use rusqlite::{OptionalExtension, Row, params};

use ml_core::{Account, AccountType, Error, Result};

use crate::db::{PooledConnection, SqlitePool, now_iso8601};
use crate::repo::{storage_error, to_bool};

/// Reads and writes player accounts.
#[derive(Debug, Clone)]
pub struct AccountRepo {
    pool: SqlitePool,
}

impl AccountRepo {
    /// Create a repository backed by the given pool.
    #[must_use]
    pub fn new(pool: SqlitePool) -> Self {
        Self { pool }
    }

    fn conn(&self) -> Result<PooledConnection> {
        crate::db::connection(&self.pool)
    }

    /// Insert or update an account.
    pub fn upsert(&self, account: &Account) -> Result<()> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO accounts (id, uuid, username, kind, uuid_prefix, selected, created_at, last_used)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET
                 uuid = excluded.uuid,
                 username = excluded.username,
                 kind = excluded.kind,
                 uuid_prefix = excluded.uuid_prefix,
                 last_used = excluded.last_used",
            params![
                account.id,
                account.uuid,
                account.username,
                kind_to_db(account.kind),
                account.uuid_prefix,
                i64::from(account.selected),
                if account.created_at.is_empty() { now_iso8601() } else { account.created_at.clone() },
                Option::<String>::None,
            ],
        )
        .map_err(|e| storage_error("cannot upsert account", &e))?;
        Ok(())
    }

    /// Atomically persist an offline account and its granted nickname claim.
    pub fn upsert_reserved_offline(&self, account: &Account) -> Result<()> {
        let mut conn = self.conn()?;
        let tx = conn
            .transaction()
            .map_err(|e| storage_error("cannot start transaction", &e))?;
        tx.execute(
            "INSERT INTO accounts (id, uuid, username, kind, uuid_prefix, selected, created_at, last_used)
             VALUES (?1, ?2, ?3, 'offline', ?4, ?5, ?6, NULL)
             ON CONFLICT(id) DO UPDATE SET uuid = excluded.uuid, username = excluded.username,
               kind = excluded.kind, uuid_prefix = excluded.uuid_prefix, last_used = excluded.last_used",
            params![account.id, account.uuid, account.username, account.uuid_prefix, i64::from(account.selected),
                if account.created_at.is_empty() { now_iso8601() } else { account.created_at.clone() }],
        ).map_err(|e| storage_error("cannot upsert reserved account", &e))?;
        tx.execute(
            "INSERT INTO nickname_claims (account_id, nickname, status, updated_at) VALUES (?1, ?2, 'reserved', ?3)
             ON CONFLICT(account_id) DO UPDATE SET nickname = excluded.nickname, status = 'reserved', updated_at = excluded.updated_at",
            params![account.id, account.username, now_iso8601()],
        ).map_err(|e| storage_error("cannot save reserved nickname", &e))?;
        tx.commit()
            .map_err(|e| storage_error("cannot commit reserved account", &e))?;
        Ok(())
    }

    /// Fetch a single account.
    pub fn get(&self, id: &str) -> Result<Option<Account>> {
        let conn = self.conn()?;
        let row = conn
            .query_row(
                "SELECT id, uuid, username, kind, uuid_prefix, selected, created_at
                 FROM accounts WHERE id = ?1",
                params![id],
                row_to_account,
            )
            .optional()
            .map_err(|e| storage_error("cannot read account", &e))?;
        Ok(row)
    }

    /// List all accounts, most recently used first.
    pub fn list(&self) -> Result<Vec<Account>> {
        let conn = self.conn()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, uuid, username, kind, uuid_prefix, selected, created_at
                 FROM accounts
                 ORDER BY last_used IS NULL, last_used DESC, username ASC",
            )
            .map_err(|e| storage_error("cannot prepare statement", &e))?;
        let rows = stmt
            .query_map([], row_to_account)
            .map_err(|e| storage_error("cannot query accounts", &e))?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| storage_error("cannot read accounts", &e))
    }

    /// The account the user has selected, if any.
    pub fn selected(&self) -> Result<Option<Account>> {
        let conn = self.conn()?;
        let row = conn
            .query_row(
                "SELECT id, uuid, username, kind, uuid_prefix, selected, created_at
                 FROM accounts WHERE selected = 1 LIMIT 1",
                [],
                row_to_account,
            )
            .optional()
            .map_err(|e| storage_error("cannot read selected account", &e))?;
        Ok(row)
    }

    /// Select an account, clearing the selection on every other account.
    pub fn set_selected(&self, id: &str) -> Result<()> {
        let mut conn = self.conn()?;
        let tx = conn
            .transaction()
            .map_err(|e| storage_error("cannot start transaction", &e))?;
        tx.execute("UPDATE accounts SET selected = 0", [])
            .map_err(|e| storage_error("cannot clear selection", &e))?;
        let changed = tx
            .execute(
                "UPDATE accounts SET selected = 1, last_used = ?2 WHERE id = ?1",
                params![id, now_iso8601()],
            )
            .map_err(|e| storage_error("cannot select account", &e))?;
        if changed == 0 {
            // The transaction is dropped without a commit, so the cleared
            // selection comes back: an unknown id must not deselect
            // everybody and leave no account selected.
            return Err(Error::UnknownAccount(id.to_string()));
        }
        tx.commit()
            .map_err(|e| storage_error("cannot commit transaction", &e))?;
        Ok(())
    }

    /// Delete an account.
    pub fn delete(&self, id: &str) -> Result<bool> {
        let conn = self.conn()?;
        let changed = conn
            .execute("DELETE FROM accounts WHERE id = ?1", params![id])
            .map_err(|e| storage_error("cannot delete account", &e))?;
        Ok(changed > 0)
    }

    /// Delete an account and apply its offline nickname-claim cleanup in one transaction.
    ///
    /// A reserved nickname is queued for release, while a rejected claim is
    /// removed. Keeping both changes in one transaction prevents a failed
    /// account deletion from changing the claim state on its own.
    pub fn delete_with_claim_cleanup(&self, id: &str) -> Result<bool> {
        let mut conn = self.conn()?;
        let tx = conn
            .transaction()
            .map_err(|e| storage_error("cannot start transaction", &e))?;
        let kind = tx
            .query_row(
                "SELECT kind FROM accounts WHERE id = ?1",
                params![id],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| storage_error("cannot read account", &e))?;
        let Some(kind) = kind else {
            return Ok(false);
        };

        // Match `kind_from_db`: unknown future values are treated as offline
        // accounts by the launcher and must receive the same claim cleanup.
        if !matches!(
            kind.as_str(),
            "microsoft" | "mojang" | "third_party" | "minlauncher"
        ) {
            let claim_status = tx
                .query_row(
                    "SELECT status FROM nickname_claims WHERE account_id = ?1",
                    params![id],
                    |row| row.get::<_, String>(0),
                )
                .optional()
                .map_err(|e| storage_error("cannot read nickname claim", &e))?;
            match claim_status.as_deref() {
                Some("reserved") => {
                    tx.execute(
                        "UPDATE nickname_claims SET status = 'release_pending', updated_at = ?2 WHERE account_id = ?1",
                        params![id, now_iso8601()],
                    )
                    .map_err(|e| storage_error("cannot queue nickname release", &e))?;
                }
                Some("conflict") => {
                    tx.execute(
                        "DELETE FROM nickname_claims WHERE account_id = ?1",
                        params![id],
                    )
                    .map_err(|e| storage_error("cannot clear nickname conflict", &e))?;
                }
                _ => {}
            }
        }

        let changed = tx
            .execute("DELETE FROM accounts WHERE id = ?1", params![id])
            .map_err(|e| storage_error("cannot delete account", &e))?;
        tx.commit()
            .map_err(|e| storage_error("cannot commit account deletion", &e))?;
        Ok(changed > 0)
    }

    /// Number of stored accounts.
    pub fn count(&self) -> Result<i64> {
        let conn = self.conn()?;
        conn.query_row("SELECT COUNT(*) FROM accounts", [], |row| row.get(0))
            .map_err(|e| storage_error("cannot count accounts", &e))
    }
}

fn kind_to_db(kind: AccountType) -> &'static str {
    match kind {
        AccountType::Microsoft => "microsoft",
        AccountType::Mojang => "mojang",
        AccountType::Offline => "offline",
        AccountType::MinLauncher => "minlauncher",
        AccountType::ThirdParty => "third_party",
    }
}

fn kind_from_db(raw: &str) -> AccountType {
    match raw {
        "microsoft" => AccountType::Microsoft,
        "mojang" => AccountType::Mojang,
        "third_party" => AccountType::ThirdParty,
        "minlauncher" => AccountType::MinLauncher,
        // "offline" and anything the launcher does not know.
        _ => AccountType::Offline,
    }
}

fn row_to_account(row: &Row<'_>) -> rusqlite::Result<Account> {
    let kind: String = row.get(3)?;
    Ok(Account {
        id: row.get(0)?,
        uuid: row.get(1)?,
        username: row.get(2)?,
        kind: kind_from_db(&kind),
        uuid_prefix: row.get(4)?,
        selected: to_bool(row.get(5)?),
        created_at: row.get(6)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::Database;

    fn repo() -> (Database, AccountRepo) {
        let db = Database::open_in_memory().unwrap();
        let repo = AccountRepo::new(db.pool().clone());
        (db, repo)
    }

    #[test]
    fn upsert_and_read_back() {
        let (_db, repo) = repo();
        let account = Account::new("id-1", "1234-5678", "Steve", AccountType::Microsoft);
        repo.upsert(&account).unwrap();

        let read = repo.get("id-1").unwrap().unwrap();
        assert_eq!(read.uuid, "1234-5678");
        assert_eq!(read.kind, AccountType::Microsoft);
        assert_eq!(read.uuid_prefix, "12345678");
    }

    #[test]
    fn selection_is_exclusive() {
        let (_db, repo) = repo();
        repo.upsert(&Account::new("a", "u1", "Alpha", AccountType::Offline))
            .unwrap();
        repo.upsert(&Account::new("b", "u2", "Beta", AccountType::Offline))
            .unwrap();

        repo.set_selected("a").unwrap();
        assert_eq!(repo.selected().unwrap().unwrap().id, "a");

        repo.set_selected("b").unwrap();
        let selected = repo.selected().unwrap().unwrap();
        assert_eq!(selected.id, "b");
        assert_eq!(repo.count().unwrap(), 2);
    }

    #[test]
    fn selecting_an_unknown_account_leaves_the_selection_alone() {
        let (_db, repo) = repo();
        repo.upsert(&Account::new("a", "u1", "Alpha", AccountType::Offline))
            .unwrap();
        repo.set_selected("a").unwrap();

        let error = repo.set_selected("missing").unwrap_err();
        assert!(
            error.to_string().contains("unknown account"),
            "the error must name the account, not a game version: {error}"
        );

        // The selection survives: a wrong id must not deselect everybody.
        let selected = repo.selected().unwrap().unwrap();
        assert_eq!(selected.id, "a");
    }

    #[test]
    fn offline_account_is_offline_capable() {
        let (_db, repo) = repo();
        repo.upsert(&Account::new("a", "u1", "Alpha", AccountType::Offline))
            .unwrap();
        assert!(repo.get("a").unwrap().unwrap().kind.is_offline_capable());
    }

    #[test]
    fn delete_removes_the_account() {
        let (_db, repo) = repo();
        repo.upsert(&Account::new("a", "u1", "Alpha", AccountType::Offline))
            .unwrap();
        assert!(repo.delete("a").unwrap());
        assert!(!repo.delete("a").unwrap());
        assert!(repo.get("a").unwrap().is_none());
    }

    #[test]
    fn deleting_offline_account_and_releasing_nickname_are_atomic() {
        let (_db, repo) = repo();
        repo.upsert(&Account::new("a", "u1", "Alpha", AccountType::Offline))
            .unwrap();
        let conn = repo.conn().unwrap();
        conn.execute(
            "INSERT INTO nickname_claims (account_id, nickname, status, updated_at) VALUES ('a', 'Alpha', 'reserved', 'now')",
            [],
        )
        .unwrap();

        assert!(repo.delete_with_claim_cleanup("a").unwrap());
        assert!(repo.get("a").unwrap().is_none());
        let status: String = conn
            .query_row(
                "SELECT status FROM nickname_claims WHERE account_id = 'a'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(status, "release_pending");
    }

    #[test]
    fn deleting_offline_account_clears_a_conflicting_nickname_claim() {
        let (_db, repo) = repo();
        repo.upsert(&Account::new("a", "u1", "Alpha", AccountType::Offline))
            .unwrap();
        let conn = repo.conn().unwrap();
        conn.execute(
            "INSERT INTO nickname_claims (account_id, nickname, status, updated_at) VALUES ('a', 'Alpha', 'conflict', 'now')",
            [],
        )
        .unwrap();

        assert!(repo.delete_with_claim_cleanup("a").unwrap());
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM nickname_claims WHERE account_id = 'a'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 0);
    }
}
