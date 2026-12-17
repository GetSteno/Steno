#![cfg(test)]
//! References between notes and the rest (issue #1092) through `Core`: confidentiality spreads
//! from cited content to citing notes, and only the user makes a note public again. Invented
//! data only.

use super::Core;
use super::memos::MemoInput;
use crate::Db;
use crate::db::NewSegment;
use crate::events::CoreEvent;
use crate::model::*;

const BUDGET: &str = "2026-03-12-1000-point-budget-cygne";
const REFUSED: &str = "cette note cite du contenu confidentiel : « Point budget »";

fn core() -> Core {
    Core::new(Db::open_in_memory().unwrap(), Default::default()).unwrap()
}

fn meeting(core: &Core, id: &str, title: &str) {
    core.db()
        .insert_meeting(&Meeting {
            id: id.into(),
            title: Some(title.into()),
            title_source: Some("user".into()),
            started_at: "2026-03-12T10:00:00+01:00".into(),
            ended_at: None,
            status: "done".into(),
            confidential: false,
            agent_provider: None,
            agent_session_id: None,
            correlation: None,
            call_app: None,
            project_id: None,
        })
        .unwrap();
}

fn say(core: &Core, meeting_id: &str, speaker: &str, text: &str) -> Segment {
    core.db()
        .insert_segment(&NewSegment {
            meeting_id: meeting_id.into(),
            ts: "2026-03-12T10:01:00+01:00".into(),
            t0: Some(60.0),
            t1: Some(64.0),
            channel: "them".into(),
            speaker: speaker.into(),
            text: text.into(),
            private: false,
            is_echo: false,
        })
        .unwrap()
}

fn note(core: &Core, body: &str) -> Memo {
    core.create_memo(MemoInput { title: Some("Note".into()), body: Some(body.into()), ..Default::default() }).unwrap()
}

fn body(core: &Core, id: i64, body: &str) -> Memo {
    core.update_memo(id, MemoInput { body: Some(body.into()), ..Default::default() }).unwrap()
}

fn go_public(core: &Core, id: i64) -> anyhow::Result<Memo> {
    core.update_memo(id, MemoInput { confidential: Some(false), ..Default::default() })
}

fn confidential(core: &Core, id: i64) -> bool {
    core.memo(id).unwrap().confidential
}

fn confidential_project() -> ProjectSettings {
    ProjectSettings { confidential: true, ..Default::default() }
}

#[test]
fn citing_confidential_content_makes_the_note_confidential_at_save() {
    let core = core();
    meeting(&core, BUDGET, "Point budget");
    say(&core, BUDGET, "Inès Garnier", "On gèle les embauches.");
    core.set_confidential(BUDGET, true).unwrap();
    let project = core.create_project("Cygne").unwrap().project.id;
    core.set_project_settings(project, &confidential_project()).unwrap();
    let secret = core.create_memo(MemoInput { title: Some("Salaires".into()), confidential: Some(true), ..Default::default() }).unwrap();

    assert!(note(&core, &format!("Voir [Point budget](steno:meeting/{BUDGET})")).confidential);
    let n = note(&core, "Rien de secret");
    assert!(!n.confidential);
    assert!(body(&core, n.id, &format!("Voir [Cygne](steno:project/{project})")).confidential);
    let n = note(&core, "Rien de secret");
    assert!(body(&core, n.id, &format!("Voir [Salaires](steno:note/{})", secret.id)).confidential);
    // A person is never confidential, even one only heard in a confidential meeting.
    assert!(!note(&core, "Demander à [Inès Garnier](steno:person/ines-garnier)").confidential);
}

#[test]
fn a_meeting_made_confidential_later_marks_its_citers() {
    let core = core();
    meeting(&core, BUDGET, "Point budget");
    let s = say(&core, BUDGET, "Inès Garnier", "On gèle les embauches.");
    let extract = core.create_extract(BUDGET, &[s.id], None, None).unwrap().id;
    core.db()
        .replace_decisions_actions(
            BUDGET,
            &["Geler les embauches".into()],
            &[NewAction { text: "Prévenir Paul Mercier".into(), ..Default::default() }],
        )
        .unwrap();
    let action = core.db().actions(BUDGET).unwrap()[0].id;
    let decision = core.db().decisions(BUDGET).unwrap()[0].id;
    let notes = [
        note(&core, &format!("[Point budget](steno:meeting/{BUDGET})")),
        note(&core, &format!("![Embauches](steno:extract/{extract})")),
        note(&core, &format!("[Prévenir](steno:action/{BUDGET}/{action})")),
        note(&core, &format!("[Geler](steno:decision/{BUDGET}/{decision})")),
    ];
    assert!(notes.iter().all(|n| !n.confidential));

    core.set_confidential(BUDGET, true).unwrap();
    for n in &notes {
        assert!(confidential(&core, n.id), "{}", n.body);
        assert!(core.db().public_memo(n.id).unwrap().is_none(), "{}", n.body);
    }
    // The extract went with the meeting, but the note's reference to it is remembered confidential.
    assert!(core.db().extract(extract).unwrap().is_none());
    let flag: bool = core
        .db()
        .with(|c| c.query_row("SELECT confidential FROM memo_links WHERE memo_id=?1 AND kind='extract'", [notes[1].id], |r| r.get(0)))
        .unwrap();
    assert!(flag);
}

