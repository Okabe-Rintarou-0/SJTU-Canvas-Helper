//! Offer virtual files to Explorer and real paths to programs that only support CF_HDROP.
use std::{
    cell::Cell,
    mem::ManuallyDrop,
    os::windows::{ffi::OsStrExt, io::{AsRawHandle, FromRawHandle, OwnedHandle}},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex, OnceLock,
    },
    time::Duration,
};
use windows::{
    core::{implement, AsImpl, Ref, Result, BOOL, HRESULT, HSTRING},
    Win32::{
        Foundation::{
            GlobalFree, HANDLE, DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS,
            DV_E_FORMATETC, E_FAIL, E_NOTIMPL, HWND, POINT, RECT, S_OK,
        },
        Graphics::Gdi::ScreenToClient,
        System::{
            Com::*,
            Threading::{CreateEventW, SetEvent},
            DataExchange::RegisterClipboardFormatW,
            Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE},
            Ole::{
                DoDragDrop, IDropSource, IDropSource_Impl, OleInitialize, OleUninitialize,
                CF_HDROP, CF_UNICODETEXT, DROPEFFECT, DROPEFFECT_COPY,
            },
            SystemServices::{MK_LBUTTON, MODIFIERKEYS_FLAGS},
        },
        UI::{
            Input::KeyboardAndMouse::{GetAsyncKeyState, ReleaseCapture, VK_LBUTTON},
            Shell::*,
            WindowsAndMessaging::{
                GetClientRect, GetCursorPos, IsChild, LoadCursorW, SetCursor, WindowFromPoint,
                IDC_HAND,
            },
        },
    },
};

#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Payload {
    Text {
        text: String,
    },
    Workspace { workspace: crate::conversation_files::Scope, name: String },
    File {
        id: i64,
        course: Option<i64>,
        module: bool,
        name: String,
    },
}

#[implement(IDataObject)]
struct Transfer {
    payload: Payload,
    descriptor: u16,
    contents: u16,
    pending: OnceLock<Option<PendingFile>>,
    shared_path: AtomicBool,
    cache: OnceLock<std::result::Result<tempfile::TempDir, String>>,
}

impl Transfer {
    fn new(payload: Payload) -> Result<Self> {
        let descriptor = unsafe { RegisterClipboardFormatW(CFSTR_FILEDESCRIPTORW) } as u16;
        let contents = unsafe { RegisterClipboardFormatW(CFSTR_FILECONTENTS) } as u16;
        if descriptor == 0 || contents == 0 {
            return Err(E_FAIL.into());
        }
        Ok(Self {
            payload,
            descriptor,
            contents,
            pending: OnceLock::new(),
            shared_path: AtomicBool::new(false),
            cache: OnceLock::new(),
        })
    }

    fn formats(&self) -> Vec<FORMATETC> {
        let format = |cf, tymed: TYMED, lindex| FORMATETC {
            cfFormat: cf,
            tymed: tymed.0 as u32,
            dwAspect: DVASPECT_CONTENT.0,
            lindex,
            ..Default::default()
        };
        match self.payload {
            Payload::Text { .. } => vec![format(CF_UNICODETEXT.0, TYMED_HGLOBAL, -1)],
            Payload::File { .. } | Payload::Workspace { .. } => {
                let mut formats = vec![
                    format(self.descriptor, TYMED_HGLOBAL, -1),
                    format(self.contents, TYMED_ISTREAM, 0),
                ];
                // Explorer may ask for HDROP in DragEnter. Advertise a path only
                // once it exists. Until then the file is a normal virtual file.
                self.poll_file(false);
                if matches!(self.cache.get(), Some(Ok(_))) {
                    formats.push(format(CF_HDROP.0, TYMED_HGLOBAL, -1));
                }
                formats
            }
        }
    }
    fn poll_file(&self, wait: bool) {
        let Some(Some(pending)) = self.pending.get() else {
            return;
        };
        if self.cache.get().is_some() {
            return;
        }
        // Explorer may call GetData synchronously on our window STA. A blocking
        // channel receive here would freeze activation, painting and task switching.
        // COM can re-enter QueryGetData while pumping, so hold no locks across it.
        if wait && !pending.waiting.swap(true, Ordering::AcqRel) {
            let ready = pending.wait();
            pending.waiting.store(false, Ordering::Release);
            if !ready {
                let _ = self.cache.set(Err("等待 Canvas 文件失败或超过 120 秒，请检查连接".into()));
                return;
            }
        }
        let Ok(rx) = pending.rx.try_lock() else { return };
        let result = match rx.try_recv() {
            Ok(result) => result,
            Err(mpsc::TryRecvError::Empty) => return,
            Err(_) => Err("文件准备任务意外结束".into()),
        };
        let _ = self.cache.set(result);
    }
}

