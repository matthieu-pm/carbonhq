use cef::*;
use serde::Serialize;
use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::CString;
use std::fs;
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use tauri::{Emitter, Manager};
use tempfile::TempDir;

type Key = (i32, u32);

thread_local! {
    static DOWNLOADS: RefCell<HashMap<Key, Download>> = RefCell::default();
}

struct Download {
    session: String,
    name: String,
    file: Destination,
    progress: Option<i32>,
    callback: Option<DownloadItemCallback>,
    cancelling: bool,
}

#[derive(Serialize, Clone)]
#[serde(tag = "state", rename_all = "camelCase")]
enum Update<'a> {
    Receiving { progress: Option<i32> },
    Saved { path: &'a Path },
    Failed { error: &'a str },
    Canceled,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Event<'a> {
    session_id: &'a str,
    id: String,
    name: &'a str,
    #[serde(flatten)]
    update: Update<'a>,
}

fn publish(session_id: &str, (tab, id): Key, name: &str, update: Update<'_>) {
    if let Some(app) = super::APP.get() {
        let _ = app.emit(
            "browser_download",
            Event {
                session_id,
                id: format!("{tab}:{id}"),
                name,
                update,
            },
        );
    }
}

impl Download {
    fn publish(&self, key: Key, update: Update<'_>) {
        publish(&self.session, key, &self.name, update);
    }
}

wrap_download_handler! {
    pub(super) struct CarbonDownload {
        session: String,
        tab: i32,
    }

    impl DownloadHandler {
        fn can_download(
            &self,
            _browser: Option<&mut Browser>,
            _url: Option<&CefString>,
            _request_method: Option<&CefString>,
        ) -> i32 {
            1
        }

        fn on_before_download(
            &self,
            _browser: Option<&mut Browser>,
            item: Option<&mut DownloadItem>,
            suggested_name: Option<&CefString>,
            callback: Option<&mut BeforeDownloadCallback>,
        ) -> i32 {
            let (Some(item), Some(callback)) = (item, callback) else { return 1 };
            let key = (self.tab, item.id());
            // Chromium can restart the same download after a dropped connection.
            let retry = DOWNLOADS.with_borrow(|downloads| {
                downloads.get(&key).map(|download| {
                    (!download.cancelling).then(|| download.file.staged.to_str().map(CefString::from)).flatten()
                })
            });
            if let Some(path) = retry {
                if let Some(path) = path {
                    callback.cont(Some(&path), 0);
                }
                return 1;
            }

            let suggested = suggested_name.map(CefString::to_string).unwrap_or_default();
            let name = Path::new(&suggested)
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("download");
            let Some(app) = super::APP.get() else { return 1 };
            let file = app.path().download_dir()
                .map_err(io::Error::other)
                .and_then(|folder| Destination::prepare(folder.join(name)));
            let file = match file {
                Ok(file) => file,
                Err(error) => {
                    let error = format!("Couldn’t write to your Downloads folder. {error}");
                    publish(&self.session, key, name, Update::Failed { error: &error });
                    return 1;
                }
            };
            let Some(path) = file.staged.to_str().map(CefString::from) else {
                publish(&self.session, key, name, Update::Failed { error: "The Downloads folder path contains an unsupported file name." });
                return 1;
            };
            let download = Download {
                session: self.session.clone(),
                name: name.to_owned(),
                file,
                progress: None,
                callback: None,
                cancelling: false,
            };
            download.publish(key, Update::Receiving { progress: None });
            DOWNLOADS.with_borrow_mut(|downloads| downloads.insert(key, download));
            callback.cont(Some(&path), 0);
            1
        }

        fn on_download_updated(
            &self,
            _browser: Option<&mut Browser>,
            item: Option<&mut DownloadItem>,
            callback: Option<&mut DownloadItemCallback>,
        ) {
            let Some(item) = item.filter(|item| item.is_valid() != 0) else { return };
            let key = (self.tab, item.id());
            if item.is_complete() != 0 || item.is_interrupted() != 0 || item.is_canceled() != 0 {
                finish(key, item);
                return;
            }

            let progress = match item.percent_complete() {
                value @ 0..=100 => Some(value),
                _ => None,
            };
            let pending_cancel = DOWNLOADS.with_borrow_mut(|downloads| {
                let download = downloads.get_mut(&key)?;
                if download.callback.is_none() {
                    download.callback = callback.cloned();
                }
                if download.cancelling {
                    return download.callback.take();
                }
                if download.progress != progress {
                    download.progress = progress;
                    download.publish(key, Update::Receiving { progress });
                }
                None
            });
            if let Some(callback) = pending_cancel {
                callback.cancel();
            }
        }
    }
}

fn finish(key: Key, item: &DownloadItem) {
    let Some(download) = DOWNLOADS.with_borrow_mut(|downloads| downloads.remove(&key)) else {
        return;
    };
    if download.cancelling {
        download.publish(key, Update::Canceled);
    } else if item.is_complete() != 0 {
        let full_path = CefString::from(&item.full_path()).to_string();
        match download.file.commit(Path::new(&full_path)) {
            Ok(path) => {
                let name = path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or(&download.name);
                publish(&download.session, key, name, Update::Saved { path: &path });
            }
            Err(error) => {
                let error = format!("Couldn’t save the file. {error}");
                download.publish(key, Update::Failed { error: &error });
            }
        }
    } else {
        download.publish(
            key,
            Update::Failed {
                error: "The download was interrupted. Try downloading the file again.",
            },
        );
    }
}

struct Destination {
    path: PathBuf,
    staged: PathBuf,
    _directory: TempDir,
}

impl Destination {
    fn prepare(path: PathBuf) -> io::Result<Self> {
        let folder = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let name = path.file_name().ok_or(io::ErrorKind::InvalidInput)?;
        fs::create_dir_all(folder)?;
        // CEF writes directly to its target path. A sibling staging directory
        // lets us publish the complete file with a same-volume rename.
        let directory = tempfile::Builder::new()
            .prefix(".carbon-download-")
            .tempdir_in(folder)?;
        let staged = directory.path().join(name);
        Ok(Self {
            path,
            staged,
            _directory: directory,
        })
    }

    fn commit(&self, cef_path: &Path) -> io::Result<PathBuf> {
        if cef_path != self.staged {
            return Err(io::Error::other(
                "Chromium returned an unexpected download path.",
            ));
        }
        let from = CString::new(self.staged.as_os_str().as_bytes())?;
        let mut path = self.path.clone();
        let stem = self
            .path
            .file_stem()
            .and_then(|name| name.to_str())
            .ok_or(io::ErrorKind::InvalidInput)?;
        let extension = self
            .path
            .extension()
            .and_then(|extension| extension.to_str());
        let mut copy = 0_u64;
        loop {
            let to = CString::new(path.as_os_str().as_bytes())?;
            if unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_EXCL) } == 0 {
                return Ok(path);
            }
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::AlreadyExists {
                return Err(error);
            }
            copy += 1;
            let name = match extension {
                Some(ext) => format!("{stem} ({copy}).{ext}"),
                None => format!("{stem} ({copy})"),
            };
            path.set_file_name(name);
        }
    }
}

