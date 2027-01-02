import { expect, it } from "vitest";
import { current, entry, navigateWorkspace, start } from "../../lib/pane_navigation";

it("keeps the surviving pane's deep links and forward history when its neighbour closes", () => {
  let state = start(entry("/today"));
  const target = entry("/assignments?id=8&assignmentId=9");
  state = navigateWorkspace(state, { type: "open", id: "primary", beside: true, location: target });
  state = navigateWorkspace(state, { type: "open", id: "secondary", location: entry("/calendar") });
  state = navigateWorkspace(state, { type: "go", id: "secondary", delta: -1 });
  state = navigateWorkspace(state, { type: "open", id: "secondary", location: entry("/today") });
  expect(state.active).toBe("primary");
  state = navigateWorkspace(state, { type: "close", id: "primary" });
  expect(state.active).toBe("secondary");
  expect(current(state.panes[0])).toBe(target);
  state = navigateWorkspace(state, { type: "go", id: "secondary", delta: 1 });
  expect(current(state.panes[0]).pathname).toBe("/calendar");
});

it("temporarily skips pages already visible elsewhere without losing the trail", () => {
  let state = start(entry("/files"));
  state = navigateWorkspace(state, { type: "open", id: "primary", location: entry("/agent") });
  state = navigateWorkspace(state, { type: "open", id: "primary", location: entry("/video") });
  state = navigateWorkspace(state, { type: "open", id: "primary", location: entry("/agent"), beside: true });
  state = navigateWorkspace(state, { type: "go", id: "primary", delta: -1 });
  expect(current(state.panes[0]).pathname).toBe("/files");
  state = navigateWorkspace(state, { type: "close", id: "secondary" });
  state = navigateWorkspace(state, { type: "go", id: "primary", delta: 1 });
  expect(current(state.panes[0]).pathname).toBe("/agent");
});
