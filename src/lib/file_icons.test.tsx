
import { expect, it } from "vitest";
import { render } from "@testing-library/react";
import { detectExternalType, getBigFileIcon, getFileIcon } from "./utils";
import type { File, ModuleItem } from "./model";

it("recognizes uppercase external file extensions before query strings and fragments", () => {
  expect(detectExternalType({ external_url: "https://example.test/files/SLIDES.PPT?download=/other#name" } as ModuleItem))
    .toEqual(["SLIDES.PPT", "File"]);
  expect(detectExternalType({ external_url: "https://example.test/docs/index#note.pdf" } as ModuleItem))
    .toEqual(["index", "Link"]);
});

it("uses the visible filename for both icons and falls back to the stored filename", () => {
  const file = { display_name: "Lecture.PDF", filename: "unused.docx", mime_class: "" } as File;
  const { container, rerender } = render(<>{getFileIcon(file)}{getBigFileIcon(file)}</>);
  const extensions = () => [...container.querySelectorAll("svg text")].map((node) => node.textContent);
  expect(extensions()).toEqual(["pdf", "pdf"]);
  const fallback = { ...file, display_name: "", filename: "Slides.PPTX" };
  rerender(<>{getFileIcon(fallback)}{getBigFileIcon(fallback)}</>);
  expect(extensions()).toEqual(["pptx", "pptx"]);
});

it("labels academic files and falls back to a glyph for extensionless files and dotfiles", () => {
  const notebook = { display_name: "实验.ipynb", mime_class: "" } as File;
  const dotfile = { ...notebook, display_name: ".gitignore" };
  const image = { ...notebook, display_name: "实验截图", mime_class: "image" };
  const { container } = render(<>{getFileIcon(notebook)}{getFileIcon(dotfile)}{getFileIcon(image)}</>);
  expect(container.querySelectorAll("svg")).toHaveLength(3);
  expect([...container.querySelectorAll("svg text")].map((node) => node.textContent)).toEqual(["ipynb"]);
  expect(container.querySelectorAll("svg > g:last-child")).toHaveLength(3);
});
