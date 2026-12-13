//! The MediaLit desktop shell: a tray (Windows) or menu bar (macOS) icon and
//! a settings window around the sync sidecar. The sidecar holds the sign-in,
//! the settings and the sync engine; this side does only what needs the OS:
//! the tray, opening URLs and folders, the recycle bin or Trash,
//! notifications, start at login and updates.

mod panel;
mod updates;

use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{
    menu::{Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, Runtime, WindowEvent,
};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_shell::{
    process::{CommandChild, CommandEvent},
    ShellExt,
};

const TRAY_ID: &str = "medialit";
const SETTINGS_WINDOW: &str = "main";

#[derive(Default)]
struct Sidecar {
    child: Mutex<Option<CommandChild>>,
    /// The sidecar's latest `state` message.
    state: Mutex<Value>,
    /// What the tray menu shows now, to rebuild it only when that changes.
    tray_key: Mutex<String>,
    quitting: Mutex<bool>,
    shown_setup: Mutex<bool>,
}

/// Writes one command line to the sidecar.
fn send<R: Runtime>(app: &AppHandle<R>, message: &Value) -> Result<(), String> {
    let sidecar = app.state::<Sidecar>();
    let mut guard = sidecar.child.lock().unwrap();
    let child = guard
        .as_mut()
        .ok_or_else(|| "The sync service is not running".to_string())?;
    let mut line = serde_json::to_vec(message).map_err(|e| e.to_string())?;
    line.push(b'\n');
    child.write(&line).map_err(|e| e.to_string())
}

#[tauri::command]
fn sidecar_send(app: AppHandle, message: Value) -> Result<(), String> {
    send(&app, &message)
}

#[tauri::command]
fn sidecar_state(app: AppHandle) -> Value {
    app.state::<Sidecar>().state.lock().unwrap().clone()
}

/// The app's version and any update waiting to be installed.
#[tauri::command]
fn update_info(app: AppHandle) -> Value {
    json!({
        "version": app.package_info().version.to_string(),
        "ready": updates::ready_version(&app),
    })
}

/// Looks for an update now, for the settings window.
#[tauri::command]
async fn check_updates(app: AppHandle) -> Result<Value, String> {
    let found = updates::check(&app).await?;
    refresh_tray(&app);
    let mut info = update_info(app);
    info["upToDate"] = json!(matches!(found, updates::Found::UpToDate));
    Ok(info)
}

#[tauri::command]
fn install_update_now(app: AppHandle) {
    install_update(&app);
}

#[tauri::command]
fn show_settings_window(app: AppHandle) {
    show_settings(&app);
}

#[tauri::command]
fn hide_panel(app: AppHandle) {
    panel::hide(&app);
}

/// Shows a file selected in its folder.
#[tauri::command]
fn reveal_file(app: AppHandle, path: String) -> Result<(), String> {
    app.opener()
        .reveal_item_in_dir(path)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn open_folder(app: AppHandle, path: String) -> Result<(), String> {
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn open_url(app: AppHandle, url: String) -> Result<(), String> {
    open_web_url(&app, &url)
}

fn open_web_url<R: Runtime>(app: &AppHandle<R>, url: &str) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err(format!("Not a web address: {url}"));
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

fn start_sidecar<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
    let (mut events, child) = app
        .shell()
        .sidecar("medialit-sync")
        .map_err(|e| e.to_string())?
        .args(["--data-dir", &data_dir.to_string_lossy()])
        .spawn()
        .map_err(|e| e.to_string())?;
    *app.state::<Sidecar>().child.lock().unwrap() = Some(child);

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut buffer = String::new();
        while let Some(event) = events.recv().await {
            match event {
                CommandEvent::Stdout(bytes) => {
                    buffer.push_str(&String::from_utf8_lossy(&bytes));
                    // Events may or may not end in a newline: a complete JSON
                    // object is a complete message either way.
                    if !buffer.ends_with('\n') && serde_json::from_str::<Value>(&buffer).is_ok() {
                        buffer.push('\n');
                    }
                    while let Some(end) = buffer.find('\n') {
                        let line: String = buffer.drain(..=end).collect();
                        let line = line.trim();
                        if line.is_empty() {
                            continue;
                        }
                        match serde_json::from_str::<Value>(line) {
                            Ok(message) => on_message(&app, message),
                            Err(error) => eprintln!("sidecar: unreadable line ({error}): {line}"),
                        }
                    }
                }
                CommandEvent::Stderr(bytes) => {
                    eprintln!("sidecar: {}", String::from_utf8_lossy(&bytes).trim_end());
                }
                CommandEvent::Terminated(payload) => {
                    *app.state::<Sidecar>().child.lock().unwrap() = None;
                    if *app.state::<Sidecar>().quitting.lock().unwrap() {
                        break;
                    }
                    eprintln!("sidecar exited ({:?}); restarting", payload.code);
                    tauri::async_runtime::spawn_blocking(|| {
                        std::thread::sleep(Duration::from_secs(2))
                    })
                    .await
                    .ok();
                    if let Err(error) = start_sidecar(&app) {
                        eprintln!("could not restart the sidecar: {error}");
                    }
                    break;
                }
                _ => {}
            }
        }
    });
    Ok(())
}

