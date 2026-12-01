export interface VideoSummarySource {
  key: string;
  title: string;
  included: boolean;
  sources: string[];
  warnings: string[];
}
export function validSummarySources(value: unknown): value is VideoSummarySource[] {
  return Array.isArray(value) && value.every((item) => item && typeof item.key === "string"
    && typeof item.title === "string" && typeof item.included === "boolean"
    && Array.isArray(item.sources) && item.sources.every((source: unknown) => typeof source === "string")
    && Array.isArray(item.warnings) && item.warnings.every((warning: unknown) => typeof warning === "string"));
}
