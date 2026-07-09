// The native shell: opens the window and registers the dialog + filesystem
// plugins the frontend calls into. Almost all app logic — editing, file
// handling, autosave — lives in the webview (see src/main.js). The one thing
// the webview can't do itself is hide the macOS traffic-light buttons, so that
// lives here as a command the frontend invokes.

// Hide or show the three native window buttons (close/minimize/zoom) so the
// title bar can fade out of the way while writing and slide back on demand.
// macOS-only; a no-op shim keeps the command callable on other platforms.
#[cfg(target_os = "macos")]
#[tauri::command]
fn set_titlebar_visible(window: tauri::WebviewWindow, visible: bool) -> Result<(), String> {
    use objc2_app_kit::{NSWindow, NSWindowButton};
    let win = window.clone();
    window
        .run_on_main_thread(move || {
            let Ok(ptr) = win.ns_window() else { return };
            // SAFETY: ns_window() hands back the live NSWindow for this webview,
            // and run_on_main_thread guarantees we're on the AppKit main thread.
            let ns_window: &NSWindow = unsafe { &*(ptr as *const NSWindow) };
            for button in [
                NSWindowButton::CloseButton,
                NSWindowButton::MiniaturizeButton,
                NSWindowButton::ZoomButton,
            ] {
                if let Some(b) = ns_window.standardWindowButton(button) {
                    b.setHidden(!visible);
                }
            }
        })
        .map_err(|e| e.to_string())
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
fn set_titlebar_visible(_window: tauri::WebviewWindow, _visible: bool) {}

// Files the OS asked us to open (double-click, Spotlight, "Open With…") arrive
// as a RunEvent::Opened, which can land before any window's JS is listening —
// especially on a cold launch. So we stash the paths here and let the frontend
// drain them: once on startup, and again whenever the open-file-pending signal
// fires for an already-running app.
#[derive(Default)]
struct PendingFiles(std::sync::Mutex<Vec<String>>);

#[tauri::command]
fn take_pending_files(state: tauri::State<PendingFiles>) -> Vec<String> {
    // mem::take empties the queue atomically, so if two windows race to drain it
    // only one walks away with the paths — no file opens twice.
    std::mem::take(&mut *state.0.lock().unwrap())
}

// Ask what to do about a never-saved buffer with unsaved changes, using the
// platform's own three-button alert (an NSAlert on macOS) instead of an in-app
// modal — so the prompt is the OS's to style, not ours. Returns one of "save",
// "discard", or "cancel" to the frontend (see askUnsavedChoice in main.js).
//
// Cancel is the safe default: Esc, the dialog's close box, and any result we
// don't recognize all fall through to it, so closing is never silently
// committed to either saving or discarding the work.
#[tauri::command]
async fn prompt_unsaved_changes(window: tauri::WebviewWindow) -> Result<String, String> {
    use rfd::{MessageButtons, MessageDialog, MessageDialogResult, MessageLevel};

    // NSAlert must be shown on the AppKit main thread; run_on_main_thread hops
    // there, and the channel carries the user's click back to this async task.
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .run_on_main_thread(move || {
            let result = MessageDialog::new()
                .set_level(MessageLevel::Warning)
                .set_title("Do you want to save the changes you made to this document?")
                .set_description("Your changes will be lost if you don't save them.")
                .set_buttons(MessageButtons::YesNoCancelCustom(
                    "Save…".to_owned(),
                    "Don't Save".to_owned(),
                    "Cancel".to_owned(),
                ))
                .show();
            let _ = tx.send(result);
        })
        .map_err(|e| e.to_string())?;

    let choice = match rx.recv().map_err(|e| e.to_string())? {
        MessageDialogResult::Custom(label) if label == "Save…" => "save",
        MessageDialogResult::Custom(label) if label == "Don't Save" => "discard",
        _ => "cancel",
    };
    Ok(choice.to_owned())
}

pub fn run() {
    #[allow(unused_imports)]
    use tauri::{Emitter, Manager};

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(PendingFiles::default())
        .invoke_handler(tauri::generate_handler![
            set_titlebar_visible,
            prompt_unsaved_changes,
            take_pending_files
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // macOS routes every file open — first launch or already running — to
            // this one process as a RunEvent::Opened. Queue the paths and nudge the
            // frontend; the JS side drains the queue and opens each file the same
            // way the in-app Open command does.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Opened { urls } = event {
                let paths: Vec<String> = urls
                    .iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect();
                if !paths.is_empty() {
                    app.state::<PendingFiles>().0.lock().unwrap().extend(paths);
                    let _ = app.emit("open-file-pending", ());
                }
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}
