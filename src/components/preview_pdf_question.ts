import { createContext } from "react";
import type { IDocument } from "@cyntler/react-doc-viewer";
import type { PdfExcerpt, PdfExcerptReference } from "../lib/agent_references";

export type AskAboutPdf = (reference: PdfExcerptReference) => boolean | Promise<boolean>;
export type FilePageRequest = { page: number; key: string };
export type FilePreviewPreparation = {
  referenceMs?: number;
  prepareMs: number;
  cacheLookupMs?: number;
  fromDisk: boolean;
  remoteSize?: number;
};

export const PdfQuestionContext = createContext<{ ask: AskAboutPdf; courseId?: number } | undefined>(undefined);
export const FilePreviewContext = createContext<{
  pageRequest?: FilePageRequest;
  preparation?: FilePreviewPreparation;
  ask?: (excerpt: PdfExcerpt, document: Pick<IDocument, "uri" | "fileName">) => Promise<boolean>;
} | undefined>(undefined);
