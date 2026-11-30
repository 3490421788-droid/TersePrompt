use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, Position, Size, State, Window, Wry,
};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::DialogExt;

use crate::input_sim;
use crate::scanner::{self, ProjectContext};
use crate::window_layout::{
    self, MonitorGeometry, WorkAreaRect, ORB_LOGICAL_SIZE, SPOTLIGHT_DEFAULT_WINDOW_HEIGHT,
    SPOTLIGHT_WINDOW_LOGICAL_WIDTH,
};

pub const EVENT_GRABBED_TEXT: &str = "terseprompt://grabbed-text";
pub const EVENT_ALWAYS_ON_TOP_CHANGED: &str = "terseprompt://always-on-top-changed";
pub const EVENT_WINDOW_SHOWN: &str = "terseprompt://window-shown";
pub const EVENT_ORB_STATE: &str = "terseprompt://orb-state";

pub const ORB_MENU_TOGGLE_PANEL: &str = "orb_toggle_panel";
pub const ORB_MENU_HIDE_ORB: &str = "orb_hide_orb";
pub const ORB_MENU_QUIT: &str = "orb_quit";

const GRAB_SENTINEL: &str = "__TERSEPROMPT_CLIPBOARD_GRAB_SENTINEL_7F3A__";
const ORB_POSITION_FILE: &str = "orb-position.json";
const MAIN_POSITION_FILE: &str = "main-position.json";

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
struct SavedWindowPosition {
    x: i32,
    y: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrbStatePayload {
    pub panel_open: bool,
    pub busy: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowShownPayload {
    pub source: String,
}

pub struct AppState {
    pub last_foreground_hwnd: AtomicIsize,
    pub always_on_top: AtomicBool,
    pub orb_visible: AtomicBool,
    pub panel_open: AtomicBool,
    pub llm_busy: AtomicBool,
    pub last_main_self_blur_ms: AtomicU64,
    pub current_main_logical_height: Mutex<f64>,
    pub main_saved_pos: Mutex<Option<(i32, i32)>>,
    pub main_save_seq: AtomicU64,
    pub tray_pin_item: Mutex<Option<MenuItem<Wry>>>,
    pub tray_orb_item: Mutex<Option<MenuItem<Wry>>>,
    pub orb_save_seq: AtomicU64,
    pub grab_in_flight: AtomicBool,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            last_foreground_hwnd: AtomicIsize::new(0),
            always_on_top: AtomicBool::new(true),
            orb_visible: AtomicBool::new(true),
            panel_open: AtomicBool::new(true),
            llm_busy: AtomicBool::new(false),
            last_main_self_blur_ms: AtomicU64::new(0),
            current_main_logical_height: Mutex::new(SPOTLIGHT_DEFAULT_WINDOW_HEIGHT),
            main_saved_pos: Mutex::new(None),
            main_save_seq: AtomicU64::new(0),
            tray_pin_item: Mutex::new(None),
            tray_orb_item: Mutex::new(None),
            orb_save_seq: AtomicU64::new(0),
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

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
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

pub fn capture_and_remember_external_window(app: &AppHandle) -> isize {
    let fg_hwnd = input_sim::capture_foreground_window();
    if let Some(external_root) = input_sim::resolve_external_target_window(fg_hwnd) {
        app.state::<AppState>()
            .last_foreground_hwnd
            .store(external_root, Ordering::SeqCst);
        return external_root;
    }
    0
}

/// Starts a lightweight background observer (100ms interval) that tracks the last external
/// foreground window (strictly excluding TersePrompt's own PID: `orb`, `main`, and child HWNDs).
/// This ensures clicking the floating orb directly from Antigravity/VS Code/Notepad still
/// preserves the external app as the write-back target.
pub fn spawn_external_foreground_tracker(app: AppHandle) {
    #[cfg(windows)]
    thread::spawn(move || loop {
        capture_and_remember_external_window(&app);
        thread::sleep(Duration::from_millis(100));
    });
    #[cfg(not(windows))]
    {
        let _ = app;
    }
}

pub fn emit_orb_state(app: &AppHandle) {
    let state = app.state::<AppState>();
    let payload = OrbStatePayload {
        panel_open: state.panel_open.load(Ordering::SeqCst),
        busy: state.llm_busy.load(Ordering::SeqCst),
    };
    let _ = app.emit(EVENT_ORB_STATE, payload);
}

fn collect_monitor_geometries(app: &AppHandle) -> Vec<MonitorGeometry> {
    let mut list = Vec::new();
    let Some(ref_win) = app
        .get_webview_window("main")
        .or_else(|| app.get_webview_window("orb"))
    else {
        return list;
    };

    if let Ok(monitors) = ref_win.available_monitors() {
        for m in monitors {
            let wa = m.work_area();
            list.push(MonitorGeometry {
                work_area: WorkAreaRect {
                    x: wa.position.x,
                    y: wa.position.y,
                    width: wa.size.width as i32,
                    height: wa.size.height as i32,
                },
                scale_factor: m.scale_factor(),
            });
        }
    }

    if list.is_empty() {
        if let Ok(Some(primary)) = ref_win.primary_monitor() {
            let wa = primary.work_area();
            list.push(MonitorGeometry {
                work_area: WorkAreaRect {
                    x: wa.position.x,
                    y: wa.position.y,
                    width: wa.size.width as i32,
                    height: wa.size.height as i32,
                },
                scale_factor: primary.scale_factor(),
            });
        }
    }

    list
}

fn primary_monitor_geometry(
    app: &AppHandle,
    fallback_list: &[MonitorGeometry],
) -> Option<MonitorGeometry> {
    if let Some(ref_win) = app
        .get_webview_window("main")
        .or_else(|| app.get_webview_window("orb"))
    {
        if let Ok(Some(primary)) = ref_win.primary_monitor() {
            let wa = primary.work_area();
            return Some(MonitorGeometry {
                work_area: WorkAreaRect {
                    x: wa.position.x,
                    y: wa.position.y,
                    width: wa.size.width as i32,
                    height: wa.size.height as i32,
                },
                scale_factor: primary.scale_factor(),
            });
        }
    }
    fallback_list.first().copied()
}

fn window_position_file_path(app: &AppHandle, file_name: &str) -> Option<PathBuf> {
    app.path()
        .app_local_data_dir()
        .ok()
        .map(|dir| dir.join(file_name))
}

fn load_saved_window_position(app: &AppHandle, file_name: &str) -> Option<SavedWindowPosition> {
    let path = window_position_file_path(app, file_name)?;
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str::<SavedWindowPosition>(&raw).ok()
}

fn persist_window_position_sync(app: &AppHandle, file_name: &str, x: i32, y: i32) {
    let Some(path) = window_position_file_path(app, file_name) else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string(&SavedWindowPosition { x, y }) {
        let _ = std::fs::write(path, json);
    }
}

fn is_valid_window_pos(x: i32, y: i32) -> bool {
    // Filter out Windows minimized sentinel coordinates (-32000, -32000)
    x > -16000 && y > -16000
}

/// Restores saved orb coordinates (or docks to right-bottom safe area on first run) with
/// multi-monitor & DPI clamping so the orb never starts off-screen.
pub fn initialize_orb_position(app: &AppHandle) {
    let Some(orb) = app.get_webview_window("orb") else {
        return;
    };
    let monitors = collect_monitor_geometries(app);
    let Some(primary) = primary_monitor_geometry(app, &monitors) else {
        return;
    };

    let scale = orb.scale_factor().unwrap_or(primary.scale_factor);
    let orb_phys = window_layout::logical_to_physical(ORB_LOGICAL_SIZE, scale);

    let (x, y) = if let Some(saved) = load_saved_window_position(app, ORB_POSITION_FILE) {
        window_layout::clamp_orb_position(saved.x, saved.y, orb_phys, &monitors)
    } else {
        window_layout::default_orb_position(primary)
    };

    let _ = orb.set_size(Size::Logical(LogicalSize::new(
        ORB_LOGICAL_SIZE,
        ORB_LOGICAL_SIZE,
    )));
    let _ = orb.set_position(Position::Physical(PhysicalPosition::new(x, y)));
    let _ = orb.set_always_on_top(true);
}

/// Debounced persistence called whenever the orb window finishes moving.
pub fn schedule_orb_position_save(app: &AppHandle, x: i32, y: i32) {
    if !is_valid_window_pos(x, y) {
        return;
    }
    let seq = app
        .state::<AppState>()
        .orb_save_seq
        .fetch_add(1, Ordering::SeqCst)
        + 1;
    let app_clone = app.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(220));
        if app_clone
            .state::<AppState>()
            .orb_save_seq
            .load(Ordering::SeqCst)
            != seq
        {
            return;
        }
        let monitors = collect_monitor_geometries(&app_clone);
        let orb_phys = app_clone
            .get_webview_window("orb")
            .and_then(|w| w.outer_size().ok())
            .map(|s| s.width as i32)
            .unwrap_or(68);
        let (cx, cy) = window_layout::clamp_orb_position(x, y, orb_phys, &monitors);
        persist_window_position_sync(&app_clone, ORB_POSITION_FILE, cx, cy);
    });
}

