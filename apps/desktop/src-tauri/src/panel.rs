//! The tray panel: a small window that opens next to the tray icon when it
//! is clicked, like the panels of other sync apps, and hides when it loses
//! focus. It sits above the icon when the taskbar is at the bottom of the
//! screen, below it when the taskbar or menu bar is at the top.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, Position, Rect, Runtime, Size, WebviewWindow,
};

pub const PANEL_WINDOW: &str = "panel";
/// Space between the icon (or the taskbar) and the panel.
const GAP: f64 = 8.0;
/// A click on the icon also takes focus from the panel, which hides it
/// just before the click arrives; that click should not open it again.
const REOPEN_GRACE: Duration = Duration::from_millis(300);

#[derive(Default)]
pub struct Panel {
    hidden_at: Mutex<Option<Instant>>,
}

/// A rectangle in physical pixels.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Area {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// Where to put a panel of `size` (width, height) for a tray icon at `icon`,
/// on a screen whose usable area is `work`.
pub fn place(icon: Area, size: (f64, f64), work: Area) -> (f64, f64) {
    let (width, height) = size;
    let centre_x = icon.x + icon.width / 2.0;
    let mut x = centre_x - width / 2.0;
    // The icon in the lower half of the screen: the taskbar is at the
    // bottom, so open upwards.
    let mut y = if icon.y + icon.height / 2.0 > work.y + work.height / 2.0 {
        (icon.y - height - GAP).min(work.y + work.height - height - GAP)
    } else {
        (icon.y + icon.height + GAP).max(work.y + GAP)
    };
    x = x.clamp(
        work.x + GAP,
        (work.x + work.width - width - GAP).max(work.x + GAP),
    );
    y = y.clamp(work.y, (work.y + work.height - height).max(work.y));
    (x, y)
}

fn physical(rect: &Rect, scale: f64) -> Area {
    let (x, y) = match rect.position {
        Position::Physical(p) => (p.x as f64, p.y as f64),
        Position::Logical(p) => (p.x * scale, p.y * scale),
    };
    let (width, height) = match rect.size {
        Size::Physical(s) => (s.width as f64, s.height as f64),
        Size::Logical(s) => (s.width * scale, s.height * scale),
    };
    Area {
        x,
        y,
        width,
        height,
    }
}

/// Opens the panel by the icon at `icon`, or closes it if it is open.
pub fn toggle<R: Runtime>(app: &AppHandle<R>, icon: &Rect) {
    let Some(panel) = app.get_webview_window(PANEL_WINDOW) else {
        return;
    };
    if panel.is_visible().unwrap_or(false) {
        hide(app);
        return;
    }
    let recently_hidden = app
        .state::<Panel>()
        .hidden_at
        .lock()
        .unwrap()
        .is_some_and(|at| at.elapsed() < REOPEN_GRACE);
    if recently_hidden {
        return;
    }
    show(app, &panel, icon);
}

fn show<R: Runtime>(app: &AppHandle<R>, panel: &WebviewWindow<R>, icon: &Rect) {
    let scale = panel.scale_factor().unwrap_or(1.0);
    let icon = physical(icon, scale);
    let work = app
        .monitor_from_point(icon.x, icon.y)
        .ok()
        .flatten()
        .map(|monitor| {
            let area = monitor.work_area();
            Area {
                x: area.position.x as f64,
                y: area.position.y as f64,
                width: area.size.width as f64,
                height: area.size.height as f64,
            }
        });
    if let (Some(work), Ok(size)) = (work, panel.outer_size()) {
        let (x, y) = place(icon, (size.width as f64, size.height as f64), work);
        let _ = panel.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
    }
    let _ = panel.show();
    let _ = panel.set_focus();
    let _ = app.emit_to(PANEL_WINDOW, "panel-shown", ());
}

pub fn hide<R: Runtime>(app: &AppHandle<R>) {
    if let Some(panel) = app.get_webview_window(PANEL_WINDOW) {
        let _ = panel.hide();
    }
    *app.state::<Panel>().hidden_at.lock().unwrap() = Some(Instant::now());
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Area = Area {
        x: 0.0,
        y: 0.0,
        width: 1920.0,
        height: 1032.0, // 1080 less a 48 px taskbar at the bottom
    };

    #[test]
    fn opens_above_an_icon_in_a_bottom_taskbar() {
        let icon = Area {
            x: 1700.0,
            y: 1040.0,
            width: 32.0,
            height: 32.0,
        };
        let (x, y) = place(icon, (360.0, 520.0), SCREEN);
        assert_eq!(x, 1536.0); // centred on the icon
        assert_eq!(y, 1032.0 - 520.0 - GAP); // just above the taskbar
    }

    #[test]
    fn stays_on_screen_at_the_right_edge() {
        let icon = Area {
            x: 1890.0,
            y: 1040.0,
            width: 24.0,
            height: 24.0,
        };
        let (x, _) = place(icon, (360.0, 520.0), SCREEN);
        assert_eq!(x, 1920.0 - 360.0 - GAP);
    }

    #[test]
    fn opens_below_an_icon_in_a_top_menu_bar() {
        let work = Area {
            x: 0.0,
            y: 50.0,
            width: 2880.0,
            height: 1750.0,
        };
        let icon = Area {
            x: 2400.0,
            y: 0.0,
            width: 44.0,
            height: 48.0,
        };
        let (x, y) = place(icon, (720.0, 1040.0), work);
        assert_eq!(x, 2062.0);
        assert_eq!(y, 58.0); // below the menu bar, not over it
    }
}
