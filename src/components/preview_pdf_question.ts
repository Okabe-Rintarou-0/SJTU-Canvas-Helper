import { createContext, type MutableRefObject } from "react";
import type { PreviewDocument } from "../lib/preview_format";
import type { PdfExcerpt, PdfExcerptReference } from "../lib/agent_references";

export type AskAboutPdf = (reference: PdfExcerptReference) => boolean | Promise<boolean>;
export type FilePageRequest = { page: number; sheet?: string; key: string };
export type FilePreviewPreparation = {
  referenceMs?: number;
  prepareMs: number;
  cacheLookupMs?: number;
  fromDisk: boolean;
  remoteSize?: number;
};

// Retained by the owning tab even while an inactive renderer is released.
export type ReadingPosition = { page?: number; scale?: number; sheet?: string; scrollTop?: number; rotation?: number; time?: number };

export const PreviewDockContext = createContext<HTMLElement | null>(null);
export const PdfQuestionContext = createContext<{ ask: AskAboutPdf; courseId?: number } | undefined>(undefined);
export const FilePreviewContext = createContext<{
  pageRequest?: FilePageRequest;
  position?: MutableRefObject<ReadingPosition>;
  preparation?: FilePreviewPreparation;
  document?: PreviewDocument;
  positionChanged?: () => void;
  askNested?: AskAboutPdf;
  ask?: (excerpt: PdfExcerpt, document: PreviewDocument) => Promise<boolean>;
} | undefined>(undefined);