fn on_message<R: Runtime>(app: &AppHandle<R>, message: Value) {
    match message["type"].as_str() {
        Some("state") => {
            let state = message["state"].clone();
            *app.state::<Sidecar>().state.lock().unwrap() = state.clone();
            update_tray(app, &state);
            let _ = app.emit("sidecar-state", &state);
            // First run, or signed out: open the settings window once.
            let status = state["status"]["state"].as_str().unwrap_or("");
            if status == "signed-out" || status == "setup" {
                let sidecar = app.state::<Sidecar>();
                let first = {
                    let mut shown = sidecar.shown_setup.lock().unwrap();
                    let first = !*shown;
                    *shown = true;
                    first
                };
                if first {
                    show_settings(app);
                }
            }
        }
        Some("result") => {
            let _ = app.emit("sidecar-result", &message);
        }
        Some("request") => {
            let id = message["id"].clone();
            let path = message["path"].as_str().unwrap_or_default().to_string();
            let app = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let reply = match message["kind"].as_str() {
                    // The recycle bin on Windows, the Trash on macOS.
                    Some("trash") => match move_to_trash(&path) {
                        Ok(()) => json!({ "cmd": "reply", "id": id, "ok": true }),
                        Err(error) => {
                            json!({ "cmd": "reply", "id": id, "ok": false, "error": error.to_string() })
                        }
                    },
                    other => {
                        json!({ "cmd": "reply", "id": id, "ok": false, "error": format!("Unknown request {other:?}") })
                    }
                };
                let _ = send(&app, &reply);
            });
        }
        Some("openUrl") => {
            if let Some(url) = message["url"].as_str() {
                if let Err(error) = open_web_url(app, url) {
                    eprintln!("could not open {url}: {error}");
                }
            }
        }
        Some("notify") => {
            let _ = app
                .notification()
                .builder()
                .title(message["title"].as_str().unwrap_or("MediaLit"))
                .body(message["body"].as_str().unwrap_or(""))
                .show();
        }
        _ => {}
    }
}

/// Moves a file to the recycle bin on Windows, the Trash on macOS.
fn move_to_trash(path: &str) -> Result<(), trash::Error> {
    #[cfg(target_os = "macos")]
    {
        // The default asks Finder through AppleScript, which needs a
        // permission prompt and plays Finder's sound for every file.
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        let mut context = trash::TrashContext::default();
        context.set_delete_method(DeleteMethod::NsFileManager);
        context.delete(path)
    }
    #[cfg(not(target_os = "macos"))]
    trash::delete(path)
}

/// The tray icon: the app icon on Windows; on macOS a template image, which
/// the menu bar tints to suit a light or dark menu bar.
fn with_tray_icon<R: Runtime>(
    tray: TrayIconBuilder<R>,
    app: &tauri::App<R>,
) -> tauri::Result<TrayIconBuilder<R>> {
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/menu-bar.png"))?;
        Ok(tray.icon_templated(icon))
    }
    #[cfg(not(target_os = "macos"))]
    Ok(tray.icon(app.default_window_icon().cloned().expect("an app icon")))
}

