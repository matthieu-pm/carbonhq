use crate::{machines, store, Fail};
use anyhow::{bail, ensure, Context, Result};
use base64::{prelude::BASE64_STANDARD, Engine};
use rustix::{
    fs::{self, AtFlags, Dir, FileType, Mode, OFlags},
    io::Errno,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    io::{Read, Seek, SeekFrom, Write},
    os::fd::OwnedFd,
    path::{Component, Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use uuid::Uuid;

const CHUNK: usize = 1 << 20;
const INTERVAL: Duration = Duration::from_secs(15);
const DIRECTORY: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);
const READ: OFlags = OFlags::RDONLY
    .union(OFlags::NOFOLLOW)
    .union(OFlags::NONBLOCK)
    .union(OFlags::CLOEXEC);
const PRIVATE: Mode = Mode::RUSR.union(Mode::WUSR);
const COMMAND: &str = "atom_shared_sync";
static MUTATION: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub(crate) struct Version {
    hash: [u8; 32],
    size: u64,
}

type Files = BTreeMap<String, Version>;

#[derive(Serialize, Deserialize)]
pub(crate) struct Manifest {
    replica: Uuid,
    files: Files,
    blocked: BTreeSet<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub(crate) enum Request {
    Manifest,
    Read {
        path: String,
        offset: u64,
    },
    Stage {
        id: Uuid,
        offset: u64,
        data: String,
    },
    Apply {
        path: String,
        expected: Option<Version>,
        upload: Option<Upload>,
    },
    Cancel {
        id: Uuid,
    },
}

#[derive(Deserialize, Serialize)]
pub(crate) struct Upload {
    id: Uuid,
    version: Version,
}

#[derive(Deserialize, Serialize)]
#[serde(untagged)]
pub(crate) enum Reply {
    Manifest(Manifest),
    Chunk(String),
    Done,
}

#[derive(Clone)]
struct Replica {
    home: PathBuf,
    id: Uuid,
}

fn directory(parent: &OwnedFd, name: &str, create: bool) -> rustix::io::Result<OwnedFd> {
    if create {
        match fs::mkdirat(parent, name, PRIVATE | Mode::XUSR) {
            Ok(()) => fs::fsync(parent)?,
            Err(Errno::EXIST) => {}
            Err(err) => return Err(err),
        }
    }
    fs::openat(parent, name, DIRECTORY, Mode::empty())
}

fn relative(path: &str) -> Result<(Vec<&str>, &str)> {
    let parts: Vec<_> = path.split('/').collect();
    ensure!(
        parts.iter().all(|part| {
            let mut components = Path::new(part).components();
            matches!(components.next(), Some(Component::Normal(_))) && components.next().is_none()
        }),
        "Invalid shared file path."
    );
    let (name, parents) = parts.split_last().context("Missing shared file name.")?;
    Ok((parents.to_vec(), name))
}

fn parent(root: OwnedFd, parts: &[&str], create: bool) -> Result<Option<OwnedFd>> {
    let mut current = root;
    for part in parts {
        match directory(&current, part, create) {
            Ok(dir) => current = dir,
            Err(Errno::NOENT) if !create => return Ok(None),
            Err(err) => return Err(err.into()),
        }
    }
    Ok(Some(current))
}

fn file(parent: &OwnedFd, name: &str) -> Result<Option<File>> {
    let file = match fs::openat(parent, name, READ, Mode::empty()) {
        Ok(fd) => File::from(fd),
        Err(Errno::NOENT) => return Ok(None),
        Err(err) => return Err(err.into()),
    };
    let metadata = file.metadata()?;
    if metadata.is_dir() {
        return Ok(None);
    }
    ensure!(
        metadata.is_file(),
        "Shared paths must point to regular files."
    );
    Ok(Some(file))
}

fn remove_empty_tree(parent: &OwnedFd, name: &str) -> Result<()> {
    let dir = match directory(parent, name, false) {
        Ok(dir) => dir,
        Err(Errno::NOENT | Errno::NOTDIR | Errno::LOOP) => return Ok(()),
        Err(err) => return Err(err.into()),
    };
    for entry in Dir::read_from(&dir)? {
        let entry = entry?;
        let Some(child) = entry
            .file_name()
            .to_str()
            .ok()
            .filter(|name| !matches!(*name, "." | ".."))
        else {
            continue;
        };
        remove_empty_tree(&dir, child)?;
    }
    fs::unlinkat(parent, name, AtFlags::REMOVEDIR)?;
    Ok(())
}

fn version(mut file: &File) -> Result<Version> {
    use std::os::unix::fs::MetadataExt;
    let before = file.metadata()?;
    let mut hash = Sha256::new();
    let mut bytes = [0; 65536];
    let mut size = 0;
    loop {
        let n = file.read(&mut bytes)?;
        if n == 0 {
            break;
        }
        hash.update(&bytes[..n]);
        size += n as u64;
    }
    let after = file.metadata()?;
    ensure!(
        size == after.len()
            && before.len() == after.len()
            && before.modified()? == after.modified()?
            && (before.ctime(), before.ctime_nsec()) == (after.ctime(), after.ctime_nsec()),
        "Shared file changed while reading."
    );
    Ok(Version {
        hash: hash.finalize().into(),
        size,
    })
}

fn scan(dir: &OwnedFd, prefix: &str, manifest: &mut Manifest) -> Result<()> {
    for entry in Dir::read_from(dir)? {
        let entry = entry?;
        let Ok(name) = entry.file_name().to_str() else {
            continue;
        };
        if matches!(name, "." | ".." | ".DS_Store") {
            continue;
        }
        let path = format!("{prefix}{name}");
        let result = match fs::statat(dir, name, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) => match FileType::from_raw_mode(stat.st_mode) {
                FileType::Directory => directory(dir, name, false)
                    .map_err(anyhow::Error::from)
                    .and_then(|child| scan(&child, &format!("{path}/"), manifest)),
                FileType::RegularFile => file(dir, name).and_then(|file| {
                    if let Some(file) = file {
                        manifest.files.insert(path.clone(), version(&file)?);
                    }
                    Ok(())
                }),
                _ => {
                    manifest.blocked.insert(path.clone());
                    Ok(())
                }
            },
            Err(Errno::NOENT) => Ok(()),
            Err(err) => Err(err.into()),
        };
        // A path we couldn't inspect gives no evidence that a file was deleted.
        if result.is_err() {
            manifest.blocked.insert(path);
        }
    }
    Ok(())
}

impl Replica {
    fn open(home: &Path) -> Result<Self> {
        let home_fd = fs::open(home, DIRECTORY, Mode::empty())?;
        let atoms = directory(&home_fd, "atoms", true)?;
        directory(&atoms, "shared", true)?;
        directory(&home_fd, "atoms-shared-state", true)?;
        let identity = home.join("atoms-shared-state/replica");
        let id = match std::fs::read_to_string(&identity) {
            Ok(text) => Uuid::parse_str(&text)?,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                let id = Uuid::new_v4();
                store::write_private_atomic(&identity, id.to_string().as_bytes())?;
                id
            }
            Err(err) => return Err(err.into()),
        };
        let replica = Self {
            home: home.to_owned(),
            id,
        };
        replica.uploads()?;
        Ok(replica)
    }

    fn home_dir(&self) -> Result<OwnedFd> {
        Ok(fs::open(&self.home, DIRECTORY, Mode::empty())?)
    }

    fn root(&self) -> Result<OwnedFd> {
        let atoms = directory(&self.home_dir()?, "atoms", false)?;
        Ok(directory(&atoms, "shared", true)?)
    }

    fn uploads(&self) -> Result<OwnedFd> {
        let state = directory(&self.home_dir()?, "atoms-shared-state", false)?;
        Ok(directory(&state, "uploads", true)?)
    }

    fn manifest(&self) -> Result<Manifest> {
        let mut manifest = Manifest {
            replica: self.id,
            files: Files::new(),
            blocked: BTreeSet::new(),
        };
        scan(&self.root()?, "", &mut manifest)?;
        Ok(manifest)
    }

    fn read(&self, path: &str, offset: u64) -> Result<String> {
        let (parts, name) = relative(path)?;
        let dir = parent(self.root()?, &parts, false)?.context("Shared folder moved.")?;
        let mut file = file(&dir, name)?.context("Shared file moved.")?;
        file.seek(SeekFrom::Start(offset))?;
        let mut bytes = Vec::new();
        file.take(CHUNK as u64).read_to_end(&mut bytes)?;
        Ok(BASE64_STANDARD.encode(bytes))
    }

    fn stage(&self, id: Uuid, offset: u64, data: &str) -> Result<()> {
        ensure!(
            data.len() <= CHUNK.div_ceil(3) * 4,
            "Shared file chunk is too large."
        );
        let bytes = BASE64_STANDARD.decode(data)?;
        ensure!(bytes.len() <= CHUNK, "Shared file chunk is too large.");
        let _guard = MUTATION.lock().unwrap();
        let dir = self.uploads()?;
        let name = id.to_string();
        let flags = OFlags::WRONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
        let flags = if offset == 0 {
            flags | OFlags::CREATE | OFlags::EXCL
        } else {
            flags
        };
        let mut file = File::from(fs::openat(&dir, name.as_str(), flags, PRIVATE)?);
        let meta = file.metadata()?;
        ensure!(
            meta.is_file() && meta.len() == offset,
            "Shared upload position changed."
        );
        file.seek(SeekFrom::Start(offset))?;
        file.write_all(&bytes)?;
        Ok(())
    }

    fn apply(&self, path: &str, expected: Option<Version>, upload: Option<Upload>) -> Result<()> {
        let (parts, name) = relative(path)?;
        let _guard = MUTATION.lock().unwrap();
        let uploads = self.uploads()?;
        let staged = if let Some(upload) = upload {
            let name = upload.id.to_string();
            let file = file(&uploads, &name)?.context("Shared upload is missing.")?;
            ensure!(
                version(&file)? == upload.version,
                "Shared upload changed in transit."
            );
            file.sync_all()?;
            Some(name)
        } else {
            None
        };
        let Some(dir) = parent(self.root()?, &parts, staged.is_some())? else {
            ensure!(expected.is_none(), "Shared folder moved.");
            return Ok(());
        };
        let current = file(&dir, name)?.as_ref().map(version).transpose()?;
        ensure!(current == expected, "Shared file changed during sync.");
        if let Some(staged) = staged {
            if current.is_none() {
                remove_empty_tree(&dir, name)?;
                // A new local file can arrive after the check.
                fs::linkat(&uploads, staged.as_str(), &dir, name, AtFlags::empty())?;
                let _ = fs::unlinkat(&uploads, staged.as_str(), AtFlags::empty());
            } else {
                fs::renameat(&uploads, staged.as_str(), &dir, name)?;
            }
            fs::fsync(&dir)?;
        } else if current.is_some() {
            fs::unlinkat(&dir, name, AtFlags::empty())?;
            fs::fsync(&dir)?;
        }
        Ok(())
    }

    fn cancel(&self, id: Uuid) -> Result<()> {
        let _guard = MUTATION.lock().unwrap();
        match fs::unlinkat(self.uploads()?, id.to_string().as_str(), AtFlags::empty()) {
            Ok(()) | Err(Errno::NOENT) => Ok(()),
            Err(err) => Err(err.into()),
        }
    }

    fn clean_uploads(&self) -> Result<()> {
        let _guard = MUTATION.lock().unwrap();
        let dir = self.uploads()?;
        for entry in Dir::read_from(&dir)? {
            let entry = entry?;
            let Ok(name) = entry.file_name().to_str() else {
                continue;
            };
            if Uuid::parse_str(name).is_err() {
                continue;
            }
            if file(&dir, name)?.is_some_and(|file| {
                file.metadata()
                    .and_then(|meta| meta.modified())
                    .ok()
                    .and_then(|modified| modified.elapsed().ok())
                    .is_some_and(|age| age > Duration::from_secs(3600))
            }) {
                fs::unlinkat(&dir, name, AtFlags::empty())?;
            }
        }
        Ok(())
    }

    async fn request(&self, request: Request) -> Result<Reply> {
        let replica = self.clone();
        tokio::task::spawn_blocking(move || match request {
            Request::Manifest => Ok(Reply::Manifest(replica.manifest()?)),
            Request::Read { path, offset } => Ok(Reply::Chunk(replica.read(&path, offset)?)),
            Request::Stage { id, offset, data } => {
                replica.stage(id, offset, &data)?;
                Ok(Reply::Done)
            }
            Request::Apply {
                path,
                expected,
                upload,
            } => {
                replica.apply(&path, expected, upload)?;
                Ok(Reply::Done)
            }
            Request::Cancel { id } => {
                replica.cancel(id)?;
                Ok(Reply::Done)
            }
        })
        .await?
    }
}

