//! AppKit hosting and event-loop integration.

use super::*;
use objc2::runtime::{AnyClass, AnyObject, Bool, NSObjectProtocol, Sel};
use objc2::{msg_send, sel};
use objc2_app_kit::{NSApplication, NSEvent, NSView};
use objc2_foundation::{MainThreadMarker, NSPoint, NSRect, NSSize};

const FRAMEWORK: &str = "Chromium Embedded Framework.framework";
const HELPER: &str = "Carbon Helper.app/Contents/MacOS/Carbon Helper";

pub(super) fn paths() -> Option<Paths> {
    let exe = std::env::current_exe().ok()?;
    let exe_dir = exe.parent()?;
    let dev = exe_dir.join("cef/Carbon.app");
    let bundle = if dev.join("Contents/Frameworks").is_dir() {
        dev
    } else {
        exe_dir.join("../..").canonicalize().ok()?
    };
    let helpers = bundle.join("Contents/Frameworks");
    let beside = helpers.join(FRAMEWORK);
    let framework = if beside.exists() { beside } else { crate::chromium::installed_framework()? };
    Some(Paths { framework, helpers, bundle })
}

/// A framework beside the helpers is the dev layout, and nothing to fetch.
pub(super) fn dev_framework() -> Option<PathBuf> {
    paths().filter(|p| p.framework.starts_with(&p.helpers)).map(|p| p.framework)
}

pub(super) fn start() -> Option<bool> {
    let Some(app) = APP.get() else { return Some(false) };
    // Held from finding the framework to loading it, so `chromium::remove`
    // cannot take it off disk in between and leave this process's one
    // chance at starting CEF spent on a path that is no longer there.
    let mut loaded = crate::chromium::load_guard();
    let Some(paths) = paths() else {
        eprintln!("cef: no Chromium framework on disk yet");
        return None;
    };
    let framework = paths.framework;
    let library = framework.join("Chromium Embedded Framework");
    let c_path = std::ffi::CString::new(library.as_os_str().as_encoded_bytes()).expect("path");
    if cef::load_library(Some(unsafe { &*c_path.as_ptr() })) != 1 {
        eprintln!("cef: could not load {}", library.display());
        return Some(false);
    }
    *loaded = true;
    drop(loaded);
    let _ = api_hash(cef::sys::CEF_API_VERSION_LAST, 0);

    let args = Args::new();
    // Returns -1 for the browser process; helpers are a separate binary, so
    // this process is never anything else.
    let ret = keeping_signal(libc::SIGCHLD, || {
        execute_process(Some(args.as_main_args()), None::<&mut App>, std::ptr::null_mut())
    });
    if ret >= 0 {
        eprintln!("cef: execute_process answered {ret} in the browser process");
        return Some(false);
    }

    let mtm = MainThreadMarker::new().expect("cef::start off the main thread");
    unsafe { patch_nsapp(&NSApplication::sharedApplication(mtm)) };

    let settings = Settings {
        no_sandbox: 1,
        external_message_pump: 1,
        browser_subprocess_path: path_str(&paths.helpers.join(HELPER)),
        framework_dir_path: path_str(&framework),
        main_bundle_path: path_str(&paths.bundle),
        // Every session's cache path must sit under this one; CEF refuses
        // otherwise.
        root_cache_path: path_str(&browser_dir()),
        cache_path: path_str(&browser_dir().join("default")),
        ..Default::default()
    };
    let mut cef_app = CarbonApp::new();
    let ok = keeping_signal(libc::SIGCHLD, || {
        initialize(Some(args.as_main_args()), Some(&settings), Some(&mut cef_app), std::ptr::null_mut()) == 1
    });
    if !ok {
        eprintln!("cef: initialize failed");
        return Some(false);
    }
    start_pump(app.clone());
    let sweeper = app.clone();
    std::thread::Builder::new()
        .name("cef-sweep".into())
        .spawn(move || loop {
            std::thread::sleep(SWEEP_EVERY);
            let _ = sweeper.run_on_main_thread(sweep);
        })
        .expect("cef sweep thread");
    eprintln!("cef: initialized");
    Some(true)
}