impl Drop for Transfer {
    fn drop(&mut self) {
        // Some applications enqueue a file path and read it after returning from Drop.
        if self.shared_path.load(Ordering::Relaxed) {
            if let Some(Ok(dir)) = self.cache.take() {
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(Duration::from_secs(300)).await;
                    drop(dir);
                });
            }
        }
    }
}

type Prepared = std::result::Result<tempfile::TempDir, String>;

struct NotifyReady(Arc<OwnedHandle>);

impl Drop for NotifyReady {
    fn drop(&mut self) {
        // Signal also on early worker cancellation or panic.
        unsafe { let _ = SetEvent(HANDLE(self.0.as_raw_handle())); }
    }
}

struct PendingFile {
    ready: Option<Arc<OwnedHandle>>,
    waiting: AtomicBool,
    rx: Mutex<mpsc::Receiver<Prepared>>,
    task: tauri::async_runtime::JoinHandle<()>,
}
impl PendingFile {
    fn start(work: impl std::future::Future<Output = Prepared> + Send + 'static) -> Self {
        let ready = unsafe {
            CreateEventW(None, true, false, None).ok()
                .map(|event| Arc::new(OwnedHandle::from_raw_handle(event.0)))
        };
        let signal = ready.clone().map(NotifyReady);
        let (tx, rx) = mpsc::channel();
        let task = tauri::async_runtime::spawn(async move {
            let _ = tx.send(work.await);
            drop(signal);
        });
        Self {
            ready,
            waiting: AtomicBool::new(false),
            rx: Mutex::new(rx),
            task,
        }
    }

    fn wait(&self) -> bool {
        let Some(ready) = &self.ready else { return false };
        use windows::Win32::UI::WindowsAndMessaging::{
            DispatchMessageW, MsgWaitForMultipleObjectsEx, PeekMessageW, PostQuitMessage, MSG,
            MWMO_INPUTAVAILABLE, PM_REMOVE, QS_PAINT, QS_SENDMESSAGE, WM_PAINT, WM_QUIT,
        };

        // Dispatch synchronous window requests and paint only. Do not run arbitrary
        // input handlers or WebView callbacks inside Explorer's GetData callback.
        let handles = [HANDLE(ready.as_raw_handle())];
        let deadline = std::time::Instant::now() + Duration::from_secs(120);
        unsafe {
            loop {
                let remaining = deadline.saturating_duration_since(std::time::Instant::now());
                if remaining.is_zero() {
                    return false;
                }
                let status = MsgWaitForMultipleObjectsEx(
                    Some(&handles), remaining.as_millis() as u32,
                    QS_SENDMESSAGE | QS_PAINT, MWMO_INPUTAVAILABLE,
                );
                match status.0 {
                    0 => return true,
                    1 => {
                        // PeekMessage also dispatches pending nonqueued SendMessage calls.
                        let mut msg = MSG::default();
                        if PeekMessageW(&mut msg, None, WM_PAINT, WM_PAINT, PM_REMOVE).as_bool() {
                            if msg.message == WM_QUIT {
                                PostQuitMessage(msg.wParam.0 as i32);
                                return false;
                            }
                            DispatchMessageW(&msg);
                        }
                    }
                    _ => return false,
                }
            }
        }
    }
}
impl Drop for PendingFile {
    fn drop(&mut self) {
        self.task.abort();
    }
}

fn transfer_name(payload: &Payload, name: &str) -> String {
    // Only workspace paths use '/' as a separator. Canvas names are opaque labels.
    let filename = match payload {
        Payload::Workspace { .. } => name.rsplit('/').next().unwrap(),
        _ => name,
    };
    crate::utils::download::safe_name(filename)
}

