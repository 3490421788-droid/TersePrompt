use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::menu::MenuItem;
use tauri::{AppHandle, Emitter, Manager, State, Window, Wry};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;

use crate::input_sim;
use crate::scanner::{self, ProjectContext};

pub const EVENT_GRABBED_TEXT: &str = "terseprompt://grabbed-text";
pub const EVENT_ALWAYS_ON_TOP_CHANGED: &str = "terseprompt://always-on-top-changed";
pub const EVENT_WINDOW_SHOWN: &str = "terseprompt://window-shown";

const GRAB_SENTINEL: &str = "__TERSEPROMPT_CLIPBOARD_GRAB_SENTINEL_7F3A__";

pub struct AppState {
    pub last_foreground_hwnd: AtomicIsize,
    pub always_on_top: AtomicBool,
    pub tray_pin_item: Mutex<Option<MenuItem<Wry>>>,
    pub grab_in_flight: AtomicBool,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            last_foreground_hwnd: AtomicIsize::new(0),
            always_on_top: AtomicBool::new(true),
            tray_pin_item: Mutex::new(None),
            grab_in_flight: AtomicBool::new(false),
        }
    }
}

struct AtomicFlagGuard<'a>(&'a AtomicBool);

impl Drop for AtomicFlagGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GrabbedTextPayload {
    pub text: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteBackResult {
    pub copied: bool,
    pub pasted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnvProviderDefaults {
    pub preset_id: String,
    pub base_url: String,
    pub model: String,
    pub api_key: String,
}

fn webview_window_hwnd(win: &tauri::WebviewWindow) -> isize {
    #[cfg(windows)]
    {
        win.hwnd().map(|h| h.0 as isize).unwrap_or(0)
    }
    #[cfg(not(windows))]
    {
        let _ = win;
        0
    }
}

fn plain_window_hwnd(win: &Window) -> isize {
    #[cfg(windows)]
    {
        win.hwnd().map(|h| h.0 as isize).unwrap_or(0)
    }
    #[cfg(not(windows))]
    {
        let _ = win;
        0
    }
}

fn remember_external_hwnd(app: &AppHandle, self_hwnd: isize, raw_hwnd: isize) -> isize {
    let root = input_sim::get_root_window(raw_hwnd);
    if root != 0 && root != self_hwnd && !input_sim::is_shell_window(root) {
        app.state::<AppState>()
            .last_foreground_hwnd
            .store(root, Ordering::SeqCst);
        return root;
    }
    0
}

fn is_valid_grabbed_text(text: &str, used_sentinel: bool) -> bool {
    let trimmed = text.trim();
    !trimmed.is_empty() && !(used_sentinel && text == GRAB_SENTINEL)
}

fn parse_dotenv_map(content: &str) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    for raw_line in content.lines() {
        let line = raw_line.trim_start_matches('\u{feff}').trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let Some(eq_idx) = line.find('=') else {
            continue;
        };
        let key = line[..eq_idx].trim().trim_start_matches("export ").trim();
        if key.is_empty() {
            continue;
        }
        let mut val = line[eq_idx + 1..].trim().to_string();
        if (val.starts_with('"') && val.ends_with('"') && val.len() >= 2)
            || (val.starts_with('\'') && val.ends_with('\'') && val.len() >= 2)
        {
            val = val[1..val.len() - 1].to_string();
        }
        map.insert(key.to_string(), val);
    }
    map
}

fn infer_preset_id(base_url: &str) -> &'static str {
    let lower = base_url.to_lowercase();
    if lower.contains("deepseek.com") {
        "deepseek"
    } else if lower.contains("generativelanguage.googleapis.com") {
        "gemini"
    } else if lower.contains("api.openai.com") {
        "openai"
    } else if lower.contains("openrouter.ai") {
        "openrouter"
    } else if lower.contains("localhost") || lower.contains("127.0.0.1") {
        "ollama"
    } else {
        "custom"
    }
}

