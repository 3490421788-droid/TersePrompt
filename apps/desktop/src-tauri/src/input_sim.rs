use std::thread;
use std::time::{Duration, Instant};

#[cfg(windows)]
use windows_sys::Win32::Foundation::HWND;
#[cfg(windows)]
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT,
    KEYEVENTF_KEYUP, MAPVK_VK_TO_VSC, VK_CONTROL, VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_MENU,
    VK_RCONTROL, VK_RMENU, VK_RSHIFT, VK_SHIFT,
};
#[cfg(windows)]
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetAncestor, GetClassNameW, GetForegroundWindow, GetWindowLongPtrW, GetWindowThreadProcessId,
    IsWindow, SetForegroundWindow, SetWindowPos, GA_ROOT, GWL_EXSTYLE, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOSIZE, WS_EX_TOPMOST,
};

const SHELL_WINDOW_CLASSES: &[&str] = &[
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "NotifyIconOverflowWindow",
    "TopLevelWindowForOverflowXamlIsland",
    "Progman",
    "WorkerW",
];

pub fn is_shell_window_class(class_name: &str) -> bool {
    SHELL_WINDOW_CLASSES
        .iter()
        .any(|candidate| candidate.eq_ignore_ascii_case(class_name))
}

/// Pure predicate deciding whether a window handle may be recorded as an external target window.
/// Strictly rejects any window belonging to TersePrompt's own PID (both `orb` and `main`, plus
/// WebView2 child HWNDs / native popup menus) as well as Windows shell/taskbar/desktop hosts.
pub fn is_external_window_allowed(
    hwnd: isize,
    window_pid: u32,
    self_pid: u32,
    class_name: &str,
) -> bool {
    hwnd != 0 && window_pid != 0 && window_pid != self_pid && !is_shell_window_class(class_name)
}

/// Captures the OS handle of the currently focused foreground window.
pub fn capture_foreground_window() -> isize {
    #[cfg(windows)]
    {
        unsafe { GetForegroundWindow() as isize }
    }
    #[cfg(not(windows))]
    {
        0
    }
}

/// Resolves the top-level root window for a given HWND (so child WebView2 HWNDs map to their host).
pub fn get_root_window(hwnd: isize) -> isize {
    #[cfg(windows)]
    {
        if hwnd == 0 {
            return 0;
        }
        unsafe {
            let root = GetAncestor(hwnd as HWND, GA_ROOT) as isize;
            if root != 0 {
                root
            } else {
                hwnd
            }
        }
    }
    #[cfg(not(windows))]
    {
        hwnd
    }
}

/// Returns the owning OS process ID of `hwnd` (0 if unavailable).
pub fn get_window_pid(hwnd: isize) -> u32 {
    #[cfg(windows)]
    {
        if hwnd == 0 {
            return 0;
        }
        let mut pid: u32 = 0;
        unsafe {
            let _ = GetWindowThreadProcessId(hwnd as HWND, &mut pid as *mut u32);
        }
        pid
    }
    #[cfg(not(windows))]
    {
        let _ = hwnd;
        0
    }
}

/// Reads the Win32 class name of `hwnd` (empty string on non-Windows or error).
pub fn get_window_class_name(hwnd: isize) -> String {
    #[cfg(windows)]
    {
        if hwnd == 0 {
            return String::new();
        }
        let mut buf = [0u16; 128];
        let len = unsafe { GetClassNameW(hwnd as HWND, buf.as_mut_ptr(), buf.len() as i32) };
        if len <= 0 {
            return String::new();
        }
        String::from_utf16_lossy(&buf[..len as usize])
    }
    #[cfg(not(windows))]
    {
        let _ = hwnd;
        String::new()
    }
}

/// Returns true when the handle belongs to the Windows taskbar, tray overflow, or desktop host.
pub fn is_shell_window(hwnd: isize) -> bool {
    let class_name = get_window_class_name(hwnd);
    !class_name.is_empty() && is_shell_window_class(&class_name)
}

/// Returns true iff `hwnd` belongs to the current TersePrompt process (e.g. `orb` or `main`).
pub fn is_own_process_window(hwnd: isize) -> bool {
    #[cfg(windows)]
    {
        let pid = get_window_pid(hwnd);
        pid != 0 && pid == std::process::id()
    }
    #[cfg(not(windows))]
    {
        let _ = hwnd;
        false
    }
}