// Start staging on the first exit from the window, before Explorer enters its synchronous
// GetData callback. The worker never makes calls back into the UI apartment.
fn prepare(payload: &Payload) -> Option<PendingFile> {
    if let Payload::Workspace { workspace, name } = payload {
        let filename = transfer_name(payload, name);
        let (workspace, name) = (workspace.clone(), name.clone());
        return Some(PendingFile::start(async move {
            let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
            let bytes = workspace.folder()?.bytes(&name)?;
            tokio::fs::write(dir.path().join(filename), bytes)
                .await
                .map_err(|e| e.to_string())?;
            Ok(dir)
        }));
    }
    let Payload::File {
        id,
        course,
        module,
        name,
    } = payload
    else {
        return None;
    };
    let (id, course, module, name) = (
        *id,
        *course,
        *module,
        crate::utils::download::safe_name(name),
    );
    Some(PendingFile::start(async move {
        let dir = tempfile::tempdir().map_err(|e| e.to_string())?;
        crate::APP
            .export_drag_file(id, course, module, &dir.path().join(name))
            .await
            .map_err(|e| e.to_string())?;
        Ok(dir)
    }))
}

fn path_medium(path: &std::path::Path) -> Result<STGMEDIUM> {
    // DROPFILES followed by a double-NUL-terminated list of UTF-16 paths.
    let offset = std::mem::size_of::<DROPFILES>();
    let mut words = vec![0u16; offset / 2];
    let header = DROPFILES {
        pFiles: offset as u32,
        fWide: BOOL(1),
        ..Default::default()
    };
    unsafe {
        words
            .as_mut_ptr()
            .cast::<DROPFILES>()
            .write_unaligned(header)
    };
    words.extend(path.as_os_str().encode_wide().chain([0, 0]));
    global(&words)
}

// Ownership of the allocation passes to the recipient via ReleaseStgMedium.
fn global<T: Copy>(values: &[T]) -> Result<STGMEDIUM> {
    unsafe {
        let mem = GlobalAlloc(GMEM_MOVEABLE, std::mem::size_of_val(values))?;
        let dest = GlobalLock(mem).cast::<T>();
        if dest.is_null() {
            let _ = GlobalFree(Some(mem));
            return Err(E_FAIL.into());
        }
        dest.copy_from_nonoverlapping(values.as_ptr(), values.len());
        let _ = GlobalUnlock(mem);
        Ok(STGMEDIUM {
            tymed: TYMED_HGLOBAL.0 as u32,
            u: STGMEDIUM_0 { hGlobal: mem },
            ..Default::default()
        })
    }
}

impl IDataObject_Impl for Transfer_Impl {
    fn GetData(&self, request: *const FORMATETC) -> Result<STGMEDIUM> {
        self.QueryGetData(request).ok()?;
        match &self.payload {
            Payload::Text { text } => global(&text.encode_utf16().chain([0]).collect::<Vec<_>>()),
            Payload::File { name, .. } | Payload::Workspace { name, .. } if unsafe { (*request).cfFormat } == self.descriptor => {
                let mut filename = [0_u16; 260];
                let safe = transfer_name(&self.payload, name);
                let encoded = safe.encode_utf16().collect::<Vec<_>>();
                if encoded.len() >= filename.len() {
                    return Err(E_FAIL.into());
                }
                filename[..encoded.len()].copy_from_slice(&encoded);
                let file = FILEDESCRIPTORW {
                    dwFlags: (FD_UNICODE.0 | FD_PROGRESSUI.0 | FD_ATTRIBUTES.0) as u32,
                    dwFileAttributes: 0x80,
                    cFileName: filename,
                    ..Default::default()
                };
                global(&[FILEGROUPDESCRIPTORW {
                    cItems: 1,
                    fgd: [file],
                }])
            }
            Payload::File { name, .. } | Payload::Workspace { name, .. } => {
                let safe = transfer_name(&self.payload, name);
                self.poll_file(true);
                let folder = self
                    .cache
                    .get()
                    .and_then(|result| result.as_ref().ok())
                    .ok_or(E_FAIL)?;
                let path = folder.path().join(safe);
                if unsafe { (*request).cfFormat } == CF_HDROP.0 {
                    let medium = path_medium(&path)?;
                    self.shared_path.store(true, Ordering::Relaxed);
                    return Ok(medium);
                }
                let path = HSTRING::from(path.as_os_str());
                let stream = unsafe {
                    SHCreateStreamOnFileEx(
                        &path,
                        STGM_SHARE_DENY_WRITE.0 | STGM_READ.0,
                        0,
                        false,
                        None,
                    )?
                };
                Ok(STGMEDIUM {
                    tymed: TYMED_ISTREAM.0 as u32,
                    u: STGMEDIUM_0 {
                        pstm: ManuallyDrop::new(Some(stream)),
                    },
                    ..Default::default()
                })
            }
        }
    }
    fn QueryGetData(&self, request: *const FORMATETC) -> HRESULT {
        let Some(req) = (unsafe { request.as_ref() }) else {
            return DV_E_FORMATETC;
        };
        if self.formats().iter().any(|f| {
            f.cfFormat == req.cfFormat
                && f.dwAspect == req.dwAspect
                && f.tymed & req.tymed != 0
                && (req.lindex == f.lindex || req.lindex == -1)
        }) {
            S_OK
        } else {
            DV_E_FORMATETC
        }
    }
    fn EnumFormatEtc(&self, direction: u32) -> Result<IEnumFORMATETC> {
        if direction != DATADIR_GET.0 as u32 {
            return Err(E_NOTIMPL.into());
        }
        unsafe { SHCreateStdEnumFmtEtc(&self.formats()) }
    }
    fn GetDataHere(&self, _: *const FORMATETC, _: *mut STGMEDIUM) -> Result<()> {
        Err(E_NOTIMPL.into())
    }
    fn GetCanonicalFormatEtc(&self, _: *const FORMATETC, _: *mut FORMATETC) -> HRESULT {
        E_NOTIMPL
    }
    fn SetData(&self, _: *const FORMATETC, _: *const STGMEDIUM, _: BOOL) -> Result<()> {
        Err(E_NOTIMPL.into())
    }
    fn DAdvise(&self, _: *const FORMATETC, _: u32, _: Ref<'_, IAdviseSink>) -> Result<u32> {
        Err(E_NOTIMPL.into())
    }
    fn DUnadvise(&self, _: u32) -> Result<()> {
        Err(E_NOTIMPL.into())
    }
    fn EnumDAdvise(&self) -> Result<IEnumSTATDATA> {
        Err(E_NOTIMPL.into())
    }
}

