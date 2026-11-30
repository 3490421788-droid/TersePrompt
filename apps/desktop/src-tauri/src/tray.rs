use std::sync::atomic::Ordering;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, Manager};

use crate::commands::{
    set_orb_visible_state, toggle_main_window, update_always_on_top_state, AppState,
};

const MENU_TOGGLE_WINDOW: &str = "tray_toggle_window";
const MENU_TOGGLE_ORB: &str = "tray_toggle_orb";
const MENU_TOGGLE_PIN: &str = "tray_toggle_pin";
const MENU_QUIT: &str = "tray_quit";

pub fn setup_system_tray(app: &App) -> tauri::Result<()> {
    let toggle_item = MenuItem::with_id(
        app,
        MENU_TOGGLE_WINDOW,
        "显示 / 隐藏面板",
        true,
        None::<&str>,
    )?;
    let orb_item = MenuItem::with_id(app, MENU_TOGGLE_ORB, "隐藏悬浮球", true, None::<&str>)?;
    let pin_item = MenuItem::with_id(app, MENU_TOGGLE_PIN, "取消置顶", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT, "退出 TersePrompt", true, None::<&str>)?;

    let state = app.state::<AppState>();
    if let Ok(mut guard) = state.tray_pin_item.lock() {
        *guard = Some(pin_item.clone());
    }
    if let Ok(mut guard) = state.tray_orb_item.lock() {
        *guard = Some(orb_item.clone());
    }

    let menu = Menu::with_items(
        app,
        &[&toggle_item, &orb_item, &pin_item, &separator, &quit_item],
    )?;

    let mut builder = TrayIconBuilder::with_id("terseprompt-tray")
        .tooltip("TersePrompt — 悬浮球与精炼面板 (Alt+Shift+P 唤起 · Alt+Shift+O/0 抓词)")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app_handle, event| match event.id().as_ref() {
            MENU_TOGGLE_WINDOW => {
                toggle_main_window(app_handle);
            }
            MENU_TOGGLE_ORB => {
                let current = app_handle
                    .state::<AppState>()
                    .orb_visible
                    .load(Ordering::SeqCst);
                let _ = set_orb_visible_state(app_handle, !current);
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