/// Keeps Chromium's callbacks alive while an unseen tab has a pending download.
pub(super) fn active(tab: i32) -> bool {
    DOWNLOADS.with_borrow(|downloads| downloads.keys().any(|key| key.0 == tab))
}

/// Cancels an active download that belongs to the requesting browser session.
pub(super) fn cancel(session_id: String, id: String) -> Result<(), String> {
    let (tab, id) = id.split_once(':').ok_or("Invalid download ID")?;
    let key = (
        tab.parse::<i32>().map_err(|_| "Invalid download ID")?,
        id.parse::<u32>().map_err(|_| "Invalid download ID")?,
    );
    super::on_main(move || {
        let callback = DOWNLOADS.with_borrow_mut(|downloads| {
            let download = downloads
                .get_mut(&key)
                .filter(|download| download.session == session_id)?;
            download.cancelling = true;
            download.callback.take()
        });
        if let Some(callback) = callback {
            callback.cancel();
        }
    })
}

/// CEF stops sending download updates when the originating browser closes.
pub(super) fn close_tab(tab: i32) {
    let closing = DOWNLOADS.with_borrow_mut(|downloads| {
        downloads
            .extract_if(|key, _| key.0 == tab)
            .collect::<Vec<_>>()
    });
    for (key, download) in closing {
        if let Some(callback) = &download.callback {
            callback.cancel();
        }
        let update = if download.cancelling {
            Update::Canceled
        } else {
            Update::Failed {
                error: "The browser tab closed before the download finished.",
            }
        };
        download.publish(key, update);
    }
}

/// Removes in-progress files before Carbon exits without running destructors.
pub(super) fn shutdown() {
    drop(DOWNLOADS.with_borrow_mut(std::mem::take));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_completed_transfer_creates_a_file_in_downloads() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Downloads/report.txt");

        let incomplete = Destination::prepare(path.clone()).unwrap();
        fs::write(&incomplete.staged, "incomplete").unwrap();
        let staged = incomplete.staged.clone();
        drop(incomplete);
        assert!(!staged.exists());
        assert!(!path.exists());

        let complete = Destination::prepare(path.clone()).unwrap();
        fs::write(&complete.staged, "complete").unwrap();
        let saved = complete.commit(&complete.staged).unwrap();
        assert_eq!(saved, path);
        assert_eq!(fs::read_to_string(path).unwrap(), "complete");
    }

    #[test]
    fn concurrent_downloads_of_the_same_name_preserve_existing_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("résumé.txt");
        let first = Destination::prepare(path.clone()).unwrap();
        let second = Destination::prepare(path.clone()).unwrap();
        fs::write(&first.staged, "first").unwrap();
        fs::write(&second.staged, "second").unwrap();
        fs::write(&path, "original").unwrap();

        let first_path = first.commit(&first.staged).unwrap();
        let second_path = second.commit(&second.staged).unwrap();
        assert_eq!(first_path, dir.path().join("résumé (1).txt"));
        assert_eq!(second_path, dir.path().join("résumé (2).txt"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "original");
        assert_eq!(fs::read_to_string(first_path).unwrap(), "first");
        assert_eq!(fs::read_to_string(second_path).unwrap(), "second");
    }
}
