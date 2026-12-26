import { describe, expect, it, vi } from "vitest";
import CodeRenderer from "../code_renderer";
import { fireEvent, render, screen, waitFor } from "../../test/test-utils";

const pyCode = `print("hello world")
for i in range(10):
    print(i)`;

const pyFileData = new TextEncoder().encode(pyCode).buffer;

const largeLines = Array.from({ length: 5500 }, (_, i) => `line ${i + 1}`);
const largeCode = largeLines.join("\n");
const largeFileData = new TextEncoder().encode(largeCode).buffer;

describe("CodeRenderer", () => {
  it("renders code content from binary fileData with syntax highlighting", async () => {
    const { container } = render(
      <CodeRenderer
        document={{
            uri: "blob:test",
            fileName: "test.py",
            fileType: "py",
            fileData: pyFileData,
          }}
      />
    );

    // content is split into token spans by SyntaxHighlighter
    expect(container.textContent).toContain('print("hello world")');
    expect(container.textContent).toContain("for i in range(10):");
    expect(container.textContent).toContain("print(i)");

    // syntax-highlighted tokens should have Prism token classes
    expect(container.querySelector('code[class*="language-py"]')).toBeInTheDocument();
    await waitFor(() => expect(container.querySelector('span[class*="token"]')).toBeInTheDocument());
  });

  it("uses fileType as syntax language", () => {
    const { container } = render(
      <CodeRenderer
        document={{
            uri: "blob:test",
            fileName: "test.py",
            fileType: "py",
            fileData: pyFileData,
          }}
      />
    );

    const codeEl = container.querySelector('code[class*="language-"]');
    expect(codeEl).toBeInTheDocument();
    expect(codeEl!.className).toContain("language-py");
  });

  it("navigates existing search marks and lets the second Escape reach the preview", async () => {
    const onKeyDown = vi.fn();
    const { container } = render(
      <div onKeyDown={onKeyDown}>
        <CodeRenderer document={{ uri: "blob:test", fileName: "test.py", fileType: "py", fileData: pyFileData }} />
      </div>
    );
    await waitFor(() => expect(container.querySelector('span[class*="token"]')).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    const search = screen.getByRole("textbox");
    search.focus();
    fireEvent.change(search, { target: { value: "print" } });
    const marks = [...container.querySelectorAll("mark[data-code-match]")];
    expect(marks).toHaveLength(2);
    expect(marks[0]).toHaveAttribute("data-active-match");
    fireEvent.keyDown(search, { key: "Enter" });
    expect(container.querySelector("mark[data-active-match]")).toBe(marks[1]);
    expect(container.querySelector("mark[data-code-match]")).toBe(marks[0]);

    onKeyDown.mockClear();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(search).not.toBeInTheDocument();
    expect(onKeyDown).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("button", { name: "搜索" }), { key: "Escape" });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
  });

  it("skips syntax highlighting for large files and shows warning", () => {
    const { container } = render(
      <CodeRenderer
        document={{
            uri: "blob:test",
            fileName: "large.html",
            fileType: "html",
            fileData: largeFileData,
          }}
      />
    );

    // should show the size warning
    expect(screen.getByText(/已跳过语法高亮/)).toBeInTheDocument();
    expect(screen.getByText(/5500 行/)).toBeInTheDocument();

    // content should still be visible as plain text (virtual scroll renders visible lines)
    expect(container.textContent).toContain("line 1");
    expect(container.textContent).not.toContain("line 5500");
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "line 5500" } });
    expect(container.querySelector("mark[data-active-match]")).toHaveTextContent("line 5500");

    // no Prism token spans
    expect(container.querySelector('span[class*="token"]')).not.toBeInTheDocument();
  });
});