/// Chromium's browser-process init resets SIGCHLD to `SIG_DFL`, which wipes
/// the handler tokio reaps children through: every later `git` spawn then
/// waits forever, and `send_msg` holds the sessions lock across one, so one
/// tab opened made every session unsendable and unstoppable until restart.
/// Chromium clears the thread's signal mask in the same breath, so that is
/// put back too. A child exiting *during* `f` raised its signal into
/// `SIG_DFL`, where it was discarded — and its waiter may be the one holding
/// the sessions lock, so waiting for the next spawn's signal is not enough.
/// A synthetic one after the restore makes every tokio waiter re-check now.
fn keeping_signal<T>(signal: libc::c_int, f: impl FnOnce() -> T) -> T {
    let mut saved: libc::sigaction = unsafe { std::mem::zeroed() };
    let mut mask: libc::sigset_t = unsafe { std::mem::zeroed() };
    unsafe {
        libc::sigaction(signal, std::ptr::null(), &mut saved);
        libc::pthread_sigmask(libc::SIG_SETMASK, std::ptr::null(), &mut mask);
    }
    let out = f();
    unsafe {
        libc::sigaction(signal, &saved, std::ptr::null_mut());
        libc::pthread_sigmask(libc::SIG_SETMASK, &mask, std::ptr::null_mut());
        // `raise`, not `kill(getpid())`: it targets this thread and lands
        // before returning, where a process-directed one may go to another
        // thread later.
        libc::raise(signal);
    }
    out
}

#[cfg(test)]
mod signal_tests {
    use super::keeping_signal;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static DELIVERED: AtomicUsize = AtomicUsize::new(0);

    extern "C" fn count(_: libc::c_int) {
        DELIVERED.fetch_add(1, Ordering::SeqCst);
    }

    fn action_of(signal: libc::c_int) -> libc::sigaction {
        let mut current: libc::sigaction = unsafe { std::mem::zeroed() };
        unsafe { libc::sigaction(signal, std::ptr::null(), &mut current) };
        current
    }

    fn blocked(signal: libc::c_int) -> bool {
        let mut mask: libc::sigset_t = unsafe { std::mem::zeroed() };
        unsafe { libc::pthread_sigmask(libc::SIG_SETMASK, std::ptr::null(), &mut mask) };
        unsafe { libc::sigismember(&mask, signal) == 1 }
    }

    /// SIGUSR2, not SIGCHLD: tests share one process, and a window on the
    /// real signal could strand a git test's child exiting at that moment.
    #[test]
    fn a_handler_reset_inside_is_put_back_and_kicked() {
        let before = action_of(libc::SIGUSR2);
        let mut ours: libc::sigaction = unsafe { std::mem::zeroed() };
        ours.sa_sigaction = count as extern "C" fn(libc::c_int) as libc::sighandler_t;
        unsafe { libc::sigaction(libc::SIGUSR2, &ours, std::ptr::null_mut()) };

        keeping_signal(libc::SIGUSR2, || {
            // What Chromium does: disposition to default, mask cleared. The
            // mask here goes the other way to prove it is restored, not
            // merely left empty.
            let dfl: libc::sigaction = unsafe { std::mem::zeroed() };
            let mut set: libc::sigset_t = unsafe { std::mem::zeroed() };
            unsafe {
                libc::sigaction(libc::SIGUSR2, &dfl, std::ptr::null_mut());
                libc::sigemptyset(&mut set);
                libc::sigaddset(&mut set, libc::SIGUSR2);
                libc::pthread_sigmask(libc::SIG_BLOCK, &set, std::ptr::null_mut());
            }
            assert_eq!(action_of(libc::SIGUSR2).sa_sigaction, libc::SIG_DFL);
            assert!(blocked(libc::SIGUSR2));
        });

        assert_eq!(action_of(libc::SIGUSR2).sa_sigaction, ours.sa_sigaction);
        assert!(!blocked(libc::SIGUSR2));
        assert_eq!(DELIVERED.load(Ordering::SeqCst), 1, "the synthetic signal reached the restored handler");

        unsafe { libc::sigaction(libc::SIGUSR2, &before, std::ptr::null_mut()) };
    }
}

