mod commands;
mod input_sim;
mod scanner;
mod tray;
mod window_layout;

use tauri::{Manager, WindowEvent};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use crate::commands::{
    emit_orb_state, handle_main_window_focus_changed, hide_main_window_internal,
    initialize_main_position, initialize_orb_position, schedule_main_position_save,
    schedule_orb_position_save, set_orb_visible_state, spawn_external_foreground_tracker,
    spawn_stealth_grab_selection, toggle_main_window, toggle_main_window_from_orb, AppState,
    ORB_MENU_HIDE_ORB, ORB_MENU_QUIT, ORB_MENU_TOGGLE_PANEL,
};

fn register_global_shortcuts(app: &tauri::App) {
    let toggle_shortcut = Shortcut::new(Some(Modifiers::ALT | Modifiers::SHIFT), Code::KeyP);
    let grab_shortcut_o = Shortcut::new(Some(Modifiers::ALT | Modifiers::SHIFT), Code::KeyO);
    let grab_shortcut_0 = Shortcut::new(Some(Modifiers::ALT | Modifiers::SHIFT), Code::Digit0);
    let grab_shortcut_numpad0 =
        Shortcut::new(Some(Modifiers::ALT | Modifiers::SHIFT), Code::Numpad0);

    let gs = app.global_shortcut();

    match gs.on_shortcut(toggle_shortcut, |app_handle, _shortcut, event| {
        if event.state == ShortcutState::Pressed {
            toggle_main_window(app_handle);
        }
    }) {
        Ok(()) => eprintln!("[TersePrompt] Global shortcut registered: Alt+Shift+P (toggle panel)"),
        Err(err) => eprintln!("[TersePrompt] Warning: failed to register Alt+Shift+P: {err}"),
    }

    for (shortcut, label) in [
        (grab_shortcut_o, "Alt+Shift+O"),
        (grab_shortcut_0, "Alt+Shift+0"),
        (grab_shortcut_numpad0, "Alt+Shift+Numpad0"),
    ] {
        match gs.on_shortcut(shortcut, |app_handle, _shortcut, event| {
            if event.state == ShortcutState::Pressed {
                spawn_stealth_grab_selection(app_handle.clone());
            }
        }) {
            Ok(()) => {
                eprintln!("[TersePrompt] Global shortcut registered: {label} (stealth grab)")
            }
            Err(err) => eprintln!("[TersePrompt] Warning: failed to register {label}: {err}"),
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppState::default())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            commands::scan_workspace,
            commands::pick_workspace_directory,
            commands::copy_to_clipboard,
            commands::write_back_to_previous_window,
            commands::get_always_on_top,
            commands::set_always_on_top,
            commands::hide_window,
            commands::load_env_provider_defaults,
            commands::toggle_main_from_orb,
            commands::start_orb_dragging,
            commands::show_orb_context_menu,
            commands::set_orb_visible,
            commands::get_orb_state,
            commands::set_busy_state,
            commands::capture_external_focus,
            commands::set_main_panel_height,
        ])
        .on_menu_event(|app_handle, event| match event.id().as_ref() {
            ORB_MENU_TOGGLE_PANEL => {
                toggle_main_window_from_orb(app_handle);
            }
            ORB_MENU_HIDE_ORB => {
                let _ = set_orb_visible_state(app_handle, false);
            }
            ORB_MENU_QUIT => {
                app_handle.exit(0);
            }
            _ => {}
        })
        .on_window_event(|window, event| match window.label() {
            "main" => match event {
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    let _ = hide_main_window_internal(window.app_handle());
                }
                WindowEvent::Focused(focused) => {
                    handle_main_window_focus_changed(window.app_handle(), window, *focused);
                }
                WindowEvent::Moved(pos) => {
                    if window.is_visible().unwrap_or(false)
                        && !window.is_minimized().unwrap_or(false)
                    {
                        schedule_main_position_save(window.app_handle(), pos.x, pos.y);
                    }
                }
                _ => {}
            },
            "orb" => match event {
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    let _ = set_orb_visible_state(window.app_handle(), false);
                }
                WindowEvent::Moved(pos) => {
                    if window.is_visible().unwrap_or(false)
                        && !window.is_minimized().unwrap_or(false)
                    {
                        schedule_orb_position_save(window.app_handle(), pos.x, pos.y);
                    }
                }
                _ => {}
            },
            _ => {}
        })
        .setup(|app| {
            tray::setup_system_tray(app)?;
            register_global_shortcuts(app);

            let handle = app.handle().clone();
            initialize_orb_position(&handle);
            initialize_main_position(&handle);
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.set_always_on_top(true);
            }
            emit_orb_state(&handle);
            spawn_external_foreground_tracker(handle);

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running TersePrompt desktop application");
}
