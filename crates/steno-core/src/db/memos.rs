//! Notes outside meetings ("memos", issue #1081).

use super::Db;
use super::links::{reindex_memo, spread};
use super::memo_lines::{memo_lines, memo_title_key};
use super::privacy::{attach_memo, project_flags, set_memo_confidential};
use super::search::fts_query;
use super::tags::{TAGS_OF_MEMO, memo_has_tag, split};
use crate::inbound::links::search_text;
use crate::inbound::tags::filter_key;
use crate::model::*;
use crate::now_iso;
use anyhow::{Context, Result, anyhow, bail};
use rusqlite::{Connection, OptionalExtension, Row, params_from_iter, types::Value};

/// The columns [`memo_row`] reads, tags included (one query, no lookup per memo), from
/// [`MEMO_FROM`].
fn memo_cols() -> String {
    format!("m.id, m.title, coalesce(b.body, ''), m.project_id, m.confidential, m.source, m.created_at, m.updated_at, {TAGS_OF_MEMO}")
}

/// A memo `m` with its body `b` (migration 035). A memo without a body row reads as an empty body.
const MEMO_FROM: &str = "memos m LEFT JOIN memo_bodies b ON b.memo_id = m.id";

/// The condition "the memo `m` may be read by a third-party tool (`steno mcp`)": not confidential,
/// and filed in no project or in an existing project that is not confidential (a memo's flag
/// already follows its project: this is a second lock). The one rule of [`Db::public_memo`] and of
/// [`MemoFilter::public_only`].
const PUBLIC_MEMO: &str =
    "m.confidential=0 AND (m.project_id IS NULL OR EXISTS (SELECT 1 FROM projects p WHERE p.id = m.project_id AND p.confidential=0))";