// --- NSApplication ---------------------------------------------------------

static HANDLING_SEND_EVENT: AtomicBool = AtomicBool::new(false);

extern "C" fn is_handling_send_event(_this: &AnyObject, _sel: Sel) -> Bool {
    Bool::new(HANDLING_SEND_EVENT.load(Ordering::Relaxed))
}

extern "C" fn set_handling_send_event(_this: &AnyObject, _sel: Sel, value: Bool) {
    HANDLING_SEND_EVENT.store(value.as_bool(), Ordering::Relaxed);
}

/// The swapped-in `sendEvent:`. Marks the flag around the original, which is
/// reachable under the selector this was registered as before the swap.
extern "C" fn carbon_send_event(this: &AnyObject, _sel: Sel, event: &NSEvent) {
    let was = HANDLING_SEND_EVENT.swap(true, Ordering::Relaxed);
    let _: () = unsafe { msg_send![this, carbonSendEvent: event] };
    HANDLING_SEND_EVENT.store(was, Ordering::Relaxed);
}

/// Chromium calls `isHandlingSendEvent` / `setHandlingSendEvent:` on `NSApp`
/// and expects `sendEvent:` to keep that flag; cefsimple subclasses
/// `NSApplication` for it. Tao already subclassed it (`TaoApp`), and the
/// class is registered before anything here runs, so the methods are added
/// to that class at runtime and `sendEvent:` is swizzled to wrap Tao's.
unsafe fn patch_nsapp(app: &NSApplication) {
    use objc2::ffi::{
        class_addMethod, class_addProtocol, class_getInstanceMethod, method_exchangeImplementations,
        objc_getProtocol,
    };
    let cls: *const AnyClass = app.class();
    let cls = cls as *mut AnyClass;
    let add = |sel: Sel, imp: *const (), types: &std::ffi::CStr| {
        let imp: objc2::runtime::Imp = std::mem::transmute(imp);
        class_addMethod(cls, sel, imp, types.as_ptr());
    };
    add(sel!(isHandlingSendEvent), is_handling_send_event as *const (), c"B@:");
    add(sel!(setHandlingSendEvent:), set_handling_send_event as *const (), c"v@:B");
    add(sel!(carbonSendEvent:), carbon_send_event as *const (), c"v@:@");
    let original = class_getInstanceMethod(cls, sel!(sendEvent:));
    let ours = class_getInstanceMethod(cls, sel!(carbonSendEvent:));
    if !original.is_null() && !ours.is_null() {
        method_exchangeImplementations(original as *mut _, ours as *mut _);
    }
    for name in [c"CrAppProtocol", c"CrAppControlProtocol", c"CefAppProtocol"] {
        let proto = objc_getProtocol(name.as_ptr());
        if !proto.is_null() {
            class_addProtocol(cls, proto);
        }
    }
}

/// A tab's view: a child of the main window, hidden until `apply_layout`
/// decides it is the one on screen. Main thread.
pub(super) fn child_window_info() -> Result<WindowInfo, String> {
    let app = APP.get().ok_or("Chromium is not available in this build")?;
    let window = app.get_webview_window("main").ok_or("no main window")?;
    let parent = window.ns_view().map_err(|e| e.to_string())?;
    let layout = LAYOUT.lock().unwrap().as_ref().map(|(_, l)| l.clone());
    let bounds = layout
        .map(|l| Rect { x: l.x as i32, y: l.y as i32, width: l.width as i32, height: l.height as i32 })
        .unwrap_or(Rect { x: 0, y: 0, width: 800, height: 600 });
    let mut info = WindowInfo::default().set_as_child(parent, &bounds);
    info.hidden = 1;
    Ok(info)
}