enum Endpoint {
    Local(Replica),
    Remote(machines::Connection),
}

impl Endpoint {
    async fn request(&mut self, request: Request) -> Result<Reply> {
        match self {
            Self::Local(replica) => replica.request(request).await,
            Self::Remote(peer) => {
                let args = serde_json::json!({ "request": request });
                let answer = peer.call(COMMAND, args).await.map_err(anyhow::Error::msg)?;
                Ok(serde_json::from_value(answer)?)
            }
        }
    }

    async fn manifest(&mut self) -> Result<Manifest> {
        match self.request(Request::Manifest).await? {
            Reply::Manifest(files) => Ok(files),
            _ => bail!("Expected a shared file manifest."),
        }
    }

    async fn apply(
        &mut self,
        path: &str,
        expected: Option<Version>,
        upload: Option<Upload>,
    ) -> Result<()> {
        ensure!(
            matches!(
                self.request(Request::Apply {
                    path: path.into(),
                    expected,
                    upload
                })
                .await?,
                Reply::Done
            ),
            "Expected a shared file receipt."
        );
        Ok(())
    }
}

async fn transfer(
    from: &mut Endpoint,
    to: &mut Endpoint,
    source: &str,
    target: &str,
    desired: &Version,
    expected: Option<Version>,
) -> Result<()> {
    let id = Uuid::new_v4();
    let transfer = async {
        let mut offset = 0;
        loop {
            let Reply::Chunk(data) = from
                .request(Request::Read {
                    path: source.into(),
                    offset,
                })
                .await?
            else {
                bail!("Expected a shared file chunk.");
            };
            let remaining = desired.size - offset;
            let length = remaining.min(CHUNK as u64);
            ensure!(
                data.len() as u64 == length.div_ceil(3) * 4,
                "Shared file size changed during sync."
            );
            ensure!(
                matches!(
                    to.request(Request::Stage { id, offset, data }).await?,
                    Reply::Done
                ),
                "Expected a shared upload receipt."
            );
            offset += length;
            if offset == desired.size {
                break;
            }
        }
        to.apply(
            target,
            expected,
            Some(Upload {
                id,
                version: desired.clone(),
            }),
        )
        .await
    }
    .await;
    if transfer.is_err() {
        let _ = to.request(Request::Cancel { id }).await;
    }
    transfer
}

