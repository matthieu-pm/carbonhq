use anyhow::{ensure, Context, Result};
use rustix::fs::{mkdirat, open, openat, unlinkat, AtFlags, Mode, OFlags};
use std::{fs::File, io::Write, os::fd::OwnedFd, path::Path};

const MAX_BYTES: usize = 16 << 20;

pub(crate) struct PendingMedia {
    pub path: String,
    directory: OwnedFd,
    name: String,
    retained: bool,
}

impl PendingMedia {
    /// Keep the file only once its canvas edit has committed.
    pub(crate) fn retain(mut self) -> String {
        self.retained = true;
        self.path.clone()
    }
}

impl Drop for PendingMedia {
    fn drop(&mut self) {
        if !self.retained {
            let _ = unlinkat(&self.directory, self.name.as_str(), AtFlags::empty());
        }
    }
}

/// Walk fixed directory components by descriptor so project media never follows a symlink.
pub(crate) fn write_png(root: &Path, bytes: &[u8]) -> Result<PendingMedia> {
    ensure!(bytes.len() <= MAX_BYTES, "Generated image exceeds 16 MiB");
    ensure!(
        bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "Generator did not return PNG bytes"
    );
    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let root = open(root, flags, Mode::empty()).context("Open the attached project directory")?;
    let mut current = root;
    for component in [".carbon", "canvas-media"] {
        match mkdirat(&current, component, Mode::RUSR | Mode::WUSR | Mode::XUSR) {
            Ok(()) | Err(rustix::io::Errno::EXIST) => {}
            Err(error) => return Err(error.into()),
        }
        current = openat(&current, component, flags, Mode::empty()).context(
            "Canvas media directory must be a real directory inside the attached project",
        )?;
    }
    let name = format!("{}.png", uuid::Uuid::new_v4());
    let fd = openat(
        &current,
        name.as_str(),
        OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::RUSR | Mode::WUSR,
    )?;
    let mut file = File::from(fd);
    if let Err(error) = file.write_all(bytes).and_then(|_| file.sync_all()) {
        let _ = unlinkat(&current, name.as_str(), AtFlags::empty());
        return Err(error.into());
    }
    Ok(PendingMedia {
        path: format!(".carbon/canvas-media/{name}"),
        directory: current,
        name,
        retained: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn writes_project_bytes_and_rejects_symlinked_directories() -> Result<()> {
        let home = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let root = home.join("project");
        let outside = home.join("outside");
        fs::create_dir_all(&root)?;
        fs::create_dir(&outside)?;
        let bytes = b"\x89PNG\r\n\x1a\nfixture";
        let media = write_png(&root, bytes)?;
        assert_eq!(fs::read(root.join(&media.path))?, bytes);
        media.retain();
        let pending = write_png(&root, bytes)?;
        let path = root.join(&pending.path);
        drop(pending);
        assert!(!path.exists());
        fs::remove_dir_all(root.join(".carbon"))?;
        symlink(&outside, root.join(".carbon"))?;
        assert!(write_png(&root, bytes).is_err());
        assert_eq!(fs::read_dir(&outside)?.count(), 0);
        fs::remove_file(root.join(".carbon"))?;
        fs::create_dir(root.join(".carbon"))?;
        symlink(&outside, root.join(".carbon/canvas-media"))?;
        assert!(write_png(&root, bytes).is_err());
        assert_eq!(fs::read_dir(&outside)?.count(), 0);
        assert!(write_png(&root, b"not an image").is_err());
        fs::remove_dir_all(home)?;
        Ok(())
    }
}