/// Records & debounced-persists `main` Spotlight coordinates whenever the user drags it.
pub fn schedule_main_position_save(app: &AppHandle, x: i32, y: i32) {
    if !is_valid_window_pos(x, y) {
        return;
    }
    let state = app.state::<AppState>();
    if let Ok(mut guard) = state.main_saved_pos.lock() {
        *guard = Some((x, y));
    }
    let seq = state.main_save_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let app_clone = app.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(220));
        if app_clone
            .state::<AppState>()
            .main_save_seq
            .load(Ordering::SeqCst)
            != seq
        {
            return;
        }
        persist_window_position_sync(&app_clone, MAIN_POSITION_FILE, x, y);
    });
}

fn capture_and_persist_main_position_now(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    if !win.is_visible().unwrap_or(false) || win.is_minimized().unwrap_or(false) {
        return;
    }
    if let Ok(pos) = win.outer_position() {
        if is_valid_window_pos(pos.x, pos.y) {
            if let Ok(mut guard) = app.state::<AppState>().main_saved_pos.lock() {
                *guard = Some((pos.x, pos.y));
            }
            persist_window_position_sync(app, MAIN_POSITION_FILE, pos.x, pos.y);
        }
    }
}

/// Loads saved `main` position from disk on startup (if any) and positions the Spotlight window.
pub fn initialize_main_position(app: &AppHandle) {
    if let Some(saved) = load_saved_window_position(app, MAIN_POSITION_FILE) {
        if is_valid_window_pos(saved.x, saved.y) {
            if let Ok(mut guard) = app.state::<AppState>().main_saved_pos.lock() {
                *guard = Some((saved.x, saved.y));
            }
        }
    }
    position_main_for_spotlight(app);
}

