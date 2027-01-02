export interface ReleaseHighlight {
  title: string;
  description: string;
  image?: string;
  animation?: string;
  screenshot?: boolean;
}

export interface ReleaseChangeLog {
  version: string;
  date: string;
  items: string[];
  highlights?: ReleaseHighlight[];
}

function parseVersion(version: string) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([\da-zA-Z.-]+))?(?:\+[\da-zA-Z.-]+)?$/.exec(version);
  if (!match) return null;
  return { core: match.slice(1, 4).map(Number), pre: match[4]?.split(".") };
}

export function compareVersions(left: string, right: string): number | null {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) return null;
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return a.core[i] - b.core[i];
  }
  if (!a.pre || !b.pre) return a.pre ? -1 : b.pre ? 1 : 0;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === y) continue;
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) return Number(x) - Number(y);
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

function isHighlight(value: unknown): value is ReleaseHighlight {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<ReleaseHighlight>;
  return typeof entry.title === "string" && typeof entry.description === "string" &&
    (entry.animation === undefined || typeof entry.animation === "string") &&
    (entry.screenshot === undefined || typeof entry.screenshot === "boolean") &&
    (entry.image === undefined || (typeof entry.image === "string" && entry.image.startsWith("/updates/")));
}

function parseReleaseChangeLog(value: unknown): ReleaseChangeLog | null {
  if (!value || typeof value !== "object") return null;
  const { version, date, items, highlights } = value as Partial<ReleaseChangeLog>;
  if (typeof version !== "string" || typeof date !== "string" ||
    !Array.isArray(items) || !items.length || !items.every((item) => typeof item === "string")) return null;
  return { version, date, items, highlights: Array.isArray(highlights) ? highlights.filter(isHighlight) : undefined };
}

/** A missing previous version previews just the target release. */
export function getCumulativeChanges(
  previousVersion: string | null,
  targetVersion: string,
  bundledLogs: unknown,
): ReleaseChangeLog[] {
  const logs = new Map<string, ReleaseChangeLog>();
  const candidates = Array.isArray(bundledLogs) ? bundledLogs : [];
  for (const candidate of candidates) {
    const log = parseReleaseChangeLog(candidate);
    if (!log) continue;
    const untilTarget = compareVersions(log.version, targetVersion);
    if (untilTarget === null || untilTarget > 0) continue;
    const included = previousVersion === null
      ? untilTarget === 0
      : (compareVersions(log.version, previousVersion) ?? 0) > 0;
    if (included) logs.set(log.version.replace(/^v/, ""), log);
  }
  return [...logs.values()].sort((a, b) => compareVersions(b.version, a.version) ?? 0);
}
