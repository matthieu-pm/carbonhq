use std::{
    ffi::OsStr,
    fs::{File, OpenOptions},
    io,
    os::windows::{ffi::OsStrExt, fs::{MetadataExt, OpenOptionsExt}, io::{AsRawHandle, FromRawHandle, OwnedHandle}},
    path::{Component, Path, PathBuf, Prefix},
    sync::Arc,
};
use windows_sys::Win32::{
    Foundation::{GetLastError, LocalFree, ERROR_ALREADY_EXISTS},
    Security::{
        Authorization::{ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW},
        GetTokenInformation, SetFileSecurityW, TokenUser, DACL_SECURITY_INFORMATION,
        PROTECTED_DACL_SECURITY_INFORMATION, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER,
    },
    Storage::FileSystem::{
        CreateDirectoryW, GetFileInformationByHandleEx, FileNameInfo, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_SHARE_READ,
    },
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};

fn wide(value: &OsStr) -> io::Result<Vec<u16>> {
    let mut value: Vec<_> = value.encode_wide().collect();
    if value.contains(&0) { return Err(io::Error::new(io::ErrorKind::InvalidInput, "A file path contains NUL.")); }
    value.push(0);
    Ok(value)
}

fn invalid(message: &str) -> io::Error { io::Error::new(io::ErrorKind::InvalidInput, message) }

/// Rejects Win32 aliases, alternate streams and names another platform cannot round-trip.
pub(crate) fn valid_name(name: &str) -> bool {
    if name.is_empty() || name.ends_with(['.', ' ']) || name.chars().any(|c| c < ' ' || "<>:\"/\\|?*".contains(c)) {
        return false;
    }
    let base = name.split('.').next().unwrap_or_default().to_uppercase();
    !matches!(base.as_str(), "." | ".." | "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
        && !(base.starts_with("COM") || base.starts_with("LPT")).then(|| &base[3..]).is_some_and(|tail| matches!(tail, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"))
}

struct Security(*mut core::ffi::c_void);

impl Drop for Security {
    fn drop(&mut self) { unsafe { LocalFree(self.0) }; }
}

impl Security {
    fn current_user() -> io::Result<Self> {
        unsafe {
            let mut raw = std::ptr::null_mut();
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw) == 0 { return Err(io::Error::last_os_error()); }
            let token = OwnedHandle::from_raw_handle(raw);
            let mut size = 0;
            GetTokenInformation(token.as_raw_handle(), TokenUser, std::ptr::null_mut(), 0, &mut size);
            if size == 0 { return Err(io::Error::last_os_error()); }
            let mut buffer = vec![0usize; (size as usize).div_ceil(std::mem::size_of::<usize>())];
            if GetTokenInformation(token.as_raw_handle(), TokenUser, buffer.as_mut_ptr().cast(), size, &mut size) == 0 { return Err(io::Error::last_os_error()); }
            let user = &*buffer.as_ptr().cast::<TOKEN_USER>();
            let mut sid = std::ptr::null_mut();
            if ConvertSidToStringSidW(user.User.Sid, &mut sid) == 0 { return Err(io::Error::last_os_error()); }
            let sid_allocation = Security(sid.cast());
            let mut length = 0;
            while *sid.add(length) != 0 { length += 1; }
            let sid = String::from_utf16(std::slice::from_raw_parts(sid, length)).map_err(|_| invalid("Invalid user SID."))?;
            let descriptor = wide(OsStr::new(&format!("D:P(A;OICI;FA;;;{sid})")))?;
            let mut security = std::ptr::null_mut();
            if ConvertStringSecurityDescriptorToSecurityDescriptorW(descriptor.as_ptr(), 1, &mut security, std::ptr::null_mut()) == 0 { return Err(io::Error::last_os_error()); }
            drop(sid_allocation);
            Ok(Self(security))
        }
    }
}

#[derive(Clone)]
pub(crate) struct Directory {
    path: PathBuf,
    handles: Vec<Arc<File>>,
}

impl Directory {
    /// Pins every ancestor against rename and reparse changes for the operation's lifetime.
    pub(crate) fn open(path: &Path, create: bool) -> io::Result<Self> {
        let absolute = std::path::absolute(path)?;
        let mut path = PathBuf::new();
        let mut handles = Vec::new();
        for component in absolute.components() {
            match component {
                Component::Prefix(prefix) => {
                    if !matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_) | Prefix::UNC(..) | Prefix::VerbatimUNC(..)) {
                        return Err(invalid("Device paths are not storage directories."));
                    }
                    path.push(component.as_os_str());
                    continue;
                }
                Component::RootDir => path.push(component.as_os_str()),
                Component::Normal(name) => {
                    let name = name.to_str().ok_or_else(|| invalid("A storage directory name is not Unicode."))?;
                    if !valid_name(name) { return Err(invalid("Invalid storage directory name.")); }
                    path.push(name);
                    if create { create_directory(&path)?; }
                }
                _ => return Err(invalid("A storage directory leaves its parent.")),
            }
            handles.push(Arc::new(open_directory(&path)?));
        }
        if handles.is_empty() { return Err(invalid("Missing storage directory.")); }
        Ok(Self { path, handles })
    }

    pub(crate) fn path(&self) -> &Path { &self.path }
    pub(crate) fn try_clone(&self) -> io::Result<Self> { Ok(self.clone()) }

    /// Gives new children the current user's DACL instead of an inherited public ACL.
    pub(crate) fn private(path: &Path) -> io::Result<Self> {
        let dir = Self::open(path, true)?;
        dir.restrict()?;
        Ok(dir)
    }

    pub(crate) fn restrict(&self) -> io::Result<()> {
        let security = Security::current_user()?;
        let path = wide(self.path.as_os_str())?;
        if unsafe { SetFileSecurityW(path.as_ptr(), DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION, security.0) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    pub(crate) fn child(&self, name: &str, create: bool) -> io::Result<Self> {
        if !valid_name(name) { return Err(invalid("Invalid storage directory name.")); }
        let path = self.path.join(name);
        if create { create_directory(&path)?; }
        let child = open_directory(&path)?;
        exact_name(&child, OsStr::new(name))?;
        let mut handles = self.handles.clone();
        handles.push(Arc::new(child));
        Ok(Self { path, handles })
    }

    pub(crate) fn file_path(&self, name: &str) -> io::Result<PathBuf> {
        if !valid_name(name) { return Err(invalid("Invalid storage file name.")); }
        Ok(self.path.join(name))
    }
}

fn create_directory(path: &Path) -> io::Result<()> {
    let security = Security::current_user()?;
    let attributes = SECURITY_ATTRIBUTES { nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: security.0, bInheritHandle: 0 };
    let path = wide(path.as_os_str())?;
    if unsafe { CreateDirectoryW(path.as_ptr(), &attributes) } == 0 && unsafe { GetLastError() } != ERROR_ALREADY_EXISTS {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn open_directory(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)?;
    let meta = file.metadata()?;
    if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(io::Error::new(io::ErrorKind::NotADirectory, "Storage directories cannot be links or junctions."));
    }
    Ok(file)
}

/// Opens the entry itself so neither a junction nor an alternate stream is followed.
pub(crate) fn open_file(dir: &Directory, name: &str, options: &mut OpenOptions) -> io::Result<File> {
    let path = dir.file_path(name)?;
    options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    let file = options.open(&path)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "Storage files cannot be links or junctions."));
    }
    exact_name(&file, OsStr::new(name))?;
    Ok(file)
}