fn resolve_target_monitor_for_spotlight(app: &AppHandle) -> Option<MonitorGeometry> {
    let monitors = collect_monitor_geometries(app);
    if monitors.is_empty() {
        return None;
    }

    // 1. Prefer the monitor currently hosting the floating orb (if visible).
    if let Some(orb) = app.get_webview_window("orb") {
        if orb.is_visible().unwrap_or(false) {
            if let (Ok(pos), Ok(size)) = (orb.outer_position(), orb.outer_size()) {
                let cx = pos.x + (size.width as i32) / 2;
                let cy = pos.y + (size.height as i32) / 2;
                if let Some(mon) = window_layout::find_monitor_for_point(cx, cy, &monitors) {
                    return Some(mon);
                }
            }
        }
    }

    // 2. Fallback to the monitor containing the mouse cursor.
    if let Some(main_win) = app.get_webview_window("main") {
        if let Ok(cursor) = main_win.cursor_position() {
            if let Some(mon) = window_layout::find_monitor_for_point(
                cursor.x.round() as i32,
                cursor.y.round() as i32,
                &monitors,
            ) {
                return Some(mon);
            }
        }
    }

    primary_monitor_geometry(app, &monitors)
}

pub fn position_main_for_spotlight(app: &AppHandle) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let monitors = collect_monitor_geometries(app);
    let current_h = app
        .state::<AppState>()
        .current_main_logical_height
        .lock()
        .map(|g| *g)
        .unwrap_or(SPOTLIGHT_DEFAULT_WINDOW_HEIGHT);

    // Prefer restoring the last closed / dragged position (clamped safely onto active monitors).
    let saved_pos = app
        .state::<AppState>()
        .main_saved_pos
        .lock()
        .ok()
        .and_then(|g| *g);

    if let Some((sx, sy)) = saved_pos {
        let clamped_h = if let Some(target) = window_layout::find_monitor_for_point(
            sx + window_layout::logical_to_physical(SPOTLIGHT_WINDOW_LOGICAL_WIDTH, 1.0) / 2,
            sy + window_layout::logical_to_physical(current_h, 1.0) / 2,
            &monitors,
        ) {
            window_layout::clamp_spotlight_logical_height(current_h, target)
        } else {
            current_h
        };

        let (cx, cy) = window_layout::clamp_spotlight_position(
            sx,
            sy,
            SPOTLIGHT_WINDOW_LOGICAL_WIDTH,
            clamped_h,
            &monitors,
        );

        let _ = win.set_size(Size::Logical(LogicalSize::new(
            SPOTLIGHT_WINDOW_LOGICAL_WIDTH,
            clamped_h,
        )));
        let _ = win.set_position(Position::Physical(PhysicalPosition::new(cx, cy)));
        return;
    }

    // First-run default (no saved position yet): centered at ~18% from top on orb/cursor monitor.
    let Some(target) = resolve_target_monitor_for_spotlight(app) else {
        return;
    };
    let clamped_h = window_layout::clamp_spotlight_logical_height(current_h, target);
    let (x, y) = window_layout::compute_spotlight_position(
        target,
        SPOTLIGHT_WINDOW_LOGICAL_WIDTH,
        clamped_h,
    );

    let _ = win.set_size(Size::Logical(LogicalSize::new(
        SPOTLIGHT_WINDOW_LOGICAL_WIDTH,
        clamped_h,
    )));
    let _ = win.set_position(Position::Physical(PhysicalPosition::new(x, y)));
}

