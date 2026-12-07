import { test, expect, type Page } from "@playwright/test";
import type { SmsSettings } from "../../src/alerts/sms";
import { TRIAL_TEMPLATE } from "../../src/alerts/sms";

const origin = process.env.REPLIT_DEV_DOMAIN ? `https://${process.env.REPLIT_DEV_DOMAIN}` : "http://127.0.0.1:5000";

async function trialHarness(page: Page, accountType: "Trial" | "Full" = "Trial") {
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  const unexpected: string[] = [];
  const errors: string[] = [];
  let saved: SmsSettings | undefined;
  let armed = false;
  await page.addInitScript(() => {
    localStorage.setItem("ai-guard.twilio.settings.v1", JSON.stringify({ mode: "trial", from: "", phone: "" }));
    localStorage.setItem("ai-guard.events.v1", JSON.stringify([{
      id: "fixture-event", kind: "manual-review", title: "Fixture event",
      detail: "Local event detail must not become trial SMS content.",
      createdAt: new Date().toISOString(), status: "approved",
    }]));
  });
  page.on("pageerror", (error) => errors.push(error.message));
  const status = () => ({
    armed, mode: "trial", recipient: "•••• 0123", sender: "Twilio-provided trial sender",
    template: TRIAL_TEMPLATE, nextAllowedAt: 0,
  });
  await page.route("**/*", async (route) => {
    const request = route.request(), url = new URL(request.url());
    if (url.hostname === "fonts.googleapis.com") {
      await route.fulfill({ contentType: "text/css", body: "" }); return;
    }
    if (url.origin === origin && url.pathname.startsWith("/api/")) {
      const path = url.pathname, method = request.method();
      const body = method === "POST" ? request.postDataJSON() as Record<string, unknown> : {};
      if (method === "POST") posts.push({ path, body });
      if (path === "/api/auth/status" && method === "GET") {
        await route.fulfill({ json: { authenticated: true, configured: true } }); return;
      }
      if (path === "/api/sms/setup") {
        if (method === "POST") {
          expect(body.mode).toBe("trial"); expect(body.from).toBe("");
          expect(body.consent).toBe(true); expect(body.trialAcknowledged).toBe(true);
          saved = { mode: "trial", from: "", phone: String(body.phone) }; armed = false;
          await route.fulfill({ json: { saved: true, setup: saved } }); return;
        }
        await route.fulfill({ json: { configured: true, accountType, senders: [], setup: saved } }); return;
      }
      if (path === "/api/sms/auto/status" && method === "GET") {
        await route.fulfill({ json: status() }); return;
      }
      if (path === "/api/sms/auto/arm" && method === "POST") {
        expect(body.trialAcknowledged).toBe(true); expect(body.consent).toBe(true);
        expect(body.mode).toBe("trial"); expect(body.phone).toBe(saved?.phone);
        armed = true; await route.fulfill({ json: status() }); return;
      }
      if (path === "/api/sms/auto/disarm" && method === "POST") {
        armed = false; await route.fulfill({ json: status() }); return;
      }
      if (path === "/api/sms/send" && method === "POST") {
        expect(body.message).toBe(TRIAL_TEMPLATE);
        expect(body.mode).toBe("trial"); expect(body.trialAcknowledged).toBe(true);
        expect(body.confirmed).toBe(true);
        await route.fulfill({ json: { queued: true, messageId: `SM${"2".repeat(32)}` } }); return;
      }
      unexpected.push(`${method} ${path}`);
      await route.abort("blockedbyclient"); return;
    }
    if (url.origin === origin && request.method() === "GET") { await route.continue(); return; }
    unexpected.push(`${request.method()} ${url.origin}${url.pathname}`);
    await route.abort("blockedbyclient");
  });
  await page.goto(`${origin}/settings`);
  await expect(page.getByRole("heading", { name: "Twilio SMS setup", exact: true })).toBeVisible();
  return {
    posts,
    async clean() {
      expect(unexpected, "No real provider requests, camera uploads or unapproved endpoints").toEqual([]);
      expect(errors, "No browser exceptions").toEqual([]);
      expect(await page.context().cookies(), "Fixture must not create a real owner session").toEqual([]);
    },
  };
}
async function saveTrial(page: Page) {
  await page.getByLabel("Verified US recipient number", { exact: true }).fill("+12025550123");
  await page.getByRole("checkbox", { name: /^I verified this US recipient/ }).check();
  await page.getByRole("button", { name: "Save SMS settings", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Trial preset and recipient saved." })).toBeVisible();
}

test("trial setup works with zero owned senders, then explicitly arms and disarms without sending", async ({ page }) => {
  const h = await trialHarness(page);
  await expect(page.getByRole("radio", { name: /Twilio free trial/ })).toBeChecked();
  await expect(page.getByLabel("Twilio SMS sender number", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save SMS settings", exact: true })).toBeDisabled();
  await saveTrial(page);
  const arm = page.getByRole("button", { name: "Arm automatic SMS", exact: true });
  await expect(arm).toBeDisabled();
  await page.getByRole("checkbox", { name: /^I previewed Twilio/ }).check();
  await arm.click();
  await expect(page.getByRole("status").filter({ hasText: "Armed · paused" })).toBeVisible();
  await expect(page.getByLabel("Twilio trial route")).toBeVisible();
  await page.getByRole("button", { name: "Disarm automatic SMS", exact: true }).click();
  await expect(arm).toBeVisible();
  expect(h.posts.map((item) => item.path)).toEqual(["/api/sms/setup", "/api/sms/auto/arm", "/api/sms/auto/disarm"]);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: "generated-artifacts/trial-sms-mobile.jpg", fullPage: true });
  await h.clean();
});
test("trial format and mode changes cannot retain consent or bypass sender requirements", async ({ page }) => {
  const h = await trialHarness(page);
  const save = page.getByRole("button", { name: "Save SMS settings", exact: true });
  const consent = page.getByRole("checkbox", { name: /^I verified this US recipient/ });
  await page.getByLabel("Verified US recipient number", { exact: true }).fill("+442071838750");
  await consent.check();
  await expect(save).toBeDisabled();
  await page.getByLabel("Verified US recipient number", { exact: true }).fill("+12025550123");
  await expect(consent).not.toBeChecked();
  await consent.check();
  await expect(save).toBeEnabled();
  await page.getByRole("radio", { name: /Standard account/ }).check();
  await expect(page.getByRole("checkbox", { name: /^I confirm the recipient/ })).not.toBeChecked();
  await expect(page.getByLabel("Twilio SMS sender number", { exact: true })).toBeVisible();
  await expect(save).toBeDisabled();
  expect(h.posts).toHaveLength(0);
  await h.clean();
});
test("Full accounts cannot save trial mode", async ({ page }) => {
  const h = await trialHarness(page, "Full");
  await page.getByLabel("Verified US recipient number", { exact: true }).fill("+12025550123");
  await page.getByRole("checkbox", { name: /^I verified this US recipient/ }).check();
  await expect(page.getByRole("alert")).toContainText("Trial mode is unavailable");
  await expect(page.getByRole("button", { name: "Save SMS settings", exact: true })).toBeDisabled();
  expect(h.posts).toHaveLength(0);
  await h.clean();
});
test("manual trial preview never promises custom event details and sends only the selected preset through mocked API", async ({ page }) => {
  const h = await trialHarness(page);
  await saveTrial(page);
  await page.getByRole("link", { name: "Events", exact: true }).first().click();
  await page.getByRole("button", { name: "Send another SMS manually", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Confirm trial preset SMS" });
  await expect(dialog.getByLabel("Trial preset information — not literal SMS wording")).toHaveValue(/Twilio preset/);
  await expect(dialog.getByLabel("Trial preset information — not literal SMS wording")).not.toHaveValue(/Local event detail/);
  await dialog.getByRole("button", { name: "Confirm and send trial preset", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(h.posts.filter((item) => item.path === "/api/sms/send")).toHaveLength(1);
  await h.clean();
});
