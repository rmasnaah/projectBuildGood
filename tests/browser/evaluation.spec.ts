import { readFile } from "node:fs/promises";
import { test, expect, attach, card, consent, history, runToCompletion, HISTORY_KEY, VIDEO_DATE } from "./fixtures";
import { EVALUATION_RULE } from "../../src/evaluation/results";

test("reload preserves labels/results, exact metadata reattaches, export contains only metadata", async ({ ownerPage: page }) => {
  await expect(page.getByRole("button", { name: "Add videos", exact: true })).toBeDisabled();
  await expect(page.getByLabel("Select one or more local videos")).toBeDisabled();
  await consent(page);
  await attach(page);
  const clip = card(page);
  await clip.getByLabel("Expected behavior").selectOption("gesture");
  await clip.getByLabel("Evaluation split").selectOption("held-out");
  await clip.getByLabel("Action start · seconds").fill("0.5");
  await clip.getByLabel("Action end · seconds").fill("1.5");
  await clip.getByLabel("Notes").fill("Synthetic test pattern; no people; not accuracy evidence.");
  await clip.getByRole("button", { name: "Open local preview" }).click();
  const preview = clip.getByLabel(/Local preview of/);
  await expect.poll(() => preview.evaluate((v) => (v as HTMLVideoElement).readyState)).toBeGreaterThanOrEqual(2);
  expect(await preview.evaluate((v) => (v as HTMLVideoElement).videoWidth)).toBe(160);
  await clip.getByRole("button", { name: "Close preview", exact: true }).first().click();
  await runToCompletion(page);
  const saved = (await history(page))[0];
  expect(saved.result).toMatchObject({ rule: EVALUATION_RULE, samples: 180 });
  expect(saved.result!.trackedSamples).toBeGreaterThanOrEqual(0);
  expect(saved.result!.trackedSamples).toBeLessThanOrEqual(180);
  expect(saved.result!.coverage).toBe(saved.result!.trackedSamples / 180);
  expect(saved.result!.candidateTimes.every((time) => time >= 0 && time < 12)).toBe(true);
  expect(saved.result!.duration).toBeCloseTo(12, 1);
  // A synthetic pattern is not pose ground truth. Do not pin inferred poses or
  // flags: model/backend versions can hallucinate landmarks on a test pattern.
  await expect(clip.getByText(`${(saved.result!.coverage * 100).toFixed(1)}%${saved.result!.coverage < 0.8 ? " · low" : ""}`, { exact: true })).toBeVisible();

  await page.reload();
  await expect(card(page).getByText("Video detached · reattach to run", { exact: false })).toBeVisible();
  expect(await history(page)).toEqual([saved]);
  await expect(card(page).getByLabel("Expected behavior")).toHaveValue("gesture");
  await expect(card(page).getByLabel("Evaluation split")).toHaveValue("held-out");
  await expect(card(page).getByLabel("Action start · seconds")).toHaveValue("0.5");
  await expect(card(page).getByLabel("Action end · seconds")).toHaveValue("1.5");
  await expect(card(page).getByLabel("Notes")).toHaveValue(saved.notes);
  await expect(card(page).getByRole("button", { name: "Run again" })).toBeDisabled();
  await expect(card(page).getByRole("button", { name: "Open local preview" })).toHaveCount(0);
  await consent(page);
  await attach(page);
  await attach(page);
  await expect(page.getByRole("article")).toHaveCount(1);
  await expect(card(page).getByText(/Attached in this session/)).toBeVisible();
  expect(await history(page)).toEqual([saved]);

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export evaluation results as JSON" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("ai-guard-evaluation.json");
  const exported = JSON.parse(await readFile((await download.path())!, "utf8"));
  expect(Object.keys(exported).sort()).toEqual(["clips", "exportedAt", "limitations", "rule"]);
  expect(exported.clips).toEqual([saved]);
  expect(Object.keys(exported.clips[0]).sort()).toEqual([
    "duration", "end", "expected", "id", "lastModified", "name", "notes", "onset", "result", "size", "split",
  ]);
  expect(exported.limitations).toContain("Videos are excluded");
  const serialized = JSON.stringify(exported);
  expect(serialized).not.toMatch(/blob:|data:video|base64|\"(file|frames|video|bytes)\":/);
  expect(serialized.length).toBeLessThan(5000);
  expect(await page.evaluate(() => indexedDB.databases())).toEqual([]);
  expect(await page.evaluate(() => localStorage.getItem("ai-guard.events.v1"))).toBeNull();
});

test("reattachment requires every metadata field to match", async ({ ownerPage: page }) => {
  await consent(page);
  await attach(page);
  const original = (await history(page))[0];
  await page.reload();
  await consent(page);
  await attach(page, { name: "renamed-pattern.webm" });
  await attach(page, { lastModified: VIDEO_DATE + 1 });
  await attach(page, { extraByte: true });
  await expect(page.getByRole("article")).toHaveCount(4);
  expect((await history(page))[0]).toEqual(original);
  await expect(page.getByRole("article").first().getByText(/Video detached · reattach to run/)).toBeVisible();
  await attach(page);
  await expect(page.getByRole("article")).toHaveCount(4);
  await expect(page.getByRole("article").first().getByText(/Attached in this session/)).toBeVisible();
  expect(new Set((await history(page)).map((entry) => entry.id)).size).toBe(4);
});

test("cancelling after real sampling saves no partial result and retains a completed rerun", async ({ ownerPage: page }) => {
  await consent(page);
  await attach(page);
  const original = (await history(page))[0];
  const cancelAfterSampling = async () => {
    await card(page).getByRole("button", { name: /Run evaluation|Run again/ }).click();
    const progress = page.getByRole("progressbar");
    await expect.poll(async () => Number(await progress.getAttribute("aria-valuenow")), { timeout: 100_000 }).toBeGreaterThan(0);
    await card(page).getByRole("button", { name: "Cancel run" }).click();
    await expect(page.getByRole("alert")).toContainText("Evaluation cancelled. No partial result was saved.");
    await expect(progress).toHaveCount(0);
  };
  await cancelAfterSampling();
  expect(await history(page)).toEqual([original]);
  await runToCompletion(page);
  const completed = (await history(page))[0];
  await cancelAfterSampling();
  expect(await history(page)).toEqual([completed]);
  await page.reload();
  expect(await history(page)).toEqual([completed]);
  await expect(card(page).getByRole("button", { name: "Run again" })).toBeDisabled();
});

test("leaving during sampling aborts without persisting an unfinished result", async ({ ownerPage: page }) => {
  await consent(page);
  await attach(page);
  const original = (await history(page))[0];
  await card(page).getByRole("button", { name: "Run evaluation" }).click();
  await expect.poll(async () => Number(await page.getByRole("progressbar").getAttribute("aria-valuenow")), { timeout: 100_000 }).toBeGreaterThan(0);
  await page.getByRole("link", { name: "Settings", exact: true }).click();
  await page.getByRole("link", { name: "Evaluation", exact: true }).click();
  await expect(card(page).getByText(/Video detached · reattach to run/)).toBeVisible();
  expect(await history(page)).toEqual([original]);
});

test("invalid video reports a decode error without saving a result", async ({ ownerPage: page }) => {
  await consent(page);
  await page.getByLabel("Select one or more local videos").setInputFiles({
    name: "corrupt.webm", mimeType: "video/webm", buffer: Buffer.from("not a video"),
  });
  await card(page, "corrupt.webm").getByRole("button", { name: "Run evaluation" }).click();
  await expect(page.getByRole("alert")).toContainText("The browser could not decode this video");
  expect((await history(page))[0].result).toBeUndefined();
  await expect(page.getByRole("progressbar")).toHaveCount(0);
});

test("browser auth fixture grants no real server access", async ({ ownerPage: page, request }) => {
  // APIRequestContext bypasses browser interception and has no session cookies.
  expect((await (await request.get("/api/auth/status")).json()).authenticated).toBe(false);
  for (const endpoint of [
    "/api/sms/send", "/api/sms/setup", "/api/sms/auto/arm",
    "/api/sms/auto/disarm", "/api/sms/auto/trigger", "/api/auth/logout",
  ]) {
    expect((await request.post(endpoint, { data: {} })).status()).toBe(401);
  }
  for (const endpoint of ["/api/sms/setup", "/api/sms/auto/status"]) {
    expect((await request.get(endpoint)).status()).toBe(401);
  }
  const clean = await page.context().browser()!.newContext();
  try {
    const visitor = await clean.newPage();
    await visitor.goto("/evaluation");
    await expect(visitor.getByLabel("Owner access PIN")).toBeVisible();
    await expect(visitor.getByRole("heading", { name: "Evaluate the rule" })).toHaveCount(0);
    expect(await visitor.evaluate((key) => localStorage.getItem(key), HISTORY_KEY)).toBeNull();
  } finally {
    await clean.close();
  }
});