pub fn set_orb_visible_state(app: &AppHandle, visible: bool) -> Result<bool, String> {
    let state = app.state::<AppState>();
    state.orb_visible.store(visible, Ordering::SeqCst);

    if let Some(orb) = app.get_webview_window("orb") {
        if visible {
            initialize_orb_position(app);
            orb.show()
                .map_err(|e| format!("Failed to show floating orb: {e}"))?;
            let _ = orb.set_always_on_top(true);
        } else {
            orb.hide()
                .map_err(|e| format!("Failed to hide floating orb: {e}"))?;
        }
    }

    if let Ok(guard) = state.tray_orb_item.lock() {
        if let Some(item) = guard.as_ref() {
            let label = if visible {
                "隐藏悬浮球"
            } else {
                "显示悬浮球"
            };
            let _ = item.set_text(label);
        }
    }

    Ok(visible)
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
    #[cfg(debug_assertions)]
    {
        let manifest_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("..");
        candidate_dirs.push(manifest_root);
    }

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

/// Focus-aware always-on-top policy for `main`:
/// - Ignores internal focus transitions within our own PID (e.g. clicking `orb` or WebView2 child HWNDs),
///   recording `last_main_self_blur_ms` so clicking the orb cleanly toggles `main` closed.
/// - When user clicks an external app, records that external HWND (never `orb`/`main`),
///   temporarily drops topmost, and yields behind the external window.
/// - When user returns to `main`, restores always-on-top if pinned.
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

    if input_sim::is_own_process_window(fg_root) || (self_hwnd != 0 && fg_root == self_hwnd) {
        state
            .last_main_self_blur_ms
            .store(now_unix_ms(), Ordering::SeqCst);
        return;
    }

    if let Some(external_root) = input_sim::resolve_external_target_window(fg_hwnd) {
        state
            .last_foreground_hwnd
            .store(external_root, Ordering::SeqCst);
    }

    let _ = window.set_always_on_top(false);

    if window.is_visible().unwrap_or(false)
        && self_hwnd != 0
        && fg_root != 0
        && fg_root != self_hwnd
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
            let label = if pinned {
                "取消置顶"
            } else {
                "置顶浮窗"
            };
            let _ = item.set_text(label);
        }
    }

    let _ = app.emit(EVENT_ALWAYS_ON_TOP_CHANGED, pinned);
    Ok(pinned)
}

