//! Notes outside meetings ("memos", issue #1081).

use super::Db;
use super::privacy::{attach_memo, project_flags, set_memo_confidential};
use super::search::fts_query;
use super::tags::{memo_has_tag, memo_tags};
use crate::inbound::tags::filter_key;
use crate::model::*;
use crate::now_iso;
use anyhow::{Context, Result, anyhow, bail};
use rusqlite::{OptionalExtension, Row, params_from_iter, types::Value};

const MEMO_COLS: &str = "m.id, m.title, m.body, m.project_id, m.confidential, m.source, m.created_at, m.updated_at";

fn memo_row(r: &Row<'_>) -> rusqlite::Result<Memo> {
    Ok(Memo {
        id: r.get(0)?,
        title: r.get(1)?,
        body: r.get(2)?,
        project_id: r.get(3)?,
        confidential: r.get(4)?,
        source: r.get(5)?,
        tags: Vec::new(),
        created_at: r.get(6)?,
        updated_at: r.get(7)?,
    })
}

/// A memo to insert ([`Db::insert_memo`]).
#[derive(Debug, Clone)]
pub(crate) struct NewMemo<'a> {
    pub title: &'a str,
    pub body: &'a str,
    pub project_id: Option<i64>,
    pub confidential: bool,
    pub source: &'a str,
}

/// What [`Db::update_memo`] changes; `None` leaves a field as it is.
#[derive(Debug, Clone, Default)]
pub(crate) struct MemoChange<'a> {
    pub title: Option<&'a str>,
    pub body: Option<&'a str>,
    /// `Some(None)`: out of any project.
    pub project_id: Option<Option<i64>>,
    pub confidential: Option<bool>,
}

impl Db {
    /// Inserts a memo. Refused for an unknown or archived project, as for a meeting; a memo filed
    /// in a confidential project is confidential from the start.
    pub(crate) fn insert_memo(&self, m: &NewMemo<'_>) -> Result<Memo> {
        let now = now_iso();
        let id = self.try_tx(|t| {
            let in_secret_project = match m.project_id {
                Some(p) => {
                    let (secret, archived) = project_flags(t, p)?.context("projet introuvable")?;
                    if archived {
                        bail!("ce projet est archivé");
                    }
                    secret
                }
                None => false,
            };
            let confidential = m.confidential || in_secret_project;
            t.execute(
                "INSERT INTO memos (title, body, project_id, confidential, source, created_at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?6)",
                rusqlite::params![m.title, m.body, m.project_id, confidential, m.source, now],
            )?;
            Ok(t.last_insert_rowid())
        })?;
        self.memo(id)?.ok_or_else(|| anyhow!("note introuvable"))
    }

    pub fn memo(&self, id: i64) -> Result<Option<Memo>> {
        self.with(|c| {
            let found = c.query_row(&format!("SELECT {MEMO_COLS} FROM memos m WHERE m.id=?1"), [id], memo_row).optional()?;
            found.map(|m| Ok(Memo { tags: memo_tags(c, id)?, ..m })).transpose()
        })
    }

    /// Changes a memo, all or nothing: the title and the body (`None` keeps them), the project
    /// (`Some(None)`: out of any; rules of `attach_memo`) and confidentiality (rules of
    /// `set_memo_confidential`). `updated_at` moves when something changed. Fails with
    /// « note introuvable » for an unknown id.
    pub(crate) fn update_memo(&self, id: i64, change: &MemoChange<'_>) -> Result<Memo> {
        self.try_tx(|t| {
            let before = t.query_row(&format!("SELECT {MEMO_COLS} FROM memos m WHERE m.id=?1"), [id], memo_row).optional()?;
            let before = before.context("note introuvable")?;
            if let Some(project) = change.project_id {
                attach_memo(t, id, project)?;
            }
            if let Some(on) = change.confidential {
                set_memo_confidential(t, id, on)?;
            }
            t.execute(
                "UPDATE memos SET title=coalesce(?2, title), body=coalesce(?3, body) WHERE id=?1",
                rusqlite::params![id, change.title, change.body],
            )?;
            let after = t.query_row(&format!("SELECT {MEMO_COLS} FROM memos m WHERE m.id=?1"), [id], memo_row)?;
            if (&before.title, &before.body, before.project_id, before.confidential)
                != (&after.title, &after.body, after.project_id, after.confidential)
            {
                t.execute("UPDATE memos SET updated_at=?2 WHERE id=?1", rusqlite::params![id, now_iso()])?;
            }
            Ok(())
        })?;
        self.memo(id)?.ok_or_else(|| anyhow!("note introuvable"))
    }

