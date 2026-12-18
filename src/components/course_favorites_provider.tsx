import { useEffect, useRef, useState, type ReactNode } from "react";

import { isAccountTransitioning, useAccountTransitioning } from "../lib/account_transition";
import { currentDataAccount, defineDataCollection } from "../lib/app_data";
import { COURSE_FAVORITE_LIMIT, EMPTY_COURSE_FAVORITES, CourseFavoritesContext, type CourseFavorite } from "../lib/course_favorites";
import { useAppMessage } from "../lib/message";

function isFavorite(value: unknown): value is CourseFavorite {
  if (value === null || typeof value !== "object") return false;
  const { key, label } = value as Partial<CourseFavorite>;
  return typeof key === "string" && /^(canvas|videoSpace):\d+$/.test(key)
    && typeof label === "string";
}

const favorites = defineDataCollection<CourseFavorite[]>({
  category: "state",
  name: "course-favorites",
  version: 1,
  validate: (value): value is CourseFavorite[] => Array.isArray(value)
    && value.length <= COURSE_FAVORITE_LIMIT && value.every(isFavorite)
    && new Set(value.map(({ key }) => key)).size === value.length,
});

const RECORD = "favorites";

export default function CourseFavoritesProvider({ children }: { children: ReactNode }) {
  const changingAccount = useAccountTransitioning();
  const [state, setState] = useState<{ account: string; entries: CourseFavorite[] }>();
  const [loadError, setLoadError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [message] = useAppMessage();

  useEffect(() => {
    setState(undefined);
    setLoadError(undefined);
    if (changingAccount) return;

    let active = true;
    async function load() {
      try {
        const account = await currentDataAccount();
        const entries = await favorites.forAccount(account).get(RECORD);
        if (active) setState({ account, entries: entries ?? EMPTY_COURSE_FAVORITES });
      } catch {
        if (active) setLoadError("读取收藏课程失败");
      }
    }
    void load();
    return () => { active = false; };
  }, [changingAccount]);

  async function save(entries: CourseFavorite[]) {
    if (!state || savingRef.current || isAccountTransitioning()) return;
    savingRef.current = true;
    setSaving(true);
    try {
      const saved = await favorites.forAccount(state.account).set(RECORD, entries);
      setState((current) => current === state ? { ...state, entries: saved } : current);
    } catch {
      message.error("保存收藏课程失败，请重试");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  const ready = !changingAccount && state;
  return (
    <CourseFavoritesContext.Provider value={{
      entries: ready ? ready.entries : EMPTY_COURSE_FAVORITES,
      save: ready ? save : undefined,
      saving,
      loadError,
    }}>
      {children}
    </CourseFavoritesContext.Provider>
  );
}
