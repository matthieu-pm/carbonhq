//! CEF's subprocess. Chromium runs its renderer, GPU and utility work in
//! child processes, and on macOS each is a separate app bundle with
//! this binary, copied under five names. It loads the framework
//! and hands control to CEF; nothing of Carbon's runs here.

#[cfg(target_os = "macos")]
use std::path::PathBuf;

fn main() {
    #[cfg(target_os = "linux")]
    if std::env::args_os().nth(1).is_some_and(|a| a == "--check-user-namespace") {
        // Chromium aborts the entire app if the kernel refuses its sandbox.
        let flags = libc::CLONE_NEWUSER | libc::CLONE_NEWPID | libc::CLONE_NEWNET;
        std::process::exit(i32::from(unsafe { libc::unshare(flags) } != 0));
    }
    let args = cef::args::Args::new();
    #[cfg(target_os = "macos")]
    {
        // An old dev bundle can still have a symlink to the stock SDK beside the helpers.
        let framework = std::env::args()
            .find_map(|a| a.strip_prefix("--framework-dir-path=").map(PathBuf::from))
            .expect("CEF did not pass the browser's framework path")
            .join("Chromium Embedded Framework");
        let c_path = std::ffi::CString::new(framework.as_os_str().as_encoded_bytes()).expect("path");
        assert!(
            cef::load_library(Some(unsafe { &*c_path.as_ptr() })) == 1,
            "could not load the Chromium framework at {}",
            framework.display()
        );
    }
    let _ = cef::api_hash(cef::sys::CEF_API_VERSION_LAST, 0);
    let code = cef::execute_process(Some(args.as_main_args()), None::<&mut cef::App>, std::ptr::null_mut());
    std::process::exit(code);
}