/// Moves the presented session's active tab onto the frontend's rect and
/// hides every other tab's view, waking that tab first if it was discarded.
/// AppKit's y runs up from the bottom and the frontend's down from the top,
/// so the rect is flipped against the parent's height. Main thread only.
pub(super) fn apply_layout() {
    let shown = shown_tab();
    if let Some(id) = shown {
        touch(id);
        wake(id);
    }
    let layout = LAYOUT.lock().unwrap().as_ref().map(|(_, l)| l.clone());
    let views: Vec<(i32, usize, Browser)> = TABS
        .lock()
        .unwrap()
        .iter()
        .filter(|t| t.view != 0)
        .filter_map(|t| Some((t.id, t.view, t.browser.clone()?)))
        .collect();
    let warm: Vec<i32> = {
        let mut warm = WARM.lock().unwrap();
        warm.retain(|w| views.iter().any(|(id, ..)| id == w));
        if let Some(id) = shown {
            warm.retain(|&w| w != id);
            warm.push_front(id);
            warm.truncate(WARM_TABS);
        }
        warm.iter().copied().collect()
    };
    for (id, view, browser) in views {
        let view: &NSView = unsafe { &*(view as *const NSView) };
        // A covered tab stays out of the pane even while active: it is laid
        // out at a shot's or recording's size, and the pane draws a still.
        let show = shown == Some(id) && !automation::covered(id);
        if show {
            if let (Some(layout), Some(parent)) = (layout.as_ref(), unsafe { view.superview() }) {
                let parent_height = parent.bounds().size.height;
                let frame = NSRect::new(
                    NSPoint::new(layout.x, parent_height - layout.y - layout.height),
                    NSSize::new(layout.width, layout.height),
                );
                view.setFrame(frame);
                cut_hole(view, layout, parent_height);
            }
            round_foot(view);
            if let Some(host) = browser.host() {
                host.notify_move_or_resize_started();
            }
        }
        let parked = if show { None } else { automation::parked(id) };
        if !show && !view.isHidden() {
            refocus_webview(view);
        }
        if let Some((w, h)) = parked {
            view.setFrame(NSRect::new(NSPoint::new(-20000.0, 0.0), NSSize::new(w as f64, h as f64)));
            view.setHidden(false);
        } else if !show && warm.contains(&id) {
            // At its own size, so coming back is a move and never a relayout.
            let size = view.frame().size;
            view.setFrame(NSRect::new(NSPoint::new(-20000.0, 0.0), size));
            view.setHidden(false);
        } else {
            view.setHidden(!show);
        }
    }
}

/// The page sits at the foot of a rounded sheet, and being a native view it
/// draws over the DOM's own corners, which no CSS clip reaches. Its layer
/// takes the sheet's radius on the two bottom corners; the top sits under the
/// URL row and stays square.
fn round_foot(view: &NSView) {
    /// `kCALayerMinXMinYCorner | kCALayerMaxXMinYCorner`: the bottom two,
    /// since an `NSView`'s layer has its origin at the bottom.
    const BOTTOM: usize = 1 | 2;
    view.setWantsLayer(true);
    unsafe {
        let layer: *mut AnyObject = msg_send![view, layer];
        if layer.is_null() {
            return;
        }
        let _: () = msg_send![layer, setCornerRadius: 8.0f64];
        let _: () = msg_send![layer, setMaskedCorners: BOTTOM];
        let _: () = msg_send![layer, setMasksToBounds: Bool::YES];
    }
}

