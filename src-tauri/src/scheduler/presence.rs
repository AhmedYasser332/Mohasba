/// Cross-platform OS user presence & lock-screen detection.
/// Polled STRICTLY when an alarm candidate is actually due (never every 1s).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PresenceSample {
    pub active: bool,
    pub locked: bool,
    pub idle_sec: u64,
}

pub fn is_user_active(idle_threshold_sec: u64) -> bool {
    let sample = sample_user_presence();
    !sample.locked && sample.idle_sec < idle_threshold_sec
}

pub fn sample_user_presence() -> PresenceSample {
    #[cfg(target_os = "windows")]
    {
        windows_impl::sample_presence()
    }
    #[cfg(target_os = "macos")]
    {
        macos_impl::sample_presence()
    }
    #[cfg(target_os = "linux")]
    {
        linux_impl::sample_presence()
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        PresenceSample {
            active: true,
            locked: false,
            idle_sec: 0,
        }
    }
}

#[cfg(target_os = "windows")]
mod windows_impl {
    use super::PresenceSample;
    use windows_sys::Win32::System::StationsAndDesktops::{
        CloseDesktop, OpenInputDesktop, DESKTOP_READOBJECTS, HDESK,
    };
    use windows_sys::Win32::System::SystemInformation::GetTickCount64;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};

    /// RAII guard guaranteeing `CloseDesktop` is always invoked (zero Win32 handle leaks).
    struct InputDesktopGuard(HDESK);

    impl Drop for InputDesktopGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: `self.0` is a non-null `HDESK` handle obtained from `OpenInputDesktop`
                // and exclusively owned by `InputDesktopGuard`, so closing it once on drop is valid.
                unsafe {
                    CloseDesktop(self.0);
                }
            }
        }
    }

    pub fn is_workstation_locked() -> bool {
        // SAFETY: `OpenInputDesktop` takes value flags with no borrowed pointers and returns
        // either a valid owned desktop handle or NULL, which we check immediately below.
        let hdesk = unsafe { OpenInputDesktop(0, 0, DESKTOP_READOBJECTS) };
        if hdesk.is_null() {
            // Unable to open interactive input desktop -> Winlogon / lock screen / UAC active
            return true;
        }
        let _guard = InputDesktopGuard(hdesk);
        false
    }

    pub fn get_idle_seconds() -> u64 {
        let mut lii = LASTINPUTINFO {
            cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
            dwTime: 0,
        };
        // SAFETY: `lii` is stack-allocated with `cbSize` initialized to `size_of::<LASTINPUTINFO>()`,
        // satisfying the Win32 `GetLastInputInfo` contract.
        let ok = unsafe { GetLastInputInfo(&mut lii) };
        if ok == 0 {
            return 0;
        }
        // Use 32-bit wrapping subtraction against lower 32 bits of GetTickCount64
        // so Windows Fast Startup uptime > 49.7 days never underflows or wraps badly.
        // SAFETY: `GetTickCount64` takes no arguments and has no preconditions.
        let now_tick32 = unsafe { GetTickCount64() } as u32;
        let idle_ms = now_tick32.wrapping_sub(lii.dwTime) as u64;
        idle_ms / 1000
    }

    pub fn sample_presence() -> PresenceSample {
        let locked = is_workstation_locked();
        let idle_sec = get_idle_seconds();
        PresenceSample {
            active: !locked,
            locked,
            idle_sec,
        }
    }
}

