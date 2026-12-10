import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import JBoxDirPickerDialog from "../jbox_dir_picker_dialog";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

afterEach(() => {
  cleanup();
  invoke.mockReset();
});

it("shows the nearest existing ancestor and lets the user choose it or browse an exact subfolder", async () => {
  const requestedPath = "Canvas/Fall/测试课程";
  invoke.mockImplementation(async (command) => {
    if (command === "browse_jbox_directory") {
      return {
        requestedPath, path: "Canvas/Fall", fellBack: true, entries: [
          { name: "讲义", type: "dir", path: "Canvas/Fall/讲义" },
          { name: "说明.pdf", type: "file", path: "Canvas/Fall/说明.pdf" },
        ],
      };
    }
    return [];
  });
  const close = vi.fn();
  const select = vi.fn();
  render(<JBoxDirPickerDialog initialPath={requestedPath} close={close} select={select} />);

  expect(invoke).toHaveBeenCalledWith("browse_jbox_directory", { path: requestedPath, fallbackToAncestor: true });
  expect(await screen.findByRole("alert")).toHaveTextContent("目录「Canvas/Fall/测试课程」尚未在云盘创建");
  expect(screen.getByRole("button", { name: "Fall" })).toBeVisible();
  expect(screen.queryByText("说明.pdf")).not.toBeInTheDocument();
  const choose = screen.getByRole("button", { name: "选择此目录" });
  expect(choose).toBeEnabled();

  fireEvent.click(screen.getByRole("button", { name: "讲义" }));
  expect(invoke).toHaveBeenLastCalledWith("list_jbox_directory", { path: "Canvas/Fall/讲义" });
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  await waitFor(() => expect(choose).toBeEnabled());
  fireEvent.click(choose);
  expect(select).toHaveBeenCalledExactlyOnceWith("Canvas/Fall/讲义");
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
});

it("retries a failed initial request at the exact requested path", async () => {
  invoke.mockRejectedValueOnce("云盘登录失败").mockResolvedValueOnce([]);
  render(<JBoxDirPickerDialog initialPath="Canvas/Fall" close={vi.fn()} select={vi.fn()} />);

  expect(await screen.findByRole("alert")).toHaveTextContent("云盘登录失败");
  expect(screen.getByRole("button", { name: "选择此目录" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(invoke).toHaveBeenLastCalledWith("list_jbox_directory", { path: "Canvas/Fall" });
  await waitFor(() => expect(screen.getByRole("button", { name: "选择此目录" })).toBeEnabled());
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});