fn load_env_map_from_local_dotenv() -> std::collections::HashMap<String, String> {
    let mut candidate_dirs: Vec<std::path::PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidate_dirs.push(cwd.clone());
        let mut cur = cwd.as_path();
        for _ in 0..4 {
            if let Some(parent) = cur.parent() {
                candidate_dirs.push(parent.to_path_buf());
                cur = parent;
            } else {
                break;
            }
        }
    }
    let manifest_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("..");
    candidate_dirs.push(manifest_root);

    for dir in candidate_dirs {
        let env_file = dir.join(".env");
        if env_file.is_file() {
            if let Ok(content) = std::fs::read_to_string(&env_file) {
                return parse_dotenv_map(&content);
            }
        }
    }
    std::collections::HashMap::new()
}

#[tauri::command]
pub fn load_env_provider_defaults() -> Option<EnvProviderDefaults> {
    let dotenv = load_env_map_from_local_dotenv();
    let get_val = |k: &str| -> String {
        std::env::var(k)
            .ok()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| dotenv.get(k).cloned())
            .unwrap_or_default()
            .trim()
            .to_string()
    };

    let api_key = get_val("TERSEPROMPT_API_KEY");
    let base_url = get_val("TERSEPROMPT_BASE_URL");
    let model = get_val("TERSEPROMPT_MODEL");

    if api_key.is_empty() && base_url.is_empty() {
        return None;
    }

    let resolved_base = if base_url.is_empty() {
        "https://api.openai.com/v1".to_string()
    } else {
        base_url
    };
    let resolved_model = if model.is_empty() {
        "gpt-4o-mini".to_string()
    } else {
        model
    };

    Some(EnvProviderDefaults {
        preset_id: infer_preset_id(&resolved_base).to_string(),
        base_url: resolved_base,
        model: resolved_model,
        api_key,
    })
}

/// Focus-aware always-on-top policy:
/// - When user activates another application (`focused == false`), temporarily drop `WS_EX_TOPMOST`
///   and yield behind the newly activated window so TersePrompt never blocks the foreground app.
/// - When user returns to TersePrompt (`focused == true`), restore `always_on_top` if pinned.
pub fn handle_main_window_focus_changed(app: &AppHandle, window: &Window, focused: bool) {
    let state = app.state::<AppState>();
    let pinned_pref = state.always_on_top.load(Ordering::SeqCst);

    if focused {
        if pinned_pref {
            let _ = window.set_always_on_top(true);
        }
        return;
    }

    let self_hwnd = plain_window_hwnd(window);
    let fg_hwnd = input_sim::capture_foreground_window();
    let fg_root = input_sim::get_root_window(fg_hwnd);

    // Ignore internal child focus transitions (e.g. WebView2 sub-windows belonging to our own frame).
    if self_hwnd != 0 && fg_root == self_hwnd {
        return;
    }

    remember_external_hwnd(app, self_hwnd, fg_hwnd);

    // Temporarily clear topmost while unfocused so the clicked external app can rise cleanly in front.
    let _ = window.set_always_on_top(false);

    if window.is_visible().unwrap_or(false) && self_hwnd != 0 && fg_root != 0 && fg_root != self_hwnd
    {
        input_sim::yield_behind_window(self_hwnd, fg_root);
    }
}

pub fn update_always_on_top_state(app: &AppHandle, pinned: bool) -> Result<bool, String> {
    let state = app.state::<AppState>();
    state.always_on_top.store(pinned, Ordering::SeqCst);

    if let Some(win) = app.get_webview_window("main") {
        let should_apply_now = !pinned || win.is_focused().unwrap_or(false);
        if should_apply_now {
            win.set_always_on_top(pinned)
                .map_err(|e| format!("Failed to update always-on-top state: {e}"))?;
        }
    }

    if let Ok(guard) = state.tray_pin_item.lock() {
        if let Some(item) = guard.as_ref() {
            let label = if pinned { "取消置顶" } else { "置顶浮窗" };
            let _ = item.set_text(label);
        }
    }

    let _ = app.emit(EVENT_ALWAYS_ON_TOP_CHANGED, pinned);
    Ok(pinned)
}