pub fn hide_main_window_internal(app: &AppHandle) -> Result<(), String> {
    // Capture & persist the exact closing coordinates BEFORE hiding so reopening restores it verbatim.
    capture_and_persist_main_position_now(app);

    let state = app.state::<AppState>();
    state.panel_open.store(false, Ordering::SeqCst);

    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_always_on_top(false);
        win.hide()
            .map_err(|e| format!("Failed to hide main window: {e}"))?;
    }

    emit_orb_state(app);
    Ok(())
}

pub fn show_and_focus_main_window(app: &AppHandle, capture_previous_focus: bool, source: &str) {
    let state = app.state::<AppState>();
    let pinned_pref = state.always_on_top.load(Ordering::SeqCst);

    if capture_previous_focus {
        capture_and_remember_external_window(app);
    }

    if let Some(win) = app.get_webview_window("main") {
        let was_visible = win.is_visible().unwrap_or(false);
        if !was_visible {
            position_main_for_spotlight(app);
        }

        let _ = win.unminimize();
        let _ = win.show();
        if pinned_pref {
            let _ = win.set_always_on_top(true);
        }
        let _ = win.set_focus();
        state.panel_open.store(true, Ordering::SeqCst);
        emit_orb_state(app);
        let _ = app.emit(
            EVENT_WINDOW_SHOWN,
            WindowShownPayload {
                source: source.to_string(),
            },
        );
    }
}

pub fn toggle_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(false);
        let focused = win.is_focused().unwrap_or(false);
        if visible && focused {
            let _ = hide_main_window_internal(app);
        } else {
            show_and_focus_main_window(app, !focused, "shortcut");
        }
    }
}

/// Toggles the `main` Spotlight panel from the floating orb (or orb context menu).
/// Handles the case where clicking the orb momentarily blurred `main` < 500ms earlier.
pub fn toggle_main_window_from_orb(app: &AppHandle) {
    let state = app.state::<AppState>();
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(false);
        let focused = win.is_focused().unwrap_or(false);
        let blurred_by_self_recently =
            now_unix_ms().saturating_sub(state.last_main_self_blur_ms.load(Ordering::SeqCst)) < 500;

        if visible && (focused || blurred_by_self_recently) {
            let _ = hide_main_window_internal(app);
        } else {
            show_and_focus_main_window(app, true, "orb");
        }
    }
}

/// Stealth-grab selected text from the currently focused external window (`Alt+Shift+O` / `Alt+Shift+0`):
/// 1. Capture external foreground HWND (strictly filtered by PID)
/// 2. Backup existing clipboard text
/// 3. Wait for Alt+Shift+(O/0) keys to release & inject scan-coded Ctrl+C (Cmd+C on macOS)
/// 4. Poll briefly for newly copied text
/// 5. Immediately restore original clipboard text so user's clipboard is never polluted
/// 6. Show Spotlight pane and deliver grabbed text into the composer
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

        capture_and_remember_external_window(&app);

        let original_clipboard = app.clipboard().read_text().ok();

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

        show_and_focus_main_window(&app, false, "grab");

        if let Some(text) = grabbed {
            let _ = app.emit(EVENT_GRABBED_TEXT, GrabbedTextPayload { text });
        }
    });
}

#[tauri::command]
pub fn toggle_main_from_orb(app: AppHandle) {
    toggle_main_window_from_orb(&app);
}

#[tauri::command]
pub fn start_orb_dragging(window: tauri::WebviewWindow) -> Result<(), String> {
    window
        .start_dragging()
        .map_err(|e| format!("Failed to start orb dragging: {e}"))
}

#[tauri::command]
pub fn show_orb_context_menu(app: AppHandle, window: tauri::WebviewWindow) -> Result<(), String> {
    let main_visible = app
        .get_webview_window("main")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    let panel_label = if main_visible {
        "隐藏面板"
    } else {
        "打开面板"
    };

    let toggle_panel =
        MenuItem::with_id(&app, ORB_MENU_TOGGLE_PANEL, panel_label, true, None::<&str>)
            .map_err(|e| e.to_string())?;
    let hide_orb = MenuItem::with_id(
        &app,
        ORB_MENU_HIDE_ORB,
        "隐藏悬浮球（可从托盘恢复）",
        true,
        None::<&str>,
    )
    .map_err(|e| e.to_string())?;
    let separator = PredefinedMenuItem::separator(&app).map_err(|e| e.to_string())?;
    let quit = MenuItem::with_id(&app, ORB_MENU_QUIT, "退出 TersePrompt", true, None::<&str>)
        .map_err(|e| e.to_string())?;

    let menu = Menu::with_items(&app, &[&toggle_panel, &hide_orb, &separator, &quit])
        .map_err(|e| e.to_string())?;

    window
        .popup_menu(&menu)
        .map_err(|e| format!("Failed to open orb context menu: {e}"))
}

