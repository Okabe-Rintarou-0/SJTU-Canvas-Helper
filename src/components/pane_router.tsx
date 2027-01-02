import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type PropsWithChildren } from "react";
import { createPath, Router, UNSAFE_LocationContext, useLocation, useNavigate, type Navigator } from "react-router-dom";
import { useAccountTransitioning } from "../lib/account_transition";
import { current, entry, navigateWorkspace, start, type PaneState } from "../lib/pane_navigation";
import { SplitContext, Navigation, usePanes, type Controller } from "../lib/split_context";

// The shell and the pane headers use the same navigator as ordinary Links.
export function PaneRouter({ pane, children, peerLabel }: PropsWithChildren<{ pane: PaneState; peerLabel?: string }>) {
  const { panes, dispatch, courses } = usePanes();
  const { id } = pane;
  const navigator = useMemo<Navigator>(() => ({
    createHref: to => typeof to === "string" ? to : createPath(to),
    push: (to, state) => dispatch({ type: "open", id, location: entry(to, state) }),
    replace: (to, state) => dispatch({ type: "open", id, location: entry(to, state), replace: true }),
    go: delta => dispatch({ type: "go", id, delta }),
  }), [dispatch, id]);
  const peer = panes.find(p => p.id !== id)?.id;
  const setPage = useCallback((page: string) => {
    if (page) dispatch({ type: "open", location: entry("/" + page), id, beside: true, course: courses[id] });
    else if (peer) dispatch({ type: "close", id: peer });
  }, [id, peer, dispatch, courses]);
  const openCompanion = useCallback(() => dispatch({ type: "open", id, beside: true, course: courses[id],
    location: entry("/agent", { focusAgentComposer: true }) }), [id, dispatch, courses]);
  return <UNSAFE_LocationContext.Provider value={null!}>
    <Router navigator={navigator} location={current(pane)}>
      <SplitContext.Provider value={{ open: !!peer, peerLabel, setPage, openCompanion }}>{children}</SplitContext.Provider>
    </Router>
  </UNSAFE_LocationContext.Provider>;
}

export function WorkspaceRouter({ children }: PropsWithChildren) {
  const location = useLocation();
  const navigate = useNavigate();
  const [workspace, dispatch] = useReducer(navigateWorkspace, location, start);
  const [picker, setPicker] = useState<PaneState["id"]>();
  const [positions, setPositions] = useState<Controller["positions"]>({ first: "primary", primary: "左栏", secondary: "右栏" });
  const pane = workspace.panes.find(p => p.id === workspace.active)!;
  const courses = useRef<Controller["courses"]>({}).current;
  const changing = useAccountTransitioning();
  useEffect(() => {
    if (changing) {
      setPicker(undefined);
      delete courses.primary;
      delete courses.secondary;
      dispatch({ type: "reset" });
    }
  }, [changing, courses]);
  // Mirror the active URL for reloads. A Link outside the shell (e.g. setup)
  // may also change the outer route; don't overwrite that navigation.
  const outerKey = useRef(location.key);
  const url = createPath(current(pane));
  useEffect(() => {
    const external = location.key !== outerKey.current;
    outerKey.current = location.key;
    if (url === createPath(location)) return;
    if (external && !location.state?.workspaceMirror) {
      dispatch({ type: "open", id: pane.id, location });
    } else navigate(url, { replace: true, state: { workspaceMirror: true } });
  }, [url, location, navigate, pane.id]);
  return <Navigation.Provider value={{ ...workspace, dispatch, courses, picker, setPicker, positions, setPositions }}>
    <PaneRouter pane={pane}>{children}</PaneRouter>
  </Navigation.Provider>;
}
