fn main() {
    // `analytics.rs` reads this through `option_env!`, which is resolved at
    // compile time — without the declaration, a key exported after the first
    // build stays baked in as absent until something else forces a rebuild.
    println!("cargo:rerun-if-env-changed=POSTHOG_KEY");
    println!("cargo:rerun-if-env-changed=POSTHOG_HOST");

    // Both binaries must start before the verified browser runtime is on disk.
    #[cfg(feature = "cef")]
    if std::env::var("TARGET").is_ok_and(|t| t.ends_with("-windows-msvc")) {
        println!("cargo:rustc-link-arg-bins=/DELAYLOAD:libcef.dll");
    }

    #[cfg(feature = "desktop")]
    tauri_build::build()
}
