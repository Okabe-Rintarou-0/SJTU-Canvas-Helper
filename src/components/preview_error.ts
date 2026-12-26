import { createContext } from "react";

export const PreviewErrorContext = createContext<((message?: string) => void) | undefined>(undefined);