/// Deterministic names let another pass finish a conflict after a lost reply.
fn conflict_path(path: &str, version: &Version) -> String {
    let key = Sha256::digest(path.as_bytes());
    let suffix: String = key[..6]
        .iter()
        .chain(&version.hash[..12])
        .map(|b| format!("{b:02x}"))
        .collect();
    let name = path.rsplit('/').next().unwrap_or(path);
    let name: String = name.chars().take(40).collect();
    format!("Conflicts/{suffix}-{name}")
}

async fn preserve_conflict(
    from: &mut Endpoint,
    to: &mut Endpoint,
    path: &str,
    version: &Version,
    target: &Files,
) -> Result<()> {
    let mut copy = conflict_path(path, version);
    if target.get(&copy) == Some(version) {
        return Ok(());
    }
    if target.contains_key(&copy) {
        copy = format!(
            "Conflicts/{}-{}",
            Uuid::new_v4(),
            copy.trim_start_matches("Conflicts/")
        );
    }
    transfer(from, to, path, &copy, version, None).await
}

fn changed_children(path: &str, files: &Files, baseline: &Files) -> bool {
    let prefix = format!("{path}/");
    files
        .range(prefix.clone()..)
        .take_while(|(name, _)| name.starts_with(&prefix))
        .any(|(name, version)| baseline.get(name) != Some(version))
}