/// One line for the tray tooltip and the menu's first item.
fn status_text(state: &Value) -> String {
    if let Some(busy) = state["busy"].as_str() {
        return busy.to_string();
    }
    let status = &state["status"];
    match status["state"].as_str().unwrap_or("") {
        "idle" => "Up to date".into(),
        "syncing" => {
            let done = status["done"].as_u64().unwrap_or(0);
            let total = status["total"].as_u64().unwrap_or(0);
            let bytes_total = status["bytesTotal"].as_f64().unwrap_or(0.0);
            let bytes_done = status["bytesDone"].as_f64().unwrap_or(0.0);
            if bytes_total > 0.0 {
                format!(
                    "Syncing {done} of {total} · {:.0}%",
                    (bytes_done / bytes_total * 100.0).min(100.0)
                )
            } else {
                format!("Syncing {done} of {total}")
            }
        }
        "paused" => "Paused".into(),
        "offline" => "Offline, will retry".into(),
        "error" => format!("Error: {}", status["message"].as_str().unwrap_or("unknown")),
        "signed-out" => "Signed out".into(),
        "setup" => "Finish setting up in Settings".into(),
        _ => "Not syncing".into(),
    }
}

fn update_tray<R: Runtime>(app: &AppHandle<R>, state: &Value) {
    let text = status_text(state);
    let paused = state["settings"]["paused"].as_bool().unwrap_or(false);
    let signed_in = !state["account"].is_null();
    let has_folder = state["settings"]["localFolder"].is_string();
    let recent: Vec<String> = state["activity"]
        .as_array()
        .map(|items| items.iter().take(5).map(activity_text).collect())
        .unwrap_or_default();
    let update = updates::ready_version(app);
    let key = format!(
        "{text}|{paused}|{signed_in}|{has_folder}|{update:?}|{}",
        recent.join("|")
    );
    {
        let sidecar = app.state::<Sidecar>();
        let mut last = sidecar.tray_key.lock().unwrap();
        if *last == key {
            return;
        }
        *last = key;
    }
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    let _ = tray.set_tooltip(Some(format!("MediaLit: {text}")));
    let menu = build_menu(
        app,
        &text,
        paused,
        signed_in,
        has_folder,
        &recent,
        update.as_deref(),
    );
    if let Ok(menu) = menu {
        let _ = tray.set_menu(Some(menu));
    }
}

fn activity_text(item: &Value) -> String {
    let path = item["path"].as_str().unwrap_or("");
    let verb = match item["kind"].as_str().unwrap_or("") {
        "upload" => "Uploaded",
        "replace" => "Updated in MediaLit",
        "download" => "Downloaded",
        "move-remote" | "move-local" => "Moved",
        "trash-remote" => "Moved to MediaLit's trash",
        "trash-local" => "Moved to the trash",
        "conflict" => "Kept both copies",
        _ => "Synced",
    };
    format!("{verb}: {path}")
}

fn build_menu<R: Runtime>(
    app: &AppHandle<R>,
    status: &str,
    paused: bool,
    signed_in: bool,
    has_folder: bool,
    recent: &[String],
    update: Option<&str>,
) -> tauri::Result<Menu<R>> {
    let update_item = match update {
        Some(version) => {
            MenuItemBuilder::with_id("install-update", format!("Restart to update to {version}"))
        }
        None => MenuItemBuilder::with_id("check-updates", "Check for updates"),
    };
    let syncing = signed_in && has_folder;
    let mut activity = SubmenuBuilder::new(app, "Recent activity").enabled(!recent.is_empty());
    for (i, line) in recent.iter().enumerate() {
        activity = activity.item(
            &MenuItemBuilder::with_id(format!("activity-{i}"), line)
                .enabled(false)
                .build(app)?,
        );
    }
    MenuBuilder::new(app)
        .item(
            &MenuItemBuilder::with_id("status", status)
                .enabled(false)
                .build(app)?,
        )
        .separator()
        .item(
            &MenuItemBuilder::with_id(
                "toggle-pause",
                if paused {
                    "Resume syncing"
                } else {
                    "Pause syncing"
                },
            )
            .enabled(syncing)
            .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id("sync-now", "Sync now")
                .enabled(syncing && !paused)
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id("open-folder", "Open sync folder")
                .enabled(has_folder)
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id("open-dashboard", "Open MediaLit")
                .enabled(signed_in)
                .build(app)?,
        )
        .item(&activity.build()?)
        .separator()
        .item(&MenuItemBuilder::with_id("settings", "Settings…").build(app)?)
        .item(&update_item.build(app)?)
        .item(&MenuItemBuilder::with_id("quit", "Quit MediaLit").build(app)?)
        .build()
}

