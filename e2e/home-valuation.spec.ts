import { test, expect } from '@playwright/test';
import { waitForEmail, deleteTestEmail } from './utils/gmail-checker';

/**
 * Home valuation request E2E tests.
 *
 * Flow (one form, no automated estimate):
 *   Property details (five core fields, optional extras) + contact details
 *   → submit → "Ken has your request" → Ken emailed
 *   (test leads are quarantined: no email, no conversion pixels)
 */

const TEST_CONTACT = {
  name: 'E2E Valuation Test',
  email: 'e2e-valuation@kenfinch.ca',
  phone: '(905) 555-0200',
};

const TEST_PROPERTY = {
  address: '1235 Lakeshore Road East, Oakville, ON',
  homeType: 'Detached',
  bedroomsAbove: '4',
  bathrooms: '3',
  squareFootage: '2,000 - 2,500', // label text in the select
};

const CONVERSION_HOSTS = /googleadservices\.com\/pagead\/conversion|google\.com\/pagead\/1p-conversion|facebook\.com\/tr|analytics\.tiktok\.com/i;

test.describe('Home Valuation Request Form', () => {
  test('valuation form is visible on the sell page with the core fields and contact details', async ({ page }) => {
    await page.goto('/sell');

    // The valuation form lives on /sell (the homepage is buyer-centric)
    await expect(page.getByText(/home details/i).first()).toBeVisible({ timeout: 15_000 });
    const form = page.getByTestId('valuation-form');
    await expect(form.getByPlaceholder(/123 Maple Street/i)).toBeVisible();
    await expect(form.locator('button[role="combobox"]')).toHaveCount(2); // home type, square footage
    await expect(form.getByRole('spinbutton')).toHaveCount(2); // bedrooms above grade, bathrooms
    await expect(form.getByTestId('valuation-name')).toBeVisible();
    await expect(form.getByTestId('valuation-email')).toBeVisible();
    // Optional extras stay collapsed until asked for.
    await expect(form.getByText(/anything else ken should know/i)).toHaveCount(0);
    await form.getByTestId('valuation-details-toggle').click();
    await expect(form.getByText(/anything else ken should know/i)).toBeVisible();
  });

  test('the address field keeps typed text and Escape closes any suggestions', async ({ page }) => {
    await page.goto('/sell');
    const form = page.getByTestId('valuation-form');
    const addressInput = form.getByPlaceholder(/123 Maple Street/i);
    await addressInput.fill(TEST_PROPERTY.address);
    await page.waitForTimeout(800); // debounce + lookup
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('address-suggestions')).toHaveCount(0);
    await expect(addressInput).toHaveValue(TEST_PROPERTY.address);
  });

  test('full valuation request: details → submit → confirmation (no conversion pixels for a test lead)', async ({ page }) => {
    test.setTimeout(90_000);

    const skipEmailCheck = !process.env.GMAIL_CLIENT_ID;
    const pixelHits: string[] = [];
    page.on('request', (r) => {
      if (CONVERSION_HOSTS.test(r.url())) pixelHits.push(r.url());
    });

    await page.goto('/sell');

    const form = page.getByTestId('valuation-form');
    await expect(form).toBeVisible({ timeout: 30_000 });

    // ── Property ──────────────────────────────────────────────────
    const addressInput = form.getByPlaceholder(/123 Maple Street/i);
    await addressInput.fill(TEST_PROPERTY.address);
    await page.waitForTimeout(500);
    await page.keyboard.press('Escape'); // dismiss any autocomplete suggestions

    const comboboxes = form.locator('button[role="combobox"]');
    await comboboxes.nth(0).click(); // Home Type
    await page.getByRole('option', { name: TEST_PROPERTY.homeType, exact: true }).click();

    await form.getByRole('spinbutton', { name: /bedrooms.*above/i }).fill(TEST_PROPERTY.bedroomsAbove);
    await form.getByRole('spinbutton', { name: /bathrooms/i }).fill(TEST_PROPERTY.bathrooms);

    await comboboxes.nth(1).click(); // Square Footage
    await page.getByRole('option', { name: new RegExp(TEST_PROPERTY.squareFootage) }).click();

    // ── Contact ───────────────────────────────────────────────────
    const beforeSubmit = new Date();
    await form.getByTestId('valuation-name').fill(TEST_CONTACT.name);
    await form.getByTestId('valuation-email').fill(TEST_CONTACT.email);
    await form.getByTestId('valuation-phone').fill(TEST_CONTACT.phone);
    await form.getByTestId('valuation-submit').click();

    // ── Confirmation ──────────────────────────────────────────────
    const done = page.getByTestId('valuation-requested');
    await expect(done).toBeVisible({ timeout: 30_000 });
    await expect(done).toContainText(/Ken has your request/i);
    await expect(done).toContainText(TEST_PROPERTY.address);
    // No automated figure anywhere: the number comes from Ken.
    await expect(done).not.toContainText(/\$\s?\d/);

    // Test leads are quarantined (track=false): no Ads conversion, no Meta Lead, no TikTok event.
    await page.waitForTimeout(1500);
    expect(pixelHits, 'conversion pixels must not fire for a quarantined test lead').toEqual([]);

    // ── Verify email delivery ─────────────────────────────────────
    if (!skipEmailCheck) {
      const emailResult = await waitForEmail('Expert Opinion Request for', beforeSubmit);
      expect(emailResult.found, 'Valuation request email was not received by Ken — leads are being LOST').toBe(true);
      if (emailResult.messageId) await deleteTestEmail(emailResult.messageId);
    }
  });
});
