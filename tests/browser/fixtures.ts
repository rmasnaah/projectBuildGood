import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test as base, expect, type Page } from "@playwright/test";
import type { TestClip } from "../../src/evaluation/results";

export const HISTORY_KEY = "ai-guard.evaluation.v1";
export const VIDEO_NAME = "synthetic-pattern.webm";
export const VIDEO_DATE = 1_700_000_000_000;
const video = readFileSync(fileURLToPath(new URL("../fixtures/synthetic-pattern.webm", import.meta.url)));

// Only exact public model/wasm downloads used by the real analyzer are permitted.
const modelAssets = new Set([
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm/vision_wasm_internal.js",
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm/vision_wasm_internal.wasm",
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm/vision_wasm_nosimd_internal.js",
  "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm/vision_wasm_nosimd_internal.wasm",
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
]);

export const test = base.extend<{ ownerPage: Page }>({
  ownerPage: async ({ context, page, baseURL }, use) => {
    const unexpected: string[] = [];
    const errors: string[] = [];
    const origin = new URL(baseURL!).origin;
    page.on("pageerror", (error) => errors.push(error.message));
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === "GET" && url.origin === origin && url.pathname === "/api/auth/status") {
        // Browser-local UI fixture only: no cookie, server override, PIN, or login.
        await route.fulfill({ json: { authenticated: true, configured: true } });
      } else if (request.method() === "GET" && url.origin === origin && url.pathname === "/api/sms/setup") {
        // The app shell checks readiness after UI authentication. Never contact
        // the real provider or load owner phone numbers during evaluation tests.
        await route.fulfill({ json: { configured: false, senders: [] } });
      } else if (request.method() === "GET" && url.origin === origin && url.pathname === "/api/sms/auto/status") {
        await route.fulfill({ json: { armed: false, nextAllowedAt: 0 } });
      } else if (request.method() === "GET" && url.origin === "https://fonts.googleapis.com" && url.pathname === "/css2") {
        // Fonts are irrelevant to evaluation; keep these tests independent of Google Fonts.
        await route.fulfill({ contentType: "text/css", body: "" });
      } else if (request.method() === "GET" && !request.postData() &&
        ((url.origin === origin && (
          ["/evaluation", "/favicon.svg", "/@vite/client", "/@react-refresh"].includes(url.pathname) ||
          ["/src/", "/node_modules/", "/@fs/"].some((prefix) => url.pathname.startsWith(prefix))
        )) || modelAssets.has(url.href))) {
        await route.continue();
      } else {
        unexpected.push(`${request.method()} ${url.origin}${url.pathname}`);
        await route.abort("blockedbyclient");
      }
    });
    await page.goto("/evaluation");
    await expect(page.getByRole("heading", { name: "Evaluate the rule" })).toBeVisible();
    await use(page);
    expect(unexpected, "No SMS, uploads, analytics, or unapproved outbound requests").toEqual([]);
    expect(errors, "No unhandled browser exceptions").toEqual([]);
    expect(await context.cookies(), "UI auth fixture must not create a server session").toEqual([]);
  },
});

export { expect };

export async function history(page: Page): Promise<TestClip[]> {
  return page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "[]"), HISTORY_KEY);
}

/** The local movement-rule consent only. The AI label pass below it has its own, separate checkbox. */
export async function consent(page: Page) {
  await page.getByRole("checkbox").first().check();
}

// Playwright's file payload helper does not preserve lastModified. Use a real
// browser File/DataTransfer to control all three matching fields explicitly.
export async function attach(page: Page, overrides: { name?: string; lastModified?: number; extraByte?: boolean } = {}) {
  await page.getByLabel("Select one or more local videos").evaluate((input, data) => {
    const bytes = Uint8Array.from(atob(data.base64), (character) => character.charCodeAt(0));
    const parts: BlobPart[] = [bytes];
    if (data.extraByte) parts.push(new Uint8Array([0]));
    const file = new File(parts, data.name, { type: "video/webm", lastModified: data.lastModified });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    (input as HTMLInputElement).files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, {
    base64: video.toString("base64"),
    name: overrides.name ?? VIDEO_NAME,
    lastModified: overrides.lastModified ?? VIDEO_DATE,
    extraByte: overrides.extraByte ?? false,
  });
}

export function card(page: Page, name = VIDEO_NAME) {
  return page.getByRole("article").filter({ has: page.getByRole("heading", { name, exact: true }) });
}

export async function runToCompletion(page: Page) {
  await card(page).getByRole("button", { name: /Run evaluation|Run again/ }).click();
  await expect.poll(async () => (await history(page))[0]?.result, { timeout: 100_000 }).toBeTruthy();
  await expect(page.getByRole("progressbar")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
}