fn show_settings<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(SETTINGS_WINDOW) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Stops the sync service for good: for quitting, or so an update can
/// replace it.
fn stop_sidecar<R: Runtime>(app: &AppHandle<R>) {
    *app.state::<Sidecar>().quitting.lock().unwrap() = true;
    let _ = send(app, &json!({ "cmd": "quit" }));
    // Give the engine a moment to finish the file it is writing.
    std::thread::sleep(Duration::from_millis(500));
    if let Some(child) = app.state::<Sidecar>().child.lock().unwrap().take() {
        let _ = child.kill();
    }
}

fn quit<R: Runtime>(app: &AppHandle<R>) {
    stop_sidecar(app);
    app.exit(0);
}

fn notify<R: Runtime>(app: &AppHandle<R>, body: &str) {
    let _ = app
        .notification()
        .builder()
        .title("MediaLit")
        .body(body)
        .show();
}

/// Rebuilds the tray menu from the latest state, for changes the sidecar
/// does not report, such as an update being ready.
fn refresh_tray<R: Runtime>(app: &AppHandle<R>) {
    app.state::<Sidecar>().tray_key.lock().unwrap().clear();
    let state = app.state::<Sidecar>().state.lock().unwrap().clone();
    update_tray(app, &state);
}

/// Looks for an update. A check the user asked for always says what it
/// found; a background one speaks only when an update is ready.
async fn check_for_update<R: Runtime>(app: AppHandle<R>, asked: bool) {
    let had = updates::ready_version(&app);
    match updates::check(&app).await {
        Ok(updates::Found::Ready(version)) => {
            refresh_tray(&app);
            let _ = app.emit("update-ready", &version);
            if asked || had.is_none() {
                notify(
                    &app,
                    &format!(
                        "MediaLit {version} is ready. Choose \"Restart to update\" in the MediaLit menu to install it."
                    ),
                );
            }
        }
        Ok(updates::Found::UpToDate) if asked => notify(
            &app,
            &format!(
                "MediaLit is up to date (version {}).",
                app.package_info().version
            ),
        ),
        Ok(_) => {}
        Err(error) => {
            eprintln!("update check failed: {error}");
            if asked {
                notify(&app, "Could not check for updates. Try again later.");
            }
        }
    }
}

fn install_update<R: Runtime>(app: &AppHandle<R>) {
    if let Err(error) = updates::install(app, || stop_sidecar(app)) {
        eprintln!("update failed: {error}");
        notify(
            app,
            "The update could not be installed. MediaLit keeps running the current version.",
        );
        // Bring the sync service back if it was stopped.
        *app.state::<Sidecar>().quitting.lock().unwrap() = false;
        if app.state::<Sidecar>().child.lock().unwrap().is_none() {
            let _ = start_sidecar(app);
        }
        refresh_tray(app);
    }
}

