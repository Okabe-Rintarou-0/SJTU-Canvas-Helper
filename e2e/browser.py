"""Browser journeys for the production bundle. Run yarn build first."""
import os
from pathlib import Path
import re
import unittest
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

HERE = Path(__file__).resolve().parent
DIST = (HERE.parent / "dist").resolve()
ORIGIN = "http://127.0.0.1:1437"


def serve(route):
    url = urlsplit(route.request.url)
    asset = (DIST / url.path.lstrip("/")).resolve()
    if url.scheme + "://" + url.netloc != ORIGIN or not asset.is_relative_to(DIST):
        return route.abort()
    if route.request.resource_type == "document":
        asset = DIST / "index.html"
    if asset.is_file():
        return route.fulfill(path=asset)
    return route.abort()


class Workspace(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not (DIST / "index.html").is_file():
            raise RuntimeError("Run yarn build before the browser suite")
        pw = sync_playwright().start()
        cls.addClassCleanup(pw.stop)
        cls.browser = pw.chromium.launch(channel="msedge" if os.name == "nt" else None)
        cls.addClassCleanup(cls.browser.close)

    def setUp(self):
        context = self.browser.new_context(viewport={"width": 1440, "height": 880},
                                           timezone_id="Asia/Shanghai", service_workers="block")
        self.addCleanup(context.close)
        p = self.p = context.new_page()
        p.set_default_timeout(6500)
        p.clock.set_fixed_time("2026-12-26T12:00:00+08:00")
        p.route("**/*", serve)
        p.add_init_script(path=HERE / "ipc.js")
        self.errors = []
        p.on("console", lambda msg: self.errors.append(msg.text) if msg.text.startswith("Missing mock: ") else None)
        p.on("pageerror", lambda exc: self.errors.append(str(exc)))

    def tearDown(self):
        self.assertEqual(self.errors, [])

    def visit(self, page):
        self.p.goto(f"{ORIGIN}/{page}", timeout=30000)

    def button(self, name):
        return self.p.get_by_role("button", name=name, exact=True).first

    def course(self, page):
        self.visit(page)
        self.p.get_by_text("数字信号处理", exact=True).first.click()

    def storage(self):
        self.visit("settings")
        self.p.get_by_role("tab", name="存储与数据").click()

    def preview(self):
        self.course("files")
        self.p.get_by_text("Demo.js", exact=True).first.click()
        expect(self.p.locator("[data-preview-root]").first).to_contain_text("42")

    def test_split_command_does_not_reopen_other_filter(self):
        p = self.p
        p.set_viewport_size({"width": 802, "height": 630})
        self.course("assignments")
        self.button("打开分屏").click()
        p.get_by_role("menuitem", name="文件管理", exact=True).click()
        self.button("交换分屏位置").click()
        files = p.locator('[data-page="files"]:visible').first
        trigger = files.get_by_role("button", name="筛选", include_hidden=True)
        trigger.click()
        expect(trigger).to_have_attribute("aria-expanded", "true")
        p.keyboard.press("Escape")
        expect(trigger).to_be_focused()
        p.keyboard.press("Control+k")
        p.get_by_role("textbox", name="查找页面").fill("课程日历")
        p.keyboard.press("Enter")
        expect(p.get_by_role("main", name="课程日历")).to_be_visible()
        expect(p.locator('[data-page="assignments"]:visible').first).to_be_visible()
        expect(p.get_by_role("menu")).to_have_count(0)
        self.button("返回文件").click()
        expect(trigger).to_be_visible()
        expect(trigger).not_to_have_attribute("aria-expanded", "true")

    def test_shortcuts_follow_a_jump_to_an_existing_pane(self):
        self.course("files")
        self.button("打开分屏").click()
        self.p.get_by_role("menuitem", name="日程管理", exact=True).click()
        self.p.get_by_role("button", name=re.compile("左栏切换页面")).click()
        self.p.get_by_role("button", name=re.compile("^日程管理")).click()
        expect(self.p.locator("[data-active-pane]")).to_have_attribute("data-page", "calendar")
        self.p.keyboard.press("Control+k")
        expect(self.p.get_by_role("dialog", name="切换右栏页面")).to_be_visible()

    def test_parallel_readers_keep_separate_history_and_selection(self):
        self.course("files")
        self.button("打开分屏").click()
        self.p.get_by_role("menuitem", name="文件管理", exact=True).click()
        left = self.p.get_by_role("region", name="左栏", exact=True)
        right = self.p.get_by_role("region", name="右栏", exact=True)
        left.get_by_label("搜索文件", exact=True).fill("Demo")
        right.get_by_label("搜索文件", exact=True).fill("Log")
        expect(left.get_by_text("Log.txt", exact=True)).to_have_count(0)
        left.get_by_text("Demo.js", exact=True).click()
        right.get_by_text("Log.txt", exact=True).click()
        left.get_by_role("button", name=re.compile("切换页面")).click()
        self.p.get_by_role("button", name="作业列表", exact=True).click()
        expect(left.get_by_role("button", name="返回文件")).to_be_visible()
        expect(right.locator("[data-preview-root]:visible")).to_contain_text("Log.txt")
        self.button("返回文件").click()
        expect(left.locator("[data-preview-root]:visible")).to_contain_text("Demo.js")
        self.button("交换分屏位置").click()
        self.button("退出分屏").click()
        expect(self.p.locator("[data-preview-root]:visible")).to_contain_text("Log.txt")

    def test_file_chat_preserves_reader(self):
        self.preview()
        self.button("问 Agents").click()
        expect(self.p.locator('[data-page="agent"]:visible')).to_have_count(1)
        expect(self.p.locator("[data-preview-root]:visible").first).to_contain_text("42")
        self.button("关闭右栏").click()
        expect(self.p.locator("[data-preview-root]:visible").first).to_contain_text("42")

    def test_back_after_navigation(self):
        self.course("files")
        self.p.get_by_label("搜索文件", exact=True).fill("Demo")
        self.p.locator('nav a[href="/calendar"]').first.click()
        expect(self.button("回到今天")).to_be_visible()
        self.p.keyboard.press("Alt+ArrowLeft")
        expect(self.p.get_by_label("搜索文件", exact=True)).to_have_value("Demo")

    def test_folder_backspace(self):
        self.course("files")
        self.p.get_by_text("课堂讲义", exact=True).first.click()
        expect(self.p.get_by_text("Demo.js", exact=True)).not_to_be_visible()
        self.p.keyboard.press("Backspace")
        expect(self.p.get_by_text("Demo.js", exact=True)).to_be_visible()

    def test_quick_look_escape(self):
        self.course("files")
        file = self.p.get_by_text("Demo.js", exact=True)
        file.hover()
        self.p.keyboard.press("Space")
        expect(self.p.locator("[data-preview-root]:visible").first).to_contain_text("42")
        self.p.keyboard.press("Escape")
        expect(self.p.locator("[data-preview-root]:visible")).to_have_count(0)
        expect(file).to_be_visible()

    def test_filter_and_clear_files(self):
        self.course("files")
        search = self.p.get_by_label("搜索文件", exact=True)
        search.fill("Demo")
        expect(self.p.get_by_text("Demo.js", exact=True)).to_be_visible()
        expect(self.p.get_by_text("Log.txt", exact=True)).to_have_count(0)
        search.fill("")
        expect(self.p.get_by_text("Log.txt", exact=True)).to_be_visible()

    def test_pending_assignments(self):
        self.course("assignments")
        graded = self.p.get_by_text("绪论", exact=True)
        expect(graded).to_be_visible()
        self.button("只看未完成").click()
        expect(graded).not_to_be_visible()
        expect(self.p.get_by_text("第二章 习题", exact=True)).to_be_visible()
        self.button("只看未完成").click()
        expect(graded).to_be_visible()

    def test_page_context_follows_selection_without_changing_the_draft(self):
        self.course("assignments")
        self.p.get_by_text("第二章 习题", exact=True).first.click()
        self.button("与 Agents 分屏").click()
        chat = self.p.locator('[data-page="agent"]:visible').first
        refs = chat.get_by_label("已添加的引用")
        expect(refs).to_contain_text("第二章 习题")
        prompt = chat.get_by_role("textbox", name="消息")
        prompt.fill("比较两份作业")
        pane = self.p.locator('[data-page="assignments"]')
        switch = pane.get_by_role("combobox", name="切换作业")
        if switch.is_visible():
            switch.click()
            self.p.get_by_role("option", name="绪论", exact=False).click()
        else:
            pane.get_by_role("navigation", name="作业目录").get_by_text("绪论").click()
        add = chat.get_by_role("button", name="引用 绪论")
        expect(add).to_be_visible()
        expect(refs).not_to_contain_text("绪论")
        add.click()
        expect(refs).to_contain_text("绪论")
        expect(refs).to_contain_text("第二章 习题")
        expect(prompt).to_contain_text("比较两份作业")

    def test_assignment_context_in_chat(self):
        self.course("assignments")
        self.p.get_by_text("第二章 习题", exact=True).first.click()
        self.button("问 Agents").click()
        expect(self.p.locator('[data-page="agent"]:visible').first).to_contain_text("第二章 习题")

    def test_context_uses_the_open_reader_before_the_folder(self):
        self.preview()
        self.button("与 Agents 分屏").click()
        chat = self.p.locator('[data-page="agent"]:visible').first
        expect(chat.get_by_label("已添加的引用")).to_contain_text("Demo.js")
        expect(chat).not_to_contain_text("当前文件夹")
        expect(self.p.locator("[data-preview-root]:visible").first).to_contain_text("42")
        if self.button("文件列表").is_visible():
            self.button("文件列表").click()
        self.p.locator('[data-page="files"]:visible').get_by_text("Log.txt", exact=True).filter(visible=True).first.click()
        expect(chat.get_by_label("已添加的引用")).to_contain_text("Log.txt")
        expect(chat.get_by_label("已添加的引用")).not_to_contain_text("Demo.js")

    def test_context_uses_the_focused_day_even_across_years(self):
        self.visit("today")
        self.button("下一周").click()
        self.p.get_by_role("button", name=re.compile("^1 月 5 日 ·")).click()
        self.button("与 Agents 分屏").click()
        chat = self.p.locator('[data-page="agent"]:visible').first
        expect(chat).to_contain_text("2027-01-05")
        expect(chat).not_to_contain_text("期末考试1")

    def test_today_deep_link_to_exam(self):
        self.visit("today")
        self.button("下一周").click()
        self.p.get_by_role("button", name=re.compile("^1 月 5 日 ·")).click()
        self.p.get_by_role("link", name="课程日历").click()
        exam = self.p.get_by_role("button", name=re.compile("^1 月 5 日，")).first
        expect(exam).to_have_attribute("aria-pressed", "true")
        expect(self.p.get_by_role("region", name="1 月 5 日事项").get_by_text("期末考试1")).to_be_visible()

    def test_calendar_adjacent_month(self):
        self.visit("calendar")
        day = self.p.get_by_role("button", name=re.compile("^1 月 1 日，")).first
        expect(day).to_have_accessible_name(re.compile("3 项课程或考试"))
        day.click()
        expect(self.p.get_by_role("button", name=re.compile("^1 月 1 日，")).first).to_have_attribute("aria-pressed", "true")

    def test_calendar_return_into_view(self):
        self.p.set_viewport_size({"width": 802, "height": 630})
        self.visit("calendar")
        self.button("下个月").click()
        expect(self.button("选择月份 · 2027 年 1 月")).to_be_visible()
        self.button("回到今天").click()
        today = self.p.get_by_role("button", name=re.compile("^12 月 26 日，")).first
        expect(today).to_have_attribute("aria-pressed", "true")
        expect(today).to_be_in_viewport()

    def test_video_select_only_matches(self):
        self.course("video")
        self.p.get_by_label("搜索课堂", exact=True).fill("开卷")
        day = self.p.get_by_role("checkbox", name=re.compile("^选择日期"))
        day.check()
        self.p.get_by_label("搜索课堂", exact=True).fill("")
        sections = self.p.get_by_role("checkbox", name=re.compile("^选择小节"))
        expect(sections).to_have_count(3)
        expect(sections.nth(0)).to_be_checked()
        expect(sections.nth(1)).not_to_be_checked()
        expect(sections.nth(2)).not_to_be_checked()

    def test_preference_survives_reload(self):
        self.visit("settings")
        prefs = self.p.get_by_role("tab", name="界面偏好")
        prefs.click()
        self.button("左侧").click()
        self.p.reload()
        prefs.click()
        expect(self.button("左侧")).to_have_attribute("aria-pressed", "true")

    def test_storage_to_sessions_and_back(self):
        self.storage()
        self.p.get_by_role("link", name="管理会话").click()
        expect(self.p.get_by_label("会话历史", exact=True).first).to_contain_text("如何阅读课件")
        self.p.keyboard.press("Alt+ArrowLeft")
        expect(self.button("管理文件")).to_be_visible()

    def test_cancel_migration(self):
        self.storage()
        self.button("迁移目录").click()
        path = self.p.get_by_role("textbox", name="应用数据保存目录")
        original = path.input_value()
        path.fill("E:/other")
        self.button("取消").click()
        self.button("迁移目录").click()
        expect(path).to_have_value(original)

    def test_cancel_delete_after_search(self):
        self.storage()
        self.button("管理文件").click()
        self.p.get_by_role("textbox", name="搜索文件名或路径").fill("_2")
        selected = self.p.get_by_role("checkbox", name="选择 Lecture_2.pdf")
        selected.check()
        self.button("删除所选").click()
        expect(self.button("确认删除")).to_be_visible()
        self.button("取消").click()
        expect(selected).to_be_checked()

    def test_session_pin_and_unpin(self):
        self.visit("agent")
        self.p.get_by_text("如何阅读课件", exact=True).first.hover()
        self.button("置顶会话 · 如何阅读课件").click()
        self.p.get_by_text("如何阅读课件", exact=True).first.hover()
        self.button("取消置顶 · 如何阅读课件").click()
        expect(self.button("置顶会话 · 如何阅读课件")).to_be_attached()

    def test_failed_submission_preserves_draft(self):
        self.course("assignments")
        self.button("提交作业").click()
        self.button("选择上传文件").click()
        draft = self.p.get_by_role("dialog")
        expect(draft).to_contain_text("report.pdf")
        comment = draft.get_by_label("评论")
        comment.fill("补充说明")
        self.button("提交").click()
        expect(self.p.get_by_text("模拟拒绝", exact=False)).to_be_visible()
        expect(comment).to_have_value("补充说明")
        expect(draft).to_contain_text("report.pdf")
        self.assertEqual(self.p.evaluate("window.submission.assignmentId"), 1)
        self.assertEqual(self.p.evaluate("window.submission.comment"), "补充说明")
        self.assertEqual(self.p.evaluate("window.submission.filePaths"), ["D:/demo/report.pdf"])

    def drag_file(self, destination):
        self.course("files")
        p = self.p
        file = p.get_by_text("Demo.js", exact=True)
        file.hover()
        box = file.bounding_box()
        p.mouse.down()
        try:
            p.mouse.move(box["x"] + box["width"] / 2 + 30, box["y"] + box["height"] / 2, steps=5)
            p.locator(f'[data-agent-drop-target="{destination}"]').hover()
        finally:
            p.mouse.up()
        expect(p.locator('[data-page="agent"]:visible').first).to_contain_text("Demo.js")

    def test_drag_file_to_new_chat(self):
        self.drag_file("draft")
        expect(self.p.locator('[data-page="agent"]:visible').first).not_to_contain_text("有什么作业")

    def test_drag_file_to_existing_chat(self):
        self.drag_file("example")
        expect(self.p.locator('[data-page="agent"]:visible').first).to_contain_text("有什么作业")


if __name__ == "__main__":
    unittest.main()