/// One shape cut out of the page, in its superview's coordinates.
#[derive(Clone, Copy)]
struct CutShape {
    rect: NSRect,
    radius: f64,
    round: bool,
}

struct HitArea {
    view: usize,
    shapes: Vec<CutShape>,
}

/// Only the shown tab is cut. These bounds are in its superview's coordinates.
static HOLE: Mutex<Option<HitArea>> = Mutex::new(None);

/// Cuts the composer, its orb and any popover out of the page, letting clicks
/// reach the webview under them while retaining the page's own corner rounding.
fn cut_hole(view: &NSView, layout: &Layout, parent_height: f64) {
    let view_ptr = view as *const NSView as usize;
    // AppKit's origin is the bottom left; the layout's is the top left.
    let in_parent = |x: f64, y: f64, width: f64, height: f64| {
        NSRect::new(NSPoint::new(x, parent_height - y - height), NSSize::new(width, height))
    };
    // Clipped to the page, so a card beside it cuts nothing.
    let on_page = |x: f64, y: f64, width: f64, height: f64| {
        x.max(layout.x) < (x + width).min(layout.x + layout.width)
            && y.max(layout.y) < (y + height).min(layout.y + layout.height)
    };
    let mut shapes = Vec::new();
    if let Some(h) = layout.hole {
        if on_page(h.x, h.y, h.width, h.height) {
            shapes.push(CutShape { rect: in_parent(h.x, h.y, h.width, h.height), radius: h.radius, round: false });
        }
        if let Some(orb) = h.orb.filter(|o| on_page(o.x, o.y, o.diameter, o.diameter)) {
            let rect = in_parent(orb.x, orb.y, orb.diameter, orb.diameter);
            shapes.push(CutShape { rect, radius: orb.diameter / 2.0, round: true });
        }
    }
    for c in layout.cuts.iter().filter(|c| on_page(c.x, c.y, c.width, c.height)) {
        shapes.push(CutShape { rect: in_parent(c.x, c.y, c.width, c.height), radius: c.radius, round: false });
    }
    view.setWantsLayer(true);
    if shapes.is_empty() {
        *HOLE.lock().unwrap() = None;
        unsafe {
            let layer: *mut AnyObject = msg_send![view, layer];
            if !layer.is_null() {
                let none: *mut AnyObject = std::ptr::null_mut();
                let _: () = msg_send![layer, setMask: none];
            }
        }
        return;
    }
    adopt_hole_class(view);
    *HOLE.lock().unwrap() = Some(HitArea { view: view_ptr, shapes: shapes.clone() });
    let bounds = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(layout.width, layout.height));
    let view_y = parent_height - layout.y - layout.height;
    let in_view = |rect: NSRect| {
        NSRect::new(NSPoint::new(rect.origin.x - layout.x, rect.origin.y - view_y), rect.size)
    };
    unsafe {
        let layer: *mut AnyObject = msg_send![view, layer];
        let Some(shape) = AnyClass::get(c"CAShapeLayer") else { return };
        if layer.is_null() {
            return;
        }
        let rule = objc2_foundation::NSString::from_str("even-odd");
        let make_mask = |cut: &CutShape| {
            let path = CGPathCreateMutable();
            CGPathAddRect(path, std::ptr::null(), bounds);
            let r = cut.radius.min(cut.rect.size.width / 2.0).min(cut.rect.size.height / 2.0);
            CGPathAddRoundedRect(path, std::ptr::null(), in_view(cut.rect), r, r);
            let mask: *mut AnyObject = msg_send![shape, layer];
            let _: () = msg_send![mask, setFrame: bounds];
            let _: () = msg_send![mask, setPath: CgPath(path)];
            let _: () = msg_send![mask, setFillRule: &*rule];
            CGPathRelease(path);
            mask
        };
        // Each shape masks the one before rather than joining its path: two
        // even-odd shapes in one path would fill where they overlap.
        let masks: Vec<*mut AnyObject> = shapes.iter().map(make_mask).collect();
        for pair in masks.windows(2) {
            let _: () = msg_send![pair[0], setMask: pair[1]];
        }
        let _: () = msg_send![layer, setMask: masks[0]];
    }
}