    /// Deletes a memo (its tags go with it). `false` when it did not exist.
    pub(crate) fn delete_memo(&self, id: i64) -> Result<bool> {
        Ok(self.with(|c| c.execute("DELETE FROM memos WHERE id=?1", [id]))? > 0)
    }

    /// The notes the full-text query `q` (already built by `fts_query`) matches, best first, as
    /// `memo` hits (`meeting_id` empty, `memo_id` set). Confidential notes included: only the
    /// user's own search calls this (`search_filtered`), never what the agent or the MCP server
    /// reads. `tag`: the key of the tag the notes must have.
    pub(crate) fn search_memos(&self, q: &str, limit: i64, project_id: Option<i64>, tag: Option<&str>) -> Result<Vec<SearchHit>> {
        self.with(|c| {
            let mut st = c.prepare(&format!(
                "SELECT m.id, m.title, m.updated_at, snippet(memos_fts, -1, '', '', '…', 16) \
                 FROM memos_fts JOIN memos m ON m.id = memos_fts.rowid \
                 WHERE memos_fts MATCH ?1 AND (?3 IS NULL OR m.project_id = ?3) AND (?4 IS NULL OR {}) \
                 ORDER BY bm25(memos_fts) LIMIT ?2",
                memo_has_tag(4)
            ))?;
            let rows = st.query_map(rusqlite::params![q, limit, project_id, tag], |r| {
                let title: String = r.get(1)?;
                Ok(SearchHit {
                    meeting_id: String::new(),
                    title: if title.is_empty() { None } else { Some(title) },
                    started_at: r.get(2)?,
                    kind: "memo".into(),
                    snippet: r.get(3)?,
                    ts: None,
                    segment_id: None,
                    extract_id: None,
                    memo_id: Some(r.get(0)?),
                })
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()
        })
    }

    /// Memos, most recently updated first.
    pub fn list_memos(&self, f: &MemoFilter) -> Result<Vec<Memo>> {
        let mut sql = format!("SELECT {MEMO_COLS} FROM memos m WHERE 1=1");
        let mut args: Vec<Value> = Vec::new();
        if let Some(q) = f.query.as_deref() {
            // A query with no word to look for matches nothing, not everything.
            let Some(fts) = fts_query(q) else { return Ok(Vec::new()) };
            args.push(Value::Text(fts));
            sql.push_str(&format!(" AND m.id IN (SELECT rowid FROM memos_fts WHERE memos_fts MATCH ?{})", args.len()));
        }
        if let Some(p) = f.project_id {
            args.push(Value::Integer(p));
            sql.push_str(&format!(" AND m.project_id=?{}", args.len()));
        }
        if f.no_project {
            sql.push_str(" AND m.project_id IS NULL");
        }
        if let Some(key) = f.tag.as_deref().and_then(filter_key) {
            args.push(Value::Text(key));
            sql.push_str(&format!(" AND {}", memo_has_tag(args.len())));
        }
        if f.public_only {
            sql.push_str(" AND m.confidential=0");
        }
        args.push(Value::Integer(f.limit.unwrap_or(-1)));
        sql.push_str(&format!(" ORDER BY m.updated_at DESC, m.id DESC LIMIT ?{}", args.len()));
        args.push(Value::Integer(f.offset.unwrap_or(0)));
        sql.push_str(&format!(" OFFSET ?{}", args.len()));
        self.with(|c| {
            let mut st = c.prepare(&sql)?;
            let rows = st.query_map(params_from_iter(args.iter()), memo_row)?;
            let mut list = rows.collect::<rusqlite::Result<Vec<Memo>>>()?;
            for m in &mut list {
                m.tags = memo_tags(c, m.id)?;
            }
            Ok(list)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::super::segments::NewSegment;
    use super::*;

    fn new<'a>(title: &'a str, body: &'a str) -> NewMemo<'a> {
        NewMemo { title, body, project_id: None, confidential: false, source: "typed" }
    }

    fn set_updated(db: &Db, id: i64, at: &str) {
        db.with(|c| c.execute("UPDATE memos SET updated_at=?2 WHERE id=?1", rusqlite::params![id, at])).unwrap();
    }

    #[test]
    fn insert_read_update_delete() {
        let db = Db::open_in_memory().unwrap();
        let m = db.insert_memo(&new("Idée Hublot", "Trois écrans")).unwrap();
        let read = db.memo(m.id).unwrap().unwrap();
        assert_eq!((read.title.as_str(), read.body.as_str(), read.source.as_str()), ("Idée Hublot", "Trois écrans", "typed"));
        assert_eq!(read.created_at, read.updated_at);
        assert!(read.tags.is_empty() && !read.confidential && read.project_id.is_none());

        let up = db.update_memo(m.id, &MemoChange { body: Some("Quatre écrans"), ..Default::default() }).unwrap();
        assert_eq!((up.title.as_str(), up.body.as_str()), ("Idée Hublot", "Quatre écrans"));
        assert!(up.updated_at >= m.updated_at && up.created_at == m.created_at);
        assert!(db.update_memo(m.id + 100, &MemoChange { title: Some("x"), ..Default::default() }).is_err());

        assert!(db.delete_memo(m.id).unwrap());
        assert!(!db.delete_memo(m.id).unwrap());
        assert!(db.memo(m.id).unwrap().is_none());
    }

    #[test]
    fn retention_never_deletes_memos() {
        let db = Db::open_in_memory().unwrap();
        let pid = db.insert_project("Nova").unwrap();
        let m = db.insert_memo(&new("Vieille idée", "Rien ne l'efface")).unwrap();
        db.insert_meeting(&Meeting {
            id: "old".into(),
            title: Some("Daily".into()),
            title_source: None,
            started_at: "2020-01-01T09:00:00+01:00".into(),
            ended_at: None,
            status: "done".into(),
            confidential: false,
            agent_provider: None,
            agent_session_id: None,
            correlation: None,
            call_app: None,
            project_id: Some(pid),
        })
        .unwrap();
        db.insert_segment(&NewSegment {
            meeting_id: "old".into(),
            ts: now_iso(),
            t0: Some(1.0),
            t1: Some(2.0),
            channel: "me".into(),
            speaker: "Moi".into(),
            text: "Bonjour".into(),
            private: false,
            is_echo: false,
        })
        .unwrap();
        db.with(|c| c.execute("UPDATE memos SET created_at='2020-01-01T10:00:00Z', updated_at='2020-01-01T10:00:00Z'", [])).unwrap();
        assert_eq!(db.purge_transcripts_before("2026-12-01T00:00:00Z").unwrap(), 1);
        db.purge_project_transcripts_before(pid, "2026-12-01T00:00:00Z").unwrap();
        assert!(db.segments("old", true, true).unwrap().is_empty());
        assert!(db.memo(m.id).unwrap().is_some());
    }

    #[test]
    fn list_orders_by_update_and_filters() {
        let db = Db::open_in_memory().unwrap();
        let pid = db.insert_project("Nova").unwrap();
        let a = db.insert_memo(&new("Premier", "Trois écrans")).unwrap();
        let b = db.insert_memo(&NewMemo { project_id: Some(pid), ..new("Deuxième", "Budget") }).unwrap();
        let c = db.insert_memo(&NewMemo { confidential: true, ..new("Troisième", "Salaires") }).unwrap();
        set_updated(&db, a.id, "2026-12-01T10:00:00Z");
        set_updated(&db, b.id, "2026-12-02T10:00:00Z");
        set_updated(&db, c.id, "2026-12-03T10:00:00Z");
        let ids = |f: &MemoFilter| db.list_memos(f).unwrap().into_iter().map(|m| m.id).collect::<Vec<_>>();

        assert_eq!(ids(&MemoFilter::default()), [c.id, b.id, a.id]);
        assert_eq!(ids(&MemoFilter { project_id: Some(pid), ..Default::default() }), [b.id]);
        assert_eq!(ids(&MemoFilter { no_project: true, ..Default::default() }), [c.id, a.id]);
        assert_eq!(ids(&MemoFilter { limit: Some(1), offset: Some(1), ..Default::default() }), [b.id]);
        assert_eq!(ids(&MemoFilter { query: Some("ecrans".into()), ..Default::default() }), [a.id]);
        assert_eq!(ids(&MemoFilter { query: Some("troisieme".into()), ..Default::default() }), [c.id]);
        assert!(ids(&MemoFilter { query: Some("\"-*:(".into()), ..Default::default() }).is_empty());
        assert_eq!(ids(&MemoFilter { public_only: true, ..Default::default() }), [b.id, a.id]);

        // The index follows an update.
        db.update_memo(a.id, &MemoChange { body: Some("Deux fenêtres"), ..Default::default() }).unwrap();
        assert!(ids(&MemoFilter { query: Some("ecrans".into()), ..Default::default() }).is_empty());
        assert_eq!(ids(&MemoFilter { query: Some("fenetres".into()), ..Default::default() }), [a.id]);
    }
}
