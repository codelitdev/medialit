//! Self-update through the Tauri updater. The app looks for a new version a
//! minute after it starts and then every few hours, downloads it in the
//! background and offers "Restart to update" in the tray menu. Updates are
//! signed with the key in `tauri.conf.json`; the updater refuses anything
//! else. Installing stops the sync service first, so the installer can
//! replace it, and the installer starts the app again when it is done.

use std::sync::Mutex;
use std::time::Duration;

use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_updater::{Update, UpdaterExt};

/// Wait this long after start, so starting at login stays light.
pub const FIRST_CHECK_AFTER: Duration = Duration::from_secs(60);
/// Then look again this often while the app runs.
pub const CHECK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);

#[derive(Default)]
pub struct Updates {
    /// A downloaded update, ready to install.
    ready: Mutex<Option<(Update, Vec<u8>)>>,
    /// Set while a check runs, so a menu click does not start a second one.
    checking: Mutex<bool>,
}

/// What a check found.
pub enum Found {
    /// A new version is downloaded and ready to install.
    Ready(String),
    /// This is the newest version.
    UpToDate,
    /// A check was already running.
    Busy,
}

/// The version of the update waiting to be installed, if any.
pub fn ready_version<R: Runtime>(app: &AppHandle<R>) -> Option<String> {
    app.state::<Updates>()
        .ready
        .lock()
        .unwrap()
        .as_ref()
        .map(|(update, _)| update.version.clone())
}

/// Looks for a newer version and downloads it.
pub async fn check<R: Runtime>(app: &AppHandle<R>) -> Result<Found, String> {
    if let Some(version) = ready_version(app) {
        return Ok(Found::Ready(version));
    }
    {
        let updates = app.state::<Updates>();
        let mut checking = updates.checking.lock().unwrap();
        if *checking {
            return Ok(Found::Busy);
        }
        *checking = true;
    }
    let result = download(app).await;
    *app.state::<Updates>().checking.lock().unwrap() = false;
    result
}

async fn download<R: Runtime>(app: &AppHandle<R>) -> Result<Found, String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        return Ok(Found::UpToDate);
    };
    // The signature is checked here, against the public key in the config.
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    let version = update.version.clone();
    *app.state::<Updates>().ready.lock().unwrap() = Some((update, bytes));
    Ok(Found::Ready(version))
}

/// Installs the downloaded update. On Windows the installer takes over and
/// this process exits; on macOS the app restarts into the new version.
/// `stop` runs first, once an update is known to be there.
pub fn install<R: Runtime>(app: &AppHandle<R>, stop: impl FnOnce()) -> Result<(), String> {
    let Some((update, bytes)) = app.state::<Updates>().ready.lock().unwrap().take() else {
        return Err("No update is ready".into());
    };
    stop();
    update.install(&bytes).map_err(|e| e.to_string())?;
    app.restart();
}
