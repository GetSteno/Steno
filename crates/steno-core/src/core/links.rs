//! References in notes (issue #1092), read side: what the `[[` / `@` autocomplete offers
//! (`find_link_targets`). Reads only; confidential targets are offered too, with their flag (the
//! note citing one becomes confidential, `db::links::spread`).

use super::Core;
use super::link_match::LinkQuery;
use crate::db::Candidate;
use crate::inbound::links::checked_link;
use crate::model::{LinkKind, LinkRef, LinkStatus, LinkTarget, ResolvedLink};
use crate::text::{normalize, truncate};
use anyhow::Result;
use std::cmp::{Ordering, Reverse};
use std::collections::HashMap;

/// Characters of a query.
const MAX_QUERY_CHARS: usize = 200;
/// Targets given when the caller does not say.
const DEFAULT_LIMIT: usize = 20;
/// Most targets given.
const MAX_LIMIT: usize = 50;
/// Most recent candidates read per kind.
const MAX_CANDIDATES_PER_KIND: usize = 5_000;
/// Most note candidates read: the notes are filtered and ranked by the database
/// (`db::links`), so the best 200 are enough to give the 50 best.
pub(crate) const NOTE_CANDIDATES: usize = 200;
/// Characters of a note's title (and of an extract's first sentence, `db::links`).
pub(crate) const MAX_TITLE_CHARS: usize = 120;

/// A candidate that matched, with what ranks it.
struct Hit {
    /// Not in the project asked for (so `false` comes first), then the typos.
    first: (bool, u8),
    date: Option<jiff::Timestamp>,
    /// The normalized title.
    key: String,
    title: String,
    candidate: Candidate,
}

impl Hit {
    /// Same project first, exact matches before typos, most recent first (no date last), then by
    /// normalized title; the kind and the target make the order total.
    fn cmp(&self, other: &Hit) -> Ordering {
        (self.first, Reverse(self.date), &self.key, self.candidate.kind.as_str(), &self.candidate.target).cmp(&(
            other.first,
            Reverse(other.date),
            &other.key,
            other.candidate.kind.as_str(),
            &other.candidate.target,
        ))
    }
}

impl Core {
    /// What a note can cite whose title matches `query` (every word the start of a word of the
    /// title, one typo tolerated: `link_match`), ranked: the project `project_id` first, then exact
    /// matches, then the most recent. `kinds` defaults to every kind; `limit` to 20, within 1..=50.
    /// A person is found by their name or any spelling merged into them, and is never
    /// confidential.
    ///
    /// # Errors
    ///
    /// Refused when `query` has more than 200 characters.
    pub fn find_link_targets(
        &self,
        query: &str,
        kinds: Option<&[LinkKind]>,
        project_id: Option<i64>,
        limit: Option<usize>,
    ) -> Result<Vec<LinkTarget>> {
        let typed = crate::inbound::text::checked_line("query", query, MAX_QUERY_CHARS)?;
        let query = LinkQuery::new(&typed);
        let kinds: Vec<LinkKind> = LinkKind::ALL.into_iter().filter(|k| kinds.is_none_or(|ks| ks.contains(k))).collect();
        let limit = limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
        let lang = self.inner.lang();
        let db = &self.inner.db;

        let in_project = |c: &Candidate| {
            project_id.is_some_and(|p| c.project_id == Some(p) || (c.kind == LinkKind::Project && c.target == p.to_string()))
        };
        let mut hits: Vec<Hit> = Vec::new();
        for c in db.link_candidates(&kinds, MAX_CANDIDATES_PER_KIND, &typed, project_id)? {
            let title = match c.kind {
                LinkKind::Note => {
                    // Neither a title nor any text: « Note du <date> ».
                    let title =
                        c.title.clone().unwrap_or_else(|| crate::export::dated_note_title(c.created_at.as_deref().unwrap_or(""), lang));
                    truncate(&title, MAX_TITLE_CHARS)
                }
                LinkKind::Meeting => crate::report::meeting_title_of(c.title.as_deref(), lang),
                LinkKind::Extract => c.title.clone().unwrap_or_else(|| crate::i18n::tr(lang, "Extrait", "Extract")),
                _ => c.title.clone().unwrap_or_default(),
            };
            let key = normalize(&title);
            // A note was matched by the database, on its stored title key.
            let typos = if c.kind == LinkKind::Note { c.score } else { query.score(&key) };
            let Some(typos) = typos else { continue };
            hits.push(Hit { first: (!in_project(&c), typos), date: timestamp(c.date.as_deref()), key, title, candidate: c });
        }
        if kinds.contains(&LinkKind::Person) {
            hits.extend(self.people_hits(&query, project_id.is_some())?);
        }

        hits.sort_unstable_by(Hit::cmp);
        hits.truncate(limit);
        let names = if hits.iter().any(|h| h.candidate.project_id.is_some()) { db.project_names()? } else { Default::default() };
        Ok(hits
            .into_iter()
            .map(|h| {
                let c = h.candidate;
                let meeting = matches!(c.kind, LinkKind::Extract | LinkKind::Action | LinkKind::Decision)
                    .then(|| crate::report::meeting_title_of(c.meeting.as_deref(), lang));
                LinkTarget {
                    kind: c.kind,
                    target: c.target,
                    title: h.title,
                    date: c.date,
                    meeting,
                    project_id: c.project_id,
                    project: c.project_id.and_then(|p| names.get(&p).cloned()),
                    confidential: c.confidential,
                }
            })
            .collect())
    }

