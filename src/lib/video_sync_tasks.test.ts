import { expect, it } from "vitest";
import { estimateVideoSyncTransfer, formatVideoSyncEta } from "./video_sync_tasks";

it("waits for meaningful byte progress and smooths changes in throughput", () => {
  const mb = 1024 * 1024;
  const start = estimateVideoSyncTransfer({ time: 0, processed: 0, remaining: 10 * mb });
  const first = estimateVideoSyncTransfer({ time: 1000, processed: mb, remaining: 9 * mb }, start);
  expect(first.seconds).toBeUndefined();
  const second = estimateVideoSyncTransfer({ time: 2000, processed: 3 * mb, remaining: 7 * mb }, first);
  expect(second.speed).toBeGreaterThan(mb);
  expect(second.speed).toBeLessThan(2 * mb);
  expect(second.seconds).toBeGreaterThan(4);
  expect(second.seconds).toBeLessThan(7);
  expect(estimateVideoSyncTransfer({ time: 3000, processed: 0, remaining: 10 * mb }, second).seconds).toBeUndefined();
  expect(estimateVideoSyncTransfer({ time: 4000, processed: 10 * mb, remaining: 0 }, second).seconds).toBeUndefined();
});

it("formats estimates in seconds, minutes, and hours", () => {
  expect(formatVideoSyncEta(44)).toBe("约 45 秒");
  expect(formatVideoSyncEta(129)).toBe("约 2 分 10 秒");
  expect(formatVideoSyncEta(3900)).toBe("约 1 小时 5 分");
});
