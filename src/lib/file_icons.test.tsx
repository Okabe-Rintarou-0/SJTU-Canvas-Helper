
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

it.each([
  ["Lecture.PDF", "PictureAsPdfOutlinedIcon", "rgb(220, 38, 38)"],
  ["作业.docx", "DescriptionOutlinedIcon", "rgb(37, 99, 235)"],
  ["Slides.pptx", "SlideshowOutlinedIcon", "rgb(234, 88, 12)"],
  ["成绩.csv", "TableChartOutlinedIcon", "rgb(22, 163, 74)"],
  ["资料.7z", "FolderZipOutlinedIcon", "rgb(161, 98, 7)"],
  ["project.zip", "FolderZipOutlinedIcon", "rgb(161, 98, 7)"],
])("renders the MUI Outlined icon for %s at both sizes", (display_name, testId, color) => {
  const file = { display_name } as File;
  const { container } = render(<>{getFileIcon(file)}{getBigFileIcon(file)}</>);
  const icons = container.querySelectorAll(`[data-testid="${testId}"]`);
  expect(icons).toHaveLength(2);
  for (const [icon, fontSize] of [[icons[0], "22px"], [icons[1], "38px"]] as const) {
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(getComputedStyle(icon).color).toBe(color);
    expect(getComputedStyle(icon).fontSize).toBe(fontSize);
  }
});

it.each([
  ["实验.ipynb", "", "file-code", "#4f46e5"],
  ["README.md", "", "file-text", "#64748b"],
  ["截图.png", "", "file-image", "#0891b2"],
  ["实验截图", "image/png", "file-image", "#0891b2"],
  ["录屏.mp4", "", "file-video-camera", "#7c3aed"],
  ["实验录屏", "video", "file-video-camera", "#7c3aed"],
  ["录音.flac", "", "file-volume", "#0f766e"],
  ["实验录音", "audio/wav", "file-volume", "#0f766e"],
  ["data.unknown", "", "file", "#64748b"],
  [".gitignore", "", "file", "#64748b"],
])("renders the Lucide glyph for %s (%s) at both sizes", (display_name, mime_class, icon, color) => {
  const file = { display_name, filename: "unused.docx", mime_class } as File;
  const { container } = render(<>{getFileIcon(file)}{getBigFileIcon(file)}</>);
  const glyphs = container.querySelectorAll("svg");
  expect(glyphs).toHaveLength(2);
  for (const [glyph, size] of [[glyphs[0], "20"], [glyphs[1], "36"]] as const) {
    expect(glyph).toHaveClass("lucide-" + icon);
    expect(glyph).toHaveAttribute("stroke", color);
    expect(glyph).toHaveAttribute("stroke-width", "1.75");
    expect(glyph).toHaveAttribute("width", size);
    expect(glyph).toHaveAttribute("height", size);
    expect(glyph).toHaveAttribute("aria-hidden", "true");
  }
});

it("uses the stored filename when there is no display name", () => {
  const file = { display_name: "", filename: "Slides.PPTX" } as File;
  const { container } = render(getFileIcon(file));
  expect(container.querySelector("svg")).toHaveAttribute("data-testid", "SlideshowOutlinedIcon");
});