#[tauri::command]
pub fn set_orb_visible(app: AppHandle, visible: bool) -> Result<bool, String> {
    set_orb_visible_state(&app, visible)
}

#[tauri::command]
pub fn get_orb_state(state: State<'_, AppState>) -> OrbStatePayload {
    OrbStatePayload {
        panel_open: state.panel_open.load(Ordering::SeqCst),
        busy: state.llm_busy.load(Ordering::SeqCst),
    }
}

#[tauri::command]
pub fn set_busy_state(app: AppHandle, busy: bool) {
    app.state::<AppState>()
        .llm_busy
        .store(busy, Ordering::SeqCst);
    emit_orb_state(&app);
}

#[tauri::command]
pub fn capture_external_focus(app: AppHandle) {
    capture_and_remember_external_window(&app);
}

/// Smoothly adapts the Spotlight `main` window logical height (DPI-aware) and prevents bottom-edge clipping.
#[tauri::command]
pub fn set_main_panel_height(app: AppHandle, logical_height: f64) -> Result<f64, String> {
    let Some(win) = app.get_webview_window("main") else {
        return Ok(logical_height);
    };
    let monitors = collect_monitor_geometries(&app);
    let target = win
        .outer_position()
        .ok()
        .and_then(|pos| {
            let size = win.outer_size().ok()?;
            window_layout::find_monitor_for_point(
                pos.x + (size.width as i32) / 2,
                pos.y + (size.height as i32) / 2,
                &monitors,
            )
        })
        .or_else(|| resolve_target_monitor_for_spotlight(&app));

    let clamped_h = if let Some(mon) = target {
        window_layout::clamp_spotlight_logical_height(logical_height, mon)
    } else {
        logical_height
            .clamp(
                window_layout::SPOTLIGHT_MIN_WINDOW_HEIGHT,
                window_layout::SPOTLIGHT_MAX_WINDOW_HEIGHT,
            )
            .round()
    };

    if let Ok(mut guard) = app.state::<AppState>().current_main_logical_height.lock() {
        *guard = clamped_h;
    }

    win.set_size(Size::Logical(LogicalSize::new(
        SPOTLIGHT_WINDOW_LOGICAL_WIDTH,
        clamped_h,
    )))
    .map_err(|e| format!("Failed to resize Spotlight window: {e}"))?;

    if let (Some(mon), Ok(pos)) = (target, win.outer_position()) {
        let safe_y = window_layout::clamp_spotlight_y_after_resize(pos.y, clamped_h, mon);
        if safe_y != pos.y {
            let _ = win.set_position(Position::Physical(PhysicalPosition::new(pos.x, safe_y)));
        }
    }

    Ok(clamped_h)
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
        let resolved = folder
            .and_then(|f| f.into_path().ok())
            .map(|p| p.to_string_lossy().trim_start_matches(r"\\?\").to_string());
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

    // 2. Hide Spotlight window cleanly while keeping the floating orb docked.
    let _ = hide_main_window_internal(&app);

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

    // 3. Restore previous external foreground window, wait ~120ms, and simulate Ctrl+V.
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
    hide_main_window_internal(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_dotenv_with_bom_quotes_and_export_prefix() {
        let raw = "\u{feff}# comment\nexport TERSEPROMPT_API_KEY=\"sk-test-123\"\nTERSEPROMPT_BASE_URL='https://api.deepseek.com/v1'\nTERSEPROMPT_MODEL=deepseek-flash\n";
        let map = parse_dotenv_map(raw);
        assert_eq!(
            map.get("TERSEPROMPT_API_KEY").map(String::as_str),
            Some("sk-test-123")
        );
        assert_eq!(
            map.get("TERSEPROMPT_BASE_URL").map(String::as_str),
            Some("https://api.deepseek.com/v1")
        );
        assert_eq!(
            map.get("TERSEPROMPT_MODEL").map(String::as_str),
            Some("deepseek-flash")
        );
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