#[test]
fn a_project_made_confidential_marks_its_citers() {
    let core = core();
    let project = core.create_project("Cygne").unwrap().project.id;
    let filed =
        core.create_memo(MemoInput { title: Some("Plan Cygne".into()), project_id: Some(Some(project)), ..Default::default() }).unwrap();
    let cites_project = note(&core, &format!("[Cygne](steno:project/{project})"));
    let cites_note = note(&core, &format!("[Plan Cygne](steno:note/{})", filed.id));
    let unrelated = note(&core, "Rien à voir");
    assert!(!cites_project.confidential && !cites_note.confidential);

    core.set_project_settings(project, &confidential_project()).unwrap();
    assert!(confidential(&core, filed.id));
    assert!(confidential(&core, cites_project.id));
    assert!(confidential(&core, cites_note.id));
    assert!(!confidential(&core, unrelated.id));
}

#[test]
fn confidentiality_spreads_through_notes_and_stops_on_cycles() {
    let core = core();
    let (a, b, c) = (note(&core, "A"), note(&core, "B"), note(&core, "C"));
    body(&core, a.id, &format!("[B](steno:note/{})", b.id));
    body(&core, b.id, &format!("[C](steno:note/{})", c.id));
    body(&core, c.id, &format!("[A](steno:note/{})", a.id));
    assert!(!confidential(&core, a.id) && !confidential(&core, b.id));

    core.update_memo(c.id, MemoInput { confidential: Some(true), ..Default::default() }).unwrap();
    assert!(confidential(&core, a.id));
    assert!(confidential(&core, b.id));
    assert!(confidential(&core, c.id));
}

#[test]
fn a_self_reference_never_blocks_going_public() {
    let core = core();
    let n = note(&core, "Moi");
    body(&core, n.id, &format!("Voir [Moi](steno:note/{})", n.id));
    core.update_memo(n.id, MemoInput { confidential: Some(true), ..Default::default() }).unwrap();
    assert!(!go_public(&core, n.id).unwrap().confidential);
}

#[test]
fn going_public_is_refused_while_a_confidential_reference_is_left() {
    let core = core();
    meeting(&core, BUDGET, "Point budget");
    core.set_confidential(BUDGET, true).unwrap();
    let n = note(&core, &format!("Voir [Point budget](steno:meeting/{BUDGET}) demain"));
    assert!(n.confidential);
    assert_eq!(go_public(&core, n.id).unwrap_err().to_string(), REFUSED);
    // Deleted, the meeting still blocks: it was last seen confidential.
    core.delete_meeting(BUDGET).unwrap();
    assert_eq!(go_public(&core, n.id).unwrap_err().to_string(), REFUSED);
    // Dropping the reference does not make the note public on its own.
    assert!(body(&core, n.id, "Voir demain").confidential);
    assert!(!go_public(&core, n.id).unwrap().confidential);
}

#[test]
fn removing_the_reference_and_going_public_in_one_update() {
    let core = core();
    meeting(&core, BUDGET, "Point budget");
    core.set_confidential(BUDGET, true).unwrap();
    let n = note(&core, &format!("Voir [Point budget](steno:meeting/{BUDGET}) demain"));
    assert!(n.confidential);
    let m =
        core.update_memo(n.id, MemoInput { body: Some("Voir demain".into()), confidential: Some(false), ..Default::default() }).unwrap();
    assert!(!m.confidential);
    assert_eq!(m.body, "Voir demain");
}

#[test]
fn a_target_made_public_again_no_longer_blocks() {
    let core = core();
    meeting(&core, BUDGET, "Point budget");
    let n = note(&core, &format!("Voir [Point budget](steno:meeting/{BUDGET})"));
    core.set_confidential(BUDGET, true).unwrap();
    assert!(confidential(&core, n.id));
    core.set_confidential(BUDGET, false).unwrap();
    // The note stays confidential until the user says otherwise.
    assert!(confidential(&core, n.id));
    assert!(!go_public(&core, n.id).unwrap().confidential);
}

#[test]
fn citing_notes_are_announced() {
    let core = core();
    meeting(&core, BUDGET, "Point budget");
    meeting(&core, "2026-03-13-0930-daily-cygne", "Daily CYGNE");
    note(&core, &format!("Voir [Point budget](steno:meeting/{BUDGET})"));
    let mut rx = core.subscribe();
    let memos_announced = |rx: &mut tokio::sync::broadcast::Receiver<CoreEvent>| {
        let events: Vec<_> = std::iter::from_fn(|| rx.try_recv().ok()).collect();
        events.iter().filter_map(|e| e.to_wire()).any(|(name, _)| name == "steno://memos")
    };
    core.set_confidential("2026-03-13-0930-daily-cygne", true).unwrap();
    assert!(!memos_announced(&mut rx), "no note cites it");
    core.set_confidential(BUDGET, true).unwrap();
    assert!(memos_announced(&mut rx));
}

#[test]
fn refusal_message_is_translated() {
    assert_eq!(crate::i18n_messages::localize("en", REFUSED), "this note cites confidential content: « Point budget »");
}

#[test]
fn the_refusal_names_at_most_five_labels_cut_to_80_characters() {
    let core = core();
    let long = "é".repeat(100);
    let mut text = String::new();
    for (i, label) in [long.as_str(), "B", "C", "B", "D", "E", "F"].into_iter().enumerate() {
        let secret =
            core.create_memo(MemoInput { title: Some(format!("Secret {i}")), confidential: Some(true), ..Default::default() }).unwrap();
        text.push_str(&format!("[{label}](steno:note/{}) ", secret.id));
    }
    let n = note(&core, &text);
    let err = go_public(&core, n.id).unwrap_err().to_string();
    let cut = format!("{}…", "é".repeat(79));
    assert_eq!(err, format!("cette note cite du contenu confidentiel : « {cut} », « B », « C », « D », « E », …"));
}