fn on_menu<R: Runtime>(app: &AppHandle<R>, id: &str) {
    let state = app.state::<Sidecar>().state.lock().unwrap().clone();
    match id {
        "toggle-pause" => {
            let paused = state["settings"]["paused"].as_bool().unwrap_or(false);
            let _ = send(
                app,
                &json!({ "cmd": if paused { "resume" } else { "pause" } }),
            );
        }
        "sync-now" => {
            let _ = send(app, &json!({ "cmd": "syncNow" }));
        }
        "open-folder" => {
            if let Some(folder) = state["settings"]["localFolder"].as_str() {
                let _ = app.opener().open_path(folder, None::<&str>);
            }
        }
        "open-dashboard" => {
            if let Some(url) = state["account"]["dashboardUrl"].as_str() {
                let _ = open_web_url(app, url);
            }
        }
        "settings" => show_settings(app),
        "quit" => quit(app),
        "check-updates" => {
            tauri::async_runtime::spawn(check_for_update(app.clone(), true));
        }
        "install-update" => install_update(app),
        _ => {}
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_settings(app);
        }))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(Sidecar::default())
        .manage(updates::Updates::default())
        .manage(panel::Panel::default())
        .invoke_handler(tauri::generate_handler![
            sidecar_send,
            sidecar_state,
            open_folder,
            open_url,
            update_info,
            check_updates,
            install_update_now,
            show_settings_window,
            hide_panel,
            reveal_file
        ])
        .setup(|app| {
            // A menu bar app on macOS: no Dock icon.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let handle = app.handle().clone();
            let menu = build_menu(&handle, "Starting…", false, false, false, &[], None)?;
            with_tray_icon(TrayIconBuilder::with_id(TRAY_ID), app)?
                .tooltip("MediaLit")
                .menu(&menu)
                // A left click opens the panel; a right click the menu.
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        rect,
                        ..
                    } = event
                    {
                        panel::toggle(tray.app_handle(), &rect);
                    }
                })
                .build(app)?;

            // The panel goes away when the user clicks elsewhere.
            if let Some(window) = app.get_webview_window(panel::PANEL_WINDOW) {
                let app = handle.clone();
                window.on_window_event(move |event| {
                    if let WindowEvent::Focused(false) = event {
                        panel::hide(&app);
                    }
                });
            }

            // Closing the window hides it; the app keeps syncing in the tray.
            if let Some(window) = app.get_webview_window(SETTINGS_WINDOW) {
                let hide = window.clone();
                window.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = hide.hide();
                    }
                });
            }

            if let Err(error) = start_sidecar(&handle) {
                eprintln!("could not start the sync service: {error}");
            }

            // Development builds do not update themselves.
            if !cfg!(debug_assertions) {
                let app = handle.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(updates::FIRST_CHECK_AFTER);
                    loop {
                        tauri::async_runtime::block_on(check_for_update(app.clone(), false));
                        std::thread::sleep(updates::CHECK_EVERY);
                    }
                });
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the MediaLit app")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                if let Some(child) = app.state::<Sidecar>().child.lock().unwrap().take() {
                    let _ = child.kill();
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_status_lines() {
        assert_eq!(
            status_text(&json!({ "status": { "state": "idle" } })),
            "Up to date"
        );
        assert_eq!(
            status_text(&json!({ "status": { "state": "paused" } })),
            "Paused"
        );
        assert_eq!(
            status_text(&json!({ "status": { "state": "offline", "retryAt": "x" } })),
            "Offline, will retry"
        );
        assert_eq!(
            status_text(
                &json!({ "status": { "state": "syncing", "done": 1, "total": 4, "bytesDone": 50, "bytesTotal": 200 } })
            ),
            "Syncing 1 of 4 · 25%"
        );
        assert_eq!(
            status_text(&json!({ "status": { "state": "error", "message": "Disk full" } })),
            "Error: Disk full"
        );
        assert_eq!(
            status_text(&json!({ "busy": "Comparing…", "status": { "state": "idle" } })),
            "Comparing…"
        );
    }

    #[test]
    fn activity_lines() {
        assert_eq!(
            activity_text(&json!({ "kind": "trash-local", "path": "a/b.png" })),
            "Moved to the trash: a/b.png"
        );
        assert_eq!(
            activity_text(&json!({ "kind": "upload", "path": "x.txt" })),
            "Uploaded: x.txt"
        );
    }
}