// Fractions of the client area survive WebView zoom and per-monitor DPI changes.
type Position = [f64; 2];

fn inside(hwnd: HWND) -> Option<Position> {
    unsafe {
        let mut pt = POINT::default();
        GetCursorPos(&mut pt).ok()?;
        let hit = WindowFromPoint(pt);
        if hit != hwnd && !IsChild(hwnd, hit).as_bool() {
            return None;
        }
        let mut rect = RECT::default();
        GetClientRect(hwnd, &mut rect).ok()?;
        if !ScreenToClient(hwnd, &mut pt).as_bool()
            || !(0..rect.right).contains(&pt.x)
            || !(0..rect.bottom).contains(&pt.y)
        {
            return None;
        }
        Some([
            pt.x as f64 / rect.right as f64,
            pt.y as f64 / rect.bottom as f64,
        ])
    }
}

struct Tracking {
    hwnd: HWND,
    data: IDataObject,
    moves: tauri::ipc::Channel<Option<Position>>,
    last: Cell<Option<Position>>,
}

impl Tracking {
    fn update(&self) -> Option<Position> {
        let position = inside(self.hwnd);
        if position.is_none() {
            let transfer: &Transfer = unsafe { self.data.as_impl() };
            transfer.pending.get_or_init(|| prepare(&transfer.payload));
        }
        if self.last.replace(position) != position {
            let _ = self.moves.send(position);
        }
        position
    }
}

#[derive(Default)]
#[implement(IDropSource)]
struct DragSource {
    tracking: Option<Tracking>,
    released: Cell<Option<Position>>,
}

impl DragSource {
    fn advance(
        &self,
        escape: bool,
        keys: MODIFIERKEYS_FLAGS,
        position: Option<Position>,
    ) -> HRESULT {
        if escape {
            DRAGDROP_S_CANCEL
        } else if keys.contains(MK_LBUTTON) {
            S_OK
        } else if let Some(point) = position {
            // The webview receives the original reference through the command result.
            // Cancel the OS drop so an input or native file handler cannot also consume it.
            self.released.set(Some(point));
            DRAGDROP_S_CANCEL
        } else {
            DRAGDROP_S_DROP
        }
    }
}

impl IDropSource_Impl for DragSource_Impl {
    fn QueryContinueDrag(&self, escape: BOOL, keys: MODIFIERKEYS_FLAGS) -> HRESULT {
        let position = self.tracking.as_ref().and_then(Tracking::update);
        self.advance(escape.as_bool(), keys, position)
    }
    fn GiveFeedback(&self, _: DROPEFFECT) -> HRESULT {
        if self.tracking.as_ref().and_then(Tracking::update).is_some() {
            unsafe {
                if let Ok(cursor) = LoadCursorW(None, IDC_HAND) {
                    SetCursor(Some(cursor));
                    return S_OK;
                }
            }
        }
        DRAGDROP_S_USEDEFAULTCURSORS
    }
}