#[cfg(target_os = "macos")]
mod macos_impl {
    use super::PresenceSample;
    use std::ffi::{c_char, c_ulong, c_void};

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(state_id: i32, event_type: u32) -> f64;
        fn CGSessionCopyCurrentDictionary() -> *const c_void;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringCreateWithCString(
            alloc: *const c_void,
            c_str: *const c_char,
            encoding: u32,
        ) -> *const c_void;
        fn CFDictionaryGetValue(dict: *const c_void, key: *const c_void) -> *const c_void;
        fn CFBooleanGetTypeID() -> c_ulong;
        fn CFGetTypeID(cf: *const c_void) -> c_ulong;
        fn CFBooleanGetValue(boolean: *const c_void) -> u8;
        fn CFRelease(cf: *const c_void);
    }

    /// RAII guard for owned CoreFoundation objects (`Create` / `Copy` rule).
    struct CfGuard(*const c_void);

    impl Drop for CfGuard {
        fn drop(&mut self) {
            if !self.0.is_null() {
                // SAFETY: `self.0` is an owned non-null CoreFoundation reference created via a
                // `Create`/`Copy` API and released exactly once when `CfGuard` drops.
                unsafe {
                    CFRelease(self.0);
                }
            }
        }
    }

    const K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION: i32 = 0;
    const K_CG_ANY_INPUT_EVENT_TYPE: u32 = u32::MAX;
    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;

    fn is_screen_locked() -> bool {
        // SAFETY: CoreGraphics/CoreFoundation C functions are invoked with valid NUL-terminated
        // UTF-8 C strings; returned owned refs are wrapped in `CfGuard` and borrowed `val` is
        // checked for null and verified to be a `CFBoolean` before calling `CFBooleanGetValue`.
        unsafe {
            let dict = CGSessionCopyCurrentDictionary();
            if dict.is_null() {
                return false;
            }
            let _dict_guard = CfGuard(dict);
            let key = CFStringCreateWithCString(
                std::ptr::null(),
                c"CGSSessionScreenIsLocked".as_ptr(),
                K_CF_STRING_ENCODING_UTF8,
            );
            if key.is_null() {
                return false;
            }
            let _key_guard = CfGuard(key);
            let val = CFDictionaryGetValue(dict, key);
            !val.is_null() && CFGetTypeID(val) == CFBooleanGetTypeID() && CFBooleanGetValue(val) != 0
        }
    }

    pub fn sample_presence() -> PresenceSample {
        let locked = is_screen_locked();
        // SAFETY: `CGEventSourceSecondsSinceLastEventType` accepts integer constants with no
        // pointer arguments and returns an `f64` duration.
        let secs = unsafe {
            CGEventSourceSecondsSinceLastEventType(
                K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION,
                K_CG_ANY_INPUT_EVENT_TYPE,
            )
        };
        let idle_sec = if !secs.is_finite() || secs < 0.0 {
            0
        } else {
            secs as u64
        };
        PresenceSample {
            active: !locked,
            locked,
            idle_sec,
        }
    }
}

#[cfg(target_os = "linux")]
mod linux_impl {
    use super::PresenceSample;
    use std::process::Command;

    fn query_dbus_screensaver_active() -> Option<bool> {
        let output = Command::new("dbus-send")
            .args([
                "--session",
                "--reply-timeout=1000",
                "--print-reply=literal",
                "--dest=org.freedesktop.ScreenSaver",
                "/ScreenSaver",
                "org.freedesktop.ScreenSaver.GetActive",
            ])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        if stdout.contains("true") {
            Some(true)
        } else if stdout.contains("false") {
            Some(false)
        } else {
            None
        }
    }

    fn query_dbus_idle_seconds() -> Option<u64> {
        let output = Command::new("dbus-send")
            .args([
                "--session",
                "--reply-timeout=1000",
                "--print-reply=literal",
                "--dest=org.freedesktop.ScreenSaver",
                "/ScreenSaver",
                "org.freedesktop.ScreenSaver.GetSessionIdleTime",
            ])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        let raw_num = stdout
            .split_whitespace()
            .rev()
            .find_map(|tok| tok.parse::<u64>().ok())?;
        // org.freedesktop.ScreenSaver returns milliseconds on KDE/GNOME
        Some(raw_num / 1000)
    }

    pub fn sample_presence() -> PresenceSample {
        let locked = query_dbus_screensaver_active().unwrap_or(false);
        let idle_sec = query_dbus_idle_seconds().unwrap_or(0);
        PresenceSample {
            active: !locked,
            locked,
            idle_sec,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presence_sampling_never_panics() {
        let sample = sample_user_presence();
        assert!(sample.idle_sec < 10_000_000_000);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn wrapping_sub_handles_49_day_tick_rollover() {
        let lii_time: u32 = u32::MAX - 2_000;
        let now_tick32: u32 = 3_000;
        let idle_ms = now_tick32.wrapping_sub(lii_time);
        assert_eq!(idle_ms, 5_001);
    }
}
