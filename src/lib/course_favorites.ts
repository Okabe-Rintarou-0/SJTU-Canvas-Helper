import { createContext } from "react";

export const COURSE_FAVORITE_LIMIT = 10;

export interface CourseFavorite {
  key: string;
  label: string;
}

export const EMPTY_COURSE_FAVORITES: CourseFavorite[] = [];

interface CourseFavorites {
  entries: CourseFavorite[];
  saving: boolean;
  save?: (entries: CourseFavorite[]) => void;
  loadError?: string;
}

export const CourseFavoritesContext = createContext<CourseFavorites | null>(null);