    /// The people whose name or one of whose spellings matches `query`, as hits (`out_of_project`:
    /// a project was asked for, which a person is never in).
    fn people_hits(&self, query: &LinkQuery, out_of_project: bool) -> Result<Vec<Hit>> {
        let people = self.people()?;
        let mut matched: Vec<(String, String, String, String, u8)> = Vec::new();
        for (root, found) in people.all() {
            let name = found.name(root);
            let key = normalize(&name);
            let Some(typos) = std::iter::once(key.as_str()).chain(found.forms.keys().copied()).filter_map(|k| query.score(k)).min() else {
                continue;
            };
            // `all` only gives people seen in a meeting: the most recent one comes first.
            let last = found.meetings.first().map(|(m, _)| m.to_string()).unwrap_or_default();
            matched.push((root.to_string(), name, key, last, typos));
        }
        let ids: Vec<String> = matched.iter().map(|(_, _, _, last, _)| last.clone()).collect();
        let started: HashMap<String, String> = self.inner.db.meetings_by_ids(&ids)?.into_iter().map(|m| (m.id, m.started_at)).collect();
        Ok(matched
            .into_iter()
            .map(|(root, name, key, last, typos)| {
                let date = started.get(&last).cloned();
                Hit {
                    first: (out_of_project, typos),
                    date: timestamp(date.as_deref()),
                    key,
                    title: name,
                    candidate: Candidate {
                        kind: LinkKind::Person,
                        target: root,
                        title: None,
                        date,
                        meeting: None,
                        project_id: None,
                        confidential: false,
                        created_at: None,
                        score: None,
                    },
                }
            })
            .collect())
    }
}

/// Most references `resolve_links` takes at once.
const MAX_RESOLVED: usize = 500; // also written in the error message

