import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  claimGenerationJob,
  recoverRunningJobs,
} from "../app/db/generation-jobs.server";
import { eraseExpiredData } from "../app/db/retention.server";
import { startGenerationWorker } from "../app/services/generation-worker.server";

vi.mock("../app/shopify.server", () => ({ unauthenticated: {} }));
vi.mock("../app/db.server", () => ({ default: {} }));
vi.mock("../app/db/retention.server", () => ({ eraseExpiredData: vi.fn() }));
vi.mock("../app/db/generation-jobs.server", () => ({
  claimGenerationJob: vi.fn(),
  recoverRunningJobs: vi.fn(),
}));
vi.mock("../app/services/generated-data-cleanup.server", () => ({
  getShopsInCleanup: () => [],
}));

const minute = 60_000;
const log = vi.spyOn(console, "log");
const error = vi.spyOn(console, "error");

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  globalThis.generationWorkerStarted = undefined;
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

test("erases expired data at the start and every hour, and logs it", async () => {
  startGenerationWorker();
  await vi.advanceTimersByTimeAsync(59 * minute);
  expect(eraseExpiredData).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(2 * minute);
  expect(eraseExpiredData).toHaveBeenCalledTimes(2);
  expect(log.mock.calls).toEqual([
    ["Expired data erasure succeeded."],
    ["Expired data erasure succeeded."],
  ]);
  expect(error).not.toHaveBeenCalled();
  expect(recoverRunningJobs).toHaveBeenCalledTimes(1);
  expect(claimGenerationJob).toHaveBeenCalled();
});

test("logs a failed erasure without its message and retries before any job", async () => {
  vi.mocked(eraseExpiredData).mockImplementation(() => {
    throw new Error("secret of example.myshopify.com");
  });
  startGenerationWorker();
  await vi.advanceTimersByTimeAsync(minute - 1);
  expect(eraseExpiredData).toHaveBeenCalledTimes(1);
  expect(error).toHaveBeenCalledWith("Expired data erasure failed.");
  expect(error.mock.calls.join()).not.toContain("secret");
  expect(log).not.toHaveBeenCalled();
  expect(claimGenerationJob).not.toHaveBeenCalled();

  vi.mocked(eraseExpiredData).mockReset();
  await vi.advanceTimersByTimeAsync(2);
  expect(log).toHaveBeenCalledWith("Expired data erasure succeeded.");
  expect(claimGenerationJob).toHaveBeenCalled();
});