pub fn show_and_focus_main_window(app: &AppHandle, capture_previous_focus: bool) {
    let state = app.state::<AppState>();
    let pinned_pref = state.always_on_top.load(Ordering::SeqCst);

    if let Some(win) = app.get_webview_window("main") {
        let self_hwnd = webview_window_hwnd(&win);
        if capture_previous_focus {
            let fg_hwnd = input_sim::capture_foreground_window();
            remember_external_hwnd(app, self_hwnd, fg_hwnd);
        }

        let _ = win.unminimize();
        let _ = win.show();
        if pinned_pref {
            let _ = win.set_always_on_top(true);
        }
        let _ = win.set_focus();
        let _ = app.emit(EVENT_WINDOW_SHOWN, ());
    }
}

pub fn toggle_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(false);
        let focused = win.is_focused().unwrap_or(false);
        if visible && focused {
            let _ = win.set_always_on_top(false);
            let _ = win.hide();
        } else {
            show_and_focus_main_window(app, !focused);
        }
    }
}

/// Stealth-grab selected text from the currently focused external window (`Alt+Shift+O` / `Alt+Shift+0`):
/// 1. Capture external foreground HWND
/// 2. Backup existing clipboard text
/// 3. Wait for Alt+Shift+(O/0) keys to release & inject scan-coded Ctrl+C (Cmd+C on macOS)
/// 4. Poll briefly for newly copied text (fast when app writes immediately, resilient for Electron/Chromium)
/// 5. Immediately restore original clipboard text so user's clipboard is never polluted
/// 6. Show floating pane and deliver grabbed text into the composer
pub fn spawn_stealth_grab_selection(app: AppHandle) {
    if app
        .state::<AppState>()
        .grab_in_flight
        .swap(true, Ordering::SeqCst)
    {
        return;
    }

    thread::spawn(move || {
        let state = app.state::<AppState>();
        let _guard = AtomicFlagGuard(&state.grab_in_flight);

        let self_hwnd = app
            .get_webview_window("main")
            .map(|w| webview_window_hwnd(&w))
            .unwrap_or(0);
        let fg_hwnd = input_sim::capture_foreground_window();
        remember_external_hwnd(&app, self_hwnd, fg_hwnd);

        let original_clipboard = app.clipboard().read_text().ok();

        // Only write sentinel when original clipboard was text so non-text clipboard (images) is not clobbered.
        let used_sentinel = if original_clipboard.is_some() {
            app.clipboard().write_text(GRAB_SENTINEL).is_ok()
        } else {
            false
        };

        input_sim::wait_modifiers_released(650);

        let copy_ok = input_sim::simulate_copy().is_ok();
        let mut grabbed: Option<String> = None;

        if copy_ok {
            let deadline = Instant::now() + Duration::from_millis(320);
            while Instant::now() < deadline {
                thread::sleep(Duration::from_millis(25));
                if let Ok(text) = app.clipboard().read_text() {
                    if is_valid_grabbed_text(&text, used_sentinel) {
                        grabbed = Some(text);
                        break;
                    }
                }
            }
        }

        // Always restore user's original clipboard text immediately!
        if let Some(orig) = original_clipboard {
            let _ = app.clipboard().write_text(orig);
        }

        show_and_focus_main_window(&app, false);

        if let Some(text) = grabbed {
            let _ = app.emit(EVENT_GRABBED_TEXT, GrabbedTextPayload { text });
        }
    });
}

#[tauri::command]
pub async fn scan_workspace(
    path: String,
    max_depth: Option<usize>,
    max_files: Option<usize>,
) -> Result<ProjectContext, String> {
    tauri::async_runtime::spawn_blocking(move || {
        scanner::scan_workspace_sync(&path, max_depth, max_files, true)
    })
    .await
    .map_err(|e| format!("Workspace scan task failed: {e}"))?
}

#[tauri::command]
pub async fn pick_workspace_directory(app: AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog().file().pick_folder(move |folder| {
        let resolved = folder.and_then(|f| f.into_path().ok()).map(|p| {
            p.to_string_lossy()
                .trim_start_matches(r"\\?\")
                .to_string()
        });
        let _ = tx.send(resolved);
    });

    tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(None))
        .await
        .map_err(|e| format!("Directory picker failed: {e}"))
}

