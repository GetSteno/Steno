//! Notes outside meetings (`memos`, issue #1081): the user's own notes, main window only.

use super::{R, er, main_window_only};
use crate::AppState;
use steno_core::core::MemoInput;
use steno_core::model::{Memo, MemoFilter};
use tauri::State;

#[tauri::command(async)]
pub(crate) fn list_memos(window: tauri::WebviewWindow, st: State<'_, AppState>, filter: Option<MemoFilter>) -> R<Vec<Memo>> {
    main_window_only(&window)?;
    st.core.list_memos(&filter.unwrap_or_default()).map_err(er)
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
) -> R<Memo> {
    main_window_only(&window)?;
    let input = MemoInput { title, body, project_id: project_id.map(Some), confidential };
    st.core.create_memo(input).map_err(er)
}

/// A field left out stays as it is. Tauri reads an absent `projectId` and a `null` one alike
/// (`None`), so taking the note out of its project is `clearProject: true` (the interface sends
/// it together with `projectId: null`, which is what the HTTP dispatcher reads).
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
) -> R<Memo> {
    main_window_only(&window)?;
    let project_id = match (project_id, clear_project.unwrap_or(false)) {
        (Some(p), _) => Some(Some(p)),
        (None, true) => Some(None),
        (None, false) => None,
    };
    st.core.update_memo(id, MemoInput { title, body, project_id, confidential }).map_err(er)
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
