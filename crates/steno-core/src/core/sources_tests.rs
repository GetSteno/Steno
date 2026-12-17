#![cfg(test)]
//! Sources of decisions and actions (issue #1099): the transcript sentences an item of a summary
//! comes from, read back with the item. A sentence that became an echo or was deleted is left out,
//! and a database not migrated yet (opened read-only by `steno mcp`) still lists. Invented data only.

use super::chapters_tests::{ID, atlas, core};
use crate::Db;
use crate::model::*;
use rusqlite::params;

fn link(db: &Db, table: &str, column: &str, item: i64, segment: i64) {
    db.with(|c| c.execute(&format!("INSERT INTO {table} ({column}, segment_id) VALUES (?1, ?2)"), params![item, segment])).unwrap();
}

/// The meeting of `atlas` with one decision (sourced by the third sentence) and one action
/// (sourced by the second then the first, inserted out of order).
fn sourced() -> (super::Core, Vec<Segment>) {
    let core = core();
    let s = atlas(&core, false);
    let db = core.db();
    db.replace_decisions_actions(
        ID,
        &["Décaler la mise en production au 12 janvier".into()],
        &[NewAction { owner: Some("Moi".into()), text: "Comparer le devis au budget".into(), due: None }],
    )
    .unwrap();
    let decision = db.decisions(ID).unwrap()[0].id;
    let action = db.actions(ID).unwrap()[0].id;
    link(db, "decision_sources", "decision_id", decision, s[2].id);
    link(db, "action_sources", "action_id", action, s[1].id);
    link(db, "action_sources", "action_id", action, s[0].id);
    (core, s)
}

#[test]
fn a_decision_and_an_action_read_back_with_their_sentences() {
    let (core, s) = sourced();
    let db = core.db();

    let decision = ItemSource { segment_ids: vec![s[2].id], t0: Some(85.0), t1: Some(89.0) };
    assert_eq!(db.decisions(ID).unwrap()[0].source, Some(decision.clone()));

    let action = ItemSource { segment_ids: vec![s[0].id, s[1].id], t0: Some(50.0), t1: Some(62.0) };
    assert_eq!(db.actions(ID).unwrap()[0].source, Some(action.clone()));

    assert_eq!(db.list_decisions(None, None).unwrap()[0].source, Some(decision));
    assert_eq!(db.list_actions(&Default::default()).unwrap()[0].source, Some(action));
}

#[test]
fn without_sources_nothing_is_added() {
    let core = core();
    atlas(&core, false);
    let db = core.db();
    db.replace_decisions_actions(ID, &["Décaler".into()], &[NewAction { text: "Comparer".into(), ..Default::default() }]).unwrap();

    let decision = db.decisions(ID).unwrap().remove(0);
    let action = db.actions(ID).unwrap().remove(0);
    assert_eq!((decision.source.as_ref(), action.source.as_ref()), (None, None));
    assert!(serde_json::to_value(&decision).unwrap().get("source").is_none());
    assert!(serde_json::to_value(&action).unwrap().get("source").is_none());
}

#[test]
fn a_sentence_marked_as_an_echo_or_deleted_is_left_out() {
    let (core, s) = sourced();
    let db = core.db();

    db.mark_echo(s[0].id).unwrap();
    let source = db.actions(ID).unwrap()[0].source.clone().unwrap();
    assert_eq!((source.segment_ids, source.t0, source.t1), (vec![s[1].id], Some(58.0), Some(62.0)));

    db.delete_segment(s[1].id).unwrap();
    assert_eq!(db.actions(ID).unwrap()[0].source, None, "no sentence left, no source");
    assert_eq!(db.list_actions(&Default::default()).unwrap()[0].source, None);
    assert!(db.decisions(ID).unwrap()[0].source.is_some(), "the decision's own sentence stays");
}

#[test]
fn an_unmigrated_read_only_database_still_lists() {
    use rusqlite_migration::{M, Migrations};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("steno.db");
    {
        let mut conn = rusqlite::Connection::open(&path).unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        // Every migration up to `032_memos.sql`, as the database of an app not restarted yet.
        Migrations::new(crate::db::MIGRATIONS[..31].iter().map(|sql| M::up(sql)).collect()).to_latest(&mut conn).unwrap();
        conn.execute_batch(
            "INSERT INTO meetings (id, title, started_at, status, confidential) VALUES ('m', 'Daily', '2026-11-02T09:30:00+01:00', 'done', 0);
             INSERT INTO decisions (id, meeting_id, text) VALUES (1, 'm', 'Livrer vendredi');
             INSERT INTO actions (id, meeting_id, text) VALUES (1, 'm', 'Publier la note');",
        )
        .unwrap();
    }
    let db = Db::open_read_only(&path).unwrap();
    let decisions = db.list_decisions(None, None).unwrap();
    let actions = db.list_actions(&Default::default()).unwrap();
    assert_eq!((decisions.len(), actions.len()), (1, 1));
    assert_eq!(db.decisions("m").unwrap().len(), 1);
    assert_eq!(db.actions("m").unwrap().len(), 1);
    assert!(decisions[0].source.is_none() && actions[0].source.is_none());
}