async fn preserve_directory(
    file_side: &mut Endpoint,
    directory_side: &mut Endpoint,
    path: &str,
    version: &Version,
    directory_files: &Files,
) -> Result<()> {
    preserve_conflict(file_side, directory_side, path, version, directory_files).await?;
    file_side.apply(path, Some(version.clone()), None).await
}

async fn reconcile(
    local: &mut Endpoint,
    peer: &mut Endpoint,
    path: &str,
    here: &Files,
    there: &Files,
    base: Option<&Version>,
) -> Result<Option<Version>> {
    let a = here.get(path);
    let b = there.get(path);
    if a == b {
        return Ok(a.cloned());
    }
    let (from, to, source_files, desired, expected, conflict) = match (a, b) {
        (a, b) if a == base => (peer, local, there, b, a, false),
        (a, b) if b == base => (local, peer, here, a, b, false),
        (Some(a), Some(b)) if a < b => (local, peer, here, Some(a), Some(b), true),
        (Some(a), None) => (local, peer, here, Some(a), None, false),
        (a, Some(b)) => (peer, local, there, Some(b), a, a.is_some()),
        (None, None) => unreachable!(),
    };
    if let Some(desired) = desired {
        if let Some(loser) = expected.filter(|_| conflict) {
            preserve_conflict(to, from, path, loser, source_files).await?;
        }
        transfer(from, to, path, path, desired, expected.cloned()).await?;
    } else {
        to.apply(path, expected.cloned(), None).await?;
    }
    Ok(desired.cloned())
}

