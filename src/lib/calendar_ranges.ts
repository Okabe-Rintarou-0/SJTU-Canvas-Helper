import dayjs from "dayjs";
import { useEffect, useMemo, useState } from "react";

export type CalendarRange = { start: string; end: string };
type RangeResult<T> = { value?: T; error?: true };
type RangeEntry<T> = {
  range: CalendarRange;
  expiresAt: number;
  result?: RangeResult<T>;
  request?: Promise<void>;
};

const covers = (outer: CalendarRange, inner: CalendarRange) => outer.start <= inner.start && outer.end >= inner.end;

export function mergeCalendarRanges(ranges: CalendarRange[]): CalendarRange[] {
  const merged: CalendarRange[] = [];
  for (const range of [...ranges].sort((a, b) => a.start.localeCompare(b.start))) {
    const previous = merged[merged.length - 1];
    if (previous && range.start <= dayjs(previous.end).add(1, "day").format("YYYY-MM-DD")) {
      previous.end = previous.end > range.end ? previous.end : range.end;
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

// A range that covers both views is fetched once; navigating away from a
// month retains its recent data and doesn't restart already-covered requests.
export function useCalendarRanges<T>(
  scope: object | undefined,
  month: CalendarRange,
  upcoming: CalendarRange,
  fetchRange: (range: CalendarRange) => Promise<T>,
  ttl: number | ((value: T) => number),
) {
  const cache = useMemo(() => ({ scope, entries: [] as RangeEntry<T>[] }), [scope]).entries;
  const [, setRevision] = useState(0);
  useEffect(() => {
    if (!scope) return;
    let active = true;
    const now = Date.now();
    const desired = [month, upcoming];
    const missing = desired.filter((range) => !cache.some((entry) => covers(entry.range, range)
      && (entry.request || entry.expiresAt > now)));
    for (const range of mergeCalendarRanges(missing)) {
      const entry: RangeEntry<T> = { range, expiresAt: 0 };
      cache.push(entry);
      entry.request = fetchRange(range).then(
        (value) => {
          entry.result = { value };
          entry.expiresAt = Date.now() + (typeof ttl === "number" ? ttl : ttl(value));
        },
        () => { entry.result = { error: true }; },
      ).finally(() => { entry.request = undefined; });
    }
    const requests = cache.filter((entry) => entry.request && desired.some((range) => covers(entry.range, range)));
    const publish = () => { if (active) setRevision((revision) => revision + 1); };
    for (const entry of requests) void entry.request!.then(publish);
    // Bound the navigation cache, keeping current and in-flight windows.
    for (let index = 0; index < cache.length && cache.length > 16;) {
      const entry = cache[index];
      if (!entry.request && !desired.some((range) => covers(entry.range, range))) cache.splice(index, 1);
      else index++;
    }
    return () => { active = false; };
  }, [scope, month, upcoming, fetchRange, ttl, cache]);

  function result(range: CalendarRange): RangeResult<T> | undefined {
    return [...cache].reverse().find((entry) => entry.result && covers(entry.range, range))?.result;
  }

  return {
    month: scope ? result(month) : undefined,
    upcoming: scope ? result(upcoming) : undefined,
  };
}