/// Returns the root HWND of `raw_hwnd` if and only if it belongs to an external application
/// (NOT TersePrompt's own PID and NOT a Windows shell/tray/desktop window).
pub fn resolve_external_target_window(raw_hwnd: isize) -> Option<isize> {
    #[cfg(windows)]
    {
        let root = get_root_window(raw_hwnd);
        if root == 0 {
            return None;
        }
        unsafe {
            if IsWindow(root as HWND) == 0 {
                return None;
            }
        }
        let pid = get_window_pid(root);
        let class_name = get_window_class_name(root);
        if is_external_window_allowed(root, pid, std::process::id(), &class_name) {
            Some(root)
        } else {
            None
        }
    }
    #[cfg(not(windows))]
    {
        let _ = raw_hwnd;
        None
    }
}

/// Places `self_hwnd` directly below `target_hwnd` in the non-topmost Z-order without stealing focus.
/// Required on Windows because `SetWindowPos(..., HWND_NOTOPMOST)` alone leaves the window at the top
/// of all non-topmost windows (still covering the newly clicked external application).
pub fn yield_behind_window(self_hwnd: isize, target_hwnd: isize) {
    #[cfg(windows)]
    {
        if self_hwnd == 0 || target_hwnd == 0 || self_hwnd == target_hwnd {
            return;
        }
        if is_own_process_window(target_hwnd) || is_shell_window(target_hwnd) {
            return;
        }
        unsafe {
            let target = target_hwnd as HWND;
            if IsWindow(target) == 0 {
                return;
            }
            let ex_style = GetWindowLongPtrW(target, GWL_EXSTYLE);
            if (ex_style & (WS_EX_TOPMOST as isize)) != 0 {
                return;
            }
            let _ = SetWindowPos(
                self_hwnd as HWND,
                target,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (self_hwnd, target_hwnd);
    }
}

/// Restores focus back to a previously captured external window handle.
pub fn restore_foreground_window(hwnd: isize) {
    #[cfg(windows)]
    {
        if hwnd == 0 || is_own_process_window(hwnd) {
            return;
        }
        unsafe {
            let handle = hwnd as HWND;
            if IsWindow(handle) != 0 {
                let _ = SetForegroundWindow(handle);
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = hwnd;
    }
}

#[cfg(windows)]
fn is_vk_down(vk: u16) -> bool {
    unsafe { (GetAsyncKeyState(vk as i32) as u16) & 0x8000 != 0 }
}

/// Waits until the user releases global-shortcut modifier & trigger keys (Alt / Shift / Ctrl / 0 / O / P)
/// so simulated Ctrl+C / Ctrl+V is never corrupted into Alt+Shift+Ctrl+V, and avoids injecting spurious
/// Alt key-ups that can steal focus to a target app's menu bar.
pub fn wait_modifiers_released(max_wait_ms: u64) {
    #[cfg(windows)]
    {
        const VK_DIGIT_0: u16 = 0x30;
        const VK_NUMPAD_0: u16 = 0x60;
        const VK_KEY_O: u16 = 0x4F;
        const VK_KEY_P: u16 = 0x50;

        let tracked_keys: [u16; 13] = [
            VK_MENU,
            VK_LMENU,
            VK_RMENU,
            VK_SHIFT,
            VK_LSHIFT,
            VK_RSHIFT,
            VK_CONTROL,
            VK_LCONTROL,
            VK_RCONTROL,
            VK_DIGIT_0,
            VK_NUMPAD_0,
            VK_KEY_O,
            VK_KEY_P,
        ];

        let deadline = Instant::now() + Duration::from_millis(max_wait_ms);
        while Instant::now() < deadline {
            if !tracked_keys.iter().any(|&vk| is_vk_down(vk)) {
                break;
            }
            thread::sleep(Duration::from_millis(15));
        }

        // Only emit synthetic key-up for modifiers that are STILL physically held after timeout.
        let mut stuck_releases: Vec<INPUT> = Vec::new();
        for vk in [
            VK_LMENU,
            VK_RMENU,
            VK_LSHIFT,
            VK_RSHIFT,
            VK_LCONTROL,
            VK_RCONTROL,
        ] {
            if is_vk_down(vk) {
                stuck_releases.push(key_input(vk, KEYEVENTF_KEYUP));
            }
        }

        if !stuck_releases.is_empty() {
            unsafe {
                SendInput(
                    stuck_releases.len() as u32,
                    stuck_releases.as_ptr(),
                    std::mem::size_of::<INPUT>() as i32,
                );
            }
        }

        thread::sleep(Duration::from_millis(25));
    }

    #[cfg(not(windows))]
    {
        thread::sleep(Duration::from_millis(max_wait_ms.min(180)));
    }
}

#[cfg(windows)]
fn key_input(vk: u16, flags: u32) -> INPUT {
    let scan = unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) as u16 };
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: scan,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

#[cfg(windows)]
fn send_single_input(input: INPUT) -> Result<(), String> {
    let sent = unsafe { SendInput(1, &input as *const INPUT, std::mem::size_of::<INPUT>() as i32) };
    if sent != 1 {
        return Err("Windows SendInput failed to inject keyboard event.".to_string());
    }
    Ok(())
}

#[cfg(windows)]
fn send_ctrl_chord(vk_key: u16) -> Result<(), String> {
    // Stagger key-down / key-up events with hardware scan codes so Chromium/Electron/IME apps
    // (such as Antigravity, VS Code, Chrome, Windows Terminal) reliably register Ctrl+C / Ctrl+V.
    send_single_input(key_input(VK_LCONTROL, 0))?;
    thread::sleep(Duration::from_millis(12));

    let key_down = send_single_input(key_input(vk_key, 0));
    thread::sleep(Duration::from_millis(18));
    let key_up = send_single_input(key_input(vk_key, KEYEVENTF_KEYUP));
    thread::sleep(Duration::from_millis(12));
    let ctrl_up = send_single_input(key_input(VK_LCONTROL, KEYEVENTF_KEYUP));

    key_down?;
    key_up?;
    ctrl_up?;
    Ok(())
}

/// Simulates Ctrl+C (Windows) or Cmd+C (macOS) in the currently focused window.
pub fn simulate_copy() -> Result<(), String> {
    #[cfg(windows)]
    {
        // 'C' virtual-key code is 0x43
        send_ctrl_chord(0x43)
    }

    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("osascript")
            .args([
                "-e",
                r#"tell application "System Events" to keystroke "c" using command down"#,
            ])
            .status()
            .map_err(|e| format!("Failed to run osascript: {e}"))?;
        if status.success() {
            Ok(())
        } else {
            Err("macOS Accessibility permission may be required for keystroke simulation.".into())
        }
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    {
        Err("Key simulation is not supported on this platform.".to_string())
    }
}

/// Simulates Ctrl+V (Windows) or Cmd+V (macOS) in the currently focused window.
pub fn simulate_paste() -> Result<(), String> {
    #[cfg(windows)]
    {
        // 'V' virtual-key code is 0x56
        send_ctrl_chord(0x56)
    }

    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("osascript")
            .args([
                "-e",
                r#"tell application "System Events" to keystroke "v" using command down"#,
            ])
            .status()
            .map_err(|e| format!("Failed to run osascript: {e}"))?;
        if status.success() {
            Ok(())
        } else {
            Err("macOS Accessibility permission may be required for paste simulation.".into())
        }
    }

    #[cfg(not(any(windows, target_os = "macos")))]
    {
        Err("Paste simulation is not supported on this platform.".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_windows_shell_and_tray_classes() {
        assert!(is_shell_window_class("Shell_TrayWnd"));
        assert!(is_shell_window_class("shell_secondarytraywnd"));
        assert!(is_shell_window_class("NotifyIconOverflowWindow"));
        assert!(is_shell_window_class("Progman"));
        assert!(is_shell_window_class("WorkerW"));
        assert!(!is_shell_window_class("Chrome_WidgetWin_1"));
        assert!(!is_shell_window_class("Notepad"));
    }

    #[test]
    fn filters_own_pid_and_shell_windows_while_accepting_external_apps() {
        let self_pid = 4242;
        // Reject own process windows (orb, main, child WebView2)
        assert!(!is_external_window_allowed(
            0x1001,
            self_pid,
            self_pid,
            "WRY_WINDOW"
        ));
        assert!(!is_external_window_allowed(
            0x1002,
            self_pid,
            self_pid,
            "Chrome_WidgetWin_1"
        ));
        // Reject invalid HWND or zero PID
        assert!(!is_external_window_allowed(0, 9999, self_pid, "Notepad"));
        assert!(!is_external_window_allowed(0x2001, 0, self_pid, "Notepad"));
        // Reject shell / taskbar / desktop hosts
        assert!(!is_external_window_allowed(
            0x3001,
            1000,
            self_pid,
            "Shell_TrayWnd"
        ));
        assert!(!is_external_window_allowed(
            0x3002,
            1000,
            self_pid,
            "Progman"
        ));
        // Accept external IDE / Antigravity / Notepad / Terminal windows
        assert!(is_external_window_allowed(
            0x4001,
            8888,
            self_pid,
            "Chrome_WidgetWin_1"
        ));
        assert!(is_external_window_allowed(
            0x4002,
            7777,
            self_pid,
            "Notepad"
        ));
    }
}
