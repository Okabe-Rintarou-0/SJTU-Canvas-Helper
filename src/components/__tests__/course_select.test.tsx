import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import CourseFavoritesProvider from "../course_favorites_provider";
import CourseSelect from "../course_select";
import { appDataRequest } from "../../lib/app_data";
import type { Course } from "../../lib/model";
import { createDataMock } from "../../test/app_data_mock";

const data = createDataMock();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string, args: Parameters<typeof data.invoke>[0]) => command === "read_account_info"
    ? Promise.resolve({ current_account: "Default" })
    : data.invoke(args),
}));

afterEach(() => { cleanup(); data.reset(); });

const courses: Course[] = Array.from({ length: 40 }, (_, index) => ({
  id: index + 1,
  uuid: `course-${index + 1}`,
  name: `课程 ${index + 1}`,
  course_code: `COURSE-${index + 1}`,
  enrollments: [],
  access_restricted_by_date: false,
  teachers: [],
  term: {
    id: 1,
    name: "2026 Fall",
    start_at: null,
    end_at: null,
    created_at: null,
    workflow_state: "active",
  },
}));

it.each([undefined, 1])("keeps scrolling during unrelated parent updates with stable props (value: %s)", (value) => {
  const onChange = vi.fn();
  const view = render(<CourseSelect courses={courses} value={value} onChange={onChange} />);
  fireEvent.mouseDown(screen.getByRole("combobox"));
  const list = screen.getByRole("listbox");
  list.scrollTop = 480;
  fireEvent.scroll(list);
  for (let update = 0; update < 3; update++) {
    view.rerender(<CourseSelect courses={courses} value={value} onChange={onChange} />);
    expect(screen.getByRole("listbox")).toBe(list);
    expect(list.scrollTop).toBe(480);
  }
  fireEvent.click(within(list).getByRole("option", { name: /课程 40/ }));
  expect(onChange).toHaveBeenCalledWith(40);
}, 15_000);

it("persists the pinned order across pages with different course lists", async () => {
  const onChange = vi.fn();
  const options = courses.slice(0, 4);
  const firstPage = render(
    <CourseFavoritesProvider><CourseSelect courses={options} value={1} onChange={onChange} /></CourseFavoritesProvider>,
  );
  const input = screen.getByRole("combobox");
  act(() => input.focus());
  fireEvent.mouseDown(input);
  fireEvent.change(input, { target: { value: "课程 3" } });
  const firstList = within(screen.getByRole("listbox"));
  const star = firstList.getByRole("button", { name: /^收藏 课程 3\b/ });
  await waitFor(() => expect(star).toBeEnabled());
  fireEvent.mouseDown(star);
  fireEvent.click(star);
  expect(await firstList.findByRole("button", { name: /^取消收藏 课程 3\b/ })).toHaveAttribute("aria-pressed", "true");
  expect(input).toHaveValue("课程 3");
  fireEvent.change(input, { target: { value: "" } });
  expect(firstList.getAllByRole("option")[0]).toHaveTextContent("课程 3");

  fireEvent.keyDown(input, { key: "End" });
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  await firstList.findByRole("button", { name: /^取消收藏 课程 4\b/ });
  expect(onChange).not.toHaveBeenCalled();

  firstPage.unmount();

  render(
    <CourseFavoritesProvider>
      <CourseSelect courses={options.slice(1)} value={2} onChange={onChange} />
    </CourseFavoritesProvider>,
  );
  fireEvent.mouseDown(screen.getByRole("combobox"));
  const list = within(screen.getByRole("listbox"));
  await list.findByRole("button", { name: /^取消收藏 课程 4\b/ });
  const pinnedOptions = list.getAllByRole("option").slice(0, 2);
  expect(pinnedOptions[0]).toHaveTextContent("课程 3");
  expect(pinnedOptions[1]).toHaveTextContent("课程 4");
  fireEvent.keyDown(window, { key: "1", code: "Digit1", altKey: true });
  expect(onChange).not.toHaveBeenCalled();
});

it("allows a tenth favorite and frees a slot when a course is unstarred", async () => {
  await appDataRequest("Default", {
    op: "put", category: "state", collection: "course-favorites", key: "favorites", version: 1,
    value: courses.slice(0, 9).map((course) => ({ key: `canvas:${course.id}`, label: course.name })),
  });
  render(<CourseFavoritesProvider><CourseSelect courses={courses.slice(0, 11)} /></CourseFavoritesProvider>);
  fireEvent.mouseDown(screen.getByRole("combobox"));
  const list = within(screen.getByRole("listbox"));
  const tenth = list.getByRole("button", { name: /^收藏 课程 10\b/ });
  const eleventh = list.getByRole("button", { name: /^收藏 课程 11\b/ });
  await waitFor(() => expect(tenth).toBeEnabled());
  fireEvent.click(tenth);
  const unstar = await list.findByRole("button", { name: /^取消收藏 课程 10\b/ });
  expect(eleventh).toBeDisabled();
  fireEvent.click(unstar);
  await waitFor(() => expect(eleventh).toBeEnabled());
});

it("displays a summer term in Chinese and finds it by its original name", () => {
  const summerCourse = { ...courses[0], term: { ...courses[0].term, name: "2026-2027 Summer" } };
  render(<CourseSelect courses={[summerCourse, courses[1]]} value={summerCourse.id} />);
  const input = screen.getByRole("combobox");
  expect(input).toHaveValue("课程 1（2026-2027 夏 · 未知教师）");
  fireEvent.mouseDown(input);
  fireEvent.change(input, { target: { value: "summer" } });
  expect(screen.getByRole("option", { name: /课程 1 2026-2027 夏/ })).toBeVisible();
  expect(screen.getAllByRole("option")).toHaveLength(1);
});

it("preserves the open course list and scroll position across parent updates with a selected course", () => {
  const value = 1;
  const onChange = vi.fn();
  const view = render(<CourseSelect courses={courses} value={value} onChange={(id) => onChange(id)} />);
  fireEvent.mouseDown(screen.getByRole("combobox"));
  const list = screen.getByRole("listbox");
  list.scrollTop = 480;
  fireEvent.scroll(list);

  // Other parent state updates can still supply fresh callbacks with unchanged courses.
  for (let update = 0; update < 3; update++) {
    view.rerender(<CourseSelect courses={courses} value={value} onChange={(id) => onChange(id)} />);
    expect(screen.getByRole("listbox")).toBe(list);
    expect(list.scrollTop).toBe(480);
  }

  fireEvent.click(within(list).getByRole("option", { name: /课程 40/ }));
  expect(onChange).toHaveBeenCalledWith(40);
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
}, 15_000);