async fn sync_peer(replica: &Replica, machine: &machines::Saved) -> Result<()> {
    let connection = tokio::time::timeout(machines::SWEEP, machines::Connection::open(machine))
        .await
        .context("Connection timed out.")?
        .map_err(anyhow::Error::msg)?;
    let mut local = Endpoint::Local(replica.clone());
    let mut peer = Endpoint::Remote(connection);
    let there = peer.manifest().await?;
    if there.replica == replica.id {
        return Ok(());
    }
    let here = local.manifest().await?;
    let path = replica
        .home
        .join("atoms-shared-state")
        .join(format!("{}.json", there.replica));
    let baseline: Files = store::read_json(&path).await?;
    let (synced, error) =
        reconcile_manifests(&mut local, &mut peer, &here, &there, &baseline).await;
    if synced != baseline {
        store::write_private_atomic(&path, &serde_json::to_vec(&synced)?)?;
    }
    error.map_or(Ok(()), Err)
}

async fn reconcile_manifests(
    local: &mut Endpoint,
    peer: &mut Endpoint,
    here: &Manifest,
    there: &Manifest,
    baseline: &Files,
) -> (Files, Option<anyhow::Error>) {
    let paths: BTreeSet<_> = here
        .files
        .keys()
        .chain(there.files.keys())
        .chain(baseline.keys())
        .cloned()
        .collect();
    let mut error = None;
    let mut synced = baseline.clone();
    let mut directory_conflicts = BTreeMap::new();
    let blocked = |path: &str| {
        Path::new(path)
            .ancestors()
            .filter_map(Path::to_str)
            .any(|name| here.blocked.contains(name) || there.blocked.contains(name))
    };
    // Choose the directory before processing deletions of its old children.
    for name in paths.iter().filter(|name| !blocked(name)) {
        let previous = baseline.get(name);
        let result =
            if let Some(file) = here.files.get(name).filter(|file| {
                Some(*file) != previous && changed_children(name, &there.files, baseline)
            }) {
                preserve_directory(local, peer, name, file, &there.files).await
            } else if let Some(file) = there.files.get(name).filter(|file| {
                Some(*file) != previous && changed_children(name, &here.files, baseline)
            }) {
                preserve_directory(peer, local, name, file, &here.files).await
            } else {
                continue;
            };
        directory_conflicts.insert(name.as_str(), result.is_ok());
        match result {
            Ok(()) => {
                synced.remove(name);
            }
            Err(err) => {
                error.get_or_insert(err.context(format!("Sync {name}")));
            }
        }
    }
    // Delete old files before creating replacements under a changed directory.
    let mut paths: Vec<_> = paths.iter().collect();
    paths.sort_by_key(|path| {
        let a = here.files.get(*path);
        let b = there.files.get(*path);
        !matches!((a, b, baseline.get(*path)), (Some(file), None, Some(old)) | (None, Some(file), Some(old)) if file == old)
    });
    for name in paths {
        if blocked(name) || directory_conflicts.contains_key(name.as_str()) {
            continue;
        }
        let under_conflict = Path::new(name)
            .ancestors()
            .filter_map(Path::to_str)
            .find_map(|ancestor| directory_conflicts.get(ancestor).copied());
        if under_conflict == Some(false) {
            continue;
        }
        let previous = if under_conflict == Some(true) {
            None
        } else {
            baseline.get(name)
        };
        let result = reconcile(local, peer, name, &here.files, &there.files, previous).await;
        match result {
            Ok(Some(version)) => {
                synced.insert(name.clone(), version);
            }
            Ok(None) => {
                synced.remove(name);
            }
            Err(err) => {
                error.get_or_insert(err.context(format!("Sync {name}")));
            }
        }
    }
    (synced, error)
}

