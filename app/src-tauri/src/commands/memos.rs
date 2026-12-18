//! Notes outside meetings (`memos`, issue #1081): the user's own notes, main window only.

use super::{CodedError, R, coded, er, main_window_only};
use crate::AppState;
use steno_core::core::MemoInput;
use steno_core::model::{BacklinkPage, LinkKind, LinkRef, LinkTarget, Memo, MemoCursor, MemoFilter, MemoPage, MemoSummary, ResolvedLink};
use tauri::State;

#[tauri::command(async)]
pub(crate) fn list_memos(window: tauri::WebviewWindow, st: State<'_, AppState>, filter: Option<MemoFilter>) -> R<Vec<Memo>> {
    main_window_only(&window)?;
    st.core.list_memos(&filter.unwrap_or_default()).map_err(er)
}

#[tauri::command(async)]
pub(crate) fn list_memo_summaries(window: tauri::WebviewWindow, st: State<'_, AppState>, filter: Option<MemoFilter>) -> R<MemoPage> {
    main_window_only(&window)?;
    st.core.list_memo_summaries(&filter.unwrap_or_default()).map_err(er)
}

#[tauri::command(async)]
pub(crate) fn get_memo(window: tauri::WebviewWindow, st: State<'_, AppState>, id: i64) -> R<Memo> {
    main_window_only(&window)?;
    st.core.memo(id).map_err(er)
}

#[tauri::command(async)]
pub(crate) fn export_memo(window: tauri::WebviewWindow, st: State<'_, AppState>, id: i64) -> R<String> {
    main_window_only(&window)?;
    st.core.export_memo(id).map_err(er)
}

#[tauri::command(async)]
pub(crate) fn create_memo(
    window: tauri::WebviewWindow,
    st: State<'_, AppState>,
    title: Option<String>,
    body: Option<String>,
    project_id: Option<i64>,
    confidential: Option<bool>,
    write_id: Option<i64>,
) -> R<Memo> {
    main_window_only(&window)?;
    let input = MemoInput { title, body, project_id: project_id.map(Some), confidential };
    st.core.create_memo_as(input, write_id).map_err(er)
}

/// A field left out stays as it is; returns the note's summary (no body). Tauri reads an absent
/// `projectId` and a `null` one alike (`None`), so taking the note out of its project is
/// `clearProject: true` (the interface sends it together with `projectId: null`, which is what
/// the HTTP dispatcher reads). A change made on an older revision than the note's
/// (`base_revision`) fails with the code `memo_conflict`.
#[tauri::command(async)]
#[expect(clippy::too_many_arguments, reason = "one parameter per argument of the command (docs/contracts.md §5)")]
pub(crate) fn update_memo(
    window: tauri::WebviewWindow,
    st: State<'_, AppState>,
    id: i64,
    title: Option<String>,
    body: Option<String>,
    project_id: Option<i64>,
    clear_project: Option<bool>,
    confidential: Option<bool>,
    base_revision: Option<i64>,
    write_id: Option<i64>,
) -> Result<MemoSummary, CodedError> {
    main_window_only(&window)?;
    let project_id = project_patch(project_id, clear_project);
    st.core.update_memo_as(id, MemoInput { title, body, project_id, confidential }, base_revision, write_id).map_err(coded)
}

#[tauri::command(async)]
pub(crate) fn delete_memo(window: tauri::WebviewWindow, st: State<'_, AppState>, id: i64) -> R<()> {
    main_window_only(&window)?;
    st.core.delete_memo(id).map_err(er)
}

/// Gives the note exactly these tags; returns them as saved.
#[tauri::command(async)]
pub(crate) fn set_memo_tags(window: tauri::WebviewWindow, st: State<'_, AppState>, id: i64, tags: Vec<String>) -> R<Vec<String>> {
    main_window_only(&window)?;
    st.core.set_memo_tags(id, &tags).map_err(er)
}

/// What a note can cite whose title matches `query` (the `[[` and `@` autocomplete).
#[tauri::command(async)]
pub(crate) fn find_link_targets(
    window: tauri::WebviewWindow,
    st: State<'_, AppState>,
    query: String,
    kinds: Option<Vec<LinkKind>>,
    project_id: Option<i64>,
    limit: Option<usize>,
) -> R<Vec<LinkTarget>> {
    main_window_only(&window)?;
    st.core.find_link_targets(&query, kinds.as_deref(), project_id, limit).map_err(er)
}

/// What each chip shows of the references it is given, in the same order.
#[tauri::command(async)]
pub(crate) fn resolve_links(window: tauri::WebviewWindow, st: State<'_, AppState>, links: Vec<LinkRef>) -> R<Vec<ResolvedLink>> {
    main_window_only(&window)?;
    st.core.resolve_links(&links).map_err(er)
}

/// The notes that cite `target` (« Cité dans », #1094): a page of them, most recently changed
/// first. Main window only: confidential notes are listed (by title).
#[tauri::command(async)]
pub(crate) fn list_backlinks(
    window: tauri::WebviewWindow,
    st: State<'_, AppState>,
    kind: LinkKind,
    target: String,
    limit: Option<i64>,
    cursor: Option<MemoCursor>,
) -> R<BacklinkPage> {
    main_window_only(&window)?;
    st.core.list_backlinks(&LinkRef { kind, target }, limit, cursor.as_ref()).map_err(er)
}

/// `Some(Some(p))`: file in `p`; `Some(None)`: no project; `None`: leave it. `clearProject` wins
/// over a `projectId`, as in the HTTP dispatcher.
fn project_patch(project_id: Option<i64>, clear_project: Option<bool>) -> Option<Option<i64>> {
    if clear_project == Some(true) { Some(None) } else { project_id.map(Some) }
}

#[cfg(test)]
mod tests {
    use super::project_patch;

    #[test]
    fn project_patch_tells_leave_file_and_clear_apart() {
        assert_eq!(project_patch(None, None), None);
        assert_eq!(project_patch(None, Some(false)), None);
        assert_eq!(project_patch(Some(3), None), Some(Some(3)));
        assert_eq!(project_patch(Some(3), Some(false)), Some(Some(3)));
        assert_eq!(project_patch(None, Some(true)), Some(None));
        assert_eq!(project_patch(Some(3), Some(true)), Some(None));
    }
}
