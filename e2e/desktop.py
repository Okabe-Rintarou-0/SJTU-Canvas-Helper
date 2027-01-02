"""Run against a packaged Windows build with its own portable profile."""
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import unittest

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
EXE = Path(os.getenv("SCH_E2E_EXE", ROOT / "src-tauri/target/debug/SJTU Canvas Helper.exe"))


def until(probe, message, timeout=20):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = probe()
        if value:
            return value
        time.sleep(0.1)
    raise AssertionError(message)


class Desktop(unittest.TestCase):
    def setUp(self):
        if os.name != "nt" or not EXE.is_file():
            self.fail("Build the Windows app with yarn tauri build --debug --no-bundle or set SCH_E2E_EXE")
        temp = tempfile.TemporaryDirectory(prefix="sch-desktop-")
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.downloads = self.root / "测试下载"
        self.downloads.mkdir()
        config = self.root / ".config"
        config.mkdir()
        (config / "PORTABLE").touch()
        (config / "sjtu_canvas_helper_config.json").write_text(json.dumps({
            "onboarding_completed": True, "token": "offline-fixture", "save_path": str(self.downloads),
        }), encoding="utf8")
        self.pw = sync_playwright().start()
        self.addCleanup(self.pw.stop)
        self.exe = shutil.copy2(EXE, self.root)
        self.launch()

    def launch(self):
        profile = self.root / "webview"
        args = ("--remote-debugging-port=0 --remote-debugging-address=127.0.0.1 "
                "--disable-background-networking --host-resolver-rules=\"MAP * ~NOTFOUND, EXCLUDE localhost\"")
        old_ports = {p.stat().st_mtime_ns for p in profile.rglob("DevToolsActivePort")}
        self.proc = subprocess.Popen([self.exe], cwd=self.root, env={
            **os.environ, "HTTPS_PROXY": "http://127.0.0.1:1", "HTTP_PROXY": "http://127.0.0.1:1",
            "NO_PROXY": "127.0.0.1,localhost,tauri.localhost", "WEBVIEW2_USER_DATA_FOLDER": str(profile),
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS": args,
        }, creationflags=subprocess.CREATE_NO_WINDOW)
        self.addCleanup(self.stop, self.proc)

        def debug_port():
            if self.proc.poll() is not None:
                self.fail(f"App exited with {self.proc.returncode}")
            for path in profile.rglob("DevToolsActivePort"):
                try:
                    if path.stat().st_mtime_ns in old_ports:
                        continue
                    content = path.read_text()
                except (FileNotFoundError, PermissionError):
                    continue
                lines = content.splitlines()
                if lines and lines[0].isdigit():
                    return int(lines[0])

        port = until(debug_port, "WebView2 did not create its debugging port")
        browser = self.pw.chromium.connect_over_cdp(f"http://127.0.0.1:{port}", timeout=15000)
        context = browser.contexts[0]
        self.page = context.pages[0] if context.pages else context.wait_for_event("page", timeout=15000)
        self.page.wait_for_url("http://tauri.localhost/**", timeout=15000)
        self.page.set_default_timeout(8000)
        self.page.wait_for_function("!!window.__TAURI_INTERNALS__")
        actual = self.page.evaluate("async () => (await window.__TAURI_INTERNALS__.invoke('get_config')).save_path")
        self.assertEqual(Path(actual), self.downloads)

    def stop(self, proc):
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=10)
        if proc is self.proc:
            until(self.remove_profile, "WebView2 profile locked")

    def remove_profile(self):
        try:
            if (self.root / "webview").exists():
                shutil.rmtree(self.root / "webview")
            return True
        except OSError:
            return False

    def button(self, name):
        return self.page.get_by_role("button", name=name, exact=True)

    def storage(self):
        self.page.locator('a[href="/settings"]').first.click()
        self.page.get_by_role("tab", name="存储与数据").click()

    def test_window_controls(self):
        p = self.page
        p.wait_for_function("document.querySelector('[aria-label=还原窗口],[aria-label=最大化]')")
        initial = p.evaluate("window.__TAURI_INTERNALS__.invoke('plugin:window|is_maximized')")
        for maximized in (not initial, initial):
            self.button("最大化" if maximized else "还原窗口").click()
            expect(self.button("还原窗口" if maximized else "最大化")).to_be_visible()
            self.assertEqual(p.evaluate("window.__TAURI_INTERNALS__.invoke('plugin:window|is_maximized')"), maximized)

    def test_delete_only_confirmed_download(self):
        folder = self.downloads / "课程"
        folder.mkdir()
        selected, keep = folder / "讲义.txt", folder / "保留.txt"
        selected.write_bytes(b"remove")
        keep.write_bytes(b"keep")
        self.storage()
        self.button("管理文件").click()
        self.page.get_by_role("checkbox", name="选择 讲义.txt").check()
        self.button("删除所选").click()
        self.assertTrue(selected.exists())
        self.button("确认删除").click()
        until(lambda: not selected.exists(), "The confirmed file still exists")
        expect(self.page.get_by_role("checkbox", name="选择 保留.txt")).to_be_visible()
        self.assertEqual(keep.read_bytes(), b"keep")

    def test_folder_picker_cancel(self):
        self.storage()
        user32 = ctypes.WinDLL("user32")
        user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
        user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
        user32.IsWindowVisible.argtypes = [wintypes.HWND]
        user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
        callback = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)

        def dialog():
            matches = []

            @callback
            def inspect(hwnd, _):
                pid = wintypes.DWORD()
                user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                if pid.value == self.proc.pid and user32.IsWindowVisible(hwnd):
                    name = ctypes.create_unicode_buffer(64)
                    user32.GetClassNameW(hwnd, name, len(name))
                    if name.value == "#32770":
                        matches.append(hwnd)
                return True

            user32.EnumWindows(inspect, 0)
            return matches[0] if matches else None

        self.assertIsNone(dialog())
        self.button("更改目录").click()
        hwnd = until(dialog, "No native folder picker owned by the test app")
        self.assertTrue(user32.PostMessageW(hwnd, 0x0010, 0, 0))  # WM_CLOSE
        until(lambda: not dialog(), "Picker did not close")
        expect(self.page.get_by_label("下载保存目录")).to_have_value(str(self.downloads))
        self.button("管理文件").click()
        expect(self.page.get_by_role("dialog")).to_be_visible()
        self.assertEqual(Path(self.page.evaluate(
            "async () => (await window.__TAURI_INTERNALS__.invoke('get_config')).save_path")), self.downloads)

    def test_account_survives_restart(self):
        self.page.locator('a[href="/settings"]').first.click()
        self.button("新建账号").click()
        self.page.get_by_label("新账号名称").fill("离线账号")
        self.button("创建账号").click()
        expect(self.button("新建账号")).to_be_visible()
        self.button("关闭窗口").click()
        self.proc.wait(timeout=10)
        self.launch()
        accounts = self.page.evaluate("window.__TAURI_INTERNALS__.invoke('list_accounts')")
        self.assertEqual(set(accounts), {"Default", "离线账号"})

    def open_player(self):
        p = self.page
        expect(self.button("打开分屏")).to_be_visible()
        # Only replace course and video network responses. Keep the native window and player.
        p.add_init_script("""(() => {
            const fetch = window.fetch;
            const replies = {
                list_courses: [{id: 1, name: "测试课堂", course_code: "TEST",term:{id:1,start_at:"2025-01-01",end_at:"2031-12-01",name:"2026 Fall"},
                    enrollments: [{role: "StudentEnrollment"}]}],
                login_canvas_website: true, get_legacy_videos: [], list_video_space_courses: [],
                get_canvas_videos: [{source: "canvas", videoId: "1", videoName: "第一节", weekNumber: 1,
                    courseBeginTime: "2026-09-17 12:50", courseEndTime: "2026-09-17 13:35",
                    playable: true, availability: "ready"}],
                get_video_play_info: {videoPlayResponseVoList: [{rtmpUrlHdv: "blob:fixture"}]},
                get_video_live_sessions: {sessions: []}, get_video_subtitle_versions: {tracks: []}
            };
            window.fetch = (url, options) => {
                const cmd = String(url).split("/").pop();
                if (new URL(url, location.href).hostname === "ipc.localhost" && Object.hasOwn(replies, cmd)) {
                    return Promise.resolve(Response.json(replies[cmd], {headers: {"Tauri-Response": "ok"}}));
                }
                return fetch(url, options);
            };
        })()""")
        p.reload()
        p.locator('nav a[href="/video"]').first.click()
        p.get_by_text("测试课堂", exact=True).first.click()
        self.button("开始观看").click()
        video = p.locator("video:visible").first
        video.evaluate("""async v => {
            const canvas = document.createElement("canvas");
            const ctx = canvas.getContext("2d");
            setInterval(() => ctx.fillRect(0, 0, 50, 50), 100);
            v.muted = true;
            v.srcObject = canvas.captureStream(10);
            await v.play();
        }""")
        video.hover()
        return video

    def test_player_fullscreen_covers_display_and_restores_window(self):
        p = self.page
        video = self.open_player()
        for maximized in (True, False):
            if p.evaluate("window.__TAURI_INTERNALS__.invoke('plugin:window|is_maximized')") != maximized:
                self.button("最大化" if maximized else "还原窗口").click()
            expect(self.button("还原窗口" if maximized else "最大化")).to_be_visible()
            size = p.evaluate("[innerWidth, innerHeight]")
            video.hover()
            self.button("全屏").click()
            # is_fullscreen alone can be true while the WebView still stops at the taskbar.
            p.wait_for_function("""() => {
                const r = document.fullscreenElement?.getBoundingClientRect();
                return r && Math.abs(r.height - screen.height) <= 1 && Math.abs(r.width - screen.width) <= 1;
            }""")
            p.keyboard.press("Escape")
            p.wait_for_function("""async ([w, h]) => !document.fullscreenElement &&
                !await window.__TAURI_INTERNALS__.invoke('plugin:window|is_fullscreen') &&
                innerWidth === w && innerHeight === h""", arg=size)
            self.assertEqual(p.evaluate("window.__TAURI_INTERNALS__.invoke('plugin:window|is_maximized')"), maximized)

    def test_player_picture_in_picture(self):
        p = self.page
        video = self.open_player()
        self.button("系统画中画").click()
        p.wait_for_function("v => document.pictureInPictureElement === v", arg=video.element_handle())
        p.evaluate("document.exitPictureInPicture()")
        expect(video).to_be_visible()


if __name__ == "__main__":
    unittest.main()
