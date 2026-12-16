//! Notes outside meetings ("memos", issue #1081): typed by the user, filed in a project or not,
//! tagged, confidential or not. Every write goes through here and tells the lists with
//! `steno://memos`. Nothing here calls an agent.

use super::Core;
use crate::db::memos::{MemoChange, NewMemo};
use crate::events::CoreEvent;
use crate::inbound;
use crate::inbound::text::{Max, checked_block, checked_line};
use crate::model::{Memo, MemoFilter};
use anyhow::{Result, anyhow, bail};

/// Characters of a memo's title.
const MAX_TITLE_CHARS: usize = 500;
/// Bytes of a memo's body (1 MiB).
const MAX_BODY_BYTES: usize = 1_048_576;

/// What a memo is made of, as the user gives it. An absent field is left as it is when updating,
/// and is empty / not filed / not confidential when creating.
#[derive(Debug, Clone, Default)]
pub struct MemoInput {
    pub title: Option<String>,
    pub body: Option<String>,
    /// `Some(None)`: no project.
    pub project_id: Option<Option<i64>>,
    pub confidential: Option<bool>,
}

fn checked_title(title: &str) -> Result<String> {
    checked_line("titre de la note", title, MAX_TITLE_CHARS)
}

fn checked_body(body: &str) -> Result<String> {
    checked_block("texte de la note", body, Max::Bytes(MAX_BODY_BYTES))
}

impl Core {
    /// Writes a new note (source `typed`). A note in a confidential project is confidential.
    ///
    /// # Errors
    ///
    /// Refused when the title and the body are both empty once trimmed (« la note est vide »: a
    /// "New note" left without typing leaves nothing behind), a title of more than 500 characters,
    /// a body of more than 1 MiB, and an unknown or archived project.
    pub fn create_memo(&self, input: MemoInput) -> Result<Memo> {
        let title = checked_title(input.title.as_deref().unwrap_or_default())?;
        let body = checked_body(input.body.as_deref().unwrap_or_default())?;
        if title.is_empty() && body.trim().is_empty() {
            bail!("la note est vide");
        }
        let memo = self.inner.db.insert_memo(&NewMemo {
            title: &title,
            body: &body,
            project_id: input.project_id.flatten(),
            confidential: input.confidential.unwrap_or(false),
            source: "typed",
        })?;
        self.inner.emit(CoreEvent::Memos);
        Ok(memo)
    }

    /// Changes a note, all or nothing; a field left out stays as it is. Tells the lists only when
    /// something changed.
    ///
    /// # Errors
    ///
    /// Refused as for [`Core::create_memo`] (a note may be emptied), for an unknown note, and
    /// when a note of a confidential project is made public.
    pub fn update_memo(&self, id: i64, input: MemoInput) -> Result<Memo> {
        let title = input.title.as_deref().map(checked_title).transpose()?;
        let body = input.body.as_deref().map(checked_body).transpose()?;
        let change =
            MemoChange { title: title.as_deref(), body: body.as_deref(), project_id: input.project_id, confidential: input.confidential };
        let (memo, changed) = self.inner.db.update_memo(id, &change)?;
        if changed {
            self.inner.emit(CoreEvent::Memos);
        }
        Ok(memo)
    }

    /// Deletes a note and its tags.
    ///
    /// # Errors
    ///
    /// Refused for an unknown note.
    pub fn delete_memo(&self, id: i64) -> Result<()> {
        if !self.inner.db.delete_memo(id)? {
            bail!("note introuvable");
        }
        self.inner.emit(CoreEvent::Memos);
        Ok(())
    }

    /// Gives the note exactly these tags, as typed (rules of [`Core::set_meeting_tags`]), and
    /// returns them as saved.
    ///
    /// # Errors
    ///
    /// Refused for an unknown note, a tag of more than 40 characters and more than 30 tags.
    pub fn set_memo_tags(&self, id: i64, tags: &[String]) -> Result<Vec<String>> {
        let tags = inbound::tags::checked_memo(tags)?;
        let saved = self.inner.db.set_memo_tags(id, &tags)?;
        self.inner.emit(CoreEvent::Memos);
        Ok(saved)
    }

    /// The notes the filter keeps, most recently changed first: the user's own list, confidential
    /// ones included.
    pub fn list_memos(&self, filter: &MemoFilter) -> Result<Vec<Memo>> {
        self.inner.db.list_memos(filter)
    }

    /// A note.
    ///
    /// # Errors
    ///
    /// « note introuvable » for an unknown id.
    pub fn memo(&self, id: i64) -> Result<Memo> {
        self.inner.db.memo(id)?.ok_or_else(|| anyhow!("note introuvable"))
    }

    /// The Markdown of a note, headings in the interface language (`# <title>`, its project and
    /// tags, then the body as typed).
    ///
    /// # Errors
    ///
    /// « note introuvable » for an unknown id.
    pub fn export_memo(&self, id: i64) -> Result<String> {
        crate::export::memo_markdown(&self.inner.db, id, self.inner.lang())
    }
}