fn drag(
    payload: Payload,
    hwnd: HWND,
    moves: tauri::ipc::Channel<Option<Position>>,
) -> std::result::Result<Option<Position>, String> {
    // Capture belongs to the foreground window thread, as does the OLE drag loop.
    unsafe { OleInitialize(None) }.map_err(|e| e.to_string())?;
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { OleUninitialize() }
        }
    }
    let _apartment = Apartment;
    if unsafe { GetAsyncKeyState(VK_LBUTTON.0 as i32) } >= 0 {
        return Ok(None);
    }
    let transfer = Transfer::new(payload).map_err(|e| e.to_string())?;
    let data: IDataObject = transfer.into();
    let source: IDropSource = DragSource {
        tracking: Some(Tracking {
            hwnd,
            data: data.clone(),
            moves,
            last: Cell::new(None),
        }),
        released: Cell::new(None),
    }
    .into();
    let mut effect = DROPEFFECT::default();
    let result = unsafe {
        let _ = ReleaseCapture();
        DoDragDrop(&data, &source, DROPEFFECT_COPY, &mut effect)
    };
    let transfer: &Transfer = unsafe { data.as_impl() };
    if result != DRAGDROP_S_CANCEL {
        if let Some(Err(message)) = transfer.cache.get() {
            return Err(message.clone());
        }
    }
    result.ok().map_err(|err| err.to_string())?;
    let tracker: &DragSource = unsafe { source.as_impl() };
    Ok(tracker.released.get())
}