/// Reads through the inspected handle, with a bound even if another writer grows the file.
pub(crate) fn read(path: &Path, limit: u64) -> io::Result<Vec<u8>> {
    use io::Read;
    let parent = Directory::open(path.parent().ok_or_else(|| invalid("Missing parent directory."))?, false)?;
    let name = path.file_name().and_then(|n| n.to_str()).ok_or_else(|| invalid("Invalid file name."))?;
    let file = open_file(&parent, name, OpenOptions::new().read(true))?;
    let mut bytes = vec![];
    file.take(limit.saturating_add(1)).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit { return Err(invalid("The stored file is too large.")); }
    Ok(bytes)
}

fn exact_name(file: &File, expected: &OsStr) -> io::Result<()> {
    let mut buffer = vec![0u32; 32768];
    if unsafe { GetFileInformationByHandleEx(file.as_raw_handle(), FileNameInfo, buffer.as_mut_ptr().cast(), (buffer.len() * 4) as u32) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let length = buffer[0] as usize;
    if length > buffer.len() * 4 - 4 || length % 2 != 0 { return Err(invalid("Invalid storage file name.")); }
    let path = unsafe { std::slice::from_raw_parts(buffer.as_ptr().add(1).cast::<u16>(), length / 2) };
    let name = path.rsplit(|c| *c == b'\\' as u16).next().unwrap_or_default();
    if !name.iter().copied().eq(expected.encode_wide()) {
        return Err(io::Error::new(io::ErrorKind::AlreadyExists, "A differently cased storage entry already exists."));
    }
    Ok(())
}