fn memo_row(r: &Row<'_>) -> rusqlite::Result<Memo> {
    Ok(Memo {
        id: r.get(0)?,
        title: r.get(1)?,
        body: r.get(2)?,
        project_id: r.get(3)?,
        confidential: r.get(4)?,
        source: r.get(5)?,
        created_at: r.get(6)?,
        updated_at: r.get(7)?,
        tags: split(r.get(8)?),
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

/// Writes the title of the memo `id` and its summary columns (`first_line`, `excerpt`,
/// `title_key`) for `title` and `body`; nothing when none of them changes (the full-text index is
/// not touched for a title written again either).
pub(super) fn write_summary(t: &Connection, id: i64, title: &str, body: &str, created_at: &str) -> rusqlite::Result<()> {
    let lines = memo_lines(body);
    let title_key = memo_title_key(title, &lines.first_line, created_at);
    t.prepare_cached(
        "UPDATE memos SET title=?2, first_line=?3, excerpt=?4, title_key=?5 \
         WHERE id=?1 AND NOT (title=?2 AND first_line=?3 AND excerpt=?4 AND title_key=?5)",
    )?
    .execute(rusqlite::params![id, title, lines.first_line, lines.excerpt, title_key])?;
    Ok(())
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
            let lines = memo_lines(m.body);
            let title_key = memo_title_key(m.title, &lines.first_line, &now);
            t.execute(
                "INSERT INTO memos (title, project_id, confidential, source, created_at, updated_at, first_line, excerpt, title_key) \
                 VALUES (?1,?2,?3,?4,?5,?5,?6,?7,?8)",
                rusqlite::params![m.title, m.project_id, confidential, m.source, now, lines.first_line, lines.excerpt, title_key],
            )?;
            let id = t.last_insert_rowid();
            t.execute(
                "INSERT INTO memo_bodies (memo_id, body, search_body) VALUES (?1,?2,?3)",
                rusqlite::params![id, m.body, search_text(m.body)],
            )?;
            reindex_memo(t, id, m.body)?;
            // The notes this flags need no event of their own: every caller tells the lists
            // (`steno://memos`) for the new note, and that refreshes them too.
            spread(t)?;
            Ok(id)
        })?;
        self.memo(id)?.ok_or_else(|| anyhow!("note introuvable"))
    }

    pub fn memo(&self, id: i64) -> Result<Option<Memo>> {
        self.with(|c| c.query_row(&format!("SELECT {} FROM {MEMO_FROM} WHERE m.id=?1", memo_cols()), [id], memo_row).optional())
    }

    /// The memo, if a third-party tool may read it: not confidential, and filed in no project or in
    /// one that is not confidential (the rule of [`MemoFilter::public_only`]). `None` for an
    /// unknown id as for a confidential memo, so that its existence is never revealed.
    pub fn public_memo(&self, id: i64) -> Result<Option<Memo>> {
        self.with(|c| {
            c.query_row(&format!("SELECT {} FROM {MEMO_FROM} WHERE m.id=?1 AND {PUBLIC_MEMO}", memo_cols()), [id], memo_row).optional()
        })
    }

    /// Changes a memo, all or nothing: the title and the body (`None` keeps them), the project
    /// (`Some(None)`: out of any; rules of `attach_memo`) and confidentiality (rules of
    /// `set_memo_confidential`). `updated_at` moves when something changed. Returns the memo and
    /// whether something changed. Fails with « note introuvable » for an unknown id.
    pub(crate) fn update_memo(&self, id: i64, change: &MemoChange<'_>) -> Result<(Memo, bool)> {
        let read = format!("SELECT {} FROM {MEMO_FROM} WHERE m.id=?1", memo_cols());
        let changed = self.try_tx(|t| {
            let before = t.query_row(&read, [id], memo_row).optional()?;
            let before = before.context("note introuvable")?;
            // The body first: a note may drop its last confidential reference and go public in the
            // same call. Neither the body nor the title is rewritten with the same value: the
            // full-text index would be updated for nothing.
            if let Some(body) = change.body {
                t.execute(
                    "INSERT INTO memo_bodies (memo_id, body) VALUES (?1, ?2) \
                     ON CONFLICT(memo_id) DO UPDATE SET body=excluded.body WHERE body <> excluded.body",
                    rusqlite::params![id, body],
                )?;
                reindex_memo(t, id, body)?;
            }
            // The summary columns follow the title and the body.
            if change.title.is_some() || change.body.is_some() {
                write_summary(t, id, change.title.unwrap_or(&before.title), change.body.unwrap_or(&before.body), &before.created_at)?;
            }
            if let Some(project) = change.project_id {
                attach_memo(t, id, project)?;
            }
            if let Some(on) = change.confidential {
                set_memo_confidential(t, id, on)?;
            }
            let flagged = !spread(t)?.is_empty();
            let after = t.query_row(&read, [id], memo_row)?;
            let changed = (&before.title, &before.body, before.project_id, before.confidential)
                != (&after.title, &after.body, after.project_id, after.confidential);
            if changed {
                t.execute("UPDATE memos SET updated_at=?2 WHERE id=?1", rusqlite::params![id, now_iso()])?;
            }
            Ok(changed || flagged)
        })?;
        let memo = self.memo(id)?.ok_or_else(|| anyhow!("note introuvable"))?;
        Ok((memo, changed))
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

    /// Memos, most recently updated first, with their tags (one query).
    pub fn list_memos(&self, f: &MemoFilter) -> Result<Vec<Memo>> {
        let mut sql = format!("SELECT {} FROM {MEMO_FROM} WHERE 1=1", memo_cols());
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
            sql.push_str(&format!(" AND {PUBLIC_MEMO}"));
        }
        args.push(Value::Integer(f.limit.unwrap_or(-1)));
        sql.push_str(&format!(" ORDER BY m.updated_at DESC, m.id DESC LIMIT ?{}", args.len()));
        args.push(Value::Integer(f.offset.unwrap_or(0)));
        sql.push_str(&format!(" OFFSET ?{}", args.len()));
        self.with(|c| {
            let mut st = c.prepare(&sql)?;
            let rows = st.query_map(params_from_iter(args.iter()), memo_row)?;
            rows.collect::<rusqlite::Result<Vec<Memo>>>()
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

        let (up, changed) = db.update_memo(m.id, &MemoChange { body: Some("Quatre écrans"), ..Default::default() }).unwrap();
        assert!(changed);
        assert_eq!((up.title.as_str(), up.body.as_str()), ("Idée Hublot", "Quatre écrans"));
        assert!(up.updated_at >= m.updated_at && up.created_at == m.created_at);
        assert!(db.update_memo(m.id + 100, &MemoChange { title: Some("x"), ..Default::default() }).is_err());

        assert!(db.delete_memo(m.id).unwrap());
        assert!(!db.delete_memo(m.id).unwrap());
        assert!(db.memo(m.id).unwrap().is_none());
    }

    #[test]
    fn an_update_that_changes_nothing_writes_nothing() {
        let db = Db::open_in_memory().unwrap();
        let pid = db.insert_project("Nova").unwrap();
        let m = db.insert_memo(&new("Idée Hublot", "Trois écrans")).unwrap();
        let writes = || db.with(|c| Ok(c.total_changes())).unwrap();
        let before = writes();
        let (same, changed) = db.update_memo(m.id, &MemoChange::default()).unwrap();
        assert!(!changed);
        assert_eq!((same.title.as_str(), same.updated_at.as_str()), ("Idée Hublot", m.updated_at.as_str()));
        // Not a row written, the full-text index included (its triggers count too).
        assert_eq!(writes(), before);
        // The same title and body again: no change either.
        let (_, changed) =
            db.update_memo(m.id, &MemoChange { title: Some("Idée Hublot"), body: Some("Trois écrans"), ..Default::default() }).unwrap();
        assert!(!changed);
        // A project alone is a change, and leaves the title and the body alone.
        let (moved, changed) = db.update_memo(m.id, &MemoChange { project_id: Some(Some(pid)), ..Default::default() }).unwrap();
        assert!(changed);
        assert_eq!((moved.title.as_str(), moved.body.as_str(), moved.project_id), ("Idée Hublot", "Trois écrans", Some(pid)));
    }

    /// The full-text index reads through `memo_search` (migration 035): it follows a title change,
    /// a body change and a deletion, and stays in line with its content.
    #[test]
    fn the_index_follows_titles_bodies_and_deletions() {
        let db = Db::open_in_memory().unwrap();
        let a = db.insert_memo(&new("Idée Hublot", "Trois écrans")).unwrap();
        let b = db.insert_memo(&new("", "Budget serré\nRelire")).unwrap();
        let ids = |q: &str| {
            db.list_memos(&MemoFilter { query: Some(q.into()), ..Default::default() })
                .unwrap()
                .into_iter()
                .map(|m| m.id)
                .collect::<Vec<_>>()
        };
        let check = || db.with(|c| c.execute("INSERT INTO memos_fts(memos_fts, rank) VALUES ('integrity-check', 1)", [])).unwrap();
        check();
        db.update_memo(a.id, &MemoChange { title: Some("Idée Fenêtre"), ..Default::default() }).unwrap();
        assert!(ids("hublot").is_empty());
        assert_eq!(ids("fenetre"), [a.id]);
        check();
        db.update_memo(a.id, &MemoChange { title: Some("Idée Porte"), body: Some("Deux salles"), ..Default::default() }).unwrap();
        assert!(ids("ecrans").is_empty() && ids("fenetre").is_empty());
        assert_eq!(ids("porte salles"), [a.id]);
        check();
        assert!(db.delete_memo(b.id).unwrap());
        assert!(ids("budget").is_empty());
        check();
        let gone: i64 = db.with(|c| c.query_row("SELECT COUNT(*) FROM memo_bodies WHERE memo_id=?1", [b.id], |r| r.get(0))).unwrap();
        assert_eq!(gone, 0, "the body goes with its memo");
    }

    /// The summary columns follow the title and the body (migration 035).
    #[test]
    fn summaries_follow_the_title_and_the_body() {
        let db = Db::open_in_memory().unwrap();
        let m = db.insert_memo(&new("", "\nPoint budget\nRelire le planning\nfin")).unwrap();
        let summary = || -> (String, String, String) {
            db.with(|c| {
                c.query_row("SELECT first_line, excerpt, title_key FROM memos WHERE id=?1", [m.id], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                })
            })
            .unwrap()
        };
        let s = |a: &str, b: &str, c: &str| (a.to_string(), b.to_string(), c.to_string());
        assert_eq!(summary(), s("Point budget", "Relire le planning", "point budget"));
        db.update_memo(m.id, &MemoChange { title: Some("Comité Cygne"), ..Default::default() }).unwrap();
        assert_eq!(summary(), s("Point budget", "Relire le planning", "comite cygne"));
        db.update_memo(m.id, &MemoChange { title: Some(""), body: Some("Seule ligne"), ..Default::default() }).unwrap();
        assert_eq!(summary(), s("Seule ligne", "", "seule ligne"));
    }

    #[test]
    fn public_memo_and_public_only_share_one_rule() {
        let db = Db::open_in_memory().unwrap();
        let pid = db.insert_project("Nova").unwrap();
        let open = db.insert_memo(&new("Libre", "x")).unwrap();
        let filed = db.insert_memo(&NewMemo { project_id: Some(pid), ..new("Rangée", "x") }).unwrap();
        let secret = db.insert_memo(&NewMemo { confidential: true, ..new("Secrète", "x") }).unwrap();
        let public_ids = || {
            db.list_memos(&MemoFilter { public_only: true, ..Default::default() }).unwrap().into_iter().map(|m| m.id).collect::<Vec<_>>()
        };
        let readable = |id: i64| db.public_memo(id).unwrap().is_some();
        assert!(readable(open.id) && readable(filed.id) && !readable(secret.id) && !readable(999));
        let mut ids = public_ids();
        ids.sort_unstable();
        assert_eq!(ids, [open.id, filed.id]);
        // Second lock: a memo still flagged public in a project made confidential behind the core's
        // back is neither read nor listed.
        db.with(|c| c.execute("UPDATE projects SET confidential=1 WHERE id=?1", [pid])).unwrap();
        assert!(!db.memo(filed.id).unwrap().unwrap().confidential);
        assert!(!readable(filed.id));
        assert_eq!(public_ids(), [open.id]);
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
