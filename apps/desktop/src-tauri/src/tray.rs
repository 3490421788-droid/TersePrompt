use std::sync::atomic::Ordering;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, Manager};

use crate::commands::{
    toggle_main_window, update_always_on_top_state, AppState,
};

const MENU_TOGGLE_WINDOW: &str = "toggle_window";
const MENU_TOGGLE_PIN: &str = "toggle_pin";
const MENU_QUIT: &str = "quit";

pub fn setup_system_tray(app: &App) -> tauri::Result<()> {
    let toggle_item = MenuItem::with_id(app, MENU_TOGGLE_WINDOW, "显示 / 隐藏窗口", true, None::<&str>)?;
    let pin_item = MenuItem::with_id(app, MENU_TOGGLE_PIN, "取消置顶", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT, "退出 TersePrompt", true, None::<&str>)?;

    // Save handle to pin menu item so frontend / tray stay in sync
    if let Ok(mut guard) = app.state::<AppState>().tray_pin_item.lock() {
        *guard = Some(pin_item.clone());
    }

    let menu = Menu::with_items(app, &[&toggle_item, &pin_item, &separator, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id("terseprompt-tray")
        .tooltip("TersePrompt — 提示词精炼浮窗 (Alt+Shift+P 唤起 · Alt+Shift+O/0 抓词)")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app_handle, event| match event.id().as_ref() {
            MENU_TOGGLE_WINDOW => {
                toggle_main_window(app_handle);
            }
            MENU_TOGGLE_PIN => {
                let current = app_handle
                    .state::<AppState>()
                    .always_on_top
                    .load(Ordering::SeqCst);
                let _ = update_always_on_top_state(app_handle, !current);
            }
            MENU_QUIT => {
                app_handle.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}