impl Core {
    /// What each chip shows: the current title of every reference, in the order given. A target
    /// that is gone is `deleted` (it keeps the last confidentiality seen), an action or a decision
    /// a new summary replaced is `not_in_report` with its meeting, a person follows the merges. A
    /// reference that is not a valid one is `deleted`, never an error.
    ///
    /// # Errors
    ///
    /// Refused for more than 500 references.
    pub fn resolve_links(&self, links: &[LinkRef]) -> Result<Vec<ResolvedLink>> {
        if links.len() > MAX_RESOLVED {
            anyhow::bail!("trop de références à la fois (500 au plus)");
        }
        let lang = self.inner.lang();
        let db = &self.inner.db;
        let valid: Vec<LinkRef> = links.iter().filter(|r| checked_link(r)).cloned().collect();
        let mut found = db.lookup_links(&valid)?.into_iter();

        let mut resolved: Vec<ResolvedLink> = Vec::with_capacity(links.len());
        for r in links {
            let deleted = || ResolvedLink {
                kind: r.kind,
                target: r.target.clone(),
                status: LinkStatus::Deleted,
                title: None,
                date: None,
                meeting_id: None,
                segment_id: None,
                person_key: None,
                confidential: false,
            };
            resolved.push(if checked_link(r) { found.next().unwrap_or_else(deleted) } else { deleted() });
        }
        self.fill_people(&mut resolved)?;

        // The fallbacks of what has no title of its own, read in one query each.
        let untitled = |kind| resolved.iter().filter(move |l| l.kind == kind && l.status == LinkStatus::Found && l.title.is_none());
        let notes: Vec<i64> = untitled(LinkKind::Note).filter_map(|l| l.target.parse().ok()).collect();
        let sentences: Vec<i64> = untitled(LinkKind::Extract).filter_map(|l| l.segment_id).collect();
        let created = if notes.is_empty() { Default::default() } else { db.memo_created_ats(&notes)? };
        let texts = if sentences.is_empty() { Default::default() } else { db.sentence_texts(&sentences)? };
        for l in resolved.iter_mut().filter(|l| l.status == LinkStatus::Found) {
            match l.kind {
                LinkKind::Note => {
                    let title = l.title.take().unwrap_or_else(|| {
                        let at = l.target.parse().ok().and_then(|id: i64| created.get(&id));
                        crate::export::dated_note_title(at.map_or("", String::as_str), lang)
                    });
                    l.title = Some(truncate(&title, MAX_TITLE_CHARS));
                }
                LinkKind::Meeting => l.title = Some(crate::report::meeting_title_of(l.title.as_deref(), lang)),
                LinkKind::Extract if l.title.is_none() => {
                    let first = l.segment_id.and_then(|s| texts.get(&s)).map(|t| truncate(t, MAX_TITLE_CHARS)).filter(|t| !t.is_empty());
                    l.title = Some(first.unwrap_or_else(|| crate::i18n::tr(lang, "Extrait", "Extract")));
                }
                _ => {}
            }
        }
        Ok(resolved)
    }

    /// Gives the valid people among `links` their name, key and last meeting (the database does
    /// not know them: they come from the names the meetings hold, merges applied).
    fn fill_people(&self, links: &mut [ResolvedLink]) -> Result<()> {
        let is_person = |l: &ResolvedLink| l.kind == LinkKind::Person && checked_link(&LinkRef { kind: l.kind, target: l.target.clone() });
        if !links.iter().any(is_person) {
            return Ok(());
        }
        let people = self.people()?;
        let mut seen: Vec<(usize, String, String, String)> = Vec::new();
        for (i, l) in links.iter().enumerate().filter(|(_, l)| is_person(l)) {
            if let Some((root, found)) = people.locate(&l.target) {
                let meeting = found.meetings.first().map(|(m, _)| m.to_string()).unwrap_or_default();
                seen.push((i, found.name(&root), root, meeting));
            }
        }
        let ids: Vec<String> = seen.iter().map(|(_, _, _, m)| m.clone()).collect();
        let started: HashMap<String, String> = self.inner.db.meetings_by_ids(&ids)?.into_iter().map(|m| (m.id, m.started_at)).collect();
        for (i, name, root, meeting) in seen {
            let l = &mut links[i];
            l.status = LinkStatus::Found;
            l.title = Some(name);
            l.person_key = Some(root);
            l.date = started.get(&meeting).cloned();
        }
        Ok(())
    }
}

/// The instant of an RFC 3339 date, to compare dates written with different offsets.
fn timestamp(date: Option<&str>) -> Option<jiff::Timestamp> {
    date.and_then(steno_protocol::parse_rfc3339).map(|d| d.timestamp())
}