pub(super) struct Shared {
    replica: Replica,
}

impl Shared {
    pub(super) fn open(home: &Path) -> Result<Self> {
        Ok(Self {
            replica: Replica::open(home)?,
        })
    }

    pub(super) async fn run(&self) {
        let mut errors = BTreeMap::new();
        loop {
            let replica = self.replica.clone();
            let _ = tokio::task::spawn_blocking(move || replica.clean_uploads()).await;
            let mut next = BTreeMap::new();
            for machine in machines::load()
                .await
                .into_iter()
                .filter(|machine| !machine.off)
            {
                if let Err(err) = sync_peer(&self.replica, &machine).await {
                    let err = format!("{err:#}");
                    if errors.get(&machine.id) != Some(&err) {
                        eprintln!("[atoms shared] {}: {err}", machine.name);
                    }
                    next.insert(machine.id, err);
                }
            }
            errors = next;
            tokio::time::sleep(INTERVAL).await;
        }
    }
}

/// Handles the shared-folder protocol over the authenticated server connection.
pub(crate) async fn request(request: Request) -> Result<Reply, Fail> {
    let shared = super::service()?
        .shared
        .as_ref()
        .context("The shared folder could not start.")?;
    Ok(shared.replica.request(request).await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Scratch(PathBuf);

    impl Scratch {
        fn new() -> Result<Self> {
            let path = std::env::temp_dir().join(format!("carbon-atom-share-{}", Uuid::new_v4()));
            fs::create_dir(&path)?;
            Ok(Self(path))
        }

        fn replica(&self, name: &str) -> Result<(Replica, PathBuf)> {
            let path = self.0.join(name);
            fs::create_dir(&path)?;
            Ok((Replica::open(&path)?, path.join("atoms/shared")))
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    async fn sync(local: &Replica, peer: &Replica, baseline: &Files) -> Result<Files> {
        let (files, error) = reconcile_manifests(
            &mut Endpoint::Local(local.clone()),
            &mut Endpoint::Local(peer.clone()),
            &local.manifest()?,
            &peer.manifest()?,
            baseline,
        )
        .await;
        error.map_or(Ok(files), Err)
    }

    #[tokio::test]
    async fn a_file_conflicting_with_a_changed_directory_preserves_both() -> Result<()> {
        let scratch = Scratch::new()?;
        let (local, here) = scratch.replica("here")?;
        let (peer, there) = scratch.replica("there")?;
        fs::create_dir_all(here.join("draft/notes"))?;
        fs::write(here.join("draft/notes/old.md"), "Keep this")?;
        let baseline = sync(&local, &peer, &Files::new()).await?;

        fs::remove_dir_all(here.join("draft"))?;
        fs::write(here.join("draft"), "Plan file")?;
        fs::write(there.join("draft/notes/new.md"), "New progress")?;
        let copy = conflict_path("draft", &local.manifest()?.files["draft"]);
        let baseline = sync(&local, &peer, &baseline).await?;
        sync(&local, &peer, &baseline).await?;

        for folder in [here, there] {
            assert_eq!(
                fs::read_to_string(folder.join("draft/notes/old.md"))?,
                "Keep this"
            );
            assert_eq!(
                fs::read_to_string(folder.join("draft/notes/new.md"))?,
                "New progress"
            );
            assert_eq!(fs::read_to_string(folder.join(&copy))?, "Plan file");
        }
        Ok(())
    }

    #[tokio::test]
    async fn a_file_can_replace_an_unchanged_nested_directory() -> Result<()> {
        let scratch = Scratch::new()?;
        let (local, here) = scratch.replica("here")?;
        let (peer, there) = scratch.replica("there")?;
        fs::create_dir_all(here.join("draft/notes"))?;
        fs::write(here.join("draft/notes/old.md"), "Old plan")?;
        let baseline = sync(&local, &peer, &Files::new()).await?;

        fs::remove_dir_all(here.join("draft"))?;
        fs::write(here.join("draft"), "New plan")?;
        sync(&local, &peer, &baseline).await?;
        assert_eq!(fs::read_to_string(there.join("draft"))?, "New plan");
        assert!(!there.join("Conflicts").exists());
        Ok(())
    }
}
