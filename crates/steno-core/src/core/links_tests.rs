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
    meeting_on(core, id, title, "2026-03-12T10:00:00+01:00", None);
}

fn meeting_on(core: &Core, id: &str, title: &str, started_at: &str, project_id: Option<i64>) {
    core.db()
        .insert_meeting(&Meeting {
            id: id.into(),
            title: Some(title.into()),
            title_source: Some("user".into()),
            started_at: started_at.into(),
            ended_at: None,
            status: "done".into(),
            confidential: false,
            agent_provider: None,
            agent_session_id: None,
            correlation: None,
            call_app: None,
            project_id,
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

// find_link_targets: the autocomplete's ranked list.

fn find(core: &Core, query: &str, kinds: Option<&[LinkKind]>, project_id: Option<i64>, limit: Option<usize>) -> Vec<LinkTarget> {
    core.find_link_targets(query, kinds, project_id, limit).unwrap()
}

fn titles(targets: &[LinkTarget]) -> Vec<(LinkKind, &str)> {
    targets.iter().map(|t| (t.kind, t.title.as_str())).collect()
}

fn set_updated(core: &Core, id: i64, at: &str) {
    core.db().with(|c| c.execute("UPDATE memos SET updated_at=?2 WHERE id=?1", rusqlite::params![id, at])).unwrap();
}

#[test]
fn ranks_same_project_first_then_recent() {
    let core = core();
    let cygne = core.create_project("Cygne").unwrap().project.id;
    meeting_on(&core, "2026-03-10-1000-point-budget-cygne", "Point budget", "2026-03-10T10:00:00+01:00", Some(cygne));
    meeting_on(&core, "2026-05-04-1000-daily-nova", "Daily Nova", "2026-05-04T10:00:00+02:00", None);
    let n = core.create_memo(MemoInput { title: Some("Plan Cygne".into()), project_id: Some(Some(cygne)), ..Default::default() }).unwrap();
    set_updated(&core, n.id, "2026-04-02T08:00:00Z");

    let kinds = [LinkKind::Note, LinkKind::Meeting];
    let found = find(&core, "", Some(&kinds), Some(cygne), None);
    assert_eq!(titles(&found), [(LinkKind::Note, "Plan Cygne"), (LinkKind::Meeting, "Point budget"), (LinkKind::Meeting, "Daily Nova")]);
    let note = &found[0];
    assert_eq!(note.target, n.id.to_string());
    assert_eq!((note.project_id, note.project.as_deref()), (Some(cygne), Some("Cygne")));
    assert_eq!(note.date.as_deref(), Some("2026-04-02T08:00:00Z"));
    assert_eq!(found[1].date.as_deref(), Some("2026-03-10T10:00:00+01:00"));
    // No project given: only the dates count.
    let found = find(&core, "", Some(&kinds), None, None);
    assert_eq!(titles(&found), [(LinkKind::Meeting, "Daily Nova"), (LinkKind::Note, "Plan Cygne"), (LinkKind::Meeting, "Point budget")]);
    // A project candidate counts as in its own project; a project has no date.
    let found = find(&core, "cygne", None, Some(cygne), None);
    assert_eq!(titles(&found), [(LinkKind::Note, "Plan Cygne"), (LinkKind::Project, "Cygne")]);
    assert_eq!(found[1].date, None);
}

#[test]
fn exact_matches_come_before_typo_matches() {
    let core = core();
    meeting_on(&core, "2026-03-10-1000-budget", "Point budget", "2026-03-10T10:00:00+01:00", None);
    meeting_on(&core, "2026-05-04-1000-budjet", "Budjet des ateliers", "2026-05-04T10:00:00+02:00", None);
    meeting_on(&core, "2026-05-05-1000-daily", "Daily Nova", "2026-05-05T10:00:00+02:00", None);
    let found = find(&core, "budjet", None, None, None);
    // The exact match first, though older; the typo after; the rest left out.
    assert_eq!(titles(&found), [(LinkKind::Meeting, "Budjet des ateliers"), (LinkKind::Meeting, "Point budget")]);
    let found = find(&core, "budget", None, None, None);
    assert_eq!(titles(&found), [(LinkKind::Meeting, "Point budget"), (LinkKind::Meeting, "Budjet des ateliers")]);
}

#[test]
fn every_kind_is_offered_with_its_title() {
    let core = core();
    let cygne = core.create_project("Cygne").unwrap().project.id;
    meeting_on(&core, BUDGET, "Point budget", "2026-03-12T10:00:00+01:00", Some(cygne));
    let s = say(&core, BUDGET, "Inès Garnier", "On gèle les embauches jusqu'en juin.");
    let titled = core.create_extract(BUDGET, &[s.id], None, Some("Le gel")).unwrap().id;
    let untitled = core.create_extract(BUDGET, &[s.id], None, None).unwrap().id;
    core.db()
        .replace_decisions_actions(
            BUDGET,
            &["Geler les embauches".into()],
            &[NewAction { owner: Some("Paul Mercier".into()), text: "Prévenir l'équipe".into(), due: None }],
        )
        .unwrap();
    let action = core.db().actions(BUDGET).unwrap()[0].id;
    let decision = core.db().decisions(BUDGET).unwrap()[0].id;
    let untitled_note = note(&core, "x");
    let text = format!("\n  Voir [Point budget](steno:meeting/{BUDGET}) demain\nsuite");
    core.update_memo(untitled_note.id, MemoInput { title: Some(String::new()), body: Some(text), ..Default::default() }).unwrap();

    let found = find(&core, "", None, None, Some(50));
    let get = |kind: LinkKind, target: &str| {
        found.iter().find(|t| t.kind == kind && t.target == target).unwrap_or_else(|| panic!("{kind:?} {target}"))
    };
    assert_eq!(get(LinkKind::Meeting, BUDGET).title, "Point budget");
    let e = get(LinkKind::Extract, &titled.to_string());
    assert_eq!((e.title.as_str(), e.meeting.as_deref(), e.project_id), ("Le gel", Some("Point budget"), Some(cygne)));
    assert_eq!(e.date.as_deref(), Some("2026-03-12T10:00:00+01:00"));
    assert_eq!(get(LinkKind::Extract, &untitled.to_string()).title, "On gèle les embauches jusqu'en juin.");
    let a = get(LinkKind::Action, &format!("{BUDGET}/{action}"));
    assert_eq!((a.title.as_str(), a.meeting.as_deref(), a.project.as_deref()), ("Prévenir l'équipe", Some("Point budget"), Some("Cygne")));
    assert_eq!(get(LinkKind::Decision, &format!("{BUDGET}/{decision}")).title, "Geler les embauches");
    assert_eq!(get(LinkKind::Project, &cygne.to_string()).title, "Cygne");
    // A note without title: its first line, references read as their labels.
    assert_eq!(get(LinkKind::Note, &untitled_note.id.to_string()).title, "Voir Point budget demain");
    let p = get(LinkKind::Person, "paul mercier");
    assert_eq!(
        (p.title.as_str(), p.date.as_deref(), p.project_id, p.confidential),
        ("Paul Mercier", Some("2026-03-12T10:00:00+01:00"), None, false)
    );
}

#[test]
fn long_titles_are_cut_to_120_characters() {
    let core = core();
    meeting(&core, BUDGET, "Point budget");
    let long = "é".repeat(200);
    let s = say(&core, BUDGET, "Inès Garnier", &long);
    core.create_extract(BUDGET, &[s.id], None, None).unwrap();
    let n = note(&core, &long);
    core.update_memo(n.id, MemoInput { title: Some(String::new()), ..Default::default() }).unwrap();
    let cut = format!("{}…", "é".repeat(119));
    for kind in [LinkKind::Note, LinkKind::Extract] {
        let found = find(&core, "", Some(&[kind]), None, None);
        assert_eq!(found[0].title, cut, "{kind:?}");
    }
}

#[test]
fn kinds_filter_and_limit() {
    let core = core();
    meeting(&core, BUDGET, "Point budget");
    core.db()
        .replace_decisions_actions(BUDGET, &[], &[NewAction { owner: Some("Inès Garnier".into()), text: "Relire".into(), due: None }])
        .unwrap();
    for i in 0..60 {
        note(&core, &format!("Note {i}"));
    }
    let people = find(&core, "", Some(&[LinkKind::Person]), None, None);
    assert_eq!(titles(&people), [(LinkKind::Person, "Inès Garnier")]);
    assert_eq!(find(&core, "", None, None, Some(1)).len(), 1);
    assert_eq!(find(&core, "", None, None, Some(0)).len(), 1);
    assert_eq!(find(&core, "", None, None, None).len(), 20);
    assert_eq!(find(&core, "", None, None, Some(500)).len(), 50);
    assert!(find(&core, "", Some(&[]), None, None).is_empty());
}

#[test]
fn confidential_targets_are_offered_with_their_flag() {
    let core = core();
    meeting(&core, BUDGET, "Point budget");
    core.set_confidential(BUDGET, true).unwrap();
    let found = find(&core, "budget", None, None, None);
    assert_eq!(titles(&found), [(LinkKind::Meeting, "Point budget")]);
    assert!(found[0].confidential);
}

#[test]
fn people_follow_merges() {
    let core = core();
    meeting_on(&core, "2026-03-10-1000-a", "Atelier", "2026-03-10T10:00:00+01:00", None);
    meeting_on(&core, "2026-03-12-1000-b", "Revue", "2026-03-12T10:00:00+01:00", None);
    let guest = |name: &str| crate::planning::Participant { name: name.into(), email: None, source: "calendar".into() };
    core.db().set_participants("2026-03-10-1000-a", &[guest("Inès Garnier")]).unwrap();
    core.db().set_participants("2026-03-12-1000-b", &[guest("Ines G."), guest("Paul Mercier")]).unwrap();
    core.merge_people("ines garnier", "ines g").unwrap();

    let people = find(&core, "", Some(&[LinkKind::Person]), None, None);
    assert_eq!(
        people.iter().map(|p| (p.title.as_str(), p.target.as_str())).collect::<Vec<_>>(),
        [("Inès Garnier", "ines garnier"), ("Paul Mercier", "paul mercier")]
    );
    // The last meeting of any spelling.
    assert_eq!(people[0].date.as_deref(), Some("2026-03-12T10:00:00+01:00"));
    // Found by a merged spelling too.
    let found = find(&core, "ines g", Some(&[LinkKind::Person]), None, None);
    assert_eq!(found.iter().map(|p| p.target.as_str()).collect::<Vec<_>>(), ["ines garnier"]);
}

#[test]
fn a_query_over_200_characters_is_refused() {
    let core = core();
    assert!(core.find_link_targets(&"a".repeat(200), None, None, None).is_ok());
    let err = core.find_link_targets(&"a".repeat(201), None, None, None).unwrap_err();
    assert_eq!(err.to_string(), "query trop long (plus de 200 caractères)");
    assert_eq!(crate::i18n_messages::localize("en", &err.to_string()), "query too long (over 200 characters)");
}

fn resolve(core: &Core, links: &[(LinkKind, &str)]) -> Vec<ResolvedLink> {
    let links: Vec<LinkRef> = links.iter().map(|(kind, target)| LinkRef { kind: *kind, target: target.to_string() }).collect();
    core.resolve_links(&links).unwrap()
}

#[test]
fn resolves_each_kind_with_its_current_title() {
    let core = core();
    meeting(&core, BUDGET, "Point budget");
    let s = say(&core, BUDGET, "Inès Garnier", "On gèle les embauches.");
    let extract = core.create_extract(BUDGET, &[s.id], None, None).unwrap().id.to_string();
    core.db()
        .replace_decisions_actions(
            BUDGET,
            &["Geler les embauches".into()],
            &[NewAction { text: "Prévenir Paul Mercier".into(), ..Default::default() }],
        )
        .unwrap();
    let action = format!("{BUDGET}/{}", core.db().actions(BUDGET).unwrap()[0].id);
    let decision = format!("{BUDGET}/{}", core.db().decisions(BUDGET).unwrap()[0].id);
    let project = core.create_project("Cygne").unwrap().project.id.to_string();
    let memo = note(&core, "Texte");
    let memo_id = memo.id.to_string();
    core.update_memo(memo.id, MemoInput { title: Some("Budget revu".into()), ..Default::default() }).unwrap();

    let links = [
        (LinkKind::Note, memo_id.as_str()),
        (LinkKind::Meeting, BUDGET),
        (LinkKind::Extract, extract.as_str()),
        (LinkKind::Project, project.as_str()),
        (LinkKind::Action, action.as_str()),
        (LinkKind::Decision, decision.as_str()),
    ];
    let got = resolve(&core, &links);
    assert_eq!(got.len(), 6);
    for (r, (kind, target)) in got.iter().zip(links) {
        assert_eq!((r.kind, r.target.as_str(), r.status, r.confidential), (kind, target, LinkStatus::Found, false));
    }
    let titles: Vec<_> = got.iter().map(|r| r.title.as_deref()).collect();
    assert_eq!(
        titles,
        [
            Some("Budget revu"),
            Some("Point budget"),
            Some("On gèle les embauches."),
            Some("Cygne"),
            Some("Prévenir Paul Mercier"),
            Some("Geler les embauches")
        ]
    );
    assert_eq!(got[1].meeting_id.as_deref(), Some(BUDGET));
    assert_eq!(got[2].meeting_id.as_deref(), Some(BUDGET));
    assert_eq!(got[2].segment_id, Some(s.id));
    assert_eq!(got[3].meeting_id, None);
    assert_eq!(got[4].meeting_id.as_deref(), Some(BUDGET));
    assert_eq!(got[5].meeting_id.as_deref(), Some(BUDGET));
    assert_eq!(got[1].date.as_deref(), Some("2026-03-12T10:00:00+01:00"));
    assert_eq!(got[3].date, None);
}

#[test]
fn a_deleted_target_is_deleted_and_keeps_its_last_seen_flag() {
    let core = core();
    meeting(&core, BUDGET, "Point budget");
    core.set_confidential(BUDGET, true).unwrap();
    let n = note(&core, &format!("[Point budget](steno:meeting/{BUDGET})"));
    assert!(n.confidential);
    core.delete_meeting(BUDGET).unwrap();
    let got = resolve(&core, &[(LinkKind::Meeting, BUDGET), (LinkKind::Note, "4242")]);
    assert_eq!((got[0].status, got[0].title.as_deref(), got[0].confidential), (LinkStatus::Deleted, None, true));
    assert_eq!((got[1].status, got[1].confidential), (LinkStatus::Deleted, false));
}

#[test]
fn an_action_recreated_by_a_new_summary_falls_back_to_its_meeting() {
    let core = core();
    meeting(&core, BUDGET, "Point budget");
    core.db().replace_decisions_actions(BUDGET, &[], &[NewAction { text: "Prévenir Paul Mercier".into(), ..Default::default() }]).unwrap();
    let id = core.db().actions(BUDGET).unwrap()[0].id;
    let target = format!("{BUDGET}/{id}");
    core.db().with(|c| c.execute("DELETE FROM actions WHERE id=?1", [id])).unwrap();
    let got = resolve(&core, &[(LinkKind::Action, &target)]);
    assert_eq!(got[0].status, LinkStatus::NotInReport);
    assert_eq!((got[0].meeting_id.as_deref(), got[0].title.as_deref()), (Some(BUDGET), None));
    core.delete_meeting(BUDGET).unwrap();
    let got = resolve(&core, &[(LinkKind::Action, &target)]);
    assert_eq!((got[0].status, got[0].meeting_id.as_deref()), (LinkStatus::Deleted, None));
}

#[test]
fn a_person_follows_merges_and_separation() {
    let core = core();
    meeting_on(&core, "2026-03-10-1000-a", "Atelier", "2026-03-10T10:00:00+01:00", None);
    meeting_on(&core, "2026-03-12-1000-b", "Revue", "2026-03-12T10:00:00+01:00", None);
    let guest = |name: &str| crate::planning::Participant { name: name.into(), email: None, source: "calendar".into() };
    core.db().set_participants("2026-03-10-1000-a", &[guest("Inès Garnier")]).unwrap();
    core.db().set_participants("2026-03-12-1000-b", &[guest("Ines G.")]).unwrap();
    core.merge_people("ines garnier", "ines g").unwrap();

    let got = resolve(&core, &[(LinkKind::Person, "ines g"), (LinkKind::Person, "personne inconnue")]);
    assert_eq!(
        (got[0].status, got[0].title.as_deref(), got[0].person_key.as_deref()),
        (LinkStatus::Found, Some("Inès Garnier"), Some("ines garnier"))
    );
    assert_eq!(got[0].date.as_deref(), Some("2026-03-12T10:00:00+01:00"));
    assert!(!got[0].confidential);
    assert_eq!((got[1].status, got[1].person_key.as_deref()), (LinkStatus::Deleted, None));

    assert!(core.separate_person("ines g").unwrap());
    let got = resolve(&core, &[(LinkKind::Person, "ines g")]);
    assert_eq!((got[0].title.as_deref(), got[0].person_key.as_deref()), (Some("Ines G."), Some("ines g")));
}

#[test]
fn an_accented_person_key_round_trips() {
    let core = core();
    meeting(&core, BUDGET, "Point budget");
    core.db()
        .set_participants(BUDGET, &[crate::planning::Participant { name: "Inès Garnier".into(), email: None, source: "calendar".into() }])
        .unwrap();
    let link = LinkRef { kind: LinkKind::Person, target: "inès garnier".into() };
    let parsed = crate::inbound::links::parse_address(&crate::inbound::links::address(&link)).unwrap();
    let got = core.resolve_links(&[parsed]).unwrap();
    assert_eq!((got[0].status, got[0].title.as_deref()), (LinkStatus::Found, Some("Inès Garnier")));
}

#[test]
fn more_than_500_links_are_refused_and_bad_targets_are_deleted() {
    let core = core();
    let link = LinkRef { kind: LinkKind::Meeting, target: "m".into() };
    assert!(core.resolve_links(&vec![link.clone(); 500]).is_ok());
    let err = core.resolve_links(&vec![link; 501]).unwrap_err();
    assert_eq!(err.to_string(), "trop de références à la fois (500 au plus)");
    assert_eq!(crate::i18n_messages::localize("en", &err.to_string()), "too many references at once (500 at most)");
    let got = core.resolve_links(&[LinkRef { kind: LinkKind::Note, target: "abc".into() }]).unwrap();
    assert_eq!((got[0].status, got[0].title.as_deref(), got[0].confidential), (LinkStatus::Deleted, None, false));
}

// Confidentiality paths the review asked to pin.

/// Two confidential notes citing each other: each refusal names the other (neither can go public
/// first; the user drops one reference, then goes public).
#[test]
fn two_confidential_notes_citing_each_other_name_each_other() {
    let core = core();
    let (a, b) = (note(&core, "A"), note(&core, "B"));
    body(&core, a.id, &format!("Voir [Plan B](steno:note/{})", b.id));
    body(&core, b.id, &format!("Voir [Plan A](steno:note/{})", a.id));
    core.update_memo(a.id, MemoInput { confidential: Some(true), ..Default::default() }).unwrap();
    assert!(confidential(&core, a.id) && confidential(&core, b.id));
    assert_eq!(go_public(&core, a.id).unwrap_err().to_string(), "cette note cite du contenu confidentiel : « Plan B »");
    assert_eq!(go_public(&core, b.id).unwrap_err().to_string(), "cette note cite du contenu confidentiel : « Plan A »");
}

/// `resolve_links` gives the current flag of each found kind, never a person's, and for an action
/// a new summary replaced, its meeting's flag or the last one seen.
#[test]
fn resolve_links_reports_the_confidential_flag_of_each_kind() {
    let core = core();
    meeting(&core, BUDGET, "Point budget");
    let s = say(&core, BUDGET, "Inès Garnier", "On gèle les embauches.");
    core.db()
        .replace_decisions_actions(
            BUDGET,
            &["Geler les embauches".into()],
            &[NewAction { text: "Prévenir Paul Mercier".into(), ..Default::default() }],
        )
        .unwrap();
    let action = format!("{BUDGET}/{}", core.db().actions(BUDGET).unwrap()[0].id);
    let decision = format!("{BUDGET}/{}", core.db().decisions(BUDGET).unwrap()[0].id);
    let extract = core.create_extract(BUDGET, &[s.id], None, None).unwrap().id.to_string();
    // The core deletes a meeting's extracts when it becomes confidential: flipped behind its back,
    // so that a found extract of a confidential meeting is checked too.
    core.db().with(|c| c.execute("UPDATE meetings SET confidential=1 WHERE id=?1", [BUDGET])).unwrap();
    let project = core.create_project("Cygne").unwrap().project.id;
    core.set_project_settings(project, &confidential_project()).unwrap();
    let project = project.to_string();
    let secret = core.create_memo(MemoInput { title: Some("Salaires".into()), confidential: Some(true), ..Default::default() }).unwrap();
    let secret = secret.id.to_string();
    core.db()
        .set_participants(BUDGET, &[crate::planning::Participant { name: "Inès Garnier".into(), email: None, source: "calendar".into() }])
        .unwrap();

    let found = [
        (LinkKind::Note, secret.as_str()),
        (LinkKind::Meeting, BUDGET),
        (LinkKind::Project, project.as_str()),
        (LinkKind::Extract, extract.as_str()),
        (LinkKind::Action, action.as_str()),
        (LinkKind::Decision, decision.as_str()),
    ];
    for r in resolve(&core, &found) {
        assert_eq!((r.status, r.confidential), (LinkStatus::Found, true), "{:?}", r.kind);
    }
    // A person heard only in a confidential meeting is not confidential.
    let person = &resolve(&core, &[(LinkKind::Person, "inès garnier")])[0];
    assert_eq!((person.status, person.confidential), (LinkStatus::Found, false));

    // Not in the report: the meeting's flag of now, or the last one seen by a citing note.
    let open = "2026-03-13-0930-daily-cygne";
    meeting(&core, open, "Daily CYGNE");
    core.db().replace_decisions_actions(open, &[], &[NewAction { text: "Réserver la salle".into(), ..Default::default() }]).unwrap();
    let replaced = format!("{open}/{}", core.db().actions(open).unwrap()[0].id);
    let gone_secret = core.db().actions(BUDGET).unwrap()[0].id;
    core.db().with(|c| c.execute("DELETE FROM actions WHERE id=?1", [gone_secret])).unwrap();
    let got = resolve(&core, &[(LinkKind::Action, action.as_str()), (LinkKind::Action, replaced.as_str())]);
    assert_eq!((got[0].status, got[0].confidential), (LinkStatus::NotInReport, true), "confidential meeting");
    core.db().with(|c| c.execute("DELETE FROM actions WHERE meeting_id=?1", [open])).unwrap();
    let got = resolve(&core, &[(LinkKind::Action, replaced.as_str())]);
    assert_eq!((got[0].status, got[0].confidential), (LinkStatus::NotInReport, false), "public meeting, never cited");
    // Cited while its meeting was confidential, then the meeting made public again: last seen.
    core.db().replace_decisions_actions(open, &[], &[NewAction { text: "Réserver la salle".into(), ..Default::default() }]).unwrap();
    let cited = format!("{open}/{}", core.db().actions(open).unwrap()[0].id);
    core.set_confidential(open, true).unwrap();
    assert!(note(&core, &format!("[Salle](steno:action/{cited})")).confidential);
    core.db().with(|c| c.execute("DELETE FROM actions WHERE meeting_id=?1", [open])).unwrap();
    core.set_confidential(open, false).unwrap();
    let got = resolve(&core, &[(LinkKind::Action, cited.as_str())]);
    assert_eq!((got[0].status, got[0].confidential), (LinkStatus::NotInReport, true), "public meeting, last seen confidential");
}

/// Moving a note into a confidential project makes its citers confidential; so does merging its
/// public project into a confidential one.
#[test]
fn moving_or_merging_into_a_confidential_project_marks_the_citers() {
    let core = core();
    let secret = core.create_project("Cygne").unwrap().project.id;
    core.set_project_settings(secret, &confidential_project()).unwrap();
    let moved = note(&core, "Plan");
    let citer = note(&core, &format!("[Plan](steno:note/{})", moved.id));
    assert!(!citer.confidential);
    core.update_memo(moved.id, MemoInput { project_id: Some(Some(secret)), ..Default::default() }).unwrap();
    assert!(confidential(&core, moved.id));
    assert!(confidential(&core, citer.id));

    let open = core.create_project("Hublot").unwrap().project.id;
    let filed =
        core.create_memo(MemoInput { title: Some("Plan Hublot".into()), project_id: Some(Some(open)), ..Default::default() }).unwrap();
    let citer = note(&core, &format!("[Plan Hublot](steno:note/{})", filed.id));
    assert!(!citer.confidential);
    core.merge_projects(open, secret).unwrap();
    assert!(confidential(&core, filed.id));
    assert!(confidential(&core, citer.id));
}

/// A reference with an empty label is named by its target's title in the refusal, else left to
/// the final `…`; never by its address.
#[test]
fn the_refusal_names_an_empty_label_by_its_title_never_its_address() {
    let core = core();
    meeting(&core, BUDGET, "Point budget");
    core.set_confidential(BUDGET, true).unwrap();
    let n = note(&core, &format!("Voir [](steno:meeting/{BUDGET}) et [ ](steno:meeting/{BUDGET})"));
    assert_eq!(go_public(&core, n.id).unwrap_err().to_string(), REFUSED);
    // Deleted, the meeting has no title left: only the `…` says something more is cited.
    core.delete_meeting(BUDGET).unwrap();
    let err = go_public(&core, n.id).unwrap_err().to_string();
    assert_eq!(err, "cette note cite du contenu confidentiel : …");
    assert!(!err.contains("steno:") && !err.contains(BUDGET));
    let secret = core.create_memo(MemoInput { title: Some("Salaires".into()), confidential: Some(true), ..Default::default() }).unwrap();
    body(&core, n.id, &format!("[Salaires](steno:note/{}) [](steno:meeting/{BUDGET})", secret.id));
    assert_eq!(go_public(&core, n.id).unwrap_err().to_string(), "cette note cite du contenu confidentiel : « Salaires », …");
}