#[tauri::command]
pub fn copy_to_clipboard(app: AppHandle, text: String) -> Result<(), String> {
    app.clipboard()
        .write_text(text)
        .map_err(|e| format!("Clipboard write failed: {e}"))
}

#[tauri::command]
pub async fn write_back_to_previous_window(
    app: AppHandle,
    state: State<'_, AppState>,
    text: String,
    auto_paste: bool,
) -> Result<WriteBackResult, String> {
    // 1. Always write refined prompt to clipboard first so failure never loses data.
    app.clipboard()
        .write_text(text)
        .map_err(|e| format!("Clipboard write failed: {e}"))?;

    let prev_hwnd = state.last_foreground_hwnd.load(Ordering::SeqCst);

    // 2. Hide floating window to yield focus back to the previous window (IDE / Terminal / Notepad).
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_always_on_top(false);
        let _ = win.hide();
    }

    if !auto_paste {
        tauri::async_runtime::spawn_blocking(move || {
            input_sim::restore_foreground_window(prev_hwnd);
        })
        .await
        .ok();
        return Ok(WriteBackResult {
            copied: true,
            pasted: false,
            warning: None,
        });
    }

    // 3. Restore previous foreground window, wait ~120ms, and simulate Ctrl+V (gracefully degrading on error).
    let paste_outcome = tauri::async_runtime::spawn_blocking(move || {
        input_sim::restore_foreground_window(prev_hwnd);
        thread::sleep(Duration::from_millis(120));
        input_sim::wait_modifiers_released(300);
        input_sim::simulate_paste()
    })
    .await
    .map_err(|e| format!("Write-back task failed: {e}"))?;

    match paste_outcome {
        Ok(()) => Ok(WriteBackResult {
            copied: true,
            pasted: true,
            warning: None,
        }),
        Err(reason) => Ok(WriteBackResult {
            copied: true,
            pasted: false,
            warning: Some(reason),
        }),
    }
}

#[tauri::command]
pub fn get_always_on_top(state: State<'_, AppState>) -> bool {
    state.always_on_top.load(Ordering::SeqCst)
}

#[tauri::command]
pub fn set_always_on_top(app: AppHandle, pinned: bool) -> Result<bool, String> {
    update_always_on_top_state(&app, pinned)
}

#[tauri::command]
pub fn hide_window(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_always_on_top(false);
        win.hide()
            .map_err(|e| format!("Failed to hide window: {e}"))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_dotenv_with_bom_quotes_and_export_prefix() {
        let raw = "\u{feff}# comment\nexport TERSEPROMPT_API_KEY=\"sk-test-123\"\nTERSEPROMPT_BASE_URL='https://api.deepseek.com/v1'\nTERSEPROMPT_MODEL=deepseek-flash\n";
        let map = parse_dotenv_map(raw);
        assert_eq!(map.get("TERSEPROMPT_API_KEY").map(String::as_str), Some("sk-test-123"));
        assert_eq!(
            map.get("TERSEPROMPT_BASE_URL").map(String::as_str),
            Some("https://api.deepseek.com/v1")
        );
        assert_eq!(map.get("TERSEPROMPT_MODEL").map(String::as_str), Some("deepseek-flash"));
        assert_eq!(infer_preset_id("https://api.deepseek.com/v1"), "deepseek");
        assert_eq!(infer_preset_id("http://localhost:11434/v1"), "ollama");
    }

    #[test]
    fn rejects_empty_and_sentinel_grab_values() {
        assert!(!is_valid_grabbed_text("", true));
        assert!(!is_valid_grabbed_text("   \n ", true));
        assert!(!is_valid_grabbed_text(GRAB_SENTINEL, true));
        assert!(is_valid_grabbed_text("帮我优化扫描器", true));
        assert!(is_valid_grabbed_text("帮我优化扫描器", false));
    }
}