#[repr(transparent)]
struct CgPath(*mut std::ffi::c_void);

unsafe impl objc2::Encode for CgPath {
    const ENCODING: objc2::Encoding = objc2::Encoding::Pointer(&objc2::Encoding::Struct("CGPath", &[]));
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPathCreateMutable() -> *mut std::ffi::c_void;
    fn CGPathAddRect(path: *mut std::ffi::c_void, m: *const std::ffi::c_void, rect: NSRect);
    fn CGPathAddRoundedRect(path: *mut std::ffi::c_void, m: *const std::ffi::c_void, rect: NSRect, w: f64, h: f64);
    fn CGPathRelease(path: *mut std::ffi::c_void);
}

/// Subclasses made for `hole_hit_test`, keyed by the class they extend.
static HOLE_CLASSES: Mutex<Vec<(usize, usize)>> = Mutex::new(Vec::new());

/// Gives the view a subclass of its own class that answers `hitTest:` with
/// nothing inside the hole — what KVO does to an observed object. Done to
/// the instance rather than by swizzling the class, which could be one every
/// other view in the window shares.
fn adopt_hole_class(view: &NSView) {
    use objc2::ffi::{
        class_addMethod, objc_allocateClassPair, objc_registerClassPair, object_getClass, object_setClass,
    };
    unsafe {
        let obj = view as *const NSView as *mut AnyObject;
        let cls = object_getClass(obj) as usize;
        let mut known = HOLE_CLASSES.lock().unwrap();
        // Already ours, perhaps under a subclass someone else put on top since.
        if hole_base(&known, &*obj).is_some() {
            return;
        }
        let sub = match known.iter().find(|&&(base, _)| base == cls) {
            Some(&(_, sub)) => sub,
            None => {
                let base = cls as *const AnyClass;
                let name = format!("CarbonHole_{}\0", (*base).name().to_string_lossy());
                let made = objc_allocateClassPair(base, name.as_ptr().cast(), 0);
                if made.is_null() {
                    return;
                }
                let imp: objc2::runtime::Imp = std::mem::transmute(hole_hit_test as *const ());
                let types = format!("@@:{}\0", <NSPoint as objc2::Encode>::ENCODING);
                class_addMethod(made, sel!(hitTest:), imp, types.as_ptr().cast());
                objc_registerClassPair(made);
                known.push((cls, made as usize));
                made as usize
            }
        };
        object_setClass(obj, sub as *const AnyClass);
    }
}

/// `nil` inside the hole, so the window looks under this view and finds the
/// webview with the card in it; anything else is the page's own answer.
extern "C-unwind" fn hole_hit_test(this: &AnyObject, _sel: Sel, point: NSPoint) -> *mut AnyObject {
    let inside = HOLE.lock().unwrap().as_ref().is_some_and(|area| {
        area.view == this as *const AnyObject as usize
            && area.shapes.iter().any(|s| {
                let r = s.rect;
                if s.round {
                    let radius = r.size.width / 2.0;
                    (point.x - r.origin.x - radius).hypot(point.y - r.origin.y - radius) < radius
                } else {
                    point.x >= r.origin.x
                        && point.x < r.origin.x + r.size.width
                        && point.y >= r.origin.y
                        && point.y < r.origin.y + r.size.height
                }
            })
    });
    if inside {
        return std::ptr::null_mut();
    }
    let Some(base) = hole_base(&HOLE_CLASSES.lock().unwrap(), this) else { return std::ptr::null_mut() };
    unsafe { msg_send![super(this, base), hitTest: point] }
}

