import { useEffect, useId, useState, type RefObject } from "react";

// Keep text nodes in place: replacing spans with <mark> would break PDF
// selections, annotations, links, syntax highlighting and math layout.
function collectRanges(root: Element, expression: RegExp, found: Range[]) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: { node: Node; offset: number }[] = [];
  let value = "";
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.nodeValue || node.parentElement?.closest("style,script,textarea,.katex-mathml")) continue;
    nodes.push({ node, offset: value.length });
    value += node.nodeValue;
  }
  let start = 0;
  for (const match of value.matchAll(expression)) {
    if (found.length >= 5000) break;
    const first = match.index!;
    const last = first + match[0].length;
    while (nodes[start + 1]?.offset <= first) start++;
    let end = start;
    while (nodes[end + 1]?.offset < last) end++;
    const range = document.createRange();
    range.setStart(nodes[start].node, first - nodes[start].offset);
    range.setEnd(nodes[end].node, last - nodes[end].offset);
    found.push(range);
  }
}

export function useTextHighlights(container: RefObject<HTMLElement>, query: string, within?: string) {
  const id = "preview" + useId().replace(/\W/g, "");
  const [ranges, setRanges] = useState<Range[]>([]);
  const term = query.trim();
  useEffect(() => {
    const element = container.current;
    if (!element || !term) {
      setRanges(previous => previous.length ? [] : previous);
      return;
    }
    const expression = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"), "giu");
    let timer = 0;
    const update = () => {
      const found: Range[] = [];
      const roots = within ? element.querySelectorAll(within) : [element];
      for (const root of roots) {
        if (found.length >= 5000) break;
        collectRanges(root, expression, found);
      }
      if (typeof Highlight !== "undefined" && CSS.highlights) {
        CSS.highlights.set(id, new Highlight(...found));
      }
      setRanges(found);
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = window.setTimeout(update, 120);
    };
    const observer = new MutationObserver(schedule);
    observer.observe(element, { childList: true, subtree: true, characterData: true });
    schedule();
    return () => {
      observer.disconnect();
      clearTimeout(timer);
      if (typeof Highlight !== "undefined") CSS.highlights?.delete(id);
    };
  }, [container, id, term, within]);

  return {
    ranges,
    style: { ["& ::highlight(" + id + ")"]: { backgroundColor: "#ffe583", color: "#301900" } },
  };
}
