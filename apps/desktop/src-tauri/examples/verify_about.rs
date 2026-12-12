//! Run with `cargo run --example verify_about` on macOS. AppKit requires the
//! main thread, and the positive check briefly shows the real panel.

#[cfg(not(all(target_os = "macos", feature = "desktop")))]
fn main() {
    eprintln!("This check requires the macOS desktop build.");
}

#[cfg(all(target_os = "macos", feature = "desktop"))]
fn main() {
    use ade_lib::{quit, updater};
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSApplication;
    use objc2_foundation::{NSDictionary, NSString};
    use tauri::RunEvent;

    let mut context = tauri::generate_context!(test = true);
    context.config_mut().app.windows.clear();
    let app = tauri::Builder::default()
        .menu(quit::menu)
        .build(context)
        .unwrap();
    let ns = NSApplication::sharedApplication(MainThreadMarker::new().unwrap());
    let mut opened = 0;
    let result = app.run_return(move |handle, event| match event {
        RunEvent::Ready => {
            let menu = ns
                .mainMenu()
                .unwrap()
                .itemAtIndex(0)
                .unwrap()
                .submenu()
                .unwrap();
            for title in [
                "Check for Updates…",
                "About Carbon",
                "About Carbon",
                "Quit Carbon",
            ] {
                let index = menu.indexOfItemWithTitle(&NSString::from_str(title));
                assert!(index >= 0, "missing {title}");
                menu.performActionForItemAtIndex(index);
            }
        }
        RunEvent::MenuEvent(event) => {
            let visible = || {
                ns.windows()
                    .iter()
                    .filter(|w| w.isVisible())
                    .collect::<Vec<_>>()
            };
            if event.id() == quit::QUIT_ID {
                assert_eq!(opened, 2);
                handle.exit(0);
            } else if event.id() != updater::CHECK_UPDATE_ID {
                let panels = visible();
                assert_eq!(panels.len(), 1);
                panels[0].orderOut(None);
                opened += 1;
            }
            ns.orderFrontStandardAboutPanel(None);
            assert!(visible().is_empty(), "unsolicited About");
            unsafe { ns.orderFrontStandardAboutPanelWithOptions(&NSDictionary::new()) };
            assert!(visible().is_empty(), "unsolicited About with options");
        }
        _ => {}
    });
    assert_eq!(result, 0);
}
