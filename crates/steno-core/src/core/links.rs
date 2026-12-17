//! References in notes (issue #1092), read side: what the `[[` / `@` autocomplete offers
//! (`find_link_targets`). Reads only; confidential targets are offered too, with their flag (the
//! note citing one becomes confidential, `db::links::spread`).

use super::Core;
use super::link_match::LinkQuery;
use crate::db::Candidate;
use crate::model::{LinkKind, LinkTarget};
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
/// Characters of a note's title (and of an extract's first sentence, `db::links`).
const MAX_TITLE_CHARS: usize = 120;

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
        let query = LinkQuery::new(&crate::inbound::text::checked_line("query", query, MAX_QUERY_CHARS)?);
        let kinds: Vec<LinkKind> = LinkKind::ALL.into_iter().filter(|k| kinds.is_none_or(|ks| ks.contains(k))).collect();
        let limit = limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT);
        let lang = self.inner.lang();
        let db = &self.inner.db;

        let in_project = |c: &Candidate| {
            project_id.is_some_and(|p| c.project_id == Some(p) || (c.kind == LinkKind::Project && c.target == p.to_string()))
        };
        let mut hits: Vec<Hit> = Vec::new();
        for c in db.link_candidates(&kinds, MAX_CANDIDATES_PER_KIND)? {
            let title = match c.kind {
                LinkKind::Note => {
                    let title = match &c.title {
                        Some(t) => t.clone(),
                        // Neither a title nor any text: « Note du <date> ».
                        None => match c.target.parse().ok().map(|id| db.memo(id)).transpose()?.flatten() {
                            Some(m) => crate::export::memo_title(&m, lang),
                            None => continue,
                        },
                    };
                    truncate(&title, MAX_TITLE_CHARS)
                }
                LinkKind::Meeting => crate::report::meeting_title_of(c.title.as_deref(), lang),
                LinkKind::Extract => c.title.clone().unwrap_or_else(|| crate::i18n::tr(lang, "Extrait", "Extract")),
                _ => c.title.clone().unwrap_or_default(),
            };
            let key = normalize(&title);
            let Some(typos) = query.score(&key) else { continue };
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
                    },
                }
            })
            .collect())
    }
}

/// The instant of an RFC 3339 date, to compare dates written with different offsets.
fn timestamp(date: Option<&str>) -> Option<jiff::Timestamp> {
    date.and_then(steno_protocol::parse_rfc3339).map(|d| d.timestamp())
}
