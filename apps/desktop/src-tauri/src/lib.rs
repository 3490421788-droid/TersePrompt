mod commands;
mod input_sim;
mod scanner;
mod tray;

use tauri::{Manager, WindowEvent};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

use crate::commands::{
    handle_main_window_focus_changed, spawn_stealth_grab_selection, toggle_main_window, AppState,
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
        Ok(()) => eprintln!("[TersePrompt] Global shortcut registered: Alt+Shift+P (toggle window)"),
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
        ])
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                // Closing the floating pane hides it to the system tray instead of quitting.
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    let _ = window.set_always_on_top(false);
                    let _ = window.hide();
                }
                // Yield foreground cleanly on blur; restore always-on-top when refocused if pinned.
                WindowEvent::Focused(focused) => {
                    handle_main_window_focus_changed(window.app_handle(), window, *focused);
                }
                _ => {}
            }
        })
        .setup(|app| {
            tray::setup_system_tray(app)?;
            register_global_shortcuts(app);

            if let Some(win) = app.get_webview_window("main") {
                let _ = win.set_always_on_top(true);
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running TersePrompt desktop application");
}
