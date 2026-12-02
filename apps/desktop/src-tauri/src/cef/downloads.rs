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

#[derive(Default)]
struct Downloads {
    items: HashMap<Key, Download>,
    closing: HashMap<i32, Box<dyn FnOnce()>>,
}

thread_local! {
    static DOWNLOADS: RefCell<Downloads> = RefCell::default();
}

struct Download {
    session: String,
    name: String,
    file: Destination,
    progress: Option<i32>,
    callback: Option<DownloadItemCallback>,
    stop: Option<Stop>,
}

#[derive(Clone, Copy)]
enum Stop {
    Cancel,
    TabClosed,
}

impl Stop {
    fn update(self) -> Update<'static> {
        match self {
            Self::Cancel => Update::Canceled,
            Self::TabClosed => Update::Failed {
                error: "The browser tab closed before the download finished.",
            },
        }
    }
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

    fn request_stop(&mut self, reason: Stop) -> Option<DownloadItemCallback> {
        self.stop.get_or_insert(reason);
        self.callback.take()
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
            if DOWNLOADS.with_borrow(|downloads| downloads.closing.contains_key(&self.tab)) {
                return 1;
            }
            // Chromium can restart the same download after a dropped connection.
            let retry = DOWNLOADS.with_borrow(|downloads| {
                downloads.items.get(&key).map(|download| {
                    download.file.staged.to_str()
                        .filter(|_| download.stop.is_none())
                        .map(CefString::from)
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
                stop: None,
            };
            download.publish(key, Update::Receiving { progress: None });
            DOWNLOADS.with_borrow_mut(|downloads| downloads.items.insert(key, download));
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
                let download = downloads.items.get_mut(&key)?;
                if download.callback.is_none() {
                    download.callback = callback.cloned();
                }
                if download.stop.is_some() {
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
    let Some(download) = DOWNLOADS.with_borrow_mut(|downloads| downloads.items.remove(&key)) else {
        return;
    };
    if let Some(reason) = download.stop {
        download.publish(key, reason.update());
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
    drop(download);
    let tab = key.0;
    if DOWNLOADS.with_borrow(|downloads| downloads.closing.contains_key(&tab)) {
        let _ = super::on_main(move || close_if_ready(tab));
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
        let mut stem = self
            .path
            .file_stem()
            .and_then(|name| name.to_str())
            .ok_or(io::ErrorKind::InvalidInput)?;
        let mut extension = self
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
            match error.raw_os_error() {
                Some(libc::EEXIST) => copy += 1,
                Some(libc::ENAMETOOLONG) if copy > 0 => {
                    if let Some((end, _)) = stem.char_indices().next_back() {
                        stem = &stem[..end];
                    } else if let Some(ext) = extension {
                        extension = ext.char_indices().next_back().map(|(end, _)| &ext[..end]);
                    } else {
                        return Err(error);
                    }
                }
                _ => return Err(error),
            }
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
    DOWNLOADS.with_borrow(|downloads| downloads.items.keys().any(|key| key.0 == tab))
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
                .items
                .get_mut(&key)
                .filter(|download| download.session == session_id)?;
            download.request_stop(Stop::Cancel)
        });
        if let Some(callback) = callback {
            callback.cancel();
        }
    })
}

/// Keep the native view attached until Chromium has acknowledged cancellation.
pub(super) fn close_after_downloads(tab: i32, close: impl FnOnce() + 'static) {
    let (previous, callbacks) = DOWNLOADS.with_borrow_mut(|downloads| {
        let previous = downloads.closing.insert(tab, Box::new(close));
        let callbacks = downloads
            .items
            .iter_mut()
            .filter(|(key, _)| key.0 == tab)
            .filter_map(|(_, download)| download.request_stop(Stop::TabClosed))
            .collect::<Vec<_>>();
        (previous, callbacks)
    });
    drop(previous);
    for callback in callbacks {
        callback.cancel();
    }
    close_if_ready(tab);
}

fn close_if_ready(tab: i32) {
    if !active(tab) {
        let close = DOWNLOADS.with_borrow_mut(|downloads| downloads.closing.remove(&tab));
        if let Some(close) = close {
            close();
        }
    }
}

/// Handles a browser destroyed without waiting for its native view to close.
pub(super) fn close_tab(tab: i32) {
    let (close, closing) = DOWNLOADS.with_borrow_mut(|downloads| {
        let close = downloads.closing.remove(&tab);
        let closing = downloads
            .items
            .extract_if(|key, _| key.0 == tab)
            .collect::<Vec<_>>();
        (close, closing)
    });
    drop(close);
    for (key, mut download) in closing {
        if let Some(callback) = download.request_stop(Stop::TabClosed) {
            callback.cancel();
        }
        download.publish(key, download.stop.unwrap_or(Stop::TabClosed).update());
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
    #[test]
    fn adding_a_suffix_to_a_max_length_name_keeps_the_extension() {
        let dir = tempfile::tempdir().unwrap();
        let stem = "a".repeat(251);
        let path = dir.path().join(format!("{stem}.txt"));
        fs::write(&path, "original").unwrap();

        let download = Destination::prepare(path.clone()).unwrap();
        fs::write(&download.staged, "duplicate").unwrap();
        let saved = download.commit(&download.staged).unwrap();

        assert_eq!(saved, dir.path().join(format!("{} (1).txt", &stem[..247])));
        assert_eq!(fs::read_to_string(path).unwrap(), "original");
        assert_eq!(fs::read_to_string(saved).unwrap(), "duplicate");
    }
}