/// The class our subclass extends, found by walking up from the instance's
/// class. Not just its superclass: KVO isa-swizzles an observed view onto a
/// subclass of whatever it was, and a super call from there would land back
/// in `hole_hit_test` and recurse until the stack ran out.
fn hole_base(known: &[(usize, usize)], obj: &AnyObject) -> Option<&'static AnyClass> {
    let mut cls: &'static AnyClass = obj.class();
    loop {
        let at = cls as *const AnyClass as usize;
        if let Some(&(base, _)) = known.iter().find(|&&(_, sub)| sub == at) {
            return Some(unsafe { &*(base as *const AnyClass) });
        }
        cls = cls.superclass()?;
    }
}

/// Marks a tab seen now.
/// Hands focus back to the webview before a tab's view that holds it is
/// hidden. Hiding leaves the first responder inside the hidden view, and a
/// hidden widget drops every key — so ⌘E closed the panel and could not
/// reopen it until a click landed on the chat.
///
/// Only when the responder is inside *this* view: a `reveal`ed off-screen
/// tab being put back must not take focus off the presented page.
fn refocus_webview(from: &NSView) {
    let Some(window) = from.window() else { return };
    let holds = window
        .firstResponder()
        .and_then(|r| r.downcast_ref::<NSView>().map(|v| v.isDescendantOf(from)))
        .unwrap_or(false);
    if !holds {
        return;
    }
    let Some(parent) = (unsafe { from.superview() }) else { return };
    // By kind, not name: wry subclasses it as `WryWebView`.
    let Some(wk) = AnyClass::get(c"WKWebView") else { return };
    let subviews = parent.subviews();
    if let Some(webview) = subviews.iter().find(|v| v.isKindOfClass(wk)) {
        window.makeFirstResponder(Some(&**webview));
    }
}

/// Whether the first responder sits inside one of the session's tab views.
/// Main thread only.
pub(super) fn browser_holds_focus(session: &str) -> bool {
    let views: Vec<usize> =
        TABS.lock().unwrap().iter().filter(|t| t.session == session && t.view != 0).map(|t| t.view).collect();
    views.into_iter().any(|view| {
        let view: &NSView = unsafe { &*(view as *const NSView) };
        view.window()
            .and_then(|w| w.firstResponder())
            .and_then(|r| r.downcast_ref::<NSView>().map(|v| v.isDescendantOf(view)))
            .unwrap_or(false)
    })
}

/// Unhides a tab's view off-screen, so Chromium treats it as visible and
/// delivers the input `carbon browser` dispatches: a hidden `NSView` marks the
/// widget hidden, and a hidden widget drops mouse and key events (measured:
/// a page listener saw nothing). `apply_layout` puts it back.
pub(super) fn reveal(id: i32) {
    let view = TABS.lock().unwrap().iter().find(|t| t.id == id).map(|t| t.view).unwrap_or(0);
    if view == 0 {
        return;
    }
    let view: &NSView = unsafe { &*(view as *const NSView) };
    if !view.isHidden() {
        return;
    }
    let size = view.frame().size;
    let size = if size.width < 1.0 || size.height < 1.0 { NSSize::new(800.0, 600.0) } else { size };
    view.setFrame(NSRect::new(NSPoint::new(-20000.0, 0.0), size));
    view.setHidden(false);
}


pub(super) fn view_of(browser: &Browser) -> usize {
    browser.host().map(|h| h.window_handle() as usize).unwrap_or(0)
}

pub(super) fn close_view(tab: i32, browser: Option<&mut Browser>) -> i32 {
    let view = browser.as_deref().map(view_of).unwrap_or(0);
    if let Some(view) = unsafe { objc2::rc::Retained::retain(view as *mut NSView) } {
        downloads::close_after_downloads(tab, move || {
            refocus_webview(&view);
            view.removeFromSuperview();
        });
    }
    1
}

pub(super) fn devtools_window_info() -> WindowInfo {
    WindowInfo::default()
}