#[tauri::command]
pub async fn start_canvas_drag(
    webview: tauri::Webview,
    payload: Payload,
    moves: tauri::ipc::Channel<Option<Position>>,
) -> std::result::Result<Option<Position>, String> {
    if webview.label() != "main" {
        return Err("仅支持从主窗口拖出".into());
    }
    let handle = webview.window().hwnd().map_err(|e| e.to_string())?.0 as isize;
    let (send, receive) = tokio::sync::oneshot::channel();
    webview
        .run_on_main_thread(move || {
            let _ = send.send(drag(payload, HWND(handle as *mut _), moves));
        })
        .map_err(|e| e.to_string())?;
    receive.await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows::Win32::System::Ole::ReleaseStgMedium;

    #[test]
    fn shell_can_inspect_then_read_a_virtual_file_without_a_canvas_login() {
        unsafe { OleInitialize(None).unwrap() };
        let transfer = Transfer::new(Payload::File {
            id: 42,
            course: Some(12),
            module: false,
            name: "讲义/第三讲.pdf".into(),
        })
        .unwrap();
        let formats = transfer.formats();
        let data: IDataObject = transfer.into();
        let transfer: &Transfer = unsafe { data.as_impl() };
        unsafe {
            let mut descriptor = data.GetData(&formats[0]).unwrap();
            let handle = descriptor.u.hGlobal;
            let group = GlobalLock(handle).cast::<FILEGROUPDESCRIPTORW>();
            assert!(!group.is_null());
            let filename = (*group).fgd[0].cFileName;
            assert_eq!(
                String::from_utf16_lossy(&filename).trim_end_matches(char::from(0)),
                "讲义_第三讲.pdf"
            );
            let _ = GlobalUnlock(handle);
            ReleaseStgMedium(&mut descriptor);
            assert!(transfer.cache.get().is_none());

            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("讲义_第三讲.pdf");
            std::fs::write(&path, b"demo").unwrap();
            transfer.cache.set(Ok(dir)).unwrap();
            let mut content = data.GetData(&formats[1]).unwrap();
            let mut bytes = [0_u8; 4];
            let stream = content.u.pstm.as_ref().unwrap();
            stream
                .Read(bytes.as_mut_ptr().cast(), 4, None)
                .ok()
                .unwrap();
            assert_eq!(&bytes, b"demo");
            ReleaseStgMedium(&mut content);
            let mut paths = data.GetData(&transfer.formats()[2]).unwrap();
            let mut buf = [0_u16; 512];
            let n = DragQueryFileW(HDROP(paths.u.hGlobal.0), 0, Some(&mut buf));
            assert_eq!(
                String::from_utf16_lossy(&buf[..n as usize]),
                path.to_string_lossy()
            );
            ReleaseStgMedium(&mut paths);
            transfer.shared_path.store(false, Ordering::Relaxed);
            let source: IDropSource = DragSource::default().into();
            assert_eq!(
                source.QueryContinueDrag(true, MK_LBUTTON),
                DRAGDROP_S_CANCEL
            );
            assert_eq!(
                source.QueryContinueDrag(false, MODIFIERKEYS_FLAGS(0)),
                DRAGDROP_S_DROP
            );
            assert_eq!(source.QueryContinueDrag(false, MK_LBUTTON), S_OK);
            drop(source);
            drop(data);
            OleUninitialize();
        }
    }

    #[test]
    fn crossing_the_window_does_not_end_the_session() {
        let source = DragSource::default();
        let point = Some([0.77, 0.36]);
        for pos in [point, None, point, None, point] {
            assert_eq!(source.advance(false, MK_LBUTTON, pos), S_OK);
            assert_eq!(source.released.get(), None);
        }
        assert_eq!(
            source.advance(false, MODIFIERKEYS_FLAGS(0), point),
            DRAGDROP_S_CANCEL
        );
        assert_eq!(source.released.get(), point);
        let cancelled = DragSource::default();
        assert_eq!(
            cancelled.advance(true, MODIFIERKEYS_FLAGS(0), point),
            DRAGDROP_S_CANCEL
        );
        assert_eq!(cancelled.released.get(), None);
    }

    #[test]
    fn pending_file_keeps_the_window_thread_responsive() {
        use windows::Win32::{
            Foundation::{LPARAM, WPARAM},
            UI::WindowsAndMessaging::{
                CreateWindowExW, DestroyWindow, SendMessageTimeoutW, HWND_MESSAGE,
                SMTO_BLOCK, WM_NULL,
            },
        };

        unsafe {
            OleInitialize(None).unwrap();
            let window = CreateWindowExW(
                Default::default(), windows::core::w!("STATIC"), None, Default::default(),
                0, 0, 0, 0, Some(HWND_MESSAGE), None, None, None,
            ).unwrap();
            let raw = window.0 as isize;
            // The worker only completes once the STA responds to another thread.
            let pending = PendingFile::start(async move {
                let sent = SendMessageTimeoutW(
                    HWND(raw as *mut _), WM_NULL, WPARAM(0), LPARAM(0), SMTO_BLOCK, 2000, None,
                );
                if sent.0 == 0 {
                    return Err("window stopped processing messages".to_owned());
                }
                tempfile::tempdir().map_err(|e| e.to_string())
            });
            let ready = pending.wait();
            DestroyWindow(window).unwrap();
            OleUninitialize();
            assert!(ready);
            pending.rx.lock().unwrap().try_recv().unwrap().unwrap();
        }
    }

    #[test]
    fn windows_folder_copies_a_pending_file_on_drop() {
        use windows::Win32::{Foundation::POINTL, System::Ole::IDropTarget};
        unsafe {
            OleInitialize(None).unwrap();
            let dest = tempfile::tempdir().unwrap();
            let folder: IShellItem =
                SHCreateItemFromParsingName(&HSTRING::from(dest.path().as_os_str()), None).unwrap();
            let target: IDropTarget = folder.BindToHandler(None, &BHID_SFUIObject).unwrap();
            let transfer = Transfer::new(Payload::File {
                id: 42,
                course: None,
                module: false,
                name: "第一讲.pdf".into(),
            })
            .unwrap();
            assert!(transfer
                .pending
                .set(Some(PendingFile::start(async {
                    tokio::time::sleep(Duration::from_millis(350)).await;
                    let dir = tempfile::tempdir().unwrap();
                    std::fs::write(dir.path().join("第一讲.pdf"), b"demo").unwrap();
                    Ok(dir)
                })))
                .is_ok());
            let data: IDataObject = transfer.into();
            let mut effect = DROPEFFECT_COPY;
            target
                .DragEnter(&data, MK_LBUTTON, POINTL::default(), &mut effect)
                .unwrap();
            assert_eq!(effect, DROPEFFECT_COPY);
            target
                .Drop(&data, MODIFIERKEYS_FLAGS(0), POINTL::default(), &mut effect)
                .unwrap();
            let path = dest.path().join("第一讲.pdf");
            assert_eq!(std::fs::read(path).unwrap(), b"demo");
            drop((target, folder, data));
            OleUninitialize();
        }
    }
}
