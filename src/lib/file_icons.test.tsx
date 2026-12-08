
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
  const { getAllByTestId, rerender } = render(<>{getFileIcon(file)}{getBigFileIcon(file)}</>);
  expect(getAllByTestId("PictureAsPdfRoundedIcon")).toHaveLength(2);
  const fallback = { ...file, display_name: "", filename: "Slides.PPTX" };
  rerender(<>{getFileIcon(fallback)}{getBigFileIcon(fallback)}</>);
  expect(getAllByTestId("SlideshowRoundedIcon")).toHaveLength(2);
});
